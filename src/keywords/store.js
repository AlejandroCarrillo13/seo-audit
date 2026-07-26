// Capa de datos del modulo de Keywords. Reutiliza la MISMA base SQLite (seo.db)
// que las auditorias, para tener todo el historial SEO en un solo lugar.
//
// Modelo:
//   kw_projects   -> un proyecto de seguimiento = dominio + pais + idioma
//   kw_keywords   -> cada palabra clave que se sigue en un proyecto
//   kw_rankings   -> snapshot historico (posicion/clics/impresiones por fecha)
//   kw_ideas      -> ideas descubiertas (autocomplete, related, etc.) sin seguir aun
//
// La tabla kw_rankings es la que da las graficas de evolucion, igual que
// `crawls` da la evolucion del score en las auditorias.
import { db, tx } from '../db.js';
import { readFileSync, existsSync } from 'node:fs';

db.exec(`
CREATE TABLE IF NOT EXISTS kw_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'co',   -- codigo ISO pais (SERP localizado)
  language TEXT NOT NULL DEFAULT 'es',
  source TEXT NOT NULL DEFAULT 'gsc',   -- 'gsc' | 'dataforseo' | 'manual'
  created_at TEXT NOT NULL,
  UNIQUE(domain, country, language)
);

CREATE TABLE IF NOT EXISTS kw_keywords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  term TEXT NOT NULL,
  volume INTEGER,          -- volumen de busqueda mensual (si la fuente lo da)
  difficulty INTEGER,      -- 0-100 (estimada o de la API)
  cpc REAL,                -- costo por clic aproximado
  intent TEXT,             -- informational | navigational | commercial | transactional
  tracked INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES kw_projects(id),
  UNIQUE(project_id, term)
);

CREATE TABLE IF NOT EXISTS kw_rankings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword_id INTEGER NOT NULL,
  checked_at TEXT NOT NULL,       -- fecha del snapshot (YYYY-MM-DD)
  position REAL,                  -- posicion media en el SERP (1 = mejor)
  url TEXT,                       -- la URL del dominio que rankea
  clicks INTEGER,                 -- de GSC
  impressions INTEGER,            -- de GSC
  ctr REAL,                       -- de GSC
  FOREIGN KEY (keyword_id) REFERENCES kw_keywords(id)
);

CREATE TABLE IF NOT EXISTS kw_ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER,
  seed TEXT NOT NULL,             -- termino semilla del que salio
  term TEXT NOT NULL,             -- la idea descubierta
  origin TEXT NOT NULL,           -- 'autocomplete' | 'related' | 'paa'
  volume INTEGER,
  discovered_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kw_keywords_project ON kw_keywords(project_id);
CREATE INDEX IF NOT EXISTS idx_kw_rankings_keyword ON kw_rankings(keyword_id, checked_at);
CREATE INDEX IF NOT EXISTS idx_kw_ideas_project ON kw_ideas(project_id, seed);
`);

// Migracion suave: columna de indice de popularidad de Google Trends (0-100).
try { db.exec('ALTER TABLE kw_keywords ADD COLUMN trend INTEGER'); } catch { /* ya existe */ }

const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);

// ---- Proyectos ----

export function getOrCreateProject({ domain, country = 'co', language = 'es', source = 'gsc' }) {
  const d = domain.replace(/^https?:\/\//, '').replace(/\/+$/, '').toLowerCase();
  const existing = db
    .prepare('SELECT * FROM kw_projects WHERE domain = ? AND country = ? AND language = ?')
    .get(d, country, language);
  if (existing) return existing;
  const info = db
    .prepare('INSERT INTO kw_projects (domain, country, language, source, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(d, country, language, source, now());
  return db.prepare('SELECT * FROM kw_projects WHERE id = ?').get(info.lastInsertRowid);
}

export function listProjects() {
  return db.prepare(`
    SELECT p.*, COUNT(k.id) AS keywords_count
    FROM kw_projects p
    LEFT JOIN kw_keywords k ON k.project_id = p.id AND k.tracked = 1
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `).all();
}

// ---- Keywords ----

const upsertKeywordStmt = db.prepare(`
  INSERT INTO kw_keywords (project_id, term, volume, difficulty, cpc, intent, tracked, created_at)
  VALUES (@project_id, @term, @volume, @difficulty, @cpc, @intent, 1, @created_at)
  ON CONFLICT(project_id, term) DO UPDATE SET
    volume     = COALESCE(excluded.volume, kw_keywords.volume),
    difficulty = COALESCE(excluded.difficulty, kw_keywords.difficulty),
    cpc        = COALESCE(excluded.cpc, kw_keywords.cpc),
    intent     = COALESCE(excluded.intent, kw_keywords.intent),
    tracked    = 1
`);

export function addKeywords(projectId, terms = []) {
  const rows = terms
    .map((t) => (typeof t === 'string' ? { term: t } : t))
    .map((t) => ({
      project_id: projectId,
      term: t.term.trim().toLowerCase(),
      volume: t.volume ?? null,
      difficulty: t.difficulty ?? null,
      cpc: t.cpc ?? null,
      intent: t.intent ?? null,
      created_at: now(),
    }))
    .filter((t) => t.term);
  tx(() => rows.forEach((r) => upsertKeywordStmt.run(r)));
  return rows.length;
}

// Devuelve keywords con su ultima posicion conocida y la variacion vs el snapshot previo.
export function listKeywords(projectId) {
  return db.prepare(`
    WITH ranked AS (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.keyword_id ORDER BY r.checked_at DESC, r.id DESC) AS rn
      FROM kw_rankings r
    )
    SELECT
      k.*,
      cur.position   AS position,
      cur.url        AS ranking_url,
      cur.clicks     AS clicks,
      cur.impressions AS impressions,
      cur.checked_at AS last_checked,
      prev.position  AS prev_position,
      (prev.position - cur.position) AS delta   -- positivo = subio (mejor posicion)
    FROM kw_keywords k
    LEFT JOIN ranked cur  ON cur.keyword_id = k.id AND cur.rn = 1
    LEFT JOIN ranked prev ON prev.keyword_id = k.id AND prev.rn = 2
    WHERE k.project_id = ? AND k.tracked = 1
    ORDER BY (cur.position IS NULL), cur.position ASC
  `).all(projectId);
}

// Guarda el indice de tendencia (Google Trends) de varias keywords por termino.
const setTrendStmt = db.prepare('UPDATE kw_keywords SET trend = ? WHERE project_id = ? AND term = ?');
export function setKeywordTrends(projectId, scores) {
  tx(() => {
    for (const [term, score] of Object.entries(scores)) setTrendStmt.run(score, projectId, term.trim().toLowerCase());
  });
  return Object.keys(scores).length;
}

// Serie temporal de una keyword para graficar su evolucion.
export function keywordHistory(keywordId) {
  return db.prepare(`
    SELECT checked_at, position, clicks, impressions, ctr, url
    FROM kw_rankings WHERE keyword_id = ? ORDER BY checked_at ASC
  `).all(keywordId);
}

// ---- Rankings (snapshots) ----

const insertRankingStmt = db.prepare(`
  INSERT INTO kw_rankings (keyword_id, checked_at, position, url, clicks, impressions, ctr)
  VALUES (@keyword_id, @checked_at, @position, @url, @clicks, @impressions, @ctr)
`);

const deleteDayStmt = db.prepare('DELETE FROM kw_rankings WHERE keyword_id = ? AND checked_at = ?');

// Guarda un snapshot de posiciones. rows: [{ term, position, url, clicks, impressions, ctr }]
// Un solo snapshot por keyword por dia: si ya existe uno para esa fecha, se
// reemplaza (re-sincronizar el mismo dia actualiza, no duplica).
export function saveRankingSnapshot(projectId, rows, checkedAt = today()) {
  const kwByTerm = new Map(
    db.prepare('SELECT id, term FROM kw_keywords WHERE project_id = ?').all(projectId).map((k) => [k.term, k.id])
  );
  return tx(() => {
    let saved = 0;
    for (const r of rows) {
      const kid = kwByTerm.get(r.term.trim().toLowerCase());
      if (!kid) continue;
      deleteDayStmt.run(kid, checkedAt); // evita duplicados del mismo dia
      insertRankingStmt.run({
        keyword_id: kid,
        checked_at: checkedAt,
        position: r.position ?? null,
        url: r.url ?? null,
        clicks: r.clicks ?? null,
        impressions: r.impressions ?? null,
        ctr: r.ctr ?? null,
      });
      saved++;
    }
    return saved;
  });
}

// ---- Ideas ----

const insertIdeaStmt = db.prepare(`
  INSERT INTO kw_ideas (project_id, seed, term, origin, volume, discovered_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

export function saveIdeas(projectId, seed, ideas, origin = 'autocomplete') {
  const ts = now();
  tx(() => {
    for (const it of ideas) {
      const term = (typeof it === 'string' ? it : it.term).trim().toLowerCase();
      if (!term) continue;
      insertIdeaStmt.run(projectId ?? null, seed, term, origin, it.volume ?? null, ts);
    }
  });
  return ideas.length;
}

// ---- Export / Import (portabilidad de datos entre computadores) ----
// IMPORTANTE: NO incluye kw_settings (credenciales GSC/SerpApi/DataForSEO). Esas
// se vuelven a configurar en cada equipo desde Conexiones. Solo viajan los datos
// de trabajo: proyectos, keywords, historial de posiciones e ideas.

export function exportData() {
  return {
    version: 1,
    exported_at: now(),
    projects: db.prepare('SELECT id, domain, country, language, source, created_at FROM kw_projects').all(),
    keywords: db.prepare('SELECT id, project_id, term, volume, difficulty, cpc, intent, tracked, trend, created_at FROM kw_keywords').all(),
    rankings: db.prepare('SELECT keyword_id, checked_at, position, url, clicks, impressions, ctr FROM kw_rankings').all(),
    ideas: db.prepare('SELECT project_id, seed, term, origin, volume, discovered_at FROM kw_ideas').all(),
  };
}

const setTrendByIdStmt = db.prepare('UPDATE kw_keywords SET trend = ? WHERE id = ?');
const findKeywordStmt = db.prepare('SELECT id FROM kw_keywords WHERE project_id = ? AND term = ?');

// Importa un export. Remapea los ids viejos a los del equipo actual (por
// dominio y por termino), asi funciona aunque la BD destino ya tenga datos.
export function importData(data) {
  if (!data || !Array.isArray(data.projects)) throw new Error('Formato de datos invalido');
  return tx(() => {
    const projMap = new Map();
    for (const p of data.projects) {
      const np = getOrCreateProject({ domain: p.domain, country: p.country, language: p.language, source: p.source });
      projMap.set(p.id, np.id);
    }
    const kwMap = new Map();
    for (const k of data.keywords || []) {
      const pid = projMap.get(k.project_id);
      if (!pid) continue;
      const term = k.term.trim().toLowerCase();
      upsertKeywordStmt.run({
        project_id: pid, term, volume: k.volume ?? null, difficulty: k.difficulty ?? null,
        cpc: k.cpc ?? null, intent: k.intent ?? null, created_at: k.created_at || now(),
      });
      const row = findKeywordStmt.get(pid, term);
      if (row) {
        kwMap.set(k.id, row.id);
        if (k.trend != null) setTrendByIdStmt.run(k.trend, row.id);
      }
    }
    let rc = 0;
    for (const r of data.rankings || []) {
      const kid = kwMap.get(r.keyword_id);
      if (!kid) continue;
      deleteDayStmt.run(kid, r.checked_at); // un snapshot por dia (no duplica)
      insertRankingStmt.run({
        keyword_id: kid, checked_at: r.checked_at, position: r.position ?? null, url: r.url ?? null,
        clicks: r.clicks ?? null, impressions: r.impressions ?? null, ctr: r.ctr ?? null,
      });
      rc++;
    }
    for (const it of data.ideas || []) {
      insertIdeaStmt.run(projMap.get(it.project_id) ?? null, it.seed, it.term, it.origin, it.volume ?? null, it.discovered_at || now());
    }
    return { projects: projMap.size, keywords: kwMap.size, rankings: rc };
  });
}

// Al arrancar en un equipo nuevo: si no hay proyectos y existe un archivo de
// datos versionado en el repo, lo carga solo. Asi "clonar + npm start" ya trae todo.
export function autoSeedIfEmpty(filePath) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM kw_projects').get().c;
  if (count > 0) return { seeded: false, reason: 'ya hay datos' };
  if (!existsSync(filePath)) return { seeded: false, reason: 'sin archivo de datos' };
  try {
    const r = importData(JSON.parse(readFileSync(filePath, 'utf8')));
    return { seeded: true, ...r };
  } catch (e) {
    return { seeded: false, reason: e.message };
  }
}
