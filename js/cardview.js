// Affiche le HTML d'une carte dans un Shadow DOM : le style des cartes n'affecte pas l'app, et aucun script ne s'exécute
import { katex } from '../vendor/libs.js';
import { unesc, compareTyped } from './core.js';
import { getMedia } from './store.js';
import { h } from './ui.js';

const urls = new Map();
export async function mediaUrl(name) {
  let n = name.normalize('NFC'); if (urls.has(n)) return urls.get(n);
  let b = await getMedia(n); if (!b) { try { n = decodeURIComponent(n).normalize('NFC'); b = await getMedia(n); } catch {} }
  if (!b) return null;
  if (urls.size > 60) for (const [k, u] of [...urls].slice(0, 30)) { URL.revokeObjectURL(u); urls.delete(k); }
  const u = URL.createObjectURL(b); urls.set(n, u); return u;
}
export const forgetMedia = n => urls.delete(n);

const BAD = 'script,iframe,object,embed,link,meta,base,form,frame,frameset,noscript,template,canvas';
export function sanitize(root) {
  root.querySelectorAll(BAD).forEach(e => e.remove());
  root.querySelectorAll('*').forEach(e => { for (const a of [...e.attributes]) if (/^on/i.test(a.name) || a.name === 'srcdoc' || (/^(href|src|xlink:href|action|formaction)$/i.test(a.name) && /^\s*(javascript|vbscript|data:text)/i.test(a.value))) e.removeAttribute(a.name); if (e.tagName === 'A') { e.target = '_blank'; e.rel = 'noopener noreferrer'; } });
  return root;
}
function math(html) {
  const r = (tex, disp) => { try { return katex.renderToString(unesc(tex.replace(/<br\s*\/?>/gi, ' ').replace(/<\/?div>/gi, ' ').replace(/<[^>]+>/g, '')), { displayMode: disp, output: 'mathml', throwOnError: false, trust: false }); } catch { return tex; } };
  return html.replace(/\\\(([\s\S]*?)\\\)/g, (m, t) => r(t, false)).replace(/\\\[([\s\S]*?)\\\]/g, (m, t) => r(t, true)).replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, (m, t) => r(t, true)).replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, (m, t) => r(t, false)).replace(/\[latex\]([\s\S]*?)\[\/latex\]/gi, (m, t) => r(t.replace(/^\s*\$+|\$+\s*$/g, ''), false));
}
const BASE = `:host{display:block}*{max-width:100%;box-sizing:border-box}.card{min-height:100%;overflow-wrap:anywhere}.card.nightMode{background:transparent;color:inherit}img,video{height:auto;max-width:100%}img{max-height:60vh}hr{border:0;border-top:1px solid currentColor;opacity:.25;margin:1em 0}
.replay,.tts{appearance:none;border:1.5px solid currentColor;background:none;color:inherit;border-radius:50%;width:44px;height:44px;font-size:16px;line-height:1;margin:4px;opacity:.75}.hint{margin:.5em 0}.hint summary{cursor:pointer;opacity:.7;text-decoration:underline}
.typed{font-size:1em}.ok{background:#1f7a4433;border-radius:3px}.bad{background:#c4363644;text-decoration:line-through}.miss{background:#8883}.type-in{font:inherit;font-size:max(16px,1em);width:100%;padding:.4em;text-align:center;border:1.5px solid #888;border-radius:10px;background:transparent;color:inherit}
.missing{font-size:14px;opacity:.6}#image-occlusion-container{position:relative!important;display:inline-block;max-width:100%}#image-occlusion-container img{display:block;margin:0!important}#image-occlusion-container svg{position:absolute;inset:0;width:100%;height:100%}#toggle{display:none}rt{font-size:.5em}.tpl-error{color:#c43636;font-size:14px}`;
const fonts = new Set();
async function loadFonts(css) {
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const fam = /font-family\s*:\s*["']?([^;"']+)/i.exec(m[1])?.[1].trim(), src = /url\(\s*["']?([^"')]+)/i.exec(m[1])?.[1];
    if (!fam || !src || fonts.has(fam + src)) continue; fonts.add(fam + src);
    const b = await getMedia(src); if (b) try { document.fonts.add(await new FontFace(fam, await b.arrayBuffer()).load()); } catch {}
  }
}
function occlusion(sh, note, ord, answer) {
  const box = sh.querySelector('#image-occlusion-container'), raw = note.flds.find(f => f.includes('image-occlusion:')); if (!box || !raw) return;
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 1 1'); svg.setAttribute('preserveAspectRatio', 'none');
  for (const m of raw.matchAll(/\{\{c([\d,]+)::image-occlusion:(\w+)((?:(?!\}\}|::)[\s\S])*)/g)) {
    const p = {}; m[3].split(':').forEach(kv => { const i = kv.indexOf('='); if (i > 0) p[kv.slice(0, i)] = kv.slice(i + 1); });
    const active = m[1].split(',').map(Number).includes(ord + 1), n = k => parseFloat(p[k]) || 0;
    if (!active && p.oi !== '1') continue;
    let e;
    if (m[2] === 'rect') { e = document.createElementNS(NS, 'rect'); e.setAttribute('x', n('left')); e.setAttribute('y', n('top')); e.setAttribute('width', n('width')); e.setAttribute('height', n('height')); }
    else if (m[2] === 'ellipse') { e = document.createElementNS(NS, 'ellipse'); e.setAttribute('cx', n('left') + n('rx')); e.setAttribute('cy', n('top') + n('ry')); e.setAttribute('rx', n('rx')); e.setAttribute('ry', n('ry')); }
    else if (m[2] === 'polygon') { e = document.createElementNS(NS, 'polygon'); e.setAttribute('points', p.points || ''); }
    else continue;
    if (p.angle && p.angle !== '0') e.setAttribute('transform', `rotate(${n('angle')} ${n('left')} ${n('top')})`);
    e.setAttribute('vector-effect', 'non-scaling-stroke'); e.setAttribute('stroke', '#212121'); e.setAttribute('stroke-width', active && answer ? 2 : 1);
    e.setAttribute('fill', active ? (answer ? 'transparent' : '#ff8e8e') : '#ffeba2'); if (active && answer) e.setAttribute('stroke', '#e0483e'); svg.append(e);
  }
  box.append(svg);
}

const player = new Audio(); let queue = [], token = 0;
export function stopAudio() { token++; queue = []; player.pause(); window.speechSynthesis?.cancel(); }
export function playAll(list) { stopAudio(); queue = [...list]; const t = token; const next = () => { if (t !== token) return; const x = queue.shift(); if (!x) return; if (x.say) { const u = new SpeechSynthesisUtterance(x.say); u.lang = x.lang; u.onend = next; speechSynthesis.speak(u); } else { player.src = x.url; player.onended = next; player.onerror = next; player.play().catch(() => {}); } }; next(); }

// Renvoie {sounds, input} ; `side` = 'q' | 'a'
export async function showCard(host, { html, own, css, ord, note, side, typed, dark, scale = 1 }) {
  const sh = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const doc = new DOMParser().parseFromString('<!DOCTYPE html><body>' + math(html).replace(/\[sound:([^\]]+)\]/g, (m, f) => `<button type="button" class="replay" data-file="${f.replace(/"/g, '&quot;')}">▶</button>`), 'text/html');
  sanitize(doc.body); loadFonts(css);
  let input = null;
  doc.body.querySelectorAll('[data-type-answer]').forEach(e => {
    const exp = e.dataset.typeAnswer;
    if (side === 'q') { input = h('input.type-in', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: 'Tape la réponse', 'aria-label': 'Réponse' }); input.setAttribute('autocorrect', 'off'); e.replaceWith(input); }
    else e.innerHTML = compareTyped(typed || '', exp);
  });
  await Promise.all([...doc.body.querySelectorAll('img,video,audio,source')].map(async e => {
    const s = e.getAttribute('src'); if (!s || /^(https?|data|blob):/i.test(s)) return;
    e.removeAttribute('src'); const u = await mediaUrl(s);
    if (u) e.setAttribute('src', u); else e.replaceWith(Object.assign(doc.createElement('span'), { className: 'missing', textContent: `[média absent : ${s}]` }));
  }));
  const ownFiles = new Set([...(own ?? html).matchAll(/\[sound:([^\]]+)\]/g)].map(m => unesc(m[1]))), sounds = [];
  for (const b of doc.body.querySelectorAll('.replay')) { const f = unesc(b.dataset.file), u = await mediaUrl(f); if (!u) { b.replaceWith(Object.assign(doc.createElement('span'), { className: 'missing', textContent: `[son absent : ${f}]` })); continue; } b.dataset.url = u; b.setAttribute('aria-label', 'Écouter'); if (ownFiles.has(f)) sounds.push({ url: u }); }
  const ownTts = own ?? html; doc.body.querySelectorAll('.tts').forEach(b => { if (ownTts.includes('class="tts"')) sounds.push({ say: b.dataset.say, lang: b.dataset.lang }); });
  const st = h('style', null, BASE + '\n' + css), card = h('div.card', { class: `card${ord + 1}${dark ? ' nightMode night_mode' : ''}`, style: scale !== 1 ? `zoom:${scale}` : '' });
  card.append(...doc.body.childNodes); sh.replaceChildren(st, card);
  occlusion(sh, note, ord, side === 'a');
  sh.querySelectorAll('.replay').forEach(b => b.onclick = e => { e.stopPropagation(); playAll([{ url: b.dataset.url }]); });
  sh.querySelectorAll('.tts').forEach(b => b.onclick = e => { e.stopPropagation(); playAll([{ say: b.dataset.say, lang: b.dataset.lang }]); });
  return { sounds, input };
}
