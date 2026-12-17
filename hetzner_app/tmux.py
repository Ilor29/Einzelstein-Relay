"""Alles, was mit tmux zu tun hat.

Die Sitzungen leben in tmux, nicht in diesem Dienst. Startet der Dienst neu,
laufen die Sitzungen weiter — genau deshalb kann man am Rechner anfangen und
am Handy weitermachen.
"""

from __future__ import annotations

import asyncio
import os
import shlex
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

# tmux-Sitzungen dieser App tragen alle dieses Präfix, damit wir fremde
# tmux-Sitzungen des Benutzers nicht anfassen.
PREFIX = "hz-"

# Unser eigener tmux-Server.
#
# Ohne das erbt tmux den Server dessen, der es gerade aufruft — und Claude Code
# läuft selbst in tmux. Ruft man tmux von dort aus auf, landet die Sitzung auf
# einem ganz anderen Server als dem, in dem der Dienst nachsieht. Genau daran
# ist die App zuerst gescheitert: Die Sitzungen waren da, nur eben woanders.
#
# Mit einem festen Namen sehen Dienst, Skripte und Handy immer dasselbe.
SOCKET = "hz"

# Trennt die Felder in der tmux-Ausgabe. Ein Zeichen, das in Sitzungsnamen
# und Pfaden nicht vorkommt.
SEP = "\x1f"


class TmuxError(RuntimeError):
    pass


@dataclass
class TmuxSession:
    name: str          # so, wie die App sie nennt (die "Kennung")
    cwd: str
    created: int       # Unix-Zeit
    last_activity: int
    attached: bool
    eigen: bool = True  # von dieser App angelegt — oder eine fremde Sitzung?


def _sockets() -> list[str]:
    """Alle tmux-Server dieses Benutzers.

    Nicht nur unserer: Auf dem Server laufen auch andere tmux-Sitzungen — die,
    in der Claude Code selbst sitzt, zum Beispiel. Die will man am Handy
    genauso öffnen und vorlesen lassen können.
    """
    ordner = Path(f"/tmp/tmux-{os.getuid()}")
    if not ordner.is_dir():
        return []
    return sorted(p.name for p in ordner.iterdir() if p.is_socket())


def _zerlegen(kennung: str) -> tuple[str, str]:
    """Aus der Kennung der App wird ein tmux-Server und ein Sitzungsname.

    Eigene Sitzungen heißen schlicht "willkommen" und liegen auf unserem
    Server unter "hz-willkommen". Fremde tragen ihren Server im Namen:
    "hetzner-app:claude".
    """
    if ":" in kennung:
        socket, name = kennung.split(":", 1)
        return socket, name
    return SOCKET, PREFIX + kennung


def _run(*args: str, socket: str = SOCKET) -> str:
    result = subprocess.run(
        ["tmux", "-L", socket, *args],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        stderr = result.stderr.strip()
        # Läuft noch kein tmux-Server, ist das kein Fehler, sondern heißt
        # schlicht: keine Sitzungen. Beim ersten Start ist das der Normalfall.
        # Kleingeschrieben verglichen — tmux formuliert es mal so, mal so.
        harmlos = ("no server running", "no such file or directory")
        if any(satz in stderr.lower() for satz in harmlos):
            return ""
        raise TmuxError(f"tmux {' '.join(args)}: {stderr}")
    return result.stdout


def list_sessions(auch_fremde: bool = True) -> list[TmuxSession]:
    """Alle Sitzungen — unsere eigenen und, wenn gewünscht, auch die fremden.

    Fremd sind zum Beispiel die Sitzungen, in denen Claude Code selbst läuft.
    Auch die will man am Handy öffnen und sich vorlesen lassen können.
    """
    fmt = SEP.join([
        "#{session_name}",
        # Der Ordner, in dem gerade gearbeitet wird — nicht der, in dem die
        # Sitzung einst erzeugt wurde. Bei fremden Sitzungen ist Letzterer
        # oft schlicht "/", und dann legt man Dateien im Wurzelverzeichnis an.
        "#{pane_current_path}",
        "#{session_created}",
        "#{session_activity}",
        # session_activity bleibt bei einer Sitzung, an der kein Fenster
        # hängt, auf der Startzeit stehen — obwohl Claude drinnen munter
        # schreibt. window_activity zählt weiter. Wir nehmen das Jüngere von
        # beiden (Rolis Fund 01.09.: Pachmayr galt als still, und die
        # Gesprächs-Erkennung hängte seine Mitschrift dem Nachbarn an).
        "#{window_activity}",
        "#{session_attached}",
    ])

    sessions: list[TmuxSession] = []
    sockets = _sockets() if auch_fremde else [SOCKET]

    for socket in sockets:
        try:
            out = _run("list-sessions", "-F", fmt, socket=socket)
        except TmuxError:
            continue

        for line in out.splitlines():
            if not line.strip():
                continue
            try:
                name, path, created, activity, fenster, attached = line.split(SEP)
            except ValueError:
                continue
            if fenster.isdigit():
                activity = max(int(activity), int(fenster))

            eigen = socket == SOCKET and name.startswith(PREFIX)
            if eigen:
                kennung = name[len(PREFIX):]
            elif socket == SOCKET:
                continue           # auf unserem Server nur unsere Sitzungen
            else:
                kennung = f"{socket}:{name}"

            sessions.append(TmuxSession(
                name=kennung,
                cwd=path,
                created=int(created),
                last_activity=int(activity),
                attached=attached != "0",
                eigen=eigen,
            ))

    return sessions


def exists(name: str) -> bool:
    return any(s.name == name for s in list_sessions())


# Wie lange nach dem Start ein Fehlschlag noch als "Fortsetzen ging nicht"
# gilt. "No conversation found" kommt nach ein, zwei Sekunden.
_RUECKFALL_S = 20


def _mit_rueckfall(erst: str, dann: str) -> str:
    """Shell-Zeile: erst fortsetzen; nur wenn das SOFORT scheitert, frisch starten.

    Bis V225 stand hier "resume || continue || frisch". Das || fragt aber nicht,
    WANN der erste Claude mit Fehler endete: Stürzte er nach Stunden ab (etwa
    Speichermangel), startete die Shell von selbst --continue, und das nimmt
    das jüngste Gespräch des Ordners, also womöglich das der Nachbarkarte.
    Jetzt gilt der Rückfall nur in den ersten Sekunden, und er geht immer auf
    ein frisches Gespräch, nie auf --continue hinter einer bekannten Kennung.
    Endet Claude später, endet das Terminal, und die Karte steht ehrlich als
    abgestürzt in der Liste; Antippen setzt dann genau ihr Gespräch fort.
    """
    return (
        f"t=$(date +%s); {erst}; r=$?; "
        f"if [ $r -ne 0 ] && [ $(( $(date +%s) - t )) -lt {_RUECKFALL_S} ]; "
        f"then {dann}; fi"
    )


def create(
    name: str,
    cwd: str,
    first_prompt: str | None = None,
    ohne_rueckfragen: bool = False,
    fortsetzen: bool = False,
    gespraech: str = "",
    modell: str = "",
    abzweigen_von: str = "",
) -> str:
    """Startet Claude Code in einer neuen, dauerhaften tmux-Sitzung.

    Mit abzweigen_von (Gesprächs-Kennung einer anderen Karte) startet die
    Sitzung als Kopie dieses Gesprächs bis zum jetzigen Punkt (Fork, Baustein 4):
    --resume <alt> --fork-session --session-id <neu>. Die neue Kennung geben wir
    selbst vor, so wissen wir sofort, welche Mitschrift zur Kopie gehört.

    Liefert die Gesprächs-Kennung, unter der Claude Code die Mitschrift
    ablegt — bei einem frischen Start vergeben WIR sie (--session-id), damit
    die App von der ersten Sekunde an weiß, welche Datei zu diesem Terminal
    gehört. Beim Fortsetzen bleibt es die alte (leer, wenn unbekannt).

    Mit ohne_rueckfragen läuft Claude im Modus "fragt nie" — er führt auch
    Befehle ohne Rückfrage aus. Das lässt sich nur beim Start setzen, nicht
    später umschalten, darum steckt es hier.

    Mit fortsetzen wacht eine schlafen gelegte Sitzung wieder auf: Claude
    setzt ihr Gespräch fort statt leer anzufangen. Ist die Gesprächs-Kennung
    (gespraech, der Mitschrift-Dateiname) bekannt, wird GENAU dieses Gespräch
    fortgesetzt (--resume) — wichtig, sobald in einem Ordner mehrere Gespräche
    leben: --continue nähme blind das jüngste, auch ein fremdes. Ohne Kennung
    bleibt --continue. Scheitert das Fortsetzen sofort (Gespräch gelöscht,
    Ordner leer), startet ein frisches Gespräch, siehe _mit_rueckfall().
    """
    if exists(name):
        raise TmuxError(f"Eine Sitzung namens {name!r} läuft bereits.")

    befehl = "claude --dangerously-skip-permissions" if ohne_rueckfragen else "claude"
    # Jede Karte trägt ihren Namen auch als Sitzungsnamen (--name). Erst damit sehen sich
    # die Sitzungen gegenseitig (/list-agents) und das Brain kann einer Karte eine
    # Nachricht schicken oder erfahren, wenn sie fertig ist (Doku-Auswertung 05.09.2026).
    befehl = f"{befehl} --name {shlex.quote(name)}"
    # Das Modell, mit dem die Karte startet (V191). Ohne Angabe nähme Claude Code
    # die Voreinstellung des Kontos, und die steht seit Rolis /model-Wahl auf dem
    # teuersten Modell. Neue Karten fangen mit Sonnet an und wechseln bei Bedarf
    # über das Modell-Blatt hoch; beim Aufwecken bleibt das gemerkte Modell.
    if modell:
        befehl = f"{befehl} --model {shlex.quote(modell)}"
    kennung = ""
    sicher_alt = "".join(c for c in abzweigen_von if c.isalnum() or c == "-")
    if sicher_alt:
        kennung = str(uuid.uuid4())
        befehl = f"{befehl} --resume {sicher_alt} --fork-session --session-id {kennung}"
    elif not fortsetzen:
        kennung = str(uuid.uuid4())
        befehl = f"{befehl} --session-id {kennung}"
    if fortsetzen:
        # shlex wäre hier Overkill: Die Kennung ist ein Dateiname aus Claude
        # Codes eigener Ablage (UUID) — zur Sicherheit trotzdem nur Erlaubtes.
        sicher = "".join(c for c in gespraech if c.isalnum() or c == "-")
        if sicher:
            befehl = _mit_rueckfall(f"{befehl} --resume {sicher}", befehl)
            kennung = sicher
        else:
            befehl = _mit_rueckfall(f"{befehl} --continue", befehl)

    _run(
        "new-session",
        "-d",                     # im Hintergrund, wir binden uns später an
        "-s", PREFIX + name,
        "-c", cwd,
        # Breit genug, dass Claude Code seine Statuszeile ausschreibt. Bei
        # 80 Zeichen kürzt es sie, und dann sehen wir nicht mehr, ob es
        # gerade arbeitet oder auf eine Antwort wartet.
        "-x", "120",
        "-y", "40",
        befehl,
    )

    # Damit mehrere Zuschauer (Handy und Rechner) unterschiedlich große
    # Fenster haben dürfen, ohne dass der kleinste alle anderen erdrosselt.
    _run("set-option", "-t", PREFIX + name, "aggressive-resize", "on", socket=SOCKET)

    # tmux' eigene Statusleiste ausblenden. Auf dem Handy ist jede Zeile
    # kostbar, und was sie anzeigt — Sitzungsname und Uhrzeit — steht in der
    # App ohnehin schon oben drüber.
    _run("set-option", "-t", PREFIX + name, "status", "off", socket=SOCKET)

    # Viel Verlauf aufheben. tmux merkt sich sonst nur 2000 Zeilen, und die
    # sind bei Claude Code in einer halben Stunde voll — dann kann man nicht
    # mehr nachlesen, was vorhin besprochen wurde.
    _run("set-option", "-t", PREFIX + name, "history-limit", "50000", socket=SOCKET)

    # Den ersten Auftrag tippt der Aufrufer selbst über send_text(), sobald
    # Claude Code Eingaben annimmt — siehe server.py, wo darauf gewartet wird.
    return kennung


def kill(name: str) -> None:
    socket, sitzung = _zerlegen(name)
    _run("kill-session", "-t", sitzung, socket=socket)


def eingabezeile_sichtbar(schirm: str) -> bool:
    """Zeigt der Bildschirm Claude Codes Eingabefeld?

    Normalerweise verrät es das Zeichen ❯. Steht aber eine lange Nachricht
    im Eingabefeld (17.12.2026: 143 Zeilen Text, nie abgeschickt), ist das
    Feld höher als das Fenster und die erste Zeile mit dem ❯ ist nach oben
    herausgerollt. Dann hielt die App die Karte für „startet noch“ und
    wies jede neue Nachricht ab. Die Statuszeile am unteren Rand mit
    „shift+tab to cycle“ steht nur, solange das Eingabefeld da ist.
    """
    if "❯" in schirm:
        return True
    fuss = "\n".join(schirm.rstrip().splitlines()[-4:]).lower()
    return "shift+tab to cycle" in fuss


def warte_bis_bereit(name: str, sekunden: float = 30) -> bool:
    """Wartet, bis Claude Code seine Eingabezeile zeigt.

    Schickt man den ersten Auftrag zu früh, tippt man gegen ein Programm, das
    noch startet — der Text landet im Nichts, und die Sitzung steht mit leerem
    Bildschirm da.
    """
    frist = time.monotonic() + sekunden
    while time.monotonic() < frist:
        try:
            if eingabezeile_sichtbar(capture(name, lines=None)):
                return True
        except TmuxError:
            pass
        time.sleep(0.4)
    return False


# Die Tastenhilfe unter dem Nebenfrage-Fenster endet immer so, ob die Antwort
# noch entsteht („Answering…“) oder schon dasteht.
_NEBENFRAGE_FUSS = "esc to close"


def nebenfrage_lesen(name: str) -> dict | None:
    """Liest das offene Nebenfrage-Fenster (/btw) vom Bildschirm.

    Claude Code schreibt Nebenfragen und ihre Antworten NICHT ins Protokoll,
    aus dem die App den Verlauf baut; es gibt sie nur auf dem Schirm. Das
    Fenster zeigt auch frühere Nebenfragen, die neueste steht unten. Ist kein
    Fenster offen, kommt None zurück.
    """
    try:
        zeilen = capture(name, lines=None).rstrip().splitlines()
    except TmuxError:
        return None
    fuss = next(
        (i for i in range(len(zeilen) - 1, max(-1, len(zeilen) - 13), -1)
         if _NEBENFRAGE_FUSS in zeilen[i].lower()),
        None,
    )
    if fuss is None:
        return None
    start = next(
        (i for i in range(fuss - 1, -1, -1) if zeilen[i].strip().startswith("/btw ")),
        None,
    )
    if start is None:
        return {"frage": "", "antwort": "", "fertig": False}
    frage = zeilen[start].strip()[len("/btw "):].strip()
    rumpf = [z.strip() for z in zeilen[start + 1:fuss]]
    rumpf = [z for z in rumpf if z]
    # Solange die Antwort entsteht, steht dort nur eine Zeile „✽ Answering…“
    # (das Zeichen davor wechselt im Takt).
    entsteht = len(rumpf) <= 1 and any(z.endswith("Answering…") for z in rumpf)
    return {
        "frage": frage,
        "antwort": "" if entsteht else " ".join(rumpf),
        "fertig": not entsteht,
    }


def dialog_zustand(name: str) -> str:
    """Liegt gerade ein Auswahl-Dialog über der Eingabe?

    Claude Code legt gelegentlich einen Dialog über das Eingabefeld — die
    Einrichtungsfrage zum Auto-Modus etwa, oder die Vertrauensfrage beim
    ersten Öffnen eines Ordners. Solange so ein Dialog offen ist, landet
    alles, was die App tippt, im Dialog statt im Gespräch: Der Text
    versickert, das Enter klickt womöglich etwas an. Genau so hat der
    Brain-Chat am 17.08. Nachrichten verschluckt, ohne dass es wer merkte.

    Drei Antworten:
      "frei"       — die normale Eingabezeile, senden ist sicher.
      "abbrechbar" — ein Dialog, der laut eigener Fußzeile gefahrlos mit
                     Escape zu schließen ist ("Esc to cancel").
      "blockiert"  — ein Dialog, bei dem Escape schaden könnte (die
                     Vertrauensfrage etwa beendet bei Escape gleich ganz
                     Claude). Den muss ein Mensch beantworten.
      "anmeldung"  — der /login-Bildschirm. Auch er sagt "Esc to cancel",
                     aber Escape hieße hier "Login interrupted". Genau so
                     hat die App am 07.09. Rolis Anmeldeversuche vom Handy
                     sabotiert: Wächter drückt Escape, der eingefügte Code
                     landet danach als normale Chat-Nachricht.
    """
    try:
        schirm = capture(name, lines=None)
    except TmuxError:
        return "frei"
    # Nur der untere Rand zählt: Dort schreiben Dialoge ihre Tastenhilfe
    # hin. Weiter oben steht Gesprächstext, und der darf diese Worte
    # zitieren, ohne dass wir einen Dialog wittern.
    fuss = "\n".join(schirm.rstrip().splitlines()[-12:]).lower()
    # Das Antwortfenster einer Nebenfrage (/btw) VOR der Statuszeile prüfen:
    # Es liegt über der Eingabe, die Statuszeile darunter bleibt aber stehen.
    # Am 31.10. hielt der Wächter den Schirm darum für frei, und die nächste
    # Nachricht verschwand spurlos im Fenster (dort sind c und f sogar
    # Kurztasten für Kopieren und Abzweigen). Escape schließt es gefahrlos.
    if _NEBENFRAGE_FUSS in fuss:
        return "nebenfrage"
    if "shift+tab to cycle" in fuss:
        return "frei"  # die normale Statuszeile — kein Dialog liegt davor
    # Der Login-Bildschirm VOR dem Escape-Muster: Beide seiner Seiten (erst
    # "Select login method:", dann die OAuth-Adresse mit "Paste code here
    # if prompted >") enden mit "Esc to cancel" — wegdrücken bricht aber die
    # Anmeldung ab.
    if (
        "select login method" in fuss
        or "paste code here" in fuss
        # Auch die Fehlerseite nach einem abgelehnten Code gehört dazu —
        # sonst verschwände der Anmelde-Kasten der App genau dann, wenn
        # man einen zweiten Versuch braucht.
        or ("oauth error" in fuss and "press enter to retry" in fuss)
    ):
        return "anmeldung"
    # Die Vertrauensfrage ZUERST: Ihre Fußzeile sagt zwar "Esc to cancel",
    # aber Escape beendet hier gleich ganz Claude. Genau das ist am 28.08.
    # passiert — die App drückte den vermeintlich harmlosen Dialog weg und
    # riss damit die frisch angelegte Sitzung ab.
    if "trust this folder" in fuss or "trust the files" in fuss:
        return "vertrauensfrage"
    # Die Anmeldeseite eines MCP-Servers (/mcp, Server, „Authenticate“). Sie
    # wartet auf die Adresse, auf die der Browser nach der Anmeldung
    # umleitet. Escape hieße hier „zurück“ und bräche den Anlauf ab; am
    # 20.11. landete Rolis nächste Nachricht im /mcp-Fenster und schloss es.
    if "paste the url from your browser" in fuss and "enter to submit" in fuss:
        return "mcp-anmeldung"
    if "esc to cancel" in fuss:
        return "abbrechbar"
    # Das /mcp-Menü und seine Unterseiten sagen „Esc to close“ bzw. „Esc to
    # go back“. Bis V248 galten sie als frei, und die nächste Nachricht wurde
    # ins Menü getippt (Medienwerk 175, 20.11.: „MCP dialog dismissed“).
    if "esc to close" in fuss or "esc to go back" in fuss:
        return "abbrechbar"
    if "enter to continue" in fuss or "enter to confirm" in fuss:
        return "blockiert"
    return "frei"


def vertrauensfrage_beantworten(name: str) -> bool:
    """Beantwortet Claude Codes Vertrauensfrage mit „Yes, I trust this folder".

    Die App öffnet nur Ordner, die der Nutzer selbst angelegt oder gewählt
    hat — die Frage ist hier also immer ein Ja. Vorgewählt ist allerdings
    „No, exit", darum erst hinunter zur Ja-Zeile, dann Enter.
    """
    for _ in range(3):
        if dialog_zustand(name) != "vertrauensfrage":
            return True
        try:
            schirm = capture(name, lines=None)
        except TmuxError:
            return False
        gewaehlt = next((z for z in schirm.splitlines() if "❯" in z), "")
        if "trust" not in gewaehlt.lower():
            send_key(name, "Down")
            time.sleep(0.3)
        send_key(name, "Enter")
        time.sleep(1.2)
    return dialog_zustand(name) != "vertrauensfrage"


# Ein einzelnes send-keys-Argument kappt der Kernel bei rund 128 KB
# (MAX_ARG_STRLEN). Ein langer Text — etwa ein eingefügter Artikel — scheiterte
# dann mit "Argument list too long", und der Aufrufer bekam einen 500er. Darum
# zerlegen wir in Stücke. 8000 Zeichen sind selbst bei 4 Byte je Zeichen noch
# weit unter der Grenze.
_SENDE_STUECK = 8000

# Ein Text, ein Stück Arbeit: Ohne die Sperre könnten zwei gleichzeitige
# Sende-Aufrufe (Eingabe + Schnellbefehl, zwei Geräte) ihre Stücke im
# Eingabepuffer verzahnen — und bei Claude käme ein zusammengewürfelter Text
# an. Vor der Stückelung war ein Senden ein einziger tmux-Aufruf und damit
# von selbst atomar; die Sperre stellt genau das wieder her.
_sende_sperre = threading.Lock()


def send_text(name: str, text: str) -> None:
    """Schickt Text an die Sitzung, so als hätte man ihn getippt.

    Auch sehr lange Texte: Sie werden in Stücke zerlegt und nacheinander
    geschickt — tmux reiht sie im Eingabepuffer nahtlos aneinander, das Ergebnis
    ist dasselbe, als käme alles auf einmal. Zerteilt wird nach Zeichen, nie
    mitten in einem Mehr-Byte-Zeichen.
    """
    if not text:
        return
    socket, sitzung = _zerlegen(name)
    with _sende_sperre:
        for anfang in range(0, len(text), _SENDE_STUECK):
            stueck = text[anfang:anfang + _SENDE_STUECK]
            _run("send-keys", "-t", sitzung, "-l", stueck, socket=socket)


def send_key(name: str, key: str) -> None:
    """Schickt eine Sondertaste, z.B. 'Enter', 'Escape', 'C-c', 'Up'."""
    socket, sitzung = _zerlegen(name)
    _run("send-keys", "-t", sitzung, key, socket=socket)


def capture(name: str, lines: int | None = 200, verbunden: bool = False) -> str:
    """Liest den Inhalt der Sitzung als Text.

    Mit `lines` bekommst du so viele Zeilen Verlauf dazu — das brauchen wir
    fürs Vorlesen. Mit `lines=None` nur den sichtbaren Bildschirm, und das ist
    der entscheidende Unterschied: Nur dort verrät die Fußzeile, ob Claude
    gerade arbeitet. Im Verlauf stehen alte Kreisel-Zeilen für immer herum
    und würden jede Sitzung auf ewig als "läuft" ausweisen.

    Mit `verbunden` fügt tmux umbrochene Zeilen wieder zusammen (-J). Das
    braucht, wer nach etwas sucht, das länger ist als eine Terminalzeile —
    eine lange Web-Adresse etwa zerfällt sonst in zwei Hälften, und kein
    Muster der Welt findet sie wieder.
    """
    socket, sitzung = _zerlegen(name)
    args = ["capture-pane", "-p", "-t", sitzung]
    if verbunden:
        args.append("-J")
    if lines is not None:
        args += ["-S", f"-{lines}"]
    return _run(*args, socket=socket)


async def attach(name: str, cols: int, rows: int) -> asyncio.subprocess.Process:
    """Bindet sich an eine Sitzung an und liefert den Prozess zurück.

    Die Ein- und Ausgabe läuft über Pipes; der Aufrufer verbindet sie mit dem
    WebSocket. Jeder Zuschauer bekommt seinen eigenen Anbindungs-Prozess.
    """
    socket, sitzung = _zerlegen(name)

    # Ohne echtes Terminal wüsste tmux die Fenstergröße nicht. Wir schummeln
    # eins herbei, indem wir die Größe explizit mitgeben.
    cmd = (
        f"stty cols {int(cols)} rows {int(rows)}; "
        f"exec tmux -L {shlex.quote(socket)} attach-session -t {shlex.quote(sitzung)}"
    )

    # TERM sagt tmux, was für ein Terminal am anderen Ende sitzt. Fehlt es,
    # weiß tmux nicht, wie es den Bildschirm zeichnen soll, und bricht mit
    # "terminal does not support clear" ab — der Dienst läuft nämlich unter
    # systemd, und das setzt kein TERM. Im Browser sitzt xterm.js, also sagen
    # wir genau das.
    umgebung = {**os.environ, "TERM": "xterm-256color"}

    return await asyncio.create_subprocess_exec(
        "script", "-q", "-c", cmd, "/dev/null",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=umgebung,
    )


# Die Größe, mit der jede Sitzung angelegt wird (siehe create: -x 120 -y 40).
STANDARD_BREITE, STANDARD_HOEHE = 120, 40


def fenster_zuruecksetzen(name: str) -> None:
    """Nach dem letzten Zuschauer die Standardgröße wiederherstellen.

    Schaut man vom Handy ins Terminal, schrumpft tmux das Fenster auf die
    Handybreite — und lässt es so, auch wenn der Zuschauer längst weg ist
    (Rolis Brain stand auf 52 Zeichen). In der Breite kürzt Claude Code seine
    Fußzeile mit „…", und der Hinweis „esc to interrupt", an dem wir
    erkennen, dass Claude arbeitet, steht nie auf dem Schirm: Die App hält
    Claude für fertig, der Denk-Balken verschwindet, die Antwort kommt
    „nie". Also: Ist niemand mehr dran, zurück auf 120×40.
    """
    socket, sitzung = _zerlegen(name)
    if socket != SOCKET:
        return
    try:
        clients = _run("list-clients", "-t", sitzung, socket=socket).strip()
    except TmuxError:
        return
    if clients:
        return                      # es schaut noch jemand zu
    try:
        _run("resize-window", "-t", sitzung, "-x", str(STANDARD_BREITE),
             "-y", str(STANDARD_HOEHE), socket=socket)
    except TmuxError:
        pass


def resize(name: str, cols: int, rows: int) -> None:
    socket, sitzung = _zerlegen(name)
    # Fremde Sitzungen nicht umgrößen: Dort sitzt womöglich noch jemand am
    # Rechner davor, und dem würde der Bildschirm unter den Händen wegrutschen.
    if socket != SOCKET:
        return
    _run("resize-window", "-t", sitzung, "-x", str(cols), "-y", str(rows), socket=socket)
