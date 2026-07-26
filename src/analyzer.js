// Analizador on-page: recibe el HTML de una pagina y devuelve metricas SEO
// estructuradas + la lista de issues detectados a nivel de pagina.
import * as cheerio from 'cheerio';
import { makeIssue, THRESHOLDS } from './rules.js';

const abs = (href, base) => {
  try { return new URL(href, base).href; } catch { return null; }
};

// Extrae metricas SEO crudas del HTML. No decide issues todavia (eso va aparte
// para poder reusar en chequeos a nivel de sitio como duplicados).
export function extractMetrics(html, pageUrl) {
  const $ = cheerio.load(html);
  let urlObj;
  try { urlObj = new URL(pageUrl); } catch { urlObj = null; }
  const isHttps = urlObj ? urlObj.protocol === 'https:' : false;

  const title = ($('head > title').first().text() || '').trim();
  const metaDesc = ($('meta[name="description"]').attr('content') || '').trim();
  const metaRobots = ($('meta[name="robots"]').attr('content') || '').trim().toLowerCase();
  const noindex = /\bnoindex\b/.test(metaRobots);
  const nofollow = /\bnofollow\b/.test(metaRobots);

  // Canonical (puede haber varias; detectamos relativa)
  const canonicalEls = $('link[rel="canonical"]');
  const canonicalRaw = (canonicalEls.first().attr('href') || '').trim();
  const canonicalCount = canonicalEls.length;
  let canonicalIsRelative = false;
  if (canonicalRaw) {
    canonicalIsRelative = !/^https?:\/\//i.test(canonicalRaw);
  }
  const canonical = canonicalRaw ? (abs(canonicalRaw, pageUrl) || canonicalRaw) : '';

  const lang = ($('html').attr('lang') || '').trim();
  const hasViewport = $('meta[name="viewport"]').length > 0;
  const hasCharset = $('meta[charset]').length > 0 || /charset/i.test($('meta[http-equiv="Content-Type"]').attr('content') || '');
  const favicon = $('link[rel~="icon"]').length > 0;

  // meta refresh (redireccion "cliente")
  const metaRefresh = ($('meta[http-equiv="refresh" i]').attr('content') || '').trim();

  // hreflang
  const hreflangCount = $('link[rel="alternate"][hreflang]').length;

  const h1s = $('h1').map((_, el) => $(el).text().trim()).get();
  const headings = {};
  for (let i = 1; i <= 6; i++) {
    headings['h' + i] = $('h' + i).map((_, el) => $(el).text().trim()).get();
  }

  // Texto visible aproximado para word count.
  const bodyClone = cheerio.load(html);
  bodyClone('script, style, noscript').remove();
  const bodyText = bodyClone('body').text().replace(/\s+/g, ' ').trim();
  const wordCount = bodyText ? bodyText.split(' ').filter(Boolean).length : 0;

  // Imagenes (con URL absoluta para poder verificar si estan rotas)
  const images = $('img').map((_, el) => {
    const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
    return { src, url: src ? abs(src, pageUrl) : null, alt: $(el).attr('alt') };
  }).get();
  const imagesMissingAlt = images.filter((img) => img.alt === undefined || img.alt.trim() === '').length;
  const imageUrls = [...new Set(images.map((i) => i.url).filter(Boolean))];

  // Enlaces
  const links = [];
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:|data:)/i.test(href)) return;
    const absUrl = abs(href, pageUrl);
    if (!absUrl) return;
    let host;
    try { host = new URL(absUrl).host; } catch { return; }
    const rel = ($(el).attr('rel') || '').toLowerCase();
    const type = urlObj && host === urlObj.host ? 'internal' : 'external';
    links.push({ href: absUrl, type, anchor: $(el).text().trim().slice(0, 120), nofollow: /nofollow/.test(rel) });
  });
  const internalLinks = links.filter((l) => l.type === 'internal');
  const externalLinks = links.filter((l) => l.type === 'external');

  // Contenido mixto: recursos http:// embebidos en una pagina https://
  const mixedResources = [];
  if (isHttps) {
    const pick = (sel, attr) => $(sel).each((_, el) => {
      const v = ($(el).attr(attr) || '').trim();
      if (/^http:\/\//i.test(v)) mixedResources.push(v);
    });
    pick('img[src]', 'src');
    pick('script[src]', 'src');
    pick('link[rel="stylesheet"]', 'href');
    pick('iframe[src]', 'src');
    pick('source[src]', 'src');
    pick('video[src]', 'src');
    pick('audio[src]', 'src');
  }

  // Open Graph / Twitter / datos estructurados (incluye tipos de schema JSON-LD)
  const ogPresent = $('meta[property^="og:"]').length > 0;
  const twitterPresent = $('meta[name^="twitter:"]').length > 0;
  const schemaTypes = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).contents().text());
      const collect = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        if (Array.isArray(obj)) return obj.forEach(collect);
        if (obj['@type']) [].concat(obj['@type']).forEach((t) => schemaTypes.push(String(t)));
        if (obj['@graph']) collect(obj['@graph']);
      };
      collect(json);
    } catch { /* JSON-LD invalido: se ignora */ }
  });
  const schemaPresent = schemaTypes.length > 0 || $('[itemscope]').length > 0;

  return {
    url: pageUrl,
    title, titleLength: title.length,
    metaDesc, metaDescLength: metaDesc.length,
    metaRobots, noindex, nofollow,
    canonical, canonicalRaw, canonicalCount, canonicalIsRelative,
    lang, hasViewport, hasCharset, favicon,
    metaRefresh, hreflangCount,
    h1s, headings, wordCount,
    images, imagesCount: images.length, imagesMissingAlt, imageUrls,
    links, internalLinks, externalLinks,
    mixedResources: [...new Set(mixedResources)],
    ogPresent, twitterPresent, schemaPresent, schemaTypes: [...new Set(schemaTypes)],
    isHttps,
  };
}

// Combina noindex de meta y de la cabecera X-Robots-Tag.
function effectiveNoindex(metrics, resp) {
  return metrics.noindex || /\bnoindex\b/i.test(resp?.xRobots || '');
}

// Evalua issues a nivel de pagina a partir de metricas + info de respuesta.
export function evaluatePage(metrics, resp) {
  const issues = [];
  const T = THRESHOLDS;

  // --- Estado HTTP ---
  if (resp.statusCode >= 500) {
    issues.push(makeIssue('server_error', `Codigo ${resp.statusCode}`));
  } else if (resp.statusCode >= 400) {
    issues.push(makeIssue('client_error', `Codigo ${resp.statusCode}`));
  } else if (resp.statusCode >= 300) {
    issues.push(makeIssue('redirect', `Codigo ${resp.statusCode} -> ${resp.redirectedTo || '?'}`));
  }
  if (resp.redirectChainLength > 1) {
    issues.push(makeIssue('redirect_chain', `${resp.redirectChainLength} saltos`));
  }
  if (resp.responseTimeMs > T.slowResponseMs) {
    issues.push(makeIssue('slow_response', `${resp.responseTimeMs} ms`));
  }
  if (resp.sizeBytes > T.largePageBytes) {
    issues.push(makeIssue('large_page', `${(resp.sizeBytes / 1024 / 1024).toFixed(2)} MB`));
  }

  // --- Core Web Vitals (solo disponibles en modo render) ---
  if (resp.cwv) {
    const { lcp, cls, tbt } = resp.cwv;
    if (lcp > T.lcpPoor) issues.push(makeIssue('lcp_poor', `LCP ${(lcp / 1000).toFixed(1)} s`));
    else if (lcp > T.lcpGood) issues.push(makeIssue('lcp_improve', `LCP ${(lcp / 1000).toFixed(1)} s`));
    if (cls > T.clsPoor) issues.push(makeIssue('cls_poor', `CLS ${cls}`));
    else if (cls > T.clsGood) issues.push(makeIssue('cls_improve', `CLS ${cls}`));
    if (tbt > T.tbtPoor) issues.push(makeIssue('tbt_poor', `TBT ${tbt} ms`));
  }

  // Solo evaluamos on-page si es HTML 2xx.
  const isHtmlOk = resp.statusCode < 300 && (resp.contentType || '').includes('html');
  if (!isHtmlOk) return issues;

  const noindex = effectiveNoindex(metrics, resp);

  // --- Title ---
  if (!metrics.title) issues.push(makeIssue('title_missing'));
  else if (metrics.titleLength < T.titleMin) issues.push(makeIssue('title_too_short', `${metrics.titleLength} caracteres`));
  else if (metrics.titleLength > T.titleMax) issues.push(makeIssue('title_too_long', `${metrics.titleLength} caracteres`));

  // --- Meta description ---
  if (!metrics.metaDesc) issues.push(makeIssue('desc_missing'));
  else if (metrics.metaDescLength < T.descMin) issues.push(makeIssue('desc_too_short', `${metrics.metaDescLength} caracteres`));
  else if (metrics.metaDescLength > T.descMax) issues.push(makeIssue('desc_too_long', `${metrics.metaDescLength} caracteres`));

  // --- Encabezados ---
  if (metrics.h1s.length === 0) issues.push(makeIssue('h1_missing'));
  else if (metrics.h1s.length > 1) issues.push(makeIssue('h1_multiple', `${metrics.h1s.length} etiquetas H1`));

  // --- Contenido (no aplica a paginas noindex) ---
  if (!noindex && metrics.wordCount < T.thinContent) {
    issues.push(makeIssue('thin_content', `${metrics.wordCount} palabras`));
  }

  // --- Indexacion ---
  if (noindex) issues.push(makeIssue('noindex', metrics.noindex ? 'meta robots' : 'cabecera X-Robots-Tag'));
  if (metrics.nofollow) issues.push(makeIssue('nofollow_page', 'meta robots'));

  if (metrics.canonicalCount > 1) issues.push(makeIssue('canonical_multiple', `${metrics.canonicalCount} etiquetas`));
  if (!metrics.canonicalRaw) {
    issues.push(makeIssue('canonical_missing'));
  } else {
    if (metrics.canonicalIsRelative) issues.push(makeIssue('canonical_relative', metrics.canonicalRaw));
    try {
      const canonAbs = new URL(metrics.canonical, metrics.url).href.replace(/\/$/, '');
      const self = metrics.url.replace(/\/$/, '');
      if (canonAbs !== self) issues.push(makeIssue('canonical_other', metrics.canonical));
    } catch { /* canonical mal formado */ }
  }

  // --- Redirecciones "cliente" ---
  if (metrics.metaRefresh && /url=/i.test(metrics.metaRefresh)) {
    issues.push(makeIssue('meta_refresh', metrics.metaRefresh.slice(0, 80)));
  }

  // --- Imagenes ---
  if (metrics.imagesMissingAlt > 0) {
    issues.push(makeIssue('img_missing_alt', `${metrics.imagesMissingAlt} de ${metrics.imagesCount} imagenes`));
  }

  // --- Seguridad: contenido mixto ---
  if (metrics.mixedResources.length > 0) {
    issues.push(makeIssue('mixed_content', `${metrics.mixedResources.length} recurso(s) HTTP`));
  }

  // --- Enlaces ---
  if (metrics.links.length > T.maxLinksPerPage) {
    issues.push(makeIssue('too_many_links', `${metrics.links.length} enlaces`));
  }

  // --- Mobile / tecnico ---
  if (!metrics.hasViewport) issues.push(makeIssue('viewport_missing'));
  if (!metrics.lang) issues.push(makeIssue('lang_missing'));
  if (!metrics.hasCharset) issues.push(makeIssue('charset_missing'));
  if (!metrics.isHttps) issues.push(makeIssue('not_https'));
  if (metrics.url.length > T.urlMaxLength) issues.push(makeIssue('url_too_long', `${metrics.url.length} caracteres`));

  // --- Social / datos estructurados ---
  if (!metrics.ogPresent) issues.push(makeIssue('og_missing'));
  if (!metrics.schemaPresent) issues.push(makeIssue('schema_missing'));

  return issues;
}

// Es indexable si es 2xx HTML y no tiene noindex (meta o cabecera).
export function isIndexable(metrics, resp) {
  return resp.statusCode < 300 && (resp.contentType || '').includes('html') && !effectiveNoindex(metrics, resp);
}
