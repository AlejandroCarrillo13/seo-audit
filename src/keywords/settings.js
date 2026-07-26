// Almacen de configuracion/credenciales del modulo Keywords, en la MISMA seo.db.
// Permite configurar las fuentes (GSC, DataForSEO, SerpApi) DESDE el programa,
// sin tocar variables de entorno. Las credenciales se guardan como pares clave/valor.
//
// Nota: es una herramienta local de un unico usuario; las credenciales viven en
// la BD local. Nunca se devuelven en claro por la API (se enmascaran).
import { db } from '../db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS kw_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);
`);

export function setSetting(key, value) {
  db.prepare(`
    INSERT INTO kw_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value == null ? null : String(value), new Date().toISOString());
}

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM kw_settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function deleteSetting(key) {
  db.prepare('DELETE FROM kw_settings WHERE key = ?').run(key);
}

// Enmascara un secreto para mostrarlo en la UI sin exponerlo (••••1234).
export function mask(value) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= 4) return '••••';
  return '••••' + s.slice(-4);
}
