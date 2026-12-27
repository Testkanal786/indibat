'use strict';
// Indibat fürs Handy - Reiter "Pool": Dateien zwischen Laptop und Handy teilen (Nextcloud-Ordner /Pool).
// Teilen über das Android-Teilen-Menü, Speichern in Downloads. Indibat steht außerdem im Teilen-Menü anderer Apps:
// Was dort geteilt wird, landet im Pool (der Service-Worker nimmt es an, diese Datei lädt es hoch).
/* global IndibatKern, h, fuelle, $, blatt, blattZu, toast, daten, konto, wurzel, auth, zeichne, merken, dateiLesen, dateiAendern, sicht:writable */
const POOL_TAGE = 14;
const p_poolUrl = (name) => `${wurzel()}/remote.php/dav/files/${encodeURIComponent(konto.user)}/Pool${name ? '/' + encodeURIComponent(name) : '/'}`;
let poolDaten = null;
let poolLaedt = false;
let poolLinks = [];
let poolNotizen = [];

async function poolAnfrage(method, url, extra = {}) {
  let r;
  try { r = await fetch(url, { method, credentials: 'omit', ...extra, headers: { Authorization: auth(), ...(extra.headers || {}) } }); }
  catch { throw new Error('Keine Verbindung zur Nextcloud'); }
  return r;
}
const xmlTag = (b, n) => { const m = b.match(new RegExp(`<(?:[\\w-]+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${n}>`)); return m ? m[1] : null; };
async function poolLesen() {
  const body = '<d:propfind xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns"><d:prop><d:getlastmodified/><d:getcontentlength/><d:getcontenttype/><d:resourcetype/><nc:upload_time/><nc:creation_time/></d:prop></d:propfind>';
  let r = await poolAnfrage('PROPFIND', p_poolUrl(), { headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body });
  if (r.status === 404) { await poolAnfrage('MKCOL', p_poolUrl()); return []; }
  if (r.status >= 400) throw new Error('Pool nicht lesbar (Fehler ' + r.status + ')');
  const text = await r.text();
  const out = [];
  for (const b of text.split(/<(?:[\w-]+:)?response[\s>]/).slice(1)) {
    if (/<(?:[\w-]+:)?collection\s*\/?>/.test(b)) continue;
    const name = decodeURIComponent((xmlTag(b, 'href') || '').replace(/\/+$/, '').split('/').pop());
    const zahl = (s) => { const n = parseInt(s, 10); return n > 0 ? n * 1000 : 0; };
    const geaendert = Date.parse(xmlTag(b, 'getlastmodified') || '') || 0;
    const hoch = zahl(xmlTag(b, 'upload_time')) || zahl(xmlTag(b, 'creation_time')) || geaendert;
    out.push({ name, groesse: parseInt(xmlTag(b, 'getcontentlength') || '0', 10), typ: xmlTag(b, 'getcontenttype') || '', hochgeladen: hoch, ablauf: hoch + POOL_TAGE * 86400000 });
  }
  return out.sort((a, b) => b.hochgeladen - a.hochgeladen);
}
async function poolLaden() {
  if (!konto || poolLaedt) return;
  poolLaedt = true;
  try {
    const [liste, beh] = await Promise.all([poolLesen(), dateiLesen('pool.json', () => ({ behalten: [] })), fgLaden()]);
    const behalten = new Set(beh.daten.behalten || []);
    poolDaten = liste.map((d) => ({ ...d, behalten: behalten.has(d.name) }));
    poolLinks = (beh.daten.links || []).filter((l) => l && l.url).map((l) => ({ ...l, ablauf: l.zeit + POOL_TAGE * 86400000 })).filter((l) => l.behalten || l.ablauf > Date.now());
    poolNotizen = (beh.daten.notizen || []).filter((n) => n && n.text).map((n) => ({ ...n, ablauf: n.zeit + POOL_TAGE * 86400000 })).filter((n) => n.behalten || n.ablauf > Date.now());
  } catch (e) { if (!poolDaten) poolDaten = []; toast('Pool: ' + e.message); }
  poolLaedt = false;
  zeichne();
}
async function p_freierName(name) {
  const punkt = name.lastIndexOf('.');
  const stamm = punkt > 0 ? name.slice(0, punkt) : name;
  const ext = punkt > 0 ? name.slice(punkt) : '';
  let n = name;
  for (let i = 2; i < 100; i++) {
    const r = await poolAnfrage('PROPFIND', p_poolUrl(n), { headers: { Depth: '0' } });
    if (r.status === 404) return n;
    n = `${stamm} (${i})${ext}`;
  }
  return n;
}
async function poolHochladen(dateien) {
  if (!dateien.length) return;
  toast(dateien.length === 1 ? 'Lädt in den Pool …' : `${dateien.length} Dateien laden …`);
  try {
    await poolAnfrage('MKCOL', p_poolUrl());
    for (const f of dateien) {
      const name = await p_freierName(f.name || 'Datei');
      const r = await poolAnfrage('PUT', p_poolUrl(name), { headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f });
      if (r.status >= 400) throw new Error(`${f.name}: Fehler ${r.status}`);
    }
    toast('Im Pool – auch am Laptop');
  } catch (e) { toast('Nicht hochgeladen: ' + e.message); }
  poolLaden();
}
async function poolHolen(d) {
  const r = await poolAnfrage('GET', p_poolUrl(d.name));
  if (!r.ok) throw new Error('Fehler ' + r.status);
  const blob = await r.blob();
  return new File([blob], d.name, { type: d.typ || blob.type || 'application/octet-stream' });
}
async function poolTeilen(d) {
  try {
    toast('Wird vorbereitet …');
    const f = await poolHolen(d);
    if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: d.name });
    else { poolSpeichernAus(f); toast('Teilen geht hier nicht – stattdessen gespeichert'); }
  } catch (e) { if (e.name !== 'AbortError') toast('Teilen fehlgeschlagen: ' + e.message); }
}
function poolSpeichernAus(f) {
  const url = URL.createObjectURL(f);
  const a = h('a', { href: url, download: f.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function poolSpeichern(d) {
  try { toast('Lädt herunter …'); poolSpeichernAus(await poolHolen(d)); } catch (e) { toast('Fehlgeschlagen: ' + e.message); }
}
async function poolBehalten(d) {
  d.behalten = !d.behalten; zeichne();
  try { await dateiAendern('pool.json', () => ({ behalten: [] }), (x) => { const s = new Set(x.behalten || []); if (d.behalten) s.add(d.name); else s.delete(d.name); x.behalten = [...s]; }); }
  catch (e) { d.behalten = !d.behalten; zeichne(); toast('Nicht gespeichert: ' + e.message); }
}
async function poolLoeschen(d) {
  if (!confirm(`„${d.name}“ aus dem Pool löschen?`)) return;
  poolDaten = poolDaten.filter((x) => x !== d); zeichne();
  const r = await poolAnfrage('DELETE', p_poolUrl(d.name)).catch(() => null);
  if (!r || (r.status >= 400 && r.status !== 404)) { toast('Nicht gelöscht'); poolLaden(); }
  if (d.behalten) dateiAendern('pool.json', () => ({ behalten: [] }), (x) => { x.behalten = (x.behalten || []).filter((n) => n !== d.name); }).catch(() => {});
}

/* ---------- Anzeige ---------- */
const p_groesseText = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');
function p_alterText(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 2) return 'gerade eben';
  if (m < 60) return `vor ${m} Min`;
  if (m < 1440) return `vor ${Math.round(m / 60)} Std`;
  const t = Math.round(m / 1440);
  return t === 1 ? 'gestern' : `vor ${t} Tagen`;
}
const p_restText = (d) => { if (d.behalten) return 'behalten'; const t = Math.ceil((d.ablauf - Date.now()) / 86400000); return t <= 1 ? 'läuft heute ab' : `noch ${t} Tage`; };
const p_typText = (n) => (n.includes('.') ? n.split('.').pop().slice(0, 4).toUpperCase() : 'DATEI');

/* ---------- Oeffnen: Bilder, Videos, Audio und Text direkt in Indibat, alles andere ans Handy weitergeben ---------- */
const P_ENDUNG = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  txt: 'text/plain', md: 'text/plain', csv: 'text/plain', json: 'text/plain', log: 'text/plain', pdf: 'application/pdf' };
const p_typVon = (d) => (d.typ && d.typ !== 'application/octet-stream' ? d.typ : P_ENDUNG[(d.name.split('.').pop() || '').toLowerCase()] || '');
let p_betrachterUrl = null;
function p_betrachterZu() {
  const b = $('#betrachter');
  if (!b || b.hidden) return;
  b.classList.add('zu');
  // Erst nach dem Ende der Ausblend-Animation entfernen (kein fester Zeitgeber, siehe DESIGN.md)
  const fertig = () => { b.hidden = true; b.classList.remove('zu'); b.replaceChildren(); if (p_betrachterUrl) { URL.revokeObjectURL(p_betrachterUrl); p_betrachterUrl = null; } };
  const anim = b.getAnimations();
  if (anim.length) Promise.all(anim.map((a) => a.finished)).then(fertig, fertig); else fertig();
}
function p_betrachter(d, f, typ) {
  let b = $('#betrachter');
  if (!b) { b = h('div', { id: 'betrachter', hidden: true }); document.body.append(b); }
  p_betrachterUrl = URL.createObjectURL(f);
  let inhalt;
  if (typ.startsWith('image/')) inhalt = h('img', { class: 'bt-bild', src: p_betrachterUrl, alt: d.name });
  else if (typ.startsWith('video/')) inhalt = h('video', { class: 'bt-bild', src: p_betrachterUrl, controls: true, autoplay: true, playsinline: true });
  else if (typ.startsWith('audio/')) inhalt = h('audio', { class: 'bt-audio', src: p_betrachterUrl, controls: true, autoplay: true });
  else { inhalt = h('pre', { class: 'bt-text' }); f.text().then((t) => { inhalt.textContent = t; }); }
  b.replaceChildren(
    h('div', { class: 'bt-kopf' },
      h('span', { class: 'bt-name' }, d.name),
      h('button', { class: 'bt-knopf', 'aria-label': 'Teilen', onclick: () => poolTeilen(d) }, '⇪'),
      h('button', { class: 'bt-knopf', 'aria-label': 'Schließen', onclick: p_betrachterSchliessen }, '✕')),
    h('div', { class: 'bt-flaeche', onclick: (e) => { if (e.target === e.currentTarget) p_betrachterSchliessen(); } }, inhalt));
  b.hidden = false;
  if (!p_imVerlauf) { history.pushState({ betrachter: 1 }, ''); p_imVerlauf = true; }
}
async function poolOeffnen(d) {
  const typ = p_typVon(d);
  try {
    toast('Wird geöffnet …');
    const f = await poolHolen(d);
    if (/^(image|video|audio|text)\//.test(typ)) { p_betrachter(d, f, typ); return; }
    // PDF und andere: als Datei an das Handy geben, Android fragt dann, mit welcher App
    const datei = new File([f], d.name, { type: typ || f.type || 'application/octet-stream' });
    const url = URL.createObjectURL(datei);
    const w = window.open(url, '_blank', 'noopener');
    if (!w) { poolSpeichernAus(datei); toast('In Downloads gespeichert – dort antippen zum Öffnen'); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast('Öffnen fehlgeschlagen: ' + e.message); }
}
// Zurück-Taste des Handys schliesst die Vollbild-Ansicht zuerst: beim Oeffnen ein Verlaufs-Eintrag,
// "Zurück" loest popstate aus. Schliessen per ✕ nimmt den Eintrag wieder heraus.
window.addEventListener('popstate', () => { if (p_imVerlauf) { p_imVerlauf = false; p_betrachterZu(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') p_betrachterSchliessen(); });
let p_imVerlauf = false;
function p_betrachterSchliessen() { if (p_imVerlauf) history.back(); else p_betrachterZu(); }

function poolBlatt(d) {
  blatt(d.name,
    h('p', { class: 'klein' }, `${p_alterText(d.hochgeladen)} · ${p_groesseText(d.groesse)} · ${p_restText(d)}`),
    h('div', { class: 'pool-aktionen' },
      h('button', { class: 'knopf primaer', onclick: () => { blattZu(); poolOeffnen(d); } }, 'Öffnen'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); poolTeilen(d); } }, 'Teilen …'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); poolSpeichern(d); } }, 'In Downloads speichern'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); poolBehalten(d); } }, d.behalten ? 'Nicht mehr behalten' : 'Behalten (nicht nach 14 Tagen löschen)'),
      h('button', { class: 'knopf rot', onclick: () => { blattZu(); poolLoeschen(d); } }, 'Löschen')),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Schließen')));
}
/* ---------- Links im Pool (Indibat/pool.json → links) ---------- */
const p_host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const P_LEER = () => ({ behalten: [], links: [], notizen: [] });
async function poolLinkAblegen(url, titel) {
  url = String(url || '').trim();
  if (/^www\./i.test(url)) url = 'https://' + url;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error(); url = u.href; }
  catch { toast('Das ist kein gültiger Link'); return; }
  try {
    await dateiAendern('pool.json', P_LEER, (x) => {
      x.links = [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), url, titel: String(titel || '').trim().slice(0, 140), zeit: Date.now(), von: 'Handy' },
        ...(x.links || []).filter((l) => l.url !== url)];
    });
    toast('Link im Pool – auch am Laptop');
  } catch (e) { toast('Nicht gespeichert: ' + e.message); }
  poolLaden();
}
async function poolLinkAendern(fn) {
  try { await dateiAendern('pool.json', P_LEER, (x) => { x.links = fn(x.links || []); }); }
  catch (e) { toast('Nicht gespeichert: ' + e.message); }
  poolLaden();
}
/* ---------- Textnotizen im Pool (Indibat/pool.json → notizen) ---------- */
// Ein einzelner Link wird als Link abgelegt, alles andere als Notiz (Zeilenumbrueche bleiben erhalten).
const p_istLink = (t) => /^(https?:\/\/|www\.)\S+$/i.test(String(t).trim());
const p_linksIn = (t) => [...new Set(String(t).match(/https?:\/\/[^\s<>"')\]]+/gi) || [])];
const p_ersteZeile = (t) => (String(t).split('\n').find((z) => z.trim()) || '').trim();
async function poolNotizAblegen(text) {
  text = String(text || '').replace(/\r\n/g, '\n').replace(/^\s*\n|\s+$/g, '');
  if (!text.trim()) return;
  if (text.length > 20000) { toast('Zu lang für eine Notiz – lieber als Datei teilen'); return; }
  try {
    await dateiAendern('pool.json', P_LEER, (x) => {
      x.notizen = [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, zeit: Date.now(), von: 'Handy' },
        ...(x.notizen || []).filter((n) => n.text !== text)];
    });
    toast('Notiz im Pool – auch am Laptop');
  } catch (e) { toast('Nicht gespeichert: ' + e.message); }
  poolLaden();
}
async function poolNotizAendern(fn) {
  try { await dateiAendern('pool.json', P_LEER, (x) => { x.notizen = fn(x.notizen || []); }); }
  catch (e) { toast('Nicht gespeichert: ' + e.message); }
  poolLaden();
}
async function p_kopieren(text, meldung) {
  try { await navigator.clipboard.writeText(text); toast(meldung); }
  catch {
    const f = h('textarea', { value: text });
    document.body.append(f); f.select();
    const ok = document.execCommand('copy');
    f.remove();
    toast(ok ? meldung : 'Kopieren ging nicht');
  }
}
async function p_textTeilen(text) {
  try { if (navigator.share) await navigator.share({ text }); else p_kopieren(text, 'Notiz kopiert'); }
  catch (e) { if (e.name !== 'AbortError') toast('Teilen fehlgeschlagen'); }
}
function notizBlatt(n) {
  const links = p_linksIn(n.text).slice(0, 3);
  blatt('Notiz',
    h('div', { class: 'notiz-text' }, n.text),
    h('p', { class: 'klein' }, `${p_alterText(n.zeit)}${n.von ? ' · vom ' + n.von : ''} · ${p_restText(n)}`),
    h('div', { class: 'pool-aktionen' },
      h('button', { class: 'knopf primaer', onclick: () => { blattZu(); p_kopieren(n.text, 'Notiz kopiert'); } }, 'Kopieren'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); p_textTeilen(n.text); } }, 'Teilen …'),
      ...links.map((u) => h('button', { class: 'knopf', onclick: () => { blattZu(); window.open(u, '_blank', 'noopener'); } }, 'Öffnen: ' + p_host(u))),
      h('button', { class: 'knopf', onclick: () => { blattZu(); poolNotizAendern((ls) => ls.map((x) => (x.id === n.id ? { ...x, behalten: !n.behalten } : x))); } }, n.behalten ? 'Nicht mehr behalten' : 'Behalten (nicht nach 14 Tagen löschen)'),
      h('button', { class: 'knopf rot', onclick: () => { blattZu(); poolNotizen = poolNotizen.filter((x) => x !== n); zeichne(); poolNotizAendern((ls) => ls.filter((x) => x.id !== n.id)); } }, 'Löschen')),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Schließen')));
}
function p_notizZeile(n) {
  const zeilen = n.text.split('\n').length;
  return h('div', { class: 'pool-zeile' + (n.behalten ? ' behalten' : ''), 'data-k': 'notiz:' + n.id },
    h('button', { class: 'pool-los', onclick: () => notizBlatt(n) },
      h('span', { class: 'pool-typ' }, 'TEXT'),
      h('span', { class: 'pool-text' }, h('span', { class: 'pool-name' }, p_ersteZeile(n.text)), h('span', { class: 'pool-meta' }, `Notiz${zeilen > 1 ? ` · ${zeilen} Zeilen` : ''} · ${p_alterText(n.zeit)} · ${p_restText(n)}`))),
    h('button', { class: 'mini', 'aria-label': 'Notiz kopieren', onclick: () => p_kopieren(n.text, 'Notiz kopiert') }, '⧉'));
}
// Ein Feld fuer beides: Link oder Text einfuegen (lange druecken → Einfuegen) und ablegen.
function linkNeuBlatt() {
  const feld = h('textarea', { class: 'feld notiz-feld', placeholder: 'Link oder Text einfügen …', autocapitalize: 'sentences', spellcheck: 'true' });
  const ok = () => { const t = feld.value; if (!t.trim()) return; blattZu(); if (p_istLink(t)) poolLinkAblegen(t.trim()); else poolNotizAblegen(t); };
  blatt('In den Pool',
    h('label', null, 'Link oder Text', feld),
    h('p', { class: 'klein' }, 'Ein einzelner Link wird als Link abgelegt, alles andere als Notiz. Schneller geht es aus anderen Apps: Teilen → Indibat.'),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Abbrechen'), h('button', { class: 'knopf primaer', onclick: ok }, 'Ablegen')));
  setTimeout(() => feld.focus(), 250);
}
function linkBlatt(l) {
  const host = p_host(l.url);
  const v = { url: l.url, name: l.titel || host };
  blatt(l.titel || host,
    h('p', { class: 'klein fg-url' }, l.url),
    h('p', { class: 'klein' }, `${p_alterText(l.zeit)}${l.von ? ' · vom ' + l.von : ''} · ${p_restText(l)}`),
    h('div', { class: 'pool-aktionen' },
      h('button', { class: 'knopf primaer', onclick: () => { blattZu(); window.open(l.url, '_blank', 'noopener'); } }, 'Öffnen'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); fgKopieren(v); } }, 'Link kopieren'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); fgTeilen(v); } }, 'Link teilen …'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); poolLinkAendern((ls) => ls.map((x) => (x.id === l.id ? { ...x, behalten: !l.behalten } : x))); } }, l.behalten ? 'Nicht mehr behalten' : 'Behalten (nicht nach 14 Tagen löschen)'),
      h('button', { class: 'knopf rot', onclick: () => { blattZu(); poolLinks = poolLinks.filter((x) => x !== l); zeichne(); poolLinkAendern((ls) => ls.filter((x) => x.id !== l.id)); } }, 'Löschen')),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Schließen')));
}
function p_linkZeile(l) {
  const host = p_host(l.url);
  return h('div', { class: 'pool-zeile' + (l.behalten ? ' behalten' : ''), 'data-k': 'link:' + l.id },
    h('button', { class: 'pool-los', onclick: () => linkBlatt(l) },
      h('span', { class: 'pool-typ' }, 'LINK'),
      h('span', { class: 'pool-text' }, h('span', { class: 'pool-name' }, l.titel || host), h('span', { class: 'pool-meta' }, `${host} · ${p_alterText(l.zeit)} · ${p_restText(l)}`))),
    h('button', { class: 'mini', 'aria-label': 'Link öffnen', onclick: () => window.open(l.url, '_blank', 'noopener') }, '↗'));
}
function p_dateiZeile(d) {
  return h('div', { class: 'pool-zeile' + (d.behalten ? ' behalten' : ''), 'data-k': d.name },
    h('button', { class: 'pool-los', onclick: () => poolBlatt(d) },
      h('span', { class: 'pool-typ' }, p_typText(d.name)),
      h('span', { class: 'pool-text' }, h('span', { class: 'pool-name' }, d.name), h('span', { class: 'pool-meta' }, `${p_alterText(d.hochgeladen)} · ${p_groesseText(d.groesse)} · ${p_restText(d)}`))),
    h('button', { class: 'mini', 'aria-label': 'Teilen', onclick: () => poolTeilen(d) }, '⇪'));
}
function sichtPool() {
  if (poolDaten === null) { poolLaden(); return [h('div', { class: 'karte' }, h('p', { class: 'leer' }, 'Wird geladen …'))]; }
  const waehler = h('input', { type: 'file', multiple: true, hidden: true });
  IndibatKern.an(waehler, 'change', (e) => { poolHochladen([...e.target.files]); e.target.value = ''; });
  const alle = [...poolDaten.map((d) => ({ zeit: d.hochgeladen, z: () => p_dateiZeile(d) })), ...poolLinks.map((l) => ({ zeit: l.zeit, z: () => p_linkZeile(l) })),
    ...poolNotizen.map((n) => ({ zeit: n.zeit, z: () => p_notizZeile(n) }))]
    .sort((a, b) => b.zeit - a.zeit);
  return [
    h('div', { class: 'reihe pool-kopf' }, waehler,
      h('button', { class: 'knopf primaer voll', onclick: (e) => e.currentTarget.parentNode.querySelector('input[type=file]').click() }, '+ Dateien'),
      h('button', { class: 'knopf voll', onclick: linkNeuBlatt }, '+ Text / Link'),
      h('button', { class: 'knopf flach', 'aria-label': 'Aktualisieren', onclick: poolLaden }, '↻')),
    alle.length
      ? h('div', { class: 'karte' }, alle.map((e) => e.z()))
      : h('div', { class: 'karte' }, h('p', { class: 'leer' }, 'Der Pool ist leer. Lege am Laptop Dateien oder Links in die Karte „Pool“ oder teile hier etwas aus einer anderen App mit Indibat.')),
    h('p', { class: 'klein mitte' }, 'Dateien, Links und Notizen verschwinden nach 14 Tagen, außer du behältst sie. Der Ordner heißt in der Nextcloud „Pool“.'),
    ...fgAbschnitt(),
  ];
}

/* ---------- Zuletzt geteilt: Freigabelinks (legt der Laptop an, Liste in Indibat/freigaben.json) ---------- */
let fgVerlauf = null;
async function fgLaden() {
  try { fgVerlauf = (await dateiLesen('freigaben.json', () => ({ verlauf: [] }))).daten.verlauf || []; }
  catch { if (!fgVerlauf) fgVerlauf = []; }
}
async function fgKopieren(v) {
  try { await navigator.clipboard.writeText(v.url); toast('Link kopiert'); }
  catch {
    // Ersatz, falls der Browser die Zwischenablage verweigert
    const f = h('textarea', { value: v.url });
    document.body.append(f); f.select();
    const ok = document.execCommand('copy');
    f.remove();
    toast(ok ? 'Link kopiert' : 'Kopieren ging nicht');
  }
}
async function fgTeilen(v) {
  try {
    if (navigator.share) await navigator.share({ title: v.name, url: v.url });
    else fgKopieren(v);
  } catch (e) { if (e.name !== 'AbortError') toast('Teilen fehlgeschlagen'); }
}
function fgBlatt(v) {
  blatt(v.name,
    h('p', { class: 'klein fg-url' }, v.url),
    h('p', { class: 'klein' }, `Geteilt ${p_alterText(v.zeit)} · in der Nextcloud: ${v.remote}`),
    h('div', { class: 'pool-aktionen' },
      h('button', { class: 'knopf primaer', onclick: () => { blattZu(); fgKopieren(v); } }, 'Link kopieren'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); fgTeilen(v); } }, 'Link teilen …'),
      h('button', { class: 'knopf', onclick: () => { blattZu(); window.open(v.url, '_blank', 'noopener'); } }, 'Im Browser öffnen')),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Schließen')));
}
function fgZeile(v) {
  return h('div', { class: 'pool-zeile', 'data-k': 'fg:' + v.url },
    h('button', { class: 'pool-los', onclick: () => fgBlatt(v) },
      h('span', { class: 'pool-typ fg-typ' }, '🔗'),
      h('span', { class: 'pool-text' }, h('span', { class: 'pool-name' }, v.name), h('span', { class: 'pool-meta' }, p_alterText(v.zeit)))),
    h('button', { class: 'mini', 'aria-label': 'Link kopieren', onclick: () => fgKopieren(v) }, '⧉'));
}
let fgAlle = false;
function fgAbschnitt() {
  const v = fgVerlauf || [];
  const zeigen = fgAlle ? v : v.slice(0, 5);
  return [
    h('p', { class: 'kopf abstand' }, 'Zuletzt geteilt'),
    v.length
      ? h('div', { class: 'karte' }, zeigen.map(fgZeile),
        v.length > 5 && h('button', { class: 'textlink fg-mehr', onclick: () => { fgAlle = !fgAlle; zeichne(); } }, fgAlle ? 'Weniger anzeigen' : `Alle ${v.length} anzeigen`))
      : h('div', { class: 'karte' }, h('p', { class: 'leer' }, 'Noch keine Freigabelinks.')),
    h('p', { class: 'klein mitte' }, 'Links erstellst du am Laptop mit „Freigabelink erstellen“. Hier kannst du sie kopieren und teilen.'),
  ];
}

/* ---------- Aus anderen Apps geteilt (Teilen-Menü → Indibat) ---------- */
async function geteiltHochladen() {
  if (!konto || !('caches' in window)) return;
  const c = await caches.open('indibat-geteilt');
  const keys = await c.keys();
  if (!keys.length) return;
  const dateien = [];
  const links = [];
  const notizen = [];
  for (const k of keys) {
    const r = await c.match(k);
    if (!r) continue;
    if (r.headers.get('X-Link')) { try { links.push(await r.json()); } catch { /* kaputt, verwerfen */ } }
    else if (r.headers.get('X-Notiz')) notizen.push(await r.text());
    else {
      const name = decodeURIComponent(r.headers.get('X-Name') || 'Datei');
      dateien.push(new File([await r.blob()], name, { type: r.headers.get('Content-Type') || 'application/octet-stream' }));
    }
    await c.delete(k);
  }
  sicht = 'pool';
  zeichne();
  for (const l of links) await poolLinkAblegen(l.url, l.titel);
  for (const t of notizen) await poolNotizAblegen(t);
  if (dateien.length) await poolHochladen(dateien);
}
setTimeout(() => {
  if (new URLSearchParams(location.search).get('sicht') === 'pool') { sicht = 'pool'; history.replaceState(null, '', location.pathname); zeichne(); }
  geteiltHochladen().catch((e) => toast('Geteilte Datei: ' + e.message));
}, 300);
document.addEventListener('visibilitychange', () => { if (!document.hidden && sicht === 'pool') poolLaden(); });
