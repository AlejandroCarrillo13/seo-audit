# SEO Audit — Auditoría e historial SEO

Herramienta tipo Screaming Frog / Semrush / Ahrefs para auditar sitios web,
detectar problemas de SEO y llevar un **historial** con seguimiento en el tiempo.

## Uso

```bash
cd seo-audit
npm install      # solo la primera vez
npm start        # abre http://localhost:4173
```

En el navegador: escribe una URL, ajusta máx. páginas / profundidad y pulsa
**Auditar sitio**. Cada auditoría queda guardada en `data/seo.db` (SQLite).

### Modo renderizado (JavaScript + Core Web Vitals)

Marca la casilla **"Renderizar JS + Core Web Vitals"** para que cada página se
cargue en **Chromium headless** (Puppeteer) ejecutando su JavaScript. Esto:

- Rastrea **SPAs y contenido dinámico** (carrito, catálogos que se pintan por JS)
  sin "perder" páginas, porque analiza el DOM ya renderizado.
- Mide **Core Web Vitals reales** por página: **LCP** (carga), **CLS**
  (estabilidad), **TBT** (interactividad, proxy de INP), **FCP** y **TTFB**,
  con los umbrales oficiales de Google (bueno / mejorable / deficiente).
- Muestra el **Impacto del JavaScript**: compara el HTML crudo con el
  renderizado (palabras y enlaces que añade el JS, y cuántas páginas
  "dependen del JS" para tener contenido) — así se ve la diferencia real
  entre auditar con y sin renderizado.

Es bastante más lento (Chromium abre cada página), por eso se usa menos
concurrencia. Sin la casilla, el modo rápido con `fetch` sigue disponible.

> La primera vez, Puppeteer descarga Chromium (~150 MB). Si `npm install` no lo
> descargó por la política de scripts, ejecuta: `node node_modules/puppeteer/install.mjs`

## Qué analiza (~40 chequeos)

- **Estado**: códigos HTTP (2xx/3xx/4xx/5xx), enlaces rotos (solo confirmados: 404/410/5xx), **cadenas de redirección**, **meta refresh**
- **Title / Meta description**: presencia, longitud, duplicados entre páginas
- **Encabezados**: H1 faltante o múltiple, estructura H1–H6
- **Contenido**: conteo de palabras, contenido escaso (thin content)
- **Indexación**: canonical (faltante / a otra URL / **múltiple** / **relativo**), meta robots **y cabecera X-Robots-Tag** (noindex/nofollow), indexabilidad, **URLs bloqueadas por robots.txt**
- **Imágenes**: atributos `alt` faltantes, **imágenes rotas**
- **Seguridad**: **contenido mixto** (recursos HTTP en páginas HTTPS)
- **Mobile / técnico**: viewport, charset, HTTPS, atributo lang, **hreflang**, longitud de URL
- **Social / datos estructurados**: Open Graph, JSON-LD (**extrae los @type de schema**) / microdatos
- **Rendimiento**: tiempo de respuesta, peso de la página
- **Core Web Vitals** (modo render): LCP, CLS, TBT/INP, FCP, TTFB con umbrales de Google
- **Nivel sitio**: robots.txt (**se respeta y se leen sus sitemaps**), sitemap.xml (**se parsea**), títulos y descripciones duplicadas, **páginas huérfanas** (en sitemap sin enlaces internos) y **páginas indexables ausentes del sitemap**

### Robustez (para que no falle en sitios reales)

- Rastreo **concurrente** (8 páginas a la vez) con timeout duro por petición.
- Verificación de enlaces/imágenes **en paralelo**, con tope y presupuesto de tiempo.
- **Deadline global** de 4 min y auto-marcado de auditorías interrumpidas.
- Parsing de sitemap acotado (evita colgarse con índices enormes de WooCommerce/WordPress).
- Enlaces rotos solo se reportan si el estado es **concluyente** (evita falsos positivos por bloqueo anti-bot 403/429 o timeouts).

## Historial y seguimiento

- Cada sitio acumula todas sus auditorías con fecha y **score de salud** (0–100).
- Pestaña **Historial**: tabla de todas las auditorías + gráfica de evolución del score.
- **Diff** entre dos auditorías: issues *resueltos*, issues *nuevos* y cambio de score.

## Arquitectura

- `server.js` — servidor Express + API REST + streaming de progreso (SSE)
- `src/crawler.js` — motor de rastreo BFS, enlaces rotos, chequeos de sitio, score
- `src/analyzer.js` — extracción de métricas on-page (cheerio) y evaluación de issues
- `src/rules.js` — catálogo de reglas SEO (categoría, severidad, peso, umbrales)
- `src/db.js` — SQLite nativo de Node (`node:sqlite`), esquema e inserciones
- `src/queries.js` — consultas de lectura (overview, historial, diff)
- `public/` — dashboard (HTML/CSS/JS puro)

Sin dependencias nativas: usa el SQLite integrado de Node 24+.
