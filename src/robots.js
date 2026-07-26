// Parsers de robots.txt y sitemap.xml. Permiten respetar el robots.txt (como
// hace un crawler serio) y descubrir/verificar URLs vía sitemap.
import { fetchWithTimeout, normalizeUrl, USER_AGENT } from './util.js';

// Descarga y parsea robots.txt. Devuelve las reglas aplicables a nuestro bot
// (o a `*`), la lista de sitemaps declarados y si el archivo existe.
export async function fetchRobots(origin) {
  const result = { exists: false, disallow: [], allow: [], sitemaps: [], crawlDelay: null, raw: '' };
  let text = '';
  try {
    const res = await fetchWithTimeout(origin + '/robots.txt', { headers: { 'User-Agent': USER_AGENT } }, 8000);
    if (res.status >= 200 && res.status < 300) {
      const ct = res.headers.get('content-type') || '';
      // Evita tragarse un HTML de error 200 disfrazado.
      text = await res.text();
      if (!/<html/i.test(text.slice(0, 200))) result.exists = true;
    }
  } catch { /* sin robots.txt accesible */ }
  result.raw = text.slice(0, 20000);

  if (!result.exists) return result;

  // Parseo por grupos de User-agent. Aplican las reglas del grupo cuyo user-agent
  // sea `*` o coincida con el nuestro.
  const lines = text.split(/\r?\n/);
  let currentAgents = [];
  let applies = false;
  const ourUa = 'seoauditbot';
  for (let raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      // Un nuevo bloque de user-agent reinicia el contexto salvo cuando vienen
      // varios user-agent consecutivos para el mismo grupo de reglas.
      currentAgents = [value.toLowerCase()];
      applies = value === '*' || value.toLowerCase() === ourUa;
    } else if (field === 'sitemap') {
      const abs = normalizeUrl(value) || value;
      if (abs) result.sitemaps.push(abs);
    } else if (applies && field === 'disallow') {
      if (value) result.disallow.push(value);
    } else if (applies && field === 'allow') {
      if (value) result.allow.push(value);
    } else if (applies && field === 'crawl-delay') {
      const n = parseFloat(value);
      if (!Number.isNaN(n)) result.crawlDelay = n;
    }
  }
  // Dedup de sitemaps.
  result.sitemaps = [...new Set(result.sitemaps)];
  return result;
}

// Convierte un patron de robots.txt (con * y $) en RegExp.
function patternToRegex(pattern) {
  let re = '';
  for (const ch of pattern) {
    if (ch === '*') re += '.*';
    else if (ch === '$') re += '$';
    else re += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re);
}

// Determina si una ruta esta bloqueada segun robots. Regla mas larga gana
// (Allow vs Disallow), como en la especificacion de Google.
export function isPathBlocked(pathname, robots) {
  if (!robots || !robots.exists) return false;
  let bestDisallow = -1;
  let bestAllow = -1;
  for (const rule of robots.disallow) {
    try { if (patternToRegex(rule).test(pathname)) bestDisallow = Math.max(bestDisallow, rule.length); } catch { /* patron invalido */ }
  }
  for (const rule of robots.allow) {
    try { if (patternToRegex(rule).test(pathname)) bestAllow = Math.max(bestAllow, rule.length); } catch { /* patron invalido */ }
  }
  if (bestDisallow === -1) return false;
  return bestDisallow > bestAllow;
}

// Descarga y parsea uno o varios sitemaps (soporta indice de sitemaps, 1 nivel
// de anidamiento). Devuelve un Set de URLs normalizadas. Acotado por `limit`,
// numero de sitemaps y un presupuesto de tiempo global (para no colgarse en
// sitios con indices de sitemap enormes, tipico de WooCommerce/WordPress).
export async function fetchSitemapUrls(sitemapUrls, { limit = 2000, maxSitemaps = 10, deadlineMs = 25000 } = {}) {
  const found = new Set();
  const processed = new Set();
  const childSitemaps = [];
  const deadline = Date.now() + deadlineMs;

  const parseOne = async (url) => {
    if (processed.has(url) || processed.size >= maxSitemaps || Date.now() > deadline) return;
    processed.add(url);
    let xml = '';
    try {
      const res = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT } }, 8000);
      if (res.status < 200 || res.status >= 300) return;
      xml = await res.text();
    } catch { return; }

    // Sitemap index: contiene <sitemap><loc>...</loc></sitemap>
    const isIndex = /<sitemapindex/i.test(xml);
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].trim());
    if (isIndex) {
      for (const loc of locs) childSitemaps.push(loc);
    } else {
      for (const loc of locs) {
        if (found.size >= limit) break;
        const norm = normalizeUrl(loc);
        if (norm) found.add(norm);
      }
    }
  };

  // Primer nivel.
  for (const url of sitemapUrls) {
    if (found.size >= limit || Date.now() > deadline) break;
    await parseOne(url);
  }
  // Segundo nivel (hijos de un indice).
  for (const url of childSitemaps) {
    if (found.size >= limit || processed.size >= maxSitemaps || Date.now() > deadline) break;
    await parseOne(url);
  }

  return found;
}
