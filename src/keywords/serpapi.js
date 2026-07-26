// Conector de SerpApi (https://serpapi.com) -> resultados reales de Google.
// Sirve para rank tracking de CUALQUIER dominio: por cada keyword hace una
// busqueda en Google y localiza la posicion del dominio en los organicos.
//
// SETUP: crea cuenta en serpapi.com (tiene plan gratuito con busquedas/mes),
// copia tu API key y pegala en la UI (pestaña Keywords -> Conexiones). Tambien
// se puede usar la variable de entorno SERPAPI_KEY como alternativa.
//
// Aviso de consumo: cada keyword = 1 busqueda de tu cuota. Rastrear 50 keywords
// gasta 50 busquedas. Por eso el sync limita el numero de terminos por lote.
import { fetchWithTimeout } from '../util.js';
import { getSetting } from './settings.js';

const BASE = 'https://serpapi.com/search.json';

export function apiKey() {
  return getSetting('serpapi.api_key') || process.env.SERPAPI_KEY || '';
}

export function isConfigured() {
  return !!apiKey();
}

function normDomain(domain) {
  return domain.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '').toLowerCase();
}

// Busca una keyword y devuelve la posicion del dominio (o null si no aparece).
async function searchOne(term, { gl = 'co', hl = 'es', domain } = {}) {
  const params = new URLSearchParams({
    engine: 'google', q: term, gl, hl, num: '100', api_key: apiKey(),
  });
  const res = await fetchWithTimeout(`${BASE}?${params}`, {}, 20000);
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  const organic = json.organic_results || [];
  const target = normDomain(domain);
  const hit = organic.find((o) => normDomain(o.link || o.displayed_link || '').includes(target));
  return {
    term,
    position: hit ? hit.position : null,
    url: hit ? hit.link : null,
  };
}

// Rank tracking de una lista de keywords para un dominio. Secuencial para no
// disparar el rate limit; limitado por `max` para cuidar la cuota.
export async function rankTrack({ domain, terms = [], gl = 'co', hl = 'es', max = 50 } = {}) {
  const list = terms.slice(0, max);
  const rows = [];
  for (const term of list) {
    try {
      rows.push(await searchOne(term, { gl, hl, domain }));
    } catch (e) {
      rows.push({ term, position: null, url: null, error: e.message });
    }
  }
  return rows;
}

// Prueba de conexion barata: una sola busqueda de comprobacion.
export async function test() {
  if (!isConfigured()) throw new Error('SerpApi no configurado (falta la API key)');
  const params = new URLSearchParams({ engine: 'google', q: 'test', api_key: apiKey(), num: '1' });
  const res = await fetchWithTimeout(`${BASE}?${params}`, {}, 15000);
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  return { ok: true, account: json.search_metadata?.id ? 'consulta valida' : 'ok' };
}
