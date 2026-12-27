'use strict';
// Indibat fürs Handy – Briefkasten für Claude.
// Claude (in der Cloud) erreicht die Nextcloud nicht, wohl aber dieses GitHub-Repository. Deshalb legt Claude Aufgaben
// verschlüsselt in briefkasten.json ab; diese App holt sie beim Öffnen, entschlüsselt sie und trägt sie in die Nextcloud ein.
// Verschlüsselung: Das Handy erzeugt einmalig ein Schlüsselpaar (ECDH P-256). Der private Schlüssel ist nicht exportierbar
// und bleibt in der IndexedDB dieses Geräts; den öffentlichen Schlüssel bekommt Claude (briefkasten-schluessel.json).
// Je Eintrag: Einmal-Schlüssel von Claude + ECDH -> HKDF-SHA-256 -> AES-GCM-256, die Eintrags-ID ist als Zusatzdaten
// gebunden. Für andere ist briefkasten.json nur Zeichensalat. Gegenstück für Claude: werkzeuge/briefkasten.mjs.
// Keine Dopplungen: feste Kennung claude-<id> und Anlegen nur, wenn die Aufgabe noch nicht existiert (If-None-Match: *).
/* global h, toast, lager, konto, daten, laden, wurzel, auth, neuesIcal, setze, txtEnc, stempel, pad, dateiLesen, dateiAendern, blattZu */
const BK_INFO = new TextEncoder().encode('indibat-briefkasten-v1');
const BK_ERLEDIGT = 'briefkasten-erledigt.json';
const bkB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const bkVonB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ---------- Schlüssel in der IndexedDB (CryptoKey-Objekte lassen sich dort speichern, ohne sie auszulesen) ---------- */
let bkDbVersprechen = null; // eine Verbindung fuer die ganze Sitzung
function bkDb() {
  return bkDbVersprechen || (bkDbVersprechen = new Promise((ok, nein) => {
    const r = indexedDB.open('indibat-briefkasten', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('schluessel');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { bkDbVersprechen = null; nein(r.error); };
  }));
}
async function bkLies(k) {
  const db = await bkDb();
  return new Promise((ok, nein) => { const t = db.transaction('schluessel').objectStore('schluessel').get(k); t.onsuccess = () => ok(t.result || null); t.onerror = () => nein(t.error); });
}
async function bkSchreib(k, v) {
  const db = await bkDb();
  return new Promise((ok, nein) => { const t = db.transaction('schluessel', 'readwrite'); t.objectStore('schluessel').put(v, k); t.oncomplete = () => ok(); t.onerror = () => nein(t.error); });
}
async function bkFingerabdruck(roh) {
  const hx = [...new Uint8Array(await crypto.subtle.digest('SHA-256', roh))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hx.slice(0, 4)}-${hx.slice(4, 8)}-${hx.slice(8, 12)}`.toUpperCase();
}
async function bkEinrichten() {
  // privater Schlüssel: extractable = false -> kann dieses Gerät nie verlassen. Öffentliche Schlüssel sind immer exportierbar.
  const paar = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const roh = await crypto.subtle.exportKey('raw', paar.publicKey);
  const eintrag = { privat: paar.privateKey, oeffentlich: bkB64(roh), fingerabdruck: await bkFingerabdruck(roh), erstellt: new Date().toISOString() };
  await bkSchreib('paar', eintrag);
  return eintrag;
}
const bkSchluesselText = (p) => `Indibat-Briefkasten-Schlüssel (${p.fingerabdruck}): ${p.oeffentlich}`;

async function bkEntschluesseln(privat, e) {
  const epkRoh = bkVonB64(e.epk);
  const epk = await crypto.subtle.importKey('raw', epkRoh, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const geheim = await crypto.subtle.deriveBits({ name: 'ECDH', public: epk }, privat, 256);
  const hk = await crypto.subtle.importKey('raw', geheim, 'HKDF', false, ['deriveKey']);
  const schluessel = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epkRoh, info: BK_INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const klar = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bkVonB64(e.iv), additionalData: new TextEncoder().encode(e.id) }, schluessel, bkVonB64(e.daten));
  return JSON.parse(new TextDecoder().decode(klar));
}

// Zielliste: per Name (wie Claude ihn schreibt), sonst „Privat“, sonst die erste Liste, die nicht die Gebete ist.
function bkZielliste(name) {
  const ls = daten.listen || [];
  const n = String(name || '').trim().toLowerCase();
  return (n && ls.find((l) => l.name.toLowerCase() === n)) || ls.find((l) => l.name.toLowerCase() === 'privat') || ls.find((l) => !/gebet/i.test(l.name)) || ls[0];
}
async function bkEintragen(id, a) {
  const titel = String(a.titel || '').trim();
  if (!titel) throw new Error('ohne Titel');
  const ziel = bkZielliste(a.liste);
  if (!ziel) throw new Error('keine Aufgabenliste');
  const uid = 'claude-' + String(id).replace(/[^a-z0-9-]/gi, '');
  let ical = neuesIcal(uid);
  ical = setze(ical, 'SUMMARY', 'SUMMARY:' + txtEnc(titel));
  if (/^\d{4}-\d{2}-\d{2}$/.test(a.faellig || '')) {
    const [j, m, t] = a.faellig.split('-').map(Number);
    if (/^\d{1,2}:\d{2}$/.test(a.zeit || '')) { const [st, mi] = a.zeit.split(':').map(Number); ical = setze(ical, 'DUE', 'DUE:' + stempel(new Date(j, m - 1, t, st, mi))); }
    else ical = setze(ical, 'DUE', `DUE;VALUE=DATE:${j}${pad(m)}${pad(t)}`);
  }
  if (a.gruppe) ical = setze(ical, 'CATEGORIES', 'CATEGORIES:' + txtEnc(a.gruppe));
  if ([1, 5, 9].includes(Number(a.prio))) ical = setze(ical, 'PRIORITY', 'PRIORITY:' + Number(a.prio));
  ical = setze(ical, 'DESCRIPTION', 'DESCRIPTION:' + txtEnc([a.notiz, 'Von Claude eingetragen'].filter(Boolean).join('\n\n')));
  ical = setze(ical, 'LAST-MODIFIED', 'LAST-MODIFIED:' + stempel());
  let r;
  try {
    r = await fetch(wurzel() + `${ziel.href}${uid}.ics`, { method: 'PUT', credentials: 'omit', signal: AbortSignal.timeout(20000),
      headers: { Authorization: auth(), 'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*' }, body: ical });
  } catch { throw new Error('Keine Verbindung zur Nextcloud'); }
  if (r.status === 412) return { titel, liste: ziel.name, schon: true }; // gibt es schon (anderes Gerät war schneller)
  if (!r.ok) throw new Error('Nextcloud meldet Fehler ' + r.status);
  return { titel, liste: ziel.name };
}

/* ---------- Abholen: nach jedem Laden, höchstens einmal gleichzeitig ---------- */
let bkLaeuft = false;
async function briefkastenAbholen() {
  if (!konto || bkLaeuft || !(daten.listen || []).length || !window.crypto || !crypto.subtle) return;
  bkLaeuft = true;
  const stand = { zeit: Date.now(), neu: 0, fehler: [] };
  try {
    const paar = await bkLies('paar');
    if (!paar) { stand.grund = 'nicht eingerichtet'; return; }
    const r = await fetch('briefkasten.json?_=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) { stand.grund = 'kein Briefkasten (' + r.status + ')'; return; }
    const bk = await r.json();
    const fuerMich = (bk.eintraege || []).filter((e) => e && e.id && e.an === paar.fingerabdruck);
    stand.gesamt = (bk.eintraege || []).length;
    if (!fuerMich.length) { stand.grund = 'nichts für dieses Handy'; return; }
    const erledigt = new Set(((await dateiLesen(BK_ERLEDIGT, () => ({ ids: [] }))).daten.ids) || []);
    const offen = fuerMich.filter((e) => !erledigt.has(e.id));
    if (!offen.length) { stand.grund = 'alles schon eingetragen'; return; }
    const fertig = [];
    for (const e of offen) {
      try { const a = await bkEntschluesseln(paar.privat, e); const x = await bkEintragen(e.id, a); fertig.push(e.id); if (!x.schon) stand.neu++; }
      catch (err) { stand.fehler.push(`${e.id}: ${err.message || err.name}`); if (err.name === 'OperationError') fertig.push(e.id); } // nicht entschlüsselbar: nicht ewig neu versuchen
    }
    if (fertig.length) {
      await dateiAendern(BK_ERLEDIGT, () => ({ ids: [] }), (x) => { x.ids = [...new Set([...(x.ids || []), ...fertig])].slice(-1000); x.zuletzt = new Date().toISOString(); });
    }
    if (stand.neu) { toast(stand.neu === 1 ? '1 Aufgabe von Claude eingetragen' : `${stand.neu} Aufgaben von Claude eingetragen`); laden(true); }
  } catch (e) { stand.fehler.push(e.message || String(e)); }
  finally {
    bkLaeuft = false;
    lager.schreib('indibat-briefkasten-stand', stand);
  }
}

/* ---------- Abschnitt im Konto-Blatt ---------- */
function briefkastenAbschnitt() {
  const kasten = h('div', { class: 'bk-abschnitt' }, h('p', { class: 'klein' }, 'Wird geladen …'));
  const kopieren = async (text) => { try { await navigator.clipboard.writeText(text); toast('Schlüssel kopiert – jetzt in den Chat mit Claude einfügen'); } catch { toast('Kopieren nicht möglich'); } };
  const teilen = async (text) => { try { if (navigator.share) await navigator.share({ text }); else kopieren(text); } catch (e) { if (e.name !== 'AbortError') kopieren(text); } };
  const zeigen = async () => {
    let paar = null;
    try { paar = await bkLies('paar'); } catch { /* IndexedDB gesperrt */ }
    const st = lager.lies('indibat-briefkasten-stand');
    if (!paar) {
      kasten.replaceChildren(
        h('p', { class: 'klein' }, 'Damit Claude dir Aufgaben eintragen kann: einmal einrichten und den Schlüssel an Claude schicken. Claude bekommt dabei kein Passwort; nur dieses Handy kann die Aufgaben lesen.'),
        h('div', { class: 'reihe' }, h('button', { class: 'knopf primaer voll', onclick: async () => { try { await bkEinrichten(); zeigen(); } catch (e) { toast('Einrichten fehlgeschlagen: ' + e.message); } } }, 'Briefkasten einrichten')));
      return;
    }
    const text = bkSchluesselText(paar);
    let neuScharf = false;
    const neuKnopf = h('button', { class: 'knopf links', onclick: async () => {
      if (!neuScharf) { neuScharf = true; neuKnopf.textContent = 'Wirklich? Nochmal tippen'; neuKnopf.classList.add('scharf'); return; }
      await bkEinrichten(); zeigen(); toast('Neuer Schlüssel – bitte an Claude schicken');
    } }, 'Neu einrichten');
    // replaceChildren macht aus null den Text "null" (h() filtert das, der Browser nicht) – daher selbst filtern
    kasten.replaceChildren(...[
      h('p', { class: 'klein' }, `Eingerichtet · Fingerabdruck ${paar.fingerabdruck}` + (st ? ` · zuletzt geprüft ${new Date(st.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : '')),
      st && st.fehler && st.fehler.length ? h('p', { class: 'klein fehler' }, 'Letzte Probleme: ' + st.fehler.slice(0, 3).join(' · ')) : null,
      h('pre', { class: 'sync-log bk-schluessel' }, text),
      h('div', { class: 'reihe' },
        h('button', { class: 'knopf', onclick: () => teilen(text) }, 'Teilen'),
        h('button', { class: 'knopf primaer voll', onclick: () => kopieren(text) }, 'Schlüssel kopieren')),
      h('div', { class: 'reihe' }, neuKnopf,
        h('button', { class: 'knopf', onclick: async (ev) => { ev.target.disabled = true; await briefkastenAbholen(); ev.target.disabled = false; zeigen(); } }, 'Jetzt abholen')),
    ].filter(Boolean));
  };
  zeigen();
  return [h('h3', { class: 'sync-titel' }, 'Briefkasten für Claude'), kasten];
}

// Laden ist asynchron und kann fertig sein, bevor dieses Skript geladen ist (schnelle Nextcloud). Dann hat der Aufruf
// am Ende von laden() ins Leere gezielt – also selbst abholen. Laeuft laden() noch, uebernimmt es dessen Aufruf.
if (typeof laedt !== 'undefined' && !laedt) briefkastenAbholen();
