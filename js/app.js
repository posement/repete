import * as C from './core.js';
import { S, open, put, del, kv, saveAnswer, putMedia, getMedia, mediaNames, delMedia, wipe, rollDay, text, revsOf, deckList, confOf, subtree, ancestors, remaining } from './store.js';
import { importApkg, exportApkg, freeId, mediaRefs, cssRefs } from './apkg.js';
import { h, icon, iconBtn, toast, sheet, menu, confirmBox, ask, busy, select, pickFile, shareFile } from './ui.js';
import { showCard, playAll, stopAudio, mediaUrl, sanitize } from './cardview.js';

const app = document.getElementById('app');
const FLAGS = ['Aucun', 'Rouge', 'Orange', 'Vert', 'Bleu', 'Rose', 'Turquoise', 'Violet'];
const FLAGC = ['', '#d64545', '#e58a2b', '#3f9c5a', '#3b7dd8', '#e07ab0', '#2fa9a0', '#8a63d2'];
const isDark = () => S.settings.theme === 'dark' || (S.settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
const applyTheme = () => document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); toast(e?.name === 'QuotaExceededError' ? 'Espace insuffisant sur cet appareil.' : 'Erreur : ' + (e?.message || e)); } };
const saveSettings = () => kv('settings', S.settings);
const plural = (n, s, p = s + 's') => `${n.toLocaleString('fr-FR')} ${n > 1 ? p : s}`;
const guid = () => { const a = crypto.getRandomValues(new Uint8Array(8)); return [...a].map(x => x.toString(36)).join('').slice(0, 12); };
let sql; // moteur SQLite chargé seulement à l'import / export
async function getSQL() {
  if (!sql) sql = (async () => { await new Promise((ok, ko) => { const s = h('script', { src: 'vendor/sql-wasm.js' }); s.onload = ok; s.onerror = () => ko(new Error('Module de lecture introuvable')); document.head.append(s); }); return globalThis.initSqlJs({ locateFile: f => 'vendor/' + f }); })().catch(e => { sql = null; throw e; });
  return sql;
}

/* ---------- Navigation ---------- */
const go = p => { location.hash = '#/' + p; };
const back = (fallback = '') => history.length > 1 ? history.back() : go(fallback);
let ready = false; // vrai une fois la base ouverte
let leave = null; // nettoyage / enregistrement avant de quitter un écran
const ROUTES = { '': decksView, study: studyView, add: addView, edit: editView, browse: browseView, stats: statsView, settings: settingsView, options: optionsView, types: typesView, type: typeView, help: helpView };
async function route() {
  if (leave) { const l = leave; leave = null; await l(); }
  document.querySelectorAll('dialog.sheet').forEach(d => d.close()); stopAudio();
  await rollDay(); const [name, ...args] = decodeURI(location.hash.slice(2)).split('/'); app.className = '';
  await (ROUTES[name] || decksView)(...args);
}
addEventListener('hashchange', guard(async () => { if (ready) await route(); }));
document.addEventListener('visibilitychange', guard(async () => { if (ready && document.visibilityState === 'visible') { if (await rollDay() || !location.hash.slice(2)) await route(); } }));
function screen(title, { tab, actions = [], backTo, content, big }) {
  const main = h('main', null, content);
  app.replaceChildren(h('header.top', { class: tab ? 'big' : '' }, backTo != null && iconBtn('back', 'Retour', () => back(backTo)), h('h1', null, title), actions), main,
    ...(tab ? [h('nav.tabs', { 'aria-label': 'Navigation' }, [['', 'decks', 'Paquets'], ['add', 'add', 'Ajouter'], ['browse', 'list', 'Parcourir'], ['stats', 'stats', 'Stats'], ['settings', 'gear', 'Réglages']].map(([p, i, l]) => h('a', { href: '#/' + p, 'aria-current': tab === i ? 'page' : null }, icon(i), l)))] : []));
  return main;
}

/* ---------- Files de révision ---------- */
function buildQueues(did, now = Date.now()) {
  const today = C.dayOf(now), dayEnd = C.dayStart(today + 1), ids = subtree(did), learn = [], later = [], rev = [], nw = [];
  for (const c of S.cards.values()) {
    if (!ids.has(c.did)) continue;
    if (c.queue === 1) { if (c.due <= now) learn.push(c); else if (c.due < dayEnd) later.push(c); }
    else if (c.queue === 2) { if (c.due <= today) rev.push(c); }
    else if (c.queue === 0) nw.push(c);
  }
  learn.sort((a, b) => a.due - b.due); later.sort((a, b) => a.due - b.due);
  rev.sort((a, b) => a.due - b.due || C.hash(a.id + today) - C.hash(b.id + today));
  const rnd = confOf(did).newOrder === 'random';
  nw.sort((a, b) => rnd ? C.hash(a.nid) - C.hash(b.nid) || a.ord - b.ord : a.due - b.due || a.id - b.id);
  const cap = (list, kind) => { const left = new Map(), anc = new Map(), out = []; for (const c of list) { if (!anc.has(c.did)) anc.set(c.did, ancestors(c.did).filter(x => ids.has(x))); const a = anc.get(c.did); for (const d of a) if (!left.has(d)) left.set(d, remaining(d, kind)); if (a.every(d => left.get(d) > 0)) { a.forEach(d => left.set(d, left.get(d) - 1)); out.push(c); } } return out; };
  return { learn, later, rev: cap(rev, 'rev'), nw: cap(nw, 'new') };
}
function allCounts() { // compteurs de l'écran d'accueil, limites comprises
  const now = Date.now(), today = C.dayOf(now), end = C.dayStart(today + 1), own = new Map(), byName = new Map(), kids = new Map();
  for (const d of S.decks.values()) { own.set(d.id, { n: 0, l: 0, r: 0, t: 0 }); byName.set(d.name, d); }
  for (const c of S.cards.values()) { const o = own.get(c.did); if (!o) continue; o.t++; if (c.queue === 0) o.n++; else if (c.queue === 1) { if (c.due < end) o.l++; } else if (c.queue === 2 && c.due <= today) o.r++; }
  for (const d of S.decks.values()) { const p = byName.get(d.name.split('::').slice(0, -1).join('::')); if (p) (kids.get(p.id) || kids.set(p.id, []).get(p.id)).push(d.id); }
  const out = new Map(), walk = id => { if (out.has(id)) return out.get(id); const o = { ...own.get(id) }; for (const k of kids.get(id) || []) { const x = walk(k); o.n += x.n; o.l += x.l; o.r += x.r; o.t += x.t; } o.n = Math.min(o.n, remaining(id, 'new')); o.r = Math.min(o.r, remaining(id, 'rev')); out.set(id, o); return o; };
  own.forEach((_, id) => walk(id)); return { counts: out, kids };
}
const cntView = (n, l, r, cur) => h('span.cnt', { 'aria-label': `${n} nouvelles, ${l} en apprentissage, ${r} à réviser` }, [[n, 'n'], [l, 'l'], [r, 'r']].map(([v, c]) => h('i', { class: v ? c : 'z' }, cur === c ? h('u', null, v) : v)));

/* ---------- Accueil : paquets ---------- */
function decksView() {
  const { counts, kids } = allCounts(), list = deckList(), hidden = new Set(), folded = new Set(S.settings.folded || []);
  let tot = 0; for (const d of list) if (!d.name.includes('::')) { const c = counts.get(d.id); tot += c.n + c.l + c.r; }
  const rows = list.map(d => {
    const parts = d.name.split('::'), par = parts.slice(0, -1).join('::');
    if (par && (hidden.has(par) || folded.has(par))) { hidden.add(d.name); return null; }
    const c = counts.get(d.id), has = kids.has(d.id);
    return h('div.deck', { style: `padding-left:${(parts.length - 1) * 18}px` },
      has && h('button.iconbtn.fold', { type: 'button', 'aria-label': 'Sous-paquets de ' + parts.at(-1), 'aria-expanded': String(!folded.has(d.name)), onclick: () => { folded.has(d.name) ? folded.delete(d.name) : folded.add(d.name); S.settings.folded = [...folded]; saveSettings(); decksView(); } }, icon('chev')),
      h('a', { href: '#/study/' + d.id }, h('span', null, parts.at(-1)), cntView(c.n, c.l, c.r)), iconBtn('more', 'Options de ' + parts.at(-1), () => deckMenu(d)));
  });
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches, ios = /iPhone|iPad/.test(navigator.userAgent);
  const old = S.notes.size > 20 && Date.now() - (S.lastBackup || S.settings.firstUse || 0) > 14 * C.DAY;
  screen('Répète', { tab: 'decks', actions: [iconBtn('more', 'Importer ou créer', () => menu('Ajouter', [['Importer un paquet Anki', importAnki, '', '.apkg, .colpkg'], ['Importer une liste', importText, '', 'CSV, texte'], ['Créer un paquet', newDeck]]))], content: [
    ios && !standalone && h('div.notice', null, h('b', null, 'Installe l’app avant d’importer tes cartes. '), 'Dans Safari : Partager, puis « Sur l’écran d’accueil ». Les cartes ajoutées ici ne suivent pas toujours dans l’app installée.'),
    old && h('div.notice', null, 'Ta dernière sauvegarde a plus de deux semaines. ', h('button.link', { type: 'button', onclick: backup }, 'Sauvegarder')),
    S.cards.size > 0 && h('p.today', null, tot ? h('b', null, plural(tot, 'carte') + ' à revoir aujourd’hui') : h('b', null, 'Tout est à jour pour aujourd’hui')),
    h('div.group', null, rows),
    !S.cards.size && h('div.empty', null, h('h2', null, 'Aucune carte pour l’instant'), h('p', null, 'Importe un paquet Anki ou écris ta première carte.'), h('button.primary', { type: 'button', onclick: importAnki }, 'Importer un paquet Anki'), h('button.secondary', { type: 'button', onclick: () => go('add') }, 'Créer une carte')),
  ] });
}
const newDeck = guard(async () => { const n = await ask('Nouveau paquet', '', { placeholder: 'Langues::Anglais' }, 'Utilise « :: » pour créer un sous-paquet.'); if (n) { await ensureDeck(n); route(); } });
async function ensureDeck(name) {
  name = name.split('::').map(x => x.trim()).filter(Boolean).join('::'); if (!name) return null; let d; const parts = name.split('::');
  for (let i = 1; i <= parts.length; i++) { const nm = parts.slice(0, i).join('::'); d = [...S.decks.values()].find(x => x.name === nm); if (!d) { d = { id: freeId(S.decks, Date.now()), name: nm, conf: S.confs.keys().next().value }; S.decks.set(d.id, d); await put('decks', [d]); } }
  return d;
}
function deckMenu(d) {
  const ids = subtree(d.id);
  menu(d.name, [
    ['Étude personnalisée', () => customStudy(d)], ['Options du paquet', () => go('options/' + d.id)], ['Parcourir les cartes', () => { S.query = `deck:"${d.name}"`; go('browse'); }],
    ['Renommer', guard(async () => { const n = await ask('Renommer le paquet', d.name); if (!n || n === d.name) return; if (n.startsWith(d.name + '::')) return toast('Un paquet ne peut pas être placé dans lui-même.'); if ([...S.decks.values()].some(x => x.name === n)) return toast('Ce nom est déjà pris.'); const old = d.name, ch = []; const par = n.split('::').slice(0, -1).join('::'); if (par) await ensureDeck(par); for (const i of ids) { const x = S.decks.get(i); x.name = n + x.name.slice(old.length); ch.push(x); } await put('decks', ch); route(); })],
    ['Exporter en .apkg', guard(async () => { const b = await busy('Export du paquet', async p => exportApkg(S, { SQL: await getSQL(), getMedia, dids: ids, progress: p })); await shareFile(b, d.name.replace(/[^\p{L}\p{N}]+/gu, '-') + '.apkg'); })],
    ['Supprimer', guard(async () => { const cs = [...S.cards.values()].filter(c => ids.has(c.did)); if (!await confirmBox('Supprimer ce paquet ?', `« ${d.name} » et ${plural(cs.length, 'carte')} seront supprimés définitivement.`, 'Supprimer', true)) return; await deleteCards(cs.map(c => c.id)); ids.forEach(i => S.decks.delete(i)); await del('decks', [...ids]); if (!S.decks.size) await ensureDeck('Mes cartes'); route(); }), 'danger'],
  ]);
}
async function deleteCards(ids) {
  const set = new Set(ids), nids = new Set(ids.map(i => S.cards.get(i)?.nid)); ids.forEach(i => S.cards.delete(i)); for (const c of S.cards.values()) nids.delete(c.nid); nids.delete(undefined);
  nids.forEach(n => S.notes.delete(n)); const rv = S.revlog.filter(r => set.has(r.cid)).map(r => r.id); S.revlog = S.revlog.filter(r => !set.has(r.cid));
  await del('cards', ids); await del('notes', [...nids]); await del('revlog', rv); undoStack = undoStack.filter(u => !u.cards.some(c => set.has(c.id)));
}

/* ---------- Import / export ---------- */
const importAnki = guard(async () => {
  const f = await pickFile(); if (!f) return;
  if (/\.(csv|tsv|txt)$/i.test(f.name)) return importText(f);
  navigator.storage?.persist?.();
  const r = await busy('Import du paquet', async p => {
    const r = await importApkg(f, S, { SQL: await getSQL(), putMedia, progress: p }); p('Enregistrement…');
    for (const [k, v] of Object.entries(r.changes)) await put(k, v); return r;
  }).catch(async e => { await reload(); throw e; });
  if (r.stats.settings) { Object.assign(S.settings, r.stats.settings); await saveSettings(); applyTheme(); }
  if (!S.settings.firstUse) { S.settings.firstUse = Date.now(); saveSettings(); }
  const mine = S.decks.get(1); if (mine?.name === 'Mes cartes' && S.decks.size > 1 && ![...S.cards.values()].some(c => c.did === 1)) { S.decks.delete(1); await del('decks', [1]); }
  await route(); const s = r.stats;
  await sheet('Import terminé', close => [h('div.group', null, [['Notes ajoutées', s.added], ['Notes mises à jour', s.updated], ['Notes déjà présentes', s.same], ['Cartes ajoutées', s.cards], ['Images et sons', s.media], s.missingMedia ? ['Médias manquants dans le fichier', s.missingMedia] : null].filter(Boolean).map(([a, b]) => h('div.row', null, h('span', null, a), h('small', null, b.toLocaleString('fr-FR'))))), h('button.primary', { type: 'button', onclick: () => close() }, 'OK')]);
});
async function reload() { ['notes', 'cards', 'decks', 'models', 'confs'].forEach(k => S[k].clear()); S.revlog = []; await open(); }
const backup = guard(async () => {
  const extra = { app: 'repete', confs: [...S.confs.values()], decks: Object.fromEntries([...S.decks.values()].map(d => [d.name, d.conf])), settings: S.settings };
  const b = await busy('Sauvegarde', async p => exportApkg(S, { SQL: await getSQL(), getMedia, extra, progress: p }));
  const d = new Date(); await shareFile(b, `repete-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.apkg`); S.lastBackup = Date.now(); await kv('lastBackup', S.lastBackup); if (!location.hash.slice(2)) decksView();
});
const importText = guard(async file => {
  const f = file instanceof File ? file : await pickFile(); if (!f) return;
  const { rows, meta } = C.parseCsv(await f.text()); if (!rows.length) return toast('Ce fichier ne contient aucune ligne.');
  let model = [...S.models.values()].find(m => m.name === meta.notetype) || [...S.models.values()].find(m => m.kind === 0 && m.flds.length >= 2) || S.models.values().next().value;
  let did = deckList().find(d => d.name === meta.deck)?.id || deckList()[0].id, tagCol = meta['tags column'] ? +meta['tags column'] - 1 : -1, html = meta.html === 'true';
  const ok = await sheet('Importer une liste', close => [h('p.muted', { style: 'margin-bottom:12px' }, `${plural(rows.length, 'ligne')}. Première : ${rows[0].slice(0, 4).join(' | ').slice(0, 120)}`), h('div.group', null,
    h('label.row', null, h('span', null, 'Type de note'), select([...S.models.values()].map(m => [m.id, m.name]), model.id, v => model = S.models.get(+v))),
    h('label.row', null, h('span', null, 'Paquet'), select(deckList().map(d => [d.id, d.name]), did, v => did = +v)),
    h('label.row', null, h('span', null, 'Colonne des étiquettes'), select([[-1, 'Aucune'], ...rows[0].map((_, i) => [i, 'Colonne ' + (i + 1)])], tagCol, v => tagCol = +v)),
    h('label.row', null, h('span', null, 'Contient du HTML'), h('input', { type: 'checkbox', checked: html, onchange: e => html = e.target.checked }))), h('p.muted', null, 'Les colonnes remplissent les champs dans l’ordre.'), h('button.primary', { type: 'button', onclick: () => close(true) }, 'Importer')]);
  if (!ok) return; let added = 0, skip = 0;
  await busy('Import de la liste', async () => {
    const seen = new Set([...S.notes.values()].filter(n => n.mid === model.id).map(n => C.strip(n.flds[0]))), ns = [], cs = [];
    for (const r of rows) { const cols = r.filter((_, i) => i !== tagCol).map(x => html ? x : C.esc(x).replace(/\n/g, '<br>')); const fl = model.flds.map((_, i) => cols[i] || ''); const k = C.strip(fl[0]); if (seen.has(k)) { skip++; continue; } const x = makeNote(model, fl, tagCol >= 0 ? (r[tagCol] || '').split(/\s+/).filter(Boolean) : [], did); if (!x.cards.length) { S.notes.delete(x.note.id); skip++; continue; } seen.add(k); ns.push(x.note); cs.push(...x.cards); added++; }
    await put('notes', ns); await put('cards', cs);
  });
  await route(); toast(`${plural(added, 'note ajoutée', 'notes ajoutées')}${skip ? `, ${skip} ignorée${skip > 1 ? 's' : ''} (vides ou en double)` : ''}`);
});
let posCache = 0;
const nextPos = () => { if (!posCache) for (const c of S.cards.values()) if (c.type === 0 && c.due > posCache) posCache = c.due; return ++posCache; };
const newCard = (note, ord, did, pos) => { const c = C.resetCard({ id: freeId(S.cards, Date.now()), nid: note.id, did, ord, flags: 0 }, pos); S.cards.set(c.id, c); return c; };
function makeNote(model, flds, tags, did) {
  const note = { id: freeId(S.notes, Date.now()), guid: guid(), mid: model.id, mod: Math.floor(Date.now() / 1000), tags, flds }; S.notes.set(note.id, note); const pos = nextPos();
  return { note, cards: C.cardOrds(note, model).map(o => newCard(note, o, did, pos)) };
}

/* ---------- Révision ---------- */
let undoStack = [], cram = null;
async function studyView(id) {
  const did = +id, isCram = id === 'cram';
  if (isCram && !cram) return go(''); if (!isCram && !S.decks.has(did)) return go('');
  const deck = isCram ? null : S.decks.get(did), name = isCram ? cram.name : deck.name.split('::').pop();
  let card = null, side = 'q', shown = 0, ctx = {}, sounds = [], input = null, waitT, tickT, lock = false, early = false, alive = true;
  app.className = 'study';
  const cnt = h('span'), undoB = iconBtn('undo', 'Annuler la dernière réponse', () => undo()), moreB = iconBtn('more', 'Actions sur la carte', () => cardMenu());
  const host = h('div'), box = h('div.cardbox', { onclick: e => { if (side === 'q' && card && !e.composedPath().some(x => /^(A|BUTTON|INPUT|SUMMARY|AUDIO|VIDEO)$/.test(x.tagName))) flip(); } }, host), foot = h('div.bar-bottom'), main = h('main', null, box), clock = h('span.muted');
  app.replaceChildren(h('header.top', null, iconBtn('back', 'Retour', () => go('')), h('h1', null, name), clock, cnt, undoB, moreB), main, foot);
  const conf = () => confOf(card ? card.did : did);
  const next = guard(async () => {
    clearTimeout(waitT); clearInterval(tickT); stopAudio(); if (!alive) return; await rollDay(); card = null; side = 'q'; clock.textContent = ''; undoB.disabled = !undoStack.length;
    if (isCram) { while (cram.ids.length && !S.cards.has(cram.ids[0])) cram.ids.shift(); cnt.replaceChildren(h('span.cnt', null, plural(cram.ids.length, 'carte'))); if (!cram.ids.length) return finished(null); card = S.cards.get(cram.ids[0]); return show(); }
    const q = buildQueues(did), done = ancestors(did).length ? (S.today.new[did] || 0) + (S.today.rev[did] || 0) : 0;
    let kind;
    if (q.learn.length) { card = q.learn[0]; kind = 'l'; }
    else if (q.rev.length + q.nw.length) { const n = C.hash(done + ':' + S.today.day) % (q.rev.length + q.nw.length) < q.nw.length; card = n ? q.nw[0] : q.rev[0]; kind = n ? 'n' : 'r'; }
    else if (early && q.later.length) { card = q.later[0]; kind = 'l'; }
    early = false; cnt.replaceChildren(cntView(q.nw.length, q.learn.length + q.later.length, q.rev.length, kind));
    if (!card) return finished(q.later[0]); return show();
  });
  const show = async () => {
    const note = S.notes.get(card.nid), model = S.models.get(note.mid); shown = Date.now(); side = 'q'; moreB.disabled = false; box.querySelector('.empty')?.remove();
    ctx = { note, model, ...C.renderCard({ note, model, ord: card.ord, deckName: S.decks.get(card.did)?.name, flag: card.flags }) };
    paintFlag(); if (conf().timer) { const t = () => clock.textContent = Math.min(60, Math.round((Date.now() - shown) / 1000)) + ' s'; t(); tickT = setInterval(t, 1000); }
    const r = await showCard(host, { html: ctx.q, css: model.css, ord: card.ord, note, side: 'q', dark: isDark(), scale: S.settings.fontScale });
    sounds = r.sounds; input = r.input; box.scrollTop = 0; if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); flip(); } });
    foot.replaceChildren(h('button.primary', { type: 'button', onclick: flip }, 'Afficher la réponse'));
    if (conf().autoplay && sounds.length) playAll(sounds);
  };
  const paintFlag = () => { box.classList.toggle('flagged', !!card.flags); box.style.setProperty('--flag', FLAGC[card.flags || 0]); };
  const flip = guard(async () => {
    if (!card || side === 'a' || lock) return; side = 'a'; clearInterval(tickT); const typed = input?.value, now = Date.now(), cf = conf();
    const r = await showCard(host, { html: ctx.a, own: ctx.aOwn, css: ctx.model.css, ord: card.ord, note: ctx.note, side: 'a', typed, dark: isDark(), scale: S.settings.fontScale });
    sounds = r.sounds; const an = host.shadowRoot.getElementById('answer'); if (an && box.scrollHeight > box.clientHeight) an.scrollIntoView({ block: 'start' });
    if (isCram && !cram.resched) foot.replaceChildren(h('div.rate', { style: 'grid-template-columns:1fr 1fr' }, h('button', { type: 'button', onclick: () => cramNext(false) }, h('span.g1', null, 'À revoir')), h('button', { type: 'button', onclick: () => cramNext(true) }, h('span.g3', null, 'Su'))));
    else foot.replaceChildren(h('div.rate', null, ['À revoir', 'Difficile', 'Bien', 'Facile'].map((l, i) => h('button', { type: 'button', onclick: () => answer(i + 1) }, h('span', { class: 'g' + (i + 1) }, l), h('small', null, C.fmtDelay(C.schedule(card, i + 1, cf, now), now))))), h('button.later', { type: 'button', onclick: later }, icon('clock'), 'Revoir dans…'));
    if (cf.autoplay && sounds.length) playAll(sounds); else stopAudio();
  });
  const cramNext = ok => { const c = cram.ids.shift(); if (!ok) cram.ids.splice(Math.min(cram.ids.length, 6), 0, c); next(); };
  const snap = (cards, extra) => { undoStack.push({ cards: cards.map(c => ({ ...c })), today: structuredClone(S.today), did: id, ...extra }); if (undoStack.length > 60) undoStack.shift(); };
  const answer = guard(async g => {
    if (!card || side !== 'a' || lock) return; lock = true;
    try {
      const now = Date.now(), cf = conf(), nc = C.schedule(card, g, cf, now), leech = nc.leech; delete nc.leech; const sib = [];
      if (cf.bury && !isCram) for (const c of S.cards.values()) if (c.nid === card.nid && c.id !== card.id && (c.queue === 0 || c.queue === 2)) sib.push(c);
      let rid = now; while (S.revlog.length && S.revlog.at(-1).id >= rid) rid = S.revlog.at(-1).id + 1;
      const rev = { id: rid, cid: card.id, ease: g, ivl: nc.queue === 1 ? -Math.round((nc.due - now) / 1000) : nc.ivl, factor: nc.factor || 0, time: Math.min(60000, now - shown), type: card.type === 0 ? 0 : card.type === 2 ? 1 : card.type === 3 ? 2 : 0 };
      const tagged = leech && !ctx.note.tags.includes('leech'); snap([card, ...sib], { rev: rid, cram: isCram ? [...cram.ids] : null, untag: tagged ? ctx.note.id : 0 });
      if (card.queue === 0 || card.queue === 2) { const k = card.type === 0 ? 'new' : 'rev'; for (const d of ancestors(card.did)) S.today[k][d] = (S.today[k][d] || 0) + 1; }
      if (nc.queue === 1) { const end = C.dayStart(S.today.day + 1); if (nc.due < end && nc.due >= end - 30 * C.MIN) nc.due = Math.min(nc.due, end - 1); }
      S.cards.set(nc.id, nc); S.revlog.push(rev); const ch = [nc]; sib.forEach(c => { const b = { ...c, queue: -3 }; S.cards.set(b.id, b); ch.push(b); });
      await saveAnswer(ch, rev);
      if (leech) { if (tagged) { ctx.note.tags.push('leech'); await put('notes', [ctx.note]); } toast(cf.leechAction === 'suspend' ? 'Carte trop souvent oubliée : elle est suspendue.' : 'Carte souvent oubliée : étiquette « leech » ajoutée.'); }
      if (isCram) { cram.ids.shift(); if (nc.queue === 1 && nc.due - now < 3600e3) cram.ids.splice(Math.min(cram.ids.length, 6), 0, nc.id); }
    } finally { lock = false; } await next();
  });
  const apply = async (cards, msg) => { snap(cards.map(c => S.cards.get(c.id)), { cram: isCram ? [...cram.ids] : null }); cards.forEach(c => S.cards.set(c.id, c)); await saveAnswer(cards); if (isCram) cram.ids.shift(); await next(); if (msg) toast(msg, ['Annuler', () => undo()]); };
  const later = () => sheet('Revoir cette carte dans…', close => { const pick = (m, l) => { close(); apply([C.snooze(card, m, Date.now())], 'Carte prévue ' + l); }; return [h('div.chips', null, [[5, '5 min'], [10, '10 min'], [20, '20 min'], [30, '30 min'], [60, '1 h'], [180, '3 h'], [1440, 'Demain'], [4320, '3 jours'], [10080, '1 semaine']].map(([m, l]) => h('button', { type: 'button', onclick: () => pick(m, m === 1440 ? 'demain' : 'dans ' + l) }, l))), h('button.secondary', { type: 'button', onclick: async () => { close(); const v = await ask('Durée au choix', '', { placeholder: '45m, 2h ou 5j' }, 'm = minutes, h = heures, j = jours'); if (!v) return; const m = C.parseSteps(v)[0]; m ? apply([C.snooze(card, m, Date.now())], 'Carte prévue dans ' + v) : toast('Durée non comprise. Exemple : 45m, 2h ou 5j.'); } }, 'Autre durée'), h('p.muted', { style: 'margin-top:12px' }, 'La carte revient au moment choisi, sans être notée.')]; });
  const undo = guard(async () => {
    const u = undoStack.pop(); if (!u) return; u.cards.forEach(c => S.cards.set(c.id, c)); if (u.today.day === S.today.day) S.today = u.today; if (u.rev) S.revlog = S.revlog.filter(r => r.id !== u.rev); if (u.cram && cram) cram.ids = u.cram;
    if (u.untag) { const n = S.notes.get(u.untag); if (n) { n.tags = n.tags.filter(t => t !== 'leech'); await put('notes', [n]); } }
    await saveAnswer(u.cards, null, u.rev); document.querySelector('.toast')?.remove(); clearTimeout(waitT); clearInterval(tickT); stopAudio();
    const c = S.cards.get(u.cards[0].id); if (c && u.did === id) { card = c; const q = isCram ? null : buildQueues(did); cnt.replaceChildren(q ? cntView(q.nw.length, q.learn.length + q.later.length, q.rev.length) : h('span.cnt', null, plural(cram.ids.length, 'carte'))); undoB.disabled = !undoStack.length; await show(); } else await next();
  });
  const cardMenu = () => { if (!card) return; const sib = () => [...S.cards.values()].filter(c => c.nid === card.nid);
    menu('Cette carte', [['Modifier la note', () => go('edit/' + card.nid)], sounds.length && ['Réécouter', () => playAll(sounds)], ['Drapeau', () => pickFlag(card.flags, async f => { card = { ...card, flags: f }; S.cards.set(card.id, card); await put('cards', [card]); paintFlag(); }), '', FLAGS[card.flags || 0]],
      ['Marquer la note', guard(async () => { const n = ctx.note, on = n.tags.includes('marked'); n.tags = on ? n.tags.filter(t => t !== 'marked') : [...n.tags, 'marked']; n.mod = Math.floor(Date.now() / 1000); await put('notes', [n]); toast(on ? 'Marque retirée' : 'Note marquée'); }), '', ctx.note.tags.includes('marked') ? 'marquée' : ''],
      ['Enterrer jusqu’à demain', () => apply([{ ...card, queue: -3 }], 'Carte enterrée')], ['Enterrer la note', () => apply([card, ...sib().filter(c => c.id !== card.id && c.queue >= 0)].map(c => ({ ...c, queue: -3 })), 'Note enterrée')],
      ['Suspendre la carte', () => apply([{ ...card, queue: -1 }], 'Carte suspendue')], ['Suspendre la note', () => apply([card, ...sib().filter(c => c.id !== card.id)].map(c => ({ ...c, queue: -1 })), 'Note suspendue')],
      ['Choisir la date', async () => { const v = await ask('Revoir dans combien de jours ?', '1', { type: 'number', min: 0, inputMode: 'numeric' }); if (v != null && +v >= 0) apply([C.setDue(card, Math.round(+v), Date.now())], 'Date modifiée'); }], ['Remettre à zéro', () => apply([C.resetCard(card, nextPos())], 'Carte remise à zéro')],
      ['Informations', () => cardInfo(card)], ['Supprimer la note', guard(async () => { const l = sib(); if (await confirmBox('Supprimer cette note ?', `${plural(l.length, 'carte')} et leur historique seront supprimés définitivement.`, 'Supprimer', true)) { await deleteCards(l.map(c => c.id)); next(); } }), 'danger']]); };
  const finished = nextLearn => {
    moreB.disabled = true; host.shadowRoot?.replaceChildren(); foot.replaceChildren(); const old = box.querySelector('.empty'); old?.remove();
    const el = h('div.empty'); box.append(el); foot.append(h('button.secondary', { type: 'button', style: 'margin:0', onclick: () => go('') }, 'Retour aux paquets'));
    if (nextLearn) { const t = h('p.timer'); el.append(h('h2', null, 'Prochaine carte dans'), t, h('button.primary', { type: 'button', style: 'margin-top:20px', onclick: () => { early = true; next(); } }, 'La voir maintenant')); const tick = () => { const s = Math.max(0, Math.ceil((nextLearn.due - Date.now()) / 1000)); t.textContent = s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s <= 0) next(); }; tick(); tickT = setInterval(tick, 500); }
    else el.append(h('h2', null, isCram ? 'Session terminée' : 'C’est fini pour aujourd’hui'), h('p', null, isCram ? 'Toutes les cartes de cette session sont passées.' : 'Les prochaines cartes arriveront selon leur planning.'), !isCram && h('button.secondary', { type: 'button', onclick: () => customStudy(deck) }, 'Étudier davantage'));
  };
  // gestes : balayer à gauche = à revoir, à droite = bien
  let sx, sy; box.addEventListener('touchstart', e => { sx = e.touches.length === 1 ? e.touches[0].clientX : null; sy = e.touches[0].clientY; }, { passive: true });
  box.addEventListener('touchend', e => { if (sx == null || !S.settings.swipe || !card) return; const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; if (sx < 24 || Math.abs(dx) < 80 || Math.abs(dy) > Math.abs(dx) * .6) return; if (side === 'q') flip(); else if (isCram && !cram.resched) cramNext(dx > 0); else answer(dx > 0 ? 3 : 1); }, { passive: true });
  const key = e => { if (document.querySelector('dialog[open]') || e.composedPath()[0].tagName === 'INPUT' || e.metaKey || e.ctrlKey) return; if ((e.key === ' ' || e.key === 'Enter') && e.target.tagName !== 'BUTTON') { e.preventDefault(); side === 'q' ? flip() : isCram && !cram.resched ? cramNext(true) : answer(3); } else if (/^[1-4]$/.test(e.key) && side === 'a') isCram && !cram.resched ? cramNext(+e.key > 1) : answer(+e.key); else if (e.key === 'u') undo(); else if (e.key === 'r') playAll(sounds); };
  document.addEventListener('keydown', key);
  leave = () => { alive = false; clearTimeout(waitT); clearInterval(tickT); document.removeEventListener('keydown', key); };
  await next();
}
const pickFlag = (cur, fn) => menu('Drapeau', FLAGS.map((l, i) => [l, guard(() => fn(i)), '', i === (cur || 0) ? 'actuel' : '']));
function cardInfo(c) {
  const n = S.notes.get(c.nid), m = S.models.get(n.mid), rv = revsOf(c.id), d = ms => new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  sheet('Informations', () => [h('div.group', null, [['Paquet', S.decks.get(c.did)?.name], ['Type de note', m.name], ['Créée le', d(c.id)], c.last && ['Dernière révision', d(c.last)], ['Prochaine révision', c.queue === -1 ? 'suspendue' : c.queue < 0 ? 'demain (enterrée)' : c.queue === 0 ? 'nouvelle carte' : c.queue === 1 ? new Date(c.due).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : d(C.dayStart(c.due))], c.ivl && ['Intervalle', C.fmtDays(c.ivl)], ['Révisions', c.reps || 0], ['Oublis', c.lapses || 0], c.s && ['Stabilité', C.fmtDays(c.s)], c.d && ['Difficulté', Math.round((c.d - 1) / 9 * 100) + ' %'], c.s && c.last && ['Probabilité de rappel', Math.round(100 * C.retrievability(Math.max(0, C.dayOf(Date.now()) - C.dayOf(c.last)), c.s)) + ' %']].filter(Boolean).map(([a, b]) => h('div.row', null, h('span', null, a), h('small', null, b)))),
    rv.length > 0 && [h('p.lab', null, 'Historique'), h('div.group', null, rv.slice(-30).reverse().map(r => h('div.row', null, h('span', null, new Date(r.id).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })), h('small', null, `${['Manuel', 'À revoir', 'Difficile', 'Bien', 'Facile'][r.ease] || r.ease} → ${r.ivl < 0 ? Math.round(-r.ivl / 60) + ' min' : C.fmtDays(r.ivl)}`))))]]);
}
function customStudy(d) {
  const ids = subtree(d.id), now = Date.now(), today = C.dayOf(now), cards = () => [...S.cards.values()].filter(c => ids.has(c.did) && c.queue !== -1), start = (list, name, resched) => { if (!list.length) return toast('Aucune carte ne correspond.'); cram = { ids: list.sort((a, b) => C.hash(a.id + now) - C.hash(b.id + now)).map(c => c.id), name, resched }; if (location.hash === '#/study/cram') route(); else go('study/cram'); };
  const more = async kind => { const v = +await ask(kind === 'new' ? 'Nouvelles cartes en plus' : 'Révisions en plus', '10', { type: 'number', min: 1, inputMode: 'numeric' }); if (!(v > 0)) return; for (const x of new Set([...ids, ...ancestors(d.id)])) S.today[kind][x] = (S.today[kind][x] || 0) - v; await kv('today', S.today); if (location.hash === '#/study/' + d.id) route(); else go('study/' + d.id); };
  menu('Étude personnalisée', [['Plus de nouvelles cartes aujourd’hui', guard(() => more('new'))], ['Plus de révisions aujourd’hui', guard(() => more('rev'))],
    ['Réviser en avance', async () => { const v = +await ask('Cartes prévues dans les … jours', '3', { type: 'number', min: 1, inputMode: 'numeric' }); if (v > 0) start(cards().filter(c => c.queue === 2 && c.due <= today + v), 'En avance', true); }, '', 'replanifie'],
    ['Cartes oubliées cette semaine', () => { const s = new Set(S.revlog.filter(r => r.ease === 1 && C.dayOf(r.id) > today - 7).map(r => r.cid)); start(cards().filter(c => s.has(c.id)), 'Cartes oubliées'); }, '', 'sans replanifier'],
    ['Par recherche ou étiquette', async () => { const q = await ask('Session filtrée', '', { placeholder: 'tag:verbes -is:new' }, 'Même syntaxe que dans Parcourir. Le planning ne change pas.'); if (q) { const f = compile(q); start(cards().filter(c => f(c, S.notes.get(c.nid))), 'Session filtrée'); } }, '', 'sans replanifier'],
    ['Tout passer en revue', () => start(cards(), 'Tout revoir'), '', 'sans replanifier']]);
}

/* ---------- Éditeur ---------- */
async function toEdit(html) { const d = new DOMParser().parseFromString('<body>' + html, 'text/html'); sanitize(d.body); for (const i of d.body.querySelectorAll('img[src]')) { const s = i.getAttribute('src'); if (/^(https?|data|blob):/i.test(s)) continue; i.dataset.file = s; const u = await mediaUrl(s); if (u) i.setAttribute('src', u); } return [...d.body.childNodes]; }
function fromEdit(el) { const c = el.cloneNode(true); c.querySelectorAll('img[data-file]').forEach(i => { i.setAttribute('src', i.dataset.file); i.removeAttribute('data-file'); }); c.querySelectorAll('a[rel]').forEach(a => { a.removeAttribute('rel'); a.removeAttribute('target'); }); const s = c.innerHTML; return /^(<br>|<div><br><\/div>|\s)*$/.test(s) ? '' : s; }
async function storeFile(blob, name) {
  const names = new Set(await mediaNames()); const dot = name.lastIndexOf('.'), b = name.slice(0, dot).replace(/[\\/:*?"<>|[\]#%]/g, '_').normalize('NFC') || 'media', x = name.slice(dot); let n = b + x, i = 1; while (names.has(n)) n = `${b}-${i++}${x}`; await putMedia([[n, blob]]); return n;
}
async function shrink(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type)) return [file, file.name || 'image.png'];
  try { const im = await createImageBitmap(file, { imageOrientation: 'from-image' }), k = Math.min(1, 1600 / Math.max(im.width, im.height)); if (k === 1 && file.size < 6e5 && !/hei/.test(file.type)) return [file, file.name || 'image.png']; const c = h('canvas', { width: Math.round(im.width * k), height: Math.round(im.height * k) }), png = file.type === 'image/png'; c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); const b = await new Promise(r => c.toBlob(r, png ? 'image/png' : 'image/jpeg', .85)); return [b, (file.name || 'image').replace(/\.\w+$/, '') + (png ? '.png' : '.jpg')]; } catch { return [file, file.name || 'image.jpg']; }
}
async function fieldsEditor(model, values) {
  let cur = null, range = null; const eds = [];
  const wrap = [];
  for (let i = 0; i < model.flds.length; i++) {
    const e = h('div.edit', { contentEditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': model.flds[i] }); e.append(...await toEdit(values[i] || '')); let raw = null;
    const src = h('textarea.field', { 'aria-label': model.flds[i] + ' (HTML)', style: 'display:none;margin:0', spellcheck: false });
    const tog = h('button.link', { type: 'button', onclick: guard(async () => { if (raw == null) { raw = src.value = fromEdit(e); e.style.display = 'none'; src.style.display = ''; tog.textContent = 'Texte'; } else { e.replaceChildren(...await toEdit(src.value)); raw = null; e.style.display = ''; src.style.display = 'none'; tog.textContent = 'HTML'; } }) }, 'HTML');
    e.addEventListener('focus', () => cur = e); if (i === 0) cur = e;
    e.addEventListener('paste', guard(async ev => { const f = [...ev.clipboardData.files].filter(x => /^(image|audio)/.test(x.type)); if (f.length) { ev.preventDefault(); for (const x of f) await insFile(x); return; } const t = ev.clipboardData.getData('text/html'); if (t) { ev.preventDefault(); const d = new DOMParser().parseFromString(t, 'text/html'); sanitize(d.body); d.body.querySelectorAll('style,title').forEach(x => x.remove()); d.body.querySelectorAll('*').forEach(x => { x.removeAttribute('style'); x.removeAttribute('class'); x.removeAttribute('id'); }); document.execCommand('insertHTML', false, d.body.innerHTML.trim()); } }));
    eds.push(() => raw == null ? fromEdit(e) : src.value); wrap.push(h('div.fld', null, h('div.lab', null, h('span', null, model.flds[i]), tog), e, src));
  }
  const keep = () => { const s = getSelection(); if (s.rangeCount && cur?.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); };
  const restore = () => { cur.focus(); if (range && cur.contains(range.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(range); } };
  const ins = html => { restore(); document.execCommand('insertHTML', false, html); };
  const insFile = async f => { keep(); const img = /^image/.test(f.type), [b, nm] = img ? await shrink(f) : [f, f.name || 'son.m4a'], n = await storeFile(b, nm); if (img) { const u = await mediaUrl(n); ins(`<img src="${u}" data-file="${C.esc(n)}">`); } else ins(`[sound:${C.esc(n)}]`); };
  const cmd = c => () => { restore(); document.execCommand(c); };
  const cloze = same => { const all = eds.map(f => f()).join(' '), max = Math.max(0, ...C.clozeOrds(all)), n = Math.max(1, same ? max : max + 1); const t = h('div'); const s = getSelection(); if (s.rangeCount) t.append(s.getRangeAt(0).cloneContents()); ins(`{{c${n}::${t.innerHTML || '…'}}}`); };
  let rec = null; const recB = h('button', { type: 'button', 'aria-label': 'Enregistrer un son', title: 'Enregistrer un son', onclick: guard(async () => { if (rec) return rec.stop(); keep(); const st = await navigator.mediaDevices.getUserMedia({ audio: true }), parts = []; rec = new MediaRecorder(st); rec.ondataavailable = e => parts.push(e.data); rec.onstop = guard(async () => { st.getTracks().forEach(t => t.stop()); const ty = rec.mimeType || 'audio/mp4'; rec = null; recB.classList.remove('rec'); await insFile(new File([new Blob(parts, { type: ty })], `enregistrement-${Date.now()}.${/webm/.test(ty) ? 'webm' : /ogg/.test(ty) ? 'ogg' : 'm4a'}`, { type: ty })); toast('Son ajouté'); }); rec.start(); recB.classList.add('rec'); toast('Enregistrement en cours. Touche le micro pour arrêter.'); }) }, icon('mic'));
  const tb = (label, content, fn) => h('button', { type: 'button', 'aria-label': label, title: label, onclick: fn }, content);
  const tools = h('div.tools', { onpointerdown: e => { keep(); if (e.target.closest('button')) e.preventDefault(); } }, tb('Gras', h('b', null, 'G'), cmd('bold')), tb('Italique', h('i', null, 'I'), cmd('italic')), tb('Souligné', h('u', null, 'S'), cmd('underline')), tb('Liste', icon('list'), cmd('insertUnorderedList')),
    model.kind === 1 && tb('Nouveau trou', '[…]+', () => cloze(false)), model.kind === 1 && tb('Même trou', '[…]', () => cloze(true)), tb('Image', icon('image'), guard(async () => { const f = await pickFile('image/*'); if (f) await insFile(f); })), tb('Fichier son', icon('sound'), guard(async () => { const f = await pickFile('audio/*'); if (f) await insFile(f); })), recB, tb('Formule', '√x', () => ins('\\( \\)')),
    tb('Couleur', h('span', { style: 'color:#d64545;font-weight:700' }, 'A'), () => { restore(); const sel = range; menu('Couleur du texte', [['Rouge', '#d64545'], ['Bleu', '#3b7dd8'], ['Vert', '#3f9c5a'], ['Orange', '#e58a2b']].map(([l, c]) => [l, () => { range = sel; restore(); document.execCommand('foreColor', false, c); }])); }), tb('Effacer la mise en forme', 'T̶', cmd('removeFormat')));
  return { el: [tools, ...wrap], values: () => eds.map(f => f()), focus: () => cur?.focus(), stop: () => { if (rec) rec.stop(); } };
}
const tagInput = v => h('input.field', { type: 'text', value: v, placeholder: 'verbes chapitre::1', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Étiquettes', style: 'margin:0', list: 'taglist' });
const tagList = () => { const s = new Set(); S.notes.forEach(n => n.tags.forEach(t => s.add(t))); return h('datalist', { id: 'taglist' }, [...s].sort().slice(0, 300).map(t => h('option', { value: t }))); };
const parseTags = s => [...new Set(s.trim().split(/[\s,]+/).filter(Boolean))];
let draft = null;
async function addView() {
  let mid = S.settings.lastModel, did = S.settings.lastDeck; if (!S.models.has(mid)) mid = S.models.keys().next().value; if (!S.decks.has(did)) did = deckList()[0].id;
  const model = S.models.get(mid), tags = tagInput(draft?.tags ?? S.settings.lastTags ?? ''), ed = await fieldsEditor(model, draft?.flds || []);
  const save = guard(async () => {
    const v = ed.values(); if (!C.strip(v[0]) && !/<img|\[sound/.test(v[0])) return toast(`Le champ « ${model.flds[0]} » est vide.`);
    const k = C.strip(v[0]); if (k && [...S.notes.values()].some(n => n.mid === mid && C.strip(n.flds[0]) === k) && !await confirmBox('Cette note existe déjà', `Une note commence par « ${k.slice(0, 80)} ».`, 'Ajouter quand même')) return;
    const x = makeNote(model, v, parseTags(tags.value), did); if (!x.cards.length) { S.notes.delete(x.note.id); return toast(model.kind === 1 ? 'Ajoute au moins un trou avec le bouton […]+.' : 'Cette note ne produit aucune carte : remplis les champs du recto.'); }
    await put('notes', [x.note]); await put('cards', x.cards); Object.assign(S.settings, { lastModel: mid, lastDeck: did, lastTags: tags.value, firstUse: S.settings.firstUse || Date.now() }); await saveSettings(); navigator.storage?.persist?.(); draft = null; leave = null; ed.stop(); await addView(); toast(plural(x.cards.length, 'carte ajoutée', 'cartes ajoutées')); document.querySelector('.edit')?.focus();
  });
  const sw = async () => { draft = { flds: ed.values(), tags: tags.value }; leave = null; ed.stop(); S.settings.lastModel = mid; S.settings.lastDeck = did; await saveSettings(); addView(); };
  screen('Ajouter', { tab: 'add', content: [h('div.group', null, h('label.row', null, h('span', null, 'Type'), select([...S.models.values()].map(m => [m.id, m.name]), mid, v => { mid = +v; sw(); })), h('label.row', null, h('span', null, 'Paquet'), select([...deckList().map(d => [d.id, d.name]), ['new', 'Nouveau paquet…']], did, async v => { if (v === 'new') { const n = await ask('Nouveau paquet'); if (n) did = (await ensureDeck(n))?.id || did; } else did = +v; sw(); }))),
    ed.el, h('div.fld', null, h('p.lab', null, 'Étiquettes'), tags, tagList()), h('button.primary', { type: 'button', onclick: save }, 'Ajouter'), h('button.secondary', { type: 'button', onclick: () => preview(model, ed.values()) }, 'Aperçu')] });
  leave = () => { ed.stop(); const f = ed.values(); draft = f.some(Boolean) ? { flds: f, tags: tags.value } : null; };
}
function preview(model, flds, ord) {
  const note = { flds, tags: [], mid: model.id }, ords = ord != null ? [ord] : C.cardOrds(note, model); if (!ords.length) return toast('Rien à afficher pour l’instant.');
  sheet('Aperçu', () => ords.map(o => { const r = C.renderCard({ note, model, ord: o }), a = h('div'), b = h('div'); [[a, r.q, 'q'], [b, r.a, 'a']].forEach(([el, html, side]) => showCard(el, { html, css: model.css, ord: o, note, side, dark: isDark() })); return [h('p.lab', null, `Carte ${o + 1}, recto`), h('div.fig', null, a), h('p.lab', null, 'Verso'), h('div.fig', null, b)]; }));
}
async function editView(id) {
  const note = S.notes.get(+id); if (!note) return go('browse'); const model = S.models.get(note.mid), ed = await fieldsEditor(model, note.flds), tags = tagInput(note.tags.join(' ')), before = JSON.stringify([ed.values(), note.tags]); let cancelled = false;
  const save = guard(async () => {
    ed.stop(); const v = ed.values(), t = parseTags(tags.value); if (cancelled || JSON.stringify([v, t]) === before || !S.notes.has(note.id)) return;
    note.flds = v; note.tags = t; note.mod = Math.floor(Date.now() / 1000); delete note._t; await put('notes', [note]); const n = await syncCards(note, model); toast(n ? `Note enregistrée, ${plural(n, 'carte ajoutée', 'cartes ajoutées')}` : 'Note enregistrée');
  });
  const cs = [...S.cards.values()].filter(c => c.nid === note.id).sort((a, b) => a.ord - b.ord);
  screen('Modifier', { backTo: 'browse', actions: [h('button.link', { type: 'button', onclick: () => back('browse') }, 'OK')], content: [ed.el, h('div.fld', null, h('p.lab', null, 'Étiquettes'), tags, tagList()), h('button.secondary', { type: 'button', onclick: () => preview(model, ed.values()) }, 'Aperçu'), h('p.lab', { style: 'margin-top:22px' }, `${model.name}, ${plural(cs.length, 'carte')}`), h('div.group', null, cs.map(c => h('button.row', { type: 'button', onclick: () => cardInfo(c) }, h('span', null, `Carte ${c.ord + 1}`), h('small', null, dueLabel(c)))), h('button.row', { type: 'button', onclick: () => { cancelled = true; back('browse'); } }, h('span', null, 'Annuler les modifications')), h('button.row.danger', { type: 'button', onclick: guard(async () => { if (await confirmBox('Supprimer cette note ?', `${plural(cs.length, 'carte')} et leur historique seront supprimés définitivement.`, 'Supprimer', true)) { cancelled = true; await deleteCards(cs.map(c => c.id)); back('browse'); } }) }, h('span', null, 'Supprimer la note')))] });
  leave = save;
}
async function syncCards(note, model) { const cs = [...S.cards.values()].filter(c => c.nid === note.id), have = new Set(cs.map(c => c.ord)), add = C.cardOrds(note, model).filter(o => !have.has(o)).map(o => newCard(note, o, cs[0]?.did || deckList()[0].id, nextPos())); await put('cards', add); return add.length; }

/* ---------- Parcourir ---------- */
const compile = q => { const names = new Set(); S.models.forEach(m => m.flds.forEach(f => names.add(f.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')))); return C.compileSearch(q, { now: Date.now(), deckName: d => S.decks.get(d)?.name || '', model: m => S.models.get(m), revs: revsOf, fieldNames: names, text }); };
function dueLabel(c) { if (c.queue === -1) return 'suspendue'; if (c.queue < 0) return 'enterrée'; if (c.queue === 0) return 'nouvelle'; if (c.queue === 1) { const m = Math.round((c.due - Date.now()) / C.MIN); return m <= 0 ? 'maintenant' : m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' j'; } const d = c.due - C.dayOf(Date.now()); return d < 0 ? `retard ${-d} j` : d === 0 ? 'aujourd’hui' : d === 1 ? 'demain' : C.fmtDays(d); }
function browseView() {
  let q = S.query || '', sort = S.settings.sort || 'added', limit = 100, sel = null, res = [];
  const inp = h('input.field', { type: 'search', value: q, placeholder: 'Rechercher', 'aria-label': 'Rechercher', autocapitalize: 'off', autocomplete: 'off', enterKeyHint: 'search' }), list = h('div.group'), info = h('p.lab'), more = h('button.secondary', { type: 'button', onclick: () => { limit += 200; paint(); } }, 'Afficher la suite'), acts = h('div'), selB = h('button.link', { type: 'button', onclick: () => { sel = sel ? null : new Set(); paint(); } }, 'Choisir');
  const pills = [['Toutes', ''], ['Dues', 'is:due'], ['Nouvelles', 'is:new'], ['Suspendues', 'is:suspended'], ['Drapeaux', '-flag:0'], ['Marquées', 'tag:marked'], ['Difficiles', 'prop:lapses>=4']], pb = h('div.pills', null, pills.map(([l, v]) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { inp.value = q = v; run(); } }, l)));
  const run = () => { S.query = q; limit = 100; const f = compile(q); res = [...S.cards.values()].filter(c => { const n = S.notes.get(c.nid); return n && f(c, n); }); const key = { added: (a, b) => b.nid - a.nid || a.ord - b.ord, due: (a, b) => rank(a) - rank(b), alpha: (a, b) => text(S.notes.get(a.nid)).localeCompare(text(S.notes.get(b.nid))), lapses: (a, b) => b.lapses - a.lapses }[sort]; res.sort(key); if (sel) sel = new Set(); paint(); };
  const rank = c => c.queue < 0 ? 1e12 : c.queue === 0 ? 1e9 + c.due : c.queue === 1 ? c.due / C.DAY : c.due;
  const paint = () => {
    pb.childNodes.forEach((b, i) => b.setAttribute('aria-pressed', String(pills[i][1] === q))); info.textContent = plural(res.length, 'carte') + (sel ? `, ${sel.size} choisie${sel.size > 1 ? 's' : ''}` : ''); selB.textContent = sel ? 'Terminer' : 'Choisir';
    list.replaceChildren(...res.slice(0, limit).map(c => { const n = S.notes.get(c.nid), m = S.models.get(n.mid), title = /image-occlusion:/.test(n.flds[0]) ? C.strip(n.flds[2] || '') || '(image masquée)' : C.strip(n.flds[0]).replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '[$1]') || (/<img/.test(n.flds[0]) ? '(image)' : '(vide)'); const cb = sel && h('input', { type: 'checkbox', checked: sel.has(c.id), tabIndex: -1, 'aria-hidden': 'true' });
      return h('button.item', { type: 'button', class: c.queue < 0 ? 'susp' : '', style: c.flags ? `--flag:${FLAGC[c.flags]}` : '', 'aria-pressed': sel ? String(sel.has(c.id)) : null, onclick: e => { if (!sel) return go('edit/' + n.id); sel.has(c.id) ? sel.delete(c.id) : sel.add(c.id); cb.checked = sel.has(c.id); e.currentTarget.setAttribute('aria-pressed', String(sel.has(c.id))); info.textContent = `${plural(res.length, 'carte')}, ${sel.size} choisie${sel.size > 1 ? 's' : ''}`; } }, cb, h('span.t', null, h('span', null, title), h('small', null, `${C.strip(n.flds[1] || '').slice(0, 80) || m.name}`), h('small', null, S.decks.get(c.did)?.name || '')), h('span.d', null, dueLabel(c))); }));
    if (!res.length) list.replaceChildren(h('div.empty', { style: 'padding:40px 16px' }, 'Aucune carte trouvée.')); more.style.display = res.length > limit ? '' : 'none';
    acts.replaceChildren(...(sel ? [h('div.chips', null, h('button', { type: 'button', onclick: () => { sel = sel.size === res.length ? new Set() : new Set(res.map(c => c.id)); paint(); } }, 'Tout'), h('button', { type: 'button', onclick: () => sel.size ? bulk([...sel]) : toast('Choisis au moins une carte.') }, 'Actions…'))] : []));
  };
  const bulk = ids => { const cs = () => ids.map(i => S.cards.get(i)).filter(Boolean), up = async (f, msg) => { const ch = cs().map(f); ch.forEach(c => S.cards.set(c.id, c)); await put('cards', ch); undoStack = []; run(); toast(msg); }, ns = () => [...new Set(cs().map(c => c.nid))].map(i => S.notes.get(i));
    const upN = async (f, msg) => { const l = ns(); l.forEach(n => { f(n); n.mod = Math.floor(Date.now() / 1000); }); await put('notes', l); run(); toast(msg); };
    menu(plural(ids.length, 'carte'), [['Changer de paquet', async () => { const v = await sheet('Déplacer vers', close => h('div.group', null, deckList().map(d => h('button.row', { type: 'button', onclick: () => close(d.id) }, d.name)))); if (v) up(c => ({ ...c, did: v }), 'Cartes déplacées'); }], ['Suspendre', guard(() => up(c => ({ ...c, queue: -1 }), 'Cartes suspendues'))], ['Réactiver', guard(() => up(c => c.queue < 0 ? { ...c, queue: C.naturalQueue(c) } : c, 'Cartes réactivées'))], ['Drapeau', () => pickFlag(-1, f => up(c => ({ ...c, flags: f }), 'Drapeau modifié'))],
      ['Ajouter des étiquettes', async () => { const t = await ask('Étiquettes à ajouter'); if (t) upN(n => n.tags = [...new Set([...n.tags, ...parseTags(t)])], 'Étiquettes ajoutées'); }], ['Retirer des étiquettes', async () => { const t = await ask('Étiquettes à retirer'); if (t) { const x = new Set(parseTags(t)); upN(n => n.tags = n.tags.filter(y => !x.has(y)), 'Étiquettes retirées'); } }],
      ['Choisir la date', async () => { const v = await ask('Revoir dans combien de jours ?', '0', { type: 'number', min: 0, inputMode: 'numeric' }); if (v != null && +v >= 0) up(c => C.setDue(c, Math.round(+v), Date.now()), 'Dates modifiées'); }], ['Remettre à zéro', async () => { if (await confirmBox('Remettre à zéro ?', 'Ces cartes redeviendront nouvelles.', 'Remettre à zéro')) up(c => C.resetCard(c, nextPos()), 'Cartes remises à zéro'); }],
      ['Rechercher et remplacer', async () => { const a = await ask('Texte à chercher'); if (!a) return; const b = await sheet('Remplacer par', close => { const i = h('input.field', { type: 'text', 'aria-label': 'Remplacer par' }); return [i, h('button.primary', { type: 'button', onclick: () => close({ v: i.value }) }, 'Remplacer')]; }); if (b) upN(n => { n.flds = n.flds.map(f => f.replaceAll(a, b.v)); delete n._t; }, 'Remplacement effectué'); }],
      ['Supprimer les notes', guard(async () => { const all = new Set(ns().map(n => n.id)), del_ = [...S.cards.values()].filter(c => all.has(c.nid)).map(c => c.id); if (await confirmBox('Supprimer ces notes ?', `${plural(all.size, 'note')} et ${plural(del_.length, 'carte')} seront supprimées définitivement.`, 'Supprimer', true)) { await deleteCards(del_); run(); } }), 'danger']]); };
  let t; inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { q = inp.value.trim(); run(); }, 180); });
  screen('Parcourir', { tab: 'list', actions: [selB, iconBtn('more', 'Trier', () => menu('Trier par', [['added', 'Date d’ajout'], ['due', 'Prochaine révision'], ['alpha', 'Ordre alphabétique'], ['lapses', 'Nombre d’oublis']].map(([k, l]) => [l, () => { sort = S.settings.sort = k; saveSettings(); run(); }, '', k === sort ? 'actuel' : ''])))], content: [h('div.search', null, inp, pb), acts, info, list, more] }); run();
}

/* ---------- Statistiques ---------- */
function statsView() {
  let did = 0, days = 30; const body = h('div');
  const bars = (vals, label, axis, sub) => { const max = Math.max(1, ...vals), tip = h('p.tip', { role: 'status' }, sub), pl = h('div.plot', null, vals.map((v, i) => { const s = () => { tip.textContent = label(i, v); pl.childNodes.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j))); }; return h('button', { type: 'button', 'aria-label': label(i, v), 'aria-pressed': 'false', onclick: s, onmouseenter: s }, h('i', { style: `height:${v ? Math.max(2, v / max * 100) : 0}%` })); })); return [tip, pl, h('div.axis', null, axis.map(a => h('span', null, a))), h('details.tbl', null, h('summary', null, 'Voir les chiffres'), h('table', null, vals.map((v, i) => h('tr', null, h('td', null, label(i, v).split(' : ')[0]), h('td', null, v)))))]; };
  const hb = rows => { const max = Math.max(1, ...rows.map(r => r[1])); return h('div.hb', null, rows.map(([l, v, t]) => [h('span', null, l), h('div', null, v > 0 && h('i', { style: `width:${v / max * 100}%` })), h('b', null, t ?? v.toLocaleString('fr-FR'))])); };
  const paint = () => {
    const today = C.dayOf(Date.now()), ids = did ? subtree(did) : null, cards = [...S.cards.values()].filter(c => !ids || ids.has(c.did)), cs = ids && new Set(cards.map(c => c.id)), rv = S.revlog.filter(r => r.ease > 0 && (!cs || cs.has(r.cid))), byDay = new Map(); for (const r of rv) { const d = C.dayOf(r.id); byDay.set(d, (byDay.get(d) || 0) + 1); }
    const td = rv.filter(r => C.dayOf(r.id) === today), mins = Math.round(td.reduce((s, r) => s + r.time, 0) / 60000), okT = td.filter(r => r.ease > 1).length; let streak = 0; for (let d = byDay.has(today) ? today : today - 1; byDay.has(d); d--) streak++;
    const date = d => new Date(C.dayStart(d)).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }), fut = Array(days).fill(0); cards.forEach(c => { if (c.queue === 2) { const d = Math.max(0, c.due - today); if (d < days) fut[d]++; } else if (c.queue === 1) { const d = Math.max(0, C.dayOf(c.due) - today); if (d < days) fut[d]++; } });
    const past = Array.from({ length: days }, (_, i) => byDay.get(today - days + 1 + i) || 0), per = rv.filter(r => C.dayOf(r.id) > today - days), mat = per.filter(r => r.type === 1), ret = mat.length ? Math.round(mat.filter(r => r.ease > 1).length / mat.length * 100) + ' %' : '–';
    const wd = (new Date(C.dayStart(today)).getDay() + 6) % 7, cells = [], q = [...byDay.values()].sort((a, b) => a - b), th = [.25, .5, .75].map(p => q[Math.floor(q.length * p)] || 1); const tip = h('p.tip', { role: 'status' }, 'Touche un jour pour voir le détail.');
    for (let w = 0; w < 26; w++) for (let i = 0; i < 7; i++) { const d = today - wd - w * 7 + i, n = byDay.get(d) || 0, l = !n ? 0 : 1 + th.filter(x => n > x).length, s = () => tip.textContent = `${date(d)} : ${plural(n, 'révision')}`; cells.push(d > today ? h('span') : h('button', { type: 'button', 'aria-label': `${date(d)} : ${plural(n, 'révision')}`, style: `background:var(--h${l})`, onclick: s, onmouseenter: s })); }
    const st = [['Nouvelles', c => c.queue === 0], ['En apprentissage', c => c.queue >= 0 && (c.type === 1 || c.type === 3)], ['Jeunes (< 21 j)', c => c.queue >= 0 && c.type === 2 && c.ivl < 21], ['Matures (21 j et plus)', c => c.queue >= 0 && c.type === 2 && c.ivl >= 21], ['Suspendues ou enterrées', c => c.queue < 0]].map(([l, f]) => [l, cards.filter(f).length]);
    const iv = [['Moins de 7 j', 0, 7], ['7 à 30 j', 7, 30], ['1 à 3 mois', 30, 91], ['3 à 12 mois', 91, 365], ['Plus d’un an', 365, 1e9]].map(([l, a, b]) => [l, cards.filter(c => c.type === 2 && c.ivl >= a && c.ivl < b).length]);
    body.replaceChildren(
      h('div.fig', null, h('h3', { style: 'margin-bottom:10px' }, 'Aujourd’hui'), h('div.kpis', null, [[td.length, 'révisions'], [mins, 'minutes'], [td.length ? Math.round(okT / td.length * 100) + ' %' : '–', 'réussite'], [streak, streak > 1 ? 'jours d’affilée' : 'jour d’affilée'], [ret, `rappel sur ${days} j`], [cards.length.toLocaleString('fr-FR'), 'cartes']].map(([a, b]) => h('div', null, h('b', null, a), h('span', null, b))))),
      h('div.fig', null, h('h3', null, 'À venir'), bars(fut, (i, v) => `${i === 0 ? 'Aujourd’hui' : date(today + i)} : ${plural(v, 'carte')}`, ['Auj.', date(today + days - 1)], `${plural(fut.reduce((a, b) => a + b, 0), 'carte prévue', 'cartes prévues')}, maximum ${Math.max(...fut)} par jour`)),
      h('div.fig', null, h('h3', null, 'Révisions passées'), bars(past, (i, v) => `${date(today - days + 1 + i)} : ${plural(v, 'révision')}`, [date(today - days + 1), 'Auj.'], `${plural(per.length, 'révision')}, soit ${Math.round(per.length / days)} par jour en moyenne`)),
      h('div.fig', null, h('h3', null, 'Régularité sur six mois'), tip, h('div.heat', null, cells)), h('div.fig', null, h('h3', { style: 'margin-bottom:12px' }, 'État des cartes'), hb(st)), h('div.fig', null, h('h3', { style: 'margin-bottom:12px' }, `Réponses sur ${days} jours`), hb(['À revoir', 'Difficile', 'Bien', 'Facile'].map((l, i) => [l, per.filter(r => r.ease === i + 1).length]))), h('div.fig', null, h('h3', { style: 'margin-bottom:12px' }, 'Intervalles'), hb(iv)));
  };
  screen('Stats', { tab: 'stats', content: [h('div.group', null, h('label.row', null, h('span', null, 'Paquet'), select([[0, 'Tous'], ...deckList().map(d => [d.id, d.name])], 0, v => { did = +v; paint(); })), h('label.row', null, h('span', null, 'Période'), select([[7, '7 jours'], [30, '30 jours'], [90, '90 jours']], 30, v => { days = +v; paint(); }))), body] }); paint();
}

/* ---------- Réglages ---------- */
const check = (label, val, fn) => h('label.row', null, h('span', null, label), h('input', { type: 'checkbox', checked: val, onchange: e => fn(e.target.checked) }));
function settingsView() {
  const s = S.settings, set = (k, v) => { s[k] = v; saveSettings(); applyTheme(); }, row = (l, fn, note, cls) => h('button.row', { type: 'button', class: cls || '', onclick: fn }, h('span', null, l), note && h('small', null, note)), space = h('small', null, '…');
  navigator.storage?.estimate?.().then(e => space.textContent = `${(e.usage / 1e6).toFixed(0)} Mo utilisés`).catch(() => {});
  screen('Réglages', { tab: 'gear', content: [
    h('p.lab', null, 'Affichage'), h('div.group', null, h('label.row', null, h('span', null, 'Thème'), select([['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']], s.theme, v => set('theme', v))), h('label.row', null, h('span', null, 'Taille des cartes'), select([[.85, 'Petite'], [1, 'Normale'], [1.2, 'Grande'], [1.45, 'Très grande']], s.fontScale, v => set('fontScale', +v))), check('Balayer pour répondre', s.swipe, v => set('swipe', v))), h('p.help', null, 'À gauche : à revoir. À droite : bien.'),
    h('p.lab', null, 'Cartes'), h('div.group', null, h('a.row', { href: '#/options/' + deckList()[0].id }, h('span', null, 'Étapes et limites quotidiennes'), icon('chev')), h('a.row', { href: '#/types' }, h('span', null, 'Types de notes'), icon('chev'))),
    h('p.lab', null, 'Données'), h('div.group', null, row('Sauvegarder tout', backup, S.lastBackup ? new Date(S.lastBackup).toLocaleDateString('fr-FR') : 'jamais'), row('Importer un paquet Anki', importAnki, '.apkg, .colpkg'), row('Importer une liste', importText, 'CSV, texte'), row('Nettoyer les médias inutilisés', cleanMedia), h('div.row', null, h('span', null, 'Stockage'), space)), h('p.help', null, 'Tes cartes restent sur cet appareil. La sauvegarde est un fichier .apkg qu’Anki sait aussi lire.'),
    h('div.group', null, h('a.row', { href: '#/help' }, h('span', null, 'Aide et recherche avancée'), icon('chev')), row('Tout effacer', guard(async () => { if (await confirmBox('Tout effacer ?', `${plural(S.notes.size, 'note')}, l’historique et les médias seront supprimés définitivement de cet appareil.`, 'Tout effacer', true)) { await wipe(); location.hash = ''; location.reload(); } }), '', 'danger'))] });
}
const cleanMedia = guard(async () => { const used = new Set(); S.notes.forEach(n => n.flds.forEach(f => mediaRefs(f).forEach(x => used.add(x)))); S.models.forEach(m => cssRefs(m.css + m.tmpls.map(t => t.qfmt + t.afmt).join('')).forEach(x => used.add(x))); const un = (await mediaNames()).filter(n => !used.has(n) && n[0] !== '_'); if (!un.length) return toast('Aucun média inutilisé.'); if (await confirmBox('Supprimer les médias inutilisés ?', `${plural(un.length, 'fichier')} : ${un.slice(0, 5).join(', ')}${un.length > 5 ? '…' : ''}`, 'Supprimer', true)) { await delMedia(un); toast('Médias supprimés'); } });
function optionsView(id) {
  const d = S.decks.get(+id); if (!d) return go('settings'); const c = confOf(d.id), n = [...S.decks.values()].filter(x => confOf(x.id) === c).length, save = guard(() => put('confs', [c]));
  const num = (l, k, min, max, step = 1) => h('label.row', null, h('span', null, l), h('input', { type: 'number', inputMode: 'decimal', value: c[k], min, max, step, onchange: e => { const v = parseFloat(e.target.value); c[k] = Number.isFinite(v) ? C.clamp(v, min, max) : c[k]; e.target.value = c[k]; save(); } }));
  const steps = (l, k) => h('label.row', null, h('span', null, l), h('input', { type: 'text', value: C.fmtSteps(c[k]), autocapitalize: 'off', autocomplete: 'off', onchange: e => { const v = C.parseSteps(e.target.value); if (!v.length && e.target.value.trim()) toast('Durées non comprises. Exemple : 5m 10m 20m'); else { c[k] = v; save(); } e.target.value = C.fmtSteps(c[k]); } }));
  screen('Options', { backTo: '', content: [
    h('div.group', null, h('label.row', null, h('span', null, 'Paquet'), select(deckList().map(x => [x.id, x.name]), d.id, v => { history.replaceState(null, '', '#/options/' + v); optionsView(v); })), h('label.row', null, h('span', null, 'Préréglage'), select([...[...S.confs.values()].map(x => [x.id, x.name]), ['new', 'Nouveau…']], c.id, guard(async v => { if (v === 'new') { const nm = await ask('Nom du préréglage'); if (!nm) return optionsView(id); const x = { ...structuredClone(c), id: freeId(S.confs, Date.now()), name: nm }; S.confs.set(x.id, x); await put('confs', [x]); v = x.id; } d.conf = +v; await put('decks', [d]); optionsView(id); })))), h('p.help', null, n > 1 ? `Ce préréglage s’applique à ${n} paquets.` : 'Ce préréglage ne sert qu’à ce paquet.'),
    h('p.lab', null, 'Chaque jour'), h('div.group', null, num('Nouvelles cartes', 'newPerDay', 0, 9999), num('Révisions maximum', 'revPerDay', 0, 9999), h('label.row', null, h('span', null, 'Ordre des nouvelles'), select([['added', 'Ajout'], ['random', 'Aléatoire']], c.newOrder, v => { c.newOrder = v; save(); }))),
    h('p.lab', null, 'Étapes'), h('div.group', null, steps('Apprentissage', 'learnSteps'), steps('Après un oubli', 'relearnSteps')), h('p.help', null, '« 5m 10m 20m » : la carte revient après 5, 10 puis 20 minutes avant de passer aux jours. Unités : m, h, j.'),
    h('p.lab', null, 'Intervalles'), h('div.group', null, h('label.row', null, h('span', null, 'Algorithme'), select([['fsrs', 'FSRS (conseillé)'], ['sm2', 'SM-2 (ancien Anki)']], c.algo, v => { c.algo = v; save(); optionsView(id); })), c.algo === 'fsrs' ? h('label.row', null, h('span', null, 'Rappel visé (%)'), h('input', { type: 'number', inputMode: 'numeric', min: 70, max: 97, value: Math.round(c.retention * 100), onchange: e => { c.retention = C.clamp(parseFloat(e.target.value) || 90, 70, 97) / 100; e.target.value = Math.round(c.retention * 100); save(); } })) : [num('Premier intervalle (j)', 'gradIvl', 1, 365), num('Intervalle « Facile » (j)', 'easyIvl', 1, 365)], num('Intervalle maximum (j)', 'maxIvl', 1, 36500)), c.algo === 'fsrs' && h('p.help', null, 'Plus le rappel visé est haut, plus tu auras de révisions. 90 % convient dans la plupart des cas.'),
    h('p.lab', null, 'Cartes souvent oubliées'), h('div.group', null, num('Seuil d’oublis', 'leechThreshold', 0, 99), h('label.row', null, h('span', null, 'Action'), select([['suspend', 'Suspendre'], ['tag', 'Étiqueter']], c.leechAction, v => { c.leechAction = v; save(); }))),
    h('p.lab', null, 'Pendant la révision'), h('div.group', null, check('Lire les sons automatiquement', c.autoplay, v => { c.autoplay = v; save(); }), check('Afficher le chronomètre', c.timer, v => { c.timer = v; save(); }), check('Reporter les cartes de la même note', c.bury, v => { c.bury = v; save(); }))] });
}
function typesView() {
  const use = new Map(); S.notes.forEach(n => use.set(n.mid, (use.get(n.mid) || 0) + 1));
  screen('Types de notes', { backTo: 'settings', content: [h('div.group', null, [...S.models.values()].sort((a, b) => a.name.localeCompare(b.name)).map(m => h('a.row', { href: '#/type/' + m.id }, h('span', null, m.name), h('small', null, plural(use.get(m.id) || 0, 'note'))))), h('button.secondary', { type: 'button', onclick: async () => { const src = await sheet('Partir de', close => h('div.group', null, [...S.models.values()].map(m => h('button.row', { type: 'button', onclick: () => close(m) }, m.name)))); if (!src) return; const nm = await ask('Nom du type', src.name + ' (copie)'); if (!nm) return; const m = { ...structuredClone(src), id: freeId(S.models, Date.now()), name: nm }; S.models.set(m.id, m); await put('models', [m]); go('type/' + m.id); } }, 'Nouveau type')] });
}
function typeView(id, ti = 0) {
  const m = S.models.get(+id); if (!m) return go('types'); ti = Math.min(+ti, m.tmpls.length - 1); const t = m.tmpls[ti], notes = () => [...S.notes.values()].filter(n => n.mid === m.id), save = () => put('models', [m]), again = i => typeView(id, i ?? ti);
  const area = (label, get, set) => h('div.fld', null, h('p.lab', null, label), h('textarea.field', { value: get(), spellcheck: false, autocapitalize: 'off', style: 'margin:0', 'aria-label': label, onchange: guard(async e => { set(e.target.value); await save(); await regen(); }) }));
  const regen = async () => { let k = 0; for (const n of notes()) k += await syncCards(n, m); if (k) toast(plural(k, 'carte ajoutée', 'cartes ajoutées')); };
  const reTpl = (f, r) => m.tmpls.forEach(x => ['qfmt', 'afmt'].forEach(k => x[k] = x[k].replace(/\{\{([#^/]?)((?:[^{}:]*:)*)\s*([^{}]*?)\s*\}\}/g, (a, p, flt, nm) => nm === f ? r(p, flt) : a)));
  const fieldMenu = (f, i) => menu(f, [['Renommer', guard(async () => { const n = await ask('Renommer le champ', f); if (!n || n === f) return; if (m.flds.includes(n) || /[:{}"]/.test(n)) return toast('Nom déjà pris ou non autorisé.'); reTpl(f, (p, flt) => `{{${p}${flt}${n}}}`); m.flds[i] = n; await save(); again(); })],
    m.flds.length > 1 && ['Supprimer', guard(async () => { if (!await confirmBox('Supprimer ce champ ?', `Le contenu de « ${f} » sera supprimé dans ${plural(notes().length, 'note')}.`, 'Supprimer', true)) return; reTpl(f, () => ''); m.flds.splice(i, 1); const l = notes(); l.forEach(n => { n.flds.splice(i, 1); delete n._t; }); await put('notes', l); await save(); again(); }), 'danger']]);
  screen(m.name, { backTo: 'types', actions: [iconBtn('more', 'Actions', () => menu(m.name, [['Renommer', guard(async () => { const n = await ask('Renommer le type', m.name); if (n) { m.name = n; await save(); again(); } })], ['Aperçu', () => { const n = notes()[0]; preview(m, n ? n.flds : m.flds.map((f, i) => m.kind === 1 && i === 0 ? '{{c1::exemple}}' : `(${f})`), n ? null : 0); }],
    ['Supprimer ce type', guard(async () => { const k = notes().length; if (k) return toast(`Ce type est utilisé par ${plural(k, 'note')}.`); if (S.models.size < 2) return toast('Il faut garder au moins un type.'); if (await confirmBox('Supprimer ce type ?', m.name, 'Supprimer', true)) { S.models.delete(m.id); await del('models', [m.id]); back('types'); } }), 'danger']]))], content: [
    h('p.lab', null, 'Champs'), h('div.group', null, m.flds.map((f, i) => h('button.row', { type: 'button', onclick: () => fieldMenu(f, i) }, h('span', null, f), icon('chev'))), h('button.row', { type: 'button', onclick: guard(async () => { const n = await ask('Nom du champ'); if (!n) return; if (m.flds.includes(n) || /[:{}"]/.test(n)) return toast('Nom déjà pris ou non autorisé.'); m.flds.push(n); const l = notes(); l.forEach(x => x.flds.push('')); await put('notes', l); await save(); again(); }) }, h('span', { style: 'color:var(--acc)' }, 'Ajouter un champ'))),
    m.kind === 0 && h('div.group', null, h('label.row', null, h('span', null, 'Carte'), select([...m.tmpls.map((x, i) => [i, x.name]), ['new', 'Ajouter une carte…']], ti, guard(async v => { if (v !== 'new') return again(+v); m.tmpls.push({ name: 'Carte ' + (m.tmpls.length + 1), qfmt: `{{${m.flds.at(-1)}}}`, afmt: `{{FrontSide}}\n\n<hr id=answer>\n\n{{${m.flds[0]}}}` }); await save(); await regen(); again(m.tmpls.length - 1); }))),
      m.tmpls.length > 1 && h('button.row.danger', { type: 'button', onclick: guard(async () => { const nid = new Set(notes().map(n => n.id)), cs = [...S.cards.values()].filter(c => nid.has(c.nid)); const x = cs.filter(c => c.ord === ti); if (!await confirmBox('Supprimer ce modèle de carte ?', `${plural(x.length, 'carte')} seront supprimées définitivement.`, 'Supprimer', true)) return; m.tmpls.splice(ti, 1); await deleteCards(x.map(c => c.id)); const mv = cs.filter(c => c.ord > ti).map(c => { const y = { ...c, ord: c.ord - 1 }; S.cards.set(y.id, y); return y; }); await put('cards', mv); await save(); again(0); }) }, h('span', null, 'Supprimer cette carte'))),
    area('Recto', () => t.qfmt, v => t.qfmt = v), area('Verso', () => t.afmt, v => t.afmt = v), area('Style (CSS)', () => m.css, v => m.css = v)] });
}
function helpView() {
  const g = (t, r) => [h('p.lab', null, t), h('div.group', null, r.map(([a, b]) => h('div.row', null, h('span', null, a), h('small', { style: 'text-align:right' }, b))))];
  screen('Aide', { backTo: 'settings', content: [g('Pendant la révision', [['Toucher la carte', 'afficher la réponse'], ['Balayer à droite', 'bien'], ['Balayer à gauche', 'à revoir'], ['Revoir dans…', '5, 10, 20 min ou plus']]), g('Recherche', [['chat noir', 'contient les deux mots'], ['-chien', 'exclut'], ['chat or chien', 'l’un ou l’autre'], ['deck:Anglais', 'dans un paquet'], ['tag:verbes', 'étiquette'], ['is:due, is:new, is:suspended', 'état'], ['flag:1', 'drapeau rouge'], ['rated:7:1', 'oubliées sous 7 jours'], ['added:3', 'ajoutées sous 3 jours'], ['prop:ivl>=21', 'intervalle'], ['Recto:chat*', 'champ précis']]), g('Modèles de cartes', [['{{Champ}}', 'contenu du champ'], ['{{#Champ}}…{{/Champ}}', 'si rempli'], ['{{type:Champ}}', 'réponse à taper'], ['{{hint:Champ}}', 'indice'], ['{{cloze:Champ}}', 'texte à trous'], ['{{tts fr_FR:Champ}}', 'lecture vocale']]), h('p.muted', null, 'Les scripts contenus dans certains modèles Anki ne sont pas exécutés, et il n’y a pas de synchronisation AnkiWeb.')] });
}

/* ---------- Démarrage ---------- */
(async () => {
  try { await open(); ready = true; applyTheme(); await route(); } catch (e) { console.error(e); app.replaceChildren(h('div.empty', null, h('h2', null, 'Impossible d’ouvrir les données'), h('p', null, 'Si tu es en navigation privée, ouvre l’app dans une fenêtre normale. ' + (e?.message || '')))); }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
