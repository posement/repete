// Petits outils d'interface
export function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.'), e = document.createElement(t || 'div'); if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v; else if (k === 'class') e.className += ' ' + v;
    else if (k in e && !['list', 'form', 'role'].includes(k)) e[k] = v; else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(3).filter(x => x != null && x !== false)); return e;
}
const P = {
  decks: 'M4 8h13v11H4zM7 5h13v11', add: 'M12 5v14M5 12h14', list: 'M4 6h16M4 12h16M4 18h16', stats: 'M5 20V11M12 20V4M19 20v-6', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  back: 'M15 5l-7 7 7 7', more: 'M5 12h.01M12 12h.01M19 12h.01', undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 0 1 0 12', clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', chev: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', flag: 'M6 21V4h11l-2 4 2 4H6', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01', mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4', sound: 'M5 10v4h3l5 4V6L8 10zM16 9a4 4 0 0 1 0 6',
};
P.undo = 'M8 6L4 10l4 4M4 10h10a5 5 0 0 1 0 10h-3';
export function icon(n) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', P[n]); s.append(p); return s; }
export const iconBtn = (n, label, onclick, props) => h('button.iconbtn', { type: 'button', 'aria-label': label, title: label, onclick, ...props }, icon(n));

let toastT;
export function toast(msg, action) {
  document.querySelector('.toast')?.remove(); clearTimeout(toastT);
  const t = h('div.toast', { role: 'status' }, h('span', null, msg), action && h('button', { type: 'button', onclick: () => { t.remove(); action[1](); } }, action[0]));
  document.body.append(t); toastT = setTimeout(() => t.remove(), action ? 6000 : 3200);
}
// Feuille qui monte du bas de l'écran
export function sheet(title, build) {
  const prev = document.activeElement, d = h('dialog.sheet', { 'aria-label': title }); let res, val;
  let over = false; const end = () => { if (over) return; over = true; d.remove(); prev?.focus?.({ preventScroll: true }); res(val); };
  const close = v => { val = v; d.close(); end(); };
  d.append(h('div.sheet-head', null, h('h2', null, title), h('button.link', { type: 'button', onclick: () => close() }, 'Fermer')), h('div.sheet-body', null, build(close)));
  d.addEventListener('click', e => { if (e.target === d) close(); });
  d.addEventListener('close', end);
  document.body.append(d); d.showModal();
  return new Promise(r => res = r);
}
export const menu = (title, items) => sheet(title, close => h('div.group', null, items.filter(Boolean).map(([label, fn, cls, note]) => h('button.row', { type: 'button', class: cls || '', onclick: () => { close(); setTimeout(fn); } }, h('span', null, label), note && h('small', null, note)))));
export const confirmBox = (title, text, ok = 'Confirmer', danger) => sheet(title, close => [h('p.muted', null, text), h('button.primary', { type: 'button', class: danger ? 'danger' : '', onclick: () => close(true) }, ok)]);
export const ask = (title, value = '', props = {}, hint) => sheet(title, close => {
  const i = h('input.field', { type: 'text', value, autocomplete: 'off', ...props, 'aria-label': title });
  setTimeout(() => { i.focus(); try { i.select(); } catch {} });
  return h('form', { onsubmit: e => { e.preventDefault(); if (i.value.trim()) close(i.value.trim()); } }, hint && h('p.muted', null, hint), i, h('button.primary', { type: 'submit' }, 'Valider'));
});
export async function busy(title, fn) {
  const p = h('p', { role: 'status' }, 'Patiente…'), d = h('dialog.busy', { 'aria-label': title }, h('h2', null, title), p, h('div.bar', null, h('i')));
  d.addEventListener('cancel', e => e.preventDefault()); document.body.append(d); d.showModal();
  try { return await fn(m => p.textContent = m); } finally { d.close(); d.remove(); }
}
export const select = (opts, value, onchange, props) => h('select', { onchange: e => onchange(e.target.value), ...props }, opts.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
export function pickFile(accept, multiple) {
  return new Promise(ok => { const i = h('input', { type: 'file', multiple: !!multiple, style: 'display:none' }); if (accept) i.accept = accept; i.onchange = () => { ok(multiple ? [...i.files] : i.files[0]); i.remove(); }; i.oncancel = () => { ok(null); i.remove(); }; document.body.append(i); i.click(); });
}
export async function shareFile(blob, name) {
  const f = new File([blob], name, { type: blob.type });
  await sheet('Fichier prêt', close => [h('p.muted', null, `${name} — ${(blob.size / 1e6).toFixed(1).replace('.', ',')} Mo`),
    navigator.canShare?.({ files: [f] }) && h('button.primary', { type: 'button', onclick: async () => { try { await navigator.share({ files: [f] }); close(); } catch (e) { if (e.name !== 'AbortError') toast('Partage impossible, utilise « Télécharger ».'); } } }, 'Enregistrer ou partager'),
    h('button.secondary', { type: 'button', onclick: () => { const u = URL.createObjectURL(blob); const a = h('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); close(); } }, 'Télécharger')]);
}
