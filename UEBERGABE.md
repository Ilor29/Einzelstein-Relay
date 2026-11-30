# Project Handoff: Hetzner-App (Relay)

Version: v15 (ersetzt v14 vom 24.11.)
Date: 2026-11-30, gegen 10:45
Owner/User: Roli
Prepared by: Claude (Karte Hetzner-App 28), automatisch vor Cache-Ablauf

Die Wahrheit steht in `BAUBUCH.md` (Einträge V262 bis V268) und in `~/projekte/Brain/REGISTER.md`. Diese Datei fasst nur zusammen.

## 1. Stand

Relay V268 läuft, `/api/version` meldet 268. V268 ist committet (3369633) und auf `github main` gesichert. Das Register ist nachgetragen. Nichts ist halb fertig.

## 2. Was in dieser Karte geschah (30.11.)

- 09:35 Roli (Diktat): Beim Kartenwechsel gehen Links zu Mockups und Filmen verloren; er wünschte sich einen kleinen Knopf mit allen Links, dazu Hilfe beim Aufräumen alter Sachen auf dem Server.
- Befund: Den Link-Knopf (Kette oben) gab es schon (V250), er sammelte aber nur im Browser (localStorage) und je Karte.
- V268: Neues Modul `hetzner_app/linkarchiv.py` liest alle Gesprächsdateien des Projektordners (Claude-Antworten mit „http“, Merkpunkt je Datei). Endpunkt `GET /api/sessions/{name}/links-alle`. Im Link-Blatt zwei Knöpfe: „Diese Karte“ und „Alle Karten dieses Ordners“ (nur Anzeige, mit Zeit und Kartenname). Mit Playwright 412x800 geprüft: 16 Links, keine Konsolenfehler. Am Handy nicht probiert.
- Bestandsliste der Seiten: `~/seiten/aufraeumen-seiten/index.html` (https://seiten-roli.65-21-246-222.sslip.io/aufraeumen-seiten/), 431 Ordner, 14,5 GB, zum Ankreuzen mit „Liste kopieren“, Haken bleiben im Browser. Größte: Pachmayr-Vorführung 2,7 GB, VOXTranscut 1,9 GB, Reisebuch-Film 1,4 GB, Blind-Spot-Pilot 1,2 GB.
- Gesprächsverläufe unter `~/.claude/projects`: 3,4 GB, 561 Gespräche, keine Datei älter als 30 Tage nach Änderungsdatum. Nicht aufräumen, sie sind das Gedächtnis der Karten und die Quelle der Link-Sammlung. Platte: 142 GB frei.

## 3. Beschlüsse (mit Auslöser)

- 09:38 „1. Ja“ (Link-Knopf über alle Karten bauen) und „2. Ja“ (Bestandsliste der Seiten zuerst nur ansehen und auflisten): beides erledigt.
- 10:04 „1. Ja“ (Liste der Seiten durchgehen, später) und „2. Ja“ (Gesprächsverläufe ansehen): angesehen, Ergebnis siehe oben, nichts gelöscht.

## 4. Offen

Bei Roli:
- Die Seitenliste durchgehen, ankreuzen, was weg kann, „Liste kopieren“ und der Karte schicken. Dann verschiebt die Karte die Ordner nach `~/papierkorb-seiten/`, nicht löschen. Download-Pakete (Pachmayr, VOXTranscut) vorher prüfen, ob die Links noch genutzt werden.
- Handyprobe von V268 (Kette oben, „Alle Karten dieses Ordners“), dazu die Handyprobe von V262 bis V267 aus der letzten Übergabe.
- Frage 50 aus v14 (Zeilenkommentare nach dem Neuladen behalten, Empfehlung Nein) ist weiter unbeantwortet.

Frage an Roli, noch ohne Antwort (Nummern zählen im Gespräch weiter): Soll die Link-Sammlung zusätzlich dauerhaft in einer eigenen Datei auf dem Server festgehalten werden, damit die Links auch überleben, wenn Claude Code Verläufe irgendwann selbst aufräumt? Empfehlung der Karte: Ja, klein und sicher. Wenn Roli zustimmt: Index in `~/.hetzner-app/links-archiv.json`, `linkarchiv.alle` füllt und liest ihn, Rechte 600 nicht nötig (keine Geheimnisse), aber OAuth-Links mit Codes herausfiltern.

Bei der nächsten Karte, ohne Eile (aus v14, unverändert):
- Einfügungen mitten in einer Nachricht zeigen die Hülle `<pasted_content>` noch (nur am Textanfang entfernt).
- Ungeprüft am Handy: V259, breiter Bildschirm nach Schließen des Blatts, Tastatur über dem Kommentarfeld, „An die Karte senden“ mit laufender Karte.
- Befehlsliste in V264 veraltet, wenn Claude Code neue Befehle bekommt.
- Aus der Vorkarte: „Im Verlauf suchen“ an echter Karte, Safari, Cron 04:20 der Übersetzung bei Lorenz und Lea, das verwaiste Etikett `skills/mein-gin-tonic-helfer` nicht ohne Rolis Wort löschen.
- Im Projektordner liegt eine ungesicherte Änderung an `UEBERGABE-LAUFEND.md`. Nicht von dieser Karte, nicht angefasst.

## 5. Nächster Schritt

Neue Karte mit „Übergabe lesen“. Zuerst `curl -s localhost:8787/api/version` (soll 268 melden). Dann auf Rolis Wort warten: seine angekreuzte Seitenliste, die Antwort zur Link-Datei und die Rückmeldung zur Handyprobe. Zuletzt vergebene Frage-Nummer in diesem Gespräch war 2 (in der Zählung der Karte), die Gesamtzählung aus v14 stand bei 53; die nächste Frage bekommt die 54 oder, falls Roli anders zählt, die Nummer, die er nennt.
