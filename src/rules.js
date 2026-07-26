// Catalogo de reglas SEO. Cada regla define codigo, categoria, severidad y peso
// para el calculo del score. El analizador (analyzer.js) las evalua por pagina.

export const SEVERITY = {
  CRITICAL: 'critical',
  WARNING: 'warning',
  NOTICE: 'notice',
};

// Peso que cada issue resta al score de salud (0-100), por severidad base.
export const SEVERITY_WEIGHT = {
  critical: 6,
  warning: 2.5,
  notice: 0.6,
};

// Umbrales usados por el analizador.
export const THRESHOLDS = {
  titleMin: 30,
  titleMax: 60,
  descMin: 70,
  descMax: 160,
  thinContent: 200, // palabras minimas
  slowResponseMs: 2000,
  largePageBytes: 2 * 1024 * 1024,
  urlMaxLength: 115,
  maxLinksPerPage: 150,
  // Core Web Vitals (umbrales oficiales de Google)
  lcpGood: 2500, lcpPoor: 4000,   // ms
  clsGood: 0.1, clsPoor: 0.25,    // score
  tbtGood: 200, tbtPoor: 600,     // ms (proxy de INP)
};

// Metadatos legibles de cada codigo de issue (para la UI).
export const RULE_INFO = {
  // Estado / accesibilidad de la pagina
  server_error:        { category: 'Estado',    severity: 'critical', label: 'Error de servidor (5xx)' },
  client_error:        { category: 'Estado',    severity: 'critical', label: 'Pagina no encontrada (4xx)' },
  redirect:            { category: 'Estado',    severity: 'notice',   label: 'Redireccion (3xx)' },
  redirect_chain:      { category: 'Estado',    severity: 'warning',  label: 'Cadena de redirecciones' },
  meta_refresh:        { category: 'Estado',    severity: 'notice',   label: 'Redireccion por meta refresh' },
  slow_response:       { category: 'Rendimiento', severity: 'warning', label: 'Respuesta lenta' },
  large_page:          { category: 'Rendimiento', severity: 'notice', label: 'Pagina pesada' },

  // Core Web Vitals (solo en modo render)
  lcp_poor:            { category: 'Core Web Vitals', severity: 'warning', label: 'LCP deficiente' },
  lcp_improve:         { category: 'Core Web Vitals', severity: 'notice',  label: 'LCP mejorable' },
  cls_poor:            { category: 'Core Web Vitals', severity: 'warning', label: 'CLS deficiente' },
  cls_improve:         { category: 'Core Web Vitals', severity: 'notice',  label: 'CLS mejorable' },
  tbt_poor:            { category: 'Core Web Vitals', severity: 'warning', label: 'Bloqueo del hilo alto (TBT/INP)' },

  // Title
  title_missing:       { category: 'Title',     severity: 'critical', label: 'Falta el title' },
  title_too_short:     { category: 'Title',     severity: 'warning',  label: 'Title muy corto' },
  title_too_long:      { category: 'Title',     severity: 'warning',  label: 'Title muy largo' },
  title_duplicate:     { category: 'Title',     severity: 'warning',  label: 'Title duplicado' },

  // Meta description
  desc_missing:        { category: 'Meta desc', severity: 'warning',  label: 'Falta meta description' },
  desc_too_short:      { category: 'Meta desc', severity: 'notice',   label: 'Meta description muy corta' },
  desc_too_long:       { category: 'Meta desc', severity: 'notice',   label: 'Meta description muy larga' },
  desc_duplicate:      { category: 'Meta desc', severity: 'warning',  label: 'Meta description duplicada' },

  // Encabezados
  h1_missing:          { category: 'Encabezados', severity: 'warning', label: 'Falta H1' },
  h1_multiple:         { category: 'Encabezados', severity: 'notice',  label: 'Multiples H1' },

  // Contenido
  thin_content:        { category: 'Contenido',  severity: 'warning', label: 'Contenido escaso' },

  // Indexabilidad
  noindex:             { category: 'Indexacion', severity: 'notice',  label: 'Pagina con noindex' },
  nofollow_page:       { category: 'Indexacion', severity: 'notice',  label: 'Pagina con nofollow' },
  canonical_missing:   { category: 'Indexacion', severity: 'notice',  label: 'Falta canonical' },
  canonical_other:     { category: 'Indexacion', severity: 'notice',  label: 'Canonical apunta a otra URL' },
  canonical_multiple:  { category: 'Indexacion', severity: 'warning', label: 'Multiples etiquetas canonical' },
  canonical_relative:  { category: 'Indexacion', severity: 'notice',  label: 'Canonical con URL relativa' },
  blocked_by_robots:   { category: 'Indexacion', severity: 'notice',  label: 'URL bloqueada por robots.txt' },
  orphan_page:         { category: 'Indexacion', severity: 'notice',  label: 'Pagina huerfana (en sitemap, sin enlaces internos)' },
  not_in_sitemap:      { category: 'Indexacion', severity: 'notice',  label: 'Pagina indexable ausente del sitemap' },

  // Imagenes
  img_missing_alt:     { category: 'Imagenes',   severity: 'warning', label: 'Imagenes sin atributo alt' },
  broken_image:        { category: 'Imagenes',   severity: 'warning', label: 'Imagen rota' },

  // Enlaces
  broken_link:         { category: 'Enlaces',    severity: 'critical', label: 'Enlace roto' },
  too_many_links:      { category: 'Enlaces',    severity: 'notice',  label: 'Demasiados enlaces' },
  mixed_content:       { category: 'Seguridad',  severity: 'warning', label: 'Contenido mixto (recursos HTTP en pagina HTTPS)' },

  // Mobile / tecnico
  viewport_missing:    { category: 'Mobile',     severity: 'warning', label: 'Falta meta viewport' },
  lang_missing:        { category: 'Tecnico',    severity: 'notice',  label: 'Falta atributo lang' },
  charset_missing:     { category: 'Tecnico',    severity: 'notice',  label: 'Falta charset' },
  not_https:           { category: 'Tecnico',    severity: 'warning', label: 'No usa HTTPS' },
  url_too_long:        { category: 'Tecnico',    severity: 'notice',  label: 'URL muy larga' },

  // Social / datos estructurados
  og_missing:          { category: 'Social',     severity: 'notice',  label: 'Sin Open Graph' },
  schema_missing:      { category: 'Datos estr.', severity: 'notice', label: 'Sin datos estructurados' },

  // Nivel sitio
  robots_missing:      { category: 'Sitio',      severity: 'warning', label: 'Falta robots.txt' },
  sitemap_missing:     { category: 'Sitio',      severity: 'warning', label: 'Falta sitemap.xml' },
};

export function makeIssue(code, message) {
  const info = RULE_INFO[code];
  return {
    code,
    category: info?.category ?? 'Otro',
    severity: info?.severity ?? 'notice',
    message: message ?? info?.label ?? code,
  };
}
