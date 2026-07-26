// Capa de base de datos: SQLite nativo de Node 24 (sin dependencias nativas).
// Guarda sitios, auditorias (crawls), paginas, issues y enlaces para llevar historial.
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'seo.db'));

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  base_url TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  pages_count INTEGER DEFAULT 0,
  issues_count INTEGER DEFAULT 0,
  critical_count INTEGER DEFAULT 0,
  warning_count INTEGER DEFAULT 0,
  notice_count INTEGER DEFAULT 0,
  score INTEGER,
  config TEXT,
  error TEXT,
  FOREIGN KEY (site_id) REFERENCES sites(id)
);

CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  status_code INTEGER,
  content_type TEXT,
  response_time_ms INTEGER,
  size_bytes INTEGER,
  depth INTEGER,
  title TEXT,
  title_length INTEGER,
  meta_description TEXT,
  meta_description_length INTEGER,
  h1 TEXT,
  h1_count INTEGER,
  word_count INTEGER,
  canonical TEXT,
  meta_robots TEXT,
  indexable INTEGER,
  images_count INTEGER,
  images_missing_alt INTEGER,
  internal_links INTEGER,
  external_links INTEGER,
  og_present INTEGER,
  twitter_present INTEGER,
  schema_present INTEGER,
  lang TEXT,
  has_viewport INTEGER,
  is_https INTEGER,
  page_issues INTEGER DEFAULT 0,
  data TEXT,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id INTEGER NOT NULL,
  page_id INTEGER,
  url TEXT NOT NULL,
  code TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crawl_id INTEGER NOT NULL,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  type TEXT,
  status_code INTEGER,
  anchor TEXT,
  FOREIGN KEY (crawl_id) REFERENCES crawls(id)
);

CREATE INDEX IF NOT EXISTS idx_pages_crawl ON pages(crawl_id);
CREATE INDEX IF NOT EXISTS idx_issues_crawl ON issues(crawl_id);
CREATE INDEX IF NOT EXISTS idx_issues_code ON issues(crawl_id, code);
CREATE INDEX IF NOT EXISTS idx_links_crawl ON links(crawl_id);
CREATE INDEX IF NOT EXISTS idx_crawls_site ON crawls(site_id);
`);

// Migracion suave: agrega columnas nuevas a bases de datos ya existentes.
// (CREATE TABLE IF NOT EXISTS no altera tablas creadas por versiones anteriores.)
function addColumn(table, colDef) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`); } catch { /* ya existe */ }
}
addColumn('pages', 'lcp INTEGER');
addColumn('pages', 'cls REAL');
addColumn('pages', 'tbt INTEGER');
addColumn('pages', 'fcp INTEGER');
addColumn('pages', 'ttfb INTEGER');
addColumn('pages', 'rendered INTEGER DEFAULT 0');
addColumn('pages', 'raw_word_count INTEGER');   // palabras del HTML crudo (sin JS)
addColumn('pages', 'raw_links INTEGER');        // enlaces del HTML crudo (sin JS)
addColumn('pages', 'raw_html TEXT');            // HTML tal cual lo entrega el servidor
addColumn('pages', 'rendered_html TEXT');       // HTML tras ejecutar JS (modo render)
addColumn('crawls', 'rendered INTEGER DEFAULT 0');

// Al iniciar el proceso, marca como interrumpidas las auditorias que quedaron
// en estado "running" (por un reinicio o un cuelgue previo). Evita basura en la UI.
db.prepare(
  `UPDATE crawls SET status='error', error='Interrumpida (proceso reiniciado o cuelgue previo)', finished_at=?
   WHERE status='running'`
).run(new Date().toISOString());

// ---- Helpers de escritura ----

export function getOrCreateSite(baseUrl) {
  const existing = db.prepare('SELECT * FROM sites WHERE base_url = ?').get(baseUrl);
  if (existing) return existing;
  const now = new Date().toISOString();
  const info = db.prepare('INSERT INTO sites (base_url, created_at) VALUES (?, ?)').run(baseUrl, now);
  return db.prepare('SELECT * FROM sites WHERE id = ?').get(info.lastInsertRowid);
}

export function createCrawl(siteId, config) {
  const now = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO crawls (site_id, started_at, status, config, rendered) VALUES (?, ?, ?, ?, ?)')
    .run(siteId, now, 'running', JSON.stringify(config), config.render ? 1 : 0);
  return info.lastInsertRowid;
}

const insertPageStmt = db.prepare(`
  INSERT INTO pages (
    crawl_id, url, status_code, content_type, response_time_ms, size_bytes, depth,
    title, title_length, meta_description, meta_description_length, h1, h1_count,
    word_count, canonical, meta_robots, indexable, images_count, images_missing_alt,
    internal_links, external_links, og_present, twitter_present, schema_present,
    lang, has_viewport, is_https, page_issues, data,
    lcp, cls, tbt, fcp, ttfb, rendered, raw_word_count, raw_links, raw_html, rendered_html
  ) VALUES (
    @crawl_id, @url, @status_code, @content_type, @response_time_ms, @size_bytes, @depth,
    @title, @title_length, @meta_description, @meta_description_length, @h1, @h1_count,
    @word_count, @canonical, @meta_robots, @indexable, @images_count, @images_missing_alt,
    @internal_links, @external_links, @og_present, @twitter_present, @schema_present,
    @lang, @has_viewport, @is_https, @page_issues, @data,
    @lcp, @cls, @tbt, @fcp, @ttfb, @rendered, @raw_word_count, @raw_links, @raw_html, @rendered_html
  )
`);

export function insertPage(row) {
  const info = insertPageStmt.run(row);
  return info.lastInsertRowid;
}

const insertIssueStmt = db.prepare(`
  INSERT INTO issues (crawl_id, page_id, url, code, category, severity, message)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

export function insertIssue(crawlId, pageId, url, issue) {
  insertIssueStmt.run(crawlId, pageId, url, issue.code, issue.category, issue.severity, issue.message);
}

const insertLinkStmt = db.prepare(`
  INSERT INTO links (crawl_id, source_url, target_url, type, status_code, anchor)
  VALUES (?, ?, ?, ?, ?, ?)
`);

export function insertLink(crawlId, sourceUrl, targetUrl, type, statusCode, anchor) {
  insertLinkStmt.run(crawlId, sourceUrl, targetUrl, type, statusCode, anchor);
}

export function finishCrawl(crawlId, summary) {
  db.prepare(`
    UPDATE crawls SET
      finished_at = ?, status = ?, pages_count = ?, issues_count = ?,
      critical_count = ?, warning_count = ?, notice_count = ?, score = ?, error = ?
    WHERE id = ?
  `).run(
    new Date().toISOString(),
    summary.status,
    summary.pages_count,
    summary.issues_count,
    summary.critical_count,
    summary.warning_count,
    summary.notice_count,
    summary.score,
    summary.error ?? null,
    crawlId
  );
}

export const tx = (fn) => {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
};
