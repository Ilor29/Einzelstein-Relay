# Project Handoff: Hetzner-App (Relay)

Version: v17 (ersetzt v16 vom 11.12.)
Date: 2026-12-13, gegen 14:40
Prepared by: Claude, automatisch vor Cache-Ablauf

Die Wahrheit steht in `BAUBUCH.md` (Eintrag V270) und in `~/projekte/Brain/REGISTER.md`. Diese Datei fasst nur zusammen.

## 1. Stand

Relay V270 läuft (`/api/version` meldet 270), committet (cc1e23d) und auf `github main` gesichert. Baubuch, Register und Zweitgehirn (02 Projekte/Einzelstein Relay.md) sind nachgetragen. Nichts ist halb fertig.

## 2. Was in dieser Karte geschah (13.12.)

- Übergabe v16 gelesen, Stand passte.
- Roli 14:19: „ich habe festgestellt dass ich keine Videos hochladen kann“, die in der Galerie liegen; Fotos gehen.
- V270: Kachel heißt „Fotos, Videos“, Galerie-Feld nimmt auch Videos (über den Datei-Weg, bis 200 MB), Teilen-Manifest nimmt `video/*`. Im Browser mit nachgestelltem Hochladen geprüft, nicht am Handy.
- Beim Prüfen der Caddy-Grenze kamen zwei interne Tor-Geheimnisse in die Befehlsausgabe (nirgends weitergeschrieben, Roli ist informiert). Künftig nur die gesuchten Zeilen aus der Caddyfile holen.

## 3. Beschlüsse (mit Auslöser)

- 13.12. 14:19 (Diktat) Videos aus der Galerie sollen hochladbar sein. Erledigt (V270).
- 13.12. 14:19 „ja da machen wir gleich noch weiter“: bezieht sich auf die Seitenliste (Frage 57, damit beantwortet).

## 4. Offen

Bei Roli:
- 58: Am Handy App neu laden und ein Video anhängen (Empfehlung Ja).
- 55: Seitenliste ankreuzen (https://seiten-roli.65-21-246-222.sslip.io/aufraeumen-seiten/), „Liste kopieren“ und der Karte schicken. Dann Ordner nach `~/papierkorb-seiten/` verschieben, nicht löschen. Download-Pakete (Pachmayr, VOXTranscut) vorher prüfen, ob die Links noch genutzt werden.
- 56: Karten jetzt schon auf den serverseitigen Prüfer des Auto-Modus umstellen? Empfehlung Nein.
- 50: Zeilenkommentare nach dem Neuladen behalten? Empfehlung Nein (so gebaut).
- Handyprobe V262 bis V270.

Ohne Eile (unverändert):
- Einfügungen mitten in einer Nachricht zeigen die Hülle `<pasted_content>` noch.
- Ungeprüft am Handy: V259, breiter Bildschirm nach Schließen des Blatts, Tastatur über dem Kommentarfeld, „An die Karte senden“ mit laufender Karte.
- Befehlsliste aus V264 veraltet, wenn Claude Code neue Befehle bekommt.
- Bei Lorenz und Lea kein Cron für das Link-Archiv.
- „Im Verlauf suchen“ an echter Karte, Safari, Cron 04:20 der Übersetzung bei Lorenz und Lea, das verwaiste Etikett `skills/mein-gin-tonic-helfer` nicht ohne Rolis Wort löschen.
- `UEBERGABE-LAUFEND*.md` sind von anderer Stelle geändert, nicht von dieser Karte committet.

## 5. Nächster Schritt

Neue Karte mit „Übergabe lesen“. Zuerst `curl -s localhost:8787/api/version` (soll 270 melden), dann Rolis Video-Probe abfragen und auf die angekreuzte Seitenliste warten. Die nächste Frage bekommt die Nummer 59.
