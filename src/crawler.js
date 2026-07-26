// Motor de crawling. Recorre en anchura (BFS, con concurrencia por nivel)
// siguiendo enlaces internos, analiza cada pagina, verifica enlaces e imagenes
// rotas, respeta/contrasta robots.txt y sitemap.xml, aplica chequeos de sitio
// (duplicados) y calcula un score de salud. Guarda todo para llevar historial.
import { extractMetrics, evaluatePage, isIndexable } from './analyzer.js';
import { makeIssue } from './rules.js';
import * as store from './db.js';
import { fetchWithTimeout, mapLimit, normalizeUrl, USER_AGENT } from './util.js';
import { fetchRobots, isPathBlocked, fetchSitemapUrls } from './robots.js';
import { launchBrowser, renderPage } from './renderer.js';

const absUrl = (href, base) => {
  try { return new URL(href, base).href; } catch { return null; }
};

// Limita el HTML guardado por pagina para no inflar la base de datos.
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const truncHtml = (h) => {
  if (!h) return null;
  return h.length > MAX_HTML_BYTES ? h.slice(0, MAX_HTML_BYTES) + '\n<!-- ...HTML truncado por tamano... -->' : h;
};

// Descarga una pagina siguiendo redirecciones manualmente para medir la cadena.
// Devuelve status final, cabeceras SEO relevantes y el HTML (si aplica).
async function fetchPage(url, { timeoutMs = 15000, maxRedirects = 5 } = {}) {
  const start = Date.now();
  let current = url;
  const chain = [];
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(current, {
          redirect: 'manual',
          signal: ctrl.signal,
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,*/*' },
        });
      } finally { clearTimeout(timer); }

      const isRedirect = res.status >= 300 && res.status < 400 && res.headers.get('location');
      if (isRedirect && hop < maxRedirects) {
        const loc = absUrl(res.headers.get('location'), current);
        chain.push({ from: current, to: loc, status: res.status });
        if (!loc || loc === current) {
          // redirect sin destino valido o bucle: se reporta como redirect
          return baseResp(res, start, current, chain, '');
        }
        current = loc;
        continue;
      }

      // Respuesta final (2xx/4xx/5xx, o 3xx no seguible)
      const contentType = res.headers.get('content-type') || '';
      let body = '';
      if (contentType.includes('html') || contentType.includes('xml') || contentType === '') {
        try { body = await res.text(); } catch { body = ''; }
      }
      return baseResp(res, start, current, chain, body);
    }
    // Excedio el maximo de redirecciones (cadena/bucle demasiado largo)
    return {
      ok: true, statusCode: 310, contentType: '', responseTimeMs: Date.now() - start,
      finalUrl: current, redirectedTo: current, redirectChainLength: chain.length,
      xRobots: '', sizeBytes: 0, body: '',
    };
  } catch (e) {
    return {
      ok: false, statusCode: 0, contentType: '', responseTimeMs: Date.now() - start,
      finalUrl: current, redirectedTo: null, redirectChainLength: chain.length,
      xRobots: '', error: e.name === 'AbortError' ? 'timeout' : e.message,
      sizeBytes: 0, body: '',
    };
  }
}

function baseResp(res, start, finalUrl, chain, body) {
  const contentType = res.headers.get('content-type') || '';
  return {
    ok: true,
    statusCode: res.status,
    contentType,
    responseTimeMs: Date.now() - start,
    finalUrl,
    redirectedTo: chain.length ? finalUrl : null,
    redirectChainLength: chain.length,
    xRobots: res.headers.get('x-robots-tag') || '',
    sizeBytes: Buffer.byteLength(body, 'utf8'),
    body,
  };
}

// HEAD/GET ligero para verificar recursos (enlaces/imagenes rotas). Cachea por URL.
async function checkLink(url, cache) {
  if (cache.has(url)) return cache.get(url);
  let status = 0;
  try {
    let res = await fetchWithTimeout(url, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': USER_AGENT } });
    // Algunos servidores no soportan HEAD (405/501): se reintenta con GET.
    // No se reintenta en 403 porque suele ser bloqueo del WAF, no fallo del metodo.
    if (res.status === 405 || res.status === 501) {
      res = await fetchWithTimeout(url, { method: 'GET', redirect: 'follow', headers: { 'User-Agent': USER_AGENT } });
    }
    status = res.status;
  } catch {
    status = 0;
  }
  cache.set(url, status);
  return status;
}

// Solo consideramos "roto" con certeza: 404, 410 y errores de servidor 5xx.
// 401/403/429 suelen ser proteccion anti-bot y 0 un timeout puntual: reportarlos
// como rotos generaria falsos positivos, asi que se excluyen.
function isBrokenStatus(status) {
  return status === 404 || status === 410 || (status >= 500 && status < 600);
}

// Score de salud 0-100. Penaliza por severidad, relativo al numero de paginas,
// con topes por categoria para que sea estable y comparable en el tiempo.
function computeScore(pagesCount, counts) {
  if (pagesCount === 0) return 0;
  const critRate = counts.critical / pagesCount;
  const warnRate = counts.warning / pagesCount;
  const noticeRate = counts.notice / pagesCount;
  const penalty =
    Math.min(50, critRate * 20) +
    Math.min(35, warnRate * 8) +
    Math.min(15, noticeRate * 3);
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

/**
 * Ejecuta una auditoria completa.
 * @param {string} startUrl  URL inicial
 * @param {object} opts      { maxPages, maxDepth, checkExternalLinks, onProgress }
 */
export async function runCrawl(startUrl, opts = {}) {
  const {
    maxPages = 100,
    maxDepth = 10,
    checkExternalLinks = false,
    render = false,
    onProgress = () => {},
  } = opts;

  const normStart = normalizeUrl(startUrl);
  if (!normStart) throw new Error('URL invalida: ' + startUrl);
  const origin = new URL(normStart).origin;

  const site = store.getOrCreateSite(origin);
  const crawlId = store.createCrawl(site.id, { startUrl: normStart, maxPages, maxDepth, checkExternalLinks, render });

  const seen = new Set([normStart]);
  const visitedPages = []; // { metrics, resp, pageRow, issues, url }
  const allIssues = [];
  const linkStatusCache = new Map();
  const internalStatus = new Map(); // URL interna normalizada -> statusCode

  // Salvaguardas de rendimiento (evitan cuelgues en sitios reales grandes).
  // El renderizado headless consume mucha CPU/RAM: se usa menos concurrencia.
  const CRAWL_CONCURRENCY = render ? Math.max(1, Math.min(3, maxPages)) : Math.max(1, Math.min(8, maxPages));
  const LINK_CONCURRENCY = 20;
  const MAX_LINK_CHECKS = Number(opts.maxLinkChecks) || 200;
  const MAX_IMAGE_CHECKS = Number(opts.maxImageChecks) || 120;
  const CRAWL_DEADLINE = Date.now() + (Number(opts.timeBudgetMs) || 4 * 60 * 1000);
  const LINK_TIME_BUDGET = Number(opts.linkTimeBudgetMs) || 35 * 1000;

  let browser = null; // navegador headless (solo en modo render)

  const defaultMetrics = (url) => ({
    url, title: '', titleLength: 0, metaDesc: '', metaDescLength: 0, metaRobots: '', noindex: false, nofollow: false,
    canonical: '', canonicalRaw: '', canonicalCount: 0, canonicalIsRelative: false,
    lang: '', hasViewport: false, hasCharset: false, favicon: false, metaRefresh: '', hreflangCount: 0,
    h1s: [], headings: {}, wordCount: 0, images: [], imagesCount: 0, imagesMissingAlt: 0, imageUrls: [],
    links: [], internalLinks: [], externalLinks: [], mixedResources: [],
    ogPresent: false, twitterPresent: false, schemaPresent: false, schemaTypes: [],
    isHttps: (() => { try { return new URL(url).protocol === 'https:'; } catch { return false; } })(),
  });

  async function processPage(url, depth) {
    // En modo render se ejecuta el JS de la pagina (SPAs/carrito) y se miden
    // Core Web Vitals; si el navegador falla, se cae a fetch para no perder la pagina.
    let resp;
    let rawMetrics = null; // metricas del HTML crudo (sin JS), para comparar
    let rawHtml = null;    // HTML crudo (sin ejecutar JS)
    let renderedOk = false;
    if (render && browser) {
      const r = await renderPage(browser, url);
      if (r.ok) {
        resp = r;
        renderedOk = true;
        // Descarga tambien el HTML crudo (sin JS) para comparar render vs HTML.
        try {
          const raw = await fetchPage(url);
          if (raw.ok && raw.body) { rawHtml = raw.body; rawMetrics = extractMetrics(raw.body, url); }
        } catch { /* si falla, no hay comparacion */ }
      } else {
        resp = await fetchPage(url); // el navegador fallo: no se pierde la pagina
      }
    } else {
      resp = await fetchPage(url);
    }
    const norm = normalizeUrl(url);
    if (norm) internalStatus.set(norm, resp.statusCode);

    const isHtml = resp.ok && (resp.contentType.includes('html') || resp.contentType === '');
    let metrics;
    try {
      metrics = isHtml && resp.body ? extractMetrics(resp.body, url) : defaultMetrics(url);
    } catch {
      metrics = defaultMetrics(url); // HTML patologico: no debe tumbar el crawl
    }
    const respMeta = {
      statusCode: resp.statusCode, contentType: resp.contentType,
      responseTimeMs: resp.responseTimeMs, sizeBytes: resp.sizeBytes,
      redirectedTo: resp.redirectedTo, redirectChainLength: resp.redirectChainLength || 0,
      xRobots: resp.xRobots || '', cwv: resp.cwv || null,
    };

    let issues;
    try {
      issues = evaluatePage(metrics, respMeta);
    } catch {
      issues = [];
    }
    if (!resp.ok) issues = [makeIssue('server_error', 'Fallo de conexion: ' + (resp.error || 'desconocido'))];

    const pageRow = {
      crawl_id: crawlId, url,
      status_code: resp.statusCode, content_type: resp.contentType,
      response_time_ms: resp.responseTimeMs, size_bytes: resp.sizeBytes, depth,
      title: metrics.title, title_length: metrics.titleLength,
      meta_description: metrics.metaDesc, meta_description_length: metrics.metaDescLength,
      h1: metrics.h1s[0] || '', h1_count: metrics.h1s.length, word_count: metrics.wordCount,
      canonical: metrics.canonical, meta_robots: metrics.metaRobots,
      indexable: isIndexable(metrics, respMeta) ? 1 : 0,
      images_count: metrics.imagesCount, images_missing_alt: metrics.imagesMissingAlt,
      internal_links: metrics.internalLinks.length, external_links: metrics.externalLinks.length,
      og_present: metrics.ogPresent ? 1 : 0, twitter_present: metrics.twitterPresent ? 1 : 0,
      schema_present: metrics.schemaPresent ? 1 : 0, lang: metrics.lang,
      has_viewport: metrics.hasViewport ? 1 : 0, is_https: metrics.isHttps ? 1 : 0,
      page_issues: 0,
      lcp: resp.cwv ? resp.cwv.lcp : null,
      cls: resp.cwv ? resp.cwv.cls : null,
      tbt: resp.cwv ? resp.cwv.tbt : null,
      fcp: resp.cwv ? resp.cwv.fcp : null,
      ttfb: resp.cwv ? resp.cwv.ttfb : null,
      rendered: render ? 1 : 0,
      raw_word_count: rawMetrics ? rawMetrics.wordCount : null,
      raw_links: rawMetrics ? rawMetrics.internalLinks.length : null,
      // HTML guardado por pagina para poder inspeccionarlo/compararlo en la UI.
      raw_html: truncHtml(renderedOk ? rawHtml : (isHtml ? resp.body : null)),
      rendered_html: renderedOk ? truncHtml(resp.body) : null,
      data: JSON.stringify({
        headings: metrics.headings,
        schemaTypes: metrics.schemaTypes,
        hreflangCount: metrics.hreflangCount,
        redirectChainLength: respMeta.redirectChainLength,
        externalLinksList: metrics.externalLinks.slice(0, 50).map((l) => l.href),
        imagesMissingAltList: metrics.images.filter((i) => i.alt === undefined || i.alt.trim() === '').slice(0, 50).map((i) => i.src),
        mixedResources: metrics.mixedResources.slice(0, 50),
      }),
    };

    visitedPages.push({ metrics, resp: respMeta, pageRow, issues, url });
    return metrics.internalLinks;
  }

  try {
    // --- robots.txt: descubrir sitemaps y reglas de bloqueo ---
    onProgress({ phase: 'robots', crawled: 0, queued: 0, url: 'leyendo robots.txt' });
    let robots = { exists: false, disallow: [], allow: [], sitemaps: [] };
    try { robots = await fetchRobots(origin); } catch { /* sin robots */ }

    // --- Navegador headless (modo render) ---
    if (render) {
      onProgress({ phase: 'browser', crawled: 0, queued: 0, url: 'iniciando navegador headless' });
      try { browser = await launchBrowser(); }
      catch (e) { browser = null; /* sin navegador: se cae a fetch */ }
    }

    // --- Rastreo BFS por niveles, con concurrencia dentro de cada nivel ---
    let level = [{ url: normStart, depth: 0 }];
    while (level.length && visitedPages.length < maxPages && Date.now() < CRAWL_DEADLINE) {
      const slots = maxPages - visitedPages.length;
      const batch = level.slice(0, slots);
      const nextLevel = new Map();

      await mapLimit(batch, CRAWL_CONCURRENCY, async ({ url, depth }) => {
        onProgress({ phase: 'crawl', crawled: visitedPages.length, queued: level.length, url });
        const internalLinks = await processPage(url, depth);
        if (depth + 1 > maxDepth) return;
        for (const link of internalLinks) {
          const norm = normalizeUrl(link.href);
          if (!norm) continue;
          try { if (new URL(norm).origin !== origin) continue; } catch { continue; }
          if (!seen.has(norm) && seen.size < maxPages * 5) {
            seen.add(norm);
            nextLevel.set(norm, depth + 1);
          }
        }
      });

      level = [...nextLevel.entries()].map(([url, depth]) => ({ url, depth }));
    }
    // El rastreo se considera "completo" solo si agotamos la cola de enlaces
    // (no cortado por maxPages ni por el deadline global). Necesario para no
    // reportar falsas paginas huerfanas cuando solo se rastreo una parte del sitio.
    const crawlComplete = visitedPages.length < maxPages && Date.now() < CRAWL_DEADLINE;

    // --- Verificacion de enlaces rotos (timeout, concurrencia, tope y deadline) ---
    const toCheck = new Set();
    for (const vp of visitedPages) {
      const links = checkExternalLinks ? vp.metrics.links : vp.metrics.internalLinks;
      for (const link of links) {
        const norm = normalizeUrl(link.href) || link.href;
        if (link.type === 'internal' && internalStatus.has(norm)) continue;
        toCheck.add(link.href);
      }
    }
    let uniqueLinks = [...toCheck];
    const totalLinks = uniqueLinks.length;
    if (uniqueLinks.length > MAX_LINK_CHECKS) uniqueLinks = uniqueLinks.slice(0, MAX_LINK_CHECKS);
    const linkDeadline = Date.now() + LINK_TIME_BUDGET;
    let checkedLinks = 0;
    onProgress({ phase: 'links', crawled: visitedPages.length, queued: uniqueLinks.length, url: `verificando ${uniqueLinks.length}${totalLinks > uniqueLinks.length ? ' de ' + totalLinks : ''} enlaces` });
    await mapLimit(uniqueLinks, LINK_CONCURRENCY, async (href) => {
      if (Date.now() > linkDeadline) return;
      await checkLink(href, linkStatusCache);
      checkedLinks++;
      if (checkedLinks % 10 === 0 || checkedLinks === uniqueLinks.length) {
        onProgress({ phase: 'links', crawled: visitedPages.length, queued: uniqueLinks.length - checkedLinks, url: `verificando enlaces (${checkedLinks}/${uniqueLinks.length})` });
      }
    });

    for (const vp of visitedPages) {
      const links = checkExternalLinks ? vp.metrics.links : vp.metrics.internalLinks;
      const seenTargets = new Set();
      for (const link of links) {
        const norm = normalizeUrl(link.href) || link.href;
        if (seenTargets.has(norm)) continue;
        seenTargets.add(norm);
        let status;
        if (link.type === 'internal' && internalStatus.has(norm)) status = internalStatus.get(norm);
        else if (linkStatusCache.has(link.href)) status = linkStatusCache.get(link.href);
        else continue; // no verificado: no se reporta
        if (isBrokenStatus(status)) vp.issues.push(makeIssue('broken_link', `${link.href} (${status})`));
      }
    }

    // --- Verificacion de imagenes rotas (tope y deadline propios) ---
    const imgToCheck = new Set();
    for (const vp of visitedPages) for (const u of vp.metrics.imageUrls) imgToCheck.add(u);
    let uniqueImgs = [...imgToCheck];
    if (uniqueImgs.length > MAX_IMAGE_CHECKS) uniqueImgs = uniqueImgs.slice(0, MAX_IMAGE_CHECKS);
    if (uniqueImgs.length) {
      onProgress({ phase: 'images', crawled: visitedPages.length, queued: uniqueImgs.length, url: `verificando ${uniqueImgs.length} imagenes` });
      const imgDeadline = Date.now() + 20 * 1000;
      await mapLimit(uniqueImgs, LINK_CONCURRENCY, async (href) => {
        if (Date.now() > imgDeadline) return;
        await checkLink(href, linkStatusCache);
      });
      for (const vp of visitedPages) {
        let broken = 0;
        for (const u of vp.metrics.imageUrls) {
          const st = linkStatusCache.get(u);
          if (st !== undefined && isBrokenStatus(st)) broken++;
        }
        if (broken > 0) vp.issues.push(makeIssue('broken_image', `${broken} imagen(es) no cargan`));
      }
    }

    // --- robots.txt: paginas indexables bloqueadas por Disallow ---
    if (robots.exists && (robots.disallow.length || robots.allow.length)) {
      for (const vp of visitedPages) {
        if (vp.pageRow.indexable !== 1) continue;
        let pathname;
        try { pathname = new URL(vp.url).pathname; } catch { continue; }
        if (isPathBlocked(pathname, robots)) vp.issues.push(makeIssue('blocked_by_robots', pathname));
      }
    }

    // --- Chequeos a nivel de sitio: titulos / descripciones duplicadas ---
    onProgress({ phase: 'site', crawled: visitedPages.length, queued: 0, url: 'chequeos de sitio' });
    const titleMap = new Map();
    const descMap = new Map();
    for (const vp of visitedPages) {
      if (vp.pageRow.indexable !== 1) continue;
      const t = vp.metrics.title.trim();
      const d = vp.metrics.metaDesc.trim();
      if (t) titleMap.set(t, (titleMap.get(t) || []).concat(vp));
      if (d) descMap.set(d, (descMap.get(d) || []).concat(vp));
    }
    for (const [, group] of titleMap) {
      if (group.length > 1) for (const vp of group) vp.issues.push(makeIssue('title_duplicate', `Compartido por ${group.length} paginas`));
    }
    for (const [, group] of descMap) {
      if (group.length > 1) for (const vp of group) vp.issues.push(makeIssue('desc_duplicate', `Compartida por ${group.length} paginas`));
    }

    // --- Sitemap: descubrimiento y contraste (huerfanas / ausentes) ---
    const siteIssues = [];
    let sitemapUrls = new Set();
    const sitemapSources = robots.sitemaps.length ? robots.sitemaps : [origin + '/sitemap.xml'];
    try { sitemapUrls = await fetchSitemapUrls(sitemapSources, { deadlineMs: 18000 }); } catch { /* sin sitemap */ }

    if (!robots.exists) siteIssues.push(makeIssue('robots_missing', origin + '/robots.txt'));
    if (sitemapUrls.size === 0) {
      siteIssues.push(makeIssue('sitemap_missing', sitemapSources[0]));
    } else {
      // Paginas indexables rastreadas que NO estan en el sitemap.
      for (const vp of visitedPages) {
        if (vp.pageRow.indexable !== 1) continue;
        const norm = normalizeUrl(vp.url);
        if (norm && !sitemapUrls.has(norm)) vp.issues.push(makeIssue('not_in_sitemap', vp.url));
      }
      // URLs del sitemap que el crawl nunca descubrio por enlaces internos (huerfanas).
      // Solo fiable si el rastreo fue completo: con un crawl truncado por limite de
      // paginas no sabemos si esas URLs estan enlazadas en paginas no visitadas.
      if (crawlComplete) {
        let orphanCount = 0;
        for (const smUrl of sitemapUrls) {
          if (!seen.has(smUrl) && orphanCount < 50) {
            siteIssues.push(makeIssue('orphan_page', smUrl));
            orphanCount++;
          }
        }
      }
    }

    // --- Persistencia ---
    store.tx(() => {
      for (const vp of visitedPages) {
        vp.pageRow.page_issues = vp.issues.length;
        const pageId = store.insertPage(vp.pageRow);
        for (const issue of vp.issues) {
          store.insertIssue(crawlId, pageId, vp.url, issue);
          allIssues.push(issue);
        }
        for (const link of vp.metrics.links) {
          const norm = normalizeUrl(link.href) || link.href;
          const status = internalStatus.get(norm) ?? linkStatusCache.get(link.href) ?? null;
          store.insertLink(crawlId, vp.url, link.href, link.type, status, link.anchor);
        }
      }
      for (const issue of siteIssues) {
        store.insertIssue(crawlId, null, origin, issue);
        allIssues.push(issue);
      }
    });

    const counts = {
      critical: allIssues.filter((i) => i.severity === 'critical').length,
      warning: allIssues.filter((i) => i.severity === 'warning').length,
      notice: allIssues.filter((i) => i.severity === 'notice').length,
    };
    const score = computeScore(visitedPages.length, counts);

    store.finishCrawl(crawlId, {
      status: 'done',
      pages_count: visitedPages.length,
      issues_count: allIssues.length,
      critical_count: counts.critical,
      warning_count: counts.warning,
      notice_count: counts.notice,
      score,
    });

    onProgress({ phase: 'done', crawled: visitedPages.length, queued: 0, url: '', score });
    return { crawlId, pages: visitedPages.length, issues: allIssues.length, score };
  } catch (e) {
    store.finishCrawl(crawlId, {
      status: 'error',
      pages_count: visitedPages.length,
      issues_count: allIssues.length,
      critical_count: 0, warning_count: 0, notice_count: 0,
      score: null,
      error: e.message,
    });
    throw e;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* ya cerrado */ } }
  }
}
