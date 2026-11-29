// =============================================================
// move.js – Umzug auf die neue Adresse (iterlift.com)
//
// Daten im Browser hängen an der Adresse: Was unter der alten Adresse
// gespeichert ist, sieht die App unter der neuen nicht. Deshalb:
//  1. Alte App: alle Daten verschlüsseln, auf den Server laden, einen
//     Umzugscode anzeigen (z. B. K7QM-2XRA-…). Der Schlüssel steckt nur im
//     Code – der Server kennt nur dessen Hash als Kennung, nie die Daten.
//  2. Neue App: Code eingeben (oder Link antippen) → Daten holen,
//     entschlüsseln, übernehmen. Der Code gilt 7 Tage.
// =============================================================

import { PUSH_SERVER } from './push-config.js';
import { exportJSON, importJSON, data } from './store.js';

// 29.11.2026: Domain iterlift.com gekündigt → Heimat ist wieder gymapp-de.pages.dev.
// Wer schon auf iterlift.com war, nimmt seine Daten per Umzugscode zurück.
export const NEW_HOST = 'gymapp-de.pages.dev';
export const NEW_HOME = 'https://gymapp-de.pages.dev';
export const MOVE_LIVE = true;

/** Läuft die App unter einer alten Adresse (iterlift.com, GitHub Pages)? */
export const onOldHome = () => /(^|\.)iterlift\.com$|\.github\.io$/.test(location.hostname);
export const onNewHome = () => location.hostname === NEW_HOST;

const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne I, O, 0, 1 (Verwechslung)
const enc = new TextEncoder();
// stückweise, sonst „Maximum call stack size exceeded“ bei großen Datenmengen
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u8) => [...u8].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));

/** Eingabe säubern: Großbuchstaben, nur erlaubte Zeichen. */
export const cleanCode = (s) => String(s || '').toUpperCase().split('').filter((c) => ABC.includes(c)).join('');
export const fmtCode = (c) => c.match(/.{1,4}/g).join('-');
export const validCode = (c) => cleanCode(c).length === 16;

function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(16));
  return [...r].map((x) => ABC[x % 32]).join('');
}
async function keysFor(code) {
  const id = hex(await sha('iterlift-move:' + code));
  const key = await crypto.subtle.importKey('raw', await sha('iterlift-move-key:' + code), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id, key };
}
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/** Kleine Einstellungen aus dem Browser-Speicher mitnehmen (ohne Anmeldung und Mitteilungs-Abo). */
function localBits() {
  const out = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('gym.') && !/^gym\.(acct|push|updated|data|active)/.test(k)) out[k] = localStorage.getItem(k);
  }
  return out;
}

/** Alte App: Daten verschlüsselt hochladen → Umzugscode. */
export async function startMove() {
  const code = newCode();
  const { id, key } = await keysFor(code);
  let bytes = enc.encode(JSON.stringify({ v: 1, json: exportJSON(), ls: localBits() }));
  let z = 0;
  if (typeof CompressionStream === 'function') { bytes = await pipe(bytes, new CompressionStream('gzip')); z = 1; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const r = await fetch(`${PUSH_SERVER}/move/${id}`, { method: 'POST', body: JSON.stringify({ z, iv: b64(iv), ct: b64(ct) }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Hochladen fehlgeschlagen');
  return code;
}

/** Neue App: Daten zum Code holen und übernehmen. Ersetzt die Daten auf diesem Gerät. */
export async function finishMove(input) {
  const code = cleanCode(input);
  if (code.length !== 16) throw new Error('Der Code hat 16 Zeichen.');
  const { id, key } = await keysFor(code);
  const r = await fetch(`${PUSH_SERVER}/move/${id}`, { cache: 'no-store' });
  if (r.status === 404) throw new Error('Code nicht gefunden – vertippt oder älter als 7 Tage?');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Abrufen fehlgeschlagen');
  const e = await r.json();
  let bytes;
  try { bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) }, key, unb64(e.ct))); } catch { throw new Error('Code passt nicht.'); }
  if (e.z) bytes = await pipe(bytes, new DecompressionStream('gzip'));
  const p = JSON.parse(new TextDecoder().decode(bytes));
  importJSON(p.json);
  for (const [k, v] of Object.entries(p.ls || {})) if (k.startsWith('gym.') && typeof v === 'string') { try { localStorage.setItem(k, v); } catch { /* voll */ } }
  return true;
}

/** Hat dieses Gerät schon eigene Daten? (dann vor dem Überschreiben fragen) */
export const hasOwnData = () => data.sessions.length > 0 || data.food.length > 0 || data.body.length > 0;
