# Project Handoff: Hetzner-App (Relay)

Version: v16 (ersetzt v15 vom 30.11.)
Date: 2026-12-11, gegen 09:10
Prepared by: Claude (Karte Hetzner-App 29), automatisch vor Cache-Ablauf

Die Wahrheit steht in `BAUBUCH.md` (Eintrag V269) und in `~/projekte/Brain/REGISTER.md`. Diese Datei fasst nur zusammen.

## 1. Stand

Relay V269 läuft (`/api/version` meldet 269), committet und auf `github main` gesichert. Register und Zweitgehirn (02 Projekte/Einzelstein Relay.md) sind nachgetragen. Nichts ist halb fertig.

## 2. Was in dieser Karte geschah (11.12.)

- 08:07 Übergabe v15 gelesen und gegen Git, Baubuch, Register geprüft.
- 08:11 Roli schickte zwei Bilder: `/status` in Distilmind 26 („Auto mode server: Disabled“) und die Telegram-Meldung der Neuerungs-Wache, dazu die Frage, welche Karte für die News zuständig ist.
- Antwort: Die Wache ist ein Cron-Auftrag ohne eigene Karte (`Brain/werkzeug/claude-neues.sh`, 06:50) und gehört zum Brain (zurzeit Brain 82). An Brain 82 gemeldet: `korb.py` fehlt in den allowedTools; nichts geändert.
- Relay-Meldung „HTTP 502“ um 06:15: Im Dienst-Protokoll kein Absturz und kein Neustart, Ursache unbekannt.
- V269: `linkarchiv.py` sichert alle Links dauerhaft in `~/.hetzner-app/links-archiv.json` (Rechte 600, Anmelde-Links bleiben draußen), Cron 04:30, Protokoll `~/logs/links-archiv.log`. Erstlauf 489 Links aus 23 Ordnern. Grund: `cleanupPeriodDays` ist nicht gesetzt, alte Gespräche werden nach 30 Tagen weggeräumt.

## 3. Beschlüsse (mit Auslöser)

- 11.12. 08:11 „54. Ja“: Link-Sammlung dauerhaft in eigener Datei. Erledigt (V269).
- Im selben Satz „hacke ich ab“: Roli will die Seitenliste ankreuzen (Aufgabe 55).

## 4. Offen

Bei Roli:
- 55: Seitenliste ankreuzen (https://seiten-roli.65-21-246-222.sslip.io/aufraeumen-seiten/), „Liste kopieren“ und der Karte schicken. Dann Ordner nach `~/papierkorb-seiten/` verschieben, nicht löschen. Download-Pakete (Pachmayr, VOXTranscut) vorher prüfen, ob die Links noch genutzt werden.
- 56: Karten jetzt schon auf den serverseitigen Prüfer des Auto-Modus umstellen (`CLAUDE_CODE_AUTO_MODE_SERVER=1`)? Empfehlung Nein, kein Abschalt-Datum genannt.
- 50: Zeilenkommentare nach dem Neuladen behalten? Empfehlung Nein (so gebaut).
- Handyprobe V262 bis V269.
- Hinweis gegeben: In Distilmind 26 war die Statusanzeige offen, dort Esc tippen.

Ohne Eile (unverändert):
- Einfügungen mitten in einer Nachricht zeigen die Hülle `<pasted_content>` noch.
- Ungeprüft am Handy: V259, breiter Bildschirm nach Schließen des Blatts, Tastatur über dem Kommentarfeld, „An die Karte senden“ mit laufender Karte.
- Befehlsliste in V264 veraltet, wenn Claude Code neue Befehle bekommt.
- Bei Lorenz und Lea kein Cron für das Link-Archiv (dort sichert nur das Öffnen des Blatts).
- Aus der Vorkarte: „Im Verlauf suchen“ an echter Karte, Safari, Cron 04:20 der Übersetzung bei Lorenz und Lea, das verwaiste Etikett `skills/mein-gin-tonic-helfer` nicht ohne Rolis Wort löschen.
- `UEBERGABE-LAUFEND.md` liegt unversioniert im Ordner, nicht von dieser Karte.

## 5. Nächster Schritt

Neue Karte mit „Übergabe lesen“. Zuerst `curl -s localhost:8787/api/version` (soll 269 melden), dann auf Rolis angekreuzte Liste warten. Die nächste Frage bekommt die Nummer 57.
