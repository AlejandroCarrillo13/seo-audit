// Vista de Keywords (tipo Semrush): seguimiento de posiciones + ideas.
// Reutiliza helpers globales de app.js: $, $$, api, esc.

const kwState = {
  projectId: null,
  sources: { autocomplete: true, gsc: false, dataforseo: false },
  projects: [],
  keywords: [],
  ideas: [],
  seed: '',
  tab: 'keywords',
  sort: { key: 'position', dir: 1 }, // asc: mejor posicion primero
};

// ---------- Conmutador de vistas (Auditorias / Keywords) ----------
$$('.vnav').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

function switchView(view) {
  $$('.vnav').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const kw = view === 'kw';
  $('#side-audit').classList.toggle('hidden', kw);
  $('#side-kw').classList.toggle('hidden', !kw);
  $('#main').classList.toggle('hidden', kw);
  $('#main-kw').classList.toggle('hidden', !kw);
}

// ---------- Init ----------
kwInit();
async function kwInit() {
  kwState.sources = await api('/kw/sources');
  await kwLoadProjects();
  $('#btn-kw-project').addEventListener('click', createProject);
  // Anade SerpApi como opcion de fuente si el select no la tiene.
  const srcSel = $('#kw-source');
  if (srcSel && !srcSel.querySelector('option[value="serpapi"]')) {
    const opt = document.createElement('option');
    opt.value = 'serpapi'; opt.textContent = 'SerpApi (pago)';
    const manual = srcSel.querySelector('option[value="manual"]');
    if (manual) srcSel.insertBefore(opt, manual); else srcSel.appendChild(opt);
  }
  // Boton "Conexiones" siempre accesible en la barra lateral de Keywords.
  const sideKw = $('#side-kw');
  if (sideKw && !$('#btn-open-connections')) {
    const b = document.createElement('button');
    b.id = 'btn-open-connections';
    b.className = 'btn secondary';
    b.textContent = '⚙ Conexiones de datos';
    b.addEventListener('click', openConnections);
    const form = sideKw.querySelector('.new-audit');
    if (form) form.insertAdjacentElement('afterend', b); else sideKw.prepend(b);
  }
  // Boton "Importar propiedades de GSC" (solo si GSC esta conectado).
  if (sideKw && kwState.sources.gsc && !$('#btn-import-gsc')) {
    const b = document.createElement('button');
    b.id = 'btn-import-gsc';
    b.className = 'btn secondary';
    b.textContent = '⬇ Importar propiedades de GSC';
    b.addEventListener('click', openGscImport);
    const conn = $('#btn-open-connections');
    if (conn) conn.insertAdjacentElement('afterend', b); else sideKw.prepend(b);
  }
  // Botones de respaldo de datos (exportar / importar entre computadores).
  if (sideKw && !$('#btn-export-data')) {
    const exp = document.createElement('button');
    exp.id = 'btn-export-data';
    exp.className = 'btn secondary';
    exp.style.cssText = 'font-size:12px;padding:8px';
    exp.textContent = '⬇ Exportar datos (backup)';
    exp.addEventListener('click', () => window.open('/api/kw/export', '_blank'));

    const imp = document.createElement('button');
    imp.id = 'btn-import-data';
    imp.className = 'btn secondary';
    imp.style.cssText = 'font-size:12px;padding:8px';
    imp.textContent = '⬆ Importar datos (backup)';
    const file = document.createElement('input');
    file.type = 'file'; file.accept = 'application/json'; file.style.display = 'none';
    file.addEventListener('change', importDataFile);
    imp.addEventListener('click', () => file.click());

    const anchor = $('#btn-import-gsc') || $('#btn-open-connections');
    if (anchor) { anchor.insertAdjacentElement('afterend', imp); anchor.insertAdjacentElement('afterend', exp); }
    else { sideKw.prepend(imp); sideKw.prepend(exp); }
    sideKw.appendChild(file);
  }
  // Preselecciona la fuente segun lo que este configurado.
  if (!kwState.sources.gsc) $('#kw-source').value = kwState.sources.dataforseo ? 'dataforseo' : (kwState.sources.serpapi ? 'serpapi' : 'manual');
}

// ---------- Proyectos ----------
async function createProject() {
  const domain = $('#kw-domain').value.trim();
  if (!domain) return $('#kw-domain').focus();
  const body = {
    domain,
    country: ($('#kw-country').value.trim() || 'co').toLowerCase(),
    language: ($('#kw-language').value.trim() || 'es').toLowerCase(),
    source: $('#kw-source').value,
  };
  const p = await api('/kw/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (p.error) return alert(p.error);
  $('#kw-domain').value = '';
  await kwLoadProjects();
  openProject(p.id);
}

async function kwLoadProjects() {
  kwState.projects = await api('/kw/projects');
  const el = $('#kw-projects');
  if (!kwState.projects.length) { el.innerHTML = '<div class="muted" style="font-size:12px">Aun no hay proyectos.</div>'; return; }
  el.innerHTML = kwState.projects.map((p) => `
    <div class="site-item ${p.id === kwState.projectId ? 'active' : ''}" data-id="${p.id}">
      <div style="min-width:0">
        <div class="host">${esc(p.domain)}</div>
        <div class="meta">${p.keywords_count} keyword(s) · ${esc(p.country)}/${esc(p.language)}</div>
      </div>
      <span class="badge notice">${esc(p.source)}</span>
    </div>`).join('');
  $$('.site-item', el).forEach((it) => it.addEventListener('click', () => openProject(Number(it.dataset.id))));
}

async function openProject(id) {
  kwState.projectId = id;
  kwState.keywords = await api(`/kw/projects/${id}/keywords`);
  kwLoadProjects();
  kwRender();
}

// ---------- Render principal ----------
function kwRender() {
  const p = kwState.projects.find((x) => x.id === kwState.projectId);
  if (!p) return;
  const src = p.source;
  const canSync = (src === 'gsc' && kwState.sources.gsc) || (src === 'dataforseo' && kwState.sources.dataforseo) || (src === 'serpapi' && kwState.sources.serpapi);

  $('#main-kw').innerHTML = `
    <div class="page-head">
      <div>
        <h1>🔑 ${esc(p.domain)}</h1>
        <div class="sub">${kwState.keywords.length} keyword(s) en seguimiento · ${esc(p.country)}/${esc(p.language)} · fuente: ${esc(src)}</div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn secondary" id="kw-sync" style="width:auto;padding:8px 14px" ${canSync ? '' : 'disabled title="Fuente no configurada — abre Conexiones"'}>↻ Sincronizar posiciones</button>
        <button class="btn secondary" id="kw-trends" style="width:auto;padding:8px 14px" title="Indice de popularidad de Google Trends (gratis) para las top keywords">📈 Tendencia (Trends)</button>
        <button class="btn secondary" id="kw-connections" style="width:auto;padding:8px 14px">⚙ Conexiones</button>
      </div>
    </div>

    ${!canSync && src !== 'manual' ? `<div class="card" style="margin-bottom:16px;border-color:var(--warning)">
      <div class="muted"><b style="color:var(--warning)">Fuente "${esc(src)}" no configurada.</b>
      Abre <b style="color:var(--text)">⚙ Conexiones</b> y agrega las credenciales de ${esc(src)} para traer posiciones reales.${src === 'gsc' ? ' (GSC ademas requiere <span class="mono">npm i googleapis</span>.)' : ''}
      Mientras tanto puedes agregar keywords a mano y descubrir ideas gratis.
      </div></div>` : ''}

    <div class="tabs">
      ${['keywords', 'ideas'].map((t) => `<div class="tab ${kwState.tab === t ? 'active' : ''}" data-kwtab="${t}">${t === 'keywords' ? `Keywords (${kwState.keywords.length})` : 'Descubrir ideas'}</div>`).join('')}
    </div>
    <div id="kw-body"></div>
  `;

  if (canSync) $('#kw-sync').addEventListener('click', syncPositions);
  $('#kw-trends').addEventListener('click', runTrends);
  $('#kw-connections').addEventListener('click', openConnections);
  $$('[data-kwtab]').forEach((t) => t.addEventListener('click', () => { kwState.tab = t.dataset.kwtab; kwRender(); }));
  kwRenderTab();
}

function kwRenderTab() {
  const body = $('#kw-body');
  if (kwState.tab === 'keywords') { body.innerHTML = viewKeywords(); wireKeywords(); }
  else { body.innerHTML = viewIdeas(); wireIdeas(); }
}

// ---------- Tab: Keywords (tabla de seguimiento) ----------
function viewKeywords() {
  if (!kwState.keywords.length) {
    return `<div class="card"><div class="muted">Aun no hay keywords. Agregalas a mano abajo o descubre ideas en la otra pestaña.</div>
      ${addKeywordsBox()}</div>`;
  }
  const rows = sortedKeywords();
  const withPos = rows.filter((k) => k.position != null);
  const avg = withPos.length ? (withPos.reduce((s, k) => s + k.position, 0) / withPos.length) : null;
  const top10 = withPos.filter((k) => k.position <= 10).length;
  const top3 = withPos.filter((k) => k.position <= 3).length;

  return `
  <div class="grid cols-4" style="margin-bottom:16px">
    ${kwStat(kwState.keywords.length, 'Keywords seguidas', '')}
    ${kwStat(avg != null ? avg.toFixed(1) : '—', 'Posicion media', avg != null && avg <= 10 ? 'good' : '')}
    ${kwStat(top10, 'En Top 10', top10 ? 'good' : '')}
    ${kwStat(top3, 'En Top 3', top3 ? 'good' : '')}
  </div>
  <div class="table-wrap" style="margin-bottom:16px">
    <table>
      <thead><tr>
        ${kwTh('term', 'Keyword')}${kwTh('position', 'Posicion')}${kwTh('delta', 'Cambio')}
        ${kwTh('trend', 'Tendencia')}${kwTh('volume', 'Volumen')}${kwTh('difficulty', 'Dificultad')}${kwTh('clicks', 'Clics')}${kwTh('impressions', 'Impr.')}
        <th>URL</th>
      </tr></thead>
      <tbody id="kw-tbody"></tbody>
    </table>
  </div>
  ${addKeywordsBox()}`;
}

function addKeywordsBox() {
  return `<div class="card">
    <h3>Agregar keywords manualmente</h3>
    <div class="toolbar">
      <input id="kw-add-input" type="text" placeholder="una keyword por linea o separadas por coma" style="max-width:none;flex:1" />
      <button class="btn secondary" id="kw-add-btn" style="width:auto;padding:8px 16px">Agregar</button>
    </div>
  </div>`;
}

function sortedKeywords() {
  const { key, dir } = kwState.sort;
  return kwState.keywords.slice().sort((a, b) => {
    let x = a[key], y = b[key];
    // nulos siempre al final
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === 'string') return dir * x.localeCompare(y);
    return dir * (x - y);
  });
}

function kwTh(key, label) {
  const arrow = kwState.sort.key === key ? (kwState.sort.dir === 1 ? ' ▲' : ' ▼') : '';
  return `<th data-kwkey="${key}">${label}${arrow}</th>`;
}

function wireKeywords() {
  drawKeywordRows();
  $$('#kw-body th[data-kwkey]').forEach((h) => h.addEventListener('click', () => {
    const k = h.dataset.kwkey;
    if (kwState.sort.key === k) kwState.sort.dir *= -1;
    else { kwState.sort.key = k; kwState.sort.dir = (k === 'term') ? 1 : (k === 'volume' || k === 'clicks' || k === 'impressions' || k === 'trend') ? -1 : 1; }
    kwRenderTab();
  }));
  const addBtn = $('#kw-add-btn');
  if (addBtn) addBtn.addEventListener('click', addManualKeywords);
}

function drawKeywordRows() {
  const tb = $('#kw-tbody');
  if (!tb) return;
  tb.innerHTML = sortedKeywords().map((k) => {
    const path = k.ranking_url ? k.ranking_url.replace(/^https?:\/\/[^/]+/, '') || '/' : '';
    return `<tr data-id="${k.id}" style="cursor:pointer" title="Ver evolucion">
      <td>${esc(k.term)}</td>
      <td>${k.position != null ? `<span class="badge ${posBadge(k.position)}">${fmtPos(k.position)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${deltaCell(k.delta)}</td>
      <td>${trendCell(k.trend)}</td>
      <td>${k.volume != null ? k.volume.toLocaleString('es-CO') : '<span class="muted">—</span>'}</td>
      <td>${k.difficulty != null ? `<span class="badge ${diffBadge(k.difficulty)}">${k.difficulty}</span>` : '<span class="muted">—</span>'}</td>
      <td>${k.clicks != null ? k.clicks : '<span class="muted">—</span>'}</td>
      <td>${k.impressions != null ? k.impressions : '<span class="muted">—</span>'}</td>
      <td class="url muted" title="${esc(k.ranking_url || '')}">${esc(path) || '—'}</td>
    </tr>`;
  }).join('');
  $$('#kw-tbody tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openKeywordHistory(Number(tr.dataset.id))));
}

function fmtPos(p) { return Number.isInteger(p) ? p : p.toFixed(1); }
function posBadge(p) { return p <= 3 ? 'ok' : p <= 10 ? 'notice' : p <= 20 ? 'warning' : 'critical'; }
function diffBadge(d) { return d <= 30 ? 'ok' : d <= 60 ? 'warning' : 'critical'; }

// Celda de tendencia: mini-barra 0-100 (indice de popularidad de Google Trends).
function trendCell(t) {
  if (t == null) return '<span class="muted">—</span>';
  const color = t >= 66 ? 'var(--good)' : t >= 33 ? 'var(--warning)' : 'var(--notice)';
  return `<div style="display:flex;align-items:center;gap:6px">
    <div style="flex:1;min-width:40px;height:6px;background:var(--bg-3);border-radius:4px;overflow:hidden">
      <div style="width:${t}%;height:100%;background:${color}"></div>
    </div><span style="font-size:11px;color:var(--muted);min-width:20px">${t}</span></div>`;
}

// Celda de variacion: delta = prev - actual. Positivo = subio (mejoro).
function deltaCell(delta) {
  if (delta == null) return '<span class="delta-flat">nuevo</span>';
  const v = Math.round(delta * 10) / 10;
  if (v > 0) return `<span class="delta-up">▲ ${v}</span>`;
  if (v < 0) return `<span class="delta-down">▼ ${Math.abs(v)}</span>`;
  return '<span class="delta-flat">—</span>';
}

function kwStat(value, label, cls) {
  return `<div class="card stat"><div class="value ${cls}">${value}</div><div class="label">${label}</div></div>`;
}

async function addManualKeywords() {
  const raw = $('#kw-add-input').value.trim();
  if (!raw) return;
  const terms = raw.split(/[\n,]/).map((t) => t.trim()).filter(Boolean);
  if (!terms.length) return;
  const r = await api(`/kw/projects/${kwState.projectId}/keywords`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ terms }) });
  if (r.error) return alert(r.error);
  await openProject(kwState.projectId);
}

// ---------- Tab: Descubrir ideas (Google Autocomplete) ----------
function viewIdeas() {
  return `
  <div class="card" style="margin-bottom:16px">
    <h3>Descubrir ideas de keywords (gratis · Google Autocomplete)</h3>
    <div class="toolbar">
      <input id="idea-seed" type="text" placeholder="palabra semilla, ej: vestidos de fiesta" style="max-width:none;flex:1" value="${esc(kwState.seed)}" />
      <select id="idea-depth" style="width:auto">
        <option value="basic">Rapido</option>
        <option value="full">Profundo (a-z)</option>
      </select>
      <button class="btn" id="idea-go" style="width:auto;padding:8px 18px">Buscar ideas</button>
    </div>
    <div class="muted" style="font-size:12px">Trae sugerencias reales de Google localizadas al pais del proyecto. Marca las que quieras seguir y agregalas.</div>
  </div>
  <div id="idea-results"></div>`;
}

function wireIdeas() {
  $('#idea-go').addEventListener('click', runSuggest);
  $('#idea-seed').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSuggest(); });
  if (kwState.ideas.length) renderIdeas();
}

async function runSuggest() {
  const seed = $('#idea-seed').value.trim();
  if (!seed) return;
  kwState.seed = seed;
  const depth = $('#idea-depth').value;
  const btn = $('#idea-go');
  btn.disabled = true; btn.textContent = 'Buscando...';
  const r = await api('/kw/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seed, depth, country: currentProject().country, language: currentProject().language, projectId: kwState.projectId }) });
  btn.disabled = false; btn.textContent = 'Buscar ideas';
  if (r.error) return alert(r.error);
  const tracked = new Set(kwState.keywords.map((k) => k.term));
  kwState.ideas = r.ideas.map((term) => ({ term, tracked: tracked.has(term) }));
  renderIdeas();
}

function currentProject() { return kwState.projects.find((p) => p.id === kwState.projectId) || { country: 'co', language: 'es' }; }

function renderIdeas() {
  const el = $('#idea-results');
  const nuevas = kwState.ideas.filter((i) => !i.tracked);
  el.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <b>${kwState.ideas.length} ideas para "${esc(kwState.seed)}"</b>
        <span class="spacer"></span>
        <span class="muted" id="idea-count">0 seleccionadas</span>
        <button class="btn secondary" id="idea-all" style="width:auto;padding:6px 12px">Seleccionar nuevas (${nuevas.length})</button>
        <button class="btn" id="idea-add" style="width:auto;padding:6px 14px">Agregar seleccionadas</button>
      </div>
      <div class="table-wrap" style="max-height:440px">
        ${kwState.ideas.map((i, idx) => `<label class="idea-row">
          <input type="checkbox" data-idx="${idx}" ${i.tracked ? 'disabled checked' : ''} />
          <span style="flex:1">${esc(i.term)}</span>
          ${i.tracked ? '<span class="badge ok">siguiendo</span>' : ''}
        </label>`).join('')}
      </div>
    </div>`;

  const updateCount = () => { $('#idea-count').textContent = `${$$('#idea-results input:checked:not(:disabled)').length} seleccionadas`; };
  $$('#idea-results input[data-idx]').forEach((c) => c.addEventListener('change', updateCount));
  $('#idea-all').addEventListener('click', () => { $$('#idea-results input[data-idx]:not(:disabled)').forEach((c) => c.checked = true); updateCount(); });
  $('#idea-add').addEventListener('click', addSelectedIdeas);
}

async function addSelectedIdeas() {
  const terms = $$('#idea-results input:checked:not(:disabled)').map((c) => kwState.ideas[Number(c.dataset.idx)].term);
  if (!terms.length) return alert('Marca al menos una idea.');
  const r = await api(`/kw/projects/${kwState.projectId}/keywords`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ terms }) });
  if (r.error) return alert(r.error);
  kwState.keywords = await api(`/kw/projects/${kwState.projectId}/keywords`);
  const tracked = new Set(kwState.keywords.map((k) => k.term));
  kwState.ideas = kwState.ideas.map((i) => ({ ...i, tracked: tracked.has(i.term) }));
  kwLoadProjects();
  renderIdeas();
  alert(`${r.added} keyword(s) agregadas al seguimiento.`);
}

// ---------- Sincronizar posiciones ----------
async function syncPositions() {
  const btn = $('#kw-sync');
  btn.disabled = true; btn.textContent = 'Sincronizando...';
  const r = await api(`/kw/projects/${kwState.projectId}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
  btn.disabled = false; btn.textContent = '↻ Sincronizar posiciones';
  if (r.error) return alert('No se pudo sincronizar: ' + r.error);
  await openProject(kwState.projectId);
  alert(`Snapshot guardado: ${r.saved} posiciones desde ${r.source}.`);
}

// ---------- Tendencia (Google Trends) ----------
async function runTrends() {
  const btn = $('#kw-trends');
  if (!kwState.keywords.length) return alert('Agrega keywords antes de calcular la tendencia.');
  btn.disabled = true; btn.textContent = '📈 Calculando...';
  const r = await api(`/kw/projects/${kwState.projectId}/trends`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit: 25 }) });
  btn.disabled = false; btn.textContent = '📈 Tendencia (Trends)';
  if (r.error) return alert('No se pudo calcular la tendencia: ' + r.error);
  await openProject(kwState.projectId);
  alert(`Tendencia calculada para ${r.enriched} de las top ${r.considered} keywords (Google Trends, índice 0-100).`);
}

// ---------- Evolucion de una keyword (modal + grafica) ----------
async function openKeywordHistory(keywordId) {
  const kw = kwState.keywords.find((k) => k.id === keywordId);
  const history = await api(`/kw/keywords/${keywordId}/history`);
  $('#modal-content').innerHTML = `
    <h2>${esc(kw?.term || '')}</h2>
    <div class="muted mono">${esc(currentProject().domain)} · ${esc(currentProject().country)}/${esc(currentProject().language)}</div>
    <div class="kv" style="grid-template-columns:140px 1fr">
      <div class="k">Posicion actual</div><div>${kw?.position != null ? `<span class="badge ${posBadge(kw.position)}">${fmtPos(kw.position)}</span>` : '—'}</div>
      <div class="k">Volumen</div><div>${kw?.volume != null ? kw.volume.toLocaleString('es-CO') : '—'}</div>
      <div class="k">Dificultad</div><div>${kw?.difficulty != null ? kw.difficulty : '—'}</div>
      <div class="k">Snapshots</div><div>${history.length}</div>
    </div>
    <h3 style="color:var(--muted);font-size:13px;text-transform:uppercase">Evolucion de la posicion</h3>
    <div class="chart" style="height:200px">${positionChart(history)}</div>
    ${history.length ? `<div class="table-wrap" style="margin-top:16px">
      <table><thead><tr><th>Fecha</th><th>Posicion</th><th>Clics</th><th>Impr.</th><th>CTR</th></tr></thead>
      <tbody>${history.slice().reverse().map((h) => `<tr>
        <td>${esc(h.checked_at)}</td>
        <td><span class="badge ${posBadge(h.position)}">${fmtPos(h.position)}</span></td>
        <td>${h.clicks ?? '—'}</td><td>${h.impressions ?? '—'}</td>
        <td>${h.ctr != null ? (h.ctr * 100).toFixed(1) + '%' : '—'}</td></tr>`).join('')}</tbody></table>
    </div>` : ''}
  `;
  $('#modal').classList.add('show');
}

// Grafica de posicion en el tiempo. Eje Y INVERTIDO: mejor posicion (menor) arriba.
function positionChart(history) {
  const pts = history.filter((h) => h.position != null);
  if (pts.length < 2) return '<div class="muted" style="padding:40px 0;text-align:center">Se necesitan al menos 2 sincronizaciones para ver la tendencia.</div>';
  const W = 520, H = 180, pad = 28;
  const positions = pts.map((p) => p.position);
  const min = Math.min(...positions), max = Math.max(...positions);
  const range = (max - min) || 1;
  const xs = pts.map((_, i) => pad + (i * (W - 2 * pad)) / (pts.length - 1));
  // y crece con la posicion: menor posicion => menor y => arriba.
  const ys = pts.map((p) => pad + ((p.position - min) / range) * (H - 2 * pad));
  const line = xs.map((x, i) => `${x},${ys[i]}`).join(' ');
  const dots = xs.map((x, i) => `<circle cx="${x}" cy="${ys[i]}" r="3.5" fill="#3b82f6"><title>${pts[i].checked_at}: posicion ${fmtPos(pts[i].position)}</title></circle>`).join('');
  const labels = pts.map((p, i) => `<text x="${xs[i]}" y="${ys[i] - 8}" fill="#8b98a9" font-size="10" text-anchor="middle">${fmtPos(p.position)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <text x="4" y="${pad}" fill="#22c55e" font-size="9">mejor</text>
    <text x="4" y="${H - pad + 4}" fill="#f43f5e" font-size="9">peor</text>
    <polyline points="${line}" fill="none" stroke="#3b82f6" stroke-width="2.5"/>
    ${dots}${labels}
  </svg>`;
}

// ---------- Importar datos desde un archivo de backup ----------
async function importDataFile(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const r = await api('/kw/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (r.error) return alert('No se pudo importar: ' + r.error);
    await kwLoadProjects();
    if (kwState.projectId) await openProject(kwState.projectId);
    alert(`Importado: ${r.projects} proyecto(s), ${r.keywords} keyword(s), ${r.rankings} snapshot(s).`);
  } catch (err) {
    alert('Archivo invalido: ' + err.message);
  }
}

// ---------- Importar propiedades de GSC ----------
async function openGscImport() {
  $('#modal-content').innerHTML = `<h2>Importar propiedades de GSC</h2><div class="muted">Leyendo propiedades...</div>`;
  $('#modal').classList.add('show');
  const r = await api('/kw/gsc/properties');
  if (r.error) {
    $('#modal-content').innerHTML = `<h2>Importar propiedades de GSC</h2>
      <div class="card" style="border-color:var(--critical)"><div class="muted">No se pudieron leer las propiedades: ${esc(r.error)}</div></div>`;
    return;
  }
  const props = r.properties || [];
  const existing = new Set(kwState.projects.map((p) => p.domain));
  const rows = props.map((p, i) => {
    const already = existing.has(p.domain);
    return `<label class="idea-row">
      <input type="checkbox" data-domain="${esc(p.domain)}" ${already ? 'disabled' : 'checked'} />
      <span style="flex:1">${esc(p.domain)} <span class="badge notice">${p.type}</span></span>
      ${already ? '<span class="badge ok">ya importada</span>' : ''}
    </label>`;
  }).join('');

  $('#modal-content').innerHTML = `
    <h2>Importar propiedades de GSC</h2>
    <div class="muted" style="font-size:13px;margin-bottom:12px">Propiedades a las que tu cuenta de servicio tiene acceso. Marca las que quieras seguir y se crearan como proyectos.</div>
    <div class="toolbar">
      <span class="muted" style="font-size:12px">Pais</span><input id="imp-country" value="co" maxlength="2" style="width:60px" />
      <span class="muted" style="font-size:12px">Idioma</span><input id="imp-language" value="es" maxlength="2" style="width:60px" />
      <span class="spacer"></span>
      <button class="btn" id="imp-create" style="width:auto;padding:8px 16px">Crear proyectos</button>
    </div>
    ${props.length ? `<div class="table-wrap" style="max-height:420px">${rows}</div>`
      : `<div class="card"><div class="muted">Tu cuenta no tiene acceso a ninguna propiedad todavia. En Search Console, agrega el email de la cuenta de servicio como usuario (lectura) en cada propiedad que quieras seguir.</div></div>`}
  `;
  if (props.length) $('#imp-create').addEventListener('click', createFromGsc);
}

async function createFromGsc() {
  const domains = $$('#modal-content input[data-domain]:checked:not(:disabled)').map((c) => c.dataset.domain);
  if (!domains.length) return alert('Marca al menos una propiedad.');
  const country = ($('#imp-country').value.trim() || 'co').toLowerCase();
  const language = ($('#imp-language').value.trim() || 'es').toLowerCase();
  const btn = $('#imp-create');
  btn.disabled = true; btn.textContent = 'Creando...';
  let created = 0;
  for (const domain of domains) {
    const p = await kwPost('/kw/projects', { domain, country, language, source: 'gsc' });
    if (!p.error) created++;
  }
  await kwLoadProjects();
  $('#modal').classList.remove('show');
  alert(`${created} proyecto(s) creado(s). Entra a cada uno y dale "Sincronizar posiciones" para traer sus keywords.`);
}

// ---------- Conexiones de datos (GSC / SerpApi / DataForSEO) ----------
const kwPost = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function openConnections() {
  const c = await api('/kw/connections');
  $('#modal-content').innerHTML = `
    <h2>Conexiones de datos</h2>
    <div class="muted" style="font-size:13px;margin-bottom:14px">Configura las fuentes de keywords aqui mismo. Las credenciales se guardan localmente en tu equipo (no se comparten).</div>

    ${connCard('Google Search Console', 'gsc', c.gsc.configured, `
      <div class="muted" style="font-size:12px;margin-bottom:8px">Posiciones, clics e impresiones REALES de tus dominios verificados. Gratis.<br>
      1) En Google Cloud crea una <b style="color:var(--text)">cuenta de servicio</b> y descarga su JSON. 2) En Search Console agrega el email de esa cuenta como usuario (lectura). 3) Pega el JSON aqui.</div>
      <textarea id="cx-gsc-json" rows="4" placeholder='${c.gsc.credentials_json ? "Ya hay credenciales guardadas — pega uno nuevo para reemplazar" : '{ "type": "service_account", ... }'}' style="width:100%;font-family:ui-monospace,monospace;font-size:11px"></textarea>
      <div class="muted" style="font-size:11px;margin-top:4px">Requiere una vez: <span class="mono">npm i googleapis</span></div>
    `)}

    ${connCard('SerpApi', 'serpapi', c.serpapi.configured, `
      <div class="muted" style="font-size:12px;margin-bottom:8px">Posiciones reales en Google para cualquier dominio. Plan gratuito con cuota mensual; cada keyword rastreada = 1 busqueda.</div>
      <label class="field-lbl" style="font-size:12px;color:var(--muted)">API key</label>
      <input id="cx-serpapi-key" type="password" placeholder="${c.serpapi.api_key || 'pega tu API key de serpapi.com'}" style="width:100%" />
    `)}

    ${connCard('DataForSEO', 'dataforseo', c.dataforseo.configured, `
      <div class="muted" style="font-size:12px;margin-bottom:8px">Volumen, dificultad y posiciones de competidores (de pago, con credito de prueba).</div>
      <div class="row2">
        <div style="flex:1"><label class="field-lbl" style="font-size:12px;color:var(--muted)">Login (email)</label><input id="cx-dfs-login" type="text" value="${esc(c.dataforseo.login)}" style="width:100%" /></div>
        <div style="flex:1"><label class="field-lbl" style="font-size:12px;color:var(--muted)">Password de API</label><input id="cx-dfs-pass" type="password" placeholder="${c.dataforseo.password || 'password'}" style="width:100%" /></div>
      </div>
    `)}
  `;
  $('#modal').classList.add('show');

  $('#cx-save-gsc').addEventListener('click', () => saveConn('gsc', { credentials_json: $('#cx-gsc-json').value.trim() }));
  $('#cx-test-gsc').addEventListener('click', () => testConn('gsc'));
  $('#cx-save-serpapi').addEventListener('click', () => saveConn('serpapi', { api_key: $('#cx-serpapi-key').value.trim() }));
  $('#cx-test-serpapi').addEventListener('click', () => testConn('serpapi'));
  $('#cx-save-dataforseo').addEventListener('click', () => saveConn('dataforseo', { login: $('#cx-dfs-login').value.trim(), password: $('#cx-dfs-pass').value.trim() }));
  $('#cx-test-dataforseo').addEventListener('click', () => testConn('dataforseo'));
}

function connCard(title, source, configured, body) {
  return `
    <div class="card" style="margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <b>${title}</b>
        <span class="badge ${configured ? 'ok' : 'notice'}">${configured ? 'Conectado ✓' : 'Sin configurar'}</span>
      </div>
      ${body}
      <div style="display:flex;gap:8px;margin-top:12px;align-items:center">
        <button class="pill active" id="cx-save-${source}">Guardar</button>
        <button class="pill" id="cx-test-${source}">Probar conexion</button>
        <span style="flex:1"></span>
        <span id="cx-status-${source}" style="font-size:12px"></span>
      </div>
    </div>`;
}

async function saveConn(source, data) {
  const st = $(`#cx-status-${source}`);
  st.innerHTML = '<span class="muted">Guardando...</span>';
  const r = await kwPost(`/kw/connections/${source}`, data);
  if (r.error) { st.innerHTML = `<span style="color:var(--critical)">${esc(r.error)}</span>`; return; }
  st.innerHTML = '<span style="color:var(--good)">Guardado ✓</span>';
  kwState.sources = await api('/kw/sources'); // refresca disponibilidad de fuentes
}

async function testConn(source) {
  const st = $(`#cx-status-${source}`);
  st.innerHTML = '<span class="muted">Probando...</span>';
  const r = await kwPost(`/kw/connections/${source}/test`, {});
  if (r.ok) {
    const extra = r.sites ? ` (${r.sites.length} propiedad/es)` : (r.balance != null ? ` (saldo: $${r.balance})` : '');
    st.innerHTML = `<span style="color:var(--good)">Conexion correcta ✓${esc(extra)}</span>`;
  } else {
    st.innerHTML = `<span style="color:var(--critical)">Fallo: ${esc(r.error || 'error')}</span>`;
  }
}
