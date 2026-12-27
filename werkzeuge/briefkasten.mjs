#!/usr/bin/env node
// Briefkasten für Claude – legt Aufgaben verschlüsselt in briefkasten.json ab. Die Indibat-Handy-App holt sie beim Öffnen,
// entschlüsselt sie mit ihrem privaten Schlüssel (verlässt das Handy nie) und trägt sie in die Nextcloud ein.
// Verfahren wie in briefkasten.js: ECDH P-256 (Einmal-Schlüssel je Eintrag) -> HKDF-SHA-256 -> AES-GCM-256, ID als Zusatzdaten.
//
// Aufrufe (aus dem Repository-Ordner, Node 18 oder neuer):
//   node werkzeuge/briefkasten.mjs schluessel "Indibat-Briefkasten-Schlüssel (ABCD-1234-EF56): BASE64" [--geraet Handy]
//   node werkzeuge/briefkasten.mjs neu --titel "Text" [--liste Privat] [--faellig 2026-12-30] [--zeit 18:00] [--notiz "…"] [--gruppe "…"] [--prio 1|5|9]
//   node werkzeuge/briefkasten.mjs neu --datei aufgaben.json      (Liste von Aufgaben mit denselben Feldern)
//   node werkzeuge/briefkasten.mjs liste                           (nur Kennung, Zeit, Empfänger – Inhalte sind verschlüsselt)
//   node werkzeuge/briefkasten.mjs aufraeumen [--tage 60]          (alte Einträge entfernen; die App trägt nie doppelt ein)
// Danach committen und pushen – OHNE Aufgabeninhalte in der Commit-Nachricht (das Repository ist öffentlich).
import { webcrypto as wc, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { subtle } = wc;
const WURZEL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHLUESSEL = path.join(WURZEL, 'briefkasten-schluessel.json');
const KASTEN = path.join(WURZEL, 'briefkasten.json');
const INFO = new TextEncoder().encode('indibat-briefkasten-v1');
const b64 = (buf) => Buffer.from(buf).toString('base64');
const vonB64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const lies = (datei, leer) => (fs.existsSync(datei) ? JSON.parse(fs.readFileSync(datei, 'utf8')) : leer);
const schreib = (datei, daten) => fs.writeFileSync(datei, JSON.stringify(daten, null, 1) + '\n');
const stop = (text) => { console.error('Fehler: ' + text); process.exit(1); };

function optionen(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) { const k = args[i].slice(2); o[k] = args[i + 1] !== undefined && !args[i + 1].startsWith('--') ? args[++i] : true; }
    else o._.push(args[i]);
  }
  return o;
}
async function fingerabdruck(roh) {
  const hx = Buffer.from(await subtle.digest('SHA-256', roh)).toString('hex');
  return `${hx.slice(0, 4)}-${hx.slice(4, 8)}-${hx.slice(8, 12)}`.toUpperCase();
}
function pruefeAufgabe(a) {
  const x = {};
  x.titel = String(a.titel || '').trim();
  if (!x.titel) stop('Aufgabe ohne Titel');
  if (x.titel.length > 300) stop('Titel zu lang (höchstens 300 Zeichen)');
  for (const k of ['liste', 'notiz', 'gruppe']) if (a[k]) x[k] = String(a[k]).trim();
  if (a.faellig) { if (!/^\d{4}-\d{2}-\d{2}$/.test(a.faellig)) stop(`Fälligkeit „${a.faellig}“ bitte als JJJJ-MM-TT`); x.faellig = a.faellig; }
  if (a.zeit) { if (!x.faellig) stop('Uhrzeit nur zusammen mit --faellig'); if (!/^\d{1,2}:\d{2}$/.test(a.zeit)) stop(`Uhrzeit „${a.zeit}“ bitte als HH:MM`); x.zeit = a.zeit; }
  if (a.prio) { if (![1, 5, 9].includes(Number(a.prio))) stop('Priorität: 1 (hoch), 5 (mittel) oder 9 (niedrig)'); x.prio = Number(a.prio); }
  if (x.notiz && x.notiz.length > 5000) stop('Notiz zu lang (höchstens 5000 Zeichen)');
  return x;
}
async function verschluesseln(empfaenger, id, aufgabe) {
  const pub = await subtle.importKey('raw', vonB64(empfaenger.oeffentlich), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const einmal = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const epk = new Uint8Array(await subtle.exportKey('raw', einmal.publicKey));
  const geheim = await subtle.deriveBits({ name: 'ECDH', public: pub }, einmal.privateKey, 256);
  const hk = await subtle.importKey('raw', geheim, 'HKDF', false, ['deriveKey']);
  const schluessel = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = randomBytes(12);
  const daten = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, schluessel, new TextEncoder().encode(JSON.stringify({ ...aufgabe, von: 'Claude' })));
  return { id, an: empfaenger.fingerabdruck, zeit: new Date().toISOString(), epk: b64(epk), iv: b64(iv), daten: b64(daten) };
}

const [befehl, ...rest] = process.argv.slice(2);
const o = optionen(rest);

if (befehl === 'schluessel') {
  const text = o._.join(' ');
  const m = text.match(/\(([0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4})\)\s*:\s*([A-Za-z0-9+/=]{80,})/);
  if (!m) stop('Text bitte so, wie die App ihn kopiert: „Indibat-Briefkasten-Schlüssel (XXXX-XXXX-XXXX): …“');
  const roh = vonB64(m[2]);
  if (roh.length !== 65 || roh[0] !== 4) stop('Das ist kein gültiger P-256-Schlüssel');
  await subtle.importKey('raw', roh, { name: 'ECDH', namedCurve: 'P-256' }, false, []); // prüft, ob der Punkt auf der Kurve liegt
  const fp = await fingerabdruck(roh);
  if (fp !== m[1]) stop(`Fingerabdruck passt nicht (${fp} statt ${m[1]}) – beim Kopieren ist etwas verloren gegangen`);
  const s = lies(SCHLUESSEL, { schluessel: [] });
  const geraet = String(o.geraet || 'Handy');
  // Ein Schlüssel je Gerät: ein neuer Schlüssel desselben Geräts ersetzt den alten
  s.schluessel = [...s.schluessel.filter((k) => k.geraet !== geraet && k.fingerabdruck !== fp), { geraet, fingerabdruck: fp, oeffentlich: m[2], seit: new Date().toISOString() }];
  schreib(SCHLUESSEL, s);
  console.log(`Schlüssel ${fp} für „${geraet}“ gespeichert. Empfänger: ${s.schluessel.map((k) => `${k.geraet} ${k.fingerabdruck}`).join(', ')}`);
} else if (befehl === 'neu') {
  const empfaenger = lies(SCHLUESSEL, { schluessel: [] }).schluessel;
  if (!empfaenger.length) stop('Noch kein Schlüssel. In der App: Konto → „Briefkasten einrichten“ → Kopieren, dann „schluessel“ aufrufen.');
  for (const k of empfaenger) if (await fingerabdruck(vonB64(k.oeffentlich)) !== k.fingerabdruck) stop(`Schlüssel von ${k.geraet} ist beschädigt`);
  const roh = o.datei ? lies(path.resolve(o.datei), null) : [o];
  if (!Array.isArray(roh)) stop('--datei muss eine Liste von Aufgaben enthalten');
  const aufgaben = roh.map(pruefeAufgabe);
  const kasten = lies(KASTEN, { version: 1, hinweis: 'Verschlüsselte Aufgaben für Indibat. Nur das Handy mit dem passenden Schlüssel kann sie lesen.', eintraege: [] });
  for (const a of aufgaben) {
    const id = 'b' + Date.now().toString(36) + randomBytes(4).toString('hex');
    // Derselbe Eintrag für jedes Gerät, mit derselben ID: so legt keines eine Aufgabe doppelt an
    for (const k of empfaenger) kasten.eintraege.push(await verschluesseln(k, id, a));
    console.log(`${id}  ${a.faellig ? a.faellig + (a.zeit ? ' ' + a.zeit : '') + '  ' : ''}${a.liste ? '[' + a.liste + '] ' : ''}${a.titel}`);
  }
  schreib(KASTEN, kasten);
  console.log(`${aufgaben.length} Aufgabe(n) verschlüsselt für ${empfaenger.map((k) => k.geraet).join(', ')}. Jetzt committen und pushen (Nachricht ohne Inhalte).`);
} else if (befehl === 'liste') {
  const kasten = lies(KASTEN, { eintraege: [] });
  for (const e of kasten.eintraege) console.log(`${e.id}  ${e.zeit}  an ${e.an}`);
  console.log(`${kasten.eintraege.length} Einträge`);
} else if (befehl === 'aufraeumen') {
  const tage = Number(o.tage || 60);
  const kasten = lies(KASTEN, { eintraege: [] });
  const grenze = Date.now() - tage * 86400000;
  const vorher = kasten.eintraege.length;
  kasten.eintraege = kasten.eintraege.filter((e) => Date.parse(e.zeit) >= grenze);
  schreib(KASTEN, kasten);
  console.log(`${vorher - kasten.eintraege.length} Einträge älter als ${tage} Tage entfernt, ${kasten.eintraege.length} bleiben.`);
} else {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((z) => z.replace(/^\/\/ ?/, '')).join('\n'));
}
