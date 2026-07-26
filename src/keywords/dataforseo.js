// Conector OPCIONAL de pago (DataForSEO) -> volumen, dificultad y posiciones de
// CUALQUIER dominio, incluidos competidores (lo que GSC no puede darte).
//
// SETUP: crea cuenta en https://dataforseo.com (tiene credito de prueba) y
// exporta antes de arrancar el server:
//   DATAFORSEO_LOGIN = tu-email
//   DATAFORSEO_PASSWORD = tu-password-de-api
//
// Si no esta configurado, isConfigured() = false y la UI oculta esta fuente.
// Estructura pensada para poder cambiar de proveedor (SerpApi, etc.) tocando
// solo este archivo.
import { fetchWithTimeout } from '../util.js';
import { getSetting } from './settings.js';

const BASE = 'https://api.dataforseo.com/v3';

// Credenciales desde la UI (BD) con alternativa por variables de entorno.
function creds() {
  return {
    login: getSetting('dataforseo.login') || process.env.DATAFORSEO_LOGIN,
    password: getSetting('dataforseo.password') || process.env.DATAFORSEO_PASSWORD,
  };
}

export function isConfigured() {
  const c = creds();
  return !!(c.login && c.password);
}

function authHeader() {
  const c = creds();
  const token = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  return `Basic ${token}`;
}

async function post(path, body) {
  if (!isConfigured()) throw new Error('DataForSEO no configurado (pon login y password en Conexiones)');
  const res = await fetchWithTimeout(
    `${BASE}${path}`,
    {
      method: 'POST',
      headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    20000
  );
  const json = await res.json();
  if (json.status_code !== 20000) throw new Error(`DataForSEO error: ${json.status_message}`);
  return json.tasks?.[0]?.result || [];
}

// Volumen + CPC + competencia para una lista de keywords (Google Ads data).
export async function searchVolume(terms, { location = 2170 /* Colombia */, language = 'es' } = {}) {
  const result = await post('/keywords_data/google_ads/search_volume/live', [
    { keywords: terms, location_code: location, language_code: language },
  ]);
  return (result || []).map((r) => ({
    term: r.keyword,
    volume: r.search_volume,
    cpc: r.cpc,
    competition: r.competition_index, // 0-100, sirve como proxy de dificultad
  }));
}

// Posicion de un dominio para una lista de keywords (rank tracking real del SERP).
export async function rankedKeywords({ domain, location = 2170, language = 'es', limit = 1000 } = {}) {
  const result = await post('/dataforseo_labs/google/ranked_keywords/live', [
    { target: domain.replace(/^https?:\/\//, '').replace(/\/+$/, ''), location_code: location, language_code: language, limit },
  ]);
  const items = result?.[0]?.items || [];
  return items.map((it) => ({
    term: it.keyword_data?.keyword,
    volume: it.keyword_data?.keyword_info?.search_volume,
    difficulty: it.keyword_data?.keyword_properties?.keyword_difficulty,
    position: it.ranked_serp_element?.serp_item?.rank_absolute,
    url: it.ranked_serp_element?.serp_item?.url,
  }));
}

// Prueba de conexion: endpoint barato que devuelve los paises/idiomas disponibles.
export async function test() {
  const res = await fetchWithTimeout(`${BASE}/appendix/user_data`, {
    method: 'GET', headers: { Authorization: authHeader() },
  }, 15000);
  const json = await res.json();
  if (json.status_code !== 20000) throw new Error(json.status_message || 'credenciales invalidas');
  const money = json.tasks?.[0]?.result?.[0]?.money?.balance;
  return { ok: true, balance: money };
}
