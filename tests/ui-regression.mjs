import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

assert.ok(!app.includes('doubleProgressionNote'), 'El bloque explicativo de doble progresión no debe renderizarse');
assert.ok(!app.includes('rep-range-guide'), 'No debe quedar el bloque largo de explicación de rango');
assert.ok(app.includes('${repRange.min}–${repRange.max} reps'), 'El objetivo compacto de rango debe seguir mostrándose');
assert.ok(!app.includes('Entrenamientos completados'), 'No debe mostrarse el contador de entrenamientos completados en Entrenar');
assert.ok(!app.includes('Siguiente sesión propuesta'), 'No debe mostrarse el bloque de sesión propuesta');
assert.match(css, /\.session-pick\s*\{[^}]*display:\s*grid/s, 'Las sesiones deben aparecer en una lista vertical');
assert.match(css, /\.session-chip\s*\{[^}]*width:\s*100%/s, 'Cada sesión debe ocupar el ancho disponible');
assert.ok(html.includes('V1.0.6'), 'La cabecera debe identificar la versión 1.0.6');
assert.ok(sw.includes('1.0.6'), 'El nombre de caché debe cambiar para forzar la actualización');

console.log('8 comprobaciones de interfaz superadas.');
