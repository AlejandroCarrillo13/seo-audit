// Utilidades compartidas por el crawler y los parsers (robots/sitemap).

export const USER_AGENT = 'SEOAuditBot/1.0 (+historial-seo)';

// fetch con timeout duro para que ningun request cuelgue el proceso.
export async function fetchWithTimeout(url, opts = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Ejecuta fn sobre items con un maximo de `limit` en paralelo (control de concurrencia).
export async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

// Normaliza una URL para comparaciones y deduplicacion: sin hash, sin slash final
// (salvo raiz). Devuelve null si la URL es invalida.
export function normalizeUrl(u) {
  try {
    const url = new URL(u);
    url.hash = '';
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.href;
  } catch {
    return null;
  }
}
