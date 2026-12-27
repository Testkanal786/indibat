# Indibat-Handy-App – Hinweise für Claude

Dieses Repository ist die Handy-App von Elias' Organisationsprogramm „Indibat“ (Android-PWA, veröffentlicht über
GitHub Pages: https://testkanal786.github.io/indibat/). Auf dem Laptop liegt es im Ordner `handy/` des Indibat-Projekts.
Die Daten liegen in Elias' Nextcloud; Claude hat dafür **kein Passwort und soll auch keins bekommen**.

## Aufgaben für Elias eintragen (Briefkasten)

Bittet Elias darum, ihm eine Aufgabe einzutragen („trag mir ein …“, „erinnere mich in Indibat an …“), dann über den
verschlüsselten Briefkasten:

```bash
node werkzeuge/briefkasten.mjs neu --titel "Reifen wechseln" --liste "Privat" --faellig 2027-01-05 --zeit 09:30 --notiz "…"
git add briefkasten.json && git commit -m "Briefkasten: 1 Aufgabe" && git push
```

- Felder: `--titel` (Pflicht), `--liste` (Name der Nextcloud-Aufgabenliste; ohne Angabe „Privat“), `--faellig JJJJ-MM-TT`,
  `--zeit HH:MM` (nur mit Datum), `--notiz`, `--gruppe`, `--prio 1|5|9`. Mehrere auf einmal: `--datei liste.json`.
- Datumsangaben wie „morgen“ oder „Freitag“ selbst in JJJJ-MM-TT umrechnen (Zeitzone Europe/Berlin) und Elias
  in der Antwort das konkrete Datum nennen.
- **Das Repository ist öffentlich.** Aufgabeninhalte nie in Commit-Nachrichten, Dateinamen oder andere Dateien schreiben,
  nur verschlüsselt über das Werkzeug.
- Die App holt die Aufgaben ab, sobald Elias sie öffnet oder neu lädt (GitHub Pages braucht nach dem Push etwa eine
  Minute). Jede Aufgabe hat eine feste Kennung `claude-<id>` und wird nur angelegt, wenn es sie noch nicht gibt –
  doppeltes Abholen oder mehrere Geräte erzeugen keine Dubletten.
- Fehlt `briefkasten-schluessel.json`, ist noch nichts eingerichtet. Elias öffnet dann in der App das Konto
  (Personen-Symbol oben rechts) → „Briefkasten einrichten“ → „Schlüssel kopieren“ und fügt den Text im Chat ein. Dann:
  `node werkzeuge/briefkasten.mjs schluessel "<eingefügter Text>" --geraet Handy`, committen, pushen.
- Gelegentlich `node werkzeuge/briefkasten.mjs aufraeumen --tage 60` (alte, längst abgeholte Einträge entfernen).

Verfahren: ECDH P-256 mit Einmal-Schlüssel je Eintrag → HKDF-SHA-256 (Info `indibat-briefkasten-v1`) → AES-GCM-256,
die Eintrags-ID ist als Zusatzdaten gebunden. Der private Schlüssel ist auf dem Handy als nicht exportierbarer
CryptoKey in der IndexedDB gespeichert. Handy-Seite: `briefkasten.js`; erledigte IDs stehen in der Nextcloud unter
`Indibat/briefkasten-erledigt.json`.

## Arbeitsweise an der App

- Vor Änderungen an der Oberfläche `DESIGN.md` im Laptop-Projekt beachten (Skalen, Bewegungs-Tokens).
- Testen in der Cloud mit Playwright und einer Schein-Nextcloud; nie etwas auf Elias' Laptop sichtbar öffnen.
- Bei jeder Änderung an Dateien, die die App lädt: `VERSION` in `sw.js` hochzählen und neue Dateien in `DATEIEN` eintragen.
- Code-Kommentare auf Deutsch ohne Umlaute; Texte in der Oberfläche mit Umlauten.
- Entscheidungen festhalten in Obsidian `Gedächtnis/Projekte/Indibat.md` (Repo Obsidian-Claude) und in den Projekt-Dokumenten.
