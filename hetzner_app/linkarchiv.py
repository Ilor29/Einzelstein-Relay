"""Alle Links aller Gespräche eines Projektordners (V268).

Der Link-Knopf in der Karte sammelt bisher nur im Browser und nur für diese
eine Karte. Wechselt Roli die Karte (neues Gespräch im selben Ordner), steht
der Mockup- oder Film-Link nur noch im alten Verlauf. Die Gesprächsdateien
unter ~/.claude/projects bleiben aber liegen, auch wenn die Karte längst
zu ist. Aus ihnen liest dieses Modul alle Links aus Claudes Antworten.

Gelesen wird je Datei nur, was seit dem letzten Mal dazukam (Merkpunkt =
Byte-Stelle), und nur Zeilen, die eine Claude-Antwort sind und „http“
enthalten. So bleibt es auch bei Hunderten Megabyte billig.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import threading
from pathlib import Path

from . import mitschrift

# Dauerhafte Sammlung (V269): Claude Code räumt Gesprächsdateien nach einiger
# Zeit selbst weg, die Links sollen das überleben.
ARCHIV = Path.home() / ".hetzner-app" / "links-archiv.json"

# Adressen mit Anmelde-Codes oder Schlüsseln kommen nicht ins Archiv.
_GEHEIM = re.compile(
    r"[?&#](code|token|access_token|refresh_token|id_token|key|api_key|apikey|"
    r"secret|client_secret|password|passwort|sig|signature|x-amz-signature|state)="
    r"|^https?://[^/?#]*@",
    re.IGNORECASE,
)

# Gleiche Erkennung wie linksAusText in web/app.js: Markdown-Links mit
# Anzeigetext, sonst nackte Adressen.
_MUSTER = re.compile(
    r"\[([^\]\n]+)\]\((https?://[^)\s]+)\)|(https?://[^\s<>\"'`\])]+)"
)

# je Datei: Byte-Stelle bis wohin gelesen, und die gefundenen Links
_gemerkt: dict[Path, dict] = {}
_sperre = threading.Lock()


def links_aus_text(text: str) -> list[tuple[str, str]]:
    funde = []
    for m in _MUSTER.finditer(text):
        url = (m.group(2) or m.group(3) or "").rstrip(".,;:!?*")
        if len(url) > 10:
            funde.append((url, m.group(1) or ""))
    return funde


def _datei_lesen(pfad: Path) -> list[dict]:
    try:
        groesse = pfad.stat().st_size
    except OSError:
        return []

    stand = _gemerkt.get(pfad) or {"gelesen": 0, "links": []}
    if groesse < stand["gelesen"]:
        stand = {"gelesen": 0, "links": []}          # andere Datei geworden
    if groesse == stand["gelesen"]:
        _gemerkt[pfad] = stand
        return stand["links"]

    try:
        with pfad.open("rb") as f:
            f.seek(stand["gelesen"])
            neu = f.read()
    except OSError:
        return stand["links"]

    schluss = neu.rfind(b"\n")
    if schluss < 0:
        return stand["links"]                         # Zeile noch nicht fertig

    for zeile in neu[: schluss + 1].split(b"\n"):
        # Billiger Vorfilter, bevor JSON geparst wird.
        if b"http" not in zeile or b'"assistant"' not in zeile:
            continue
        try:
            eintrag = json.loads(zeile.decode(errors="replace"))
        except json.JSONDecodeError:
            continue
        if eintrag.get("isSidechain") or eintrag.get("type") != "assistant":
            continue
        nachricht = eintrag.get("message")
        if not isinstance(nachricht, dict):
            continue
        text = mitschrift._text_aus(nachricht.get("content"))
        if not text:
            continue
        zeit = eintrag.get("timestamp", "")
        for url, wort in links_aus_text(text):
            stand["links"].append({"url": url, "wort": wort, "zeit": zeit})

    stand["gelesen"] += schluss + 1
    _gemerkt[pfad] = stand
    return stand["links"]


def _aus_gespraechen(ordner: Path) -> dict[str, dict]:
    erste: dict[str, dict] = {}
    with _sperre:
        for pfad in ordner.glob("*.jsonl"):
            for fund in _datei_lesen(pfad):
                _einordnen(erste, {**fund, "karte": "", "gespraech": pfad.stem})
    return erste


def _einordnen(erste: dict[str, dict], fund: dict) -> None:
    """Je Adresse ein Eintrag: früheste Zeit, Anzeigetext und Kartenname bleiben."""
    vorher = erste.get(fund["url"])
    if vorher is None:
        erste[fund["url"]] = dict(fund)
        return
    alt, neu = (vorher, fund) if vorher["zeit"] <= fund["zeit"] else (fund, vorher)
    erste[fund["url"]] = {
        **alt,
        "wort": alt["wort"] or neu["wort"],
        "karte": alt["karte"] or neu["karte"],
    }


def _archiv_pflegen(kennung: str, funde: dict[str, dict]) -> dict[str, dict]:
    """Funde ins Archiv mischen und alles zurückgeben, was es für den Ordner kennt.

    Dateisperre, weil Dienst und nächtlicher Lauf gleichzeitig schreiben können.
    Ein unlesbares Archiv wird nie überschrieben.
    """
    ARCHIV.parent.mkdir(parents=True, exist_ok=True)
    with open(ARCHIV.with_suffix(".sperre"), "w") as sperre:
        fcntl.flock(sperre, fcntl.LOCK_EX)
        try:
            archiv = json.loads(ARCHIV.read_text())
        except FileNotFoundError:
            archiv = {}
        except (OSError, json.JSONDecodeError):
            return funde
        gemerkt = archiv.get(kennung, {})
        gesamt = dict(gemerkt)
        for url, fund in funde.items():
            if not _GEHEIM.search(url):
                _einordnen(gesamt, fund)
        if gesamt != gemerkt:
            archiv[kennung] = gesamt
            neu = ARCHIV.with_suffix(".neu")
            with open(neu, "w", opener=lambda p, f: os.open(p, f, 0o600)) as f:
                json.dump(archiv, f, ensure_ascii=False)
            os.replace(neu, ARCHIV)
    return gesamt


def alle(cwd: str, namen: dict[str, str] | None = None) -> list[dict]:
    """Die Links aller Gespräche des Ordners, neueste zuerst, ohne Doppelte.

    namen: Gesprächs-Kennung → Name der Karte (falls die Karte noch lebt).
    Doppelt vorkommende Adressen (Claude Code kopiert beim Fortsetzen das
    Bisherige in die neue Datei) zählen einmal, mit der frühesten Zeit.
    """
    kennung = mitschrift._ordnername(cwd)
    ordner = mitschrift.PROJEKTE / kennung
    funde = _aus_gespraechen(ordner) if ordner.is_dir() else {}
    namen = namen or {}
    for fund in funde.values():
        fund["karte"] = namen.get(fund["gespraech"], "")
    # Angezeigt wird auch, was nicht ins Archiv darf, solange der Verlauf lebt.
    erste = _archiv_pflegen(kennung, funde)
    for fund in funde.values():
        if _GEHEIM.search(fund["url"]):
            _einordnen(erste, fund)
    return sorted(erste.values(), key=lambda l: l["zeit"], reverse=True)


def alles_sichern() -> int:
    """Alle Projektordner ins Archiv übernehmen (nächtlicher Lauf)."""
    anzahl = 0
    for ordner in mitschrift.PROJEKTE.iterdir():
        if ordner.is_dir():
            anzahl += len(_archiv_pflegen(ordner.name, _aus_gespraechen(ordner)))
            _gemerkt.clear()
    return anzahl


if __name__ == "__main__":
    print(f"{alles_sichern()} Links im Archiv")
