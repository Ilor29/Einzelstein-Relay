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

import json
import re
import threading
from pathlib import Path

from . import mitschrift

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


def alle(cwd: str, namen: dict[str, str] | None = None) -> list[dict]:
    """Die Links aller Gespräche des Ordners, neueste zuerst, ohne Doppelte.

    namen: Gesprächs-Kennung → Name der Karte (falls die Karte noch lebt).
    Doppelt vorkommende Adressen (Claude Code kopiert beim Fortsetzen das
    Bisherige in die neue Datei) zählen einmal, mit der frühesten Zeit.
    """
    ordner = mitschrift.PROJEKTE / mitschrift._ordnername(cwd)
    if not ordner.is_dir():
        return []
    namen = namen or {}

    erste: dict[str, dict] = {}
    with _sperre:
        for pfad in ordner.glob("*.jsonl"):
            for fund in _datei_lesen(pfad):
                vorher = erste.get(fund["url"])
                if vorher is None or fund["zeit"] < vorher["zeit"]:
                    erste[fund["url"]] = {
                        "url": fund["url"],
                        "wort": fund["wort"] or (vorher or {}).get("wort", ""),
                        "zeit": fund["zeit"],
                        "karte": namen.get(pfad.stem, ""),
                        "gespraech": pfad.stem,
                    }
                elif fund["wort"] and not vorher["wort"]:
                    vorher["wort"] = fund["wort"]

    return sorted(erste.values(), key=lambda l: l["zeit"], reverse=True)
