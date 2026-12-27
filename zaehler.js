'use strict';
// Indibat fürs Handy – Zähler unter „Täglich“: zählen über Tage hinweg weiter, bis man sie selbst zurücksetzt
// (z. B. Dhikr gesamt). Eigene Datei Indibat/zaehler.json, damit die Tages-Logik von taeglich.json unberührt bleibt.
// Antippen zeigt sofort +1; gespeichert wird nach einer kurzen Pause, und zwar als Änderung („+5“) statt als Stand.
// So gehen keine Zähler verloren, wenn ein anderes Gerät gleichzeitig zählt.
/* global h, $, blatt, blattZu, toast, lager, zeichne, dateiLesen, dateiAendern, konto, IndibatKern */
const Z_DATEI = 'zaehler.json';
const Z_LEER = () => ({ zaehler: [] });
let zDaten = lager.lies('indibat-zaehler') || null; // letzter Stand auf dem Gerät, damit die Liste sofort da ist
let zStand = 0;
let zLaedt = false;
let zOffen = [];       // noch nicht gespeicherte Änderungen: { art, id, ... }
let zUhr = 0;
let zSpeichert = false;

const zNeueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const zDatum = (iso) => { try { return new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };
const zZahl = (n) => Number(n || 0).toLocaleString('de-DE');

// Änderungen auf einen Stand anwenden (lokal und beim Speichern auf den Stand aus der Nextcloud)
function zAnwenden(x, op) {
  if (!Array.isArray(x.zaehler)) x.zaehler = [];
  const z = x.zaehler.find((e) => e.id === op.id);
  const jetzt = new Date().toISOString();
  if (op.art === 'neu') { if (!z) x.zaehler.push({ id: op.id, name: op.name, wert: op.wert || 0, seit: jetzt, geaendert: jetzt }); return; }
  if (!z) return; // auf einem anderen Gerät gelöscht
  if (op.art === 'plus') { z.wert = Math.max(0, (z.wert || 0) + op.schritt); z.geaendert = jetzt; }
  if (op.art === 'name') z.name = op.name;
  if (op.art === 'null') { z.wert = 0; z.seit = jetzt; z.geaendert = jetzt; }
  if (op.art === 'weg') x.zaehler = x.zaehler.filter((e) => e.id !== op.id);
}
// Viele „+1“ hintereinander zu einem „+n“ zusammenfassen
function zZusammenfassen(ops) {
  const aus = [];
  for (const op of ops) {
    const letzte = aus[aus.length - 1];
    if (op.art === 'plus' && letzte && letzte.art === 'plus' && letzte.id === op.id) letzte.schritt += op.schritt;
    else aus.push({ ...op });
  }
  return aus.filter((op) => op.art !== 'plus' || op.schritt !== 0);
}

async function zLaden() {
  if (!konto || zLaedt) return;
  if (zOffen.length || zSpeichert) return; // erst speichern, sonst würde der alte Stand die eigenen Tipper überdecken
  zLaedt = true;
  try {
    const r = await dateiLesen(Z_DATEI, Z_LEER);
    zDaten = { zaehler: Array.isArray(r.daten.zaehler) ? r.daten.zaehler : [] };
    zStand = Date.now();
    lager.schreib('indibat-zaehler', zDaten);
  } catch (e) { if (!zDaten) zDaten = Z_LEER(); toast('Zähler: ' + e.message); }
  zLaedt = false;
  zeichne();
}

function zAendern(op) {
  if (!zDaten) zDaten = Z_LEER();
  zAnwenden(zDaten, op);
  lager.schreib('indibat-zaehler', zDaten);
  zOffen.push(op);
  zeichne();
  clearTimeout(zUhr);
  zUhr = setTimeout(zSpeichern, op.art === 'plus' ? 800 : 0);
}
async function zSpeichern() {
  if (zSpeichert || !zOffen.length) return;
  zSpeichert = true;
  const ops = zZusammenfassen(zOffen);
  zOffen = [];
  try {
    const d = await dateiAendern(Z_DATEI, Z_LEER, (x) => { for (const op of ops) zAnwenden(x, op); });
    if (!zOffen.length) {
      zDaten = { zaehler: Array.isArray(d.zaehler) ? d.zaehler : [] };
      lager.schreib('indibat-zaehler', zDaten);
      zStand = Date.now();
    }
  } catch (e) {
    zOffen = [...ops, ...zOffen]; // nicht verloren: beim nächsten Tipper oder Öffnen erneut versuchen
    toast('Zähler nicht gespeichert: ' + e.message);
  }
  zSpeichert = false;
  if (zOffen.length) { clearTimeout(zUhr); zUhr = setTimeout(zSpeichern, 1500); } else zeichne();
}
// Beim Verlassen der App noch offene Tipper sofort sichern
document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(zUhr); zSpeichern(); } });

function zaehlerZeile(z) {
  const plus = () => { if (navigator.vibrate) navigator.vibrate(10); zAendern({ art: 'plus', id: z.id, schritt: 1 }); };
  return h('div', { class: 'gew-zeile zaehler-zeile', 'data-k': 'z:' + z.id },
    h('button', { class: 'gew-los', onclick: plus, 'aria-label': `${z.name}: eins dazu` },
      h('span', { class: 'z-text' }, h('span', { class: 'gname' }, z.name), h('span', { class: 'z-seit' }, 'seit ' + zDatum(z.seit))),
      h('span', { class: 'z-wert' }, zZahl(z.wert))),
    h('button', { class: 'mini', 'aria-label': 'Eins weniger', onclick: () => zAendern({ art: 'plus', id: z.id, schritt: -1 }) }, '−'),
    h('button', { class: 'mini', 'aria-label': 'Bearbeiten', onclick: () => zaehlerBlatt(z) }, '⋯'));
}

function zaehlerBlatt(z) {
  const neu = !z;
  const name = h('input', { class: 'feld', value: z ? z.name : '', placeholder: 'z. B. Dhikr', autocapitalize: 'sentences', enterkeyhint: 'done' });
  const start = h('input', { class: 'feld', type: 'number', inputmode: 'numeric', min: '0', value: '0' });
  const ok = () => {
    const n = name.value.trim();
    if (!n) { toast('Bitte einen Namen eingeben'); return; }
    blattZu();
    if (neu) zAendern({ art: 'neu', id: zNeueId(), name: n, wert: Math.max(0, parseInt(start.value, 10) || 0) });
    else if (n !== z.name) zAendern({ art: 'name', id: z.id, name: n });
  };
  IndibatKern.an(name, 'keydown', (e) => { if (e.key === 'Enter') ok(); });
  // Zurücksetzen und Löschen brauchen einen zweiten Tipp, damit nichts aus Versehen weg ist
  const zweiterTipp = (text, frage, los) => {
    const k = h('button', { class: 'knopf' + (text === 'Löschen' ? ' rot' : '') }, text);
    let scharf = false;
    IndibatKern.an(k, 'click', () => { if (!scharf) { scharf = true; k.textContent = frage; k.classList.add('scharf'); return; } blattZu(); los(); });
    return k;
  };
  blatt(neu ? 'Neuer Zähler' : z.name,
    h('label', null, 'Name', name),
    neu && h('label', null, 'Startwert', start),
    !neu && h('p', { class: 'klein' }, `${zZahl(z.wert)} seit ${zDatum(z.seit)}. Zählt über Tage hinweg weiter, bis du ihn zurücksetzt.`),
    neu && h('p', { class: 'klein' }, 'Antippen zählt eins dazu, „−“ eins zurück. Der Zähler beginnt nicht jeden Tag neu.'),
    !neu && h('div', { class: 'pool-aktionen' },
      zweiterTipp('Auf 0 zurücksetzen', 'Wirklich auf 0 setzen? Nochmal tippen', () => zAendern({ art: 'null', id: z.id })),
      zweiterTipp('Löschen', 'Wirklich löschen? Nochmal tippen', () => zAendern({ art: 'weg', id: z.id }))),
    h('div', { class: 'reihe' }, h('span', { class: 'links' }), h('button', { class: 'knopf', onclick: blattZu }, 'Abbrechen'), h('button', { class: 'knopf primaer', onclick: ok }, neu ? 'Anlegen' : 'Speichern')));
  if (neu) setTimeout(() => name.focus(), 250);
}

// Karte im Reiter „Täglich“
function zaehlerKarte() {
  if (konto && !zLaedt && !zOffen.length && Date.now() - zStand > 60000) setTimeout(zLaden, 0);
  const liste = (zDaten && zDaten.zaehler) || [];
  return h('div', { class: 'karte' },
    h('div', { class: 'karten-kopf' }, h('span', { class: 'kopf' }, 'Zähler')),
    liste.length ? liste.map(zaehlerZeile)
      : h('p', { class: 'leer' }, zDaten ? 'Noch kein Zähler. Er zählt über Tage weiter, z. B. Dhikr gesamt.' : 'Wird geladen …'),
    h('div', { class: 'reihe' }, h('button', { class: 'knopf voll', onclick: () => zaehlerBlatt(null) }, '+ Zähler')));
}
