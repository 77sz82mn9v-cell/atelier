'use strict';
/* Atelier – private Design-App. Inhalte liegen im privaten Repo (atelier-daten),
   dieser Code enthält keine Inhalte. Claude pflegt atelier.json, die App schreibt
   nur in ideen/, stil/, uploads/ und auftraege/. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get: k => localStorage.getItem('atelier.' + k),
  set: (k, v) => localStorage.setItem('atelier.' + k, v),
  del: k => localStorage.removeItem('atelier.' + k)
};

const RAW = 'application/vnd.github.raw';
const DEMO = ['localhost', '127.0.0.1'].includes(location.hostname);
const app = $('#app');

/* ---------- Zwischenspeicher (IndexedDB) ---------- */
const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('atelier', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('blobs');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('blobs', mode); const req = fn(t.objectStore('blobs'));
      t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error);
    });
  };
  return {
    get: k => tx('readonly', s => s.get(k)).catch(() => undefined),
    set: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => {})
  };
})();

/* ---------- GitHub ---------- */
const Q = { cfg: null, tree: {}, branch: 'main', online: true };
const repoPfad = () => `/repos/${Q.cfg.owner}/${Q.cfg.repo}`;
const pfadUrl = p => p.split('/').map(encodeURIComponent).join('/');

async function gh(method, pfad, body, accept) {
  const r = await fetch('https://api.github.com' + pfad, {
    method, cache: 'no-store',
    headers: Object.assign({
      Authorization: 'Bearer ' + Q.cfg.token,
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    let m = t.slice(0, 140); try { m = JSON.parse(t).message; } catch (e) {}
    const err = new Error(`GitHub ${r.status}: ${m}`); err.status = r.status; throw err;
  }
  if (accept === RAW) return r.blob();
  return r.status === 204 ? null : r.json();
}

async function ladeBaum() {
  if (DEMO) { Q.tree = await (await fetch('/_tree', { cache: 'no-store' })).json(); return; }
  try {
    const info = await gh('GET', repoPfad());
    Q.branch = info.default_branch || 'main';
    let t;
    try { t = await gh('GET', `${repoPfad()}/git/trees/${Q.branch}?recursive=1`); }
    catch (e) { if (e.status === 409 || e.status === 404) t = { tree: [] }; else throw e; }
    Q.tree = {};
    for (const e of t.tree) if (e.type === 'blob') Q.tree[e.path] = e.sha;
    LS.set('tree', JSON.stringify(Q.tree)); Q.online = true;
  } catch (e) {
    if (e.status === 401 || e.status === 403 || e.status === 404) throw e;
    Q.tree = JSON.parse(LS.get('tree') || '{}'); Q.online = false;
  }
}

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', json: 'application/json' };
async function blobVon(pfad) {
  const sha = Q.tree[pfad]; if (!sha) return null;
  const typ = MIME[(pfad.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  if (DEMO) { const r = await fetch('/daten/' + pfadUrl(pfad), { cache: 'no-store' }); return r.ok ? r.blob() : null; }
  let b = await idb.get(sha);
  if (!b) { b = await gh('GET', `${repoPfad()}/git/blobs/${sha}`, null, RAW); idb.set(sha, b); }
  return new Blob([b], { type: typ });
}
async function textVon(pfad) { const b = await blobVon(pfad); return b ? b.text() : null; }
async function jsonVon(pfad) { try { const t = await textVon(pfad); return t ? JSON.parse(t) : null; } catch (e) { return null; } }

function zuBase64(inhalt) {
  if (typeof inhalt === 'string') {
    const bytes = new TextEncoder().encode(inhalt); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return Promise.resolve(btoa(s));
  }
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = () => rej(fr.error); fr.readAsDataURL(inhalt); });
}

// Alles, was die App schreibt, geht nacheinander raus – gleichzeitige Speicherungen stören sich bei GitHub sonst
let schreibKette = Promise.resolve();
function schreibe(pfad, inhalt, nachricht) {
  const los = () => schreibeJetzt(pfad, inhalt, nachricht);
  const p = schreibKette.then(los, los);
  schreibKette = p.catch(() => {});
  return p;
}
async function schreibeJetzt(pfad, inhalt, nachricht, versuch = 0) {
  try { return await schreibeEinmal(pfad, inhalt, nachricht); }
  catch (err) {
    if ((err.status === 409 || err.status === 422 || err.status >= 500) && versuch < 3) { await new Promise(r => setTimeout(r, 1200 * (versuch + 1))); return schreibeJetzt(pfad, inhalt, nachricht, versuch + 1); }
    throw err;
  }
}
async function schreibeEinmal(pfad, inhalt, nachricht) {
  if (DEMO) { Q.tree[pfad] = pfad; DEMO_SPEICHER[pfad] = inhalt; seitenVeraltet(); return; }
  const body = { message: nachricht || 'Atelier-App: ' + pfad, content: await zuBase64(inhalt) };
  if (Q.tree[pfad]) body.sha = Q.tree[pfad];
  const r = await gh('PUT', `${repoPfad()}/contents/${pfadUrl(pfad)}`, body);
  Q.tree[pfad] = r.content.sha; LS.set('tree', JSON.stringify(Q.tree)); seitenVeraltet();
  idb.set(r.content.sha, inhalt instanceof Blob ? inhalt : new Blob([inhalt]));
}
async function loesche(pfad, nachricht) {
  if (!Q.tree[pfad]) return;
  if (!DEMO) await gh('DELETE', `${repoPfad()}/contents/${pfadUrl(pfad)}`, { message: nachricht || 'Atelier-App: löschen ' + pfad, sha: Q.tree[pfad] });
  delete Q.tree[pfad]; LS.set('tree', JSON.stringify(Q.tree)); seitenVeraltet();
}
const DEMO_SPEICHER = {};
// Ohne Netz: Ideen und Antworten bleiben auf dem Handy und werden später hochgeladen
const WARTE = () => { try { return JSON.parse(LS.get('warte') || '[]'); } catch (e) { return []; } };
async function schreibeSicher(pfad, inhalt, nachricht) {
  try { await schreibe(pfad, inhalt, nachricht); return true; }
  catch (err) {
    if (err.status === 401 || err.status === 403 || err.status === 404) throw err; // Schlüssel falsch – kein Netzproblem
    const w = WARTE().filter(x => x.pfad !== pfad);
    if (inhalt instanceof Blob) { await idb.set('warte:' + pfad, inhalt); w.push({ pfad, nachricht, blob: 1 }); }
    else w.push({ pfad, inhalt, nachricht });
    LS.set('warte', JSON.stringify(w)); Q.tree[pfad] = Q.tree[pfad] || 'wartet'; seitenVeraltet();
    return false;
  }
}
let reichtNach = false;
async function nachreichen() {
  const w = WARTE(); if (!w.length || DEMO || !Q.cfg || reichtNach) return;
  reichtNach = true; const rest = [];
  for (const x of w) {
    try { if (Q.tree[x.pfad] === 'wartet') delete Q.tree[x.pfad]; await schreibe(x.pfad, x.blob ? await idb.get('warte:' + x.pfad) : x.inhalt, x.nachricht); }
    catch (e) { rest.push(x); if (!Q.tree[x.pfad]) Q.tree[x.pfad] = 'wartet'; }
  }
  LS.set('warte', JSON.stringify(rest)); reichtNach = false;
  if (w.length > rest.length) { toast(`${w.length - rest.length} gespeichert, was ohne Netz gewartet hat ✦`); seitenVeraltet(); zeige.halten = true; zeige(); }
}
window.addEventListener('online', nachreichen);

/* ---------- Daten ---------- */
let D = { pieces: [], kollektionen: [], stil: {} };
let IDEEN = [], STILBILDER = [], GESCHMACK = { favoriten: [] }, AUFTRAEGE = [];
// Deine Auswahl in der App (Hook, Variante) und Herzen bei den täglichen Inspos
let AUSWAHL = { hooks: {}, varianten: {}, namen: {}, gefilmt: {}, shootingOk: {} }, HERZEN = { herzen: [] };
let geladenUm = 0;

async function ladeAlles() {
  await ladeBaum();
  D = (await jsonVon('atelier.json')) || { pieces: [], kollektionen: [], stil: {} };
  D.pieces = D.pieces || []; D.kollektionen = D.kollektionen || []; D.stil = D.stil || {};
  const pfade = Object.keys(Q.tree);
  const lies = async re => (await Promise.all(pfade.filter(p => re.test(p)).map(async p => {
    const j = await jsonVon(p); return j ? Object.assign(j, { _pfad: p }) : null;
  }))).filter(Boolean);
  IDEEN = (await lies(/^ideen\/[^/]+\.json$/)).sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
  STILBILDER = (await lies(/^stil\/bilder\/[^/]+\.json$/)).sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
  // Aufträge, die Claude erledigt hat, stehen in atelier.json unter "erledigt"
  AUFTRAEGE = (await lies(/^auftraege\/[^/]+\.json$/)).filter(a => !(D.erledigt || []).includes(a.id));
  GESCHMACK = (await jsonVon('stil/geschmackstest.json')) || { favoriten: [] };
  AUSWAHL = Object.assign({ hooks: {}, varianten: {}, namen: {}, gefilmt: {}, shootingOk: {} }, await jsonVon('stil/auswahl.json'));
  AUSWAHL.namen = AUSWAHL.namen || {}; AUSWAHL.gefilmt = AUSWAHL.gefilmt || {};
  // Ideen, die noch auf Netz warten, trotzdem zeigen
  for (const x of WARTE()) if (!x.blob && /^ideen\//.test(x.pfad) && !IDEEN.some(i => i._pfad === x.pfad)) { try { IDEEN.unshift(Object.assign(JSON.parse(x.inhalt), { _pfad: x.pfad, _wartet: true })); } catch (e) {} }
  HERZEN = Object.assign({ herzen: [] }, await jsonVon('stil/inspo-herzen.json'));
  geladenUm = Date.now(); seitenVeraltet();
}

// ---------- „gehört zu“-Wähler: Suche statt langer Liste ----------
const ZULETZT = () => { try { return JSON.parse(LS.get('zuletzt') || '[]'); } catch (e) { return []; } };
function merkeZuletzt(id) { LS.set('zuletzt', JSON.stringify([id, ...ZULETZT().filter(x => x !== id)].slice(0, 5))); }
function waehlerListe(q, aus) {
  const alle = allePieces().filter(p => p.id !== aus);
  q = (q || '').trim().toLowerCase();
  let treffer, titel;
  if (q) {
    treffer = alle.filter(p => `${p.name} ${p.zusatz || ''} ${p.farbname || ''}`.toLowerCase().includes(q)).slice(0, 10);
    titel = treffer.length ? '' : 'nichts gefunden';
  } else {
    const zul = ZULETZT().map(id => alle.find(p => p.id === id)).filter(Boolean);
    const aktiv = alle.filter(p => statusVon(p) !== 'fertig' && !zul.includes(p))
      .sort((a, b) => String(b.geaendert || '').localeCompare(String(a.geaendert || '')));
    treffer = [...zul, ...aktiv].slice(0, 6);
    titel = zul.length ? 'zuletzt + aktuell' : 'aktuell';
  }
  return `${titel ? `<div class="mono grau" style="font-size:12px;margin:8px 0 4px">${titel}</div>` : ''}<div class="reihe" style="flex-wrap:wrap;gap:8px">${treffer.map(p => `<button class="chip" data-akt="waehler-wahl" data-id="${esc(p.id)}" style="border-color:${esc(p.farbe || 'currentColor')}">${esc(p.name)}${p.zusatz ? ' ' + esc(p.zusatz) : ''}</button>`).join('')}</div>`;
}
function waehlerHtml(ziel, aktuell, aus, leer) {
  const p = aktuell ? findePiece(aktuell) : null;
  return `<div class="waehler" data-ziel="${esc(ziel)}" data-aus="${esc(aus || '')}">
    ${p ? `<button class="zuordnen" data-akt="waehler-weg">→ ${esc(p.name)} ✕</button>` : `<button class="zuordnen" data-akt="waehler-auf">${esc(leer)}</button>`}
    <div class="waehler-feld" hidden><input class="suche waehler-suche" type="search" placeholder="⌕ piece suchen – 2 buchstaben reichen" autocomplete="off"><div class="waehler-liste"></div></div>
  </div>`;
}
// Gewählte Varianten: eine oder mehrere (in auswahl.json als Text oder Liste)
function gewListe(p) {
  const a = AUSWAHL.varianten[p.id];
  if (Array.isArray(a)) return a;
  if (a) return [a];
  if (p.alleVarianten) return (p.varianten || []).map(x => x.kurz);
  return p.gewaehlt ? [p.gewaehlt] : [];
}
function allePieces() {
  // Ideen, aus denen Claude schon ein Piece gebaut hat (Feld ausIdee), nicht doppelt zeigen
  const gebaut = new Set(D.pieces.map(p => p.ausIdee).filter(Boolean));
  const aus = IDEEN.filter(i => i.zumPiece && !gebaut.has(i.id)).map(i => ({
    id: 'idee-' + i.id, name: kurzName(i.text), zusatz: 'arbeitstitel', farbe: '#B98BFF', farbname: 'Lila',
    status: 'Idee', naechsterSchritt: 'Claude baut es morgen früh um 8 zum richtigen Piece aus',
    titelbild: i.bild || null, idee: i.text, ausIdee: i, geaendert: (i.datum || '').slice(0, 10)
  }));
  // Deinen eigenen Namen (in der App geändert) nehmen
  return [...D.pieces, ...aus].map(p => AUSWAHL.namen[p.id] ? Object.assign({}, p, { name: AUSWAHL.namen[p.id], zusatz: '' }) : p);
}
const kurzName = t => { const w = String(t || 'Neue Idee').split(/\s+/).slice(0, 3).join(' '); return w.length > 22 ? w.slice(0, 22) + '…' : w; };
const findePiece = id => allePieces().find(p => p.id === id);
const aktuellesPiece = () => findePiece(D.aktuell) || allePieces().find(p => statusVon(p) !== 'fertig') || allePieces()[0];

/* ---------- Hilfen fürs Rendern ---------- */
const DRIPS = [
  [[8, 26, 16], [24, 48, 20], [60, 62, 22], [85, 30, 16]],
  [[11, 40, 16], [51, 54, 22], [77, 28, 16]],
  [[15, 30, 16], [38, 56, 22], [85, 40, 16]],
  [[10, 34, 16], [33, 58, 22], [64, 24, 16], [82, 44, 16]]
];
const drip = (n = 0) => `<div class="drip">${DRIPS[n % DRIPS.length].map(([l, h, w]) => `<i style="left:${l}%;height:${h}px;width:${w}px"></i>`).join('')}</div>`;
const heute = () => new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
const datumKurz = iso => {
  if (!iso) return '';
  const d = new Date(iso); if (isNaN(d)) return esc(iso);
  const t = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  const zeit = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return t === 0 ? 'heute · ' + zeit : t === 1 ? 'gestern · ' + zeit : t < 7 ? `vor ${t} tagen` : d.toLocaleDateString('de-DE');
};
const bild = (pfad, stil = '', klasse = '', extra = '') => `<div class="i ${klasse}" data-bild="${esc(pfad || '')}" style="${stil}" ${extra}></div>`;
// Look: 'farbig' (heller Hauch der Piece-Farbe), 'creme' (Papier) oder 'dunkel' (Entwurf 4)
const THEMEN = { farbig: 'Farbig', creme: 'Creme', dunkel: 'Dunkel' };
const thema = () => new URLSearchParams(location.search).get('thema') || LS.get('thema') || 'farbig';
let FARBE_JETZT = ['#FF6A13', false];
const setzeFarbe = (acc, stilSeite = false) => {
  FARBE_JETZT = [acc, stilSeite];
  const t = thema(), hell = stilSeite || t !== 'dunkel';
  document.documentElement.style.setProperty('--acc', acc);
  document.body.classList.toggle('hell', hell);
  document.body.classList.toggle('farbig', hell && !stilSeite && t === 'farbig');
  const bg = getComputedStyle(document.body).backgroundColor;
  document.documentElement.style.background = bg;
  $('meta[name=theme-color]').setAttribute('content', bg);
};
const nr2 = n => String(n).padStart(2, '0');

async function fuelleBilder(wurzel = app) {
  for (const el of $$('[data-bild]', wurzel)) {
    const p = el.dataset.bild; el.removeAttribute('data-bild');
    if (!p || !Q.tree[p]) { el.classList.add('fehlt'); if (!el.textContent.trim() && el.classList.contains('i')) el.textContent = p ? 'bild fehlt noch' : 'kein bild'; continue; }
    el.dataset.pfad = p; el.dataset.voll = p;
    if (SICHT) SICHT.observe(el); else ladeBildIn(el);
  }
}
function ladeBildIn(el) {
  const p = el.dataset.pfad; if (!p) return; delete el.dataset.pfad;
  bildUrl(p).then(u => { if (!u) return; if (el.tagName === 'IMG') el.src = u; else el.style.backgroundImage = `url("${u}")`; });
}
// Bilder erst laden, wenn sie gleich sichtbar werden
const SICHT = 'IntersectionObserver' in window ? new IntersectionObserver(eintraege => {
  for (const e of eintraege) if (e.isIntersecting) { SICHT.unobserve(e.target); ladeBildIn(e.target); }
}, { rootMargin: '600px 0px' }) : null;
const URLS = new Map();
async function bildUrl(p) {
  if (URLS.has(p)) return URLS.get(p);
  const pr = blobVon(p).then(b => b ? URL.createObjectURL(b) : null).catch(() => null);
  URLS.set(p, pr); return pr;
}

function toast(text, ms = 2600) {
  $$('.toast').forEach(t => t.remove());
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = text;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
async function lupe(pfad, text) {
  const u = await bildUrl(pfad); if (!u) return;
  const o = document.createElement('div'); o.className = 'lupe';
  o.innerHTML = `<img src="${u}" alt=""><div class="ser">${esc(text || '')}</div><button class="puff sm sichern-eins">↓ in galerie sichern</button><div class="mono grau">tippen zum schließen</div>`;
  let datei = null; const laedt = dateiVon(pfad, text).then(d => { datei = d; }).catch(() => {});
  o.querySelector('.sichern-eins').onclick = async e => {
    e.stopPropagation();
    if (!datei) await laedt;
    if (!datei) { toast('Das Bild lässt sich gerade nicht laden'); return; }
    const w = await sichere([datei]); if (w) toast(w);
  };
  o.onclick = () => o.remove(); document.body.appendChild(o);
}

/* Bilder in die Galerie vom Handy. Eine Web-App darf dort nicht selbst hineinschreiben: Das geht nur über das Teilen-Menü
   („Bild sichern“), und das öffnet sich nur direkt beim Tippen. Darum sind die Bilder vorher schon geladen. */
const dateiName = (name, pfad) => (String(name || '').replace(/[^\p{L}\p{N} ,.&+()–-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Atelier') + '.' + (pfad.split('.').pop() || 'jpg').toLowerCase();
async function dateiVon(pfad, name) { const b = await blobVon(pfad); return b ? new File([b], dateiName(name, pfad), { type: b.type }) : null; }
const kannTeilen = l => { try { return !!navigator.canShare && navigator.canShare({ files: l }); } catch (e) { return false; } };
// Gibt den Text für die Meldung zurück – oder '' wenn du das Menü wieder zugemacht hast
async function sichere(dateien) {
  if (kannTeilen(dateien)) {
    try { await navigator.share({ files: dateien }); return 'Erledigt ✦'; } // nur die Bilder, ohne Text: sonst fehlt „Bild sichern“ im Menü
    catch (e) {
      if (e.name === 'NotAllowedError') return 'Tipp bitte nochmal auf den Knopf';
      return ['AbortError', 'InvalidStateError'].includes(e.name) ? '' : 'Hat nicht geklappt: ' + e.message;
    }
  }
  for (const d of dateien) { // kein Teilen-Menü (Computer): herunterladen
    const a = document.createElement('a'), u = URL.createObjectURL(d); a.href = u; a.download = d.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000); await new Promise(r => setTimeout(r, 200));
  }
  return dateien.length === 1 ? 'Bild heruntergeladen ✦' : `${dateien.length} Bilder heruntergeladen ✦`;
}
const SICHERN = {
  varianten: id => { const p = findePiece(id); return [p.name, 'varianten', (p.varianten || []).flatMap(x => [{ bild: x.bild, name: `${p.name} – ${x.titel || x.kurz}` }, { bild: x.detail, name: `${p.name} – ${x.titel || x.kurz} Detail` }])]; },
  skizzen: id => { const p = findePiece(id); return [p.name, 'skizzen', skizzenSicht(p).map((b, k) => ({ bild: b.bild, name: `${p.name} – Skizze ${k + 1}${b.titel ? ' ' + b.titel : ''}` }))]; },
  shooting: id => { const p = findePiece(id); return [p.name, 'shooting', (shootSicht(p).bilder || []).map((b, k) => ({ bild: b, name: `${p.name} – Shooting ${k + 1}` }))]; },
  stile: () => ['Dein Skizzen-Stil', 'deine stile', stilHaende().flatMap(h => [{ bild: h.bild, name: `Skizzen-Stil ${h.titel}` }, { bild: h.bildAbstrakt, name: `Skizzen-Stil ${h.titel} abstrakt` }])],
  beispiele: nr => { const r = stilProben().find(x => String(x.nr) === String(nr)) || {}; return ['Dein Skizzen-Stil', `runde ${nr}`, (r.bilder || []).flatMap((b, k) => [{ bild: b.bild, name: `Skizzen-Stil ${k + 1} ${b.titel || ''}` }, { bild: b.bildAbstrakt, name: `Skizzen-Stil ${k + 1} ${b.titel || ''} abstrakt` }])]; }
};
const sichernKnopf = (art, id) => `<div class="sichern-zeile"><button class="puff sm ghost" data-akt="sichern-auf" data-art="${art}" data-id="${esc(id)}">↓ in galerie sichern</button></div>`;
// Alle Bilder sind ausgewählt, antippen = abwählen. Der Knopf unten geht an, sobald die ausgewählten geladen sind.
function sichernAuf(art, id) {
  const [titel, was, alle] = SICHERN[art](id), l = alle.filter(x => x.bild && Q.tree[x.bild]).map(x => Object.assign({ an: true }, x));
  if (!l.length) { toast('Hier sind noch keine Bilder'); return; }
  const o = document.createElement('div'); o.className = 'sichern'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Bilder in die Galerie sichern');
  o.innerHTML = `<div class="si-kopf"><div><div class="mono">in deine galerie · ${esc(was)}</div><div class="si-titel">${esc(titel)}</div></div><button class="si-zu" data-si="zu" aria-label="schließen">✕</button></div>
    <div class="si-raster">${l.map((x, k) => `<button class="si-bild" data-si="bild" data-k="${k}" aria-label="${esc(x.name)}"><span>${k + 1}</span><b>✓</b></button>`).join('')}</div>
    <div class="si-fuss"><div class="reihe" style="gap:10px"><button class="puff" data-si="los"></button><button class="puff sm ghost" data-si="alle"></button></div><div class="mono si-hilfe"></div></div>`;
  const kachel = $$('.si-bild', o), los = o.querySelector('[data-si="los"]'), teilen = kannTeilen([new File(['x'], 'x.jpg', { type: 'image/jpeg' })]);
  const stand = () => {
    const an = l.filter(x => x.an && !x.fehlt), da = an.filter(x => x.datei).length, fehlt = l.filter(x => x.fehlt).length, bilder = an.length === 1 ? '1 bild' : `${an.length} bilder`;
    l.forEach((x, k) => { kachel[k].classList.toggle('an', x.an && !x.fehlt); kachel[k].classList.toggle('fehlt', !!x.fehlt); kachel[k].setAttribute('aria-pressed', !!x.an && !x.fehlt); });
    los.disabled = !an.length || da < an.length;
    los.textContent = !an.length ? 'tipp bilder an' : da < an.length ? `lädt ${da} von ${an.length} …` : `${bilder} sichern`;
    o.querySelector('[data-si="alle"]').textContent = an.length ? 'keins' : 'alle';
    o.querySelector('.si-hilfe').textContent = (fehlt ? `${fehlt === 1 ? '1 bild lässt' : fehlt + ' bilder lassen'} sich gerade nicht laden. ` : '') + (teilen ? `dann im menü auf „${an.length === 1 ? 'Bild' : `${an.length || ''} Bilder`.trim()} sichern“ tippen` : 'die bilder werden heruntergeladen');
  };
  const taste = e => { if (e.key === 'Escape') zu(); };
  let offen = true; const zu = () => { offen = false; o.remove(); document.removeEventListener('keydown', taste); };
  o.onclick = async e => {
    e.stopPropagation();
    const b = e.target.closest('[data-si]'), t = b && b.dataset.si; if (!t) return;
    if (t === 'zu') zu();
    else if (t === 'bild') { const x = l[+b.dataset.k]; if (!x.fehlt) x.an = !x.an; stand(); }
    else if (t === 'alle') { const an = !l.some(x => x.an && !x.fehlt); l.forEach(x => { x.an = an; }); stand(); }
    else if (t === 'los') { const w = await sichere(l.filter(x => x.an && x.datei).map(x => x.datei)); if (!w) return; if (w.includes('✦')) zu(); toast(w); }
  };
  document.addEventListener('keydown', taste); document.body.appendChild(o); stand();
  let k = 0; const lade = async () => {
    while (offen && k < l.length) {
      const j = k++, x = l[j];
      try { x.datei = await dateiVon(x.bild, x.name); } catch (e) {}
      if (!x.datei) x.fehlt = true; else bildUrl(x.bild).then(u => { if (u) kachel[j].style.backgroundImage = `url("${u}")`; });
      if (offen) stand();
    }
  };
  for (let i = 0; i < 5; i++) lade();
}

/* Bild verkleinern, bevor es hochgeladen wird */
async function verkleinere(datei, max = 1600) {
  let quelle;
  try { quelle = await createImageBitmap(datei); }
  catch (e) { quelle = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(datei); }); }
  const w = quelle.width, h = quelle.height, f = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * f); c.height = Math.round(h * f);
  c.getContext('2d').drawImage(quelle, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
}
function waehleBild() {
  return new Promise(res => {
    const inp = $('#datei'); inp.value = '';
    inp.onchange = () => res(inp.files && inp.files[0] ? inp.files[0] : null);
    inp.click();
  });
}
const neueId = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);

/* Collage: schräg überlappende Bilder wie im Entwurf */
const SLOTS = [
  { l: 0, t: 14, w: 31, h: 150, r: -6 }, { l: 25, t: 0, w: 36, h: 180, r: 3, tape: 1 },
  { l: 59, t: 22, w: 31, h: 120, rund: 1 }, { l: 64, t: 128, w: 26, h: 84, r: 8 },
  { l: 3, t: 176, w: 34, h: 140, r: 4 }, { l: 38, t: 196, w: 30, h: 120, r: -5, tape: 1 },
  { l: 66, t: 226, w: 30, h: 110, r: 6 }
];
function collage(bilder, texte = []) {
  const b = bilder.slice(0, SLOTS.length);
  if (!b.length) return '';
  let hoehe = 0;
  const teile = b.map((p, k) => {
    const s = SLOTS[k]; hoehe = Math.max(hoehe, s.t + s.h + (s.r ? 14 : 0));
    const st = `left:${s.l}%;top:${s.t}px;width:${s.w}%;height:${s.h}px;transform:rotate(${s.r || 0}deg);${s.rund ? 'border-radius:50%;' : ''}cursor:zoom-in`;
    return bild(p, st, '', `data-lupe="${esc(p)}" data-lupetext="${esc(texte[k] || '')}"`) +
      (s.tape ? `<div class="tape" style="left:calc(${s.l + s.w / 2}% - 32px);top:${s.t - 8}px;transform:rotate(${(k % 2 ? 6 : -5)}deg)"></div>` : '');
  });
  return `<div class="collage" style="height:${hoehe + 10}px">${teile.join('')}</div>`;
}

/* ---------- Bildschirme ---------- */
// Runden: jede Suche von Claude ist eine Runde (Feld runde, sonst Datum + extra)
const rundeVon = i => i.runde || `${i.datum}|${i.extra ? 'x' : 'n'}`;
// Neue Inspos = Runden, in denen noch kein Herz ist (noch nicht angeschaut). Skizzen-Runden zählen extra.
const neueInspos = (skizzen = false) => { const a = (D.inspos || []).filter(i => istSkizze(i) === skizzen); const h = new Set(HERZEN.herzen || []);
  const gesehen = new Set([...a.filter(i => h.has(i.id)).map(rundeVon), ...(HERZEN.keins || [])]); return a.filter(i => !gesehen.has(rundeVon(i))).length; };
function start() {
  const p = aktuellesPiece();
  const alle = allePieces();
  const offen = IDEEN.filter(i => !i.zumPiece).length;
  setzeFarbe(p ? p.farbe : '#FF6A13');
  const bandText = `${alle.length} PIECES ✦ ${offen} IDEEN ✦ `.repeat(6);
  const pos = p ? alle.indexOf(p) + 1 : 1;
  return `${drip(0)}
  <div class="top"><span class="mono">● live im atelier</span><span class="reihe"><button class="mono" data-akt="neu-laden" aria-label="neu laden">↻</button><span class="mono">${heute()}</span><a class="mono" href="#/setup" aria-label="einstellungen">⚙</a></span></div>
  <div class="syne mega kopf">ATE<br><span class="out">LIER</span></div>
  ${p ? `<div class="start-buehne">
    <a href="#/piece/${esc(p.id)}" aria-label="${esc(p.name)} öffnen">${bild(p.titelbild, 'right:-14px;top:0;width:64%;height:310px;transform:rotate(5deg);border-radius:6px;z-index:1')}</a>
    <div class="tape" style="right:24%;top:-10px;transform:rotate(-8deg)"></div>
    <div class="sticker" style="right:2px;top:270px;width:76px;height:76px;transform:rotate(-14deg)">Piece<br>${nr2(pos)}</div>
    <div class="start-name">
      <div class="ser" style="font-size:54px;line-height:.88">${esc(p.name)}${p.zusatz ? '<br>' + esc(p.zusatz) : ''}</div>
      <div class="mono acc" style="margin-top:12px">${esc(statusVon(p))}</div>
      <div class="schritt">→ ${esc(roheIdee(p) ? (p.naechsterSchritt || 'weiter machen') : (() => { const j = fahrplan(p).jetzt; return j ? (j.wer === 'du' ? 'Du: ' : 'Claude: ') + j.t : 'Abgeschlossen ✓'; })())}</div>
      <div style="margin-top:14px"><a class="puff sm" href="#/piece/${esc(p.id)}">↳ weiter machen</a></div>
    </div>
  </div>` : `<p class="txt" style="margin-top:30px">Noch keine Pieces. Sprich eine Idee ein – Claude macht daraus ein Piece.</p>`}
  <div class="band syne"><span>${bandText}</span></div>
  ${(() => { const weg = NEU_WEG(), grenze = new Date(Date.now() - 7 * 864e5).toISOString();
    const neu = (D.neu || []).filter(x => String(x.datum) > grenze && !weg.includes(neuSchluessel(x))).sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
    return neu.length ? `<div class="neu-box lesbar"><div class="mono acc">neu für dich</div><div class="unter">○ antippen = gesehen, dann ist es weg</div>${neu.slice(0, 10).map(x => `<div class="neu-z"><button class="neu-ok" data-akt="neu-weg" data-s="${esc(neuSchluessel(x))}" aria-label="gesehen">○</button><a href="${x.piece ? '#/piece/' + esc(x.piece) + (x.ab ? '/' + esc(x.ab) : '') : (x.link || '#/')}"><span class="ser">${esc(x.text)}</span><i>→</i></a></div>`).join('')}</div>` : ''; })()}
  ${skizzenStand() === 'waehlen' ? `<a class="naechster neu-inspo" href="#/stil/skizzenstil" data-akt="zur-runde" data-r="skizzenstil"><div class="mono acc">dein skizzen-stil · runde ${esc(stilRunde().nr)}</div><div class="ser" style="font-size:24px;line-height:1.05;margin-top:4px">${stilRunde().bilder.length} Beispiele von Claude – gib ♥, was nach dir aussieht →</div></a>` : ''}
  ${neueInspos(true) ? `<a class="naechster neu-inspo" href="#/stil/${esc(skizzenRunde())}" data-akt="zur-runde" data-r="${esc(skizzenRunde())}"><div class="mono acc">neue skizzen</div><div class="ser" style="font-size:24px;line-height:1.05;margin-top:4px">${neueInspos(true)} Skizzen warten auf dein ♥ – daraus wird dein Skizzen-Stil →</div></a>` : ''}
  ${neueInspos() ? `<a class="naechster neu-inspo" href="#/stil"><div class="mono acc">neue inspos</div><div class="ser" style="font-size:24px;line-height:1.05;margin-top:4px">${neueInspos()} Inspos noch nicht angeschaut – warten auf dein ♥ →</div></a>` : ''}
  ${(() => { // Übersicht: jedes offene Piece mit seinem nächsten Schritt – und wer dran ist
    const zeilen = alle.filter(x => !abgeschlossen(x)).map(x => {
      if (roheIdee(x)) return { x, du: false, t: 'Aus deiner Idee ein ganzes Piece bauen', info: 'idee' };
      const { schritte, jetzt } = fahrplan(x), d = deinSchritt(x), haupt = schritte.filter(s => !s.neben);
      const info = `schritt ${haupt.indexOf(jetzt) + 1} von ${haupt.length} · ${statusVon(x).toLowerCase()}${d && !d.neben && skizzenZumAnsehen(x) ? ' · dazu skizzen ansehen' : ''}`;
      return d ? { x, du: true, t: d.t, info } : { x, du: false, t: jetzt.t + (jetzt.wartet ? ' (beauftragt)' : ''), info };
    }).sort((a, b) => b.du - a.du);
    const fertig = alle.filter(abgeschlossen);
    return `<div class="fahrplan lesbar" style="margin-top:26px"><div class="mono acc">deine pieces · wo du stehst</div>
      <div class="unter">Jedes offene Piece mit dem nächsten Schritt. Antippen = zum Piece.</div>
      ${zeilen.map(o => `<a class="ueb" href="#/piece/${esc(o.x.id)}"><div class="th" data-bild="${esc(o.x.titelbild || '')}" style="outline:2px solid ${esc(o.x.farbe)};outline-offset:2px"></div>
        <div class="ueb-t"><div class="ueb-n">${esc(o.x.name)} ${esc(o.x.zusatz || '')}</div><div class="ueb-s">${esc(o.t)}</div>
        <div class="ueb-m"><span class="wer ${o.du ? 'du' : 'claude'}">${o.du ? 'deine aufgabe' : 'claude'}</span><span>${esc(o.info)}</span></div></div><i>→</i></a>`).join('') || '<div class="unter">Alles abgeschlossen ✦</div>'}
      ${fertig.length ? `<div class="unter" style="margin-top:10px">abgeschlossen: ${fertig.map(x => `<a href="#/piece/${esc(x.id)}">${esc(x.name)}</a>`).join(', ')}</div>` : ''}
    </div>`; })()}
  ${claudeBox(claudeListe().filter(x => !x.p), 'claude · sonst noch offen')}
  <div class="mono grau" style="margin-top:30px;line-height:1.6">${Q.online ? '' : 'offline – du siehst den letzten stand<br>'}arbeitstitel „atelier“ – name wird noch verfeinert</div>`;
}

// Wozu gehört eine Idee? Deine Wahl („passt zu“) zählt, sonst Claudes Zuordnung in atelier.json
// „Neu für dich“: abgehakte Meldungen merkt sich das Handy
const neuSchluessel = x => String(x.datum) + '|' + String(x.text).slice(0, 40);
const NEU_WEG = () => { try { return JSON.parse(LS.get('neuWeg') || '[]'); } catch (e) { return []; } };
const zuVon = i => i.passtZu || (D.zuordnung || {})[i.id] || null;
const roheIdee = p => !!p.ausIdee && typeof p.ausIdee === "object";
/* Fahrplan: streng der Reihe nach, aus den Daten berechnet. Abgehakt ist nur, was wirklich da ist. */
const abgeschlossen = p => !!p.gefilmt || !!AUSWAHL.gefilmt[p.id];
// Gehört eine Idee/Antwort zu diesem Piece? (auch über die Idee, aus der es entstand)
const gehoertZu = (i, p) => { const z = zuVon(i); return !!z && (z === p.id || (typeof p.ausIdee === 'string' && z === 'idee-' + p.ausIdee)); };
function fragenStand(p) {
  const fr = p.fragen || [];
  const beantwortet = fr.filter((f, k) => IDEEN.some(i => i.passtZu === p.id && i.frage === k && i.frageText === f)).length;
  return { alle: fr.length, beantwortet, fertig: fr.length > 0 && beantwortet === fr.length };
}
function fahrplan(p) {
  const F = fragenStand(p);
  const vars = p.varianten || [], varBilder = vars.filter(v => v.bild).length, ohneV = !!p.ohneVarianten;
  const shoot = p.shooting || {}, video = p.video || {}, hooks = video.hooks || [];
  const hook = AUSWAHL.hooks[p.id];
  const auftrag = art => AUFTRAEGE.some(a => a.piece === p.id && a.art === art);
  const skzDa = skizzenSicht(p).length > 0, skzNeu = auftrag('skizzen-neu');
  const S = [
    { st: 'Idee', wer: 'claude', t: 'Fragen zu deinem Piece schreiben', ok: F.alle > 0 },
    { st: 'Fragen', wer: 'du', t: F.alle ? `Fragen beantworten (${F.beantwortet} von ${F.alle})` : 'Fragen beantworten', ok: F.fertig, wo: '#fragen' },
    { st: 'Fragen', wer: 'claude', t: 'Deine Antworten einarbeiten (Konzept)', ok: !!p.konzept && !IDEEN.some(i => gehoertZu(i, p) && !(p.eingearbeitet || []).includes(i.id)) },
    ohneV ? null : { st: 'Varianten', wer: 'claude', t: auftrag('varianten-neu') ? 'Neue Varianten nach deiner Richtung generieren' : (vars.length ? 'Varianten-Bilder generieren' : '3 Varianten beschreiben und generieren'),
      ok: !auftrag('varianten-neu') && vars.length > 0 && varBilder === vars.length },
    ohneV ? null : { st: 'Varianten', wer: 'du', t: vars.length === 1 ? 'Variante bestätigen' : 'Variante wählen (eine oder mehrere)', ok: gewListe(p).length > 0, wo: '#varianten' },
    { st: 'Ausarbeiten', wer: 'claude', t: 'Ausarbeiten: Details, Material, Nähen', ok: !!p.ausgearbeitet },
    // Skizzen: eigener Schritt vor dem Shooting, läuft aber gleichzeitig damit (neben) – keiner der beiden wartet auf den anderen
    ...((p.skizzen || {}).nicht ? [] : [
      { st: 'Skizzen', neben: true, wer: 'claude', t: skzNeu ? 'Skizzen nach deinem Wunsch neu zeichnen' : 'Skizzen zeichnen: nur das Teil, an Frau und Mann, dazu eine in den Farben vom Piece', ok: skzDa && !skzNeu },
      { st: 'Skizzen', neben: true, wer: 'du', t: 'Skizzen ansehen: „passt so“ – oder ♥/✕ und ändern', ok: skzDa && !skzNeu && skizzenBestaetigt(p), wo: '#skizzen' }]),
    shoot.wartetAuf ? { st: 'Shooting', wer: 'du', t: shoot.wartetAuf, ok: false } : null,
    { st: 'Shooting', wer: 'claude', t: auftrag('shooting-neu') ? 'Shooting-Bilder nach deinem Wunsch neu generieren' : 'Shooting-Bilder generieren', ok: (shoot.bilder || []).length > 0 && !auftrag('shooting-neu') },
    { st: 'Shooting', wer: 'du', t: 'Shooting-Bilder ansehen: „passt so“ – oder ♥/✕ und ändern', ok: shootBestaetigt(p) && !auftrag('shooting-neu'), wo: '#shooting' },
    { st: 'Video', wer: 'claude', t: auftrag('hooks-neu') ? 'Neue Hooks schreiben (keiner hat gepasst)' : 'Video-Ablauf und Hooks schreiben', ok: hooks.length > 0 && (video.ablauf || []).length > 0 && !auftrag('hooks-neu') },
    { st: 'Video', wer: 'du', t: 'Hook wählen', ok: hook != null || hooks.length === 1, wo: '#video' },
    { st: 'Video', wer: 'du', t: 'Video filmen und abhaken (dann ist das Piece abgeschlossen)', ok: abgeschlossen(p), wo: '#video' },
  ].filter(Boolean);
  if (abgeschlossen(p)) S.forEach(s => { if (!s.neben) s.ok = true; }); // Skizzen gibt es auch für abgeschlossene Pieces noch
  const vorShooting = S.slice(0, S.findIndex(s => s.st === 'Shooting')).every(s => s.ok || s.neben);
  S.forEach(s => { if (s.neben) s.frei = s.wer === 'claude' ? vorShooting : skzDa && !skzNeu; });
  const jetzt = S.find(s => !s.ok && !s.neben);
  return { schritte: S, jetzt };
}
/* Skizzen: erst dein Stil aus den Herzen in der Skizzen-Runde, dann pro Piece Zeichnungen vom Teil und am Model */
const istSkizze = i => i.art === 'skizzen';
const skizzenRunde = () => { const l = (D.inspos || []).filter(istSkizze); return l.length ? rundeVon(l[l.length - 1]) : ''; };
const skizzenHerzen = () => { const h = new Set(HERZEN.herzen || []); return (D.inspos || []).filter(i => istSkizze(i) && h.has(i.id)); };
const skizzenStilSteht = () => !!(D.skizzenStil || {}).text; // Claude beschreibt ihn in atelier.json → skizzenStil
// Steht der Stil, kann er aus mehreren bestehen (eine Handschrift): Claude sucht pro Skizze den passenden aus
const stilHaende = () => (D.skizzenStil || {}).haende || [];
const stilBausteine = () => stilHaende().map(h => 'mehr ' + h.titel.toLowerCase());
// Stil-Finder: Claude zeichnet 10 Beispiele, deine ♥ machen jede Runde enger, bis nur noch eins übrig ist
const stilProben = () => (D.skizzenStil || {}).beispiele || [];
const stilRunde = () => { const l = stilProben(); return l[l.length - 1]; };
const stilWahl = () => { const w = (AUSWAHL.skizzenStil || {}).id; return (w && ((stilRunde() || {}).bilder || []).find(b => b.id === w)) || null; }; // gilt nur für die neueste Runde
// „Keine mehr“: gilt für die neueste Skizzen-Runde. Kommt danach noch eine Runde, wird weiter gesammelt.
const skizzenGenug = () => !!skizzenRunde() && (AUSWAHL.skizzenGenug || {}).runde === skizzenRunde();
// herzen = du sammelst noch · beispiele = du hast genug, Claude zeichnet 10 eigene Stile · waehlen = du bist dran · zuspitzen = nächste, engere Runde · gewaehlt = nur noch festhalten · steht
function skizzenStand() {
  if (skizzenStilSteht()) return 'steht';
  if (stilRunde()) return stilWahl() ? 'gewaehlt' : AUFTRAEGE.some(a => a.art === 'skizzen-stil') ? 'zuspitzen' : 'waehlen';
  return skizzenHerzen().length && skizzenGenug() ? 'beispiele' : 'herzen'; // gesammelt wird, bis du sagst: genug
}
const skizzenKoennen = () => ['steht', 'gewaehlt'].includes(skizzenStand()); // Pieces zeichnet Claude erst mit deinem fertigen Stil
function skizzenSicht(p) { const weg = new Set(((AUSWAHL.skizzenRaus || {})[p.id]) || []); return ((p.skizzen || {}).bilder || []).filter(b => !weg.has(b.bild)); }
function skizzenBestaetigt(p) { const v = (AUSWAHL.skizzenOk || {})[p.id]; return v === undefined || v === null ? !!(p.skizzen || {}).ok : !!v; }
const skizzenZumAnsehen = p => fahrplan(p).schritte.find(s => s.neben && s.wer === 'du' && s.frei && !s.ok);
// Diktierte Antworten: Claude speichert eine verbesserte Fassung in atelier.json → korrekturen (Original bleibt)
const antwortText = i => ((D.korrekturen || {})[i.id]) || i.text;
// Status kommt aus dem Fahrplan – nicht mehr von Hand
const STATI = ['Idee', 'Fragen', 'Varianten', 'Ausarbeiten', 'Shooting', 'Video', 'fertig'];
function statusVon(p) {
  if (roheIdee(p)) return 'Idee';
  if (abgeschlossen(p)) return 'fertig';
  const j = fahrplan(p).jetzt; return j ? j.st : 'fertig';
}
// Dein nächster Schritt bei einem Piece: nur wenn du jetzt dran bist (streng der Reihe nach)
function deinSchritt(p) {
  if (abgeschlossen(p) || roheIdee(p)) return null;
  const j = fahrplan(p).jetzt;
  if (!j) return null;
  if (j.wer === 'du') return j;
  if (j.ok_noetig && !j.wartet) return Object.assign({}, j, { t: 'Okay geben: ' + j.t });
  return skizzenZumAnsehen(p) || null;
}
// Was Claude als Nächstes macht (wenn die Person sagt: „mach alle deine Aufgaben“). Inspos nicht.
const AUFTRAG_TEXT = { 'varianten-neu': 'Neue Varianten nach deiner Richtung generieren', 'varianten': 'Varianten-Bilder generieren', 'shooting': 'Shooting-Bilder generieren',
  'shooting-neu': 'Shooting-Bilder nach deinem Wunsch neu generieren', 'hooks-neu': 'Neue Hooks schreiben (keiner hat gepasst)', 'skizzen-neu': 'Skizzen nach deinem Wunsch neu zeichnen', 'skizzen-stil': 'Deinen Skizzen-Stil nach deinem Wunsch ändern' };
function claudeListe(nurPiece) {
  const L = [];
  const pz = id => findePiece(id);
  AUFTRAEGE.filter(a => a.art !== 'jetzt').forEach(a => L.push({ p: a.piece ? pz(a.piece) : null, t: a.art === 'skizzen-stil' && !skizzenStilSteht() ? 'Deinen Skizzen-Stil zuspitzen: nächste, engere Runde zeichnen' : AUFTRAG_TEXT[a.art] || a.text || 'Bilder generieren' }));
  D.pieces.filter(p => !abgeschlossen(p)).forEach(p => {
    const n = IDEEN.filter(i => gehoertZu(i, p) && !(p.eingearbeitet || []).includes(i.id)).length;
    if (n) L.push({ p, t: n === 1 ? 'Deine neue Antwort / Notiz einarbeiten' : `Deine ${n} neuen Antworten / Notizen einarbeiten` });
  });
  allePieces().filter(roheIdee).forEach(p => L.push({ p, t: 'Aus deiner Idee ein ganzes Piece bauen (Konzept, Fragen, 3 Varianten)' }));
  // Claudes nächster eigener Schritt im Fahrplan (z. B. nach deiner Varianten-Wahl: Ausarbeiten)
  D.pieces.filter(p => !abgeschlossen(p)).forEach(p => {
    const j = fahrplan(p).jetzt;
    if (j && j.wer === 'claude' && !j.ok_noetig && !j.t.startsWith('Deine Antworten')) L.push({ p, t: j.t });
  });
  // Skizzen: erst dein Stil (Herzen → 10 Beispiele → zuspitzen → einer), dann die Skizzen für jedes Piece, das ausgearbeitet ist
  if (skizzenStand() === 'beispiele') L.push({ p: null, t: 'Aus allen deinen ♥ 10 komplett eigene Skizzen-Stile zeichnen' });
  if (skizzenStand() === 'gewaehlt') L.push({ p: null, t: 'Deinen Skizzen-Stil festhalten' });
  if (skizzenKoennen()) D.pieces.forEach(p => {
    const s = fahrplan(p).schritte.find(x => x.neben && x.wer === 'claude' && x.frei && !x.ok); if (s) L.push({ p, t: s.t });
  });
  const ichNeu = IDEEN.filter(i => zuVon(i) === 'ich' && !((D.ich || {}).eingearbeitet || []).includes(i.id)).length;
  if (ichNeu) L.push({ p: null, t: `${ichNeu} neue Antworten zu dir unter „Ich“ eintragen` });
  const appNeu = IDEEN.filter(i => i.passtZu === 'app' && !(D.appWuensche || {})[i.id]).length;
  if (appNeu) L.push({ p: null, t: appNeu === 1 ? 'Deinen Wunsch für die App einbauen' : `Deine ${appNeu} Wünsche für die App einbauen` });
  const lose = IDEEN.filter(i => !i.zumPiece && !zuVon(i) && i.frage == null).length;
  if (lose) L.push({ p: null, t: `${lose} lose ${lose === 1 ? 'Idee' : 'Ideen'} dem passenden Piece zuordnen` });
  const einmal = L.filter((x, k) => L.findIndex(y => y.t === x.t && (y.p || {}).id === (x.p || {}).id) === k); // Auftrag und Fahrplan-Schritt nicht doppelt
  return nurPiece ? einmal.filter(x => x.p && x.p.id === nurPiece) : einmal;
}
function claudeBox(L, titel, mitKnopf) {
  if (!L.length) return '';
  const jetzt = AUFTRAEGE.find(a => a.art === 'jetzt');
  return `<div class="fahrplan claude-box lesbar" style="margin-top:26px"><div class="mono acc">${titel || 'claude macht als nächstes'}</div>
    <div class="unter">Claude macht das, sobald du sagst: „mach alle deine Aufgaben“.</div>
    ${L.map(x => `${x.p ? `<a class="todo" href="#/piece/${esc(x.p.id)}">` : '<div class="todo">'}<b class="dot" style="background:${esc(x.p ? x.p.farbe : 'var(--acc)')}"></b><span>${x.p ? `<span class="mono">${esc(x.p.name)} ${esc(x.p.zusatz || '')}</span>` : ''}<span class="ser">${esc(x.t)}</span></span>${x.p ? '<i>→</i></a>' : '</div>'}`).join('')}</div>`;
}
function fahrplanHtml(p) {
  const { schritte, jetzt } = fahrplan(p);
  return `<div class="fahrplan">
    <div class="mono acc">fahrplan</div>
    ${jetzt ? `<div class="jetzt"><span class="wer ${jetzt.wer}">${jetzt.wer === 'du' ? 'du bist dran' : 'claude ist dran'}</span><div class="ser">${esc(jetzt.t)}</div>
      ${jetzt.wer === 'claude' ? `<div class="mono grau" style="margin-top:6px">claude macht das, sobald du sagst: „mach alle deine aufgaben“</div>` : ''}
      ${jetzt.wo ? `<a class="puff sm ghost" style="margin-top:10px" href="javascript:void 0" data-akt="springe" data-ziel="${jetzt.wo}">dahin ↓</a>` : ''}</div>`
      : `<div class="jetzt"><span class="wer du">fertig</span><div class="ser">Abgeschlossen ✦</div></div>`}
    ${(() => { const s = skizzenZumAnsehen(p); return s ? `<div class="jetzt nebenher"><span class="wer du">und gleichzeitig: du</span><div class="ser">${esc(s.t)}</div><a class="puff sm ghost" style="margin-top:10px" href="javascript:void 0" data-akt="springe" data-ziel="#skizzen">dahin ↓</a></div>` : ''; })()}
    <details class="alle-schritte"><summary class="mono">alle schritte · ${schritte.filter(s => s.ok).length} von ${schritte.length} erledigt ▾</summary>
    <ol class="schritte">${schritte.map(s => `<li class="${s.ok ? 'ok' : s === jetzt ? 'jetzt' : ''}"><b>${s.ok ? '✓' : s.wer === 'du' ? 'du' : 'cl'}</b><span>${esc(s.t)}${s.neben ? ' · gleichzeitig mit dem shooting' : ''}</span></li>`).join('')}</ol></details>
  </div>
  ${claudeBox(claudeListe(p.id), 'claude macht hier als nächstes')}`;
}

function piece(id) {
  const p = findePiece(id);
  if (!p) return `<div class="kopf"><p class="txt">Dieses Piece gibt es nicht (mehr). <a class="acc" href="#/">Zurück</a></p></div>`;
  setzeFarbe(p.farbe);
  const si = STATI.indexOf(statusVon(p));
  const mb = p.moodboard || {};
  const shoot = shootSicht(p);
  const v = p.video;
  const dazu = IDEEN.filter(i => gehoertZu(i, p) && i.frage == null && !i.zumPiece);
  const gl = gewListe(p), gew = gl.join(' + ');
  const frOk = fragenStand(p).fertig || !(p.fragen || []).length; // erst Fragen, dann Varianten
  const fin = !!p.variantenFinal; // Variante steht fest (z. B. selbst generiert) – nichts mehr zu wählen
  const hookWahl = AUSWAHL.hooks[p.id];
  const { schritte, jetzt } = roheIdee(p) ? { schritte: [], jetzt: null } : fahrplan(p);
  // Jeder Abschnitt = ein Schritt im Ablauf: erledigt (zu), jetzt dran (offen), kommt später (zu, antippen = ansehen)
  let nr = 0;
  const block = (sid, titel, st, hilfe, inhalt) => {
    const ss = schritte.filter(s => s.st === st), neben = ss.some(s => s.neben);
    const z = !ss.length ? 'spaeter' : ss.every(s => s.ok) ? 'fertig' : (neben ? skizzenZumAnsehen(p) : jetzt && jetzt.st === st) ? 'jetzt' : 'spaeter';
    const lab = z === 'fertig' ? '✓ erledigt' : z === 'jetzt' ? '● jetzt dran' : !(neben && ss[0].frei) ? 'kommt später' : skizzenKoennen() || ss.some(s => s.ok) ? 'claude ist dran' : skizzenStand() === 'herzen' ? 'wartet auf deine ♥' : 'wartet auf deinen stil';
    return `<details class="sek schritt-sek ${z}" id="${sid}" ${z === 'jetzt' ? 'open' : ''}>
      <summary><span class="nr">${++nr}</span><span class="tt">${titel}</span><span class="zst mono">${lab}</span></summary>
      <div class="sek-inhalt">${hilfe ? `<p class="hilfe">${hilfe}</p>` : ''}${inhalt}</div></details>`;
  };
  const fragenHtml = (p.fragen || []).length ? (() => {
    const antw = k => IDEEN.filter(i => i.passtZu === p.id && i.frage === k && i.frageText === p.fragen[k])[0];
    const fertig = p.fragen.filter((f, k) => antw(k)).length;
    return `<div class="mono acc">${fertig} von ${p.fragen.length} beantwortet</div>${p.fragen.map((f, k) => { const a = antw(k);
      return `<div class="frage ${a ? 'ok' : ''}"><b>${a ? '✓' : k + 1}</b><div class="fi"><span>${esc(f)}</span>
        ${a ? `<div class="antwort" data-akt="antwort-ganz">„${esc(antwortText(a))}“</div>${antwortText(a) !== a.text ? `<details class="original"><summary class="mono grau">✦ von claude verbessert · original zeigen</summary><div class="mono grau">${esc(a.text)}</div></details>` : ''}` : ''}
        <div class="antwortbox" id="ab-${k}"><button class="puff sm ${a ? 'ghost' : ''}" data-akt="frage-auf" data-k="${k}">${a ? 'ändern' : '🎙 antworten'}</button></div></div></div>`; }).join('')}`; })()
    : `<div class="leer-hinweis">Claude schreibt dir hier Fragen zu genau diesem Piece.</div>`;
  const variantenHtml = `${(p.varianten || []).length ? `<div class="varianten">${p.varianten.map(x => `
      <div class="var ${gl.includes(x.kurz) ? 'gew' : ''} ${frOk || fin ? '' : 'gesperrt'} ${fin ? 'final' : ''}" ${frOk && !fin ? `data-akt="variante" data-id="${esc(p.id)}" data-k="${esc(x.kurz)}"` : ''}>
        ${x.bild ? `<div class="bild" data-bild="${esc(x.bild)}" data-lupe="${esc(x.bild)}" data-lupetext="${esc(x.titel)}">${x.detail ? `<div class="detail" data-bild="${esc(x.detail)}" data-lupe="${esc(x.detail)}" data-lupetext="${esc(x.titel + (x.detailText ? " – " + x.detailText : ""))}"></div>` : ""}</div>` : `<div class="bild leer"><span class="mono">bild kommt</span></div>`}
        <div class="vt">${esc(x.kurz)}${gl.includes(x.kurz) ? ' ✓' : ''}</div>${frOk && !fin ? `<div class="vh mono">${gl.includes(x.kurz) ? 'deine wahl' : gl.length ? 'tippen = dazu' : 'tippen = wählen'}</div>` : ''}<div class="vn">${esc(x.titel)}</div><div class="vx">${esc(x.text)}</div>
      </div>`).join('')}</div>${p.varianten.some(x => x.bild) ? sichernKnopf('varianten', p.id) : ''}` : `<div class="leer-hinweis">Kommt nach deinen Antworten: 3 klar unterschiedliche Varianten, nur das Teil.</div>`}
    ${fin ? `<div class="gewaehlt-ok"><b>✓</b><span>Steht fest – das ist dein finales Teil. Damit geht's weiter.</span></div>` : gew && (p.varianten || []).length ? `<div class="gewaehlt-ok"><b>✓</b><span>${gl.length > 1 ? `Varianten ${esc(gew)} sind deine Wahl` : `Variante ${esc(gew)} ist deine Wahl`} – gespeichert. Damit geht's weiter.<br><span class="mono grau">Weitere antippen = dazunehmen, nochmal antippen = abwählen.</span></span></div>` : ''}
    ${p.variantenNotiz ? `<div class="leer-hinweis">${esc(p.variantenNotiz)}</div>` : ''}
    ${!frOk && !fin && (p.varianten || []).length ? `<div class="leer-hinweis" style="border-style:solid">Erst die Fragen beantworten – dann wählst du hier, oder sagst, dass keine passt.</div>` : ''}
    ${frOk && !fin && (p.varianten || []).some(x => x.bild) ? (AUFTRAEGE.some(a => a.piece === p.id && a.art === 'varianten-neu')
      ? `<div class="mono acc" style="margin-top:14px">✓ neue richtung ist bei claude – die neuen bilder kommen hierher</div>`
      : `<div id="keineBox" style="margin-top:14px"><button class="puff sm ghost" data-akt="keine-auf" data-id="${esc(p.id)}">keine passt so richtig →</button></div>`) : ''}
    ${(p.bitten || []).map(b => `<div class="leer-hinweis">${esc(b)}</div>`).join('')}`;
  const shootAuftrag = AUFTRAEGE.find(a => a.piece === p.id && a.art === 'shooting-neu'), shootOffen = !!shootAuftrag, shootOk = !shootOffen && shootBestaetigt(p);
  const marks = shootMarks[p.id] || (shootMarks[p.id] = {});
  const shootingHtml = `${(shoot.bilder || []).length ? `<div class="shoot-raster">${shoot.bilder.map((b, k) => { const m = marks[k + 1];
      return `<div class="sr ${m || ''}"><div class="sr-bild" data-bild="${esc(b)}" data-lupe="${esc(b)}" data-lupetext="Bild ${k + 1}"></div><span class="sr-nr">${k + 1}</span>
        ${shootOffen || shootOk ? '' : `<div class="sr-knoepfe"><button class="${m === 'mag' ? 'an' : ''}" data-akt="shoot-mark" data-id="${esc(p.id)}" data-k="${k + 1}" data-m="mag">♥ gefällt</button><button class="${m === 'raus' ? 'an' : ''}" data-akt="shoot-mark" data-id="${esc(p.id)}" data-k="${k + 1}" data-m="raus">✕ raus</button></div>`}</div>`; }).join('')}</div>${sichernKnopf('shooting', p.id)}` : ''}
    ${(shoot.konzepte || []).map(k => `<div class="karte ${k.haupt ? 'haupt' : ''}"><div class="kt">${k.haupt ? '⭐ ' : ''}${esc(k.titel)}</div><p>${esc(k.text)}</p></div>`).join('')}
    ${(shoot.shotlist || []).length ? `<div class="mono acc" style="margin-top:18px">shotlist</div>${shoot.shotlist.map((s, k) => `<div class="shot"><b>${k + 1}</b><span>${esc(s)}</span></div>`).join('')}` : ''}
    ${shoot.notiz ? `<p class="mono grau" style="margin-top:8px">${esc(shoot.notiz)}</p>` : ''}
    ${!(shoot.konzepte || []).length && !(shoot.shotlist || []).length && !(shoot.bilder || []).length ? `<div class="leer-hinweis">Kommt nach dem Ausarbeiten: Konzept, Shotlist und Bilder.</div>` : ''}
    ${shoot.wartetAuf ? `<div class="leer-hinweis" style="border-style:solid">Du bist dran: ${esc(shoot.wartetAuf)}.</div>` : ''}
    ${(shoot.bilder || []).length ? (shootOffen
      ? `<div class="mono acc" style="margin-top:14px">✓ ${shootAuftrag.mehr ? 'deine extra-bilder sind' : 'deine auswahl ist'} bei claude – die neuen bilder kommen beim nächsten „mach alle deine aufgaben“ hierher</div>`
      : shootOk ? `<div class="gewaehlt-ok" style="margin-top:14px"><b>✓</b><span>Shooting steht – du hast die Bilder bestätigt.<br><span class="reihe" style="gap:8px;margin-top:8px;flex-wrap:wrap">${mehrKnopf('shoot', p.id, '+ weitere bilder')}<button class="puff sm ghost" data-akt="shoot-wieder-auf" data-id="${esc(p.id)}">doch noch was ändern</button></span></span></div>${mehrFormular('shoot', p.id)}`
      : shootFormular(p)) : ''}`;
  // Skizzen: nummeriert über beide Gruppen, Feedback wie beim Shooting
  const skzListe = skizzenSicht(p), skzOffen = AUFTRAEGE.some(a => a.piece === p.id && a.art === 'skizzen-neu'), skzOk = !skzOffen && skizzenBestaetigt(p);
  const skzM = skzMarks[p.id] || (skzMarks[p.id] = {});
  const skzKachel = ({ b, k }) => { const m = skzM[k + 1];
    return `<div class="sr skz ${m || ''}"><div class="sr-bild" data-bild="${esc(b.bild)}" data-lupe="${esc(b.bild)}" data-lupetext="${esc(`Skizze ${k + 1}${b.titel ? ' – ' + b.titel : ''}`)}"></div><span class="sr-nr">${k + 1}</span>${b.titel || b.hand ? `<div class="sr-titel">${esc(b.titel || '')}${b.hand ? `<small>${esc(b.hand.toLowerCase())}${b.abstrakt ? ' · abstrakt' : ''}</small>` : ''}</div>` : ''}
      ${skzOffen || skzOk ? '' : `<div class="sr-knoepfe"><button class="${m === 'mag' ? 'an' : ''}" data-akt="skz-mark" data-id="${esc(p.id)}" data-k="${k + 1}" data-m="mag">♥ gefällt</button><button class="${m === 'raus' ? 'an' : ''}" data-akt="skz-mark" data-id="${esc(p.id)}" data-k="${k + 1}" data-m="raus">✕ raus</button></div>`}</div>`; };
  // Eine Farb-Version pro Piece (farbe: true) steht groß am Ende; mehr davon nur, wenn du es im Feld darunter sagst
  const skzRaster = l => `<div class="shoot-raster ${l.length === 1 && l[0].b.farbe ? 'gross' : ''}">${l.map(skzKachel).join('')}</div>`;
  const skzHinweis = (t, knopf = '') => `<div class="leer-hinweis" style="border-style:solid">${t}</div>${knopf}`;
  const skzWarten = { herzen: skizzenRunde() ? skzHinweis('Vorher braucht Claude deinen Stil: Gib bei den Skizzen ♥, bis du genug hast.', `<a class="puff sm" style="margin-top:12px" href="#/stil/${esc(skizzenRunde())}" data-akt="zur-runde" data-r="${esc(skizzenRunde())}">zur skizzen-runde →</a>`) : '',
    beispiele: skzHinweis(`Aus deinen ${skizzenHerzen().length} ♥ macht Claude zuerst 10 komplett eigene Stile – sobald du sagst: „mach alle deine Aufgaben“.`),
    waehlen: skzHinweis('Vorher noch dein Stil: Gib bei den Beispielen ♥, bis nur noch eins übrig ist.', '<a class="puff sm" style="margin-top:12px" href="#/stil/skizzenstil" data-akt="zur-runde" data-r="skizzenstil">zu den beispielen →</a>'),
    zuspitzen: skzHinweis('Dein Stil wird gerade enger: Die nächste Runde Beispiele kommt beim nächsten „mach alle deine Aufgaben“.'),
    gewaehlt: '', steht: '' }[skizzenStand()];
  const skizzenHtml = `${skzListe.length ? Object.entries({ teil: 'nur das teil', model: 'am model', farbe: 'in den farben vom piece' }).map(([g, titel]) => { const l = skzListe.map((b, k) => ({ b, k })).filter(x => (x.b.farbe ? 'farbe' : x.b.gruppe === 'model' ? 'model' : 'teil') === g);
        return l.length ? `<div class="mono acc" style="margin-top:12px">${titel}</div>${skzRaster(l)}` : ''; }).join('') + sichernKnopf('skizzen', p.id)
      : `<div class="leer-hinweis">Hier kommen deine Skizzen rein, gleichzeitig mit den Shooting-Bildern: das Teil von vorne und von der Seite (von hinten, wenn dort etwas Besonderes ist) – und angezogen, an einer Frau und an einem Mann. Jede Skizze ist eine eigene Idee und nicht dasselbe Bild in anderer Pose. Welcher deiner Stile passt und ob normal oder abstrakt, entscheidet Claude. Dazu kommt eine Skizze in den Farben vom Piece.</div>${skzWarten}`}
    ${(p.skizzen || {}).notiz ? `<p class="mono grau" style="margin-top:8px">${esc(p.skizzen.notiz)}</p>` : ''}
    ${!skzListe.length ? '' : skzOffen ? `<div class="mono acc" style="margin-top:14px">✓ dein wunsch ist bei claude – die neuen skizzen kommen beim nächsten „mach alle deine aufgaben“ hierher</div>`
      : skzOk ? `<div class="gewaehlt-ok" style="margin-top:14px"><b>✓</b><span>Skizzen stehen – du hast sie bestätigt.<br><span class="reihe" style="gap:8px;margin-top:8px;flex-wrap:wrap">${mehrKnopf('skz', p.id, '+ weitere skizzen')}<button class="puff sm ghost" data-akt="skz-wieder-auf" data-id="${esc(p.id)}">doch noch was ändern</button></span></span></div>${mehrFormular('skz', p.id)}`
      : skizzenFormular(p)}`;
  const skzS = schritte.filter(s => s.neben);
  const videoHtml = `${v ? `
      ${(v.hooks || []).length > 1 ? `<div class="mono acc" style="margin-top:4px">${hookWahl == null ? 'hooks — tipp deinen an' : 'dein hook'}</div>` : ''}
      ${(v.hooks || []).map((h, k) => `<button class="hookwahl ${hookWahl === k ? 'gew' : ''} ${hookWahl != null && hookWahl !== k ? 'weg' : ''}" data-akt="hook" data-id="${esc(p.id)}" data-k="${k}"><span class="mono">${hookWahl === k ? '✓' : k + 1}</span><span class="hook">„${esc(h)}“</span></button>`).join('')}
      ${(v.hooks || []).length ? (AUFTRAEGE.some(a => a.piece === p.id && a.art === 'hooks-neu')
        ? `<div class="mono acc" style="margin-top:10px">✓ claude schreibt neue hooks – sie kommen beim nächsten „mach alle deine aufgaben“ hierher</div>`
        : `<div id="hookBox" style="margin-top:10px"><button class="puff sm ghost" data-akt="hooks-keiner-auf" data-id="${esc(p.id)}">keiner gefällt mir →</button></div>`) : ''}
      ${v.laenge || v.hinweis ? `<p class="txt grau">${esc([v.laenge, v.hinweis].filter(Boolean).join(' · '))}</p>` : ''}
      <div class="zeitlinie">${(v.ablauf || []).map(a => `<div class="zt"><div class="z">${esc(a.zeit)}</div><div class="t">${esc(a.titel)}</div>${a.text ? `<p>${esc(a.text)}</p>` : ''}${(a.punkte || []).length ? `<ul class="punkte">${a.punkte.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${a.imBild ? `<div class="imbild">▣ im bild: ${esc(a.imBild)}</div>` : ''}</div>`).join('')}</div>
      ${v.warum ? `<div class="karte"><div class="kt">warum so</div><p>${esc(v.warum)}</p></div>` : ''}
      ${v.requisite ? `<div class="karte"><div class="kt">requisite</div><p>${esc(v.requisite)}</p></div>` : ''}
      ${v.caption ? `<div class="mono grau" style="margin-top:12px">caption: ${esc(v.caption)}</div>` : ''}
    ` : `<div class="leer-hinweis">Hooks und Ablauf mit Zeitangaben – kommen nach dem Shooting.</div>`}
    <div style="margin-top:16px"><button class="puff sm ${abgeschlossen(p) ? '' : 'ghost'}" data-akt="gefilmt" data-id="${esc(p.id)}">${abgeschlossen(p) ? '✓ gefilmt – piece abgeschlossen' : '○ video gefilmt? abhaken – dann ist das piece abgeschlossen'}</button></div>`;
  return `${drip(1)}
  <div class="top"><a class="mono" href="#/">← pieces</a><span class="mono">${esc(p.farbname || '')}</span></div>
  <div class="syne gross kopf" style="font-size:min(72px,calc((min(100vw,480px) - 48px) / ${(Math.max(4, ...String(p.name).split(/\s+/).map(w => w.length)) * 1.06).toFixed(2)}))">${esc(p.name)}${p.zusatz ? `<br><span class="ser acc" style="text-transform:none;font-size:1.12em;letter-spacing:0">${esc(p.zusatz)}</span>` : ''}</div>
  <div id="nameBox"><button class="mono name-aendern" data-akt="name-auf" data-id="${esc(p.id)}">✎ name ändern</button></div>
  <div class="statusleiste">${STATI.map((s, k) => `<span class="${k === si ? 'jetzt' : k < si ? 'da' : ''}">${esc(s)}</span>${s === 'Ausarbeiten' && (skzS.length || roheIdee(p)) ? `<span class="${skzS.length && skzS.every(x => x.ok) ? 'da' : skzS.length && skizzenZumAnsehen(p) ? 'jetzt' : ''}">Skizzen</span>` : ''}`).join('')}</div>
  ${(() => { const v = (p.varianten || []).find(x => gl.includes(x.kurz) && x.bild); const erste = (p.varianten || []).find(x => x.bild);
    const hb = v ? v.bild : (erste && !(p.ohneVarianten) ? erste.bild : p.titelbild) || p.titelbild;
    return hb ? `<div class="piece-bild">${bild(hb, 'position:relative;inset:auto;width:100%;height:100%;border-radius:10px;cursor:zoom-in', '', `data-lupe="${esc(hb)}" data-lupetext="${esc(p.name + (v ? ' – ' + v.titel : ''))}"`)}<div class="tape" style="left:34%;top:-9px;transform:rotate(-3deg)"></div>${v ? `<div class="sticker" style="right:-14px;bottom:-12px;width:58px;height:58px;font-size:9px;transform:rotate(10deg)">${esc(gl.join('+'))}<br>gewählt</div>` : ''}</div>` : ''; })()}
  ${roheIdee(p) ? `<div class="naechster"><div class="mono acc">nächster schritt</div><div class="ser" style="font-size:22px;line-height:1.1;margin-top:4px">${esc(p.naechsterSchritt || '–')}</div></div>` : fahrplanHtml(p)}

  <details class="sek schritt-sek info" id="ueber"><summary><span class="nr">i</span><span class="tt">Worum es geht</span><span class="zst mono">idee · konzept · moodboard</span></summary>
    <div class="sek-inhalt">
    ${p.idee ? `<p class="txt">${esc(p.idee)}</p>` : ''}
    ${p.konzept ? `<div class="ser zitat">„${esc(p.konzept)}“</div>${p.konzeptStatus ? `<div class="mono grau" style="margin-top:8px">${esc(p.konzeptStatus)}</div>` : ''}` : `<div class="leer-hinweis">Das Konzept schreibt Claude aus deinen Antworten.</div>`}
    ${(mb.bilder || []).length ? `<div class="mono acc" style="margin-top:18px">moodboard</div>${collage(mb.bilder)}` : ''}
    ${mb.notiz ? `<div class="leer-hinweis">${esc(mb.notiz)}</div>` : ''}
    ${(mb.suchbegriffe || []).length ? `<div class="chips">${mb.suchbegriffe.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
    </div></details>

  ${block('fragen', 'Fragen', 'Fragen', 'Tipp eine Frage an, die du beantworten willst – in welcher Reihenfolge du magst. Sag einfach frei, was du denkst.', fragenHtml)}
  ${p.ohneVarianten ? '' : block('varianten', p.variantenFinal ? 'Variante' : 'Varianten', 'Varianten', p.variantenFinal ? 'Bild antippen = groß ansehen.' : frOk ? 'Tipp eine oder mehrere an. Bild antippen = groß ansehen.' : '', variantenHtml)}
  ${block('ausarbeiten', 'Ausarbeiten', 'Ausarbeiten', '', (p.ausarbeiten || []).length ? p.ausarbeiten.map(a => `<div class="shot"><b>✦</b><span>${esc(a)}</span></div>`).join('') : `<div class="leer-hinweis">Details, Material und Nähnotizen – schreibt Claude nach deiner Varianten-Wahl.</div>`)}
  ${skzS.length ? block('skizzen', 'Skizzen', 'Skizzen', skzListe.length ? 'Bild antippen = groß ansehen. ♥ = gefällt · ✕ = raus · ohne Zeichen = bleibt. Unten kannst du sagen, was anders sein soll.' : '', skizzenHtml) : ''}
  ${block('shooting', 'Shooting', 'Shooting', (shoot.bilder || []).length ? 'Bild antippen = groß ansehen. ♥ = gefällt, mehr davon · ✕ = raus (sagst du im Text, was anders sein soll, macht Claude ein besseres) · ohne Zeichen = bleibt. Unten: extra Bilder und Richtung.' : '', shootingHtml)}
  ${block('video', 'Video', 'Video', 'Wähl deinen Hook, film nach dem Ablauf – danach unten abhaken.', videoHtml)}

  <section class="sek"><div class="mono">ideen dazu</div>
    ${dazu.map(i => `<div class="naechster"><div class="mono grau">${datumKurz(i.datum)}</div><div class="ser" style="font-size:20px;line-height:1.1">${esc(i.text)}</div>${i.bild ? bild(i.bild, 'position:static;height:120px;margin-top:8px;width:60%', '', `data-lupe="${esc(i.bild)}"`) : ''}</div>`).join('') || '<div class="leer-hinweis">Noch keine.</div>'}
    <div style="margin-top:14px"><a class="puff sm" href="#/ideen" data-akt="idee-zu" data-id="${esc(p.id)}">+ idee zu diesem piece</a></div>
  </section>`;
}


let archivFilter = 'Alle';
function archiv() {
  setzeFarbe('#F2C21B');
  const alle = allePieces();
  const farben = [...new Map(alle.map(p => [p.farbname || 'Ohne', p.farbe])).entries()];
  const liste = alle.filter(p => archivFilter === 'Alle' || (p.farbname || 'Ohne') === archivFilter);
  const gruppe = p => statusVon(p) === 'fertig' ? 'fertig' : statusVon(p) === 'Idee' ? 'idee' : 'arbeit';
  const karte = p => `
    <a class="ak" href="#/piece/${esc(p.id)}">
      <div class="bild" data-bild="${esc(p.titelbild || '')}"></div><div class="tape"></div>
      <div class="nm">${esc(p.name)} <span class="mono" style="color:${esc(p.farbe)}">${esc(statusVon(p))}</span></div>
      ${p.kollektion ? `<div class="mono grau">kollektion: ${esc(p.kollektion)}</div>` : ''}
    </a>`;
  const GRUPPEN = [['arbeit', 'in arbeit'], ['idee', 'ideen-stadium'], ['fertig', 'fertig']];
  // nur Ideen, aus denen Claude noch kein Piece gebaut hat (Feld ausIdee am Piece) – wie die Piece-Liste darüber
  const gebautAus = new Set(D.pieces.map(p => p.ausIdee).filter(Boolean));
  const bald = IDEEN.filter(i => i.zumPiece && !gebautAus.has(i.id));
  return `
  <div class="syne gross" style="margin-top:calc(56px + var(--st))">ARCH<br><span class="out">IV</span><span class="ser acc" style="text-transform:none;font-size:26px;letter-spacing:0;margin-left:10px">${alle.length} Pieces</span></div>
  <div class="filter">
    <button class="puff sm ${archivFilter === 'Alle' ? '' : 'ghost'}" style="${archivFilter === 'Alle' ? '--acc:#F2EFE8' : ''}" data-akt="filter" data-f="Alle">Alle</button>
    ${farben.map(([n, f]) => `<button class="puff sm ${archivFilter === n ? '' : 'ghost'}" style="${archivFilter === n ? `--acc:${esc(f)}` : ''}" data-akt="filter" data-f="${esc(n)}"><b class="dot" style="background:${esc(f)}"></b>${esc(n)}</button>`).join('')}
  </div>
  ${GRUPPEN.map(([g, titel]) => { const ps = liste.filter(p => gruppe(p) === g);
    return ps.length ? `<div class="mono gruppe-titel">${titel} · ${ps.length}</div><div class="raster">${ps.map(karte).join('')}</div>` : ''; }).join('')}
  ${(D.kollektionen || []).map(k => {
    const ps = D.pieces.filter(p => p.kollektion === k.name);
    return `<div class="koll" style="--acc:${esc(k.farbe || '#FF6A13')}"><div class="mono acc">kollektion</div>
      <div class="syne" style="font-size:22px;line-height:.95;margin-top:2px">${esc(k.name)}</div>
      ${k.story ? `<p class="txt">${esc(k.story)}</p>` : ''}
      <div class="reihe" style="margin-top:8px;flex-wrap:nowrap">${ps.map(p => `<div style="flex:1;height:84px;background:#ccc center/cover" data-bild="${esc(p.titelbild || '')}"></div>`).join('')}</div>
      <div class="ser" style="font-size:15px;margin-top:6px">${ps.length} Pieces →</div></div>`;
  }).join('')}
  <div class="bald"><div class="mono grau">ideen, die bald pieces werden</div>
    ${bald.map(i => `<div class="ser" style="font-size:24px;line-height:1.1;margin-top:10px">${esc(i.text)}</div>`).join('') || '<div class="leer-hinweis">Gerade keine. In den Ideen: „→ zum piece machen“.</div>'}
  </div>`;
}

let ideeEntwurf = { text: '', bild: null, bildUrl: null, passtZu: '' };
function ideen() {
  setzeFarbe('#B98BFF');
  // Ideen, die schon zu einem Piece (oder zu „Ich“) gehören, stehen dort – hier nur die losen. Die Suche findet alle.
  const lose = i => !i.zumPiece && !zuVon(i) && i.frage == null;
  const offen = IDEEN.filter(lose).length;
  const warten = WARTE().length;
  return `${drip(3)}
  <div class="top"><span class="mono">kein druck</span><span class="mono">${warten ? `${warten} wartet auf netz · ` : ''}${offen} lose</span></div>
  <div class="syne mega kopf">IDE<br><span class="out">EN</span><span class="acc">*</span></div>
  <div class="eingabe">
    <textarea id="ideeText" rows="2" placeholder="${ideeEntwurf.app ? 'was soll die app anders machen oder dazubekommen …' : 'sag&#39;s einfach …'}">${esc(ideeEntwurf.text)}</textarea>
    ${ideeEntwurf.bildUrl ? `<div class="vorschau" style="background-image:url('${ideeEntwurf.bildUrl}')"><button data-akt="bild-weg" aria-label="bild entfernen">×</button></div>` : ''}
    <div class="reihe">
      <button class="puff sm" data-akt="sprechen" id="sprechKnopf">🎙 sprechen</button>
      <button class="puff sm ghost" data-akt="idee-bild">+ bild</button>
    </div>
    <div><button class="zuordnen ${ideeEntwurf.app ? 'an' : ''}" data-akt="idee-app">${ideeEntwurf.app ? '✓ wunsch für die app ✕' : '⚙ ist ein wunsch für die app'}</button></div>
    ${ideeEntwurf.app ? '<div class="mono grau" style="margin-top:6px">claude baut das bei „mach alle deine aufgaben“ direkt in die app ein</div>' : waehlerHtml('neu', ideeEntwurf.passtZu, '', '+ passt zu …')}
    <div style="margin-top:10px;text-align:right"><button class="puff" data-akt="idee-speichern">festhalten</button></div>
  </div>
  ${appWuenscheHtml()}
  <input id="ideeSuche" class="suche" type="search" placeholder="⌕ alle ideen durchsuchen …" autocomplete="off">
  <div id="ideenListe" style="margin-top:14px">${IDEEN.map((i, k) => `<div class="ik" data-lose="${lose(i) ? 1 : ''}" ${lose(i) ? '' : 'hidden'}>${ideeKarte(i, k)}</div>`).join('')}
    <div class="leer-hinweis" id="ideenLeer" ${offen ? 'hidden' : ''} style="margin-top:20px">${IDEEN.length ? 'Keine losen Ideen – alles ist bei seinem Piece. Die Suche findet trotzdem alles.' : 'Noch nichts. Einfach reinsprechen – auch halbe Gedanken.'}</div></div>`;
}
// Wünsche für die App: Ideen mit passtZu 'app'. Claude setzt sie bei „mach alle deine Aufgaben“ um und trägt sie in atelier.json → appWuensche ein.
function appWuenscheHtml() {
  const W = IDEEN.filter(i => i.passtZu === 'app'); if (!W.length) return '';
  const st = D.appWuensche || {};
  const fertig = i => !!(st[i.id] && st[i.id].erledigt);
  const offen = W.filter(i => !fertig(i)).length;
  return `<details class="sek app-wuensche" ${offen ? 'open' : ''}><summary><span class="tt">wünsche für die app</span><span class="zst mono">${offen} offen · ${W.length - offen} umgesetzt</span></summary><div class="sek-inhalt">${W.map(i => { const s = st[i.id] || {};
    return `<div class="aw ${s.erledigt ? 'fertig' : ''}"><div class="mono grau">${datumKurz(i.datum)} · ${s.erledigt ? '✓ umgesetzt' + (s.version ? ' in v' + esc(String(s.version)) : '') : s.frage ? '? claude hat eine frage' : '○ offen – kommt bei „mach alle deine aufgaben“'}</div><div class="ser">${esc(i.text)}</div>${s.notiz ? `<div class="mono acc" style="margin-top:4px">claude: ${esc(s.notiz)}</div>` : ''}${s.frage ? `<div class="mono acc" style="margin-top:4px">claude fragt: ${esc(s.frage)} – sprich die antwort einfach als neuen wunsch ein</div>` : ''}<div class="aktionen"><button class="puff sm ghost" data-akt="idee-loeschen" data-p="${esc(i._pfad)}">löschen</button></div></div>`; }).join('')}</div></details>`;
}
function ideeKarte(i, k) {
  const zu = zuVon(i) === 'ich' ? { name: 'Ich' } : zuVon(i) === 'app' ? { name: 'App (Wunsch)' } : zuVon(i) ? findePiece(zuVon(i)) : null;
  const ziele = allePieces().filter(p => p.id !== 'idee-' + i.id);
  const zuordnen = !zu && !i.zumPiece && ziele.length ? waehlerHtml(i._pfad, null, 'idee-' + i.id, '+ gehört zu …') : '';
  const unten = `${i._wartet ? `<div class="mono" style="margin-top:8px;color:var(--acct)">⏳ wartet auf netz – wird automatisch hochgeladen</div>` : ''}${zu ? `<div class="mono" style="margin-top:8px;color:var(--acct)">→ gehört zu: ${esc(zu.name)}${i.frage != null ? ' (antwort)' : ''}${i.passtZu ? '' : ' · von claude erkannt'}</div>` : ''}${zuordnen}
    <div class="aktionen">${i.zumPiece ? `<span class="mono" style="color:var(--acct)">✓ wird ein piece</span>` : `<button class="puff sm" data-akt="zum-piece" data-p="${esc(i._pfad)}">→ zum piece machen</button>`}
    <button class="puff sm ${k % 3 === 0 && !i.bild ? 'paper' : 'ghost'}" data-akt="idee-loeschen" data-p="${esc(i._pfad)}">löschen</button></div>`;
  const mehr = (i.bilder || []).length > 1 ? `<div class="mini-reihe">${i.bilder.slice(1, 9).map(b => `<span class="mini" data-bild="${esc(b)}" data-lupe="${esc(b)}"></span>`).join('')}</div>` : '';
  if (i.bild) return `<div class="idee zeile">${bild(i.bild, 'position:static', 'ib', `data-lupe="${esc(i.bild)}" data-lupetext="${esc(i.text)}"`)}<div style="flex:1;min-width:0"><div class="mono grau">${datumKurz(i.datum)}</div><div class="ser it">${esc(i.text)}</div>${mehr}${unten}</div></div>`;
  if (k % 3 === 2) return `<div class="idee strich"><div class="it">${esc(i.text)}</div><div class="mono grau" style="margin-top:6px">${datumKurz(i.datum)}</div>${unten}</div>`;
  return `<div class="idee papier">${k === 0 ? '<div class="tape" style="left:90px;top:-8px;transform:rotate(5deg)"></div>' : ''}<div class="mono" style="color:#888">${datumKurz(i.datum)}</div><div class="ser it">${esc(i.text)}</div>${unten}</div>`;
}

const STIL_SLOTS = [
  { l: -3, t: 10, w: 44, h: 220, r: -7 }, { l: 38, t: 0, w: 38, h: 190, r: 6, tape: 1 },
  { l: 70, t: 120, w: 26, h: 130, r: -3 }, { l: 23, t: 190, w: 44, h: 170, rund: 1 },
  { l: 0, t: 340, w: 38, h: 200, r: 4 }, { l: 46, t: 350, w: 44, h: 220, r: -5, strich: 1 }
];
function stil() {
  setzeFarbe('#FF3B1F', true);
  const s = D.stil || {};
  const alleBilder = [...(s.bilder || []), ...STILBILDER.map(b => ({ bild: b.bild, text: b.text || 'von dir hinzugefügt' }))];
  const fehlen = alleBilder.filter(b => !Q.tree[b.bild]);
  const test = s.geschmackstest;
  const favs = new Set(GESCHMACK.favoriten || []);
  // Solange deine eigenen Bilder fehlen: Herz-Favoriten aus dem Geschmackstest zeigen
  let bilder = alleBilder.filter(b => Q.tree[b.bild]), ersatz = '';
  if (bilder.length < 4 && test) {
    const favB = (test.bilder || []).filter(b => favs.has(b.nr) && Q.tree[b.bild]).map(b => ({ bild: b.bild, text: `Inspo ${b.nr} – ${b.text}` }));
    if (favB.length) { bilder = [...bilder, ...favB]; ersatz = 'mit deinen ♥ aus dem geschmackstest'; }
  }
  const vorne = bilder.slice(0, STIL_SLOTS.length), rest = bilder.slice(STIL_SLOTS.length);
  return `${drip(2)}
  <div class="top"><span class="mono">dein stil</span><span class="reihe"><span class="mono">${bilder.length} bilder</span><a class="mono" href="#/setup" aria-label="einstellungen">⚙ look</a></span></div>
  ${!vorne.length ? `<div class="stil-collage" style="height:auto;padding-top:20px"><div class="syne" style="font-size:64px;line-height:.82;color:#000">VOLU<br><span class="acc">MEN.</span></div>
    <p class="txt">Deine Stil-Bilder fehlen noch auf dem Mac – schick sie Claude. Bis dahin: Tipp unten im Geschmackstest aufs Herz, dann erscheinen deine Favoriten hier als Collage.</p></div>` : `
  <div class="stil-collage">
    ${vorne.map((b, k) => { const p = STIL_SLOTS[k];
      return bild(b.bild, `left:${p.l}%;top:${p.t}px;width:${p.w}%;height:${p.h}px;transform:rotate(${p.r || 0}deg);${p.rund ? 'border-radius:50%;' : ''}${p.strich ? 'outline:2px dashed var(--acc);outline-offset:6px;' : ''}cursor:zoom-in`, '', `data-lupe="${esc(b.bild)}" data-lupetext="${esc(b.text)}"`) +
        (p.tape ? `<div class="tape" style="left:calc(${p.l + 13}%);top:-6px;transform:rotate(-4deg);background:rgba(255,59,31,.75)"></div>` : ''); }).join('')}
    <div class="syne" style="position:absolute;left:6px;top:255px;font-size:50px;line-height:.82;color:#000;z-index:8;pointer-events:none">VOLU<br><span class="acc">MEN.</span></div>
    <div class="sticker" style="right:8px;top:300px;width:70px;height:70px;transform:rotate(12deg)">auf<br>ge<br>pumpt</div>
  </div>`}
  ${ersatz ? `<div class="mono grau" style="margin-top:6px">${esc(ersatz)}</div>` : ''}
  ${fehlen.length ? `<div class="mono grau" style="margin-top:6px">${fehlen.length} deiner bilder fehlen noch</div>` : ''}
  ${rest.length ? `<div class="reihe" style="margin-top:10px">${rest.map(b => bild(b.bild, 'position:relative;width:88px;height:110px', '', `data-lupe="${esc(b.bild)}" data-lupetext="${esc(b.text)}"`)).join('')}</div>` : ''}
  <div class="reihe" style="margin-top:4px">
    <button class="puff sm" style="--acc:#0d0d0d;color:#F2EFE8" data-akt="stil-bild">+ bild</button>
    <button class="puff sm ghost" data-akt="generieren">generieren</button>
    <button class="puff sm" data-akt="export">export</button>
  </div>
  <div id="genBox"></div>
  ${ichSektion()}
  <section class="sek"><div class="mono">was dich ausmacht</div>
    ${s.stand ? `<div class="mono grau" style="margin-top:6px">${esc(s.stand)}</div>` : ''}
    ${(s.merkmale || []).map(m => `<div class="merkmal"><div class="t">${esc(m.titel)}</div>${m.text ? `<p>${esc(m.text)}</p>` : ''}</div>`).join('')}
    ${(s.stichworte || []).length ? `<div class="chips">${s.stichworte.map(w => `<span class="chip">${esc(w)}</span>`).join('')}</div>` : ''}
  </section>
  ${skizzenStilSektion()}
  ${inspoTage()}
  ${test ? `<details class="sek inspo-runde" data-runde="geschmackstest" ${inspoOffen.has('geschmackstest') ? 'open' : ''}><summary>
    <div class="runde-kopf"><span class="runde-datum lang">${test.datum ? `${String(test.datum).slice(8, 10)}.${String(test.datum).slice(5, 7)}.` : ''} · geschmackstest</span><span class="runde-pfeil">▾</span></div>
    <div class="runde-info">${(test.bilder || []).length} inspos · ${favs.size} ♥${test.aufgeraeumt ? ' · nur noch deine herzen' : ''}</div></summary>
    <p class="txt">Die ersten Inspos von Claude. Aufs Bild tippen = groß ansehen.</p>
    <div class="test">${(test.bilder || []).map(b => `
      <div class="tb ${favs.has(b.nr) ? 'fav' : ''}" data-bild="${esc(b.bild)}" data-lupe="${esc(b.bild)}" data-lupetext="${esc(b.nr + ' – ' + b.text)}">
        <span class="n">${b.nr}</span><button class="h" data-akt="fav" data-nr="${b.nr}" aria-label="favorit ${b.nr}">${favs.has(b.nr) ? '♥' : '♡'}</button></div>`).join('')}</div>
  </details>` : ''}`;
}

// Beispiele für deinen Stil: ♥ geben, die nächste Runde wird enger; bleibt genau eins, ist das dein Stil
const probenHerzen = r => { const h = new Set(HERZEN.herzen || []); return (r.bilder || []).filter(b => h.has(b.id)); };
const probenPaare = r => (r.bilder || []).some(b => b.bildAbstrakt); // jedes Beispiel zweimal: normal und komplett abstrakt, dieselbe Handschrift
const paarBild = (bild, art, text) => bild ? `<div class="pa-b" data-bild="${esc(bild)}" data-lupe="${esc(bild)}" data-lupetext="${esc(`${text}, ${art}`)}"><span>${art}</span></div>` : '';
const stilKarten = () => `<div class="paare">${stilHaende().map(h => `<div class="tb paar"><div class="pa-kopf"><b>${esc(h.titel)}</b></div>
      <div class="pa-bilder">${paarBild(h.bild, 'normal', `Skizzen-Stil ${h.titel}`)}${paarBild(h.bildAbstrakt, 'abstrakt', `Skizzen-Stil ${h.titel}`)}</div>${h.text ? `<p>${esc(h.text)}</p>` : ''}${h.passt ? `<p class="pa-passt"><b>passt zu</b> ${esc(h.passt)}</p>` : ''}</div>`).join('')}</div>${sichernKnopf('stile', '')}`;
// Steht der Stil, sind die Herzen an den Beispielen nur noch Erinnerung (kein Knopf)
const probenRaster = r => { const herz = new Set(HERZEN.herzen || []), h = (b, k) => skizzenStilSteht() ? (herz.has(b.id) ? '<span class="h">♥</span>' : '') : `<button class="h" data-akt="herz" data-id="${esc(b.id)}" aria-label="herz ${k + 1}">${herz.has(b.id) ? '♥' : '♡'}</button>`;
  const seite = (b, k, bild, art) => paarBild(bild, art, `Beispiel ${k + 1}${b.titel ? ' – ' + b.titel : ''}`);
  return (probenPaare(r) ? `<div class="paare">${(r.bilder || []).map((b, k) => `<div class="tb paar ${herz.has(b.id) ? 'fav' : ''}"><div class="pa-kopf"><span class="n">${k + 1}</span><b>${esc(b.titel || '')}</b>${h(b, k)}</div>
      <div class="pa-bilder">${seite(b, k, b.bild, 'normal')}${seite(b, k, b.bildAbstrakt, 'abstrakt')}</div>${b.text ? `<p>${esc(b.text)}</p>` : ''}</div>`).join('')}</div>`
    : `<div class="test">${(r.bilder || []).map((b, k) => `<div class="tb skz ${herz.has(b.id) ? 'fav' : ''}" data-bild="${esc(b.bild)}" data-lupe="${esc(b.bild)}" data-lupetext="${esc([`Beispiel ${k + 1}`, b.titel, b.text].filter(Boolean).join(' – '))}">
    <span class="n">${k + 1}</span>${h(b, k)}</div>`).join('')}</div>`) + sichernKnopf('beispiele', r.nr); };
// Mischen: antippen, was von welchem Beispiel kommen soll – daraus baut Claude deinen eigenen Stil
const MIX = ['linie', 'beine', 'kopf', 'haltung', 'kleidung', 'papier', 'notizen', 'farbe', 'abstrakte seite'], probenMix = {};
let mixOffen = '';
const mixVon = r => probenMix[r.nr] || (probenMix[r.nr] = {});
const mixText = r => MIX.filter(a => (mixVon(r)[a] || []).length).map(a => `${a} von ${mixVon(r)[a].join(' + ')}`).join(', ');
const mixHtml = r => { const l = a => mixVon(r)[a] || []; return `<div class="chips bausteine">${MIX.map(a => `<button class="chip ${l(a).length ? 'an' : ''} ${mixOffen === a ? 'offen' : ''}" data-akt="mix-art" data-a="${a}">${a}${l(a).length ? ' · ' + l(a).join(' + ') : ''}</button>`).join('')}</div>
    ${mixOffen ? `<div class="mono acc">${mixOffen} von beispiel …</div><div class="extra-wahl mix-wahl">${(r.bilder || []).map((b, k) => `<button class="${l(mixOffen).includes(k + 1) ? 'an' : ''}" data-akt="mix-nr" data-n="${k + 1}" aria-label="${mixOffen} von beispiel ${k + 1}">${k + 1}</button>`).join('')}</div>` : ''}`; };
const probenWunsch = r => { const f = formStand('probenForm', r.nr); return !!(f.b.length || f.t.trim() || mixText(r)); };
const probenZahl = r => { const k = probenHerzen(r).length; return !k ? 'noch kein ♥ – gib allen eins, die nach dir aussehen' : k === 1 ? '1 ♥ – nur noch eins übrig. ist das dein stil?' : `${k} ♥ – daraus macht claude die nächste, engere runde`; };
function probenKnoepfe(r) {
  const k = probenHerzen(r).length, w = probenWunsch(r);
  return `${k === 1 ? `<button class="puff sm ${w ? 'ghost' : ''}" data-akt="stil-fertig">✓ das ist mein stil</button>` : ''}<button class="puff sm ${k === 1 && !w ? 'ghost' : ''}" data-akt="proben-speichern" ${k || w ? '' : 'disabled'}>${k ? 'weiter zuspitzen →' : w ? 'an claude schicken' : 'erst ♥ geben'}</button>`;
}
// Nach Herz oder Text nur Zeile und Knöpfe anpassen – dein Text bleibt unberührt
function probenStand() { const r = stilRunde(), f = $('.seite:not([hidden]) #probenForm'); if (!r || !f) return; f.querySelector('#probenZahl').textContent = probenZahl(r); f.querySelector('#probenKnoepfe').innerHTML = probenKnoepfe(r); }
function probenBox(r) {
  const w = stilWahl();
  if (w) return `<div class="gewaehlt-ok" style="margin-top:16px"><b>✓</b><span>Das ist dein Stil${w.titel ? `: „${esc(w.titel)}“` : ''}. Sag „mach alle deine Aufgaben“, dann zeichnet Claude damit alle deine Pieces.<br><button class="puff sm ghost" style="margin-top:8px" data-akt="stil-doch-nicht">doch noch nicht</button></span></div>`;
  if (skizzenStand() === 'zuspitzen') return '<div class="mono acc" style="margin-top:16px;line-height:1.6">✓ ist bei claude – die nächste, engere runde kommt beim nächsten „mach alle deine aufgaben“</div>';
  const bausteine = ['verrückter', 'längere beine', 'lockerer', 'sauberer', 'dickere linien', 'feinere linien', 'mehr kritzeleien', 'mehr bewegung', 'mehr farbe', 'nur schwarz-weiß'], fs = formStand('probenForm', r.nr);
  return `<div class="eingabe klein wunsch-form" id="probenForm" data-id="${esc(r.nr)}" style="margin-top:16px"><div class="mono acc" id="probenZahl">${esc(probenZahl(r))}</div>
    <div class="mix-titel">Dein Feedback</div>
    <div class="mono grau" style="line-height:1.6">nur wenn du willst: tipp an, was du von welchem beispiel haben magst. claude mischt daraus deinen ganz eigenen stil.</div>
    <div id="probenMix">${mixHtml(r)}</div>
    <div class="mono grau" style="margin-top:14px">und was soll anders sein?</div>
    <div class="chips bausteine">${bausteine.map(b => `<button class="chip ${fs.b.includes(b) ? 'an' : ''}" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
    <textarea id="probenText" rows="3" placeholder="sag's in deinen worten … z. b. „die beine von 2, die linie von 5, und bei 8 mag ich die pfeile“">${esc(fs.t)}</textarea>
    <div class="reihe" style="margin-top:8px"><button class="puff sm ghost" data-akt="sprechen" data-feld="probenText">🎙 sprechen</button></div>
    <div class="reihe" id="probenKnoepfe" style="margin-top:12px;gap:10px;flex-wrap:wrap">${probenKnoepfe(r)}</div></div>`;
}
const probenHtml = r => `<div class="skz-runde">runde ${esc(r.nr)} · ${(r.bilder || []).length} ${(r.bilder || []).length === 1 ? 'beispiel' : 'beispiele'}</div>
    <p class="txt">${r.text ? esc(r.text) + ' ' : ''}Alles neu gezeichnet, aus dem, was dir gefällt. ${probenPaare(r) ? 'Links normal, rechts dieselbe Handschrift komplett abstrakt. ' : ''}Gib ♥, was nach dir aussieht. Darunter kannst du mischen, was dir woran gefällt. Jede Runde wird enger, bis nur noch eins übrig ist: Das ist dann dein Stil.</p>
    ${probenRaster(r)}${probenBox(r)}
    ${stilProben().length > 1 ? `<details class="alle-schritte" style="margin-top:18px"><summary class="mono">frühere runden · ${stilProben().length - 1} ▾</summary>${stilProben().slice(0, -1).reverse().map(x => `<div class="mono acc skz-art">runde ${esc(x.nr)}</div>${probenRaster(x)}`).join('')}</details>` : ''}`;

// „Dein Skizzen-Stil“: Herzen → 10 Beispiele → zuspitzen → einer. Gilt dann für alle Pieces, bis du ihn ändern willst
function skizzenStilSektion() {
  const s = D.skizzenStil || {}, h = skizzenHerzen().length, r = skizzenRunde(), neu = neueInspos(true), stand = skizzenStand();
  if (!s.text && !r && !stilRunde()) return '';
  const knopf = (t, k = '') => r ? `<a class="puff sm ${k}" style="margin-top:12px" href="#/stil/${esc(r)}" data-akt="zur-runde" data-r="${esc(r)}">${t}</a>` : '';
  return `<section class="sek" id="skizzenstil"><div class="mono">dein skizzen-stil</div>
    ${s.text ? '' : `<div class="stil-weg">${[['herzen', 'sammeln'], ['beispiele', 'zehn stile'], ['waehlen zuspitzen', 'mischen'], ['gewaehlt', 'dein stil']].map(([z, t], k) => `<span class="${z.split(' ').includes(stand) ? 'jetzt' : ''}">${k + 1} ${t}</span>`).join('')}</div>`}
    ${!s.text && s.richtung ? `<div class="merkmal"><div class="t">Deine Richtung</div><p>${esc(s.richtung)}</p></div>` : ''}
    ${s.text ? `<p class="txt">${esc(s.text)}</p>
      ${(s.bilder || []).length ? `<div class="reihe" style="margin-top:12px">${s.bilder.map(b => bild(b, 'position:relative;width:88px;height:120px;background-size:contain;background-repeat:no-repeat;background-color:#fff;cursor:zoom-in', '', `data-lupe="${esc(b)}"`)).join('')}</div>` : ''}
      ${stilHaende().length ? stilKarten() : ''}
      ${(s.merkmale || []).map(m => `<div class="merkmal"><div class="t">${esc(m.titel)}</div>${m.text ? `<p>${esc(m.text)}</p>` : ''}</div>`).join('')}
      ${stilProben().length ? `<details class="alle-schritte" style="margin-top:18px"><summary class="mono">deine ${stilRunde().bilder.length} beispiele zum nachschauen ▾</summary>${stilProben().slice().reverse().map(probenRaster).join('')}</details>` : ''}
      <div class="mono grau" style="margin-top:14px;line-height:1.6">so zeichnet claude alle deine pieces – bis du sagst, dass du den stil ändern willst</div>
      ${AUFTRAEGE.some(a => a.art === 'skizzen-stil') ? `<div class="mono acc" style="margin-top:12px">✓ dein wunsch ist bei claude</div>` : `<div id="skzStilBox" style="margin-top:12px"><button class="puff sm ghost" data-akt="skzstil-auf">stil ändern →</button></div>`}`
    : stilRunde() ? probenHtml(stilRunde())
    : stand === 'beispiele' ? `<div class="gewaehlt-ok"><b>✓</b><span>Genug gesammelt. Aus allen deinen ${h} ♥ macht Claude 10 komplett eigene Stile – sag „mach alle deine Aufgaben“.<br><button class="puff sm ghost" style="margin-top:8px" data-akt="skz-doch-mehr">doch noch mehr sammeln</button></span></div>`
    : h ? `<p class="txt">${neu ? `Bis jetzt ${h} ♥. ${neu} neue Skizzen warten noch auf dich.` : `Du hast ${h} ♥ gesammelt. Willst du noch mehr sehen, sag zum Beispiel „such mir 20 neue Skizzen“.`} Wenn du keine mehr willst, macht Claude aus allen deinen ♥ 10 komplett eigene Stile.</p>
      <div class="reihe" style="gap:10px;flex-wrap:wrap">${neu ? knopf('zur neuen runde ↓') : ''}<button class="puff sm ${neu ? 'ghost' : ''}" style="margin-top:12px" data-akt="skz-genug">✓ genug – mach meine 10 stile</button></div>`
    : `<p class="txt">Gibt’s noch nicht. Gib in der Skizzen-Runde allen ein ♥, die dir gefallen. Hast du genug gesammelt, macht Claude daraus 10 komplett eigene Stile, und du mischst, bis nur noch einer übrig ist: deiner.</p>${knopf('zur skizzen-runde ↓')}`}
  </section>`;
}

// „Ich“: deine Person und Positionierung – Claude pflegt das in atelier.json unter "ich"
function ichSektion() {
  const ich = D.ich || {};
  const fr = ich.fragen || [];
  const antw = k => IDEEN.filter(i => i.passtZu === 'ich' && i.frage === k && i.frageText === fr[k])[0];
  const fertig = fr.filter((f, k) => antw(k)).length;
  return `<section class="sek" id="ich"><div class="mono">ich · person + positionierung</div>
    ${ich.stand ? `<div class="mono grau" style="margin-top:6px">${esc(ich.stand)}</div>` : ''}
    ${(ich.bilder || []).length ? `<div class="reihe" style="margin-top:12px;flex-wrap:nowrap">${ich.bilder.map((b, k) => bild(b, `position:relative;flex:1;height:200px;border-radius:10px;transform:rotate(${k % 2 ? 3 : -3}deg);cursor:zoom-in`, '', `data-lupe="${esc(b)}"`)).join('')}</div>` : ''}
    ${(ich.punkte || []).map(m => `<div class="merkmal"><div class="t">${esc(m.titel)}</div>${m.text ? `<p>${esc(m.text)}</p>` : ''}</div>`).join('')}
    ${fr.length ? `<div class="mono acc" style="margin-top:18px">fragen an dich · ${fertig} von ${fr.length} beantwortet</div>${fr.map((f, k) => { const a = antw(k);
      return `<div class="frage ${a ? 'ok' : ''}"><b>${a ? '✓' : k + 1}</b><div class="fi"><span>${esc(f)}</span>
        ${a ? `<div class="antwort">„${esc(antwortText(a))}“</div>` : ''}
        <div class="antwortbox" id="ab-${k}"><button class="puff sm ${a ? 'ghost' : ''}" data-akt="frage-auf" data-k="${k}">${a ? 'ändern' : 'antworten'}</button></div></div></div>`; }).join('')}` : ''}
    ${!fr.length && !(ich.punkte || []).length ? `<div class="leer-hinweis">Erzähl Claude im Gespräch, wer du bist und wie du dich positionieren willst – dann stehen hier deine Punkte und die Fragen dazu.</div>` : ''}
  </section>`;
}
// Wem gehören die Fragen auf der aktuellen Seite? (Piece oder „Ich“ auf der Stil-Seite)
function fragenZiel() {
  if (aktuelleRoute === 'stil') return { id: 'ich', fragen: (D.ich || {}).fragen || [] };
  return findePiece(decodeURIComponent(location.hash.split('/')[2] || ''));
}

// Shooting-Auswahl: pro Piece Markierungen (♥/✕) und Anzahl extra Bilder, bis du an Claude schickst
const shootMarks = {}, shootExtra = {};
// ✕ ohne extra Bilder und ohne Wunsch = die Bilder fliegen nur raus (die App blendet sie sofort aus, Claude räumt beim nächsten Mal auf) und das Shooting ist fertig
function shootSicht(p) { const s = p.shooting || {}, weg = new Set(((AUSWAHL.shootRaus || {})[p.id]) || []); return Object.assign({}, s, { bilder: (s.bilder || []).filter(b => !weg.has(b)) }); }
// bestätigt: deine Auswahl in der App (false = wieder aufgemacht), sonst Claudes Vermerk shooting.ok
function shootBestaetigt(p) { const v = (AUSWAHL.shootingOk || {})[p.id]; return v === undefined || v === null ? !!(p.shooting || {}).ok : !!v; }
function shootZusammenfassung(id) {
  const m = shootMarks[id] || {}, z = w => Object.values(m).filter(x => x === w).length, e = shootExtra[id] || 0;
  return `${z('mag')} ♥ · ${z('raus')} raus${z('raus') ? ' (ohne Text fliegen sie nur raus, mit Text macht Claude bessere)' : ''} · ${e} extra`;
}
// Angefangener Text und Bausteine bleiben erhalten, wenn die Seite neu gezeichnet wird (Shooting und Skizzen können gleichzeitig offen sein)
const FORM = {};
const formStand = (art, id) => FORM[art + '|' + id] || { t: '', b: [] };
function formMerken(f) {
  FORM[f.id + '|' + f.dataset.id] = { t: f.querySelector('textarea').value, b: $$('.chip.an[data-b]', f).map(c => c.dataset.b) };
  ({ shootAendern: shootKnopf, skzAendern: skzStand, probenForm: probenStand }[f.id] || (() => {}))(f.dataset.id);
}
// „+ weitere …“ nach dem Bestätigen: dieselbe kleine Maske für Shooting und Skizzen (Anzahl + Beschreibung, auch gesprochen)
const MEHR = {
  shoot: { art: 'shooting-neu', name: 'Shooting-Bilder', kurz: 'Bilder', zahl: 5, bsp: 'noch drei im regen, eins ganz nah an den knöpfen', stand: p => shootSicht(p).bilder },
  skz: { art: 'skizzen-neu', name: 'Skizzen', kurz: 'Skizzen', zahl: 2, bsp: 'noch eine frau im sitzen, eine ganz nah am kragen', stand: p => skizzenSicht(p).map(b => b.bild) }
};
const mehrN = {}, mehrOffen = {};
const mehrKnopf = (was, id, t) => mehrOffen[was + id] ? '' : `<button class="puff sm ghost" data-akt="mehr-auf" data-was="${was}" data-id="${esc(id)}">${t}</button>`;
function mehrFormular(was, id) {
  if (!mehrOffen[was + id]) return '';
  const M = MEHR[was], n = mehrN[was + id] || M.zahl;
  return `<div class="eingabe klein shoot-form wunsch-form" id="mehr-${was}" data-id="${esc(id)}"><div class="mono acc">weitere ${M.name.toLowerCase()} – wie viele?</div>
    <div class="extra-wahl mehr-wahl">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(k => `<button class="${k === n ? 'an' : ''}" data-akt="mehr-n" data-was="${was}" data-id="${esc(id)}" data-n="${k}">${k}</button>`).join('')}</div>
    <div class="mono grau" style="margin-top:14px">wie sollen sie sein?</div>
    <textarea id="mehrText-${was}" rows="3" placeholder="sag's in deinen worten … z. b. „${M.bsp}“">${esc(formStand('mehr-' + was, id).t)}</textarea>
    <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="mehrText-${was}">🎙 sprechen</button>
    <button class="puff sm" data-akt="mehr-speichern" data-was="${was}" data-id="${esc(id)}">an claude schicken</button></div></div>`;
}
const shootOhneWunsch = id => { const f = formStand('shootAendern', id); return !(shootExtra[id] || 0) && !f.b.length && !f.t.trim(); };
const shootLeer = id => !Object.values(shootMarks[id] || {}).includes('raus') && shootOhneWunsch(id);
function shootKnopf(id) { const k = $('.seite:not([hidden]) [data-akt="shoot-aendern-speichern"]'); if (k) k.textContent = shootLeer(id) ? '✓ passt so – fertig' : shootOhneWunsch(id) ? '✕ nur raus – fertig' : 'an claude schicken'; }
document.addEventListener('input', e => { const f = e.target.closest('.wunsch-form'); if (f) formMerken(f); });
function shootFormular(p) {
  const bausteine = ['mehr wie meine shootings', 'piece größer im bild', 'näher ran', 'andere pose', 'anderes licht', 'andere location', 'mehr action', 'ruhiger'];
  const e = shootExtra[p.id] || 0, fs = formStand('shootAendern', p.id);
  return `<div class="eingabe klein shoot-form wunsch-form" id="shootAendern" data-id="${esc(p.id)}"><div class="mono acc">gefallen dir die bilder? passt alles: einfach „passt so“. sonst ✕ markieren, extra bilder wählen oder sagen, was anders sein soll.</div>
    <div class="mono" id="shootZahl" style="margin-top:6px">${esc(shootZusammenfassung(p.id))}</div>
    <div class="mono grau" style="margin-top:14px">extra shooting-bilder dazu</div>
    <div class="extra-wahl">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<button class="${n === e ? 'an' : ''}" data-akt="shoot-extra" data-id="${esc(p.id)}" data-n="${n}">${n}</button>`).join('')}</div>
    <div class="mono grau" style="margin-top:14px">in welche richtung? (nur wenn du willst)</div>
    <div class="chips bausteine">${bausteine.map(b => `<button class="chip ${fs.b.includes(b) ? 'an' : ''}" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
    <textarea id="shootText" rows="3" placeholder="sag's in deinen worten … z. b. „bild 3 gefällt mir, aber im regen und von unten“">${esc(fs.t)}</textarea>
    <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="shootText">🎙 sprechen</button>
    <button class="puff sm" data-akt="shoot-aendern-speichern" data-id="${esc(p.id)}">${shootLeer(p.id) ? '✓ passt so – fertig' : shootOhneWunsch(p.id) ? '✕ nur raus – fertig' : 'an claude schicken'}</button></div></div>`;
}

// Skizzen-Auswahl: wie beim Shooting – ♥/✕, extra Skizzen, Richtung oder „passt so“
const skzMarks = {}, skzExtra = {};
const skzWunsch = id => { const f = formStand('skzAendern', id); return !!(skzExtra[id] || f.b.length || f.t.trim()); };
const skzKnopf = id => skzWunsch(id) ? 'an claude schicken' : Object.values(skzMarks[id] || {}).includes('raus') ? '✕ nur raus – fertig' : '✓ passt so – fertig';
function skzZahl(id) { const m = Object.values(skzMarks[id] || {}), z = w => m.filter(x => x === w).length; return `${z('mag')} ♥ · ${z('raus')} raus${z('raus') ? ' (ohne Text fliegen sie nur raus, mit Text macht Claude bessere)' : ''} · ${skzExtra[id] || 0} extra`; }
function skzStand(id) { const f = $('.seite:not([hidden]) #skzAendern'); if (f) { f.querySelector('#skzZahl').textContent = skzZahl(id); f.querySelector('[data-akt="skz-speichern"]').textContent = skzKnopf(id); } }
function skizzenFormular(p) {
  const bausteine = [...stilBausteine(), 'mehr in farbe', 'mehr frau', 'mehr mann', 'andere pose', 'mehr bewegung', 'von hinten dazu', 'mehr details', 'weniger linien', 'näher am echten teil'];
  const e = skzExtra[p.id] || 0, fs = formStand('skzAendern', p.id);
  return `<div class="eingabe klein shoot-form wunsch-form" id="skzAendern" data-id="${esc(p.id)}"><div class="mono acc">gefallen dir die skizzen? passt alles: einfach „passt so“. sonst ✕ markieren, extra skizzen wählen oder sagen, was anders sein soll.</div>
    <div class="mono" id="skzZahl" style="margin-top:6px">${esc(skzZahl(p.id))}</div>
    <div class="mono grau" style="margin-top:14px">extra skizzen dazu</div>
    <div class="extra-wahl">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<button class="${n === e ? 'an' : ''}" data-akt="skz-extra" data-id="${esc(p.id)}" data-n="${n}">${n}</button>`).join('')}</div>
    <div class="mono grau" style="margin-top:14px">in welche richtung? (nur wenn du willst)</div>
    <div class="chips bausteine">${bausteine.map(b => `<button class="chip ${fs.b.includes(b) ? 'an' : ''}" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
    <textarea id="skzText" rows="3" placeholder="sag's in deinen worten … z. b. „skizze 4 lieber im sitzen“">${esc(fs.t)}</textarea>
    <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="skzText">🎙 sprechen</button>
    <button class="puff sm" data-akt="skz-speichern" data-id="${esc(p.id)}">${skzKnopf(p.id)}</button></div></div>`;
}

// Inspos: alle oder nur deine Herzen; „markieren“ = mehrere antippen und als Idee weiterschicken
let inspoNurHerzen = false, inspoMarkieren = false;
const inspoMarkiert = new Set();
function inspoKachel(b, n, herz) {
  const m = inspoMarkiert.has(b.id);
  return `<div class="tb ${istSkizze(b) ? 'skz' : ''} ${herz.has(b.id) ? 'fav' : ''} ${m ? 'markiert' : ''}" data-insp="${esc(b.id)}" data-bild="${esc(b.bild)}" data-lupe="${esc(b.bild)}" data-lupetext="${esc(b.text || '')}">
    <span class="n">${inspoMarkieren ? (m ? '✓' : '○') : n + 1}</span><button class="h" data-akt="herz" data-id="${esc(b.id)}" aria-label="herz ${n + 1}">${herz.has(b.id) ? '♥' : '♡'}</button></div>`;
}
// Inspo-Runden sind zugeklappt; welche du aufgeklappt hast, bleibt beim Neuzeichnen offen
const inspoOffen = new Set();
document.addEventListener('toggle', e => { const d = e.target; if (!d.matches || !d.matches('details.inspo-runde')) return; d.open ? inspoOffen.add(d.dataset.runde) : inspoOffen.delete(d.dataset.runde); }, true);
const rundeInfo = (liste, h, nix) => `${liste.length} ${istSkizze(liste[0]) ? 'skizzen' : 'inspos'} · ${h} ♥${nix ? ' · keins gefällt dir – verschwindet bei der nächsten Suche' : h ? '' : ' · noch nicht angeschaut'}`;
// Nach einem Herz ziehen Zähler und „dein skizzen-stil“ sofort mit, ohne dass die Seite springt
function herzZahlen(knopf) {
  const oben = knopf.getBoundingClientRect().top; // das angetippte Herz bleibt an seiner Stelle, auch wenn sich darüber etwas ändert
  const alle = D.inspos || [], herz = new Set(HERZEN.herzen || []), d = knopf.closest('details.inspo-runde');
  if (d) {
    const l = alle.filter(i => rundeVon(i) === d.dataset.runde), h = l.filter(i => herz.has(i.id)).length, nix = !h && (HERZEN.keins || []).includes(d.dataset.runde);
    d.querySelector('.runde-info').textContent = rundeInfo(l, h, nix); d.classList.toggle('ungesehen', !h && !nix);
    const neu = d.querySelector('.runde-neu'); if (neu) neu.style.display = h ? 'none' : '';
  }
  const m = $('.seite:not([hidden]) [data-akt="inspo-herzen"]'); if (m) m.textContent = `♥ meine herzen · ${alle.filter(i => herz.has(i.id)).length}`;
  const sek = $('.seite:not([hidden]) #skizzenstil');
  if (knopf.closest('#skizzenstil')) probenStand();
  if (sek && !skizzenStilSteht() && !stilRunde() && alle.some(i => i.id === knopf.dataset.id && istSkizze(i))) {
    sek.outerHTML = skizzenStilSektion();
  }
  if (knopf.isConnected) window.scrollBy(0, knopf.getBoundingClientRect().top - oben);
}
function inspoTage() {
  const alle = D.inspos || []; if (!alle.length) return '';
  const herz = new Set(HERZEN.herzen || []);
  const leiste = `<div class="inspo-leiste" id="inspos">
    <button class="puff sm ${inspoNurHerzen ? '' : 'ghost'}" data-akt="inspo-herzen">♥ meine herzen · ${alle.filter(i => herz.has(i.id)).length}</button>
    <button class="puff sm ${inspoMarkieren ? '' : 'ghost'}" data-akt="inspo-markieren">${inspoMarkieren ? '✕ markieren beenden' : '☐ markieren → zu ideen'}</button></div>
    ${inspoMarkieren ? `<div class="inspo-senden"><span class="mono">${inspoMarkiert.size} markiert · bild antippen = markieren</span><button class="puff sm" data-akt="inspo-zu-ideen" ${inspoMarkiert.size ? '' : 'disabled'}>→ als idee speichern</button></div>` : ''}`;
  if (inspoNurHerzen) {
    const liste = alle.filter(i => herz.has(i.id)).sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
    return `<section class="sek" id="neu">${leiste}<div class="mono" style="margin-top:14px">deine herzen · ${liste.length} ♥ · alle tage</div>
      ${liste.length ? [liste.filter(i => !istSkizze(i)), liste.filter(istSkizze)].map((l, k) => l.length ? `${k ? `<div class="mono acc skz-art">skizzen · ${l.length}</div>` : ''}<div class="test">${l.map((b, n) => inspoKachel(b, n, herz)).join('')}</div>` : '').join('') : `<div class="leer-hinweis">Noch keine Herzen. Tipp bei Inspos aufs ♡.</div>`}</section>`;
  }
  // Runden: neueste oben, mit Datum drüber
  const gruppen = [...new Set(alle.map(rundeVon))].map(r => ({ r, liste: alle.filter(i => rundeVon(i) === r).sort((a, b) => String(a.id).localeCompare(String(b.id))) }));
  gruppen.sort((a, b) => String(b.liste[b.liste.length - 1].id).localeCompare(String(a.liste[a.liste.length - 1].id))); // neueste oben
  const tagVon = g => String(g.liste[0].datum).slice(0, 10);
  const tagLabel = t => `${t.slice(8, 10)}.${t.slice(5, 7)}.`;
  const keins = new Set(HERZEN.keins || []);
  const ersteMode = gruppen.findIndex(g => !istSkizze(g.liste[0]));
  const kacheln = l => `<div class="test">${l.map(x => inspoKachel(x.b, x.n, herz)).join('')}</div>`;
  // Skizzen-Runden zeigen Zeichen-Arten: nach Art sortiert, ganze Bilder statt Ausschnitt
  const SKZ_ART = { teil: 'nur das teil', model: 'am model', du: 'von dir geschickt' };
  const skzKacheln = l => [...new Set([...Object.keys(SKZ_ART), ...l.map(y => y.b.gruppe || 'model')])].map(a => { const x = l.filter(y => (y.b.gruppe || 'model') === a); return x.length ? `<div class="mono acc skz-art">${esc(SKZ_ART[a] || a)} · ${x.length}</div>${kacheln(x)}` : ''; }).join('');
  return leiste + gruppen.map((g, k) => { const liste = g.liste, t = tagVon(g), h = liste.filter(i => herz.has(i.id)).length, nix = !h && keins.has(g.r), skz = istSkizze(liste[0]);
    const amTag = gruppen.filter(x => tagVon(x) === t && istSkizze(x.liste[0]) === skz), nr = amTag.length - amTag.indexOf(g);
    return `<details class="sek inspo-runde ${h || nix ? '' : 'ungesehen'} ${nix ? 'keins' : ''}" ${k === 0 ? 'id="neu"' : ''} data-runde="${esc(g.r)}" ${inspoOffen.has(g.r) ? 'open' : ''}><summary>
      <div class="runde-kopf"><span class="runde-datum ${skz ? 'lang' : ''}">${tagLabel(t)}${skz ? ` · skizzen${amTag.length > 1 ? ' ' + nr : ''}` : amTag.length > 1 ? ` · runde ${nr}` : ''}</span>${h || nix ? '' : '<span class="runde-neu">neu</span>'}<span class="runde-pfeil">▾</span></div>
      <div class="runde-info">${rundeInfo(liste, h, nix)}</div></summary>
      ${skz ? `<p class="txt">Hier geht’s nur um die Art zu zeichnen, nicht um die Klamotte. Gib allen ein ♥, die dir gefallen. Wenn du keine mehr willst, macht Claude aus allen deinen ♥ 10 komplett eigene Stile. Bild antippen = groß ansehen.</p>` : k === ersteMode ? `<p class="txt">Von Claude – crazy, aber tragbar. Herz = mehr davon. Ungelikte verschwinden bei der nächsten Runde (wenn du hier mindestens eins gelikt hast – oder „keins gefällt mir“ gedrückt hast).</p>` : ''}
      ${(skz ? skzKacheln : kacheln)(liste.map((b, n) => ({ b, n })))}
      ${h ? '' : `<div class="runde-keins"><button class="puff sm ${nix ? '' : 'ghost'}" data-akt="inspo-keins" data-r="${esc(g.r)}">${nix ? '↺ doch nicht – zurücknehmen' : '✕ keins gefällt mir'}</button></div>`}</details>`; }).join('');
}

function setup() {
  setzeFarbe('#FF6A13');
  const c = Q.cfg || {};
  return `${drip(0)}
  <div class="top"><span class="mono">einrichten</span><span class="mono">privat</span></div>
  <div class="syne mega kopf">ATE<br><span class="out">LIER</span></div>
  <p class="txt" style="margin-top:22px">Einmal verbinden. Die Inhalte liegen in deinem privaten Repo – nur wer den Schlüssel hat, sieht sie. Der Schlüssel bleibt auf diesem Gerät.</p>
  <label class="feld"><span class="mono acc">github-name</span><input id="fOwner" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(c.owner || '')}"></label>
  <label class="feld"><span class="mono acc">privates repo</span><input id="fRepo" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(c.repo || 'atelier-daten')}"></label>
  <label class="feld"><span class="mono acc">schlüssel (token)</span><input id="fToken" type="password" autocomplete="off" placeholder="${c.token ? '•••••• gespeichert' : 'github_pat_…'}"></label>
  <div class="reihe" style="margin-top:20px"><button class="puff" data-akt="verbinden">verbinden</button>${c.token ? '<button class="puff sm ghost" data-akt="trennen">trennen</button>' : ''}</div>
  <div class="naechster" style="margin-top:34px"><div class="mono acc">look · app-version 38</div>
    <div class="thema">${Object.entries(THEMEN).map(([k, n]) => `<button class="puff sm ${thema() === k ? '' : 'ghost'}" data-akt="thema" data-t="${k}">${n}</button>`).join('')}</div></div>
  <div class="naechster" style="margin-top:24px"><div class="mono acc">als app aufs iphone</div>
    <p class="txt">In Safari: Teilen-Symbol → „Zum Home-Bildschirm“. Dann startet Atelier im Vollbild mit eigenem Icon.</p></div>`;
}

/* ---------- Router ---------- */
const ROUTEN = { '': start, piece, archiv, ideen, stil, setup };
let aktuelleRoute = '';
// Runde auf der Stil-Seite aufklappen und dorthin springen
function zurRunde(r) { if (r === 'skizzenstil') { const s = $('.seite:not([hidden]) #skizzenstil'); if (s) s.scrollIntoView({ block: 'start' }); return; }
  const d = $$('.seite:not([hidden]) details.inspo-runde').find(x => x.dataset.runde === r); if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); } }
/* Seiten bleiben nach dem ersten Aufbau im Hintergrund liegen (wie Tabs einer echten App):
   Wechsel ist sofort da, Bilder müssen nicht neu dekodiert werden. Nach Änderungen an den
   Daten werden sie neu gebaut. Pro Seitentyp eine Seite (eine Piece-Seite zur Zeit). */
const SEITEN = new Map();
let sichtbar = null;
function seitenVeraltet() {
  for (const [k, s] of SEITEN) { if (s === sichtbar) s.alt = true; else { s.el.remove(); SEITEN.delete(k); } }
}
async function zeige() {
  const [name, arg, ab] = location.hash.replace(/^#\/?/, '').split('/');
  if (!Q.cfg && !DEMO && name !== 'setup') { location.hash = '#/setup'; return; }
  const fn = ROUTEN[name] || start;
  aktuelleRoute = name || 'start';
  const schluessel = aktuelleRoute, wert = arg ? decodeURIComponent(arg) : undefined;
  if (sichtbar) sichtbar.scroll = window.scrollY;
  $$('#app > :not(.seite)').forEach(e => e.remove());
  let s = SEITEN.get(schluessel);
  const neu = !s || s.alt || s.arg !== wert || zeige.halten;
  if (!s) { s = { el: document.createElement('div') }; s.el.className = 'seite'; app.appendChild(s.el); SEITEN.set(schluessel, s); }
  for (const x of SEITEN.values()) x.el.hidden = x !== s;
  sichtbar = s;
  if (neu) {
    s.el.innerHTML = fn(wert); s.arg = wert; s.alt = false; s.farbe = FARBE_JETZT;
    if (!zeige.halten) s.scroll = 0;
    fuelleBilder(s.el);
  } else setzeFarbe(...s.farbe);
  $('#nav').hidden = name === 'setup';
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === (name === 'piece' ? 'start' : aktuelleRoute)));
  window.scrollTo(0, s.scroll || 0);
  if (neu && name === 'stil' && wert && !zeige.halten) zurRunde(wert);
  if (name === 'piece' && ab && !zeige.halten) { const z = $$('.schritt-sek', s.el).find(x => x.id === ab); if (z) { z.open = true; z.scrollIntoView({ block: 'start' }); } }
  zeige.halten = false;
}
window.addEventListener('hashchange', zeige);
// Körnung einmal als kleines Bild berechnen statt als SVG-Filter (spart Rechenzeit beim Scrollen)
(function koernung() {
  try {
    const n = 128, c = document.createElement('canvas'); c.width = c.height = n;
    const x = c.getContext('2d'), d = x.createImageData(n, n);
    for (let k = 0; k < d.data.length; k += 4) { const v = Math.random() * 255 | 0; d.data[k] = d.data[k + 1] = d.data[k + 2] = v; d.data[k + 3] = 255; }
    x.putImageData(d, 0, 0);
    $('.grain').style.backgroundImage = `url(${c.toDataURL('image/png')})`;
  } catch (e) {}
})();
// Tabs reagieren schon beim Antippen, nicht erst beim Loslassen
$('#nav').addEventListener('pointerdown', e => {
  const a = e.target.closest('a[href]'); if (!a || e.button > 0) return;
  if (location.hash !== a.getAttribute('href')) location.hash = a.getAttribute('href');
});

/* ---------- Aktionen ---------- */
app.addEventListener('input', e => {
  if (e.target.id === 'ideeText') ideeEntwurf.text = e.target.value;
  if (e.target.classList.contains('waehler-suche')) {
    const w = e.target.closest('.waehler');
    w.querySelector('.waehler-liste').innerHTML = waehlerListe(e.target.value, w.dataset.aus);
    return;
  }
  if (e.target.id === 'ideeSuche') {
    const q = e.target.value.trim().toLowerCase(); let n = 0;
    $$('.seite:not([hidden]) #ideenListe .ik').forEach(el => { const zeigen = q ? el.textContent.toLowerCase().includes(q) : !!el.dataset.lose; el.hidden = !zeigen; if (zeigen) n++; });
    const leer = $('.seite:not([hidden]) #ideenLeer'); if (leer) { leer.hidden = n > 0; if (q) leer.textContent = 'Nichts gefunden.'; }
  }
});
app.addEventListener('change', async e => {
  if (e.target.id === 'passtZu') ideeEntwurf.passtZu = e.target.value;
  if (e.target.classList.contains('zuordnen') && e.target.value) {
    const i = IDEEN.find(x => x._pfad === e.target.dataset.p); if (!i) return;
    const neu = Object.assign({}, i, { passtZu: e.target.value }); delete neu._pfad;
    e.target.disabled = true;
    try { await schreibe(i._pfad, JSON.stringify(neu, null, 2), 'Atelier-App: Idee zugeordnet'); i.passtZu = e.target.value; toast('zugeordnet ✦'); zeige.halten = true; zeige(); }
    catch (err) { e.target.disabled = false; toast('Hat nicht geklappt: ' + err.message, 5000); }
  }
});

document.addEventListener('click', async e => {
  // Varianten-Bild antippen = groß ansehen (der Text darunter wählt die Variante)
  const vbild = e.target.closest('.var [data-lupe]');
  if (vbild && Q.tree[vbild.dataset.lupe]) { lupe(vbild.dataset.lupe, vbild.dataset.lupetext); return; }
  // Inspos markieren: Bild antippen = markieren statt groß ansehen
  const ik = inspoMarkieren && !e.target.closest('[data-akt]') && e.target.closest('[data-insp]');
  if (ik) {
    const id = ik.dataset.insp; inspoMarkiert.has(id) ? inspoMarkiert.delete(id) : inspoMarkiert.add(id);
    ik.classList.toggle('markiert', inspoMarkiert.has(id)); ik.querySelector('.n').textContent = inspoMarkiert.has(id) ? '✓' : '○';
    const z = $('.seite:not([hidden]) .inspo-senden'); if (z) { z.querySelector('.mono').textContent = `${inspoMarkiert.size} markiert · bild antippen = markieren`; z.querySelector('button').disabled = !inspoMarkiert.size; }
    return;
  }
  const knopf = e.target.closest('[data-akt]');
  if (!knopf) {
    const l = e.target.closest('[data-lupe]'); if (l && (l.dataset.voll || Q.tree[l.dataset.lupe])) lupe(l.dataset.lupe, l.dataset.lupetext);
    return;
  }
  const akt = knopf.dataset.akt;
  try {
    if (akt === 'neu-laden') { toast('lädt …'); await ladeAlles(); zeige(); toast('aktuell'); }
    else if (akt === 'sichern-auf') { e.preventDefault(); sichernAuf(knopf.dataset.art, knopf.dataset.id); }
    else if (akt === 'filter') { archivFilter = knopf.dataset.f; zeige(); }
    else if (akt === 'thema') { LS.set('thema', knopf.dataset.t); seitenVeraltet(); zeige.halten = true; zeige(); toast('Look: ' + THEMEN[knopf.dataset.t]); }
    else if (akt === 'idee-zu') { ideeEntwurf.passtZu = knopf.dataset.id; }
    else if (akt === 'waehler-auf') {
      const w = knopf.closest('.waehler'), feld = w.querySelector('.waehler-feld');
      feld.hidden = !feld.hidden;
      if (!feld.hidden) { w.querySelector('.waehler-liste').innerHTML = waehlerListe('', w.dataset.aus); w.querySelector('.waehler-suche').focus(); }
    }
    else if (akt === 'waehler-weg') {
      const w = knopf.closest('.waehler');
      if (w.dataset.ziel === 'neu') { ideeEntwurf.passtZu = ''; w.outerHTML = waehlerHtml('neu', '', '', '+ passt zu …'); }
    }
    else if (akt === 'waehler-wahl') {
      const w = knopf.closest('.waehler'), id = knopf.dataset.id; merkeZuletzt(id);
      if (w.dataset.ziel === 'neu') { ideeEntwurf.passtZu = id; w.outerHTML = waehlerHtml('neu', id, '', '+ passt zu …'); return; }
      const i = IDEEN.find(x => x._pfad === w.dataset.ziel); if (!i) return;
      const neu = Object.assign({}, i, { passtZu: id }); delete neu._pfad;
      knopf.disabled = true;
      try { await schreibe(i._pfad, JSON.stringify(neu, null, 2), 'Atelier-App: Idee zugeordnet'); i.passtZu = id; toast('zugeordnet ✦'); zeige.halten = true; zeige(); }
      catch (err) { knopf.disabled = false; toast('Hat nicht geklappt: ' + err.message, 5000); }
    }
    else if (akt === 'sprechen') sprechen(knopf);
    else if (akt === 'idee-bild') {
      const f = await waehleBild(); if (!f) return;
      ideeEntwurf.bild = await verkleinere(f); ideeEntwurf.bildUrl = URL.createObjectURL(ideeEntwurf.bild); zeige.halten = true; zeige();
    }
    else if (akt === 'bild-weg') { ideeEntwurf.bild = null; ideeEntwurf.bildUrl = null; zeige.halten = true; zeige(); }
    else if (akt === 'idee-app') { const f = $('#ideeText'); if (f) ideeEntwurf.text = f.value; ideeEntwurf.app = !ideeEntwurf.app; if (ideeEntwurf.app) ideeEntwurf.passtZu = ''; zeige.halten = true; zeige(); }
    else if (akt === 'idee-speichern') await ideeSpeichern(knopf);
    else if (akt === 'zum-piece') {
      const i = IDEEN.find(x => x._pfad === knopf.dataset.p); if (!i) return;
      const neu = Object.assign({}, i, { zumPiece: true, zumPieceAm: new Date().toISOString() }); delete neu._pfad;
      knopf.disabled = true; await schreibe(i._pfad, JSON.stringify(neu, null, 2), 'Atelier-App: Idee wird Piece');
      i.zumPiece = true; toast('Ist jetzt ein Piece (Status: Idee)'); zeige.halten = true; zeige();
    }
    else if (akt === 'idee-loeschen') {
      if (knopf.dataset.sicher !== '1') { knopf.dataset.sicher = '1'; knopf.textContent = 'wirklich?'; setTimeout(() => { knopf.dataset.sicher = ''; knopf.textContent = 'löschen'; }, 3000); return; }
      const i = IDEEN.find(x => x._pfad === knopf.dataset.p); if (!i) return;
      await loesche(i._pfad); if (i.bild && /^uploads\//.test(i.bild)) await loesche(i.bild).catch(() => {});
      IDEEN = IDEEN.filter(x => x !== i); toast('gelöscht'); zeige.halten = true; zeige();
    }
    else if (akt === 'fav') {
      e.stopPropagation();
      const nr = Number(knopf.dataset.nr); const s = new Set(GESCHMACK.favoriten || []);
      s.has(nr) ? s.delete(nr) : s.add(nr);
      GESCHMACK = { favoriten: [...s].sort((a, b) => a - b), geaendert: new Date().toISOString() };
      const tb = knopf.closest('.tb'); tb.classList.toggle('fav', s.has(nr)); knopf.textContent = s.has(nr) ? '♥' : '♡';
      $$('.sek .mono').forEach(m => { if (m.textContent.startsWith('geschmackstest')) m.textContent = `geschmackstest · ${s.size} ♥`; });
      clearTimeout(knopf._t); favSpeichern();
    }
    else if (akt === 'herz') {
      e.stopPropagation();
      const id = knopf.dataset.id; const s = new Set(HERZEN.herzen || []);
      s.has(id) ? s.delete(id) : s.add(id);
      HERZEN = Object.assign({}, HERZEN, { herzen: [...s].sort(), geaendert: new Date().toISOString() });
      knopf.closest('.tb').classList.toggle('fav', s.has(id)); knopf.textContent = s.has(id) ? '♥' : '♡'; herzZahlen(knopf);
      spaeter('herzen', () => schreibe('stil/inspo-herzen.json', JSON.stringify(HERZEN, null, 2), 'Atelier-App: Inspo-Herzen'));
    }
    else if (akt === 'hook' || akt === 'variante') {
      const art = akt === 'hook' ? 'hooks' : 'varianten', id = knopf.dataset.id;
      const wert = akt === 'hook' ? Number(knopf.dataset.k) : knopf.dataset.k;
      let meldung;
      if (akt === 'hook') {
        if (AUSWAHL.hooks[id] === wert) { delete AUSWAHL.hooks[id]; meldung = 'Auswahl aufgehoben'; } else { AUSWAHL.hooks[id] = wert; meldung = 'Hook gewählt'; }
      } else {
        // Varianten: mehrere möglich – antippen nimmt dazu oder wieder weg
        const p = findePiece(id), alt = p ? gewListe(p) : [];
        const neu = alt.includes(wert) ? alt.filter(k => k !== wert) : [...alt, wert].sort();
        if (neu.length) AUSWAHL.varianten[id] = neu; else delete AUSWAHL.varianten[id];
        meldung = !neu.length ? 'Auswahl aufgehoben' : alt.includes(wert) ? 'Variante ' + wert + ' abgewählt' : (neu.length > 1 ? 'Varianten ' + neu.join(' + ') + ' gewählt' : 'Variante ' + wert + ' gewählt');
      }
      AUSWAHL.geaendert = new Date().toISOString();
      zeige.halten = true; zeige();
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl'));
      toast(meldung);
    }
    else if (akt === 'gefilmt') {
      const id = knopf.dataset.id;
      if (AUSWAHL.gefilmt[id]) delete AUSWAHL.gefilmt[id]; else AUSWAHL.gefilmt[id] = new Date().toISOString();
      AUSWAHL.geaendert = new Date().toISOString(); zeige.halten = true; zeige();
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl'));
      toast(AUSWAHL.gefilmt[id] ? 'Abgehakt – Piece abgeschlossen ✦' : 'Haken entfernt – Piece wieder offen');
    }
    else if (akt === 'name-auf') {
      const p = findePiece(knopf.dataset.id); if (!p) return;
      $('.seite:not([hidden]) #nameBox').innerHTML = `<div class="eingabe klein"><input id="nameNeu" class="suche" style="margin:0" value="${esc(p.name)}" maxlength="40">
        <div class="reihe" style="justify-content:flex-end;margin-top:8px">${AUSWAHL.namen[p.id] ? `<button class="puff sm ghost" data-akt="name-zurueck" data-id="${esc(p.id)}">zurücksetzen</button>` : ''}<button class="puff sm" data-akt="name-speichern" data-id="${esc(p.id)}">speichern</button></div></div>`;
      const f = $('#nameNeu'); f.focus(); f.select();
    }
    else if (akt === 'name-speichern' || akt === 'name-zurueck') {
      const id = knopf.dataset.id; const t = akt === 'name-zurueck' ? '' : ($('#nameNeu').value || '').trim();
      if (t) AUSWAHL.namen[id] = t; else delete AUSWAHL.namen[id];
      AUSWAHL.geaendert = new Date().toISOString(); seitenVeraltet(); zeige.halten = true; zeige();
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Name'));
      toast(t ? 'Name gespeichert ✦' : 'Name zurückgesetzt');
    }
    else if (akt === 'keine-auf') {
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const vs = (p.varianten || []).map(v => v.kurz);
      const bausteine = ['puffiger', 'weniger puffy', 'verrückter', 'schlichter', 'andere farbe', 'anderes material', 'mehr details', 'weniger details', ...vs.map(k => 'mehr wie ' + k)];
      $('.seite:not([hidden]) #keineBox').innerHTML = `<div class="eingabe klein"><div class="mono acc">in welche richtung soll's gehen?</div>
        <div class="mono grau" style="margin-top:4px">claude macht neue varianten und stellt dir dazu ein paar nachfragen – so kommt ihr näher an das, was du willst</div>
        <div class="chips bausteine">${bausteine.map(b => `<button class="chip" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <textarea id="keineText" rows="3" placeholder="sag's in deinen worten … z. b. „wie B, aber in rot und noch aufgeblasener“"></textarea>
        <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="keineText">🎙 sprechen</button>
        <button class="puff sm" data-akt="keine-speichern" data-id="${esc(p.id)}">neue varianten anfordern</button></div></div>`;
    }
    else if (akt === 'baustein') { knopf.classList.toggle('an'); const f = knopf.closest('.wunsch-form'); if (f) formMerken(f); }
    else if (akt === 'zur-runde') { if (location.hash === '#/stil/' + knopf.dataset.r) { e.preventDefault(); zurRunde(knopf.dataset.r); } }
    else if (akt === 'skz-mark') {
      e.stopPropagation();
      const id = knopf.dataset.id, m = skzMarks[id] || (skzMarks[id] = {}), k = knopf.dataset.k;
      m[k] = m[k] === knopf.dataset.m ? undefined : knopf.dataset.m;
      const kachel = knopf.closest('.sr'); kachel.classList.remove('mag', 'raus'); if (m[k]) kachel.classList.add(m[k]);
      kachel.querySelectorAll('button').forEach(b => b.classList.toggle('an', b.dataset.m === m[k]));
      skzStand(id);
    }
    else if (akt === 'skz-extra') {
      skzExtra[knopf.dataset.id] = Number(knopf.dataset.n);
      $$('button', knopf.closest('.extra-wahl')).forEach(b => b.classList.toggle('an', b === knopf));
      skzStand(knopf.dataset.id);
    }
    else if (akt === 'skz-wieder-auf') {
      AUSWAHL.skizzenOk = Object.assign({}, AUSWAHL.skizzenOk, { [knopf.dataset.id]: false });
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl'));
      zeige.halten = true; zeige();
    }
    else if (akt === 'skz-speichern') {
      stoppeSprechen();
      const p = findePiece(knopf.dataset.id); if (!p) return;
      formMerken(knopf.closest('.wunsch-form'));
      const f = formStand('skzAendern', p.id), bs = f.b, t = f.t.trim(), extra = skzExtra[p.id] || 0, bilder = skizzenSicht(p), m = skzMarks[p.id] || {};
      const liste = w => Object.keys(m).filter(k => m[k] === w).map(Number).sort((x, y) => x - y), mag = liste('mag'), raus = liste('raus');
      const fertig = () => { delete skzMarks[p.id]; delete skzExtra[p.id]; delete FORM['skzAendern|' + p.id]; };
      if (!bs.length && !t && !extra) {
        // nichts Neues gewünscht: markierte fliegen nur raus, die Skizzen stehen
        AUSWAHL.skizzenOk = Object.assign({}, AUSWAHL.skizzenOk, { [p.id]: new Date().toISOString() });
        if (raus.length) { const sr = AUSWAHL.skizzenRaus = Object.assign({}, AUSWAHL.skizzenRaus); sr[p.id] = [...new Set([...(sr[p.id] || []), ...raus.map(n => (bilder[n - 1] || {}).bild).filter(Boolean)])]; }
        fertig(); spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Skizzen bestätigt'));
        toast(raus.length ? `${raus.length === 1 ? '1 Skizze' : raus.length + ' Skizzen'} raus – der Rest steht ✓` : 'Skizzen stehen ✓'); zeige.halten = true; zeige(); return;
      }
      const id = neueId();
      const teile = [raus.length ? `raus: Skizze ${raus.join(', ')}` : '', mag.length ? `gefällt: Skizze ${mag.join(', ')}` : '', extra ? `${extra} extra` : '', bs.join(', '), t].filter(Boolean);
      const a = { id, art: 'skizzen-neu', piece: p.id, raus, gefaellt: mag, extra, bilderStand: bilder.map(b => b.bild), bausteine: bs, text: `Skizzen für ${p.name}: ${teile.join(' – ')}`, wunsch: t, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Änderungswunsch Skizzen');
      if (skizzenBestaetigt(p)) { AUSWAHL.skizzenOk = Object.assign({}, AUSWAHL.skizzenOk, { [p.id]: false }); spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl')); }
      fertig(); AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – Claude zeichnet beim nächsten „mach alle deine Aufgaben“ ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'mix-art' || akt === 'mix-nr') {
      const r = stilRunde(); if (!r) return;
      if (akt === 'mix-art') mixOffen = mixOffen === knopf.dataset.a ? '' : knopf.dataset.a;
      else { const m = mixVon(r), l = m[mixOffen] || [], k = +knopf.dataset.n; m[mixOffen] = l.includes(k) ? l.filter(x => x !== k) : [...l, k].sort((a, b) => a - b); }
      $('.seite:not([hidden]) #probenMix').innerHTML = mixHtml(r); probenStand();
    }
    else if (akt === 'skz-genug' || akt === 'skz-doch-mehr') {
      if (akt === 'skz-genug') AUSWAHL.skizzenGenug = { runde: skizzenRunde(), datum: new Date().toISOString() }; else delete AUSWAHL.skizzenGenug;
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Skizzen gesammelt'));
      toast(akt === 'skz-genug' ? 'Genug gesammelt – daraus werden 10 eigene Stile ✦' : 'Okay – es wird weiter gesammelt'); seitenVeraltet(); zeige.halten = true; zeige();
    }
    else if (akt === 'proben-speichern') {
      stoppeSprechen();
      const r = stilRunde(); if (!r) return;
      formMerken(knopf.closest('.wunsch-form'));
      const fs = formStand('probenForm', r.nr), t = fs.t.trim(), h = probenHerzen(r), nummern = h.map(b => r.bilder.indexOf(b) + 1), mx = mixText(r);
      if (!h.length && !t && !fs.b.length && !mx) { toast('Gib erst ein ♥ – oder sag, was anders sein soll'); return; }
      const k = $('.seite:not([hidden]) [data-akt="proben-speichern"]'), id = neueId();
      const a = { id, art: 'skizzen-stil', runde: r.nr, gefaellt: h.map(b => b.id), nummern, mix: Object.fromEntries(Object.entries(mixVon(r)).filter(x => x[1].length)), bausteine: fs.b, wunsch: t, text: `Skizzen-Stil, Runde ${r.nr}: ${[h.length ? `gefällt Beispiel ${nummern.join(', ')}` : mx ? '' : 'keins passt', mx, fs.b.join(', '), t].filter(Boolean).join(' – ')}`, datum: new Date().toISOString() };
      k.disabled = true; k.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Skizzen-Stil zuspitzen');
      delete FORM['probenForm|' + r.nr]; delete probenMix[r.nr]; mixOffen = ''; AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – die nächste, engere Runde kommt beim nächsten „mach alle deine Aufgaben“ ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'stil-fertig' || akt === 'stil-doch-nicht') {
      stoppeSprechen();
      const r = stilRunde(), b = r && probenHerzen(r)[0], fs = r ? formStand('probenForm', r.nr) : { b: [], t: '' };
      if (akt === 'stil-fertig') { if (!b) return; AUSWAHL.skizzenStil = { id: b.id, runde: r.nr, wunsch: [mixText(r), fs.b.join(', '), fs.t.trim()].filter(Boolean).join(' – '), datum: new Date().toISOString() }; } else delete AUSWAHL.skizzenStil;
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Skizzen-Stil gewählt'));
      toast(akt === 'stil-fertig' ? 'Das ist dein Stil ✦' : 'Okay – du kannst weiter wählen'); seitenVeraltet(); zeige.halten = true; zeige();
    }
    else if (akt === 'skzstil-auf') {
      const bausteine = [...stilBausteine(), 'mehr abstrakt', 'mehr normal', 'lockerer', 'sauberer', 'dickere linien', 'feinere linien', 'mehr farbe', 'nur schwarz-weiß', 'mehr kritzeleien', 'neue skizzen-runde suchen'];
      $('.seite:not([hidden]) #skzStilBox').innerHTML = `<div class="eingabe klein"><div class="mono acc">wie soll dein skizzen-stil werden?</div>
        <div class="chips bausteine">${bausteine.map(b => `<button class="chip" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <textarea id="skzStilText" rows="3" placeholder="sag's in deinen worten …"></textarea>
        <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="skzStilText">🎙 sprechen</button>
        <button class="puff sm" data-akt="skzstil-speichern">an claude schicken</button></div></div>`;
    }
    else if (akt === 'skzstil-speichern') {
      stoppeSprechen();
      const bs = $$('.seite:not([hidden]) #skzStilBox .chip.an').map(b => b.dataset.b), t = ($('#skzStilText').value || '').trim();
      if (!bs.length && !t) { toast('Tipp einen Baustein an oder sag kurz, wie er werden soll'); return; }
      const id = neueId(), a = { id, art: 'skizzen-stil', bausteine: bs, wunsch: t, stilStand: (D.skizzenStil || {}).text || '', text: `Skizzen-Stil ändern: ${[bs.join(', '), t].filter(Boolean).join(' – ')}`, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Skizzen-Stil ändern');
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – Claude ändert deinen Stil beim nächsten „mach alle deine Aufgaben“ ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'shoot-wieder-auf') {
      AUSWAHL.shootingOk = Object.assign({}, AUSWAHL.shootingOk, { [knopf.dataset.id]: false });
      spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl'));
      zeige.halten = true; zeige();
    }
    else if (akt === 'mehr-auf') {
      const w = knopf.dataset.was, id = knopf.dataset.id; mehrOffen[w + id] = true;
      knopf.closest('.gewaehlt-ok').insertAdjacentHTML('afterend', mehrFormular(w, id)); knopf.hidden = true;
    }
    else if (akt === 'mehr-n') {
      mehrN[knopf.dataset.was + knopf.dataset.id] = Number(knopf.dataset.n);
      $$('.mehr-wahl button', knopf.closest('.wunsch-form')).forEach(b => b.classList.toggle('an', b === knopf));
    }
    else if (akt === 'mehr-speichern') {
      stoppeSprechen();
      const w = knopf.dataset.was, M = MEHR[w], p = findePiece(knopf.dataset.id); if (!p || !M) return;
      formMerken(knopf.closest('.wunsch-form'));
      const t = formStand('mehr-' + w, p.id).t.trim(), extra = mehrN[w + p.id] || M.zahl;
      if (!t) { toast(`Sag kurz, wie die ${M.kurz} sein sollen`); return; }
      const id = neueId();
      const a = { id, art: M.art, mehr: true, piece: p.id, raus: [], gefaellt: [], extra, bilderStand: M.stand(p), bausteine: [], text: `Weitere ${M.name} für ${p.name}: ${extra} extra – ${t}`, wunsch: t, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), `Atelier-App: weitere ${M.name}`);
      delete mehrN[w + p.id]; delete mehrOffen[w + p.id]; delete FORM['mehr-' + w + '|' + p.id];
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – Claude macht sie beim nächsten „mach alle deine Aufgaben“ ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'shoot-mark') {
      e.stopPropagation();
      const m = shootMarks[knopf.dataset.id] || (shootMarks[knopf.dataset.id] = {}); const k = knopf.dataset.k;
      m[k] = m[k] === knopf.dataset.m ? undefined : knopf.dataset.m;
      const kachel = knopf.closest('.sr'); kachel.classList.remove('mag', 'raus'); if (m[k]) kachel.classList.add(m[k]);
      kachel.querySelectorAll('button').forEach(b => b.classList.toggle('an', b.dataset.m === m[k]));
      const z = $('.seite:not([hidden]) #shootZahl'); if (z) z.textContent = shootZusammenfassung(knopf.dataset.id);
      shootKnopf(knopf.dataset.id);
    }
    else if (akt === 'shoot-extra') {
      shootExtra[knopf.dataset.id] = Number(knopf.dataset.n);
      $$('button', knopf.closest('.extra-wahl')).forEach(b => b.classList.toggle('an', b === knopf));
      const z = $('.seite:not([hidden]) #shootZahl'); if (z) z.textContent = shootZusammenfassung(knopf.dataset.id);
      shootKnopf(knopf.dataset.id);
    }
    else if (akt === 'shoot-aendern-auf') {
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const bausteine = ['anderes licht', 'andere location', 'mehr action', 'ruhiger', 'piece größer im bild', 'näher ran', 'andere pose', 'mehr wie meine shootings'];
      $('.seite:not([hidden]) #shootAendern').innerHTML = `<div class="eingabe klein"><div class="mono acc">was soll anders sein?</div>
        <div class="chips bausteine">${bausteine.map(b => `<button class="chip" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <textarea id="shootText" rows="3" placeholder="sag's in deinen worten … z. b. „bild 3 gefällt mir, aber im regen und von unten fotografiert“"></textarea>
        <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="shootText">🎙 sprechen</button>
        <button class="puff sm" data-akt="shoot-aendern-speichern" data-id="${esc(p.id)}">an claude schicken</button></div></div>`;
    }
    else if (akt === 'shoot-aendern-speichern') {
      stoppeSprechen();
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const bs = $$('.seite:not([hidden]) #shootAendern .chip.an').map(b => b.dataset.b);
      const t = ($('#shootText').value || '').trim();
      const m = shootMarks[p.id] || {}, bilder = shootSicht(p).bilder;
      const liste = w => Object.keys(m).filter(k => m[k] === w).map(Number).sort((x, y) => x - y);
      const mag = liste('mag'), raus = liste('raus'), extra = shootExtra[p.id] || 0;
      if (!bs.length && !t && !extra) {
        // nichts Neues gewünscht: markierte fliegen nur raus, Shooting ist fertig
        AUSWAHL.shootingOk = Object.assign({}, AUSWAHL.shootingOk, { [p.id]: new Date().toISOString() });
        if (raus.length) { const sr = AUSWAHL.shootRaus = Object.assign({}, AUSWAHL.shootRaus); sr[p.id] = [...new Set([...(sr[p.id] || []), ...raus.map(n => bilder[n - 1]).filter(Boolean)])]; }
        delete shootMarks[p.id]; delete shootExtra[p.id]; delete FORM['shootAendern|' + p.id];
        spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Shooting bestätigt'));
        toast(raus.length ? `${raus.length === 1 ? '1 Bild' : raus.length + ' Bilder'} raus – Shooting steht ✓` : 'Shooting steht ✓ – weiter geht’s mit dem Video'); zeige.halten = true; zeige(); return;
      }
      if (shootBestaetigt(p)) { AUSWAHL.shootingOk = Object.assign({}, AUSWAHL.shootingOk, { [p.id]: false }); spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl')); }
      const id = neueId();
      const teile = [raus.length ? `raus: Bild ${raus.join(', ')}` : '', mag.length ? `gefällt: Bild ${mag.join(', ')}` : '', extra ? `${extra} extra` : '', bs.join(', '), t].filter(Boolean);
      const a = { id, art: 'shooting-neu', piece: p.id, raus, gefaellt: mag, extra, bilderStand: bilder, bausteine: bs, text: `Shooting-Bilder für ${p.name}: ${teile.join(' – ')}`, wunsch: t, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Änderungswunsch Shooting');
      delete shootMarks[p.id]; delete shootExtra[p.id]; delete FORM['shootAendern|' + p.id];
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – Claude macht es beim nächsten „mach alle deine Aufgaben“ ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'hooks-keiner-auf') {
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const bausteine = ['kürzer', 'provokanter', 'als frage', 'persönlicher', 'geheimnisvoller', 'witziger', 'mehr über die idee', 'mehr über mich'];
      $('.seite:not([hidden]) #hookBox').innerHTML = `<div class="eingabe klein"><div class="mono acc">neue hooks – in welche richtung? (geht auch ohne)</div>
        <div class="chips bausteine">${bausteine.map(b => `<button class="chip" data-akt="baustein" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <textarea id="hookText" rows="2" placeholder="sag's in deinen worten … z. b. „eher wie hook 2, aber härter“"></textarea>
        <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="hookText">🎙 sprechen</button>
        <button class="puff sm" data-akt="hooks-keiner-speichern" data-id="${esc(p.id)}">neue hooks anfordern</button></div></div>`;
    }
    else if (akt === 'hooks-keiner-speichern') {
      stoppeSprechen();
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const bs = $$('.seite:not([hidden]) #hookBox .chip.an').map(b => b.dataset.b);
      const t = ($('#hookText').value || '').trim();
      const id = neueId();
      const a = { id, art: 'hooks-neu', piece: p.id, bausteine: bs, wunsch: t, hooksStand: (p.video || {}).hooks || [], text: `Neue Hooks für ${p.name}${bs.length || t ? ': ' + [bs.join(', '), t].filter(Boolean).join(' – ') : ''}`, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: neue Hooks');
      if (AUSWAHL.hooks[p.id] != null) { delete AUSWAHL.hooks[p.id]; spaeter('auswahl', () => schreibe('stil/auswahl.json', JSON.stringify(AUSWAHL, null, 2), 'Atelier-App: Auswahl')); }
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Gespeichert – Claude schreibt neue Hooks ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'keine-speichern') {
      stoppeSprechen();
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const bs = $$('.seite:not([hidden]) #keineBox .chip.an').map(b => b.dataset.b);
      const t = ($('#keineText').value || '').trim();
      if (!bs.length && !t) { toast('Tipp einen Baustein an oder sag kurz, wohin es gehen soll'); return; }
      const id = neueId();
      const a = { id, art: 'varianten-neu', piece: p.id, bausteine: bs, text: `Neue Varianten für ${p.name}: ${[bs.join(', '), t].filter(Boolean).join(' – ')}`, wunsch: t, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: neue Richtung für Varianten');
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Richtung gespeichert – Claude generiert neu ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'springe') { e.preventDefault(); const z = $('.seite:not([hidden]) ' + knopf.dataset.ziel); if (z) { if (z.tagName === 'DETAILS') z.open = true; z.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
    else if (akt === 'antwort-ganz') { knopf.classList.toggle('ganz'); }
    else if (akt === 'gen-piece') {
      const p = findePiece(knopf.dataset.id); if (!p) return;
      const art = knopf.dataset.art, id = neueId();
      const a = { id, art, piece: p.id, text: art === 'varianten' ? `Die ${(p.varianten || []).length || 3} Varianten für ${p.name} ${p.zusatz || ''} generieren` : `Shooting-Bilder für ${p.name} ${p.zusatz || ''} generieren (Shotlist)`, datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Auftrag ' + art);
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Okay ist gespeichert ✦'); zeige.halten = true; zeige();
    }
    else if (akt === 'inspo-keins') {
      const r = knopf.dataset.r; const s = new Set(HERZEN.keins || []);
      s.has(r) ? s.delete(r) : s.add(r);
      HERZEN = Object.assign({}, HERZEN, { keins: [...s].sort(), geaendert: new Date().toISOString() });
      toast(s.has(r) ? 'Okay – keins davon. Claude nimmt die Runde bei der nächsten Suche raus ✦' : 'Zurückgenommen');
      zeige.halten = true; zeige();
      spaeter('herzen', () => schreibe('stil/inspo-herzen.json', JSON.stringify(HERZEN, null, 2), 'Atelier-App: Inspo-Herzen'));
    }
    else if (akt === 'inspo-herzen') { inspoNurHerzen = !inspoNurHerzen; zeige.halten = true; zeige(); $('#inspos') && $('#inspos').scrollIntoView({ block: 'start' }); }
    else if (akt === 'inspo-markieren') { inspoMarkieren = !inspoMarkieren; inspoMarkiert.clear(); zeige.halten = true; zeige(); $('#inspos') && $('#inspos').scrollIntoView({ block: 'start' }); }
    else if (akt === 'inspo-zu-ideen') {
      const gew = (D.inspos || []).filter(i => inspoMarkiert.has(i.id)); if (!gew.length) return;
      const id = neueId(), pfad = `ideen/${id}.json`;
      const eintrag = { id, text: `Aus ${gew.length} Inspo${gew.length > 1 ? 's' : ''}: ` + gew.map(i => i.text).filter(Boolean).slice(0, 3).join(' · '), datum: new Date().toISOString(),
        bild: gew[0].bild, bilder: gew.map(i => i.bild), inspos: gew.map(i => i.id), passtZu: null, zumPiece: false };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      const ok = await schreibeSicher(pfad, JSON.stringify(eintrag, null, 2), 'Atelier-App: Inspos als Idee');
      IDEEN = [Object.assign(eintrag, { _pfad: pfad }, ok ? {} : { _wartet: true }), ...IDEEN];
      inspoMarkieren = false; inspoMarkiert.clear(); seitenVeraltet(); zeige.halten = true; zeige();
      toast(ok ? 'Als Idee gespeichert ✦ – unter „Ideen“ kannst du sie einem Piece geben oder zum Piece machen' : 'Kein Netz – die Idee wird später hochgeladen', 4500);
    }
    else if (akt === 'neu-weg') {
      const w = NEU_WEG(); w.push(knopf.dataset.s); LS.set('neuWeg', JSON.stringify(w.slice(-200)));
      const z = knopf.closest('.neu-z'); knopf.textContent = '✓'; z.style.opacity = '.3';
      setTimeout(() => { seitenVeraltet(); zeige.halten = true; zeige(); }, 350);
    }
    else if (akt === 'claude-jetzt') {
      const id = neueId(), a = { id, art: 'jetzt', text: 'Bitte jetzt erledigen, was Claude als Nächstes vorhat', datum: new Date().toISOString() };
      knopf.disabled = true; knopf.textContent = 'speichert …';
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: jetzt erledigen');
      AUFTRAEGE.push(Object.assign(a, { _pfad: `auftraege/${id}.json` })); toast('Angestoßen ✦ Claude fängt in spätestens 30 Minuten an'); zeige.halten = true; zeige();
    }
    else if (akt === 'frage-auf') {
      const p = fragenZiel(); if (!p) return;
      oeffneFrage(p, Number(knopf.dataset.k));
    }
    else if (akt === 'antwort-speichern') {
      stoppeSprechen();
      const k = Number(knopf.dataset.k), p = fragenZiel(); if (!p) return;
      const text = ($('#antw-' + k).value || '').trim(); if (!text) { toast('Erst etwas sagen'); return; }
      const alt = IDEEN.filter(i => i.passtZu === p.id && i.frage === k && i.frageText === p.fragen[k])[0];
      const id = alt ? alt.id : neueId(), pfad = alt ? alt._pfad : `ideen/${id}.json`;
      const eintrag = { id, text, datum: new Date().toISOString(), bild: null, passtZu: p.id, zumPiece: false, frage: k, frageText: p.fragen[k] };
      // Sofort weiter: Antwort steht gleich da, gespeichert wird im Hintergrund (nacheinander, nichts geht verloren)
      IDEEN = [Object.assign({}, eintrag, { _pfad: pfad }), ...IDEEN.filter(i => i._pfad !== pfad)];
      zeige.halten = true; zeige();
      const fr = p.fragen || [], offen = j => !IDEEN.some(i => i.passtZu === p.id && i.frage === j && i.frageText === fr[j]);
      const rest = [...fr.keys()].filter(offen).length;
      schreibeSicher(pfad, JSON.stringify(eintrag, null, 2), 'Atelier-App: Antwort auf Frage ' + (k + 1))
        .then(ok => { if (!ok) { const e = IDEEN.find(i => i._pfad === pfad); if (e) e._wartet = true; }
          toast(ok ? (rest ? `Gespeichert ✦ – noch ${rest} offen, tipp die nächste an` : 'Gespeichert ✦ – alle Fragen beantwortet') : 'Kein Netz – Antwort ist auf dem Handy und wird später hochgeladen', ok ? 2600 : 5000); })
        .catch(err => { console.error(err); toast('Antwort ' + (k + 1) + ' konnte nicht gespeichert werden: ' + err.message, 6000); });
    }
    else if (akt === 'stil-bild') {
      const f = await waehleBild(); if (!f) return;
      toast('lädt hoch …', 9000);
      const id = neueId(); const b = await verkleinere(f);
      await schreibe(`uploads/${id}.jpg`, b, 'Atelier-App: Stil-Bild');
      const eintrag = { id, bild: `uploads/${id}.jpg`, text: '', datum: new Date().toISOString() };
      await schreibe(`stil/bilder/${id}.json`, JSON.stringify(eintrag, null, 2), 'Atelier-App: Stil-Bild');
      STILBILDER.push(Object.assign(eintrag, { _pfad: `stil/bilder/${id}.json` })); toast('im Stil gespeichert'); zeige();
    }
    else if (akt === 'generieren') {
      $('#genBox').innerHTML = `<div class="eingabe" style="background:#f6f2ea;box-shadow:inset 0 3px 8px rgba(0,0,0,.12)">
        <textarea id="genText" rows="3" placeholder="Was soll Claude in Higgsfield generieren? (Es wird erst generiert, wenn Claude den Auftrag sieht.)"></textarea>
        <div style="text-align:right;margin-top:6px"><button class="puff sm" data-akt="gen-speichern">auftrag festhalten</button></div></div>`;
      $('#genText').focus();
    }
    else if (akt === 'gen-speichern') {
      const t = ($('#genText').value || '').trim(); if (!t) return;
      const id = neueId(); const a = { id, art: 'generieren', text: t, datum: new Date().toISOString() };
      await schreibe(`auftraege/${id}.json`, JSON.stringify(a, null, 2), 'Atelier-App: Auftrag');
      AUFTRAEGE.push(a); $('#genBox').innerHTML = ''; toast('Auftrag gespeichert – Claude sieht ihn beim nächsten Mal');
    }
    else if (akt === 'export') await exportMoodboard();
    else if (akt === 'verbinden') await verbinden(knopf);
    else if (akt === 'trennen') { LS.del('cfg'); LS.del('tree'); Q.cfg = null; toast('getrennt'); zeige(); }
  } catch (err) {
    console.error(err); toast(err.status === 401 ? 'Schlüssel ungültig – unter ⚙ neu eintragen' : 'Hat nicht geklappt: ' + err.message, 5000);
    knopf.disabled = false;
  }
});

const timer = {};
function spaeter(name, fn) { clearTimeout(timer[name]); timer[name] = setTimeout(() => fn().catch(err => toast('Nicht gespeichert: ' + err.message, 5000)), 1200); }
let favTimer;
function favSpeichern() {
  clearTimeout(favTimer);
  favTimer = setTimeout(() => schreibe('stil/geschmackstest.json', JSON.stringify(GESCHMACK, null, 2), 'Atelier-App: Geschmackstest').catch(err => toast('Herz nicht gespeichert: ' + err.message, 5000)), 1200);
}

async function ideeSpeichern(knopf) {
  const text = (ideeEntwurf.text || '').trim();
  if (!text && !ideeEntwurf.bild) { toast('Erst etwas sagen oder ein Bild anheften'); return; }
  knopf.disabled = true; knopf.textContent = 'speichert …';
  const id = neueId(); let bildPfad = null;
  let ok = true;
  if (ideeEntwurf.bild) { bildPfad = `uploads/${id}.jpg`; ok = await schreibeSicher(bildPfad, ideeEntwurf.bild, 'Atelier-App: Bild zur Idee'); }
  const idee = { id, text, datum: new Date().toISOString(), bild: bildPfad, passtZu: ideeEntwurf.app ? 'app' : (ideeEntwurf.passtZu || null), zumPiece: false };
  ok = (await schreibeSicher(`ideen/${id}.json`, JSON.stringify(idee, null, 2), 'Atelier-App: neue Idee')) && ok;
  IDEEN.unshift(Object.assign(idee, { _pfad: `ideen/${id}.json` }, ok ? {} : { _wartet: true }));
  ideeEntwurf = { text: '', bild: null, bildUrl: null, passtZu: '', app: false };
  toast(ok ? 'festgehalten ✦' : 'Kein Netz – die Idee ist auf dem Handy und wird später hochgeladen', ok ? 2600 : 5000); zeige.halten = true; zeige();
}

/* Eine Frage zum Antworten aufklappen – Sprache startet gleich mit */
function oeffneFrage(p, k, scrollen) {
  const box = $('#ab-' + k); if (!box) return;
  const alt = IDEEN.filter(i => i.passtZu === p.id && i.frage === k && i.frageText === p.fragen[k])[0];
  box.innerHTML = `<div class="eingabe klein"><textarea id="antw-${k}" rows="3" placeholder="sag's einfach …">${esc(alt ? alt.text : '')}</textarea>
    <div class="reihe" style="justify-content:space-between;margin-top:8px"><button class="puff sm" data-akt="sprechen" data-feld="antw-${k}">🎙 sprechen</button>
    <button class="puff sm" data-akt="antwort-speichern" data-k="${k}">speichern</button></div></div>`;
  if (scrollen) (box.closest('.frage') || box).scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (window.SpeechRecognition || window.webkitSpeechRecognition) sprechen($(`[data-feld="antw-${k}"]`));
  else $('#antw-' + k).focus();
}

/* Spracheingabe: Safari-Spracherkennung, sonst Diktier-Taste der Tastatur.
   Läuft noch eine alte Erkennung (andere Frage), wird sie abgebrochen und die neue startet trotzdem. */
let erkennung = null, erkennungFeld = null;
function stoppeSprechen() {
  if (erkennung) { const r = erkennung; erkennung = null; erkennungFeld = null; try { r.abort(); } catch (e) {} }
  $$('[data-akt="sprechen"]').forEach(b => { b.textContent = '🎙 sprechen'; });
}
function sprechen(knopf) {
  const feld = knopf.dataset.feld ? $('#' + knopf.dataset.feld) : $('#ideeText');
  if (!feld) return;
  const istIdee = feld.id === 'ideeText';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (erkennung && erkennungFeld === feld) { const r = erkennung; erkennung = null; erkennungFeld = null; try { r.stop(); } catch (e) {} knopf.textContent = '🎙 sprechen'; return; }
  stoppeSprechen();
  if (!SR) { feld.focus(); toast('Tipp auf das Mikro auf deiner Tastatur und sprich'); return; }
  const r = new SR(); erkennung = r; erkennungFeld = feld;
  r.lang = 'de-DE'; r.interimResults = true; r.continuous = true;
  const basis = feld.value ? feld.value.replace(/\s*$/, ' ') : '';
  r.onresult = ev => {
    let t = ''; for (let k = 0; k < ev.results.length; k++) t += ev.results[k][0].transcript;
    feld.value = basis + t; if (istIdee) ideeEntwurf.text = feld.value;
    feld.dispatchEvent(new Event('input', { bubbles: true })); // Knopf-Text und angefangener Wunsch ziehen mit
  };
  r.onerror = ev => {
    if (ev.error === 'aborted') return;
    feld.focus();
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') toast('Mikro nicht erlaubt – nutz das Mikro auf der Tastatur');
    else if (ev.error === 'no-speech') toast('Nichts gehört – tipp nochmal auf 🎙');
    else toast('Sprache hat kurz gehakt – tipp nochmal auf 🎙 oder nimm das Mikro der Tastatur', 4000);
  };
  r.onend = () => { if (erkennung === r) { erkennung = null; erkennungFeld = null; } if (knopf.isConnected) knopf.textContent = '🎙 sprechen'; };
  const starte = n => {
    if (erkennung !== r) return;
    try { r.start(); knopf.textContent = '■ stopp'; }
    catch (e) { if (n > 0) setTimeout(() => starte(n - 1), 400); else { erkennung = null; erkennungFeld = null; feld.focus(); toast('Sprache startet gerade nicht – tipp nochmal auf 🎙'); } }
  };
  starte(2);
}

async function verbinden(knopf) {
  const owner = $('#fOwner').value.trim(), repo = $('#fRepo').value.trim() || 'atelier-daten';
  const token = $('#fToken').value.trim() || (Q.cfg && Q.cfg.token);
  if (!owner || !token) { toast('Name und Schlüssel eintragen'); return; }
  knopf.disabled = true; knopf.textContent = 'prüft …';
  const alt = Q.cfg; Q.cfg = { owner, repo, token };
  try {
    const info = await gh('GET', repoPfad());
    if (!info.private) { Q.cfg = alt; knopf.disabled = false; knopf.textContent = 'verbinden'; toast('Achtung: Dieses Repo ist öffentlich. Bitte das private Repo nehmen.', 6000); return; }
    LS.set('cfg', JSON.stringify(Q.cfg)); await ladeAlles(); toast('verbunden ✦'); location.hash = '#/';
  } catch (err) { Q.cfg = alt; knopf.disabled = false; knopf.textContent = 'verbinden'; throw err; }
}

/* Moodboard als Bild speichern */
async function exportMoodboard() {
  toast('baut das bild …', 6000);
  const s = D.stil || {};
  const favs = new Set(GESCHMACK.favoriten || []);
  const favPfade = ((s.geschmackstest || {}).bilder || []).filter(b => favs.has(b.nr)).map(b => b.bild);
  const pfade = [...(s.bilder || []).map(b => b.bild), ...STILBILDER.map(b => b.bild), ...favPfade].filter(p => Q.tree[p]).slice(0, 9);
  if (!pfade.length) { toast('Noch keine Bilder fürs Moodboard – erst Bilder hinzufügen oder Herzen setzen'); return; }
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.fillStyle = '#E9E4D8'; g.fillRect(0, 0, W, H);
  const lade = async p => { const u = await bildUrl(p); return new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = u; }); };
  const imgs = (await Promise.all(pfade.map(lade))).filter(Boolean);
  const plaetze = [[40, 80, 420, 540, -7], [430, 40, 380, 480, 6], [760, 300, 280, 360, -3], [250, 520, 440, 440, 0], [20, 880, 400, 440, 4], [520, 880, 480, 420, -5], [800, 660, 240, 300, 8], [60, 600, 220, 260, -10], [880, 1040, 180, 240, 5]];
  imgs.forEach((im, k) => {
    const [x, y, w, h, r] = plaetze[k]; g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(r * Math.PI / 180);
    g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 30; g.shadowOffsetY = 14;
    const f = Math.max(w / im.width, h / im.height), sw = w / f, sh = h / f;
    g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, -w / 2, -h / 2, w, h); g.restore();
  });
  g.fillStyle = '#000'; g.font = '800 150px Syne, sans-serif'; g.fillText('VOLU', 30, 720);
  g.fillStyle = '#FF3B1F'; g.fillText('MEN.', 30, 850);
  g.fillStyle = '#0d0d0d'; g.font = '700 26px "Space Mono", monospace'; g.fillText('ATELIER · STIL · ' + heute(), 40, H - 40);
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  const datei = new File([blob], 'atelier-stil.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [datei] })) { try { await navigator.share({ files: [datei], title: 'Atelier – Stil' }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'atelier-stil.png'; a.click();
}

/* ---------- Start ---------- */
(async function los() {
  try { Q.cfg = JSON.parse(LS.get('cfg') || 'null'); } catch (e) { Q.cfg = null; }
  if ('serviceWorker' in navigator && !DEMO) {
    // Neue Version gefunden: einmal neu laden, damit du sie sofort siehst
    const hatteAlten = !!navigator.serviceWorker.controller; let neuGeladen = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hatteAlten && !neuGeladen) { neuGeladen = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
  if (!Q.cfg && !DEMO) { location.hash = '#/setup'; zeige(); return; }
  // „Neu seit deinem letzten Besuch“: Zeitpunkt merken, wenn du die App verlässt
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') LS.set('besuch', new Date().toISOString()); });
  try { await ladeAlles(); nachreichen(); }
  catch (err) { toast(err.status === 401 ? 'Schlüssel ungültig – bitte neu eintragen' : 'Laden fehlgeschlagen: ' + err.message, 6000); if (err.status === 401 || err.status === 404) { location.hash = '#/setup'; } }
  zeige();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && Date.now() - geladenUm > 60000 && Q.cfg && !$('#ideeText:focus')) {
      nachreichen();
      try { await ladeAlles(); if (aktuelleRoute !== 'ideen') { zeige.halten = true; zeige(); } } catch (e) {} // halten: gleiche Stelle, nicht nach oben springen
    }
  });
})();
