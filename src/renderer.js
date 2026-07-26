// Renderizador headless con Puppeteer (Chromium). Ejecuta el JavaScript de la
// pagina (SPAs, carritos, contenido dinamico) y mide Core Web Vitals reales.
// Se usa como alternativa a fetch cuando el usuario activa el modo "render".
import puppeteer from 'puppeteer';
import { USER_AGENT } from './util.js';

// Lanza un navegador reutilizable para toda la auditoria. Con fallback de args
// por si el sandbox no esta disponible en el entorno.
export async function launchBrowser() {
  const base = {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  };
  try {
    return await puppeteer.launch(base);
  } catch (e) {
    // Reintento minimalista
    return await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  }
}

// Script que se inyecta ANTES de que corra el JS de la pagina, para capturar
// LCP, CLS y long tasks mediante PerformanceObserver.
function cwvInitScript() {
  window.__cwv = { lcp: 0, cls: 0, longTasks: [] };
  const obs = (type, cb) => {
    try { new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true }); }
    catch { /* tipo no soportado */ }
  };
  obs('largest-contentful-paint', (e) => { window.__cwv.lcp = e.startTime; });
  obs('layout-shift', (e) => { if (!e.hadRecentInput) window.__cwv.cls += e.value; });
  obs('longtask', (e) => { window.__cwv.longTasks.push(e.duration); });
}

/**
 * Renderiza una URL y devuelve el HTML final + estado + Core Web Vitals.
 * Nunca lanza: ante cualquier fallo devuelve ok:false para no tumbar el crawl.
 */
export async function renderPage(browser, url, { timeoutMs = 30000 } = {}) {
  const start = Date.now();
  let page;
  try {
    page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    await page.setViewport({ width: 1366, height: 900 });
    await page.evaluateOnNewDocument(cwvInitScript);

    let resp;
    try {
      resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: timeoutMs });
    } catch {
      // networkidle puede no alcanzarse (polling/websockets): reintenta con 'load'
      resp = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
    }

    const status = resp ? resp.status() : 0;
    const headers = resp ? resp.headers() : {};
    const contentType = headers['content-type'] || 'text/html';

    // Deja estabilizar LCP/CLS y dispara lazy-loading haciendo un scroll suave.
    try {
      await page.evaluate(async () => {
        await new Promise((r) => {
          let y = 0;
          const step = () => {
            window.scrollBy(0, 600); y += 600;
            if (y < document.body.scrollHeight && y < 6000) setTimeout(step, 60);
            else { window.scrollTo(0, 0); r(); }
          };
          step();
        });
      });
    } catch { /* paginas sin body */ }
    await new Promise((r) => setTimeout(r, 400));

    const html = await page.content();
    const cwv = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const paint = performance.getEntriesByType('paint');
      const fcp = (paint.find((p) => p.name === 'first-contentful-paint') || {}).startTime || 0;
      const longTasks = (window.__cwv && window.__cwv.longTasks) || [];
      const tbt = longTasks.reduce((s, d) => s + Math.max(0, d - 50), 0);
      return {
        ttfb: Math.round(nav.responseStart || 0),
        fcp: Math.round(fcp),
        lcp: Math.round((window.__cwv && window.__cwv.lcp) || 0),
        cls: +(((window.__cwv && window.__cwv.cls) || 0)).toFixed(3),
        tbt: Math.round(tbt),
        domInteractive: Math.round(nav.domInteractive || 0),
        load: Math.round(nav.loadEventEnd || 0),
      };
    }).catch(() => null);

    await page.close().catch(() => {});
    return {
      ok: true, statusCode: status, contentType,
      responseTimeMs: Date.now() - start,
      xRobots: headers['x-robots-tag'] || '',
      redirectedTo: resp && resp.url() !== url ? resp.url() : null,
      redirectChainLength: 0,
      sizeBytes: Buffer.byteLength(html || '', 'utf8'),
      body: html || '',
      cwv,
    };
  } catch (e) {
    if (page) await page.close().catch(() => {});
    return {
      ok: false, statusCode: 0, contentType: '',
      responseTimeMs: Date.now() - start,
      xRobots: '', redirectedTo: null, redirectChainLength: 0,
      error: e.message, sizeBytes: 0, body: '', cwv: null,
    };
  }
}
