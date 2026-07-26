// Dashboard SPA en JS puro. Maneja auditorias, historial, vistas y diff.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const api = (p, opts) => fetch('/api' + p, opts).then((r) => r.json());
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { siteId: null, crawlId: null, tab: 'overview', history: [], pages: [], overview: null, sort: { key: 'page_issues', dir: -1 }, filter: '' };

const SEV_COLORS = { critical: '#f43f5e', warning: '#f59e0b', notice: '#38bdf8' };

// ---------- Auditar ----------
$('#btn-audit').addEventListener('click', startAudit);
$('#in-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') startAudit(); });

async function startAudit() {
  const url = $('#in-url').value.trim();
  if (!url) return $('#in-url').focus();
  const body = {
    url,
    maxPages: Number($('#in-max').value) || 100,
    maxDepth: Number($('#in-depth').value) || 10,
    checkExternalLinks: $('#in-ext').checked,
    render: $('#in-render').checked,
  };
  $('#btn-audit').disabled = true;
  $('#overlay').classList.add('show');
  $('#prog-phase').textContent = 'Iniciando...';
  $('#prog-bar').style.width = '0%';

  const { jobId, error } = await api('/audit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (error) { alert(error); reset(); return; }

  let finished = false;
  const ev = new EventSource(`/api/audit/${jobId}/stream`);
  ev.onmessage = async (m) => {
    const p = JSON.parse(m.data);
    const phases = { start: 'Iniciando', robots: 'Leyendo robots.txt', browser: 'Iniciando navegador', crawl: 'Rastreando paginas', links: 'Verificando enlaces', images: 'Verificando imagenes', site: 'Chequeos de sitio', done: 'Completado' };
    $('#prog-phase').textContent = `${phases[p.phase] || p.phase} · ${p.crawled} paginas · ${p.queued} en cola`;
    const pct = body.maxPages ? Math.min(100, (p.crawled / body.maxPages) * 100) : 50;
    $('#prog-bar').style.width = (p.phase === 'done' ? 100 : Math.max(5, pct)) + '%';
    $('#prog-url').textContent = p.url || '';
    if (p.done && !finished) {
      finished = true;
      ev.close();
      reset();
      if (p.error) { alert('La auditoria fallo: ' + p.error); return; }
      await loadSites();
      if (p.crawlId) { openCrawl(p.crawlId); return; }
      // Fallback: sin crawlId, abre el sitio mas reciente.
      const sites = await api('/sites');
      if (sites[0]) openSite(sites[0].id);
    }
  };
  ev.onerror = () => {
    if (finished) return; // cierre normal del stream tras terminar: se ignora
    finished = true;
    ev.close();
    reset();
    alert('Se perdio la conexion con el servidor durante la auditoria. Verifica que el servidor siga corriendo e intenta de nuevo.');
  };

  function reset() { $('#btn-audit').disabled = false; $('#overlay').classList.remove('show'); }
}

// ---------- Sitios ----------
async function loadSites() {
  const sites = await api('/sites');
  const el = $('#sites');
  if (!sites.length) { el.innerHTML = '<div class="muted" style="font-size:12px">Aun no hay sitios.</div>'; return; }
  el.innerHTML = sites.map((s) => {
    const host = s.base_url.replace(/^https?:\/\//, '');
    const scoreTxt = s.last_score != null ? `Score ${s.last_score}` : '—';
    return `<div class="site-item ${s.id === state.siteId ? 'active' : ''}" data-id="${s.id}">
      <div style="min-width:0">
        <div class="host">${esc(host)}</div>
        <div class="meta">${s.crawls_count} auditoria(s) · ${esc(scoreTxt)}</div>
      </div>
      <span class="badge ${scoreBadge(s.last_score)}">${s.last_score ?? '—'}</span>
    </div>`;
  }).join('');
  $$('.site-item', el).forEach((it) => it.addEventListener('click', () => openSite(Number(it.dataset.id))));
}

function scoreBadge(score) {
  if (score == null) return 'notice';
  if (score >= 80) return 'ok';
  if (score >= 50) return 'warning';
  return 'critical';
}

async function openSite(siteId) {
  state.siteId = siteId;
  const history = await api(`/sites/${siteId}/history`);
  state.history = history;
  loadSites();
  const latest = history.find((h) => h.status === 'done') || history[0];
  if (latest) openCrawl(latest.id);
}

async function openCrawl(crawlId) {
  state.crawlId = crawlId;
  const overview = await api(`/crawls/${crawlId}`);
  state.overview = overview;
  state.siteId = overview.crawl.site_id;
  if (!state.history.length || state.history[0].site_id !== state.siteId) {
    state.history = await api(`/sites/${state.siteId}/history`);
  }
  state.pages = await api(`/crawls/${crawlId}/pages`);
  loadSites();
  render();
}

// ---------- Render principal ----------
function render() {
  const o = state.overview;
  if (!o) return;
  const c = o.crawl;
  const host = c.base_url.replace(/^https?:\/\//, '');
  const date = new Date(c.started_at).toLocaleString('es-CO');

  $('#main').innerHTML = `
    <div class="page-head">
      <div>
        <h1>${esc(host)}</h1>
        <div class="sub">Auditoria #${c.id} · ${esc(date)} · ${c.pages_count} paginas rastreadas ${c.rendered ? '<span class="badge ok">render JS</span>' : ''}</div>
      </div>
      <div>
        <select id="crawl-select" style="width:auto">
          ${state.history.map((h) => `<option value="${h.id}" ${h.id === c.id ? 'selected' : ''}>#${h.id} · ${new Date(h.started_at).toLocaleDateString('es-CO')} · score ${h.score ?? '—'}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="tabs">
      ${['overview', 'pages', 'issues', 'historial'].map((t) => `<div class="tab ${state.tab === t ? 'active' : ''}" data-tab="${t}">${tabLabel(t)}</div>`).join('')}
    </div>
    <div id="tab-body"></div>
  `;

  $('#crawl-select').addEventListener('change', (e) => openCrawl(Number(e.target.value)));
  $$('.tab').forEach((t) => t.addEventListener('click', () => { state.tab = t.dataset.tab; render(); }));
  renderTab();
}

function tabLabel(t) {
  return { overview: 'Resumen', pages: `Paginas (${state.pages.length})`, issues: 'Issues', historial: 'Historial' }[t];
}

function renderTab() {
  const body = $('#tab-body');
  if (state.tab === 'overview') body.innerHTML = viewOverview();
  else if (state.tab === 'pages') { body.innerHTML = viewPages(); wirePages(); }
  else if (state.tab === 'issues') { body.innerHTML = viewIssues(); wireIssues(); }
  else if (state.tab === 'historial') { body.innerHTML = viewHistory(); wireHistory(); }
}

// ---------- Vista: Resumen ----------
function viewOverview() {
  const o = state.overview;
  const c = o.crawl;
  const ps = o.pageStats;
  const total = c.critical_count + c.warning_count + c.notice_count || 1;
  const score = c.score ?? 0;
  const scoreColor = score >= 80 ? 'var(--good)' : score >= 50 ? 'var(--warning)' : 'var(--critical)';
  const cats = Object.entries(o.byCategory).sort((a, b) => b[1] - a[1]);

  return `
  <div class="grid cols-2" style="margin-bottom:16px">
    <div class="card score-card">
      <div class="gauge" style="background: conic-gradient(${scoreColor} ${score * 3.6}deg, var(--bg-3) 0)">
        <div class="inner"><div><div class="num" style="color:${scoreColor}">${score}</div><div class="cap">Salud SEO</div></div></div>
      </div>
      <div style="flex:1">
        <h3>Severidad de issues</h3>
        <div class="sev-bar">
          <span style="width:${c.critical_count / total * 100}%;background:var(--critical)"></span>
          <span style="width:${c.warning_count / total * 100}%;background:var(--warning)"></span>
          <span style="width:${c.notice_count / total * 100}%;background:var(--notice)"></span>
        </div>
        <div class="legend">
          <span><span class="dot" style="background:var(--critical)"></span>${c.critical_count} criticos</span>
          <span><span class="dot" style="background:var(--warning)"></span>${c.warning_count} advertencias</span>
          <span><span class="dot" style="background:var(--notice)"></span>${c.notice_count} avisos</span>
        </div>
      </div>
    </div>
    <div class="card">
      <h3>Evolucion del score</h3>
      <div class="chart">${sparkline(state.history)}</div>
    </div>
  </div>

  <div class="grid cols-4" style="margin-bottom:16px">
    ${statCard(ps.total, 'Paginas', '')}
    ${statCard(ps.indexable, 'Indexables', 'good')}
    ${statCard(ps.errors || 0, 'Errores (4xx/5xx)', (ps.errors > 0 ? 'crit' : 'good'))}
    ${statCard(Math.round(ps.avg_response || 0) + ' ms', 'Respuesta media', '')}
    ${statCard(c.critical_count, 'Criticos', c.critical_count ? 'crit' : 'good')}
    ${statCard(c.warning_count, 'Advertencias', c.warning_count ? 'warn' : 'good')}
    ${statCard(c.notice_count, 'Avisos', 'notice')}
    ${statCard(Math.round(ps.avg_words || 0), 'Palabras/pagina', '')}
  </div>

  ${viewJsImpact(o.jsImpact)}
  ${viewCwv(o.cwv, c.rendered)}

  <div class="card">
    <h3>Top problemas detectados</h3>
    <div class="table-wrap" style="border:none">
      <table>
        <thead><tr><th>Problema</th><th>Categoria</th><th>Severidad</th><th class="nowrap">Paginas afectadas</th></tr></thead>
        <tbody>
          ${o.issues.slice(0, 12).map((i) => `<tr>
            <td>${esc(i.label)}</td><td class="muted">${esc(i.category)}</td>
            <td><span class="badge ${i.severity}">${sevLabel(i.severity)}</span></td>
            <td>${i.count}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Sin problemas 🎉</td></tr>'}
        </tbody>
      </table>
    </div>
  </div>`;
}

function statCard(value, label, cls) {
  return `<div class="card stat"><div class="value ${cls}">${value}</div><div class="label">${label}</div></div>`;
}
function sevLabel(s) { return { critical: 'Critico', warning: 'Advertencia', notice: 'Aviso' }[s] || s; }

// Clasifica un valor de Core Web Vital: good / needs-improvement / poor.
function cwvClass(v, good, poor) { if (v == null) return ''; if (v <= good) return 'good'; if (v <= poor) return 'warn'; return 'crit'; }
function cwvVerdict(v, good, poor) {
  if (v == null) return { label: 'sin dato', cls: 'notice' };
  if (v <= good) return { label: 'Bueno', cls: 'ok' };
  if (v <= poor) return { label: 'Mejorable', cls: 'warning' };
  return { label: 'Deficiente', cls: 'critical' };
}

// Tarjeta de una metrica CWV con valor, veredicto y umbral "bueno".
function cwvCard(value, label, raw, good, poor, unit) {
  const v = cwvVerdict(raw, good, poor);
  const goodTxt = unit === 's' ? `≤ ${(good / 1000).toFixed(1)} s` : unit === 'ms' ? `≤ ${good} ms` : `≤ ${good}`;
  return `<div class="card stat">
    <div class="value ${cwvClass(raw, good, poor)}">${value}</div>
    <div class="label">${label}</div>
    <div style="margin-top:8px"><span class="badge ${v.cls}">${v.label}</span></div>
    <div class="muted" style="font-size:11px;margin-top:6px">Bueno: ${goodTxt}</div>
  </div>`;
}

// Panel de Core Web Vitals. Si la auditoria no fue en modo render, lo explica.
function viewCwv(cwv, rendered) {
  if (!rendered) {
    return `<div class="card" style="margin-bottom:16px">
      <h3>Core Web Vitals</h3>
      <div class="muted" style="padding:6px 0">
        Esta auditoria se hizo en modo rapido (solo HTML), sin medir rendimiento.
        Para obtener LCP, CLS, TBT, FCP y TTFB reales, vuelve a auditar marcando
        <b style="color:var(--text)">"Renderizar JS + Core Web Vitals"</b> en el panel izquierdo.
      </div>
    </div>`;
  }
  if (!cwv || !cwv.n) {
    return `<div class="card" style="margin-bottom:16px"><h3>Core Web Vitals</h3>
      <div class="muted">No se pudieron medir (paginas sin elemento de contenido visible).</div></div>`;
  }
  return `
  <div class="card" style="margin-bottom:16px">
    <h3>Core Web Vitals <span class="muted" style="text-transform:none">· promedio de ${cwv.n} pagina(s) · medido con render real</span></h3>
    <div class="grid cols-4">
      ${cwvCard((cwv.lcp / 1000).toFixed(2) + ' s', 'LCP · carga', cwv.lcp, 2500, 4000, 's')}
      ${cwvCard((cwv.cls || 0).toFixed(3), 'CLS · estabilidad', cwv.cls, 0.1, 0.25, '')}
      ${cwvCard(Math.round(cwv.tbt) + ' ms', 'TBT · interactividad', cwv.tbt, 200, 600, 'ms')}
      ${cwvCard((cwv.fcp / 1000).toFixed(2) + ' s', 'FCP · primer render', cwv.fcp, 1800, 3000, 's')}
      ${cwvCard(Math.round(cwv.ttfb) + ' ms', 'TTFB · servidor', cwv.ttfb, 800, 1800, 'ms')}
    </div>
  </div>`;
}

// Panel que muestra cuanto contenido/enlaces aporta el JavaScript (render vs HTML crudo).
function viewJsImpact(js) {
  if (!js || !js.n) return '';
  const addedWords = (js.words_rendered || 0) - (js.words_raw || 0);
  const addedLinks = (js.links_rendered || 0) - (js.links_raw || 0);
  return `
  <div class="card" style="margin-bottom:16px">
    <h3>Impacto del JavaScript <span class="muted" style="text-transform:none">· lo que se ve CON render vs solo HTML</span></h3>
    <div class="grid cols-4">
      ${statCard(`${js.words_raw} → ${js.words_rendered}`, 'Palabras: HTML → render', '')}
      ${statCard(`${addedWords >= 0 ? '+' : ''}${addedWords}`, 'Palabras que añade el JS', addedWords > 0 ? 'good' : '')}
      ${statCard(`${js.links_raw} → ${js.links_rendered}`, 'Enlaces: HTML → render', '')}
      ${statCard(js.pages_js_dependent, 'Paginas que dependen del JS', js.pages_js_dependent > 0 ? 'warn' : 'good')}
    </div>
    <div class="muted" style="margin-top:10px;font-size:12px">
      Si el JavaScript añade mucho contenido o enlaces, Google necesita <b style="color:var(--text)">renderizar</b> tu sitio para indexarlo bien.
      Las "paginas que dependen del JS" casi no tienen contenido sin ejecutar JavaScript — un riesgo SEO si el buscador no lo renderiza.
    </div>
  </div>`;
}

// ---------- Vista: Paginas ----------
function viewPages() {
  return `
  <div class="toolbar">
    <input id="pg-filter" type="text" placeholder="Filtrar por URL o titulo..." value="${esc(state.filter)}" />
    <span class="spacer"></span>
    <span class="muted">${state.pages.length} paginas</span>
  </div>
  <div class="table-wrap">
    <table>
      <thead><tr>
        ${th('url', 'URL')}${th('status_code', 'Estado')}${th('title_length', 'Title')}${th('meta_description_length', 'Meta desc')}
        ${th('h1_count', 'H1')}${th('word_count', 'Palabras')}${th('images_missing_alt', 'Alt falt.')}${th('internal_links', 'Links int.')}
        ${state.overview.crawl.rendered ? th('lcp', 'LCP') : ''}${th('indexable', 'Index')}${th('page_issues', 'Issues')}
      </tr></thead>
      <tbody id="pg-body"></tbody>
    </table>
  </div>`;
}
function th(key, label) {
  const arrow = state.sort.key === key ? (state.sort.dir === 1 ? ' ▲' : ' ▼') : '';
  return `<th data-key="${key}">${label}${arrow}</th>`;
}
function wirePages() {
  $('#pg-filter').addEventListener('input', (e) => { state.filter = e.target.value; drawPageRows(); });
  $$('#tab-body th').forEach((h) => h.addEventListener('click', () => {
    const k = h.dataset.key;
    if (state.sort.key === k) state.sort.dir *= -1; else { state.sort.key = k; state.sort.dir = -1; }
    render();
  }));
  drawPageRows();
}
function drawPageRows() {
  const rendered = state.overview.crawl.rendered;
  const f = state.filter.toLowerCase();
  let rows = state.pages.filter((p) => !f || p.url.toLowerCase().includes(f) || (p.title || '').toLowerCase().includes(f));
  const { key, dir } = state.sort;
  rows.sort((a, b) => {
    let x = a[key], y = b[key];
    if (typeof x === 'string') return dir * x.localeCompare(y);
    return dir * ((x ?? 0) - (y ?? 0));
  });
  $('#pg-body').innerHTML = rows.map((p) => {
    const path = p.url.replace(/^https?:\/\/[^/]+/, '') || '/';
    return `<tr data-id="${p.id}" style="cursor:pointer">
      <td class="url" title="${esc(p.url)}">${esc(path)}</td>
      <td><span class="badge code-${String(p.status_code)[0] || 0}">${p.status_code || 'ERR'}</span></td>
      <td class="${flagLen(p.title_length, 30, 60)}">${p.title_length || '—'}</td>
      <td class="${flagLen(p.meta_description_length, 70, 160)}">${p.meta_description_length || '—'}</td>
      <td class="${p.h1_count === 1 ? '' : 'muted'}">${p.h1_count}</td>
      <td>${p.word_count}</td>
      <td class="${p.images_missing_alt ? 'muted' : ''}">${p.images_missing_alt || '0'}</td>
      <td>${p.internal_links}</td>
      ${rendered ? `<td>${p.lcp ? `<span class="badge ${cwvVerdict(p.lcp, 2500, 4000).cls}">${(p.lcp / 1000).toFixed(1)}s</span>` : '<span class="muted">—</span>'}</td>` : ''}
      <td>${p.indexable ? '✓' : '✕'}</td>
      <td><span class="badge ${p.page_issues ? 'warning' : 'ok'}">${p.page_issues}</span></td>
    </tr>`;
  }).join('') || `<tr><td colspan="${rendered ? 11 : 10}" class="muted" style="text-align:center;padding:30px">Sin resultados</td></tr>`;
  $$('#pg-body tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openPage(Number(tr.dataset.id))));
}
function flagLen(len, min, max) { if (!len) return 'muted'; if (len < min || len > max) return ''; return ''; }

// ---------- Vista: Issues ----------
function viewIssues() {
  const issues = state.overview.issues;
  return `
  <div class="table-wrap">
    <table>
      <thead><tr><th>Problema</th><th>Categoria</th><th>Severidad</th><th>Paginas</th></tr></thead>
      <tbody>
        ${issues.map((i) => `
          <tr class="issue-row" data-code="${i.code}">
            <td>${esc(i.label)}</td>
            <td class="muted">${esc(i.category)}</td>
            <td><span class="badge ${i.severity}">${sevLabel(i.severity)}</span></td>
            <td><span class="badge ${i.severity}">${i.count}</span></td>
          </tr>
          <tr class="issue-detail hidden" data-detail="${i.code}"><td colspan="4"><div class="inner" id="det-${i.code}">Cargando...</div></td></tr>
        `).join('') || '<tr><td colspan="4" class="muted" style="text-align:center;padding:30px">Sin issues 🎉</td></tr>'}
      </tbody>
    </table>
  </div>`;
}
function wireIssues() {
  $$('.issue-row').forEach((row) => row.addEventListener('click', async () => {
    const code = row.dataset.code;
    const det = $(`tr[data-detail="${code}"]`);
    det.classList.toggle('hidden');
    if (!det.classList.contains('hidden') && !det.dataset.loaded) {
      const list = await api(`/crawls/${state.crawlId}/issues/${code}`);
      $(`#det-${code}`).innerHTML = list.map((r) => `<div><a href="${esc(r.url)}" target="_blank">${esc(r.url)}</a> <span class="muted">${esc(r.message || '')}</span></div>`).join('') || '<div class="muted">—</div>';
      det.dataset.loaded = '1';
    }
  }));
}

// ---------- Vista: Historial + Diff ----------
function viewHistory() {
  const h = state.history;
  const opts = (sel) => h.map((r) => `<option value="${r.id}" ${r.id === sel ? 'selected' : ''}>#${r.id} · ${new Date(r.started_at).toLocaleString('es-CO')}</option>`).join('');
  return `
  <div class="card" style="margin-bottom:16px">
    <h3>Comparar auditorias (diff)</h3>
    <div class="toolbar">
      <span class="muted">Base</span> <select id="diff-base">${opts(h[1]?.id ?? h[0]?.id)}</select>
      <span class="muted">vs Actual</span> <select id="diff-head">${opts(h[0]?.id)}</select>
      <button class="pill active" id="diff-run">Comparar</button>
    </div>
    <div id="diff-result"></div>
  </div>

  <div class="table-wrap">
    <table>
      <thead><tr><th>#</th><th>Fecha</th><th>Estado</th><th>Paginas</th><th>Score</th><th>Criticos</th><th>Advert.</th><th>Avisos</th></tr></thead>
      <tbody>
        ${h.map((r) => `<tr style="cursor:pointer" data-id="${r.id}">
          <td>#${r.id}</td>
          <td>${new Date(r.started_at).toLocaleString('es-CO')}</td>
          <td><span class="badge ${r.status === 'done' ? 'ok' : r.status === 'error' ? 'critical' : 'notice'}">${r.status}</span></td>
          <td>${r.pages_count}</td>
          <td><span class="badge ${scoreBadge(r.score)}">${r.score ?? '—'}</span></td>
          <td>${r.critical_count}</td><td>${r.warning_count}</td><td>${r.notice_count}</td>
        </tr>`).join('')}
      </tbody>
    </table>
  </div>`;
}
function wireHistory() {
  $$('#tab-body tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openCrawl(Number(tr.dataset.id))));
  $('#diff-run').addEventListener('click', async () => {
    const base = $('#diff-base').value, head = $('#diff-head').value;
    const d = await api(`/diff?base=${base}&head=${head}`);
    if (d.error) return;
    const deltaColor = d.score_delta > 0 ? 'var(--good)' : d.score_delta < 0 ? 'var(--critical)' : 'var(--muted)';
    $('#diff-result').innerHTML = `
      <div class="grid cols-4" style="margin:14px 0">
        ${statCard(`${d.score_delta > 0 ? '+' : ''}${d.score_delta}`, 'Cambio de score', d.score_delta > 0 ? 'good' : d.score_delta < 0 ? 'crit' : '')}
        ${statCard(d.fixed.length, 'Issues resueltos', 'good')}
        ${statCard(d.added.length, 'Issues nuevos', d.added.length ? 'crit' : 'good')}
        ${statCard(`${d.base.pages} → ${d.head.pages}`, 'Paginas', '')}
      </div>
      <div class="grid cols-2">
        <div class="card"><h3 style="color:var(--good)">✓ Resueltos (${d.fixed.length})</h3>${diffList(d.fixed)}</div>
        <div class="card"><h3 style="color:var(--critical)">✕ Nuevos (${d.added.length})</h3>${diffList(d.added)}</div>
      </div>`;
  });
}
function diffList(items) {
  if (!items.length) return '<div class="muted">Ninguno</div>';
  return items.slice(0, 60).map((i) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);font-size:12px">
    <span class="badge ${i.severity}">${esc(i.label)}</span>
    <a href="${esc(i.url)}" target="_blank" class="muted">${esc(i.url.replace(/^https?:\/\/[^/]+/, '') || '/')}</a></div>`).join('');
}

// ---------- Sparkline del score ----------
function sparkline(history) {
  const done = history.filter((h) => h.status === 'done' && h.score != null).slice().reverse();
  if (done.length < 2) return '<div class="muted" style="padding:40px 0;text-align:center">Se necesita mas de una auditoria para ver la tendencia.</div>';
  const W = 500, H = 150, pad = 24;
  const xs = done.map((_, i) => pad + (i * (W - 2 * pad)) / (done.length - 1));
  const ys = done.map((d) => H - pad - (d.score / 100) * (H - 2 * pad));
  const pts = xs.map((x, i) => `${x},${ys[i]}`).join(' ');
  const area = `${pad},${H - pad} ${pts} ${xs[xs.length - 1]},${H - pad}`;
  const dots = xs.map((x, i) => `<circle cx="${x}" cy="${ys[i]}" r="3.5" fill="#3b82f6"><title>#${done[i].id}: ${done[i].score}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6" stop-opacity=".4"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></linearGradient></defs>
    <line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="#2a3140"/>
    <polygon points="${area}" fill="url(#g)"/>
    <polyline points="${pts}" fill="none" stroke="#3b82f6" stroke-width="2.5"/>
    ${dots}
  </svg>`;
}

// ---------- Detalle de pagina (modal) ----------
async function openPage(pageId) {
  const p = await api(`/pages/${pageId}`);
  const headings = p.data.headings || {};
  const kv = (k, v) => `<div class="k">${k}</div><div>${v}</div>`;
  $('#modal-content').innerHTML = `
    <h2>${esc(p.url.replace(/^https?:\/\/[^/]+/, '') || '/')}</h2>
    <a href="${esc(p.url)}" target="_blank" class="mono">${esc(p.url)}</a>
    <div class="kv">
      ${kv('Estado HTTP', `<span class="badge code-${String(p.status_code)[0] || 0}">${p.status_code}</span>`)}
      ${kv('Tiempo respuesta', `${p.response_time_ms} ms`)}
      ${kv('Tamano', `${(p.size_bytes / 1024).toFixed(1)} KB`)}
      ${kv('Indexable', p.indexable ? '✓ Si' : '✕ No')}
      ${kv('Title', `${esc(p.title) || '<span class="muted">—</span>'} <span class="muted">(${p.title_length})</span>`)}
      ${kv('Meta description', `${esc(p.meta_description) || '<span class="muted">—</span>'} <span class="muted">(${p.meta_description_length})</span>`)}
      ${kv('H1', `${esc(p.h1) || '<span class="muted">—</span>'} <span class="muted">(${p.h1_count})</span>`)}
      ${kv('Palabras', p.rendered && p.raw_word_count != null
        ? `${p.word_count} <span class="badge ${p.word_count - p.raw_word_count > 50 ? 'warning' : 'ok'}">HTML crudo: ${p.raw_word_count} · +${p.word_count - p.raw_word_count} por JS</span>`
        : p.word_count)}
      ${kv('Canonical', esc(p.canonical) || '<span class="muted">—</span>')}
      ${kv('Meta robots', esc(p.meta_robots) || '<span class="muted">—</span>')}
      ${kv('Imagenes', `${p.images_count} (${p.images_missing_alt} sin alt)`)}
      ${kv('Enlaces', `${p.internal_links} internos · ${p.external_links} externos${p.rendered && p.raw_links != null ? ` <span class="muted">(HTML crudo: ${p.raw_links} internos)</span>` : ''}`)}
      ${kv('Open Graph', p.og_present ? '✓' : '✕')}
      ${kv('Datos estructurados', (p.data.schemaTypes && p.data.schemaTypes.length) ? esc(p.data.schemaTypes.join(', ')) : (p.schema_present ? '✓' : '✕'))}
      ${kv('hreflang', p.data.hreflangCount ? `${p.data.hreflangCount} etiqueta(s)` : '<span class="muted">—</span>')}
      ${kv('Redirecciones', p.data.redirectChainLength ? `${p.data.redirectChainLength} salto(s)` : '<span class="muted">ninguna</span>')}
      ${kv('Contenido mixto', (p.data.mixedResources && p.data.mixedResources.length) ? `<span style="color:var(--warning)">${p.data.mixedResources.length} recurso(s) HTTP</span>` : '✓ ninguno')}
      ${kv('Lang', esc(p.lang) || '<span class="muted">—</span>')}
      ${kv('Viewport', p.has_viewport ? '✓' : '✕')}
    </div>
    ${p.rendered ? `
    <h3 style="color:var(--muted);font-size:13px;text-transform:uppercase">Core Web Vitals</h3>
    <div class="kv">
      ${kv('LCP (carga)', `<span class="${'value ' + cwvClass(p.lcp, 2500, 4000)}" style="font-size:14px">${(p.lcp/1000).toFixed(2)} s</span>`)}
      ${kv('CLS (estabilidad)', `<span class="${'value ' + cwvClass(p.cls, 0.1, 0.25)}" style="font-size:14px">${(p.cls||0).toFixed(3)}</span>`)}
      ${kv('TBT (interactividad)', `<span class="${'value ' + cwvClass(p.tbt, 200, 600)}" style="font-size:14px">${p.tbt} ms</span>`)}
      ${kv('FCP', `${(p.fcp/1000).toFixed(2)} s`)}
      ${kv('TTFB', `${p.ttfb} ms`)}
    </div>` : ''}
    <h3 style="color:var(--muted);font-size:13px;text-transform:uppercase">Issues de esta pagina (${p.issues.length})</h3>
    ${p.issues.map((i) => `<div style="padding:6px 0;border-bottom:1px solid var(--border)"><span class="badge ${i.severity}">${sevLabel(i.severity)}</span> ${esc(i.message)}</div>`).join('') || '<div class="muted">Sin issues 🎉</div>'}
    <h3 style="color:var(--muted);font-size:13px;text-transform:uppercase;margin-top:20px">Estructura de encabezados</h3>
    <div class="mono" style="font-size:12px">
      ${['h1', 'h2', 'h3'].flatMap((h) => (headings[h] || []).map((t) => `<div style="padding-left:${(Number(h[1]) - 1) * 16}px" class="muted">${h.toUpperCase()}: ${esc(t.slice(0, 90))}</div>`)).join('') || '<span class="muted">—</span>'}
    </div>
    ${htmlViewer(p)}
  `;
  wireHtmlViewer(pageId, p);
  $('#modal').classList.add('show');
}

// Visor del codigo HTML de la pagina: pestañas crudo (sin JS) vs renderizado (con JS).
function htmlViewer(p) {
  if (!p.has_raw_html && !p.has_rendered_html) return '';
  return `
    <h3 style="color:var(--muted);font-size:13px;text-transform:uppercase;margin-top:20px">Codigo HTML de la pagina</h3>
    <div class="toolbar" style="margin-bottom:8px">
      ${p.has_rendered_html ? `<span class="pill html-tab active" data-type="rendered">HTML renderizado (con JS)</span>` : ''}
      ${p.has_raw_html ? `<span class="pill html-tab ${p.has_rendered_html ? '' : 'active'}" data-type="raw">HTML crudo (sin JS)</span>` : ''}
      <span class="spacer"></span>
      <a class="pill" id="html-open" target="_blank">Abrir en pestaña ↗</a>
    </div>
    ${p.has_rendered_html && p.has_raw_html ? `<div class="muted" style="font-size:12px;margin-bottom:8px">Compara ambos: el renderizado incluye lo que añade el JavaScript; el crudo es lo que ve un buscador que no ejecuta JS.</div>` : ''}
    <pre id="html-view" class="mono" style="background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px;max-height:360px;overflow:auto;font-size:11px;white-space:pre-wrap;word-break:break-word;line-height:1.45">Cargando...</pre>
  `;
}

function wireHtmlViewer(pageId, p) {
  const tabs = $$('.html-tab');
  if (!tabs.length) return;
  const load = async (type) => {
    const pre = $('#html-view');
    pre.textContent = 'Cargando...';
    try {
      const html = await fetch(`/api/pages/${pageId}/html/${type}`).then((r) => r.text());
      pre.textContent = html || '(vacio)';
    } catch { pre.textContent = '(no se pudo cargar)'; }
    const open = $('#html-open');
    if (open) open.href = `/api/pages/${pageId}/html/${type}`;
  };
  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    load(t.dataset.type);
  }));
  load(p.has_rendered_html ? 'rendered' : 'raw');
}
$('#modal-close').addEventListener('click', () => $('#modal').classList.remove('show'));
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') $('#modal').classList.remove('show'); });

// ---------- Init ----------
loadSites();
