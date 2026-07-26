// Consultas de lectura para la API: sitios, historial, detalle de auditoria,
// agrupacion de issues y diff entre dos auditorias.
import { db } from './db.js';
import { RULE_INFO } from './rules.js';

export function listSites() {
  return db.prepare(`
    SELECT s.*,
      (SELECT COUNT(*) FROM crawls c WHERE c.site_id = s.id) AS crawls_count,
      (SELECT score FROM crawls c WHERE c.site_id = s.id AND c.status='done' ORDER BY c.id DESC LIMIT 1) AS last_score,
      (SELECT started_at FROM crawls c WHERE c.site_id = s.id ORDER BY c.id DESC LIMIT 1) AS last_crawl_at
    FROM sites s ORDER BY last_crawl_at DESC
  `).all();
}

export function siteHistory(siteId) {
  return db.prepare(`
    SELECT id, started_at, finished_at, status, pages_count, issues_count,
           critical_count, warning_count, notice_count, score
    FROM crawls WHERE site_id = ? ORDER BY id DESC
  `).all(siteId);
}

export function getCrawl(crawlId) {
  const crawl = db.prepare(`
    SELECT c.*, s.base_url FROM crawls c JOIN sites s ON s.id = c.site_id WHERE c.id = ?
  `).get(crawlId);
  return crawl;
}

export function latestCrawlForSite(siteId) {
  return db.prepare(`SELECT * FROM crawls WHERE site_id = ? AND status='done' ORDER BY id DESC LIMIT 1`).get(siteId);
}

export function crawlPages(crawlId) {
  return db.prepare(`
    SELECT id, url, status_code, response_time_ms, size_bytes, depth, title, title_length,
           meta_description, meta_description_length, h1, h1_count, word_count, canonical,
           meta_robots, indexable, images_count, images_missing_alt, internal_links,
           external_links, og_present, schema_present, lang, has_viewport, is_https, page_issues,
           lcp, cls, tbt, fcp, ttfb, rendered, raw_word_count, raw_links
    FROM pages WHERE crawl_id = ? ORDER BY page_issues DESC, url
  `).all(crawlId);
}

export function pageDetail(pageId) {
  const page = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
  if (!page) return null;
  const issues = db.prepare('SELECT code, category, severity, message FROM issues WHERE page_id = ?').all(pageId);
  // No se envia el HTML completo aqui (puede pesar MB); se sirve aparte on-demand.
  const has_raw_html = !!page.raw_html;
  const has_rendered_html = !!page.rendered_html;
  delete page.raw_html;
  delete page.rendered_html;
  return { ...page, data: page.data ? JSON.parse(page.data) : {}, issues, has_raw_html, has_rendered_html };
}

// Devuelve el HTML crudo o renderizado de una pagina (para inspeccion en la UI).
export function getPageHtml(pageId, type) {
  const col = type === 'rendered' ? 'rendered_html' : 'raw_html';
  const row = db.prepare(`SELECT ${col} AS html FROM pages WHERE id = ?`).get(pageId);
  return row ? row.html : null;
}

// Agrupa issues por codigo para la vista de "Issues".
export function issuesSummary(crawlId) {
  const rows = db.prepare(`
    SELECT code, category, severity, COUNT(*) AS count
    FROM issues WHERE crawl_id = ?
    GROUP BY code, category, severity
    ORDER BY
      CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
      count DESC
  `).all(crawlId);
  return rows.map((r) => ({ ...r, label: RULE_INFO[r.code]?.label ?? r.code }));
}

export function issuesByCode(crawlId, code) {
  return db.prepare(`
    SELECT url, message FROM issues WHERE crawl_id = ? AND code = ? ORDER BY url LIMIT 500
  `).all(crawlId, code);
}

// Diff entre dos auditorias del mismo sitio: issues nuevos, resueltos y comparativa.
export function diffCrawls(baseId, headId) {
  const base = getCrawl(baseId);
  const head = getCrawl(headId);
  if (!base || !head) return null;

  const key = (r) => r.code + '|' + r.url;
  const baseIssues = db.prepare('SELECT code, url, severity, message FROM issues WHERE crawl_id = ?').all(baseId);
  const headIssues = db.prepare('SELECT code, url, severity, message FROM issues WHERE crawl_id = ?').all(headId);

  const baseSet = new Map(baseIssues.map((r) => [key(r), r]));
  const headSet = new Map(headIssues.map((r) => [key(r), r]));

  const fixed = [];
  const added = [];
  for (const [k, r] of baseSet) if (!headSet.has(k)) fixed.push({ ...r, label: RULE_INFO[r.code]?.label ?? r.code });
  for (const [k, r] of headSet) if (!baseSet.has(k)) added.push({ ...r, label: RULE_INFO[r.code]?.label ?? r.code });

  return {
    base: { id: base.id, started_at: base.started_at, score: base.score, issues: base.issues_count, pages: base.pages_count },
    head: { id: head.id, started_at: head.started_at, score: head.score, issues: head.issues_count, pages: head.pages_count },
    score_delta: (head.score ?? 0) - (base.score ?? 0),
    added,
    fixed,
  };
}

export function crawlOverview(crawlId) {
  const crawl = getCrawl(crawlId);
  if (!crawl) return null;
  const issues = issuesSummary(crawlId);
  const byCategory = {};
  for (const i of issues) {
    byCategory[i.category] = (byCategory[i.category] || 0) + i.count;
  }
  const pageStats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN indexable=1 THEN 1 ELSE 0 END) AS indexable,
      SUM(CASE WHEN status_code>=400 THEN 1 ELSE 0 END) AS errors,
      SUM(CASE WHEN status_code>=300 AND status_code<400 THEN 1 ELSE 0 END) AS redirects,
      AVG(response_time_ms) AS avg_response,
      AVG(word_count) AS avg_words
    FROM pages WHERE crawl_id = ?
  `).get(crawlId);
  // Promedios de Core Web Vitals (solo si la auditoria fue en modo render).
  // NULLIF(...,0) excluye las paginas donde una metrica no se pudo medir (0),
  // para que no sesguen el promedio.
  const cwv = crawl.rendered ? db.prepare(`
    SELECT AVG(NULLIF(lcp,0)) AS lcp, AVG(cls) AS cls, AVG(tbt) AS tbt,
           AVG(NULLIF(fcp,0)) AS fcp, AVG(NULLIF(ttfb,0)) AS ttfb,
           COUNT(NULLIF(lcp,0)) AS n
    FROM pages WHERE crawl_id = ? AND rendered = 1
  `).get(crawlId) : null;

  // Impacto del JavaScript: compara el contenido renderizado con el HTML crudo.
  const jsImpact = crawl.rendered ? db.prepare(`
    SELECT
      SUM(word_count) AS words_rendered,
      SUM(COALESCE(raw_word_count,0)) AS words_raw,
      SUM(internal_links) AS links_rendered,
      SUM(COALESCE(raw_links,0)) AS links_raw,
      SUM(CASE WHEN raw_word_count IS NOT NULL AND word_count - raw_word_count > 50 THEN 1 ELSE 0 END) AS pages_js_dependent,
      COUNT(raw_word_count) AS n
    FROM pages WHERE crawl_id = ? AND rendered = 1
  `).get(crawlId) : null;

  return { crawl, issues, byCategory, pageStats, cwv, jsImpact };
}
