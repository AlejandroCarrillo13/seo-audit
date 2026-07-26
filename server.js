// Servidor HTTP: sirve el dashboard y expone la API REST.
// Las auditorias se corren en background y su progreso se transmite por SSE.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { runCrawl } from './src/crawler.js';
import * as q from './src/queries.js';
import * as kw from './src/keywords/store.js';
import { expandSeed } from './src/keywords/suggest.js';
import * as gsc from './src/keywords/gsc.js';
import * as dfs from './src/keywords/dataforseo.js';
import * as serp from './src/keywords/serpapi.js';
import * as settings from './src/keywords/settings.js';
import * as trends from './src/keywords/trends.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 4173;

// Red de seguridad: un error inesperado en una auditoria (p.ej. Chromium que se
// desconecta en modo render) NO debe tumbar todo el servidor. Se registra y la
// herramienta sigue viva para el resto de peticiones.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.stack ? err.stack : err);
});

app.use(express.json({ limit: '80mb' })); // export de keywords puede ser varios MB
app.use(express.static(join(__dirname, 'public')));

// Archivo de datos versionado (proyectos/keywords/historial, SIN credenciales).
// Se sube al repo; al clonar en otro equipo se carga solo si la BD esta vacia.
const SEED_FILE = join(__dirname, 'seed', 'keywords-export.json');

// Estado en memoria de auditorias en curso, para el streaming de progreso.
const running = new Map(); // jobId -> { progress, done, error, crawlId }

app.post('/api/audit', (req, res) => {
  const { url, maxPages, maxDepth, checkExternalLinks, render } = req.body || {};
  if (!url) return res.status(400).json({ error: 'Falta la URL' });
  let target = url.trim();
  if (!/^https?:\/\//i.test(target)) target = 'http://' + target;

  const jobId = 'job_' + Date.now();
  const job = { progress: { phase: 'start', crawled: 0, queued: 0, url: '' }, done: false, error: null, crawlId: null };
  running.set(jobId, job);

  runCrawl(target, {
    // En modo render se limita mas (cada pagina abre Chromium: cuida la RAM).
    maxPages: Math.min(Number(maxPages) || 100, render ? 200 : 2000),
    maxDepth: Number(maxDepth) || 10,
    checkExternalLinks: !!checkExternalLinks,
    render: !!render,
    // En modo render se da mas presupuesto de tiempo (Chromium es mas lento).
    timeBudgetMs: render ? 12 * 60 * 1000 : undefined,
    onProgress: (p) => { job.progress = p; if (p.crawlId) job.crawlId = p.crawlId; },
  })
    .then((r) => { job.done = true; job.crawlId = r.crawlId; job.result = r; })
    .catch((e) => { job.done = true; job.error = e.message; });

  res.json({ jobId });
});

// Server-Sent Events con el progreso de una auditoria.
app.get('/api/audit/:jobId/stream', (req, res) => {
  const job = running.get(req.params.jobId);
  if (!job) return res.status(404).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = () => res.write(`data: ${JSON.stringify({ ...job.progress, done: job.done, error: job.error, crawlId: job.crawlId, result: job.result })}\n\n`);
  send();
  const iv = setInterval(() => {
    send();
    if (job.done) {
      clearInterval(iv);
      res.end();
      setTimeout(() => running.delete(req.params.jobId), 60000);
    }
  }, 500);
  req.on('close', () => clearInterval(iv));
});

app.get('/api/sites', (req, res) => res.json(q.listSites()));
app.get('/api/sites/:id/history', (req, res) => res.json(q.siteHistory(Number(req.params.id))));
app.get('/api/crawls/:id', (req, res) => {
  const o = q.crawlOverview(Number(req.params.id));
  if (!o) return res.status(404).json({ error: 'no encontrado' });
  res.json(o);
});
app.get('/api/crawls/:id/pages', (req, res) => res.json(q.crawlPages(Number(req.params.id))));
app.get('/api/crawls/:id/issues/:code', (req, res) => res.json(q.issuesByCode(Number(req.params.id), req.params.code)));
app.get('/api/pages/:id', (req, res) => {
  const p = q.pageDetail(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'no encontrado' });
  res.json(p);
});
// HTML crudo o renderizado de una pagina (texto plano, servido on-demand).
app.get('/api/pages/:id/html/:type', (req, res) => {
  const html = q.getPageHtml(Number(req.params.id), req.params.type === 'rendered' ? 'rendered' : 'raw');
  if (html == null) return res.status(404).type('text/plain').send('(no disponible)');
  res.type('text/plain; charset=utf-8').send(html);
});
app.get('/api/diff', (req, res) => {
  const d = q.diffCrawls(Number(req.query.base), Number(req.query.head));
  if (!d) return res.status(404).json({ error: 'no encontrado' });
  res.json(d);
});

// ---------------- API de Keywords ----------------

// Que fuentes de datos estan disponibles (segun credenciales configuradas).
app.get('/api/kw/sources', (req, res) => {
  res.json({
    autocomplete: true,
    gsc: gsc.isConfigured(),
    dataforseo: dfs.isConfigured(),
    serpapi: serp.isConfigured(),
  });
});

// --- Conexiones: configurar las fuentes DESDE el programa (guardadas en la BD) ---

// Estado de cada conexion, sin exponer los secretos en claro.
app.get('/api/kw/connections', (req, res) => {
  res.json({
    gsc: {
      configured: gsc.isConfigured(),
      credentials_json: settings.getSetting('gsc.credentials_json') ? 'guardado ✓' : '',
      site_url: settings.getSetting('gsc.site_url') || '',
    },
    dataforseo: {
      configured: dfs.isConfigured(),
      login: settings.getSetting('dataforseo.login') || '',
      password: settings.mask(settings.getSetting('dataforseo.password')),
    },
    serpapi: {
      configured: serp.isConfigured(),
      api_key: settings.mask(settings.getSetting('serpapi.api_key')),
    },
  });
});

// Guardar credenciales de una fuente. Solo escribe los campos que llegan (no
// borra un secreto ya guardado si el campo viene vacio/enmascarado).
app.post('/api/kw/connections/:source', (req, res) => {
  const s = req.params.source;
  const b = req.body || {};
  const put = (key, val) => { if (val !== undefined && val !== null && val !== '' && !String(val).startsWith('••••')) settings.setSetting(key, val); };
  try {
    if (s === 'gsc') {
      if (b.credentials_json) {
        const raw = typeof b.credentials_json === 'string' ? b.credentials_json : JSON.stringify(b.credentials_json);
        JSON.parse(raw); // valida que sea JSON antes de guardar
        settings.setSetting('gsc.credentials_json', raw);
      }
      if (b.site_url !== undefined) settings.setSetting('gsc.site_url', b.site_url);
      gsc.resetClient();
    } else if (s === 'dataforseo') {
      put('dataforseo.login', b.login);
      put('dataforseo.password', b.password);
    } else if (s === 'serpapi') {
      put('serpapi.api_key', b.api_key);
    } else {
      return res.status(400).json({ error: 'fuente desconocida' });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'JSON invalido: ' + e.message });
  }
});

// Borrar la configuracion de una fuente.
app.delete('/api/kw/connections/:source', (req, res) => {
  const map = { gsc: ['gsc.credentials_json', 'gsc.site_url'], dataforseo: ['dataforseo.login', 'dataforseo.password'], serpapi: ['serpapi.api_key'] };
  (map[req.params.source] || []).forEach((k) => settings.deleteSetting(k));
  if (req.params.source === 'gsc') gsc.resetClient();
  res.json({ ok: true });
});

// Probar una conexion (hace una llamada real minima a la API).
app.post('/api/kw/connections/:source/test', async (req, res) => {
  try {
    const s = req.params.source;
    let result;
    if (s === 'gsc') result = await gsc.test();
    else if (s === 'dataforseo') result = await dfs.test();
    else if (s === 'serpapi') result = await serp.test();
    else return res.status(400).json({ ok: false, error: 'fuente desconocida' });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// Lista las propiedades de GSC a las que la cuenta de servicio tiene acceso
// (para importarlas como proyectos con un clic).
app.get('/api/kw/gsc/properties', async (req, res) => {
  try {
    res.json({ properties: await gsc.listProperties() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- Export / Import de datos (portabilidad entre computadores) ---

// Descarga un JSON con proyectos/keywords/historial/ideas (SIN credenciales).
app.get('/api/kw/export', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="keywords-export.json"');
  res.json(kw.exportData());
});

// Carga datos desde un JSON exportado (los fusiona con lo que ya haya).
app.post('/api/kw/import', (req, res) => {
  try {
    res.json(kw.importData(req.body));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Guarda el export dentro del repo (seed/keywords-export.json) para versionarlo
// y que al clonar en otro equipo se cargue solo.
app.post('/api/kw/export/save', (req, res) => {
  try {
    mkdirSync(dirname(SEED_FILE), { recursive: true });
    const data = kw.exportData();
    writeFileSync(SEED_FILE, JSON.stringify(data, null, 2), 'utf8');
    res.json({ ok: true, path: SEED_FILE, projects: data.projects.length, keywords: data.keywords.length, rankings: data.rankings.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Proyectos de seguimiento (dominio + pais + idioma).
app.get('/api/kw/projects', (req, res) => res.json(kw.listProjects()));
app.post('/api/kw/projects', (req, res) => {
  const { domain, country, language, source } = req.body || {};
  if (!domain) return res.status(400).json({ error: 'Falta el dominio' });
  res.json(kw.getOrCreateProject({ domain, country, language, source }));
});

// Keywords de un proyecto (con ultima posicion y variacion).
app.get('/api/kw/projects/:id/keywords', (req, res) => res.json(kw.listKeywords(Number(req.params.id))));
app.post('/api/kw/projects/:id/keywords', (req, res) => {
  const terms = req.body?.terms;
  if (!Array.isArray(terms) || !terms.length) return res.status(400).json({ error: 'Faltan las keywords' });
  const n = kw.addKeywords(Number(req.params.id), terms);
  res.json({ added: n });
});

// Evolucion historica de una keyword (para graficar).
app.get('/api/kw/keywords/:id/history', (req, res) => res.json(kw.keywordHistory(Number(req.params.id))));

// Descubrimiento de ideas gratis (Google Autocomplete).
app.post('/api/kw/suggest', async (req, res) => {
  const { seed, country = 'co', language = 'es', depth = 'basic', projectId } = req.body || {};
  if (!seed) return res.status(400).json({ error: 'Falta la semilla' });
  try {
    const ideas = await expandSeed(seed, { hl: language, gl: country, depth });
    if (projectId) kw.saveIdeas(Number(projectId), seed, ideas, 'autocomplete');
    res.json({ seed, count: ideas.length, ideas });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Sincroniza posiciones reales desde una fuente y guarda un snapshot historico.
app.post('/api/kw/projects/:id/sync', async (req, res) => {
  const projectId = Number(req.params.id);
  const project = kw.listProjects().find((p) => p.id === projectId);
  if (!project) return res.status(404).json({ error: 'proyecto no encontrado' });
  const source = req.body?.source || project.source;
  try {
    let rows = [];
    if (source === 'gsc') {
      rows = await gsc.fetchQueries({ domain: project.domain });
    } else if (source === 'dataforseo') {
      rows = await dfs.rankedKeywords({ domain: project.domain, location: project.country === 'co' ? 2170 : undefined, language: project.language });
    } else if (source === 'serpapi') {
      // SerpApi rastrea las keywords que ya sigues (1 busqueda por keyword).
      const terms = kw.listKeywords(projectId).map((k) => k.term);
      if (!terms.length) return res.status(400).json({ error: 'Agrega keywords antes de sincronizar con SerpApi (rastrea las que sigues)' });
      rows = await serp.rankTrack({ domain: project.domain, terms, gl: project.country, hl: project.language });
    } else {
      return res.status(400).json({ error: `fuente '${source}' no soporta sync automatico` });
    }
    // Da de alta cualquier keyword nueva que traiga la fuente y guarda el snapshot.
    kw.addKeywords(projectId, rows.map((r) => ({ term: r.term, volume: r.volume, difficulty: r.difficulty })));
    const saved = kw.saveRankingSnapshot(projectId, rows);
    res.json({ source, fetched: rows.length, saved });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Enriquecer con indice de popularidad de Google Trends (0-100, comparable).
// Gratis, pero acotado: Trends bloquea con muchas keywords, asi que se toman
// las top por impresiones (o las primeras) hasta un tope.
app.post('/api/kw/projects/:id/trends', async (req, res) => {
  const projectId = Number(req.params.id);
  const project = kw.listProjects().find((p) => p.id === projectId);
  if (!project) return res.status(404).json({ error: 'proyecto no encontrado' });
  const limit = Math.min(Number(req.body?.limit) || 25, 40);
  try {
    const all = kw.listKeywords(projectId);
    if (!all.length) return res.status(400).json({ error: 'Agrega keywords antes de calcular tendencia' });
    // Prioriza las mas vistas (impresiones); si no hay, usa el orden por defecto.
    const withImpr = all.filter((k) => k.impressions != null).sort((a, b) => b.impressions - a.impressions);
    const terms = (withImpr.length ? withImpr : all).slice(0, limit).map((k) => k.term);
    const geo = (project.country || '').toUpperCase();
    const hl = `${project.language || 'es'}-${geo}`;
    const scores = await trends.trendScores(terms, { geo, hl });
    const enriched = kw.setKeywordTrends(projectId, scores);
    res.json({ enriched, considered: terms.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// En un equipo nuevo (BD vacia), carga los datos versionados del repo.
const seed = kw.autoSeedIfEmpty(SEED_FILE);
if (seed.seeded) console.log(`  Datos cargados del repo: ${seed.projects} proyecto(s), ${seed.keywords} keyword(s), ${seed.rankings} snapshot(s).`);

app.listen(PORT, () => {
  console.log(`\n  SEO Audit corriendo en http://localhost:${PORT}\n`);
});
