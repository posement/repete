// Données : tout est chargé en mémoire et enregistré dans IndexedDB (sur l'appareil uniquement)
import { DEFAULT_CONF, stockModels, dayOf, naturalQueue, searchText } from './core.js';
export const S = { notes: new Map(), cards: new Map(), decks: new Map(), models: new Map(), confs: new Map(), revlog: [], settings: { theme: 'auto', swipe: true, fontScale: 1 }, today: null, lastBackup: 0 };
const STORES = ['notes', 'cards', 'decks', 'models', 'confs', 'revlog'];
let db;
const done = tx => new Promise((ok, ko) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => ko(tx.error || new Error('Enregistrement impossible')); });
const req = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
export async function open() {
  const r = indexedDB.open('repete', 1);
  r.onupgradeneeded = () => { for (const s of STORES) r.result.createObjectStore(s, { keyPath: 'id' }); r.result.createObjectStore('media'); r.result.createObjectStore('kv'); };
  db = await req(r);
  const tx = db.transaction([...STORES, 'kv']);
  const all = await Promise.all([...STORES.map(s => req(tx.objectStore(s).getAll())), req(tx.objectStore('kv').get('settings')), req(tx.objectStore('kv').get('today')), req(tx.objectStore('kv').get('lastBackup'))]);
  STORES.forEach((s, i) => { if (s === 'revlog') S.revlog = all[i]; else all[i].forEach(o => S[s].set(o.id, o)); });
  Object.assign(S.settings, all[6] || {}); S.today = all[7] || null; S.lastBackup = all[8] || 0;
  if (!S.confs.size) { const c = { ...DEFAULT_CONF, id: 1 }; S.confs.set(1, c); await put('confs', [c]); }
  if (!S.models.size) { const m = stockModels(Date.now()); m.forEach(x => S.models.set(x.id, x)); await put('models', m); }
  if (!S.decks.size) { const d = { id: 1, name: 'Mes cartes', conf: 1 }; S.decks.set(1, d); await put('decks', [d]); }
  await rollDay();
}
const clean = o => { if ('_t' in o) { const { _t, ...r } = o; return r; } return o; };
export async function put(store, objs) {
  if (!objs.length) return;
  for (let i = 0; i < objs.length; i += 5000) { const tx = db.transaction(store, 'readwrite'), s = tx.objectStore(store); for (const o of objs.slice(i, i + 5000)) s.put(clean(o)); await done(tx); }
}
export async function del(store, ids) { if (!ids.length) return; const tx = db.transaction(store, 'readwrite'), s = tx.objectStore(store); ids.forEach(i => s.delete(i)); await done(tx); }
export async function kv(k, v) { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); await done(tx); }
// Carte + historique + compteur du jour dans une seule transaction
export async function saveAnswer(cards, rev, delRev) {
  const tx = db.transaction(['cards', 'revlog', 'kv'], 'readwrite');
  cards.forEach(c => tx.objectStore('cards').put(c)); if (rev) tx.objectStore('revlog').put(rev); if (delRev) tx.objectStore('revlog').delete(delRev);
  tx.objectStore('kv').put(S.today, 'today'); await done(tx);
}
export async function putMedia(list) { const tx = db.transaction('media', 'readwrite'), s = tx.objectStore('media'); list.forEach(([n, b]) => s.put(b, n)); await done(tx); }
export const getMedia = n => req(db.transaction('media').objectStore('media').get(n.normalize('NFC')));
export const mediaNames = () => req(db.transaction('media').objectStore('media').getAllKeys());
export async function delMedia(names) { const tx = db.transaction('media', 'readwrite'); names.forEach(n => tx.objectStore('media').delete(n)); await done(tx); }
export async function wipe() { const tx = db.transaction([...STORES, 'media', 'kv'], 'readwrite'); [...STORES, 'media', 'kv'].forEach(s => tx.objectStore(s).clear()); await done(tx); }

// Nouveau jour : remet les compteurs à zéro et déterre les cartes
export async function rollDay() {
  const d = dayOf(Date.now()); if (S.today?.day === d) return false;
  S.today = { day: d, new: {}, rev: {} };
  const ch = []; for (const c of S.cards.values()) if (c.queue < -1) { c.queue = naturalQueue(c); ch.push(c); }
  await put('cards', ch); await kv('today', S.today); return true;
}
export const text = n => n._t ??= searchText(n);
let revIdx = null, revLen = -1;
export function revsOf(cid) {
  if (!revIdx || revLen !== S.revlog.length) { revIdx = new Map(); for (const r of S.revlog) { const a = revIdx.get(r.cid); a ? a.push(r) : revIdx.set(r.cid, [r]); } revLen = S.revlog.length; }
  return revIdx.get(cid) || [];
}

/* ---------- Paquets ---------- */
export const deckList = () => [...S.decks.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
export const confOf = did => S.confs.get(S.decks.get(did)?.conf) || S.confs.values().next().value;
export function subtree(did) { const n = S.decks.get(did)?.name; return new Set([...S.decks.values()].filter(d => d.name === n || d.name.startsWith(n + '::')).map(d => d.id)); }
export function ancestors(did) { const p = S.decks.get(did)?.name.split('::') || [], out = []; for (let i = 1; i <= p.length; i++) { const nm = p.slice(0, i).join('::'); for (const d of S.decks.values()) if (d.name === nm) { out.push(d.id); break; } } return out; }
export function remaining(did, kind) { const c = confOf(did); return Math.max(0, (kind === 'new' ? c.newPerDay : c.revPerDay) - (S.today[kind][did] || 0)); }
