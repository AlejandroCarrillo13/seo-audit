// Conector de Google Search Console API -> datos REALES de tu propio dominio.
// Devuelve posicion media, clics, impresiones y CTR por keyword. Es la mejor
// fuente gratuita, pero SOLO para dominios que verificaste en Search Console.
//
// SETUP (una vez):
//   1. Crea un proyecto en https://console.cloud.google.com y habilita la
//      "Search Console API".
//   2. Crea una cuenta de servicio, descarga su JSON de credenciales.
//   3. En Search Console, agrega el email de la cuenta de servicio como usuario
//      con permiso de lectura sobre la propiedad (dominio).
//   4. Exporta variables de entorno antes de arrancar el server:
//        GSC_CREDENTIALS_JSON = ruta al JSON de la cuenta de servicio
//   (Requiere: npm i googleapis)
//
// Si no hay credenciales configuradas, isConfigured() devuelve false y la UI
// simplemente oculta/deshabilita esta fuente. No rompe nada.
import { readFileSync } from 'node:fs';
import { getSetting } from './settings.js';

let cachedClient = null;

// Lee el JSON de la cuenta de servicio: primero de lo guardado en la UI (BD),
// luego de la variable de entorno (ruta a un archivo) como alternativa.
function readCredentials() {
  const fromDb = getSetting('gsc.credentials_json');
  if (fromDb) return JSON.parse(fromDb);
  if (process.env.GSC_CREDENTIALS_JSON) return JSON.parse(readFileSync(process.env.GSC_CREDENTIALS_JSON, 'utf8'));
  return null;
}

export function isConfigured() {
  return !!(getSetting('gsc.credentials_json') || process.env.GSC_CREDENTIALS_JSON);
}

// Invalida el cliente cacheado (llamar al cambiar las credenciales en la UI).
export function resetClient() {
  cachedClient = null;
}

// Carga googleapis de forma perezosa para no obligar a instalarlo si no se usa.
async function getSearchConsole() {
  if (cachedClient) return cachedClient;
  const creds = readCredentials();
  if (!creds) throw new Error('GSC no configurado (pega el JSON de la cuenta de servicio en Conexiones)');
  let google;
  try {
    ({ google } = await import('googleapis'));
  } catch {
    throw new Error("Falta la dependencia: ejecuta 'npm i googleapis'");
  }
  const auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
  });
  cachedClient = google.searchconsole({ version: 'v1', auth });
  return cachedClient;
}

// Prueba de conexion: lista las propiedades verificadas de la cuenta.
export async function test() {
  const sc = await getSearchConsole();
  const res = await sc.sites.list();
  const sites = (res.data.siteEntry || []).map((s) => s.siteUrl);
  return { ok: true, sites };
}

// Lista las propiedades a las que la cuenta de servicio SI tiene acceso de
// lectura, con su tipo (dominio/URL) y el dominio limpio para crear proyectos.
export async function listProperties() {
  const sc = await getSearchConsole();
  const res = await sc.sites.list();
  return (res.data.siteEntry || [])
    .filter((s) => s.permissionLevel !== 'siteUnverifiedUser')
    .map((s) => ({
      siteUrl: s.siteUrl,
      permission: s.permissionLevel,
      type: s.siteUrl.startsWith('sc-domain:') ? 'dominio' : 'url',
      domain: s.siteUrl.replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    }));
}

// Deja un dominio en su forma base para comparar: sin protocolo, sin www, sin
// slash final, en minusculas. Ej: 'https://www.PetuniaRopa.com/' -> 'petuniaropa.com'
function baseDomain(s) {
  return String(s)
    .replace(/^sc-domain:/, '')
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

// Busca, entre las propiedades a las que la cuenta SI tiene acceso, la que
// corresponde al dominio pedido — sin importar si es propiedad de tipo dominio
// (sc-domain:...) o de tipo URL (https://...), con o sin www. Devuelve el
// siteUrl EXACTO que espera la API. Si no encuentra ninguna, lanza un error
// claro con la lista de lo que si esta disponible.
async function resolveSiteUrl(sc, domain) {
  const res = await sc.sites.list();
  const entries = (res.data.siteEntry || []).filter((s) => s.permissionLevel !== 'siteUnverifiedUser');
  const want = baseDomain(domain);

  // 1) Coincidencia exacta del dominio base. Prioriza propiedad de tipo dominio.
  const matches = entries.filter((s) => baseDomain(s.siteUrl) === want);
  if (matches.length) {
    const domainProp = matches.find((s) => s.siteUrl.startsWith('sc-domain:'));
    return (domainProp || matches[0]).siteUrl;
  }

  const available = entries.map((s) => s.siteUrl);
  if (!available.length) {
    throw new Error('La cuenta de servicio no tiene acceso a ninguna propiedad. Agrega su email como usuario (lectura) en Search Console.');
  }
  throw new Error(`No hay una propiedad para "${want}". La cuenta si puede leer: ${available.join(', ')}. Usa uno de esos dominios exactos (o agrega este en Search Console y dale permiso a la cuenta).`);
}

// Trae las top queries del dominio en un rango de fechas. Devuelve filas
// normalizadas al formato que consume store.saveRankingSnapshot().
//
// Pide las dimensiones query + page para saber, ademas de la posicion/clics,
// QUE URL de tu sitio rankea para cada keyword. Como GSC devuelve una fila por
// cada combinacion keyword+pagina, se agregan en JS por keyword: se suman
// clics/impresiones, la posicion se promedia ponderada por impresiones, y como
// URL representativa se elige la pagina con mas impresiones.
export async function fetchQueries({ domain, days = 28, rowLimit = 5000, siteUrl } = {}) {
  const sc = await getSearchConsole();
  const end = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  const fmt = (d) => d.toISOString().slice(0, 10);

  // Si no se fuerza un siteUrl, se detecta automaticamente el correcto entre
  // las propiedades a las que la cuenta tiene acceso (maneja www / dominio / URL).
  const resolved = siteUrl || (await resolveSiteUrl(sc, domain));

  const res = await sc.searchanalytics.query({
    siteUrl: resolved,
    requestBody: {
      startDate: fmt(start),
      endDate: fmt(end),
      dimensions: ['query', 'page'],
      rowLimit,
    },
  });

  // Agrega por keyword (varias paginas pueden rankear para la misma keyword).
  const byTerm = new Map();
  for (const r of res.data.rows || []) {
    const [term, page] = r.keys;
    let agg = byTerm.get(term);
    if (!agg) {
      agg = { term, clicks: 0, impressions: 0, posWeighted: 0, bestUrl: null, bestImpr: -1 };
      byTerm.set(term, agg);
    }
    agg.clicks += r.clicks;
    agg.impressions += r.impressions;
    agg.posWeighted += r.position * r.impressions; // ponderada por impresiones
    if (r.impressions > agg.bestImpr) { agg.bestImpr = r.impressions; agg.bestUrl = page; }
  }

  return [...byTerm.values()]
    .map((a) => ({
      term: a.term,
      position: a.impressions ? a.posWeighted / a.impressions : null,
      clicks: a.clicks,
      impressions: a.impressions,
      ctr: a.impressions ? a.clicks / a.impressions : 0,
      url: a.bestUrl,
    }))
    .sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions);
}
