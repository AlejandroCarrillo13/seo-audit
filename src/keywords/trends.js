// Conector de Google Trends (GRATIS, sin cuenta ni API key) -> indice de
// popularidad relativa 0-100 de cada keyword. NO es volumen absoluto: dice
// "esta se busca mas que aquella", util para priorizar.
//
// Como funciona el endpoint no-oficial de Trends:
//   1) Hay que "calentar" una cookie NID visitando trends.google.com (si no,
//      responde 429). La cacheamos ~30 min.
//   2) /api/explore devuelve widgets con un token por cada tipo de dato.
//   3) /api/widgetdata/multiline con ese token devuelve la serie temporal.
// Las respuestas vienen con un prefijo basura )]}', que hay que quitar.
//
// Limitaciones que condicionan el diseno:
//   - Trends compara MAXIMO 5 keywords por peticion.
//   - Cada peticion se normaliza a su propio maximo, asi que para comparar
//     keywords entre distintos lotes se usa una keyword "ancla" comun.
//   - Bloquea si se abusa: por eso hay throttle y un tope de keywords.
import { fetchWithTimeout } from '../util.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const clean = (t) => JSON.parse(t.replace(/^\)\]\}',?\s*/, ''));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cookieCache = { value: null, ts: 0 };
async function getCookie(force = false) {
  if (!force && cookieCache.value && Date.now() - cookieCache.ts < 30 * 60 * 1000) return cookieCache.value;
  const r = await fetchWithTimeout('https://trends.google.com/trends/?geo=US', {
    headers: { 'User-Agent': UA, 'Accept-Language': 'es' },
  }, 10000);
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const nid = (sc || []).map((c) => c.split(';')[0]).find((x) => x.startsWith('NID')) || '';
  cookieCache = { value: nid, ts: Date.now() };
  return nid;
}

// GET a un endpoint de Trends que devuelve JSON con prefijo )]}'. Si Google
// responde con HTML (bloqueo/consent/429), lo marca como .blocked para reintentar.
async function trendsGet(url, hl, cookie) {
  const r = await fetchWithTimeout(url, { headers: { 'User-Agent': UA, 'Accept-Language': hl, Cookie: cookie } }, 15000);
  const text = await r.text();
  if (r.status === 200 && text.startsWith(")]}'")) return clean(text);
  const err = new Error(`Google Trends bloqueo temporal (status ${r.status}). Reintenta en un momento o con menos keywords.`);
  err.blocked = true;
  throw err;
}

// Compara hasta 5 keywords en una sola peticion. Devuelve [{term, avg}] donde
// avg es el interes medio 0-100 de esa keyword DENTRO de ese lote. Reintenta con
// cookie fresca si Google bloquea (hasta 2 veces, con espera creciente).
async function compareBatch(keywords, { geo = '', hl = 'es', tz = '300', time = 'today 12-m' } = {}, attempt = 0) {
  const cookie = await getCookie(attempt > 0);
  try {
    const req = { comparisonItem: keywords.map((k) => ({ keyword: k, geo, time })), category: 0, property: '' };
    const exJson = await trendsGet(
      `https://trends.google.com/trends/api/explore?hl=${hl}&tz=${tz}&req=${encodeURIComponent(JSON.stringify(req))}`, hl, cookie
    );
    const w = (exJson.widgets || []).find((x) => x.id === 'TIMESERIES');
    if (!w) throw new Error('Trends no devolvio serie temporal para estas keywords');
    const dataJson = await trendsGet(
      `https://trends.google.com/trends/api/widgetdata/multiline?hl=${hl}&tz=${tz}&req=${encodeURIComponent(JSON.stringify(w.request))}&token=${w.token}`, hl, cookie
    );
    const rows = dataJson.default.timelineData || [];
    return keywords.map((k, i) => {
      const vals = rows.map((d) => d.value[i]).filter((v) => typeof v === 'number');
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      return { term: k, avg };
    });
  } catch (e) {
    if (e.blocked && attempt < 2) {
      await sleep(2500 * (attempt + 1)); // espera creciente y reintenta con cookie nueva
      return compareBatch(keywords, { geo, hl, tz, time }, attempt + 1);
    }
    throw e;
  }
}

// Puntaje de tendencia 0-100 para una lista de keywords, comparables entre si.
// Para >5 keywords usa la primera como "ancla" presente en cada lote y normaliza
// todo al marco de esa ancla; el mayor termina en 100.
export async function trendScores(keywords, opts = {}) {
  const list = [...new Set(keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return {};

  if (list.length <= 5) {
    const res = await compareBatch(list, opts);
    const max = Math.max(...res.map((r) => r.avg), 1e-9);
    return Object.fromEntries(res.map((r) => [r.term, Math.round((r.avg / max) * 100)]));
  }

  const anchor = list[0];
  const rest = list.slice(1);
  const rel = {}; // valor relativo al ancla de su lote
  for (let i = 0; i < rest.length; i += 4) {
    const batch = [anchor, ...rest.slice(i, i + 4)];
    const res = await compareBatch(batch, opts);
    const byTerm = Object.fromEntries(res.map((r) => [r.term, r.avg]));
    const a = byTerm[anchor] || 1e-9;
    for (const [term, avg] of Object.entries(byTerm)) rel[term] = avg / a; // ancla = 1
    await sleep(2500); // throttle anti-429 entre lotes
  }
  const max = Math.max(...Object.values(rel), 1e-9);
  return Object.fromEntries(Object.entries(rel).map(([t, v]) => [t, Math.round((v / max) * 100)]));
}
