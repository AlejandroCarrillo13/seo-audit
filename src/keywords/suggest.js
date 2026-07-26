// Descubrimiento de keywords GRATIS via Google Autocomplete (endpoint suggestqueries).
// No necesita API key. Devuelve las sugerencias que Google muestra al escribir,
// que son un excelente banco de long-tail keywords reales que la gente busca.
//
// Truco de expansion "alfabeto": para una semilla se consultan variantes
// "semilla a", "semilla b", ... y "que/como/mejor semilla", multiplicando ideas.
import { fetchWithTimeout } from '../util.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'.split('');
// Modificadores tipicos en espanol (intencion informacional/comercial).
const MODIFIERS = ['que', 'como', 'cual', 'mejor', 'precio', 'comprar', 'opiniones', 'vs', 'para', 'online'];

// Una sola consulta al autocomplete. hl = idioma, gl = pais.
async function suggestOnce(query, { hl = 'es', gl = 'co' } = {}) {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(query)}`;
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 6000);
    if (!res.ok) return [];
    const data = await res.json(); // formato: [query, [sugerencias...]]
    return Array.isArray(data?.[1]) ? data[1] : [];
  } catch {
    return [];
  }
}

// Expande una semilla en muchas ideas combinando el alfabeto + modificadores.
// `depth`: 'basic' (solo semilla + modificadores) o 'full' (tambien a-z).
export async function expandSeed(seed, { hl = 'es', gl = 'co', depth = 'basic' } = {}) {
  const base = seed.trim();
  if (!base) return [];

  const queries = [base, ...MODIFIERS.map((m) => `${m} ${base}`), ...MODIFIERS.map((m) => `${base} ${m}`)];
  if (depth === 'full') queries.push(...ALPHABET.map((c) => `${base} ${c}`));

  const seen = new Set();
  const out = [];
  // Concurrencia moderada para no gatillar rate-limit del endpoint.
  const batchSize = 5;
  for (let i = 0; i < queries.length; i += batchSize) {
    const batch = queries.slice(i, i + batchSize);
    const results = await Promise.all(batch.map((qq) => suggestOnce(qq, { hl, gl })));
    for (const list of results) {
      for (const s of list) {
        const term = s.toLowerCase().trim();
        if (term && !seen.has(term)) {
          seen.add(term);
          out.push(term);
        }
      }
    }
  }
  return out;
}
