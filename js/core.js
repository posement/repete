// Logique pure : planification, rendu des modèles, recherche. Aucun accès au DOM.
export const DAY = 86400000, MIN = 60000;
export const ROLLOVER = 4; // un nouveau jour commence à 4 h, comme Anki
export function dayOf(ms) {
  const off = new Date(ms).getTimezoneOffset() * MIN;
  return Math.floor((ms - off - ROLLOVER * 3600000) / DAY);
}
export function dayStart(day) { // timestamp local du début (4 h) du jour donné
  const d = new Date(day * DAY); // minuit UTC -> composantes de date
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), ROLLOVER).getTime();
}
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export function hash(n) {
  let s = String(n), h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  return h >>> 0;
}

export const DEFAULT_CONF = {
  name: 'Par défaut', newPerDay: 20, revPerDay: 200,
  learnSteps: [5, 10, 20], relearnSteps: [10], gradIvl: 1, easyIvl: 4,
  algo: 'fsrs', retention: 0.9, maxIvl: 36500, newOrder: 'added',
  leechThreshold: 8, leechAction: 'suspend', bury: false, autoplay: true, timer: false,
};

/* ---------- FSRS-6 ---------- */
export const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
const DECAY = -W[20], FACTOR = Math.pow(0.9, 1 / DECAY) - 1;
export const retrievability = (t, s) => Math.pow(1 + FACTOR * t / s, DECAY);
const d0 = g => W[4] - Math.exp(W[5] * (g - 1)) + 1;
const cs = s => clamp(s, 0.001, 36500);
export function fsrsNext(mem, days, g) {
  if (!mem) return { s: cs(W[g - 1]), d: clamp(d0(g), 1, 10) };
  const { s, d } = mem;
  const nd = clamp(W[7] * d0(4) + (1 - W[7]) * (d - W[6] * (g - 3) * (10 - d) / 9), 1, 10);
  let ns;
  if (days < 1) {
    let inc = Math.exp(W[17] * (g - 3 + W[18])) * Math.pow(s, -W[19]);
    if (g >= 3) inc = Math.max(1, inc);
    ns = s * inc;
  } else {
    const r = retrievability(days, s);
    if (g === 1) {
      ns = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]);
      ns = Math.min(ns, s / Math.exp(W[17] * W[18]));
    } else ns = s * (1 + Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1));
  }
  return { s: cs(ns), d: nd };
}
export const fsrsInterval = (s, ret) => s / FACTOR * (Math.pow(ret, 1 / DECAY) - 1);
// Convertit une carte planifiée avec l'ancien algorithme SM-2 en état FSRS
export function memFromSm2(ivl, factor) {
  const s = Math.max(0.1, ivl), ease = Math.max(1.3, (factor || 2500) / 1000);
  const d = 11 - (ease - 1) / (Math.exp(W[8]) * Math.pow(s, -W[9]) * (Math.exp(0.1 * W[10]) - 1));
  return { s, d: clamp(d, 1, 10) };
}

/* ---------- Planification ----------
 type : 0 nouvelle, 1 apprentissage, 2 révision, 3 réapprentissage
 queue : 0 nouvelle, 1 apprentissage (due = ms), 2 révision (due = jour), -1 suspendue, -2/-3 enterrée */
export const naturalQueue = c => c.type === 0 ? 0 : c.type === 2 ? 2 : 1;
function fuzz(ivl, seed) {
  if (ivl < 2.5) return Math.round(ivl);
  let delta = 1;
  for (const [a, b, f] of [[2.5, 7, .15], [7, 20, .1], [20, 1e9, .05]]) delta += f * Math.max(0, Math.min(ivl, b) - a);
  const lo = Math.max(2, Math.round(ivl - delta)), hi = Math.round(ivl + delta);
  return lo + hash(seed) % (hi - lo + 1);
}
export function schedule(card, g, conf, now) {
  const c = { ...card }, today = dayOf(now);
  const fsrsOn = conf.algo !== 'sm2';
  const lastMs = c.last || (c.type === 2 ? dayStart(c.due - c.ivl) : now);
  const elapsed = Math.max(0, today - dayOf(lastMs));
  let mem = c.s ? { s: c.s, d: c.d } : null;
  if (!mem && (c.type === 2 || c.type === 3) && c.ivl > 0) mem = memFromSm2(c.ivl, c.factor);
  mem = fsrsNext(mem, elapsed, g);
  c.s = mem.s; c.d = mem.d; c.last = now; c.reps = (c.reps || 0) + 1;
  const max = conf.maxIvl;
  const toDays = (d, min = 1) => {
    d = Math.min(max, Math.max(min, fuzz(d, card.id + ':' + c.reps)));
    c.type = 2; c.queue = 2; c.ivl = d; c.due = today + d; c.left = 0;
  };
  const toStep = (minutes, left, type) => {
    c.type = type; c.queue = 1; c.left = left; c.due = now + Math.round(minutes * MIN);
    if (minutes >= 1440) c.due = dayStart(today + Math.round(minutes / 1440));
  };
  const target = r => { // intervalle FSRS visé pour une note r, à partir de l'état d'origine
    const m = card.s ? { s: card.s, d: card.d } : (card.type >= 2 && card.ivl > 0 ? memFromSm2(card.ivl, card.factor) : null);
    return fsrsInterval(fsrsNext(m, elapsed, r).s, conf.retention);
  };
  if (card.type === 2) {
    if (g === 1) {
      c.lapses = (c.lapses || 0) + 1; c.factor = Math.max(1300, (c.factor || 2500) - 200);
      const lapseIvl = fsrsOn ? target(1) : 1;
      if (conf.relearnSteps.length) { toStep(conf.relearnSteps[0], conf.relearnSteps.length, 3); c.ivl = Math.max(1, Math.round(lapseIvl)); }
      else toDays(lapseIvl);
      const th = conf.leechThreshold;
      c.leech = th > 0 && c.lapses >= th && (c.lapses - th) % Math.max(1, Math.ceil(th / 2)) === 0;
      if (c.leech && conf.leechAction === 'suspend') c.queue = -1;
      return c;
    }
    let h, gd, e;
    if (fsrsOn) { h = target(2); gd = Math.max(target(3), h); e = target(4); }
    else {
      const late = Math.max(0, today - card.due), f = (card.factor || 2500) / 1000, i = Math.max(1, card.ivl);
      h = Math.max(i * 1.2, i + 1); gd = Math.max((i + late / 2) * f, h + 1); e = Math.max((i + late) * f * 1.3, gd + 1);
    }
    c.factor = Math.max(1300, (c.factor || 2500) + (g === 2 ? -150 : g === 4 ? 150 : 0));
    const seed = card.id + ':' + c.reps;
    const fh = Math.max(fsrsOn ? 1 : card.ivl + 1, fuzz(h, seed)), fg = Math.max(fh + (gd > h ? 1 : 0), fuzz(gd, seed)), fe = Math.max(fg + 1, fuzz(e, seed));
    const v = Math.min(max, g === 2 ? fh : g === 3 ? fg : fe);
    c.type = 2; c.queue = 2; c.ivl = v; c.due = today + v; c.left = 0;
    return c;
  }
  // nouvelles, apprentissage, réapprentissage
  const re = card.type === 3, steps = re ? conf.relearnSteps : conf.learnSteps, type = re ? 3 : 1;
  const idx = card.type === 0 ? 0 : clamp(steps.length - (card.left || steps.length), 0, Math.max(0, steps.length - 1));
  const grad = easy => {
    if (!c.factor) c.factor = 2500;
    if (fsrsOn) { const a = Math.max(1, fsrsInterval(c.s, conf.retention)); toDays(a, easy ? Math.round(Math.max(1, target(3))) + 1 : 1); }
    else toDays(re ? card.ivl + (easy ? 1 : 0) : easy ? conf.easyIvl : conf.gradIvl);
  };
  if (g === 4 || !steps.length) grad(g === 4);
  else if (g === 1) toStep(steps[0], steps.length, type);
  else if (g === 2) toStep(idx === 0 ? (steps.length > 1 ? (steps[0] + steps[1]) / 2 : steps[0] * 1.5) : steps[idx], steps.length - idx, type);
  else if (idx + 1 < steps.length) toStep(steps[idx + 1], steps.length - idx - 1, type);
  else grad(false);
  return c;
}
// « Revoir dans… » : replanifie sans noter la carte
export function snooze(card, minutes, now) {
  const due = minutes >= 1440 ? dayStart(dayOf(now) + Math.round(minutes / 1440)) : now + minutes * MIN;
  return { ...card, queue: 1, due };
}
export function setDue(card, days, now) {
  return { ...card, type: 2, queue: 2, due: dayOf(now) + days, ivl: Math.max(1, card.type === 2 ? card.ivl : days), factor: card.factor || 2500, left: 0 };
}
export const resetCard = (card, pos) => ({ ...card, type: 0, queue: 0, due: pos, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0, s: 0, d: 0, last: 0 });
export function fmtDelay(card, now) {
  if (card.queue === 1 || (card.queue === -1 && card.type !== 2)) {
    const m = (card.due - now) / MIN;
    if (m < 1) return '< 1 min';
    if (m < 60) return Math.round(m) + ' min';
    if (m < 1440) return (Math.round(m / 6) / 10 + ' h').replace('.', ',');
    return Math.round(m / 1440) + ' j';
  }
  return fmtDays(card.ivl);
}
export function fmtDays(d) {
  if (d < 30) return Math.round(d) + ' j';
  if (d < 365) return (Math.round(d / 3.04) / 10 + ' mois').replace('.', ',');
  return (Math.round(d / 36.5) / 10 + ' ans').replace('.', ',');
}
export function parseSteps(txt) {
  return String(txt).trim().split(/[\s;]+/).filter(Boolean).map(t => {
    const m = /^(\d+(?:[.,]\d+)?)(s|m|min|h|d|j)?$/i.exec(t); if (!m) return NaN;
    return parseFloat(m[1].replace(',', '.')) * ({ s: 1 / 60, h: 60, d: 1440, j: 1440 }[(m[2] || 'm').toLowerCase()] || 1);
  }).filter(x => x > 0);
}
export const fmtSteps = a => a.map(m => m >= 1440 && m % 1440 === 0 ? m / 1440 + 'j' : m >= 60 && m % 60 === 0 ? m / 60 + 'h' : m < 1 ? Math.round(m * 60) + 's' : m + 'm').join(' ');

/* ---------- Texte ---------- */
export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function unesc(s) {
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] === '#') { const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()] ?? m;
  });
}
export function strip(html) {
  return unesc(String(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(div|p|li)>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
const nonEmpty = s => /[^\s]/.test(String(s || '').replace(/<\/?(br|div)\s*\/?>/gi, '').replace(/&nbsp;/g, ' '));

/* ---------- Textes à trous ---------- */
export function parseCloze(txt) {
  const root = { kids: [] }, stack = [root], re = /\{\{c([\d,]+)::|\}\}/g;
  let i = 0, m;
  const push = s => { if (s) stack[stack.length - 1].kids.push(s); };
  while ((m = re.exec(txt))) {
    push(txt.slice(i, m.index)); i = re.lastIndex;
    if (m[1]) { const n = { ords: m[1].split(',').map(Number), kids: [] }; stack[stack.length - 1].kids.push(n); stack.push(n); }
    else if (stack.length > 1) stack.pop(); else push('}}');
  }
  push(txt.slice(i));
  while (stack.length > 1) { const n = stack.pop(), p = stack[stack.length - 1]; p.kids.pop(); p.kids.push('{{c' + n.ords.join(',') + '::', ...n.kids); }
  for (const walk = [root]; walk.length;) {
    const n = walk.pop();
    if (n.ords) { const last = n.kids[n.kids.length - 1]; if (typeof last === 'string') { const k = last.lastIndexOf('::'); if (k >= 0) { n.hint = last.slice(k + 2); n.kids[n.kids.length - 1] = last.slice(0, k); } } }
    n.kids.forEach(k => typeof k === 'object' && walk.push(k));
  }
  return root;
}
export function clozeOrds(txt) {
  const out = new Set(), w = n => n.kids.forEach(k => { if (typeof k === 'object') { k.ords.forEach(o => o > 0 && out.add(o)); w(k); } });
  w(parseCloze(txt)); return [...out].sort((a, b) => a - b);
}
export function renderCloze(txt, ord, answer) {
  let hit = false;
  const r = n => n.kids.map(k => {
    if (typeof k === 'string') return k;
    if (k.ords.includes(ord)) {
      hit = true;
      return answer ? `<span class="cloze">${r(k)}</span>` : `<span class="cloze">[${k.hint || '...'}]</span>`;
    }
    return `<span class="cloze-inactive">${r(k)}</span>`;
  }).join('');
  const html = r(parseCloze(txt)); return hit ? html : '';
}

/* ---------- Modèles de cartes ---------- */
const ruby = (s, mode) => s.replace(/ ?([^ >]+?)\[(.+?)\]/g, (m, a, b) => /^sound:/.test(b) ? m : mode === 'kana' ? b : mode === 'kanji' ? a : `<ruby>${a}<rt>${b}</rt></ruby>`);
export function renderTemplate(fmt, ctx) {
  // ctx : {fields, ord (1..), answer, special, front}
  let used = false;
  const val = k => k in ctx.fields ? ctx.fields[k] : k in ctx.special ? ctx.special[k] : null;
  const truthy = k => {
    const c = /^c(\d+)$/.exec(k);
    if (c && !(k in ctx.fields)) return ctx.cloze && +c[1] === ctx.ord;
    return nonEmpty(val(k));
  };
  const out = []; const stack = []; let on = true, i = 0, m;
  fmt = fmt.replace(/<!--[\s\S]*?-->/g, '');
  const re = /\{\{([\s\S]*?)\}\}/g;
  const emit = s => { if (on) out.push(s); };
  while ((m = re.exec(fmt))) {
    emit(fmt.slice(i, m.index)); i = re.lastIndex;
    const tag = m[1].trim(), k = tag.slice(1).trim();
    if (tag[0] === '#' || tag[0] === '^') { stack.push(on); const t = truthy(k); on = on && (tag[0] === '#' ? t : !t); continue; }
    if (tag[0] === '/') { if (stack.length) on = stack.pop(); continue; }
    if (!on) continue;
    const parts = tag.split(':'), name = parts.pop().trim();
    if (name === 'FrontSide' && !parts.length) { emit(ctx.front || ''); continue; }
    let v = val(name);
    if (v == null) { emit(`<span class="tpl-error">{{${esc(tag)}}} : champ inconnu</span>`); continue; }
    if (name in ctx.fields && nonEmpty(v)) used = true;
    const isType = parts.some(p => p.trim() === 'type');
    for (const f0 of parts.reverse()) {
      const f = f0.trim();
      if (f === 'cloze' && isType) { const vals = []; const w = n => n.kids.forEach(x => { if (typeof x === 'object') { if (x.ords.includes(ctx.ord)) vals.push(x.kids.filter(y => typeof y === 'string').join('')); w(x); } }); w(parseCloze(v)); v = vals.join(', '); }
      else if (f === 'cloze') { v = renderCloze(v, ctx.ord, ctx.answer); if (!v) used = false; }
      else if (f === 'text') v = esc(strip(v));
      else if (f === 'hint') v = nonEmpty(v) ? `<details class="hint"><summary>${esc(name)}</summary>${v}</details>` : '';
      else if (f === 'type' || f === 'type-nc' || f === 'nc') { if (f !== 'nc') v = `<span data-type-answer="${esc(strip(v))}"></span>`; }
      else if (f === 'furigana' || f === 'kana' || f === 'kanji') v = ruby(v, f);
      else if (/^tts\s/.test(f)) { const l = /^tts\s+(\S+)/.exec(f)[1].replace('_', '-'); v = `<button type="button" class="tts" data-lang="${esc(l)}" data-say="${esc(strip(v))}">▶</button>`; }
    }
    emit(v);
  }
  emit(fmt.slice(i));
  return { html: out.join(''), used };
}
export function renderCard({ note, model, ord, deckName = '', flag = 0 }) {
  const t = model.kind === 1 ? model.tmpls[0] : model.tmpls[ord] || model.tmpls[0];
  const fields = {}; model.flds.forEach((f, i) => fields[f] = note.flds[i] || '');
  const special = { Tags: note.tags.join(' '), Type: model.name, Deck: deckName, Subdeck: deckName.split('::').pop(), Card: model.kind === 1 ? `${t.name} ${ord + 1}` : t.name, CardFlag: flag ? 'flag' + flag : '', CardID: '' };
  const base = { fields, special, ord: ord + 1, cloze: model.kind === 1 };
  const q = renderTemplate(t.qfmt, { ...base, answer: false });
  const front = q.html;
  const a = renderTemplate(t.afmt, { ...base, answer: true, front: '\u0001' });
  const parts = a.html.split('\u0001');
  return { q: front, a: parts.join(front.replace(/\[sound:[^\]]*\]/g, '').replace(/<button type="button" class="tts"[^>]*>▶<\/button>/g, '')), aOwn: parts.join(''), used: q.used };
}
// Liste des cartes (ord) qu'une note doit posséder
export function cardOrds(note, model) {
  if (model.kind === 1) {
    const idx = new Set(); const re = /\{\{(?:[^}]*:)?cloze:([^}]+)\}\}/g; let m;
    while ((m = re.exec(model.tmpls[0].qfmt))) { const i = model.flds.indexOf(m[1].trim()); if (i >= 0) idx.add(i); }
    const s = new Set(); idx.forEach(i => clozeOrds(note.flds[i] || '').forEach(o => s.add(o - 1)));
    return [...s].sort((a, b) => a - b);
  }
  return model.tmpls.map((_, i) => i).filter(i => renderCard({ note, model, ord: i }).used);
}
// Comparaison pour {{type:…}}
export function compareTyped(typed, expected) {
  const a = [...typed.normalize('NFC')], b = [...expected.normalize('NFC')];
  if (!typed) return `<code class="typed">${esc(expected)}</code>`;
  if (typed.trim() === expected.trim()) return `<code class="typed"><span class="ok">${esc(expected)}</span></code>`;
  const n = a.length, m = b.length;
  if (n * m > 1e6) return `<code class="typed">${esc(typed)}<br>↓<br>${esc(expected)}</code>`;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, x = '', y = '';
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { x += `<span class="ok">${esc(a[i])}</span>`; y += `<span class="ok">${esc(b[j])}</span>`; i++; j++; }
    else if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) x += `<span class="bad">${esc(a[i++])}</span>`;
    else y += `<span class="miss">${esc(b[j++])}</span>`;
  }
  return `<code class="typed">${x}<br>↓<br>${y}</code>`;
}

/* ---------- Recherche (syntaxe Anki) ---------- */
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const glob = p => new RegExp('^' + norm(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/_/g, '.') + '$', 's');
export function compileSearch(q, env) {
  // env : {now, deckName(did), model(mid), revs(cid)}
  const toks = q.match(/-?\(|\)|-?(?:[^\s"()]*"[^"]*"|[^\s()]+)/g) || [];
  let p = 0; const today = dayOf(env.now);
  const or = () => { let l = and(); while (/^or$/i.test(toks[p] || '')) { p++; const a = l, b = and(); l = (c, n) => a(c, n) || b(c, n); } return l; };
  const and = () => {
    const fs = [];
    while (p < toks.length && toks[p] !== ')' && !/^or$/i.test(toks[p])) {
      if (/^and$/i.test(toks[p])) { p++; continue; }
      if (toks[p] === '(' || toks[p] === '-(') { const neg = toks[p++][0] === '-', f = or(); if (toks[p] === ')') p++; fs.push(neg ? (c, n) => !f(c, n) : f); continue; }
      fs.push(term(toks[p++]));
    }
    return (c, n) => fs.every(f => f(c, n));
  };
  const term = t => {
    let neg = false; if (t[0] === '-' && t.length > 1) { neg = true; t = t.slice(1); }
    t = t.replace(/"/g, ''); const f = one(t); return neg ? (c, n) => !f(c, n) : f;
  };
  const one = t => {
    const k = t.indexOf(':'), key = k > 0 ? t.slice(0, k).toLowerCase() : '', v = t.slice(k + 1);
    switch (key) {
      case 'deck': { if (v === '*') return () => true; const g = glob(v), g2 = glob(v + '::*'); return c => { const d = norm(env.deckName(c.did)); return g.test(d) || g2.test(d); }; }
      case 'tag': { if (v === 'none') return (c, n) => !n.tags.length; const g = glob(v), g2 = glob(v + '::*'); return (c, n) => n.tags.some(x => g.test(norm(x)) || g2.test(norm(x))); }
      case 'note': { const g = glob(v); return (c, n) => g.test(norm(env.model(n.mid)?.name || '')); }
      case 'card': return c => String(c.ord + 1) === v;
      case 'cid': { const s = v.split(',').map(Number); return c => s.includes(c.id); }
      case 'nid': { const s = v.split(',').map(Number); return c => s.includes(c.nid); }
      case 'flag': return c => (c.flags || 0) === +v;
      case 'added': return c => dayOf(c.id) > today - +v;
      case 'rated': { const [n, e] = v.split(':').map(Number); return c => env.revs(c.id).some(r => r.ease > 0 && dayOf(r.id) > today - n && (!e || r.ease === e)); }
      case 'is': switch (v) {
        case 'new': return c => c.type === 0; case 'learn': return c => c.type === 1 || c.type === 3;
        case 'review': return c => c.type === 2 || c.type === 3; case 'suspended': return c => c.queue === -1;
        case 'buried': return c => c.queue < -1;
        case 'due': return c => (c.queue === 2 && c.due <= today) || (c.queue === 1 && c.due <= env.now);
      } return () => false;
      case 'prop': {
        const m = /^(ivl|due|reps|lapses|ease|s|d|r)(<=|>=|!=|=|<|>)(-?[\d.]+)$/.exec(v); if (!m) return () => false;
        const g = { ivl: c => c.ivl, due: c => c.queue === 2 ? c.due - today : NaN, reps: c => c.reps, lapses: c => c.lapses, ease: c => c.factor / 1000, s: c => c.s || 0, d: c => c.d ? (c.d - 1) / 9 : 0, r: c => c.s ? retrievability(Math.max(0, today - dayOf(c.last || env.now)), c.s) : 0 }[m[1]], x = +m[3];
        return { '<=': c => g(c) <= x, '>=': c => g(c) >= x, '!=': c => g(c) !== x, '=': c => g(c) === x, '<': c => g(c) < x, '>': c => g(c) > x }[m[2]];
      }
      case 're': { let r; try { r = new RegExp(v, 'i'); } catch { return () => false; } return (c, n) => n.flds.some(f => r.test(f)); }
    }
    if (key && env.fieldNames.has(norm(key))) {
      const g = glob(v), nk = norm(key);
      return (c, n) => { const i = env.model(n.mid)?.flds.findIndex(f => norm(f) === nk); return i >= 0 && g.test(norm(strip(n.flds[i]))); };
    }
    const w = norm(t);
    if (/[*]/.test(w)) { const r = new RegExp(w.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'), 's'); return (c, n) => r.test(env.text(n)); }
    return (c, n) => env.text(n).includes(w);
  };
  return or();
}
export const searchText = n => norm(n.flds.map(strip).join(' '));

/* ---------- Listes texte / CSV ---------- */
export function parseCsv(text) {
  const meta = {}; text = text.replace(/^\uFEFF/, '');
  while (text[0] === '#') { const i = text.indexOf('\n') < 0 ? text.length : text.indexOf('\n'), m = /^#([\w ]+):(.*)$/.exec(text.slice(0, i).trim()); if (m) meta[m[1].toLowerCase()] = m[2].trim(); text = text.slice(i + 1); }
  const named = { tab: '\t', comma: ',', semicolon: ';', space: ' ', pipe: '|', colon: ':' };
  let sep = meta.separator ? named[meta.separator.toLowerCase()] || meta.separator : null;
  if (!sep) { const l = text.split('\n').slice(0, 10).join('\n'); sep = ['\t', ';', '|', ','].map(s => [s, l.split(s).length]).sort((a, b) => b[1] - a[1])[0][0]; }
  const rows = []; let row = [], cur = '', q = false;
  const endRow = () => { row.push(cur); cur = ''; if (row.some(x => x.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"' && cur === '') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n') endRow();
    else if (ch !== '\r') cur += ch;
  }
  endRow(); return { rows, sep, meta };
}

/* ---------- Types de notes de base ---------- */
const CSS = '.card {\n  font-family: -apple-system, arial;\n  font-size: 22px;\n  line-height: 1.45;\n  text-align: center;\n}\n.cloze {\n  font-weight: bold;\n  color: #1b64be;\n}\n.nightMode .cloze {\n  color: #84b9f3;\n}';
export function stockModels(id0) {
  const back = '{{FrontSide}}\n\n<hr id=answer>\n\n{{Verso}}';
  return [
    { name: 'Basique', kind: 0, flds: ['Recto', 'Verso'], tmpls: [{ name: 'Carte 1', qfmt: '{{Recto}}', afmt: back }] },
    { name: 'Basique (et inversée)', kind: 0, flds: ['Recto', 'Verso'], tmpls: [{ name: 'Carte 1', qfmt: '{{Recto}}', afmt: back }, { name: 'Carte 2', qfmt: '{{Verso}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Recto}}' }] },
    { name: 'Basique (réponse à taper)', kind: 0, flds: ['Recto', 'Verso'], tmpls: [{ name: 'Carte 1', qfmt: '{{Recto}}\n\n{{type:Verso}}', afmt: '{{Recto}}\n\n<hr id=answer>\n\n{{type:Verso}}' }] },
    { name: 'Texte à trous', kind: 1, flds: ['Texte', 'Complément'], tmpls: [{ name: 'Trou', qfmt: '{{cloze:Texte}}', afmt: '{{cloze:Texte}}<br>\n{{Complément}}' }] },
  ].map((m, i) => ({ id: id0 + i, css: CSS, ...m }));
}
