/* Hetzner-App — die Logik.
   Vier Ansichten, ein Terminal, ein Vorlese-Knopf. Kein Framework, kein
   Bauschritt: Datei ändern, Seite neu laden, fertig. */

// Welche Fassung im Handy läuft, entscheidet allein der Server: Er trägt seine
// Versionsnummer beim Ausliefern in die Seite ein und liefert die Seite nie aus
// dem Zwischenspeicher (siehe server.py:index). Stil und Logik hängen mit
// dieser Nummer im Namen daran — bei jedem Öffnen frisch. Darum braucht es hier
// keinen zweiten, fest eingebauten Zähler mehr, der mit dem Server auseinander-
// laufen und die App in eine Neulade-Schleife schicken konnte. Genau daran bist
// du immer wieder hängengeblieben.
const $ = (id) => document.getElementById(id);

const BREIT = window.matchMedia("(min-width: 1280px)");
const ANSICHTEN = ["anmeldung", "geraet", "liste", "sitzung", "neu", "einstellungen", "bibliothek", "routinen"];

function zeige(name) {
  // Am breiten Rechner steht die Kartenliste links neben dem Gespräch und rechts
  // die Spalte „Zur Hand“ (Roli 12.10.2026 „78. Ja“). Am Handy bleibt es bei einer Ansicht.
  const dreiSpalten = name === "sitzung" && BREIT.matches;
  for (const a of ANSICHTEN) $(`ansicht-${a}`).hidden = a !== name && !(dreiSpalten && a === "liste");
  document.body.classList.toggle("drei-spalten", dreiSpalten);
  $("zur-hand").hidden = !dreiSpalten;
  // Die geführte Einführung startet von selbst, wenn man eine Ansicht zum
  // ersten Mal betritt (Abschnitt Spotlight-Tour, ganz unten).
  tourVielleichtStarten(name);
}

// Aus einer Server-Antwort einen lesbaren Fehlersatz machen. FastAPI schickt
// bei einer Formularprüfung `detail` als LISTE von Objekten — landet die roh in
// einer Fehlermeldung, steht dort nur "[object Object]". Also die Klartext-Teile
// (`msg`) herausziehen.
function fehlerText(körper) {
  const d = körper?.detail;
  if (typeof d === "string") return d;
  if (Array.isArray(d)) {
    const saetze = d.map((f) => f?.msg).filter(Boolean);
    if (saetze.length) return saetze.join("; ");
  }
  return null;
}

async function api(pfad, optionen = {}) {
  const antwort = await fetch(`/api${pfad}`, {
    headers: { "Content-Type": "application/json" },
    ...optionen,
  });
  if (antwort.status === 401) {
    zeige("anmeldung");
    throw new Error("Nicht angemeldet.");
  }
  // 304 „nicht verändert" ist kein Fehler — der Aufrufer weiß, was er
  // damit anfängt (siehe ladeVerlauf).
  if (antwort.status === 304) return antwort;
  if (!antwort.ok) {
    const körper = await antwort.json().catch(() => ({}));
    throw new Error(fehlerText(körper) || `Fehler ${antwort.status}`);
  }
  return antwort;
}

// Zeitlimit für die Takt-Anfragen (Verlauf, Liste, Arbeitet-Claude …).
//
// Seit die Takte sich selbst weiterplanen (Akku-Stein 22.08.), hängt der
// nächste Takt an der Antwort des vorigen. Bleibt EINE Anfrage im Netz stecken
// — Funkloch, Netzwechsel, ein Handy, das die Verbindung halb einschläfert —,
// dann kommt nie ein nächster Takt: "Claude denkt nach" steht ewig, und die
// fertige Antwort erscheint erst, wenn du den Chat verlässt und neu öffnest.
// Mit dem Limit läuft so eine Anfrage nach 15 Sekunden ins Leere, der Takt
// merkt es als Fehler und macht einfach weiter.
function taktOptionen() {
  try {
    return { signal: AbortSignal.timeout(15000) };
  } catch {
    return {};   // sehr alte Browser: dann eben ohne Limit
  }
}

// --- Anmeldung mit Geräteschlüssel -------------------------------------------
//
// Kein Passwort. Das Gerät erzeugt sich ein Schlüsselpaar; der geheime Teil ist
// so angelegt, dass er sich nicht auslesen lässt — auch nicht von diesem Code.
// Angemeldet wird sich, indem das Gerät eine Zufallsaufgabe des Servers
// unterschreibt.

const SCHLUESSEL_LAGER = "hetzner-app-schluessel";

function b64(puffer) {
  return btoa(String.fromCharCode(...new Uint8Array(puffer)));
}

// Der Schlüssel lebt in der IndexedDB des Browsers. Dort dürfen auch Dinge
// liegen, die man nicht auslesen kann — im localStorage ginge das nicht.
function lager(modus, arbeit) {
  return new Promise((fertig, fehler) => {
    const anfrage = indexedDB.open("hetzner-app", 1);
    anfrage.onupgradeneeded = () => anfrage.result.createObjectStore("schluessel");
    anfrage.onerror = () => fehler(anfrage.error);
    anfrage.onsuccess = () => {
      const db = anfrage.result;
      const laden = db.transaction("schluessel", modus).objectStore("schluessel");
      const auftrag = arbeit(laden);
      auftrag.onsuccess = () => fertig(auftrag.result);
      auftrag.onerror = () => fehler(auftrag.error);
    };
  });
}

async function schluesselHolen() {
  let paar = await lager("readonly", (s) => s.get(SCHLUESSEL_LAGER));

  if (!paar) {
    // extractable: false — der geheime Schlüssel kann das Gerät nicht verlassen.
    paar = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"]
    );
    await lager("readwrite", (s) => s.put(paar, SCHLUESSEL_LAGER));
  }
  return paar;
}

async function oeffentlicherSchluessel(paar) {
  return b64(await crypto.subtle.exportKey("spki", paar.publicKey));
}

async function anmelden() {
  const paar = await schluesselHolen();

  const { aufgabe } = await (await fetch("/api/aufgabe")).json();

  const unterschrift = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    paar.privateKey,
    new TextEncoder().encode(aufgabe)
  );

  const antwort = await fetch("/api/anmelden", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ aufgabe, unterschrift: b64(unterschrift) }),
  });

  if (!antwort.ok) throw new Error("nicht freigeschaltet");
  return antwort.json();
}

async function zeigeSchluessel() {
  const paar = await schluesselHolen();
  $("schluessel").textContent = await oeffentlicherSchluessel(paar);
  zeige("geraet");
  erstKopplungAnbieten();
}

// Erst-Besucher-Kopplung: Ein frischer Server gehört noch niemandem — dann
// zeigt die Ansicht zusätzlich den großen Verbinden-Knopf (ohne Code). Ob die
// Tür offen ist, weiß nur der Server (kein Gerät eingetragen UND jung genug).
async function erstKopplungAnbieten() {
  const kasten = $("erst-kopplung");
  kasten.hidden = true;
  try {
    const { offen } = await (await fetch("/api/kopplung/offen")).json();
    kasten.hidden = !offen;
  } catch {
    // Auskunft nicht zu bekommen — dann eben nur der normale Code-Weg.
  }
}

$("knopf-erst-koppeln").addEventListener("click", async () => {
  const knopf = $("knopf-erst-koppeln");
  const fehler = $("erst-fehler");
  fehler.hidden = true;
  knopf.disabled = true;                 // kein Doppel-Tipp, keine zwei Versuche
  try {
    const schluessel = await oeffentlicherSchluessel(await schluesselHolen());
    const antwort = await fetch("/api/koppeln", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schluessel, code: "" }),
    });
    if (!antwort.ok) {
      const koerper = await antwort.json().catch(() => ({}));
      throw new Error(fehlerText(koerper) || "Das Verbinden hat nicht geklappt.");
    }
    nachAnmeldung();
  } catch (err) {
    knopf.disabled = false;
    fehler.hidden = false;
    fehler.textContent = istNetzfehler(err)
      ? "Keine Verbindung zum Server."
      : (err.message || "Das Verbinden hat nicht geklappt.");
    // Falls jemand schneller war: den Kasten neu bewerten.
    erstKopplungAnbieten();
  }
});

$("knopf-kopieren").addEventListener("click", async () => {
  const knopf = $("knopf-kopieren");
  try {
    await navigator.clipboard.writeText($("schluessel").textContent);
    knopf.textContent = "Kopiert ✓";
    setTimeout(() => (knopf.textContent = "Schlüssel kopieren"), 2000);
  } catch {
    // Kein Zugriff auf die Zwischenablage — dann markieren wir ihn eben.
    const bereich = document.createRange();
    bereich.selectNodeContents($("schluessel"));
    getSelection().removeAllRanges();
    getSelection().addRange(bereich);
    knopf.textContent = "Markiert — jetzt kopieren";
  }
});

$("knopf-nochmal").addEventListener("click", start);

// Freischalten per Kopplungscode: den öffentlichen Schlüssel dieses Geräts
// zusammen mit dem eingetippten Code an den Server geben. Stimmt der Code,
// trägt der Server das Gerät ein UND meldet es gleich an (Cookie) — danach
// geht es direkt in die Liste, ganz ohne Server-Kommandozeile.
$("koppel-formular").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fehler = $("koppel-fehler");
  fehler.hidden = true;
  const code = $("koppel-code").value.trim();
  if (!code) return;
  try {
    const schluessel = await oeffentlicherSchluessel(await schluesselHolen());
    const antwort = await fetch("/api/koppeln", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schluessel, code }),
    });
    if (!antwort.ok) {
      const koerper = await antwort.json().catch(() => ({}));
      throw new Error(fehlerText(koerper) || "Der Code stimmt nicht oder ist abgelaufen.");
    }
    nachAnmeldung();
  } catch (err) {
    fehler.hidden = false;
    fehler.textContent = istNetzfehler(err)
      ? "Keine Verbindung zum Server."
      : (err.message || "Das Freischalten hat nicht geklappt.");
  }
});

// --- Sitzungsübersicht -------------------------------------------------------

const ETIKETT = {
  running: "läuft",
  waiting: "wartet auf dich",
  idle: "ruht",
  sleeping: "schläft — antippen weckt",
  crashed: "abgestürzt — antippen setzt fort",
};

// „Diese Karte habe ich gerade angesehen." Der Server merkt sich das für alle
// Geräte; deshalb nicht in den Gerätespeicher. Ohne await und ohne Meldung:
// Klappt es nicht, leuchtet die Karte eben noch einmal — kein Grund, dem
// Nutzer dafür etwas anzuzeigen.
function gesehenMelden(name) {
  if (!name) return;
  api(`/sessions/${encodeURIComponent(name)}/gesehen`, { method: "POST" })
    .catch(() => { /* beim nächsten Öffnen wieder */ });
}

function alter(sekunden) {
  // Fehlt der Wert oder ist er keine Zahl, lieber gar nichts zeigen als
  // "vor NaN Min." auf der Karte.
  if (!Number.isFinite(sekunden)) return "";
  if (sekunden < 60) return "gerade eben";
  const minuten = Math.round(sekunden / 60);
  if (minuten < 60) return `vor ${minuten} Min.`;
  const stunden = Math.round(minuten / 60);
  if (stunden < 24) return `vor ${stunden} Std.`;
  const tage = Math.round(stunden / 24);
  return tage === 1 ? "gestern" : `vor ${tage} Tagen`;
}

// "krugmeister-website:krugmeister-website" ist kein Name, den ein Mensch
// lesen will. Steht überall dasselbe, sagen wir es einmal.
function lesbar(kennung) {
  const [server, sitzung] = kennung.split(":");
  if (!sitzung) return kennung;
  return server === sitzung ? server : `${server} · ${sitzung}`;
}

// Wie die Sitzung heißen soll: der selbstvergebene Name, sonst der technische.
function benannt(s) {
  return s.anzeige || lesbar(s.name);
}

function karte(sitzung) {
  const el = document.createElement("div");
  el.className = "karte" + (sitzung.pinned ? " angeheftet" : "")
    + (aktuelleSitzung?.name === sitzung.name ? " aktiv" : "");
  el.dataset.name = sitzung.name;
  el.innerHTML = `
    <div class="streifen"></div>
    <div class="zeile-oben">
      <span class="name"></span>
      <button class="nadel" aria-label="Anheften">
        <svg viewBox="0 0 24 24"><use href="#i-nadel"/></svg>
      </button>
      <button class="ungelesen-knopf" aria-label="Wieder als ungelesen markieren">
        <svg viewBox="0 0 24 24"><use href="#i-ungelesen"/></svg>
      </button>
      <button class="mond" aria-label="Sitzung schlafen legen — Speicher freigeben">
        <svg viewBox="0 0 24 24"><use href="#i-mond"/></svg>
      </button>
      <button class="archiv" aria-label="Ins Archiv stellen">
        <svg viewBox="0 0 24 24"><use href="#i-archiv"/></svg>
      </button>
      <button class="muell" aria-label="Sitzung endgültig löschen">
        <svg viewBox="0 0 24 24"><use href="#i-muell"/></svg>
      </button>
    </div>
    <div class="vorschau"></div>
    <div class="angaben">
      <span class="etikett"></span>
      <span class="wann"></span>
      <span class="terminals"></span>
    </div>
  `;
  // Zustand als CSS-Klasse — aber nur, wenn wir ihn kennen. Käme vom Server je
  // ein unbekannter Zustand, stünde sonst wörtlich "undefined" auf der Karte,
  // und ein interpolierter Wert im class-Attribut bricht das sonst eiserne
  // Muster "Daten nie in HTML-Vorlagen".
  const bekannt = Object.prototype.hasOwnProperty.call(ETIKETT, sitzung.state);
  if (bekannt) {
    el.querySelector(".streifen").classList.add(sitzung.state);
    el.querySelector(".etikett").classList.add(sitzung.state);
  }
  el.querySelector(".etikett").textContent = bekannt ? ETIKETT[sitzung.state] : "unbekannt";

  // Eine fertige Antwort, die du noch nicht offen hattest: Punkt an der Karte
  // und ein klares Etikett. Eine echte Rückfrage ("wartet auf dich") ist das
  // Dringendere und behält ihr eigenes Etikett.
  if (sitzung.ungelesen) {
    el.classList.add("ungelesen");
    if (sitzung.state === "idle") {
      el.querySelector(".etikett").textContent = "fertig — noch nicht gesehen";
      el.querySelector(".etikett").classList.add("frisch");
      el.querySelector(".streifen").classList.add("frisch");
    }
  }

  // Über textContent gesetzt, nicht über innerHTML — ein Sitzungsname oder
  // eine Terminalzeile darf kein HTML in die Seite schmuggeln.
  el.querySelector(".name").textContent = benannt(sitzung);

  // Ein Schild, mehrere Terminals: Im selben Projekt läuft Claude womöglich
  // auch am Rechner. Der Verlauf zeigt alles davon; getippt wird in eines.
  // Das soll man wenigstens sehen können.
  if (sitzung.terminals > 1) {
    el.querySelector(".terminals").textContent = `${sitzung.terminals} Terminals`;
  }
  el.querySelector(".vorschau").textContent = sitzung.preview || "—";
  el.querySelector(".wann").textContent = alter(sitzung.idleSeconds);

  // Eine schlafende oder abgestürzte Sitzung wacht beim Antippen erst auf:
  // Claude startet im alten Ordner und setzt das Gespräch fort — das
  // braucht einen Moment. Für beide Zustände gilt dasselbe, nur wie sie dort
  // hingekommen sind, unterscheidet sich (sanft eingeschlafen vs. abgerissen).
  const weckbar = sitzung.state === "sleeping" || sitzung.state === "crashed";
  el.addEventListener("click", async () => {
    if (!weckbar) {
      oeffneSitzung(sitzung);
      return;
    }
    try {
      melde("Ich wecke die Sitzung — einen Moment …");
      await api(`/sessions/${encodeURIComponent(sitzung.name)}/wecken`, { method: "POST" });
    } catch (err) {
      melde(err.message || "Das Aufwecken hat nicht geklappt.");
      return;
    }
    oeffneSitzung({ ...sitzung, state: "idle" });
    ladeListe();
  });

  // Zurück auf ungelesen — wie bei E-Mail. Nur sinnvoll, wenn die Karte
  // gerade NICHT leuchtet und auch nicht schläft; sonst steht der Knopf
  // bloß im Weg (Rolis Wunsch 11.09.).
  const wiederUngelesen = el.querySelector(".ungelesen-knopf");
  if (sitzung.ungelesen || weckbar) {
    wiederUngelesen.hidden = true;
  }
  wiederUngelesen.addEventListener("click", async (e) => {
    e.stopPropagation();   // sonst öffnet sich gleichzeitig die Sitzung
    try {
      await api(`/sessions/${encodeURIComponent(sitzung.name)}/ungelesen`, { method: "POST" });
      melde("Wieder als ungelesen markiert.");
      ladeListe();
    } catch (err) {
      melde(err.message);
    }
  });

  // Der Mond legt die Sitzung schlafen: Terminal weg, Speicher frei, Karte
  // bleibt. Nur bei eigenen, wachen Sitzungen — fremde fasst die App nicht an.
  const mond = el.querySelector(".mond");
  if (!sitzung.eigen || weckbar) {
    mond.hidden = true;
  }
  mond.addEventListener("click", async (e) => {
    e.stopPropagation();   // sonst öffnet sich gleichzeitig die Sitzung
    try {
      await api(`/sessions/${encodeURIComponent(sitzung.name)}/schlafen`, { method: "POST" });
      melde("Schläft — der Speicher ist frei. Antippen weckt sie wieder.");
      ladeListe();
    } catch (err) {
      melde(err.message || "Schlafen legen ging gerade nicht.");
    }
  });

  el.querySelector(".nadel").addEventListener("click", async (e) => {
    e.stopPropagation();   // sonst öffnet sich gleichzeitig die Sitzung
    try {
      await api(`/sessions/${encodeURIComponent(sitzung.name)}`, {
        method: "PATCH",
        body: JSON.stringify({ pinned: !sitzung.pinned }),
      });
      ladeListe();
    } catch (err) {
      melde(err.message || "Anheften ging gerade nicht.");
    }
  });

  // Die Kiste stellt alte Karten ins Archiv (und holt sie wieder heraus) —
  // nur für Karten ohne Terminal. Eine wache Sitzung archiviert man nicht,
  // die legt man erst schlafen; das hält das Archiv frei von Lebendigem.
  const archiv = el.querySelector(".archiv");
  archiv.hidden = !weckbar;
  if (sitzung.archiviert) {
    archiv.setAttribute("aria-label", "Aus dem Archiv zurückholen");
  }
  archiv.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await api(`/sessions/${encodeURIComponent(sitzung.name)}`, {
        method: "PATCH",
        body: JSON.stringify({ archiviert: !sitzung.archiviert }),
      });
      melde(sitzung.archiviert ? "Zurück in der Liste." : "Ins Archiv gestellt — ganz unten zu finden.");
      ladeListe();
    } catch (err) {
      melde(err.message || "Das Archivieren ging gerade nicht.");
    }
  });

  // Endgültig löschen — bewusst NUR im Archiv angeboten: Erst stellt man die
  // Karte weg, dann wirft man sie fort. So löscht kein Daumen aus Versehen.
  // Weg ist danach nur die Karte samt Gemerktem; die Gespräche auf der Platte
  // (die Claude-Mitschrift im Projektordner) bleiben unberührt.
  const muell = el.querySelector(".muell");
  muell.hidden = !(weckbar && sitzung.archiviert);
  muell.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!confirm(`Die Karte „${benannt(sitzung)}" endgültig löschen?`)) return;
    try {
      await api(`/sessions/${encodeURIComponent(sitzung.name)}`, { method: "DELETE" });
      melde("Gelöscht.");
      ladeListe();
    } catch (err) {
      melde(err.message || "Das Löschen ging gerade nicht.");
    }
  });

  return el;
}

// Entscheidungskorb (Roli 10.10.2026 22:20 „37. Ja“): offene Fragen der Karten, oben in der
// Liste, mit denselben Tasten wie unter den Fragen im Verlauf. Ein Tipp schickt die Antwort
// sofort an die Karte, die gefragt hat.
// Ordner, deren angeheftete Karte immer ganz oben steht (Reihenfolge = Rang).
const FESTE_ORDNER = ["Medienwerk"];

function korbKasten(fragen) {
  const kasten = document.createElement("div");
  kasten.className = "korb";
  const kopf = document.createElement("div");
  kopf.className = "gruppe";
  kopf.innerHTML = `<span class="titel">Entscheidungskorb</span><span class="anzahl">${fragen.length}</span>`;
  kasten.append(kopf);
  for (const q of fragen) {
    const zeile = document.createElement("div");
    zeile.className = "korb-frage";
    const wer = document.createElement("div");
    wer.className = "korb-karte";
    wer.textContent = q.karte;
    const text = document.createElement("div");
    text.className = "korb-text";
    text.textContent = q.frage;
    zeile.append(wer, text);
    if (q.hintergrund) {
      const h = document.createElement("div");
      h.className = "korb-hinter";
      h.textContent = q.hintergrund;
      zeile.append(h);
    }
    if (q.vorschlag) {
      const v = document.createElement("div");
      v.className = "korb-hinter";
      v.textContent = "Vorschlag der Karte: " + q.vorschlag;
      zeile.append(v);
    }
    const reihe = document.createElement("div");
    reihe.className = "wahl-reihe";
    for (const [label, wert] of [["Ja", "ja"], ["Nein", "nein"], ["Empfehlung", "empfehlung"]]) {
      const k = document.createElement("button");
      k.type = "button";
      k.className = "wahl-taste";
      k.textContent = label;
      k.addEventListener("click", async () => {
        reihe.querySelectorAll("button").forEach((b) => { b.disabled = true; });
        try {
          const r = await (await api(`/korb/${q.id}/antwort`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ antwort: wert }),
          })).json();
          melde(r.zugestellt ? `Antwort an ${q.karte} geschickt.` : "Antwort festgehalten, das Brain gibt sie weiter.");
          ladeListe();
        } catch (err) {
          melde(err.message || "Die Antwort ging nicht durch.");
          reihe.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        }
      });
      reihe.append(k);
    }
    zeile.append(reihe);
    kasten.append(zeile);
  }
  return kasten;
}

// Welche klappbaren Gruppen gerade offen stehen — gemerkt über die Neuladungen
// hinweg. Ohne das baute der 5-Sekunden-Takt die Liste neu und klappte alles
// wieder zu; man tippte auf, und beim nächsten Takt war es zu.
const offeneGruppen = new Set();

async function ladeListe() {
  let sitzungen;
  try {
    sitzungen = await (await api("/sessions", taktOptionen())).json();
  } catch {
    return;   // nicht angemeldet — die Ansicht hat schon gewechselt
  }

  let korbFragen = [];
  try { korbFragen = await (await api("/korb", taktOptionen())).json(); } catch { /* ohne Korb weiter */ }

  const liste = $("liste");
  liste.replaceChildren();
  if (korbFragen.length) liste.append(korbKasten(korbFragen));
  zurHandKorb(korbFragen);

  if (sitzungen.length === 0) {
    const leer = document.createElement("p");
    leer.className = "leer";
    leer.textContent = "Noch nichts los. Sprich am besten zuerst mit deinem Brain — "
      + "er ist dein Überblick und Ansprechpartner.";
    const knopf = document.createElement("button");
    knopf.className = "knopf-voll knopf-brain-gross";
    knopf.textContent = "Brain öffnen";
    knopf.addEventListener("click", oeffneBrain);
    liste.append(leer, knopf);
    return;
  }

  // Das Archiv zuerst aussortieren: Alte, weggestellte Karten sollen in
  // keiner der normalen Gruppen mehr auftauchen — nur ganz unten, zugeklappt.
  const archivierte = sitzungen.filter((s) => s.archiviert);
  const aktive = sitzungen.filter((s) => !s.archiviert);
  irgendeineLaeuft = aktive.some((s) => s.state === "running");

  // Wer auf dich wartet, kommt nach oben — egal ob angeheftet oder nicht.
  // Das ist die eine Sache, die du sofort sehen musst.
  // Auch eine fertige, aber noch ungelesene Antwort wartet auf dich — genau
  // dafür ist die Gruppe da (Rolis Wunsch 08.09.). Geklingelt wird deshalb
  // NICHT: Das entscheidet allein der Zustand, siehe melden.py.
  const brauchtDich = (s) => s.state === "waiting" || s.ungelesen;
  // Fester Platz ganz oben (Roli 04.11.2026 „210. Ja“): Eine angeheftete Karte
  // aus einem der FESTE_ORDNER steht über allem, auch über „Wartet auf dich“.
  // Festgemacht am Ordner, nicht am Namen, damit es Kartenwechsel und Schlaf überlebt.
  const ordnerName = (s) => (s.cwd || "").replace(/\/+$/, "").split("/").pop();
  const festOben = aktive
    .filter((s) => s.pinned && FESTE_ORDNER.includes(ordnerName(s)))
    .sort((a, b) => FESTE_ORDNER.indexOf(ordnerName(a)) - FESTE_ORDNER.indexOf(ordnerName(b)) || b.lastActivity - a.lastActivity);
  const nichtFest = aktive.filter((s) => !festOben.includes(s));
  const wartend = nichtFest.filter(brauchtDich);
  const rest = nichtFest.filter((s) => !brauchtDich(s));

  const angeheftet = rest.filter((s) => s.pinned);
  // Die schlafen gelegten in ihre eigene Gruppe — zwischen den zuletzt
  // benutzten wirkten sie wie offene Baustellen, dabei ruhen sie ja gerade.
  const schlafende = rest.filter((s) => !s.pinned && s.eigen && s.state === "sleeping");
  const eigene = rest.filter((s) => !s.pinned && s.eigen && s.state !== "sleeping");
  const fremde = rest.filter((s) => !s.pinned && !s.eigen);

  const gruppe = (titel, eintraege, { zu = false, zusatz = "" } = {}) => {
    if (eintraege.length === 0) return;

    // Steht die Gruppe schon offen? Dann beim Neuaufbau offen lassen.
    const offen = offeneGruppen.has(titel);

    const kopf = document.createElement("div");
    kopf.className = "gruppe" + (zu ? " klappbar" : "");
    kopf.innerHTML = `
      ${zu ? `<span class="pfeil">${offen ? "▾" : "▸"}</span>` : ""}
      <span class="titel"></span>
      ${zusatz ? `<span class="gruppe-zusatz"></span>` : ""}
      <span class="anzahl">${eintraege.length}</span>`;
    kopf.querySelector(".titel").textContent = titel;
    if (zusatz) kopf.querySelector(".gruppe-zusatz").textContent = zusatz;
    liste.append(kopf);

    const karten = eintraege.map(karte);
    if (!zu) {
      liste.append(...karten);
      return;
    }

    // Eingeklappt: Die fremden Sitzungen sind viele, und meistens will man
    // sie nicht sehen. Ein Tipp auf die Zeile klappt sie auf — und der Zustand
    // bleibt über die Neuladungen hinweg erhalten.
    const fach = document.createElement("div");
    fach.className = "fach";
    fach.hidden = !offen;
    fach.append(...karten);
    liste.append(fach);

    kopf.addEventListener("click", () => {
      fach.hidden = !fach.hidden;
      kopf.querySelector(".pfeil").textContent = fach.hidden ? "▸" : "▾";
      if (fach.hidden) offeneGruppen.delete(titel);
      else offeneGruppen.add(titel);
    });
  };

  gruppe("Fest oben", festOben);
  gruppe("Wartet auf dich", wartend);
  gruppe("Angeheftet", angeheftet);
  // Abschnitte je Projekt (Monitor-Baustein 6, Roli 01.11.2026 „8. Deine Empfehlung“):
  // Karten aus demselben Ordner stehen zusammen, sobald es mindestens zwei sind.
  // Einzelne bleiben in „Zuletzt benutzt“, damit die Liste nicht zerfasert.
  const projektName = (s) => (s.cwd || "").replace(/\/+$/, "").split("/").pop();
  const jeProjekt = new Map();
  for (const s of eigene) {
    const n = projektName(s);
    if (!n) continue;
    if (!jeProjekt.has(n)) jeProjekt.set(n, []);
    jeProjekt.get(n).push(s);
  }
  const eigeneRest = [];
  const projektGruppen = [];
  for (const s of eigene) {
    const n = projektName(s);
    const mit = n && jeProjekt.get(n);
    if (mit && mit.length >= 2) {
      if (!projektGruppen.some(([t]) => t === n)) projektGruppen.push([n, mit]);
    } else eigeneRest.push(s);
  }
  for (const [titel, eintraege] of projektGruppen) gruppe(titel, eintraege);
  gruppe("Zuletzt benutzt", eigeneRest);
  // Die Ruhenden, mit der Speicher-Summe im Kopf: Man soll sehen, dass sich
  // das Schlafenlegen lohnt — auf dem kleinen Server zählt jedes Megabyte.
  const gespart = schlafende.reduce((summe, s) => summe + (s.gespartMb || 0), 0);
  gruppe("Schläft", schlafende, {
    zu: true,
    zusatz: gespart >= 100
      ? `hält ${gespart >= 1000 ? (gespart / 1024).toFixed(1).replace(".", ",") + " GB" : gespart + " MB"} frei`
      : "",
  });
  // Sitzungen, die nicht von dieser App stammen — allen voran die, in der
  // Claude Code gerade selbst läuft. Eingeklappt, weil es viele sind.
  gruppe("Läuft auch auf dem Server", fremde, { zu: true });
  // Der Dachboden: alte Sitzungen, weggestellt statt gelöscht. Zugeklappt,
  // damit die Liste kurz bleibt. Antippen weckt wie gewohnt (und holt die
  // Karte aus dem Archiv zurück); löschen geht nur hier, mit Rückfrage.
  gruppe("Archiv", archivierte, { zu: true });
}

// Die Speicher-Ampel des Wächters (siehe hetzner_app/speicher.py): grün /
// gelb / rot samt Zahlen; bei Rot mit dem dicksten Chat dahinter. Eigener,
// langsamer Takt — der Wächter misst nur alle drei Minuten, öfter fragen
// bringt nichts Neues.
async function ladeSpeicher() {
  let stand;
  try {
    stand = await (await api("/speicher")).json();
  } catch {
    return;   // nicht angemeldet oder Funkloch — dann bleibt die alte Anzeige
  }
  const zeile = $("speicher-zeile");
  if (!stand?.ampel) { zeile.hidden = true; return; }

  zeile.classList.remove("gruen", "gelb", "rot");
  zeile.classList.add(stand.ampel);
  // Die Ampel sagt ihren Stand auch als Wort und als Form, nicht nur über die
  // Farbe des Punktes (Rot-Grün-Schwäche, Durchsicht 11.11. Befund 16).
  const wort = { gruen: "in Ordnung", gelb: "knapp", rot: "kritisch" }[stand.ampel] || stand.ampel;
  let text = `Speicher ${wort}: ${stand.verfuegbarMb} MB verfügbar · `
    + `Swap ${stand.swapBenutztMb}/${stand.swapGesamtMb} MB`;
  // Größtes Programm zuerst: Die dickste Karte allein führte in die Irre
  // (28.09.2026), weil Docker-Dienste oder Modelle weit mehr brauchen.
  if (stand.ampel === "rot" && stand.groesstesProgramm) {
    text += ` — größtes Programm: ${stand.groesstesProgramm.name} (${stand.groesstesProgramm.mb} MB)`;
  }
  if (stand.ampel === "rot" && stand.dicksterChat) {
    text += ` · größte Karte: ${stand.dicksterChat.name} (${stand.dicksterChat.mb} MB)`;
  }
  $("speicher-text").textContent = text;
  zeile.hidden = false;
}

let listenTakt = null;
let speicherTakt = null;
let listeOffen = false;       // Liste ist die aktive Ansicht (Takt darf laufen)
let irgendeineLaeuft = false; // aus der letzten Kartenliste: arbeitet irgendwo Claude?

// Der Listen-Takt steuert sich selbst (Akku-Stein 22.08.): Bei dunklem
// Bildschirm steht er ganz, beim Aufwachen geht er sofort weiter (siehe
// visibilitychange unten). Arbeitet irgendwo Claude, alle fünf Sekunden —
// so wandert eine Karte von "läuft" nach "wartet auf dich", ohne dass du
// etwas tust. Ruht alles, reicht alle 15 Sekunden; ändern kannst nur du
// selbst etwas, und das sieht die Liste ohnehin sofort.
function listenTaktPlanen() {
  clearTimeout(listenTakt);
  listenTakt = null;
  if (!listeOffen || ruht()) return;
  listenTakt = setTimeout(async () => {
    try { await ladeListe(); } finally { listenTaktPlanen(); }
  }, irgendeineLaeuft ? 5000 : 15000);
}

function starteListe() {
  zeige("liste");
  // Der Kontext-Balken gehört zur offenen Sitzung — zurück in der Liste ist er weg.
  $("kontext-balken").hidden = true;
  listeOffen = true;
  ladeListe().then(listenTaktPlanen);
  ladeSpeicher();
  clearInterval(speicherTakt);
  speicherTakt = setInterval(ladeSpeicher, 60000);
}

function stoppeListe() {
  listeOffen = false;
  clearTimeout(listenTakt);
  listenTakt = null;
  clearInterval(speicherTakt);
  speicherTakt = null;
}

// --- Eine Sitzung ------------------------------------------------------------

let term = null;
// Jedes Blatt ist für Vorleseprogramme ein Dialog mit dem Namen seiner Überschrift.
document.querySelectorAll(".blatt").forEach((blatt, i) => {
  blatt.setAttribute("role", "dialog");
  blatt.setAttribute("aria-modal", "true");
  const titel = blatt.querySelector("h2");
  if (titel) {
    if (!titel.id) titel.id = `blatt-titel-${i}`;
    blatt.setAttribute("aria-labelledby", titel.id);
  }
});

// V252, Fokusfang (Durchsicht 11.11. Befund 16, Rest): Öffnet sich ein Blatt,
// wandert der Fokus hinein; Tab und Umschalt+Tab bleiben im obersten offenen
// Blatt; schließt es, kehrt der Fokus zu dem Knopf zurück, der es geöffnet hat.
// Am Handy ohne Tastatur ändert das nichts Sichtbares.
const FOKUSZIELE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function fokusZiele(blatt) {
  return [...blatt.querySelectorAll(FOKUSZIELE)].filter((el) => el.getClientRects().length > 0);
}
function oberstesBlatt() {
  const offen = [...document.querySelectorAll(".blatt")].filter((b) => !b.hidden);
  return offen.length ? offen[offen.length - 1] : null;
}
const blattVorher = new WeakMap();
const blattWaechter = new MutationObserver((aenderungen) => {
  for (const a of aenderungen) {
    const blatt = a.target;
    if (!blatt.hidden) {
      if (blatt.contains(document.activeElement)) continue;
      blattVorher.set(blatt, document.activeElement);
      // Erst nach dem Füllen des Blatts fokussieren; ohne Ziel das Blatt selbst.
      requestAnimationFrame(() => {
        if (blatt.hidden || blatt.contains(document.activeElement)) return;
        const inhalt = blatt.querySelector(".blatt-inhalt") || blatt;
        if (!inhalt.hasAttribute("tabindex")) inhalt.setAttribute("tabindex", "-1");
        inhalt.focus({ preventScroll: true });
      });
    } else {
      const vorher = blattVorher.get(blatt);
      blattVorher.delete(blatt);
      if (vorher && document.contains(vorher) && (blatt.contains(document.activeElement)
          || document.activeElement === document.body)) {
        vorher.focus({ preventScroll: true });
      }
    }
  }
});
document.querySelectorAll(".blatt").forEach((b) => blattWaechter.observe(b, { attributes: true, attributeFilter: ["hidden"] }));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const blatt = oberstesBlatt();
  if (!blatt) return;
  const ziele = fokusZiele(blatt);
  if (!ziele.length) { e.preventDefault(); return; }
  const erstes = ziele[0], letztes = ziele[ziele.length - 1];
  const drin = blatt.contains(document.activeElement);
  if (e.shiftKey && (!drin || document.activeElement === erstes || !ziele.includes(document.activeElement) && document.activeElement.classList.contains("blatt-inhalt"))) {
    e.preventDefault(); letztes.focus();
  } else if (!e.shiftKey && (!drin || document.activeElement === letztes)) {
    e.preventDefault(); erstes.focus();
  }
});

let fit = null;
let steckdose = null;      // die WebSocket-Verbindung
let steckdoseWartet = [];  // Eingaben, die kamen, während die Verbindung noch aufgebaut wird
let steckdoseKarte = "";   // zu welcher Karte die Warteschlange gehört

// Schickt Eingaben ins Terminal. Steht die Verbindung, geht es sofort. Wird sie
// gerade erst aufgebaut, merkt sich die App die Eingabe und schickt sie beim
// Öffnen nach (vorher warf `send` hier einen Fehler und die Eingabe war weg).
// Ist die Verbindung zu oder weg, bleibt es bei false, damit der Aufrufer es
// melden kann.
function anSteckdose(daten) {
  const s = steckdose;
  if (!s) return false;
  if (s.readyState === WebSocket.OPEN) { s.send(daten); return true; }
  if (s.readyState === WebSocket.CONNECTING && steckdoseWartet.length < 500) {
    steckdoseWartet.push(daten);
    return true;
  }
  return false;
}

// Verbindung bewusst beenden (Karte verlassen oder wechseln): auch die
// Warteschlange verwerfen, sonst landete alter Text in der nächsten Karte.
function steckdoseWeg() {
  steckdose?.close();
  steckdose = null;
  steckdoseWartet = [];
}
let aktuelleSitzung = null;
// Ist diese Karte noch offen? Jede Anfrage merkt sich vorher den Kartennamen und
// fragt danach hier nach: Wer inzwischen gewechselt hat, bekommt die Antwort der
// alten Karte nicht in die neue gemalt (Durchsicht 11.11., Befund 5).
function nochOffen(name) { return !!name && aktuelleSitzung?.name === name; }

// Die Tasten, die einer Handytastatur fehlen — ohne die man Claude Code
// schlicht nicht bedienen kann.
const SONDERTASTEN = [
  { text: "Esc",    sendet: "\x1b",  warm: true },
  { text: "Strg+C", sendet: "\x03",  warm: true },
  { text: "Tab",    sendet: "\t" },
  { text: "↑",      sendet: "\x1b[A" },
  { text: "↓",      sendet: "\x1b[B" },
  { text: "←",      sendet: "\x1b[D" },
  { text: "→",      sendet: "\x1b[C" },
  { text: "/",      sendet: "/" },
  { text: "@",      sendet: "@" },
  { text: "⏎",      sendet: "\r" },
];

function baueSondertasten() {
  const leiste = $("sondertasten");
  leiste.replaceChildren();
  for (const taste of SONDERTASTEN) {
    const knopf = document.createElement("button");
    knopf.type = "button";
    knopf.className = "taste" + (taste.warm ? " warm" : "");
    knopf.textContent = taste.text;
    knopf.addEventListener("click", () => {
      anSteckdose(taste.sendet);
      term?.focus();
    });
    leiste.append(knopf);
  }
}

// --- Die Unterhaltung zum Lesen ----------------------------------------------
//
// Das Terminal ist zum Arbeiten richtig, zum Nachlesen auf dem Handy aber
// unerträglich: Kreisel drehen, Statuszeilen blinken, Rohtext scrollt. Hier
// steht nur, was zählt — was du gesagt hast und was Claude geantwortet hat.
// Code und Werkzeuge sind eingeklappt, bis du sie sehen willst.

let imTerminal = false;
let verlaufTakt = null;

// Freisprech-Modus: Ist er an, liest die App eine fertige Antwort von selbst
// vor und öffnet danach das Mikrofon — freihändig, ohne einen Knopf. Die
// Einstellung überlebt das Neuladen.
let freisprech = (() => {
  try { return localStorage.getItem("freisprech") === "1"; } catch { return false; }
})();

// Ob Claude gerade beschäftigt ist — geglättet über einen Puffer (denktBis),
// damit kurze Atempausen zwischen zwei Schritten nicht als "fertig" durchgehen.
// Daran hängt alles: Senden gesperrt, "denkt nach"-Anzeige, und der Sprung von
// beschäftigt zu fertig (Freisprech). `warBeschaeftigt` merkt sich den vorigen
// Stand, damit wir "fertig" genau einmal treffen.
let beschaeftigt = false;
let warBeschaeftigt = false;

// Was zuletzt vorgelesen wurde. So erkennt der Freisprech-Modus, ob die frische
// Antwort schon da ist — oder ob die Mitschrift noch am vorigen Block hängt, den
// du längst kennst. Dann warten wir kurz auf die neue.
let zuletztVorgelesen = "";

/** Setzt Claudes Text — mit Fettschrift, Kursiv und Befehlen.
 *
 *  Claude schreibt in Markdown. Ungerendert stehen dann Sternchen und
 *  Backticks im Text herum, und "**wichtig**" liest sich schlechter als
 *  wichtig. Bewusst kein Framework: Wir bauen die Elemente selbst und setzen
 *  jeden Text über textContent — so kann aus einer Antwort niemals HTML werden,
 *  das die Seite verändert.
 */
// Ein mehrzeiliger Code-Kasten mit eigenem Kopierknopf. Auf dem Handy ist
// Markieren und Kopieren die Hölle — und gerade Befehle will man mit einem Tipp
// haben, nicht mühsam mit dem Finger einkreisen.
function codeKasten(code) {
  const box = document.createElement("div");
  box.className = "codekasten";

  const pre = document.createElement("pre");
  pre.textContent = code;

  const knopf = document.createElement("button");
  knopf.className = "code-kopieren";
  knopf.setAttribute("aria-label", "Code kopieren");
  knopf.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-kopieren"/></svg>`;
  knopf.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      knopf.classList.add("getan");
      knopf.querySelector("use").setAttribute("href", "#i-haken");
      setTimeout(() => {
        knopf.classList.remove("getan");
        knopf.querySelector("use").setAttribute("href", "#i-kopieren");
      }, 1600);
    } catch {
      alert("Kopieren hat nicht geklappt.");
    }
  });

  box.append(pre, knopf);
  return box;
}

// Inline-Auszeichnung eines Textstücks: **fett**, *kursiv*, `befehl`.
// Ein antippbarer Link im Verlauf. Nur http, https und mailto — was anderes
// baut die Erkennung unten gar nicht erst zusammen, javascript:-Adressen und
// Ähnliches können hier also nie entstehen.
function verlaufLink(url, anzeige) {
  const a = document.createElement("a");
  a.className = "verlauf-link";
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener";
  a.title = url.length > 80 ? url.slice(0, 80) + "…" : url;
  a.textContent = anzeige;
  return a;
}

// Eine lange Adresse lesbar machen. Claude baut gern kilometerlange Links —
// E-Mail-Entwürfe mit kodiertem Text (%20%3A…), Suchanfragen und Ähnliches.
// Als Rohtext sind die unlesbar; angezeigt wird darum nur das Wesentliche,
// der volle Link steckt weiter im Knopf.
function linkAnzeige(url) {
  if (url.startsWith("mailto:")) {
    // decodeURIComponent wirft bei kaputter Prozent-Kodierung (ein abgeschnittenes
    // "%2", ein "%zz"). Solche Links baut Claude selbst in E-Mail-Entwürfen oder
    // zitiert sie von fremden Seiten — ungefangen riss der Fehler die ganze
    // Lese-Ansicht ab. Also lieber eine schlichte Aufschrift als ein toter Verlauf.
    try {
      const an = decodeURIComponent(url.slice(7).split("?")[0] || "");
      return an ? `E-Mail an ${an}` : "E-Mail öffnen";
    } catch {
      return "E-Mail öffnen";
    }
  }
  try {
    const u = new URL(url);
    const pfad = u.pathname !== "/" || u.search ? "/…" : "";
    return u.host + pfad;
  } catch {
    return url.length > 60 ? url.slice(0, 57) + "…" : url;
  }
}

function inlineSchreiben(ziel, text) {
  const teile = text.split(
    /(\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]*\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|(?:https?:\/\/|mailto:)[^\s<>"'`]+)/g
  );
  for (const teil of teile) {
    if (!teil) continue;
    let el;
    if (teil.startsWith("[")) {
      // Markdown-Link: [Anzeigetext](Adresse) — der Text ist schon lesbar.
      const m = teil.match(/^\[([^\]\n]+)\]\((.+)\)$/);
      el = m ? verlaufLink(m[2], m[1]) : document.createTextNode(teil);
    } else if (/^(https?:\/\/|mailto:)/.test(teil)) {
      // Nackte Adresse. Satzzeichen am Ende gehören dem Satz, nicht dem Link.
      const anhang = (teil.match(/[).,;:!?]+$/) || [""])[0];
      const url = anhang ? teil.slice(0, -anhang.length) : teil;
      el = document.createDocumentFragment();
      el.append(verlaufLink(url, linkAnzeige(url)));
      if (anhang) el.append(document.createTextNode(anhang));
    } else if (teil.startsWith("**") && teil.endsWith("**") && teil.length > 4) {
      el = document.createElement("strong");
      el.textContent = teil.slice(2, -2);
    } else if (teil.startsWith("`") && teil.endsWith("`") && teil.length > 2) {
      el = document.createElement("code");
      el.textContent = teil.slice(1, -1);
    } else if (teil.startsWith("*") && teil.endsWith("*") && teil.length > 2) {
      el = document.createElement("em");
      el.textContent = teil.slice(1, -1);
    } else {
      el = document.createTextNode(teil);
    }
    ziel.append(el);
  }
}

function schreibe(ziel, text) {
  // Erst an mehrzeiligen Code-Blöcken (```…```) trennen; der Rest bekommt die
  // Inline-Auszeichnung.
  const segmente = text.split(/(```[\s\S]*?```)/g);
  for (const seg of segmente) {
    if (!seg) continue;
    if (seg.startsWith("```") && seg.endsWith("```") && seg.length > 6) {
      // Eine etwaige Sprach-Angabe in der ersten Zeile ("bash") fällt weg, der
      // abschließende Umbruch auch.
      const code = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\n/, "").replace(/\n$/, "");
      ziel.append(codeKasten(code));
    } else {
      inlineSchreiben(ziel, seg);
    }
  }
}

// Die Uhrzeit eines Beitrags, klein neben den Knöpfen. Ohne Zeit (Blöcke vom
// Bildschirm) bleibt die Stelle leer.
function zeitmarke(zeit) {
  const el = document.createElement("span");
  el.className = "zeitmarke";
  const t = zeit ? new Date(zeit) : null;
  if (t && !isNaN(t)) {
    el.textContent = t.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }
  return el;
}

function verlaufBlock(block) {
  const el = document.createElement("div");

  if (block.typ === "du") {
    el.className = "gesagt";

    const blase = document.createElement("div");
    blase.className = "blase du";
    blase.textContent = block.text;

    // Nochmal senden. Genau für den Fall, dass ein Diktat verloren ging oder
    // Claude nicht antwortete: einmal tippen, statt alles neu zu sprechen.
    const leiste = document.createElement("div");
    leiste.className = "gesagt-leiste";

    const nochmal = document.createElement("button");
    nochmal.className = "klein-knopf";
    nochmal.setAttribute("aria-label", "Nochmal an Claude senden");
    nochmal.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-nochmal"/></svg>`;
    nochmal.addEventListener("click", async () => {
      if (!confirm("Diese Nachricht nochmal an Claude senden?")) return;
      try {
        await sendeInSitzung(block.text);
        nochmal.classList.add("getan");
        nochmal.querySelector("use").setAttribute("href", "#i-haken");
        setTimeout(() => {
          nochmal.classList.remove("getan");
          nochmal.querySelector("use").setAttribute("href", "#i-nochmal");
        }, 1600);
      } catch (err) {
        alert(err.message || "Senden hat nicht geklappt.");
      }
    });

    leiste.append(zeitmarke(block.zeit), nochmal);
    el.append(blase, leiste);
    return el;
  }

  // Ein Foto, das du geschickt hast. Es steht dort als Bild, nicht als
  // kryptischer Pfad — sonst weißt du nach zehn Minuten nicht mehr, welches.
  if (block.typ === "bild") {
    el.className = "foto du";

    const bild = document.createElement("img");
    bild.src = `/api/bilder/${encodeURIComponent(aktuelleSitzung.name)}`
             + `/${encodeURIComponent(block.datei)}`;
    bild.alt = "Geschicktes Foto";
    bild.loading = "lazy";
    // Antippen zeigt es groß.
    bild.addEventListener("click", () => window.open(bild.src, "_blank"));
    // Alte Fotos räumt der Server nach zwei Wochen weg. Seit man bis zum
    // Anfang zurückblättern kann, stößt man darauf — dann ein Wort statt
    // eines kaputten Bildsymbols.
    bild.addEventListener("error", () => {
      const weg = document.createElement("div");
      weg.className = "bildunterschrift";
      weg.textContent = "Foto (inzwischen aufgeräumt)";
      bild.replaceWith(weg);
    });
    el.append(bild);

    if (block.text) {
      const unterschrift = document.createElement("div");
      unterschrift.className = "bildunterschrift";
      unterschrift.textContent = block.text;
      el.append(unterschrift);
    }
    return el;
  }

  if (block.typ === "claude") {
    el.className = "antwort";

    const text = document.createElement("div");
    text.className = "blase claude";
    const wahlAlle = schreibeMitWahl(text, block.text, el);

    const leiste = document.createElement("div");
    leiste.className = "antwort-leiste";

    // Jede Antwort hat ihren eigenen Lautsprecher. Sonst kann man immer nur
    // die letzte hören — und muss den Rest lesen, obwohl man Auto fährt.
    const hoeren = document.createElement("button");
    hoeren.className = "klein-knopf";
    hoeren.setAttribute("aria-label", "Diesen Absatz vorlesen");
    hoeren.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-lautsprecher"/></svg>`;
    hoeren.addEventListener("click", () => sprich(block.text, hoeren));

    // Kopieren. Auf dem Handy ist Markieren mit dem Finger die Hölle — und
    // Claude nennt einem ständig Befehle und Pfade, die man woanders braucht.
    const kopieren = document.createElement("button");
    kopieren.className = "klein-knopf";
    kopieren.setAttribute("aria-label", "Text kopieren");
    kopieren.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-kopieren"/></svg>`;
    kopieren.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(block.text);
        kopieren.classList.add("getan");
        kopieren.querySelector("use").setAttribute("href", "#i-haken");
        setTimeout(() => {
          kopieren.classList.remove("getan");
          kopieren.querySelector("use").setAttribute("href", "#i-kopieren");
        }, 1600);
      } catch {
        alert("Kopieren hat nicht geklappt.");
      }
    });

    // Teilen — über das Teilen-Menü des Handys (WhatsApp, SMS, E-Mail …). Das
    // bringt das Betriebssystem mit; wir reichen nur den Text hinein. Kann das
    // Gerät es nicht (z. B. Desktop-Browser), kopieren wir stattdessen.
    const teilen = document.createElement("button");
    teilen.className = "klein-knopf";
    teilen.setAttribute("aria-label", "Antwort teilen");
    teilen.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-teilen"/></svg>`;
    teilen.addEventListener("click", async () => {
      try {
        if (navigator.share) {
          await navigator.share({ text: block.text });
        } else {
          await navigator.clipboard.writeText(block.text);
          melde("Teilen geht auf diesem Gerät nicht — Text kopiert.");
        }
      } catch (err) {
        // Bricht man das Teilen-Menü ab, ist das kein Fehler.
        if (err?.name !== "AbortError") melde("Teilen hat nicht geklappt.");
      }
    });

    leiste.append(hoeren, kopieren, teilen, zeitmarke(block.zeit));
    el.append(text, leiste);
    if (wahlAlle) el.append(wahlAlle);
    return el;
  }

  if (block.typ === "werkzeug") {
    el.className = "notiz werkzeug";
    el.textContent = block.text;
    return el;
  }

  // Code: zugeklappt, mit Zeilenzahl. Antippen zeigt ihn.
  el.className = "notiz code";
  const zeile = block.zeilen === 1 ? "Zeile" : "Zeilen";
  el.innerHTML = `<span class="kopfzeile">▸ Code, ${block.zeilen} ${zeile}</span><pre hidden></pre>`;
  el.querySelector("pre").textContent = block.text;
  el.addEventListener("click", () => {
    const pre = el.querySelector("pre");
    pre.hidden = !pre.hidden;
    el.querySelector(".kopfzeile").textContent =
      `${pre.hidden ? "▸" : "▾"} Code, ${block.zeilen} ${zeile}`;
  });
  return el;
}

let zuletztGesehen = "";
// Das ETag der letzten Verlaufs-Antwort. Schicken wir es mit, antwortet der
// Server bei unverändertem Verlauf mit einem leeren 304 statt 50 KB — auf
// einer schwachen Handy-Verbindung der Unterschied zwischen „sofort" und
// „ewig".
let verlaufEtag = "";

// Soll der Verlauf am Ende mitlaufen? Solange du unten stehst — und immer gleich
// nach dem Absenden —, zieht jede neue Antwort nach unten ins Sichtfeld. Scrollst
// du hoch, um Älteres zu lesen, halten wir an und lassen dich in Ruhe. Vorher
// wurde bei jeder Runde neu geraten, und deine erste Antwort blieb unter der
// Kante liegen, halb hinter der Eingabe.
let folgeUnten = true;

// Bis wann die "denkt nach"-Anzeige mindestens stehen bleibt. Direkt nach dem
// Absenden dauert es einen Moment, bis Claude sichtbar zu arbeiten beginnt —
// ohne diesen Puffer flackerte die Anzeige kurz weg und wieder an. So pulsiert
// sie durchgehend, bis die Antwort kommt.
let denktBis = 0;

$("verlauf").addEventListener("scroll", () => {
  const el = $("verlauf");
  folgeUnten = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  // Nah am oberen Rand? Dann das nächste Häppchen Vergangenheit holen.
  if (el.scrollTop < 400) aeltereNachladen();
});

// Aufeinanderfolgende Claude-Stücke zu EINER Antwort zusammenfassen. Eine
// Antwort mit Werkzeug-Einsatz zerfällt in der Mitschrift in mehrere Text-Stücke
// (Text · Werkzeug · Text …). Die Werkzeug-Stücke fliegen hier ohnehin raus —
// dann gehören die übrigen Text-Stücke zusammen und bekommen EINEN Lautsprecher
// und EINEN Kopieren-Knopf, statt dass man jedes Bruchstück einzeln anhören muss.
// Schalter "Verlauf mit Arbeitsschritten" (Baustein 15): gemerkt auf dem Gerät.
function arbeitsschritteAn() {
  try { return localStorage.getItem("verlauf_arbeit") === "1"; } catch { return false; }
}
function zusammenfassen(bloecke) {
  const raus = [];
  const mitArbeit = arbeitsschritteAn();
  for (const b of bloecke) {
    if (b.typ === "werkzeug" && !mitArbeit) continue;
    const letzter = raus[raus.length - 1];
    if (b.typ === "claude" && letzter && letzter.typ === "claude") {
      // Ans Laufende anhängen — mit Leerzeile, damit Absätze erhalten bleiben.
      letzter.text = `${letzter.text}\n\n${b.text}`;
    } else {
      raus.push({ ...b });     // Kopie: das Original im Zwischenspeicher bleibt unberührt
    }
  }
  return raus;
}

// --- Der Verlauf im Speicher ---------------------------------------------------
//
// Beim Öffnen einer Karte kommt vom Server nur das jüngste Fenster (150 Blöcke),
// jeder Block mit seiner Nummer aus der Gesprächsdatei. Alles, was wir je
// gesehen haben, bleibt hier nach Nummer liegen — die Vergangenheit, die beim
// Hochscrollen häppchenweise nachgeladen wird, genauso wie das Neue aus dem
// Takt. Die Nummer macht die Naht dicht: Ein Block ist entweder da oder nicht,
// doppelt nie. Vorher zeigte die Lese-Ansicht nur die letzten 400 Blöcke, und
// bei einem langen Gespräch fehlte fast alles (Roli, 01.09., „Bestellung
// Pachmayr", 13 MB Mitschrift).
let verlaufBloecke = new Map();   // Nummer → Block
let verlaufOhneNummern = null;    // Rückfall ohne Mitschrift: Blöcke vom Bildschirm
let verlaufVor = Infinity;        // unterhalb dieser Nummer fehlt uns noch Vergangenheit
let verlaufAnfang = false;        // der Anfang des Gesprächs ist geladen
let verlaufLaedt = false;         // gerade wird ein Häppchen geholt

function verlaufLeeren() {
  verlaufBloecke = new Map();
  verlaufOhneNummern = null;
  verlaufVor = Infinity;
  verlaufAnfang = false;
  verlaufLaedt = false;
  $("verlauf").replaceChildren($("verlauf-rand"));
  randZeigen();
}

// Die Zeile ganz oben: „wird geholt" oder „Anfang des Gesprächs" — sonst nichts.
function randZeigen() {
  const rand = $("verlauf-rand");
  if (verlaufLaedt) {
    rand.textContent = "Älteres wird geholt …";
    rand.hidden = false;
  } else if (verlaufAnfang && verlaufBloecke.size) {
    rand.textContent = "Anfang des Gesprächs";
    rand.hidden = false;
  } else {
    rand.hidden = true;
  }
}

let verlaufFehlschlaege = 0;   // Fehlschläge in Folge; beim zweiten gibt es einmal eine Meldung
async function ladeVerlauf() {
  if (!aktuelleSitzung || imTerminal) return;
  const fuer = aktuelleSitzung.name;     // die Antwort gilt nur für diese Karte

  let bloecke;
  try {
    const optionen = taktOptionen();
    if (verlaufEtag) optionen.headers = { "If-None-Match": verlaufEtag };
    const antwort = await api(
      `/sessions/${encodeURIComponent(fuer)}/verlauf`, optionen
    );
    if (aktuelleSitzung?.name !== fuer) return;   // inzwischen andere Karte offen
    if (antwort.status === 304) { verlaufFehlschlaege = 0; return; }   // nichts Neues
    verlaufEtag = antwort.headers.get("ETag") || "";
    bloecke = await antwort.json();
    if (aktuelleSitzung?.name !== fuer) return;
    verlaufFehlschlaege = 0;
  } catch (err) {
    // Früher still: Der Verlauf blieb stehen, und nichts sagte, dass er alt ist.
    // (Abgemeldet ist etwas anderes, dann zeigt die App schon die Anmeldung.)
    if (err?.message !== "Nicht angemeldet." && aktuelleSitzung?.name === fuer && ++verlaufFehlschlaege === 2) {
      melde("Keine Verbindung zum Server. Der Verlauf ist gerade nicht aktuell.");
    }
    return;
  }

  // Hat sich überhaupt etwas geändert? Sonst fassen wir den Verlauf gar nicht
  // erst an — und reißen dich nicht aus dem Text, den du gerade liest.
  const abdruck = JSON.stringify(bloecke);
  if (abdruck === zuletztGesehen) return;
  zuletztGesehen = abdruck;

  // Links aus den Antworten in die Sammlung legen — darf den Verlauf nie stören.
  try { linksSammeln(bloecke); } catch { /* dann eben ohne */ }

  const nummeriert = bloecke.length > 0 && bloecke.every((b) => Number.isInteger(b.nr));
  if (nummeriert) {
    const bekannt = verlaufBloecke.size ? Math.max(...verlaufBloecke.keys()) : -1;
    let kleinste = Infinity;
    for (const b of bloecke) {
      verlaufBloecke.set(b.nr, b);
      if (b.nr < kleinste) kleinste = b.nr;
    }
    verlaufOhneNummern = null;
    verlaufVor = Math.min(verlaufVor, kleinste);
    if (kleinste === 0) verlaufAnfang = true;
    // Eine Lücke zwischen dem, was wir hatten, und dem neuen Fenster? Passiert,
    // wenn der Takt lange stand (dunkler Bildschirm), während Claude viel
    // schrieb. Dann das Fehlende nachholen, statt es stumm zu verlieren.
    if (bekannt >= 0 && kleinste > bekannt + 1) lueckeSchliessen(kleinste, bekannt);
  } else {
    // Ohne Mitschrift (Bildschirm-Rückfall, fremdes Terminal) gibt es keine
    // Nummern und keine Vergangenheit — dann wie früher: das ist alles.
    verlaufOhneNummern = bloecke;
  }

  verlaufZeichnen();
  bildschirmFuellen();
}

// Ein kurzes Gespräch füllt den Bildschirm nicht — dann kann man nicht
// scrollen, und das Nachladen würde nie angestoßen. Also von selbst holen,
// bis der Bildschirm voll ist oder der Anfang erreicht.
function bildschirmFuellen() {
  const el = $("verlauf");
  if (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 200) aeltereNachladen();
}

async function aeltereHolen(vor) {
  try {
    const antwort = await api(
      `/sessions/${encodeURIComponent(aktuelleSitzung.name)}/verlauf/aelter?vor=${vor}`,
      taktOptionen()
    );
    return await antwort.json();
  } catch {
    return null;
  }
}

// Das nächste Häppchen Vergangenheit — beim Hochscrollen.
async function aeltereNachladen() {
  if (verlaufLaedt || verlaufAnfang || verlaufOhneNummern || !aktuelleSitzung) return;
  if (!Number.isFinite(verlaufVor) || verlaufVor <= 0) return;

  const karte = verlaufBloecke;     // wechselt die Karte zwischendurch, gehört die Antwort ihr nicht
  verlaufLaedt = true;
  randZeigen();
  const seite = await aeltereHolen(verlaufVor);
  if (karte !== verlaufBloecke) return;
  verlaufLaedt = false;
  if (seite) {
    for (const b of seite.bloecke) verlaufBloecke.set(b.nr, b);
    verlaufVor = Math.min(verlaufVor, seite.von);
    if (seite.anfang) verlaufAnfang = true;
  } else {
    melde("Das Ältere ließ sich gerade nicht laden. Beim nächsten Hochscrollen versuche ich es wieder.");
  }
  randZeigen();
  verlaufZeichnen();
  if (seite) bildschirmFuellen();
}

async function lueckeSchliessen(vor, bekannt) {
  const karte = verlaufBloecke;
  for (let i = 0; i < 5 && vor > bekannt + 1; i++) {
    const seite = await aeltereHolen(vor);
    if (!seite || karte !== verlaufBloecke) return;
    for (const b of seite.bloecke) verlaufBloecke.set(b.nr, b);
    if (seite.anfang) { verlaufAnfang = true; break; }
    vor = seite.von;
  }
  randZeigen();
  verlaufZeichnen();
}

// Ein kurzer Fingerabdruck des Inhalts. Daran erkennen wir, ob eine
// Sprechblase so bleiben darf, wie sie steht.
function abdruckVon(block) {
  const t = block.text || "";
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
  return `${block.typ}|${block.datei || ""}|${block.zeilen || 0}|${t.length}|${h}`;
}

// Tagestrenner einstreuen: Wo ein neuer Tag beginnt, steht sein Datum.
function mitTagen(bloecke) {
  const stuecke = [];
  const dieses = new Date().getFullYear();
  let tag = "";
  bloecke.forEach((block, i) => {
    const schluessel = Number.isInteger(block.nr) ? `b${block.nr}` : `i${i}`;
    const zeit = block.zeit ? new Date(block.zeit) : null;
    if (zeit && !isNaN(zeit)) {
      let heutig = zeit.toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
      if (zeit.getFullYear() !== dieses) heutig += zeit.getFullYear();
      if (heutig !== tag) {
        tag = heutig;
        stuecke.push({ schluessel: `t${schluessel}`, abdruck: heutig, tag: heutig });
      }
    }
    stuecke.push({ schluessel, abdruck: abdruckVon(block), block });
  });
  return stuecke;
}

function tagesTrenner(text) {
  const el = document.createElement("div");
  el.className = "tagestrenner";
  el.textContent = text;
  return el;
}

// Jeder Block einzeln im Fangnetz: Wirft das Rendern eines Blocks einen
// Fehler (ein kaputt kodierter Link hat genau so die ganze Ansicht
// eingefroren), fällt NUR dieser Block auf schlichten Text zurück.
function verlaufBlockSicher(block) {
  try {
    return verlaufBlock(block);
  } catch {
    const notnagel = document.createElement("div");
    notnagel.className = "antwort";
    const blase = document.createElement("div");
    blase.className = "blase claude";
    blase.textContent = block?.text || "";
    notnagel.append(blase);
    return notnagel;
  }
}

// Den Verlauf zeichnen — und dabei nur anfassen, was sich geändert hat.
//
// Jede Sprechblase trägt ihren Schlüssel und ihren Fingerabdruck. Was beides
// noch hat, bleibt stehen; nur Neues wird gebaut. Vorher wurde bei jeder
// Änderung alles neu gebaut — mit tausend Blöcken Vergangenheit wäre das
// alle drei Sekunden ein Ruck. Die Werkzeug-Kästen ("Bash(…)", "Read(…)")
// gehören ins Terminal, nicht ins Gespräch — zusammenfassen() wirft sie raus.
function verlaufZeichnen() {
  const el = $("verlauf");
  const quelle = verlaufOhneNummern
    ? verlaufOhneNummern
    : [...verlaufBloecke.keys()].sort((a, b) => a - b).map((nr) => verlaufBloecke.get(nr));
  const stuecke = mitTagen(zusammenfassen(quelle));

  const vorhanden = new Map();
  for (const kind of el.children) {
    if (kind.dataset.schluessel) vorhanden.set(kind.dataset.schluessel, kind);
  }

  // Der Anker: die erste Blase, die bleibt. Kommt oben etwas dazu, halten wir
  // sie an Ort und Stelle — sonst spränge der Text unter dem Finger weg.
  let anker = null, ankerOben = 0;
  for (const st of stuecke) {
    const kind = vorhanden.get(st.schluessel);
    if (kind && kind.dataset.abdruck === st.abdruck) {
      anker = kind;
      ankerOben = kind.getBoundingClientRect().top;
      break;
    }
  }

  const kinder = stuecke.map((st) => {
    const alt = vorhanden.get(st.schluessel);
    if (alt && alt.dataset.abdruck === st.abdruck) return alt;
    const neu = st.tag ? tagesTrenner(st.tag) : verlaufBlockSicher(st.block);
    neu.dataset.schluessel = st.schluessel;
    neu.dataset.abdruck = st.abdruck;
    return neu;
  });
  el.replaceChildren($("verlauf-rand"), ...kinder);

  // Der Verlauf hat sich geändert — die Lupe muss ihre Treffer neu setzen.
  if (verlaufSuche) verlaufDurchsuchen(false);

  // Ans Ende ziehen, wenn wir mitlaufen sollen — aber erst in der nächsten
  // Bildwiederholung, wenn der neue Inhalt wirklich vermessen ist. Sofort wäre
  // scrollHeight noch der alte Wert, und wir landeten zu kurz.
  if (folgeUnten) {
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  } else if (anker) {
    el.scrollTop += anker.getBoundingClientRect().top - ankerOben;
  }
}

// --- Gesammelte Links --------------------------------------------------------
//
// Claude nennt einen Link — eine Vorschau, eine Doku, ein fertiger Entwurf —
// und zwei Antworten später ist er im Verlauf vergraben. Die Kette oben sammelt
// darum jeden Internet-Link aus Claudes Antworten, je Karte, der neueste
// zuerst. Was du rauswirfst, bleibt draußen, auch wenn der Link im Verlauf
// noch steht.

function linklisteSchluessel() { return `relay_links_${aktuelleSitzung.name}`; }
function linklisteWegSchluessel() { return `relay_links_weg_${aktuelleSitzung.name}`; }

function linklisteLesen(schluessel) {
  try {
    const roh = JSON.parse(localStorage.getItem(schluessel) || "[]");
    return Array.isArray(roh) ? roh : [];
  } catch { return []; }
}

function linklisteSchreiben(schluessel, liste) {
  try { localStorage.setItem(schluessel, JSON.stringify(liste)); } catch {}
}

// Zieht die Links aus einem Antwort-Text: Markdown-Links samt Anzeigetext,
// nackte Adressen ohne. Nur http und https — Server-Pfade und mailto nützen
// in einer Nachschlage-Liste am Handy nichts.
function linksAusText(text) {
  const funde = [];
  const muster = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>"'`\])]+)/g;
  let m;
  while ((m = muster.exec(text))) {
    // Satzzeichen am Ende gehören dem Satz, nicht dem Link — Sternchen
    // ebenso, die stammen aus **fetten** Links.
    const url = (m[2] || m[3] || "").replace(/[.,;:!?*]+$/, "");
    if (url.length > 10) funde.push({ url, wort: m[1] || "" });
  }
  return funde;
}

function linksSammeln(bloecke) {
  if (!aktuelleSitzung) return;
  const liste = linklisteLesen(linklisteSchluessel());
  const weg = new Set(linklisteLesen(linklisteWegSchluessel()));
  const bekannt = new Set(liste.map((l) => l.url));
  let neu = false;
  for (const block of bloecke) {
    if (block.typ !== "claude" || !block.text) continue;
    for (const fund of linksAusText(block.text)) {
      if (bekannt.has(fund.url) || weg.has(fund.url)) continue;
      bekannt.add(fund.url);
      // Die Uhrzeit der Antwort, nicht die des Einsammelns: Beim ersten
      // Öffnen einer Karte kommen sonst alle Links mit derselben Zeit herein.
      const zeit = Date.parse(block.zeit || "");
      liste.push({ url: fund.url, wort: fund.wort, wann: isNaN(zeit) ? Date.now() : zeit });
      neu = true;
    }
  }
  while (liste.length > 100) liste.shift();     // die ältesten fallen raus
  if (neu) linklisteSchreiben(linklisteSchluessel(), liste);
}

function linkRauswerfen(url) {
  linklisteSchreiben(
    linklisteSchluessel(),
    linklisteLesen(linklisteSchluessel()).filter((l) => l.url !== url)
  );
  // Merken, dass er raus soll — sonst sammelte ihn der nächste Takt gleich
  // wieder ein, solange er im Verlauf steht.
  const weg = linklisteLesen(linklisteWegSchluessel());
  if (!weg.includes(url)) weg.push(url);
  while (weg.length > 300) weg.shift();
  linklisteSchreiben(linklisteWegSchluessel(), weg);
}

// „Alle Karten dieses Ordners“: der Server liest die Links aus allen
// Gesprächsdateien des Ordners, auch aus längst beendeten Karten (V268,
// Roli 30.11.2026: nach dem Kartenwechsel gingen Mockup- und Film-Links
// verloren). Nur Anzeige, ohne Rauswerfen-Kreuz.
let linksModus = "karte";

async function linkBlattAlleZeigen() {
  const ziel = $("links-liste");
  ziel.replaceChildren();
  const warte = document.createElement("p");
  warte.className = "hinweis";
  warte.textContent = "Ich suche in allen Gesprächen dieses Ordners …";
  ziel.append(warte);
  let liste = [];
  try {
    const antwort = await api(`/sessions/${encodeURIComponent(aktuelleSitzung.name)}/links-alle`);
    liste = (await antwort.json()).links || [];
  } catch (fehler) {
    warte.textContent = `Das ging schief: ${fehler.message}`;
    return;
  }
  if (linksModus !== "alle") return;      // inzwischen umgeschaltet
  ziel.replaceChildren();
  if (!liste.length) {
    const leer = document.createElement("p");
    leer.className = "hinweis";
    leer.textContent = "In diesem Ordner hat Claude noch nie einen Internet-Link genannt.";
    ziel.append(leer);
    return;
  }
  liste.forEach((eintrag, nr) => {
    const zeile = document.createElement("div");
    zeile.className = "link-zeile";
    const a = document.createElement("a");
    a.className = "link-zeile-text";
    a.href = eintrag.url;
    a.target = "_blank";
    a.rel = "noopener";
    const titel = document.createElement("span");
    titel.className = "link-titel";
    titel.textContent = eintrag.wort || linkAnzeige(eintrag.url);
    const adresse = document.createElement("span");
    adresse.className = "link-adresse";
    adresse.textContent = eintrag.url.length > 70
      ? eintrag.url.slice(0, 42) + " … " + eintrag.url.slice(-24) : eintrag.url;
    const wann = document.createElement("span");
    wann.className = "link-zeit";
    wann.textContent = linkZeit(Date.parse(eintrag.zeit));
    if (eintrag.karte) {
      const karte = document.createElement("span");
      karte.className = "link-karte";
      karte.textContent = ` · Karte ${eintrag.karte}`;
      wann.append(karte);
    }
    if (nr === 0 && liste.length > 1) {
      const neu = document.createElement("span");
      neu.className = "link-neu";
      neu.textContent = "neueste";
      wann.append(" ", neu);
    }
    a.append(titel, adresse, wann);
    zeile.append(a);
    ziel.append(zeile);
  });
}

function linksModusSetzen(modus) {
  linksModus = modus;
  $("links-modus-karte").setAttribute("aria-pressed", String(modus === "karte"));
  $("links-modus-alle").setAttribute("aria-pressed", String(modus === "alle"));
  if (modus === "alle") linkBlattAlleZeigen(); else linkBlattZeigen();
}

function linkBlattZeigen() {
  if (!aktuelleSitzung) return;
  const ziel = $("links-liste");
  ziel.replaceChildren();
  const liste = linklisteLesen(linklisteSchluessel());

  if (!liste.length) {
    const leer = document.createElement("p");
    leer.className = "hinweis";
    leer.textContent = "Noch nichts gesammelt. Sobald Claude hier einen Link nennt, taucht er auf.";
    ziel.append(leer);
  }

  // Neueste oben, nach der Uhrzeit der Antwort sortiert. Drei fast gleiche
  // Anmelde-Links hintereinander ließen Roli am 20.11. den alten erwischen
  // (23:37: „wenn du gleich Links hast, sehe ich nicht, welches das neueste
  // ist“). Darum steht jetzt bei jedem die Uhrzeit, der oberste trägt
  // „neueste“, und die Adresse zeigt Anfang UND Ende, wo sich solche Links
  // unterscheiden.
  const sortiert = [...liste].reverse().sort((a, b) => (b.wann || 0) - (a.wann || 0));
  sortiert.forEach((eintrag, nr) => {
    const zeile = document.createElement("div");
    zeile.className = "link-zeile";

    const a = document.createElement("a");
    a.className = "link-zeile-text";
    a.href = eintrag.url;
    a.target = "_blank";
    a.rel = "noopener";
    const titel = document.createElement("span");
    titel.className = "link-titel";
    titel.textContent = eintrag.wort || linkAnzeige(eintrag.url);
    const adresse = document.createElement("span");
    adresse.className = "link-adresse";
    adresse.textContent = eintrag.url.length > 70
      ? eintrag.url.slice(0, 42) + " … " + eintrag.url.slice(-24) : eintrag.url;
    const wann = document.createElement("span");
    wann.className = "link-zeit";
    wann.textContent = linkZeit(eintrag.wann);
    if (nr === 0 && sortiert.length > 1) {
      const neu = document.createElement("span");
      neu.className = "link-neu";
      neu.textContent = "neueste";
      wann.append(" ", neu);
    }
    a.append(titel, adresse, wann);

    const wegKnopf = document.createElement("button");
    wegKnopf.type = "button";
    wegKnopf.className = "knopf-blank";
    wegKnopf.setAttribute("aria-label", "Link aus der Sammlung werfen");
    wegKnopf.textContent = "✕";
    wegKnopf.addEventListener("click", () => {
      linkRauswerfen(eintrag.url);
      zeile.remove();
      if (!$("links-liste").children.length) linkBlattZeigen();
    });

    zeile.append(a, wegKnopf);
    ziel.append(zeile);
  });

  $("links-blatt").hidden = false;
}

// „23:36“ für heute, „gestern 23:36“, sonst „18.11. 23:36“.
function linkZeit(wann) {
  const t = new Date(wann || 0);
  if (!wann || isNaN(t)) return "";
  const uhr = t.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const heute = new Date();
  const tage = Math.round((new Date(heute.toDateString()) - new Date(t.toDateString())) / 86400000);
  if (tage === 0) return uhr;
  if (tage === 1) return `gestern ${uhr}`;
  return `${t.getDate()}.${t.getMonth() + 1}. ${uhr}`;
}

function linkBlattZu() { $("links-blatt").hidden = true; }
$("knopf-linkliste").addEventListener("click", () => {
  // Frisch geöffnet beginnt immer mit dieser Karte.
  linksModus = "karte";
  $("links-modus-karte").setAttribute("aria-pressed", "true");
  $("links-modus-alle").setAttribute("aria-pressed", "false");
  linkBlattZeigen();
});
$("links-modus-karte").addEventListener("click", () => linksModusSetzen("karte"));
$("links-modus-alle").addEventListener("click", () => linksModusSetzen("alle"));
$("links-schatten").addEventListener("click", linkBlattZu);
$("links-schliessen").addEventListener("click", linkBlattZu);

// --- Die Lupe im Verlauf -----------------------------------------------------
//
// „Wo war das nochmal?" kostete bisher eine Claude-Antwort: Wartezeit, Geld
// und Kontext, obwohl die Antwort längst auf dem Bildschirm stand. Die Lupe
// sucht rein im Browser durch die angezeigten Blöcke, hebt Treffer hervor
// und springt mit den Pfeilen von einem zum nächsten. Sie filtert nicht —
// der Zusammenhang um den Treffer herum ist meist das, was man sehen will.

let verlaufSuche = "";       // das Suchwort, leer = Lupe zu
let suchTreffer = [];        // die <mark>-Elemente in Lesereihenfolge
let suchIndex = -1;          // welcher Treffer gerade „aktuell" ist

// Alle Markierungen wieder in schlichten Text zurückverwandeln.
function markierungenEntfernen() {
  for (const m of $("verlauf").querySelectorAll("mark.treffer")) {
    m.replaceWith(document.createTextNode(m.textContent));
  }
  $("verlauf").normalize();   // zerstückelte Textknoten wieder zusammenfügen
}

// Den Verlauf nach dem Suchwort durchkämmen und Treffer einpacken.
// springen=true: danach zum ersten Treffer (ab dem sichtbaren Bereich) gehen.
function verlaufDurchsuchen(springen = true) {
  const alterIndex = suchIndex;   // beim stillen Auffrischen bleibt der Treffer derselbe
  markierungenEntfernen();
  suchTreffer = [];
  suchIndex = -1;
  const wort = verlaufSuche.trim().toLowerCase();
  if (wort) {
    const laeufer = document.createTreeWalker($("verlauf"), NodeFilter.SHOW_TEXT);
    const knoten = [];
    while (laeufer.nextNode()) knoten.push(laeufer.currentNode);
    for (const k of knoten) {
      const text = k.nodeValue;
      let von = text.toLowerCase().indexOf(wort);
      if (von < 0) continue;
      const teile = document.createDocumentFragment();
      let bis = 0;
      while (von >= 0) {
        teile.append(text.slice(bis, von));
        const m = document.createElement("mark");
        m.className = "treffer";
        m.textContent = text.slice(von, von + wort.length);
        teile.append(m);
        suchTreffer.push(m);
        bis = von + wort.length;
        von = text.toLowerCase().indexOf(wort, bis);
      }
      teile.append(text.slice(bis));
      k.replaceWith(teile);
    }
  }
  if (springen && suchTreffer.length) {
    // Mit dem ersten Treffer anfangen, der noch nicht über dem Bildschirm
    // liegt — so landet man in der Nähe dessen, was man gerade liest.
    const oben = $("verlauf").getBoundingClientRect().top;
    let erster = suchTreffer.findIndex((m) => m.getBoundingClientRect().top >= oben);
    if (erster < 0) erster = suchTreffer.length - 1;
    trefferZeigen(erster);
  } else {
    // Stilles Auffrischen (der Verlauf hat sich nur erweitert): Markierung
    // behalten, nicht scrollen, das Mitlaufen nicht anhalten.
    trefferZeigen(Math.min(Math.max(alterIndex, 0), suchTreffer.length - 1), false);
  }
}

function trefferZeigen(i, scrollen = true) {
  suchTreffer.forEach((m) => m.classList.remove("aktuell"));
  const stand = $("verlauf-suche-stand");
  if (!suchTreffer.length) {
    suchIndex = -1;
    stand.textContent = verlaufSuche.trim() ? "0" : "";
    return;
  }
  suchIndex = (i + suchTreffer.length) % suchTreffer.length;
  const m = suchTreffer[suchIndex];
  m.classList.add("aktuell");
  stand.textContent = `${suchIndex + 1}/${suchTreffer.length}`;
  if (!scrollen) return;
  // Liegt der Treffer in einem zugeklappten Code-Block, erst aufklappen,
  // sonst gibt es nichts zum Hinspringen.
  const code = m.closest(".notiz.code");
  if (code && code.querySelector("pre").hidden) code.click();
  folgeUnten = false;   // beim Springen nicht gleich wieder ans Ende gezogen werden
  m.scrollIntoView({ block: "center", behavior: "smooth" });
}

function sucheOeffnen() {
  $("verlauf-suche").hidden = false;
  $("knopf-suche").classList.add("an");
  const feld = $("verlauf-suchfeld");
  feld.focus();
  feld.select();
}

function sucheSchliessen() {
  $("verlauf-suche").hidden = true;
  $("knopf-suche").classList.remove("an");
  $("verlauf-suchfeld").value = "";
  $("verlauf-suche-stand").textContent = "";
  verlaufSuche = "";
  markierungenEntfernen();
  suchTreffer = [];
  suchIndex = -1;
}

$("knopf-suche").addEventListener("click", () => {
  if ($("verlauf-suche").hidden) sucheOeffnen(); else sucheSchliessen();
});
$("verlauf-suche-zu").addEventListener("click", sucheSchliessen);
$("verlauf-suche-weiter").addEventListener("click", () => trefferZeigen(suchIndex + 1));
$("verlauf-suche-zurueck").addEventListener("click", () => trefferZeigen(suchIndex - 1));
$("verlauf-suchfeld").addEventListener("input", (e) => {
  verlaufSuche = e.target.value;
  verlaufDurchsuchen(true);
});
$("verlauf-suchfeld").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    trefferZeigen(suchIndex + (e.shiftKey ? -1 : 1));
  } else if (e.key === "Escape") {
    sucheSchliessen();
  }
});

// --- Claudes Rückfragen ------------------------------------------------------
//
// Bevor Claude eine Datei ändert oder einen Befehl ausführt, fragt es um
// Erlaubnis. Im Terminal drückt man eine Zifferntaste. Unterwegs stand die App
// bisher einfach still — sie zeigte "wartet auf dich", aber es gab nichts zum
// Antippen. Man musste die Erlaubnis in der offiziellen App erteilen.

let offeneFrage = "";

async function pruefeFrage() {
  if (!aktuelleSitzung || imTerminal) return;
  const fuer = aktuelleSitzung.name;     // die Knöpfe gehören nur zu dieser Karte

  let frage;
  try {
    frage = await (await api(
      `/sessions/${encodeURIComponent(fuer)}/frage`, taktOptionen()
    )).json();
  } catch {
    return;
  }
  if (aktuelleSitzung?.name !== fuer) return;   // inzwischen andere Karte offen

  // Der Anmelde-Stand fährt in derselben Antwort huckepack mit (siehe
  // Server). Er hat seinen eigenen Kasten und stört die Rückfragen nicht.
  zeigeAnmeldung(frage);

  const kasten = $("frage");
  if (!frage.moeglichkeiten) {
    kasten.hidden = true;
    offeneFrage = "";
    return;
  }

  // Dieselbe Frage nicht bei jedem Takt neu bauen — sonst springt ein Knopf
  // unter dem Finger weg, während man ihn drückt.
  const abdruck = JSON.stringify(frage);
  if (abdruck === offeneFrage) return;
  offeneFrage = abdruck;

  $("frage-text").textContent = frage.text;
  $("frage-knoepfe").replaceChildren(
    ...frage.moeglichkeiten.map((m) => {
      const knopf = document.createElement("button");
      // Die erste Antwort ist die zustimmende — sie bekommt das Gewicht.
      knopf.className = m.nummer === 1 ? "frage-knopf ja" : "frage-knopf";
      knopf.textContent = m.text;
      knopf.addEventListener("click", () => antworte(m.nummer, fuer));
      return knopf;
    })
  );
  kasten.hidden = false;
}

// Der Anmelde-Kasten: die ganze Claude-Anmeldung vom Handy aus, ohne SSH.
// Drei Stufen, gesteuert vom Server (huckepack im /frage-Takt):
//   "noetig" — Claude Code verlangt /login; der Kasten zeigt "Neu anmelden",
//              das den Login serverseitig sauber im Terminal startet.
//   "offen"  — der Login-Bildschirm liegt über der Eingabe; der Kasten zeigt
//              Link-Knöpfe und das Code-Feld. Der Code geht über einen
//              eigenen Endpunkt DIREKT in den Login-Bildschirm — der Weg
//              übers normale Eingabefeld scheiterte am 07.09., weil der
//              Dialog-Wächter den Login mit Escape wegdrückte.
let anmeldeLink = "";
// V248: Dieselbe Box dient auch der Anmeldung eines MCP-Servers (/mcp,
// „Authenticate“). Dann geht ins Feld die Adresse, auf die der Browser nach
// der Anmeldung umleitet, nicht ein Code.
let mcpModus = false;

function zeigeAnmeldung(frage) {
  const kasten = $("anmelde-link");
  const mcp = frage?.mcpAnmeldung || null;
  const warMcp = mcpModus;
  mcpModus = !!mcp;
  if (mcp) {
    anmeldeLink = mcp.link || "";
    $("anmelde-start").hidden = true;
    $("anmelde-oeffnen").hidden = !anmeldeLink;
    $("anmelde-kopieren").hidden = !anmeldeLink;
    $("anmelde-code-zeile").hidden = false;
    $("anmelde-code").placeholder = "Adresse aus dem Browser einfügen";
    $("anmelde-code").setAttribute("aria-label", "Adresse aus der Adresszeile des Browsers");
    $("anmelde-code-senden").textContent = "Adresse senden";
    $("anmelde-hinweis").textContent =
      `Anmeldung bei ${mcp.server || "dem MCP-Server"}: Link öffnen und anmelden. ` +
      "Danach zeigt der Browser einen Verbindungsfehler, das ist richtig so. " +
      "Kopiere die Adresse aus seiner Adresszeile (sie beginnt mit http://localhost) und füge sie hier ein. " +
      "Claude Code wartet nur etwa fünf Minuten, also zügig durchgehen; sonst im Terminal-Teil neu „Authenticate“ wählen." +
      (mcp.fehler ? ` Claude Code meldet: ${mcp.fehler}` : "");
    kasten.hidden = false;
    return;
  }
  if (warMcp) {
    $("anmelde-code").placeholder = "Code aus dem Browser einfügen";
    $("anmelde-code").setAttribute("aria-label", "Anmelde-Code aus dem Browser");
    $("anmelde-code-senden").textContent = "Code senden";
  }
  const stand = frage?.anmeldung || "";
  anmeldeLink = frage?.anmeldeLink || "";
  if (!stand && !anmeldeLink) {
    kasten.hidden = true;
    return;
  }
  $("anmelde-start").hidden = stand !== "noetig";
  $("anmelde-oeffnen").hidden = !anmeldeLink;
  $("anmelde-kopieren").hidden = !anmeldeLink;
  $("anmelde-code-zeile").hidden = stand !== "offen";
  $("anmelde-hinweis").textContent =
    stand === "noetig"
      ? "Die Claude-Anmeldung ist abgelaufen. „Neu anmelden“ startet den Login hier in der Sitzung."
      : "Claude Code braucht eine neue Anmeldung: Link öffnen, im Browser anmelden, den Code hier unten einfügen.";
  kasten.hidden = false;
}

$("anmelde-start").addEventListener("click", async () => {
  const knopf = $("anmelde-start");
  knopf.disabled = true;
  const fuer = aktuelleSitzung?.name;
  try {
    const antwort = await (await api(
      `/sessions/${encodeURIComponent(fuer)}/anmelden`,
      { method: "POST" }
    )).json();
    if (!nochOffen(fuer)) return;
    // Nicht auf den nächsten Takt warten — Link und Code-Feld sofort zeigen.
    zeigeAnmeldung({ anmeldung: "offen", anmeldeLink: antwort.link });
  } catch (err) {
    melde(err.message);
  } finally {
    knopf.disabled = false;
  }
});

$("anmelde-code-senden").addEventListener("click", async () => {
  const feld = $("anmelde-code");
  const code = feld.value.trim();
  if (!code) { feld.focus(); return; }
  const knopf = $("anmelde-code-senden");
  knopf.disabled = true;
  const fuer = aktuelleSitzung?.name;
  if (mcpModus) {
    melde("Adresse eingereicht, einen Moment …");
    try {
      const antwort = await (await api(
        `/sessions/${encodeURIComponent(fuer)}/mcp-rueckgabe`,
        { method: "POST", body: JSON.stringify({ adresse: code }) }
      )).json();
      if (!nochOffen(fuer)) return;
      if (antwort.erfolg) {
        feld.value = "";
        zeigeAnmeldung(null);
        melde("Angemeldet. Im Terminal steht, ob der Server jetzt verbunden ist.");
      } else {
        melde(antwort.fehler || "Die Anmeldung hat nicht geklappt. Bitte im Terminal nachsehen.");
      }
    } catch (err) {
      melde(err.message);
    } finally {
      knopf.disabled = false;
    }
    return;
  }
  melde("Code eingereicht — einen Moment …");
  try {
    const antwort = await (await api(
      `/sessions/${encodeURIComponent(fuer)}/anmelde-code`,
      { method: "POST", body: JSON.stringify({ code }) }
    )).json();
    if (!nochOffen(fuer)) return;
    if (antwort.erfolg) {
      feld.value = "";
      zeigeAnmeldung(null);
      melde("Angemeldet — die Sitzung läuft weiter.");
    } else {
      melde(antwort.fehler || "Die Anmeldung hat nicht geklappt — bitte im Terminal nachsehen.");
    }
  } catch (err) {
    melde(err.message);
  } finally {
    knopf.disabled = false;
  }
});

$("anmelde-oeffnen").addEventListener("click", () => {
  if (anmeldeLink) window.open(anmeldeLink, "_blank", "noopener");
});

$("anmelde-kopieren").addEventListener("click", async () => {
  if (!anmeldeLink) return;
  try {
    await navigator.clipboard.writeText(anmeldeLink);
    melde("Link kopiert.");
  } catch {
    melde("Kopieren ging nicht — nimm den Öffnen-Knopf.");
  }
});

async function antworte(nummer, fuer) {
  // Die Antwort geht an die Karte, in der die Frage stand, nie an die gerade
  // offene (Durchsicht 11.11.).
  if (aktuelleSitzung?.name !== fuer) return;
  const kasten = $("frage");
  kasten.hidden = true;
  offeneFrage = "";
  try {
    await api(`/sessions/${encodeURIComponent(fuer)}/antwort`, {
      method: "POST",
      body: JSON.stringify({ nummer }),
    });
    setTimeout(ladeVerlauf, 600);
  } catch (err) {
    melde(err.message);
  }
}

// Senden sperren, solange Claude arbeitet: aus dem Pfeil wird ein Stoppschild.
// Nachschieben während des Denkens verwirrte nur ("ist das angekommen?"); wer
// unterbrechen will, nimmt den Anhalten-Knopf.
function sendeSperren(sperr) {
  const knopf = $("knopf-senden");
  knopf.classList.toggle("blockiert", sperr);
  knopf.querySelector("use").setAttribute("href", sperr ? "#i-stopp-schild" : "#i-senden");
  knopf.setAttribute("aria-label", sperr ? "Claude arbeitet — Senden gesperrt" : "Senden");
}

// Der Anhalten-Knopf zeigt sich nur, während Claude wirklich arbeitet.
//
// Nebenbei erkennt diese Runde den Übergang von "arbeitet" zu "ruht" — den
// Moment, in dem Claude fertig geworden ist. Der Freisprech-Modus hängt daran:
// Genau dann liest die App die Antwort von selbst vor.
async function pruefeObClaudeArbeitet() {
  if (!aktuelleSitzung) return;
  try {
    const sitzungen = await (await api("/sessions", taktOptionen())).json();
    const jetzt = sitzungen.find((s) => s.name === aktuelleSitzung.name);
    const arbeitet = jetzt?.state === "running";

    // Solange Claude arbeitet, den Puffer immer wieder nachladen. So bleibt
    // "beschäftigt" DURCHGEHEND wahr — auch über die kurzen Atempausen zwischen
    // zwei Schritten hinweg, in denen der Zustand kurz auf "ruht" fällt. Ohne
    // das flackerte die Anzeige und der Freisprech-Vortrag löste zu früh aus.
    if (arbeitet) denktBis = Date.now() + 3500;
    beschaeftigt = Date.now() < denktBis;

    // Der Anhalten-Knopf folgt dem echten Zustand — anhalten kann man nur, was
    // wirklich läuft. Sperre und Anzeige folgen dem geglätteten "beschäftigt".
    $("knopf-abbrechen-arbeit").hidden = !arbeitet;
    jetztSendenPruefen(arbeitet);
    sendeSperren(beschaeftigt);
    $("denkt").hidden = !beschaeftigt;
    zeigeSitzungInfo(jetzt);
    zeigeModus(jetzt?.modus);

    // Wirklich fertig = war beschäftigt, ist es jetzt (nach dem Puffer) nicht
    // mehr — nicht schon bei einer kurzen Pause zwischendurch.
    if (warBeschaeftigt && !beschaeftigt) {
      if (freisprech && !imTerminal) {
        freisprechVorlesen();
      }
    }
    warBeschaeftigt = beschaeftigt;
  } catch {
    // dann eben nicht
  }
}

// „Jetzt senden“: Wer während der Arbeit etwas nachschiebt, sieht die Nachricht in Claude Code
// grau wartend. Der Knopf schickt sie sofort los (Strg+X Strg+S), unterbricht dabei den Zug.
let jetztSendenZuletzt = 0;
async function jetztSendenPruefen(arbeitet) {
  const knopf = $("knopf-jetzt-senden");
  if (!arbeitet || !aktuelleSitzung || imTerminal) { knopf.hidden = true; return; }
  if (Date.now() - jetztSendenZuletzt < 2500) return;     // nicht bei jedem Takt den Schirm lesen
  jetztSendenZuletzt = Date.now();
  const fuer = aktuelleSitzung.name;
  try {
    const d = await (await api(`/sessions/${encodeURIComponent(fuer)}/wartend`)).json();
    if (aktuelleSitzung && aktuelleSitzung.name === fuer) knopf.hidden = !d.wartend;
  } catch { knopf.hidden = true; }
}
$("knopf-jetzt-senden").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  try {
    await api(`/sessions/${encodeURIComponent(aktuelleSitzung.name)}/jetzt-senden`, { method: "POST" });
    $("knopf-jetzt-senden").hidden = true;
    melde("Nachgeschobenes wird jetzt gesendet.");
    setTimeout(ladeVerlauf, 800);
  } catch (err) { melde(err.message); }
});

$("knopf-abbrechen-arbeit").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  try {
    await api(`/sessions/${encodeURIComponent(aktuelleSitzung.name)}/abbrechen`, {
      method: "POST",
    });
    $("knopf-abbrechen-arbeit").hidden = true;
    setTimeout(ladeVerlauf, 600);
  } catch (err) {
    alert(err.message);
  }
});

function ansichtWechseln() {
  imTerminal = !imTerminal;

  $("verlauf").hidden = imTerminal;
  $("terminal").hidden = !imTerminal;
  $("sondertasten").hidden = !imTerminal;
  // Die Schnellbefehle gehören zur Lese-Ansicht — im Terminal tippt man direkt.
  $("schnellbefehle").hidden = imTerminal;
  if (imTerminal) $("denkt").hidden = true;
  // Der Knopf zeigt, wohin er führt — nicht, wo man ist.
  $("knopf-ansicht").querySelector("use")
    .setAttribute("href", imTerminal ? "#i-lesen" : "#i-terminal");

  if (imTerminal) {
    sucheSchliessen();   // die Lupe gehört zur Lese-Ansicht
    clearInterval(verlaufTakt);
    verlaufTakt = null;
    baueTerminal();
    fit.fit();
    verbinde(aktuelleSitzung.name);
  } else {
    steckdoseWeg();
    sitzungsTakt();
  }
}

$("knopf-ansicht").addEventListener("click", ansichtWechseln);

function baueTerminal() {
  if (term) return;

  term = new Terminal({
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    fontSize: 12,
    lineHeight: 1.25,
    cursorBlink: true,
    convertEol: true,
    theme: {
      background: "#16130F",
      foreground: "#F0EAE2",
      cursor: "#D9764F",
      selectionBackground: "#3A2419",
    },
  });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($("terminal"));
  terminalStileSpiegeln();
  term.onData((daten) => { anSteckdose(daten); });
  baueSondertasten();
}

// xterm setzt Schriftfarbe, Farbtabelle und Zeichenmaße über eigene <style>-Blöcke.
// Die Sicherheitsregel der App (style-src 'self') sperrt solche Blöcke, also erbte die
// Terminalschrift die Textfarbe der Seite: im hellen LEIT//PULS Dunkelblau auf Schwarz
// (Roli 26.10.2026 13:41 „im terminal kann man so nichts lesen“). Hier wird derselbe
// Text in ein per Skript gebautes Stilblatt übernommen, das die Regel erlaubt, und bei
// jeder Änderung durch xterm (Größe, Schrift) nachgezogen.
function terminalStileSpiegeln() {
  const blatt = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, blatt];
  const bloecke = [...$("terminal").querySelectorAll("style")];
  const abgleichen = () => blatt.replaceSync(bloecke.map((b) => b.textContent).join("\n"));
  const wache = new MutationObserver(abgleichen);
  for (const b of bloecke) wache.observe(b, { childList: true, characterData: true, subtree: true });
  abgleichen();
}

function oeffneSitzung(sitzung) {
  // Breite Ansicht: man wechselt direkt von Karte zu Karte, ohne den Zurück-Knopf.
  // Was der Zurück-Knopf sonst aufräumt, geschieht dann hier.
  if (aktuelleSitzung && aktuelleSitzung.name !== sitzung.name) {
    steckdoseWeg();
    gesehenMelden(aktuelleSitzung.name);
  }
  if (BREIT.matches) {
    // Die Liste läuft links weiter mit, also auch ihr Takt.
    if (!listeOffen) { listeOffen = true; listenTaktPlanen(); }
  } else {
    stoppeListe();
  }
  entwurfMerken();     // was in der vorigen Karte noch im Feld stand
  if (aktuelleSitzung && aktuelleSitzung.name !== sitzung.name) {
    feldFuerKarteLeeren();
    blaetterDerKarteZu();
    $("frage").hidden = true;    // Knöpfe der alten Karte gehören nicht in die neue
    offeneFrage = "";
    verlaufEtag = "";
  }
  gesehenMelden(sitzung.name);   // die Ungelesen-Markierung erlischt
  aktuelleSitzung = sitzung;
  offeneSitzungMerken(sitzung.name);
  sucheSchliessen();   // ein altes Suchwort gehört nicht zur neuen Karte
  // Anhänge gehören zu der Sitzung, aus der sie hochgeladen wurden — beim
  // Wechsel weg damit, sonst schickte man das Foto ins falsche Projekt.
  anhaengeLeeren();

  $("sitzung-name").textContent = benannt(sitzung);
  $("knopf-anheften").classList.toggle("an", sitzung.pinned);
  // Fremde Sitzungen räumt die App nicht weg, also auch keine Kiste.
  $("knopf-archivieren").hidden = sitzung.eigen === false;
  glockeZeigen(sitzung.notifyWhenDone);
  freisprechAnzeigen();
  // Erst die Liste holen, dann den Namen zeigen — sonst stünde beim ersten
  // Öffnen "Modell wählen", obwohl längst eines gesetzt ist.
  modelleHolen().then(() => {
    zeigeModell(sitzung.modell, sitzung.modellAufgeloest);
    zeigeSitzungInfo(null);
  });
  zeigeModus(sitzung.modus);
  zeige("sitzung");
  entwurfHolen();

  // Zum Lesen aufmachen, nicht ins Terminal. Das ist der Normalfall.
  imTerminal = false;
  $("verlauf").hidden = false;
  $("terminal").hidden = true;
  $("sondertasten").hidden = true;
  $("schnellbefehle").hidden = false;
  $("knopf-ansicht").querySelector("use").setAttribute("href", "#i-terminal");

  verlaufLeeren();
  $("frage").hidden = true;
  zeigeAnmeldung(null);
  feldAnpassen();          // beim Chat-Wechsel die Feldhöhe zurücksetzen — sonst
                           // stünde es riesig da, wenn vorher viel drin war
  offeneFrage = "";
  zuletztGesehen = "";     // neue Sitzung, alles frisch
  verlaufEtag = "";
  folgeUnten = true;       // beim Öffnen ans Ende, zum Neuesten
  beschaeftigt = false;    // Freisprech soll nicht sofort beim Öffnen auslösen
  warBeschaeftigt = false;
  zuletztVorgelesen = "";  // neue Sitzung: die erste Antwort darf vorgelesen werden
  denktBis = 0;
  $("denkt").hidden = true;
  nebenfrageZettelZu(true);   // der Zettel gehört zur vorigen Karte
  sendeSperren(false);
  sitzungsTakt();
  document.querySelectorAll("#liste .karte").forEach((k) => k.classList.toggle("aktiv", k.dataset.name === sitzung.name));
  zurHandAuffrischen();
}

// Der Sitzungs-Takt: Verlauf, Arbeitet-Claude, Rückfrage — und der Füllstand
// seltener, weil er jedes Mal die Mitschrift liest. Wie der Listen-Takt
// steuert er sich selbst (Akku-Stein 22.08.): Arbeitet Claude, alle drei
// Sekunden, damit die Antwort zügig erscheint. Ruht Claude, alle zwölf —
// dann kann sich nur durch dich etwas ändern, und Senden stößt den Takt
// ohnehin sofort an. Bei dunklem Bildschirm steht er ganz still; beim
// Aufwachen geht es sofort weiter (siehe visibilitychange).
let kontextZuletzt = 0;
let kontextFuer = "";         // für welche Karte der letzte Abruf war: ein Kartenwechsel hebelt die Sperre aus
let taktLauf = 0;             // jeder Anstoß zählt hoch; ein alter Lauf plant nichts mehr
async function sitzungsTakt() {
  const lauf = ++taktLauf;
  clearTimeout(verlaufTakt);
  verlaufTakt = null;
  if (!aktuelleSitzung || imTerminal || ruht()) return;
  ladeVerlauf();
  pruefeFrage();
  if (kontextFuer !== aktuelleSitzung.name || Date.now() - kontextZuletzt > 12000) {
    kontextFuer = aktuelleSitzung.name;
    kontextZuletzt = Date.now();
    aktualisiereKontextBalken();
  }
  // Erst die Antwort abwarten — dann stimmt "beschäftigt" für die Planung.
  // Und was auch immer dabei schiefgeht: Der nächste Takt wird geplant. Ein
  // Takt, der einmal ausfällt, darf nicht das Ende aller Takte sein.
  try {
    await pruefeObClaudeArbeitet();
  } finally {
    if (lauf === taktLauf && aktuelleSitzung && !imTerminal && !ruht()) {
      verlaufTakt = setTimeout(sitzungsTakt, beschaeftigt ? 3000 : 12000);
    }
  }
}

// Das Klopfen fürs Weiterlesen nach einem Anruf (pruefeObTonZurueck) bleibt
// ein eigener, billiger Takt ohne Netz — er muss auch in der Hosentasche
// weiterlaufen, wo der Sitzungs-Takt schläft.
setInterval(pruefeObTonZurueck, 3000);

// Bildschirm wieder an: SOFORT nachladen, nicht erst auf den nächsten Takt
// warten. Bewusst ohne Rücksicht auf einen schon geplanten Takt: Chrome auf
// Android friert eine App nach fünf Minuten im Hintergrund ein, und ein
// Zeitgeber, der in der Zeit fällig war, kommt danach nicht verlässlich —
// die Anzeige blieb dann stehen, bis man die App neu startete (Rolis Fund
// 25.08.: kurze Antwort im Brain, erst nach Neustart zu sehen). Die
// Takt-Funktionen räumen einen alten Zeitgeber selbst weg.
function sofortNachladen() {
  if (listeOffen) ladeListe().then(listenTaktPlanen);
  if (aktuelleSitzung && !imTerminal) sitzungsTakt();
  if (!$("ansicht-routinen").hidden) ladeRoutinen().then(routinenTaktPlanen);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sofortNachladen();
});

// Eingebettet als Reiter (LEIT//PULS zeigt die App in einem eingebetteten
// Fenster): Liegt ein anderer Reiter vorne, ist unser Fenster ausgeblendet —
// für den Browser aber nicht "hidden", also kommt beim Zurückwechseln kein
// visibilitychange. Ein IntersectionObserver auf dem Wurzelelement sagt uns,
// ob wir tatsächlich im Sichtfeld liegen (das funktioniert auch aus einem
// eingebetteten Fenster heraus, die Fenstergröße dagegen nicht — sie behält
// beim Ausblenden ihren alten Wert). Ruht die App unsichtbar, spart sie die
// Abfragen wie bei dunklem Bildschirm; beim Aufklappen lädt sie sofort nach.
let imSichtfeld = true;
function eingeklappt() {
  return !imSichtfeld;
}
// Ruht die App — Bildschirm dunkel oder Reiter zugeklappt?
function ruht() {
  return document.hidden || eingeklappt();
}
if ("IntersectionObserver" in window) {
  new IntersectionObserver((eintraege) => {
    const jetzt = eintraege[eintraege.length - 1].isIntersecting;
    if (!imSichtfeld && jetzt) sofortNachladen();
    imSichtfeld = jetzt;
  }).observe(document.documentElement);
}

function verbinde(name) {
  steckdose?.close();
  setzeVerbindung(false);
  if (steckdoseKarte !== name) steckdoseWartet = [];   // fremder Text bleibt nicht liegen
  steckdoseKarte = name;

  const protokoll = location.protocol === "https:" ? "wss:" : "ws:";
  const { cols, rows } = term;
  const diese = new WebSocket(
    `${protokoll}//${location.host}/ws/${encodeURIComponent(name)}?cols=${cols}&rows=${rows}`
  );
  steckdose = diese;
  diese.binaryType = "arraybuffer";

  // Alte Verbindungen melden ihr Ende erst später (close kommt asynchron).
  // Jede Meldung zählt nur, solange `diese` noch die aktuelle Verbindung ist,
  // sonst verbände ein spätes close die frische Verbindung gleich wieder neu.
  diese.addEventListener("open", () => {
    if (steckdose !== diese) return;
    setzeVerbindung(true);
    const wartet = steckdoseWartet;
    steckdoseWartet = [];
    for (const d of wartet) diese.send(d);
  });
  diese.addEventListener("message", (e) => {
    if (steckdose !== diese) return;
    term.write(new Uint8Array(e.data));
  });
  diese.addEventListener("close", () => {
    if (steckdose !== diese) return;
    setzeVerbindung(false);
    // Verbindung weg — auf dem Handy passiert das ständig, sobald der
    // Bildschirm ausgeht. Die Sitzung läuft weiter, wir hängen uns nur
    // wieder dran. ABER nur, solange wir wirklich im Terminal sind: In der
    // Leseansicht (imTerminal = false) hat der Wechsel die Verbindung bewusst
    // geschlossen — ohne diese Prüfung verbände sie sich sofort heimlich wieder
    // und ein unsichtbarer Terminal-Strom liefe samt Akku- und Datenverbrauch
    // weiter.
    if (imTerminal && aktuelleSitzung?.name === name && !$("ansicht-sitzung").hidden) {
      setTimeout(() => {
        if (steckdose === diese && imTerminal && aktuelleSitzung?.name === name) verbinde(name);
      }, 1500);
    }
  });
}

function setzeVerbindung(verbunden) {
  const anzeige = $("verbindung");
  anzeige.classList.toggle("weg", !verbunden);
  anzeige.lastChild.textContent = verbunden ? "verbunden" : "getrennt";
}

// Datum und Uhrzeit dieses Geräts, kurz gehalten — z. B. "18.07. 01:26".
// Claude Code hat keine eigene Uhr: Eine Sitzung läuft tagelang, und ohne
// diesen Hinweis weiß Claude bei "heute Abend" oder "in zwei Stunden" nicht,
// wann jetzt ist. Bewusst ohne Wochentag und Jahr — kurz im Verlauf, für Claude
// trotzdem eindeutig. Wir nehmen die Zeit des Handys, nicht die des Servers —
// der steht womöglich in einer anderen Zeitzone.
function jetztStempel() {
  const jetzt = new Date();
  const datum = jetzt.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
  const zeit = jetzt.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return `${datum} ${zeit}`;
}

// Text an die Sitzung schicken — von der Eingabezeile oder aus dem Verlauf.
// In der Lese-Ansicht gibt es keine offene Verbindung; der Text geht über den
// Server hinein und erscheint gleich als deine Blase im Verlauf.
async function sendeInSitzung(text) {
  if (!text || !aktuelleSitzung) return;

  if (imTerminal) {
    // Im rohen Terminal NICHT die Zeit voranstellen — dort tippst du Befehle,
    // und ein Zeitstempel davor wäre Unsinn.
    // Text und Enter NICHT im selben Paket: Kommen beide in einem Atemzug,
    // verschluckt Claude Code das Enter gelegentlich — der Text bleibt dann
    // als Geist in der Eingabezeile stehen und kommt nie an (26.08., drei
    // Karten). Dieselbe Pause wie beim Senden aus der Lese-Ansicht.
    const diese = steckdose;
    if (!anSteckdose(text)) { melde("Das Terminal ist nicht verbunden. Die Eingabe ging nicht raus."); return; }
    setTimeout(() => { if (steckdose === diese) anSteckdose("\r"); }, 350);
    return;
  }

  // Anmelde-Codes (nach /login) müssen UNVERÄNDERT ankommen — der Zeitstempel
  // davor machte den Code ungültig und die Anmeldung schlug immer fehl. Ein
  // Code ist leicht zu erkennen: ein langes Zeichenpaket ohne Leerzeichen,
  // wie es kein Mensch als Nachricht diktiert.
  const istCode = /^[A-Za-z0-9_#.-]{25,}$/.test(text);
  // Befehle an Claude Code (/doctor, /compact, ! ls …) erkennt es nur, wenn
  // Schrägstrich oder Ausrufezeichen ganz vorne stehen. Mit der Uhrzeit davor
  // kamen sie als normaler Text an (Roli 27.09.2026: „wäre da nicht auch sinnig,
  // dass ich sowas in der Relay-App eintragen kann").
  const istBefehl = /^\s*(\/[a-z]|!\s*\S)/i.test(text);
  const fuer = aktuelleSitzung.name;
  await api(`/sessions/${encodeURIComponent(fuer)}/senden`, {
    method: "POST",
    // Die Uhrzeit still vorangestellt, damit Claude immer weiß, wann jetzt ist.
    body: JSON.stringify({ text: istCode ? text : istBefehl ? text.trim() : `[${jetztStempel()}] ${text}` }),
  });
  // Inzwischen eine andere Karte offen: Die Nachricht ist raus, aber „beschäftigt“
  // und die Denk-Anzeige gehören nicht in die neue Karte.
  if (!nochOffen(fuer)) { melde("Gesendet."); return; }
  // Du hast gerade abgeschickt — jetzt willst du die Antwort sehen. Also wieder
  // ans Ende mitlaufen, egal wo du vorher standest.
  folgeUnten = true;
  // Sofort Rückmeldung: angekommen, und es arbeitet — kein stummer Stillstand
  // mehr, bis die Antwort kommt.
  melde("Gesendet — Claude denkt nach …");
  // Sofort auf "beschäftigt" schalten — mit großzügigem Puffer, bis die Arbeit
  // sichtbar anläuft. So sperrt der Senden-Knopf ohne Verzögerung und die
  // Anzeige steht von der ersten Sekunde an.
  denktBis = Date.now() + 6000;
  beschaeftigt = true;
  warBeschaeftigt = true;
  $("denkt").hidden = false;
  sendeSperren(true);
  // Den Takt neu anstoßen: Im Leerlauf schläft er bis zu zwölf Sekunden, und
  // so lange soll niemand auf die erste Zeile der Antwort warten.
  setTimeout(sitzungsTakt, 600);
}

// Eingabezeile: bequemer als direkt ins Terminal zu tippen, weil die
// Handytastatur so ihre Autokorrektur und das Diktieren anbieten kann.
$("eingabe-formular").addEventListener("submit", async (e) => {
  e.preventDefault();
  const feld = $("eingabe");
  const text = feld.value.trim();
  // Ein bloßer Anhang ohne ein Wort dazu darf raus — dann schaut Claude ihn
  // sich eben ohne weitere Anweisung an.
  if ((!text && !anhaenge.length) || !aktuelleSitzung) return;

  // Solange Claude arbeitet, nehmen wir nichts Neues an — das Nachschieben
  // führte nur zu "ist das angekommen?"-Verwirrung. Text und Anhänge bleiben
  // stehen, du kannst abschicken, sobald das Stoppschild wieder zum Pfeil wird.
  if (!imTerminal && beschaeftigt) {
    melde("Claude arbeitet noch — gleich wieder frei. Zum Unterbrechen den Anhalten-Knopf.");
    return;
  }

  // Erst das Mikrofon zum Schweigen bringen.
  //
  // Sonst hört es weiter zu, hält seinen bisherigen Satz noch fest und
  // schreibt ihn gleich wieder ins Feld — man löscht ihn und er kommt zurück.
  hoertStoppen?.();

  // Feld und Streifen sofort leeren; klemmt das Senden, stellen wir beides
  // wieder her.
  const gesamt = nachrichtMitAnhaengen(anhaenge, text);
  const gemerkt = anhaenge;
  const fuer = aktuelleSitzung.name;
  feld.value = "";
  feldAnpassen();           // sonst bleibt das Feld auf voller Höhe stehen
  entwurfMerken();          // der Entwurf ist abgeschickt, nichts mehr zu merken
  anhaengeLeeren();

  try {
    await sendeInSitzung(gesamt);
  } catch (err) {
    if (!nochOffen(fuer)) {
      // Inzwischen andere Karte offen: Der Text gehört nicht in ihr Feld. Er
      // kommt als Entwurf zurück in seine eigene Karte.
      try { if (text) localStorage.setItem(`relay_entwurf_${fuer}`, text); } catch { /* nicht merkbar */ }
      melde("Nicht gesendet. Der Text liegt als Entwurf in seiner Karte.");
      return;
    }
    feld.value = text;      // nichts verloren
    feldAnpassen();
    anhaenge = gemerkt;     // auch die Anhänge zurück
    anhangStreifenZeichnen();
    beschaeftigt = false;   // ging nicht raus — nicht fälschlich sperren
    sendeSperren(false);
    alert(err.message);
  }
});

// --- Schnellbefehle ----------------------------------------------------------
//
// Ein Tipp schickt einen fertigen Satz an Claude — genau denselben Weg wie die
// Eingabezeile. Solange Claude arbeitet, wird auch hier abgewiesen statt
// nachgeschoben (wie beim Stoppschild an der Eingabe).
async function schnellbefehl(text) {
  if (!aktuelleSitzung || imTerminal || !text) return;

  if (beschaeftigt) {
    melde("Claude arbeitet noch — gleich wieder frei.");
    return;
  }
  hoertStoppen?.();

  // Hängen Fotos oder Dateien am Feld, gehen sie mit — genau wie beim Senden
  // über die Eingabezeile. Sonst tippt man "Los geht's" und die eben angehängten
  // Bilder bleiben unbemerkt liegen. Pfade zuerst, der Befehlssatz dahinter.
  const gesamt = nachrichtMitAnhaengen(anhaenge, text);
  const gemerkt = anhaenge;
  const fuer = aktuelleSitzung.name;
  anhaengeLeeren();

  try {
    await sendeInSitzung(gesamt);
  } catch (err) {
    if (!nochOffen(fuer)) { melde(err.message); return; }   // andere Karte offen, dort nichts verstellen
    anhaenge = gemerkt;          // ging nicht raus — Anhänge zurück
    anhangStreifenZeichnen();
    beschaeftigt = false;
    sendeSperren(false);
    melde(err.message);
  }
}

// --- Nebenfrage (/btw) ---------------------------------------------------------
//
// Roli 31.10.2026 („13. Ja“, „17. Ja“): Während Claude arbeitet, ist Senden
// gesperrt. Eine kurze Frage nebenher soll trotzdem gehen, ohne die Arbeit zu
// stören. Claude Code kann das mit /btw. Die Antwort steht aber nur in einem
// Fenster im Terminal, nicht im Verlauf; die App liest sie vom Schirm und
// zeigt sie auf einem eigenen Zettel. Beim Schließen des Zettels schließt
// der Server auch das Fenster, sonst verschluckte es die nächste Nachricht.
let nebenfrageLauf = 0;        // zählt hoch, damit ein alter Abruf aufgibt
let nebenfrageSitzung = null;  // zu welcher Karte der Zettel gehört

function nebenfrageZettelZu(fensterSchliessen = true) {
  nebenfrageLauf++;
  $("nebenfrage-zettel").hidden = true;
  if (spricht && sprecherKnopf === $("nebenfrage-vorlesen")) stille();
  const sitzung = nebenfrageSitzung;
  nebenfrageSitzung = null;
  if (fensterSchliessen && sitzung) {
    api(`/sessions/${encodeURIComponent(sitzung)}/nebenfrage/schliessen`, { method: "POST" })
      .catch(() => {});
  }
}

async function nebenfrageStellen() {
  if (!aktuelleSitzung || imTerminal) return;
  const feld = $("eingabe");
  const frage = feld.value.replace(/\s+/g, " ").trim();
  if (!frage) {
    melde("Erst die Frage ins Feld schreiben oder diktieren, dann „Nebenfrage stellen“ antippen.");
    feld.focus();
    return;
  }
  hoertStoppen?.();
  const sitzung = aktuelleSitzung.name;
  const lauf = ++nebenfrageLauf;
  nebenfrageSitzung = sitzung;
  $("nebenfrage-frage").textContent = frage;
  $("nebenfrage-antwort").textContent = "Claude antwortet …";
  $("nebenfrage-vorlesen").hidden = true;
  $("nebenfrage-zettel").hidden = false;
  feld.value = "";
  feldAnpassen();
  entwurfMerken();
  try {
    await api(`/sessions/${encodeURIComponent(sitzung)}/nebenfrage`, {
      method: "POST",
      body: JSON.stringify({ text: frage }),
    });
  } catch (err) {
    if (lauf !== nebenfrageLauf) return;
    feld.value = frage;        // nichts verloren
    feldAnpassen();
    nebenfrageSitzung = null;
    $("nebenfrage-zettel").hidden = true;
    melde(err.message || "Die Nebenfrage ging nicht raus.");
    return;
  }
  // Das Fenster zeigt eine lange Frage auf eine Zeile gekürzt (mit „…“),
  // darum zählt nur, dass sie mit dem gekürzten Anfang übereinstimmt.
  const passt = (vomSchirm) => {
    const kurz = (vomSchirm || "").replace(/…$/, "").replace(/\s+/g, " ").trim();
    return kurz.length > 0 && frage.startsWith(kurz);
  };
  const ende = Date.now() + 120000;
  while (lauf === nebenfrageLauf && Date.now() < ende) {
    await new Promise((r) => setTimeout(r, 1500));
    if (lauf !== nebenfrageLauf) return;
    let stand;
    try {
      stand = await (await api(`/sessions/${encodeURIComponent(sitzung)}/nebenfrage`)).json();
    } catch {
      continue;
    }
    if (lauf !== nebenfrageLauf) return;
    if (stand.offen && stand.fertig && passt(stand.frage) && stand.antwort) {
      $("nebenfrage-antwort").textContent = stand.antwort;
      $("nebenfrage-vorlesen").hidden = false;
      if (freisprech) sprich(stand.antwort, $("nebenfrage-vorlesen"));
      return;
    }
    if (!stand.offen && Date.now() > ende - 110000) {
      // Das Fenster ist nach über zehn Sekunden zu, ohne dass wir eine
      // Antwort gesehen haben (jemand hat im Terminal Escape gedrückt).
      $("nebenfrage-antwort").textContent =
        "Das Antwortfenster wurde im Terminal geschlossen, bevor die Antwort ankam.";
      return;
    }
  }
  if (lauf === nebenfrageLauf) {
    $("nebenfrage-antwort").textContent =
      "Nach zwei Minuten kam keine Antwort. Im Terminal nachsehen.";
  }
}

$("knopf-nebenfrage").addEventListener("click", nebenfrageStellen);
$("nebenfrage-zu").addEventListener("click", () => nebenfrageZettelZu(true));
$("nebenfrage-vorlesen").addEventListener("click", (e) => {
  tonEntsperren();
  const knopf = e.currentTarget;
  if (spricht && sprecherKnopf === knopf) { stille(); return; }
  sprich($("nebenfrage-antwort").textContent, knopf);
});

function befehlsmenue(auf) {
  const wrap = $("schnellbefehle").querySelector(".befehle-wand-wrap");
  $("befehle-mehr").hidden = !auf;
  wrap.classList.toggle("offen", auf);
}

$("schnellbefehle").addEventListener("click", (e) => {
  // War das gerade ein langer Druck? Dann wurde der Satz schon ins Feld gelegt —
  // den nachklappernden Klick nicht auch noch als Senden werten.
  if (langerDruckAus) { langerDruckAus = false; return; }

  // Der Zauberstab klappt das Menü nach oben auf oder wieder zu.
  if (e.target.closest("#knopf-mehr-befehle")) {
    befehlsmenue($("befehle-mehr").hidden);
    return;
  }
  // Der "Eigene Befehle"-Knopf öffnet das Verwalten-Blatt — vor der Sende-
  // Prüfung, denn er trägt selbst die chip-menu-Klasse und würde sonst senden.
  if (e.target.closest("#knopf-befehle-verwalten")) {
    befehleBlattAuf();
    befehlsmenue(false);
    return;
  }
  // Ein Menüpunkt sendet und schließt gleich wieder.
  const menuBefehl = e.target.closest(".chip-menu");
  if (menuBefehl) {
    schnellbefehl(menuBefehl.dataset.text);
    befehlsmenue(false);
    return;
  }
  const chip = e.target.closest(".chip");
  if (chip) schnellbefehl(chip.dataset.text);
});

// Tippt man neben das Menü, klappt es zu.
document.addEventListener("click", (e) => {
  if (!e.target.closest(".befehle-wand-wrap")) befehlsmenue(false);
});

// --- Langer Druck auf einen Schnellbefehl: erst ins Feld statt sofort senden ---
//
// Kurzer Tipp sendet wie gewohnt (der schnelle Weg). Hältst du einen Befehl
// dagegen einen Moment, wandert sein Satz ins Textfeld — dann kannst du noch
// etwas anhängen und selbst senden. Ein Wischen (die Chip-Reihe ist scrollbar)
// soll das nicht auslösen, darum bricht eine größere Fingerbewegung ab.
let druckZeit = null;         // Timer, der den langen Druck erkennt
let druckStart = null;        // wo der Finger aufsetzte — für die Wisch-Schwelle
let langerDruckAus = false;   // löste gerade ein langer Druck aus? (Klick unterdrücken)

function chipInsFeld(text) {
  const feld = $("eingabe");
  const vorher = feld.value.trim();
  feld.value = (vorher ? vorher + " " : "") + text;
  feldAnpassen();
  feld.focus();
  const ende = feld.value.length;
  try { feld.setSelectionRange(ende, ende); } catch { /* manche Felder mögen das nicht */ }
  try { navigator.vibrate?.(15); } catch { /* Handy ohne Vibration */ }
  melde("In die Eingabe gelegt — ergänze noch etwas und sende selbst.");
}

function druckAbbrechen() {
  if (druckZeit) { clearTimeout(druckZeit); druckZeit = null; }
  druckStart = null;
}

$("schnellbefehle").addEventListener("pointerdown", (e) => {
  langerDruckAus = false;                    // jeder neue Druck fängt sauber an
  const chip = e.target.closest(".chip, .chip-menu");
  // Nur echte Befehls-Chips — nicht der „Eigene Befehle"-Knopf (trägt zwar
  // chip-menu, aber keinen data-text).
  if (!chip || chip.id === "knopf-befehle-verwalten" || !chip.dataset.text) return;

  druckStart = { x: e.clientX, y: e.clientY };
  druckZeit = setTimeout(() => {
    langerDruckAus = true;
    chipInsFeld(chip.dataset.text);
    if (chip.classList.contains("chip-menu")) befehlsmenue(false);
    druckZeit = null;
  }, 500);
});

$("schnellbefehle").addEventListener("pointermove", (e) => {
  // Erst eine deutliche Bewegung (Wischen/Scrollen) bricht ab — kleines Zittern
  // beim Halten nicht.
  if (!druckStart) return;
  if (Math.abs(e.clientX - druckStart.x) > 10 || Math.abs(e.clientY - druckStart.y) > 10) {
    druckAbbrechen();
  }
});

$("schnellbefehle").addEventListener("pointerup", druckAbbrechen);
$("schnellbefehle").addEventListener("pointercancel", druckAbbrechen);

// --- Eigene Schnellbefehle ---------------------------------------------------
//
// Zu den fest eingebauten Sätzen darfst du dir eigene anlegen: ein Name auf dem
// Knopf, ein fertiger Satz dahinter. Sie liegen auf DEINEM SERVER (seit V161),
// also auf jedem Gerät dieselben — vorher lagen sie im Gerätespeicher, und wer
// am Handy einen Befehl anlegte, fand am Rechner eine leere Leiste vor (Rolis
// Fund 08.09.). Der Gerätespeicher bleibt als Puffer: Damit steht die Leiste
// sofort beim Öffnen da, auch bevor der Server geantwortet hat, und sie
// überlebt einen Ausflug ohne Netz.
const BEFEHLE_SPEICHER = "eigene-schnellbefehle";
// Merker, dass die Erstbefüllung mit den Standard-Sätzen schon lief. Ohne den
// würde ein gelöschter Standard bei jedem Laden wiederkommen.
const BEFEHLE_INIT = "eigene-schnellbefehle-init";

// Die früher fest verdrahteten Sätze — jetzt nur noch die STARTausstattung. Beim
// allerersten Laden landen sie im Gerätespeicher und sind ab dann ganz normale,
// änder- und löschbare Befehle. Die ersten drei stehen in der sichtbaren Leiste.
const STANDARD_BEFEHLE = [
  { label: "Los geht's",     text: "Ja, super — leg los.",             leiste: true  },
  { label: "Weiter",         text: "Mach bitte weiter.",               leiste: true  },
  { label: "Zusammenfassen", text: "Fass mir das bitte kurz zusammen.", leiste: true  },
  { label: "Kürzer",         text: "Fass dich bitte kürzer.",          leiste: false },
  { label: "Einfacher",      text: "Erklär's mir bitte einfacher.",    leiste: false },
];

// Welcher Befehl gerade bearbeitet wird (sein Index) — oder null beim Neuanlegen.
let befehlBearbeitung = null;

// Die Befehle im Arbeitsspeicher — die Quelle der Wahrheit. Der Gerätespeicher
// ist nur die Sicherung nach außen; klappt die nicht (strenger Privatmodus),
// gelten die Befehle wenigstens für diese Sitzung, statt ganz zu verschwinden.
let eigeneBefehle = null;

function eigeneBefehleLesen() {
  if (eigeneBefehle) return eigeneBefehle;

  let gespeichert = null;
  try { gespeichert = JSON.parse(localStorage.getItem(BEFEHLE_SPEICHER)); } catch { /* kein Speicher */ }
  gespeichert = Array.isArray(gespeichert) ? gespeichert : null;

  let schonBefuellt = null;
  try { schonBefuellt = localStorage.getItem(BEFEHLE_INIT); } catch { /* kein Speicher */ }

  if (schonBefuellt) {
    // Schon umgestellt: nehmen, was da ist (auch eine leere Liste — dann hat man
    // bewusst alles gelöscht, und nichts kommt ungefragt zurück).
    eigeneBefehle = gespeichert || [];
  } else {
    // Erstmalige Umstellung: die Standard-Sätze VOR die evtl. schon vorhandenen
    // eigenen stellen, dann als erledigt merken.
    eigeneBefehle = [...STANDARD_BEFEHLE, ...(gespeichert || [])];
    // Noch nicht zum Server: Der sagt beim Start selbst, ob er schon eine
    // Liste hat (befehleVomServerHolen) — sonst überschriebe die Startaus-
    // stattung eines frischen Geräts die echte Liste des Servers.
    eigeneBefehleSchreiben(eigeneBefehle, false);
    try { localStorage.setItem(BEFEHLE_INIT, "1"); } catch { /* dann eben diese Sitzung */ }
  }
  return eigeneBefehle;
}

function eigeneBefehleSchreiben(liste, zumServer = true) {
  eigeneBefehle = liste;      // immer im Arbeitsspeicher halten
  try { localStorage.setItem(BEFEHLE_SPEICHER, JSON.stringify(liste)); }
  catch { /* nicht merkbar — dann gelten sie eben nur für diese Sitzung */ }
  if (zumServer) befehleHochschicken(liste);
}

// Die Liste zum Server bringen, damit die anderen Geräte sie sehen. Ohne
// await: Der Knopf soll sofort reagieren. Geht es schief (kein Netz), bleibt
// der Gerätespeicher — und beim nächsten Ändern mit Netz geht die ganze Liste
// erneut hoch, es fehlt also nichts.
async function befehleHochschicken(liste) {
  try {
    await api("/befehle", { method: "PUT", body: JSON.stringify({ befehle: liste }) });
  } catch {
    melde("Die Befehle sind auf diesem Gerät gespeichert, aber noch nicht auf dem Server.");
  }
}

// Beim Start die Befehle des Servers holen — die gelten. Kennt der Server noch
// keine (frisch umgestellt), schicken wir ihm, was auf diesem Gerät liegt;
// so geht bei der Umstellung nichts verloren.
async function befehleVomServerHolen() {
  let antwort;
  try {
    antwort = await (await api("/befehle")).json();
  } catch {
    return;               // kein Netz: der Gerätespeicher tut es auch
  }
  if (antwort.bekannt) {
    // Auch eine leere Liste gilt: dann hat jemand bewusst alles gelöscht.
    eigeneBefehleSchreiben(antwort.befehle, false);
  } else {
    eigeneBefehleSchreiben(eigeneBefehleLesen(), true);
  }
  eigeneBefehleZeichnen();
  if (!$("ansicht-einstellungen").hidden) befehleListeZeichnen();
}

// Die eigenen Befehle als Chips: die mit "leiste" in die sichtbare Reihe neben
// den festen dreien, alle anderen ins Zauberstab-Menü.
function eigeneBefehleZeichnen() {
  const menu = $("eigene-befehle");
  const reihe = $("chip-reihe-eigene");
  menu.textContent = "";
  reihe.textContent = "";
  for (const b of eigeneBefehleLesen()) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.dataset.text = b.text;      // dataset ist sicher — landet nie als HTML
    chip.textContent = b.label;      // textContent, denn der Name kommt von dir
    if (b.leiste) {
      chip.className = "chip";        // sichtbare Leiste — sendet über denselben Klick-Weg
      reihe.appendChild(chip);
    } else {
      chip.className = "chip-menu";   // hinterm Zauberstab
      menu.appendChild(chip);
    }
  }
}

// Die Liste im Verwalten-Blatt — jede Zeile mit einem Kreuz zum Löschen.
// Vorschläge vom Spickzettel „Claude Desktop App“ (Monitor-Baustein 14, Roli 01.11.2026 „16. Ja“).
// /advisor fehlt absichtlich: In Claude Code 2.1.316 gibt es ihn hier nicht (Probe 01.11.). Die
// Aufträge zu Schaltzentrale und Untersessions sind auf unsere Karten in tmux umformuliert.
const VORSCHLAG_BEFEHLE = [
  { label: "/doctor", text: "/doctor", hilfe: "Prüft Einstellungen, CLAUDE.md und Skills auf Veraltetes und Widersprüche." },
  { label: "/skill-doctor", text: "/skill-doctor", hilfe: "Zeigt je Skill, wie viel Kontext er belegt und wie oft er genutzt wird." },
  { label: "/insights", text: "/insights", hilfe: "Bericht darüber, wie du Claude Code nutzt und wo es hakt." },
  { label: "/recap", text: "/recap", hilfe: "Fasst zusammen, wo die Karte steht, zum Beispiel nach einer Pause." },
  { label: "Karten-Überblick", text: "Sieh mit ListAgents nach, welche Karten gerade laufen, und sag mir kurz, wo etwas auf mich wartet.", hilfe: "Die Schaltzentrale aus dem Spickzettel, auf unsere Karten zugeschnitten." },
  { label: "In Teile zerlegen", text: "Zerleg das in einzelne Aufgaben und starte für jede einen Unteragenten. Fass mir am Ende die Ergebnisse zusammen.", hilfe: "Große Aufgabe mit mehreren Teilen, Untersitzungen als Unteragenten." },
  { label: "Ergebnis prüfen", text: "Öffne das Ergebnis im Browser, klick dich einmal durch und prüf es auch in Handybreite. Behebe, was nicht funktioniert.", hilfe: "Claude testet selbst, was er gebaut hat." },
  { label: "Git einrichten", text: "Richte in diesem Ordner Git ein, damit ich im Bereich Änderungen Zeile für Zeile sehe, was du machst.", hilfe: "Ohne Git bleibt der Block „Änderungen“ leer." },
  { label: "Kurz und ohne Fachwörter", text: "Antworte ab jetzt kurz und erkläre jeden Fachbegriff in einem Satz.", hilfe: "Ausgabestil für diese Karte." },
];

function befehlVorschlaegeZeichnen() {
  const ziel = $("befehle-vorschlaege");
  if (!ziel) return;
  ziel.textContent = "";
  const vorhanden = new Set(eigeneBefehleLesen().map((b) => b.label));
  const offen = VORSCHLAG_BEFEHLE.filter((v) => !vorhanden.has(v.label));
  if (!offen.length) {
    const p = document.createElement("p");
    p.className = "hinweis";
    p.textContent = "Alle Vorschläge sind schon in deinem Menü.";
    ziel.appendChild(p);
    return;
  }
  for (const v of offen) {
    const zeile = document.createElement("div");
    zeile.className = "befehl-zeile";
    const text = document.createElement("div");
    text.className = "befehl-text";
    const name = document.createElement("strong");
    name.textContent = v.label;
    const hilfe = document.createElement("div");
    hilfe.className = "hinweis";
    hilfe.textContent = v.hilfe;
    text.append(name, hilfe);
    const knopf = document.createElement("button");
    knopf.type = "button";
    knopf.className = "knopf-blank";
    knopf.textContent = "Hinzufügen";
    knopf.setAttribute("aria-label", `${v.label} ins Menü legen`);
    knopf.addEventListener("click", () => {
      eigeneBefehleSchreiben([...eigeneBefehleLesen(), { label: v.label, text: v.text, leiste: false }]);
      befehleListeZeichnen();
      eigeneBefehleZeichnen();
    });
    zeile.append(text, knopf);
    ziel.appendChild(zeile);
  }
}

function befehleListeZeichnen() {
  befehlVorschlaegeZeichnen();
  const liste = $("befehle-liste");
  liste.textContent = "";
  const befehle = eigeneBefehleLesen();
  if (!befehle.length) {
    const leer = document.createElement("p");
    leer.className = "hinweis";
    leer.textContent = "Noch keine eigenen Befehle.";
    liste.appendChild(leer);
    return;
  }
  befehle.forEach((b, i) => {
    const zeile = document.createElement("div");
    zeile.className = "befehl-zeile" + (i === befehlBearbeitung ? " wird-bearbeitet" : "");

    // Ein Tipp auf den Text lädt den Befehl ins Formular zum Ändern.
    const text = document.createElement("button");
    text.type = "button";
    text.className = "befehl-text";
    text.setAttribute("aria-label", "Befehl bearbeiten");
    const name = document.createElement("strong");
    name.textContent = b.label;
    const satz = document.createElement("span");
    satz.textContent = b.text;
    text.append(name, satz);
    text.addEventListener("click", () => befehlBearbeiten(i));

    // Ein sichtbarer Stift-Knopf — damit man das Ändern nicht erraten muss (der
    // Tipp auf den Namen tut dasselbe, war aber unsichtbar).
    const stift = document.createElement("button");
    stift.type = "button";
    stift.className = "befehl-stift";
    stift.setAttribute("aria-label", "Befehl ändern");
    stift.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-stift"/></svg>';
    stift.addEventListener("click", () => befehlBearbeiten(i));

    const weg = document.createElement("button");
    weg.type = "button";
    weg.className = "befehl-weg";
    weg.setAttribute("aria-label", "Befehl löschen");
    weg.textContent = "✕";
    weg.addEventListener("click", () => {
      const rest = eigeneBefehleLesen();
      rest.splice(i, 1);
      eigeneBefehleSchreiben(rest);
      befehlFormZuruecksetzen();     // ein evtl. laufendes Bearbeiten passt nach dem Löschen nicht mehr
      befehleListeZeichnen();
      eigeneBefehleZeichnen();
    });

    // Umschalter: steht der Befehl in der sichtbaren Leiste oder nur im Menü?
    const leiste = document.createElement("button");
    leiste.type = "button";
    leiste.className = "befehl-leiste" + (b.leiste ? " an" : "");
    leiste.setAttribute("aria-label", b.leiste ? "Aus der Leiste nehmen" : "In die Leiste stellen");
    leiste.textContent = "Leiste";
    leiste.addEventListener("click", () => befehlLeisteUmschalten(i));

    // Griff zum Verschieben (Roli 18.10.2026 „6. Ja“): an ihm zieht man die Zeile
    // nach oben oder unten, die Leiste übernimmt die Reihenfolge. Das Ziehen sitzt
    // hier und nicht in der Leiste selbst, weil dort langer Druck schon den Satz
    // ins Feld legt und die Leiste seitlich rollt.
    const griff = document.createElement("button");
    griff.type = "button";
    griff.className = "befehl-griff";
    griff.setAttribute("aria-label", "Zum Verschieben ziehen");
    griff.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/>'
      + '<circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/>'
      + '<circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
    griff.addEventListener("pointerdown", (e) => befehlZiehenStart(e, zeile));

    zeile.dataset.index = i;
    zeile.append(griff, text, stift, leiste, weg);
    liste.appendChild(zeile);
  });
}

// Eine Zeile am Griff ziehen: Die Zeile wandert im Blatt sofort mit, beim
// Loslassen gilt die neue Reihenfolge und geht zum Server.
function befehlZiehenStart(e, zeile) {
  e.preventDefault();
  const liste = $("befehle-liste");
  const finger = e.pointerId;
  // Die Lauscher hängen an der ganzen Seite, nicht am Griff: Wird die Zeile im
  // Blatt umgehängt, verliert der Griff sonst den Finger und das Ziehen reißt ab.
  zeile.classList.add("wird-gezogen");
  try { navigator.vibrate?.(10); } catch { /* Handy ohne Vibration */ }

  const bewegen = (ev) => {
    if (ev.pointerId !== finger) return;
    ev.preventDefault();
    // Die Zeile vor die erste andere Zeile setzen, deren Mitte unter dem Finger liegt.
    const andere = [...liste.querySelectorAll(".befehl-zeile")].filter((z) => z !== zeile);
    const davor = andere.find((z) => {
      const r = z.getBoundingClientRect();
      return ev.clientY < r.top + r.height / 2;
    });
    if (davor) { if (zeile.nextElementSibling !== davor) liste.insertBefore(zeile, davor); }
    else if (liste.lastElementChild !== zeile) liste.appendChild(zeile);
  };
  const ende = (ev) => {
    if (ev.pointerId !== finger) return;
    document.removeEventListener("pointermove", bewegen);
    document.removeEventListener("pointerup", ende);
    document.removeEventListener("pointercancel", ende);
    zeile.classList.remove("wird-gezogen");
    const alt = eigeneBefehleLesen();
    const reihenfolge = [...liste.querySelectorAll(".befehl-zeile")].map((z) => Number(z.dataset.index));
    if (reihenfolge.every((n, k) => n === k)) return;      // nichts bewegt
    eigeneBefehleSchreiben(reihenfolge.map((n) => alt[n]));
    befehlFormZuruecksetzen();     // ein laufendes Bearbeiten zeigte sonst auf die falsche Zeile
    befehleListeZeichnen();
    eigeneBefehleZeichnen();
  };
  document.addEventListener("pointermove", bewegen, { passive: false });
  document.addEventListener("pointerup", ende);
  document.addEventListener("pointercancel", ende);
}

// Einen Befehl in die sichtbare Leiste stellen oder wieder ins Menü nehmen.
function befehlLeisteUmschalten(i) {
  const befehle = eigeneBefehleLesen();
  if (!befehle[i]) return;
  befehle[i].leiste = !befehle[i].leiste;
  eigeneBefehleSchreiben(befehle);
  befehleListeZeichnen();
  eigeneBefehleZeichnen();
}

// Formular leeren und zurück in den Neuanlegen-Zustand (Knopf: „Hinzufügen").
function befehlFormZuruecksetzen() {
  befehlBearbeitung = null;
  $("befehl-label").value = "";
  $("befehl-text").value = "";
  $("befehl-hinzufuegen").textContent = "Hinzufügen";
}

// Einen bestehenden Befehl zum Ändern ins Formular holen.
function befehlBearbeiten(i) {
  const b = eigeneBefehleLesen()[i];
  if (!b) return;
  befehlBearbeitung = i;
  $("befehl-label").value = b.label;
  $("befehl-text").value = b.text;
  $("befehl-hinzufuegen").textContent = "Speichern";
  befehleListeZeichnen();       // hebt die Zeile hervor, die gerade dran ist
  $("befehl-label").focus();
}

function befehleBlattAuf() {
  befehlFormZuruecksetzen();
  befehleListeZeichnen();
  $("befehle-blatt").hidden = false;
}
function befehleBlattZu() { $("befehle-blatt").hidden = true; }

$("befehle-schatten").addEventListener("click", befehleBlattZu);
$("befehle-schliessen").addEventListener("click", befehleBlattZu);

$("befehl-hinzufuegen").addEventListener("click", () => {
  const label = $("befehl-label").value.trim();
  const text = $("befehl-text").value.trim();
  if (!label || !text) {
    melde("Bitte einen Namen und den Satz eintragen.");
    return;
  }
  const befehle = eigeneBefehleLesen();
  if (befehlBearbeitung !== null && befehle[befehlBearbeitung]) {
    // Ändern — die Leiste-Wahl des Befehls erhalten, nicht überschreiben.
    befehle[befehlBearbeitung] = { label, text, leiste: befehle[befehlBearbeitung].leiste };
    eigeneBefehleSchreiben(befehle);
    befehlFormZuruecksetzen();
    befehleListeZeichnen();
    eigeneBefehleZeichnen();
    melde("Befehl geändert.");
  } else {
    befehle.push({ label, text, leiste: false });   // neuer Befehl startet im Menü
    eigeneBefehleSchreiben(befehle);
    befehlFormZuruecksetzen();
    befehleListeZeichnen();
    eigeneBefehleZeichnen();
    melde("Befehl angelegt.");
  }
});

// Beim Start die gespeicherten Befehle ins Menü holen.
eigeneBefehleZeichnen();

// --- Ein Foto an Claude ------------------------------------------------------
//
// Claude Code kann Bilder von der Festplatte lesen. Also legt der Server das
// Foto dort ab und wir reichen den Pfad in die Sitzung — genau so, wie man ihn
// am Rechner selbst eintippen würde. Ein Screenshot erklärt oft mehr als drei
// Absätze, und unterwegs ist ein Foto schneller als jede Beschreibung.

// Die Anhänge, die beim nächsten Senden mitgehen. Früher stand ihr Pfad roh
// im Eingabefeld — eine kryptische Zeile, die man aus Versehen zerpflückte.
// Jetzt liegen sie hier und stehen als kleine Vorschau über dem Feld; der Pfad
// wird erst beim Absenden vorangestellt.
let anhaenge = [];

function anhangStreifenZeichnen() {
  const streifen = $("anhang-streifen");
  streifen.textContent = "";
  streifen.hidden = anhaenge.length === 0;

  anhaenge.forEach((a) => {
    const chip = document.createElement("div");
    chip.className = a.istBild ? "anhang-chip" : "anhang-chip datei";

    if (a.istBild) {
      const bild = document.createElement("img");
      bild.src = a.url;
      bild.alt = "Angehängtes Foto";
      chip.appendChild(bild);
    } else {
      // Dokumente haben kein Vorschaubild — Symbol und Name müssen reichen.
      chip.insertAdjacentHTML("beforeend",
        '<svg viewBox="0 0 24 24"><use href="#i-datei"/></svg>');
      const name = document.createElement("span");
      name.textContent = a.name;               // textContent, nie innerHTML: der Name kommt vom Gerät
      chip.appendChild(name);
    }

    const weg = document.createElement("button");
    weg.type = "button";
    weg.className = "anhang-weg";
    weg.setAttribute("aria-label", "Anhang wegnehmen");
    weg.insertAdjacentHTML("beforeend",
      '<svg viewBox="0 0 24 24"><use href="#i-kreuz"/></svg>');
    weg.addEventListener("click", () => {
      anhaenge = anhaenge.filter((x) => x !== a);
      anhangStreifenZeichnen();
    });
    chip.appendChild(weg);

    streifen.appendChild(chip);
  });
}

function anhaengeLeeren() {
  anhaenge = [];
  anhangStreifenZeichnen();
}

// Anhang-Pfade und Text zu einer Nachricht verbinden — Pfade zuerst, genau so,
// wie man es am Rechner eintippte. Steckt ein ZIP-Archiv dabei, geht ein Satz
// mit: Ein Archiv nur abzulegen bringt nichts, es soll auch geöffnet werden —
// aber erst nach einem Blick hinein, nicht blind.
function nachrichtMitAnhaengen(liste, text) {
  const teile = [...liste.map((a) => a.pfad), text].filter(Boolean);
  // Der Server benennt Dokumente um (Zeitstempel statt Name). Damit Claude
  // trotzdem weiß, was er vor sich hat — etwa eine SKILL.md —, reist der
  // Name vom Handy als Satz mit.
  for (const a of liste) {
    if (!a.istBild && a.name && !a.pfad.endsWith("/" + a.name)) {
      teile.push(`(Die Datei ${a.pfad} hieß auf dem Handy „${a.name}".)`);
    }
  }
  if (liste.some((a) => a.pfad.toLowerCase().endsWith(".zip"))) {
    teile.push("(Angehängt ist ein ZIP-Archiv. Schau zuerst hinein, was es enthält, und entpacke es dann an eine passende Stelle.)");
  }
  return teile.join(" ");
}

// Mehrere Anhänge auf einmal hochladen — Fotos wie Dokumente. Jeder Anhang geht
// einzeln an den Server, der die Datei im Projektordner ablegt und den kurzen
// Pfad zurückgibt. Statt in den Text wandert jeder in den Vorschau-Streifen;
// abgeschickt wird erst, wenn du auf Senden tippst — so kannst du noch etwas
// dazuschreiben.
async function anhaengeHochladen(dateien, endpunkt, feldname, knopf) {
  dateien = [...dateien];
  if (!dateien.length || !aktuelleSitzung) return;

  const istBild = endpunkt === "bild";
  const fuer = aktuelleSitzung.name;   // die Anhänge gehören zu dieser Karte
  knopf.classList.add("laedt");
  try {
    for (const datei of dateien) {
      const paket = new FormData();
      // Kein Content-Type setzen: Der Browser muss die Grenzmarke selbst
      // eintragen, sonst kommt das Paket zerrissen an.
      paket.append(feldname, datei);
      const antwort = await fetch(
        `/api/sessions/${encodeURIComponent(fuer)}/${endpunkt}`,
        { method: "POST", body: paket }
      );
      if (!antwort.ok) {
        const koerper = await antwort.json().catch(() => ({}));
        throw new Error(koerper.detail || "Der Anhang kam nicht an.");
      }
      const { pfad } = await antwort.json();
      // Karte gewechselt, während es lud: nicht an die neue Karte hängen.
      if (!nochOffen(fuer)) { melde("Der Anhang gehörte zur vorigen Karte und wurde nicht angehängt."); return; }
      const dateiname = pfad.split("/").pop();
      anhaenge.push({
        pfad,
        istBild,
        // Für die Kachel der schöne Name vom Gerät, sonst der vom Server.
        name: datei.name || dateiname,
        // Nur Fotos haben eine Vorschau — über denselben Weg, über den auch der
        // Verlauf ein geschicktes Foto wieder anzeigt.
        url: istBild
          ? `/api/bilder/${encodeURIComponent(fuer)}/${encodeURIComponent(dateiname)}`
          : "",
      });
    }
    anhangStreifenZeichnen();
    $("eingabe").focus();
    melde(anhaenge.length === 1
      ? "Angehängt — schreib etwas dazu und sende ab."
      : `${anhaenge.length} Anhänge — schreib etwas dazu und sende ab.`);
  } catch (err) {
    alert(err.message);
  } finally {
    knopf.classList.remove("laedt");
  }
}

// Das Anhängen-Blatt. Der Fortschritt beim Hochladen zeigt sich am Plus-Knopf —
// die einzelnen Symbole gibt es ja nicht mehr, sie stecken jetzt hier drin.
function anhangBlattAuf() { $("anhang-blatt").hidden = false; }
function anhangBlattZu() { $("anhang-blatt").hidden = true; }

$("knopf-anhang").addEventListener("click", anhangBlattAuf);
$("anhang-schatten").addEventListener("click", anhangBlattZu);
$("anhang-schliessen").addEventListener("click", anhangBlattZu);

// Erst das Blatt schließen, dann den Wähler öffnen: Sonst liegt das Blatt beim
// Zurückkommen aus der Kamera noch über der Eingabe.
function ausBlatt(waehler) {
  return () => { anhangBlattZu(); $(waehler).click(); };
}

// Die Kamera direkt: capture="environment" am Wähler öffnet sofort die
// Kamera-App statt der Galerie — Foto knipsen, hängt dran, fertig. Der
// Galerie-Weg daneben bleibt für Screenshots und alte Bilder.
$("kachel-kamera").addEventListener("click", ausBlatt("kamera-waehler"));
$("kamera-waehler").addEventListener("change", (e) => {
  const dateien = [...e.target.files];
  e.target.value = "";
  anhaengeHochladen(dateien, "bild", "bild", $("knopf-anhang"));
});

$("kachel-bild").addEventListener("click", ausBlatt("bild-waehler"));
$("bild-waehler").addEventListener("change", (e) => {
  // ERST die Auswahl in ein eigenes Array kopieren, DANN das Feld leeren.
  // e.target.files ist eine lebende Liste — leert man das Feld vorher, ist die
  // gerade gewählte Datei weg, bevor sie hochlädt. Genau daran scheiterte das
  // Foto-Senden: auswählen ging, absenden nicht.
  const dateien = [...e.target.files];
  e.target.value = "";                 // damit dieselbe Auswahl nochmal ginge
  galerieHochladen(dateien);
});

// Aus der Galerie kommen auch Videos (Roli 13.12.2026). Der Bild-Weg nimmt nur
// Fotos bis 20 MB, alles andere geht über den Datei-Weg (bis 200 MB).
async function galerieHochladen(dateien) {
  const bilder = dateien.filter((d) => !(d.type || "").startsWith("video/"));
  const videos = dateien.filter((d) => (d.type || "").startsWith("video/"));
  if (videos.some((d) => d.size > 200 * 1024 * 1024)) {
    alert("Ein Video ist größer als 200 MB. Kürze es oder nimm es kleiner auf.");
    return;
  }
  if (bilder.length) await anhaengeHochladen(bilder, "bild", "bild", $("knopf-anhang"));
  if (videos.length) await anhaengeHochladen(videos, "datei", "datei", $("knopf-anhang"));
}

$("kachel-datei").addEventListener("click", ausBlatt("datei-waehler"));
$("datei-waehler").addEventListener("change", (e) => {
  const dateien = [...e.target.files];
  e.target.value = "";
  anhaengeHochladen(dateien, "datei", "datei", $("knopf-anhang"));
});

// Einfügen aus der Zwischenablage: Am Rechner kopiert man einen Screenshot
// (Snipping Tool, Druck-Taste) und will ihn mit Strg+V direkt anhängen — ohne
// den Umweg, erst eine Datei zu speichern und nachher wieder zu löschen.
// Der Lauscher sitzt am ganzen Dokument, nicht am Eingabefeld: Es soll egal
// sein, wo der Fokus gerade steht. Text-Einfügen bleibt unberührt — nur wenn
// wirklich ein Bild in der Zwischenablage liegt, greifen wir ein.
document.addEventListener("paste", (e) => {
  const bilder = [...(e.clipboardData?.items || [])]
    .filter((eintrag) => eintrag.kind === "file" && eintrag.type.startsWith("image/"))
    .map((eintrag) => eintrag.getAsFile())
    .filter(Boolean);
  if (!bilder.length) return;
  e.preventDefault();
  if (!aktuelleSitzung) {
    melde("Erst eine Sitzung öffnen — dann landet das Bild dort.");
    return;
  }
  anhaengeHochladen(bilder, "bild", "bild", $("knopf-anhang"));
});

// --- Das Eingabefeld wächst mit ----------------------------------------------
//
// Beim Diktieren lief der Text nach rechts aus dem Feld — man sprach ins Leere
// und wusste nicht, ob überhaupt etwas ankommt. Jetzt wächst das Feld, solange
// man spricht, und man sieht seinen Satz entstehen.

const eingabeFeld = $("eingabe");

function feldAnpassen() {
  eingabeFeld.style.height = "auto";
  // Bis zu einer Höhe, ab der es selbst scrollt — sonst frisst ein langer
  // Monolog den halben Bildschirm. Wie hoch, steht im Stil und hängt vom Gerät
  // ab (am Rechner mehr als am Handy); von dort geholt, statt die Zahl hier ein
  // zweites Mal festzuschreiben und beim nächsten Mal zu vergessen.
  const grenze = parseFloat(getComputedStyle(eingabeFeld).maxHeight) || 160;
  eingabeFeld.style.height = Math.min(eingabeFeld.scrollHeight, grenze) + "px";
  // Das Lösch-Kreuz nur zeigen, wenn es etwas zu löschen gibt. Hier, weil
  // jeder Weg, der das Feld füllt oder leert (Tippen, Diktat, Glätten,
  // Senden, Entwurf), am Ende feldAnpassen() ruft.
  const kreuz = $("knopf-leeren");
  if (kreuz) kreuz.hidden = !eingabeFeld.value;
}

// Das Kreuz im Feld: alles weg — Text, Entwurf, und ein laufendes Diktat
// gleich mit (sonst schriebe es den nächsten Satz wieder hinein).
$("knopf-leeren")?.addEventListener("click", () => {
  hoertStoppen?.();
  eingabeFeld.value = "";
  feldAnpassen();
  entwurfMerken();
  eingabeFeld.focus();
});

// --- Nicht vergessen, wo du warst ------------------------------------------
//
// Android wirft die App im Hintergrund gern weg, wenn der Speicher knapp wird;
// beim Zurückkommen lädt sie frisch — und stand dann auf der Startseite, der
// halb getippte Text war weg. Deshalb merken wir uns die offene Karte und den
// Entwurf im Feld und stellen beides beim Start wieder her. Der Entwurf wird
// je Karte gemerkt, damit ein Text nicht in der falschen Sitzung auftaucht.
const OFFENE_SITZUNG = "relay_offene_sitzung";

function entwurfSchluessel() {
  return aktuelleSitzung ? `relay_entwurf_${aktuelleSitzung.name}` : null;
}

function entwurfMerken() {
  const k = entwurfSchluessel();
  if (!k) return;
  try {
    if (eingabeFeld.value.trim()) localStorage.setItem(k, eingabeFeld.value);
    else localStorage.removeItem(k);
  } catch { /* nicht merkbar */ }
}

// Der Text im Feld und ein laufendes Diktat gehören zur Karte, in der sie
// entstanden sind. Nach dem Sichern des Entwurfs muss beides weg, sonst
// schickte Senden den Text der alten Karte an die neue, und das Diktat
// schriebe in ein fremdes Feld (Durchsicht 11.11.).
// Blätter, die zu einer Karte gehören (Modellwahl, Verbrauch, Datei, Zurückspulen),
// gehen beim Wechsel zu. Sonst träfe ein Tipp darin die neue Karte.
function blaetterDerKarteZu() {
  blattZu();
  verbrauchBlattZu();
  $("datei-blatt").hidden = true;
  dateiLauf++;
  rewindZu();
}

function feldFuerKarteLeeren() {
  hoertStoppen?.();
  eingabeFeld.value = "";
  feldAnpassen();
}

function entwurfHolen() {
  const k = entwurfSchluessel();
  if (!k || eingabeFeld.value) return;
  try {
    const text = localStorage.getItem(k);
    if (text) { eingabeFeld.value = text; feldAnpassen(); }
  } catch { /* dann eben leer */ }
}

// Die Karte, die beim Start wieder aufgehen soll — oder keine.
function offeneSitzungMerken(name) {
  try {
    if (name) localStorage.setItem(OFFENE_SITZUNG, name);
    else localStorage.removeItem(OFFENE_SITZUNG);
  } catch { /* nicht merkbar */ }
}

async function sitzungWiederOeffnen(sitzungen) {
  let name = null;
  try { name = localStorage.getItem(OFFENE_SITZUNG); } catch { return; }
  if (!name) return;
  try {
    if (!Array.isArray(sitzungen)) sitzungen = await (await api("/sessions")).json();
  } catch { return; }
  const s = sitzungen.find((x) => x.name === name);
  if (s) oeffneSitzung(s);
  else offeneSitzungMerken(null);     // die Karte gibt es nicht mehr
}

eingabeFeld.addEventListener("input", () => { feldAnpassen(); entwurfMerken(); });
// Diktat und Glätten setzen den Text ohne input-Ereignis — beim Wegschalten
// sichern wir darum in jedem Fall noch einmal. Vorher geht das Mikrofon aus:
// Android würgt die Erkennung im Hintergrund ohnehin ab, und der Neustart
// schrieb das Feld dann ohne den halb gesprochenen Satz neu — beim Wegwerfen
// der Seite überschrieb genau dieser Stand den guten Entwurf.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  hoertStoppen?.();
  entwurfMerken();
});
window.addEventListener("pagehide", entwurfMerken);

// Enter schickt ab; Umschalt+Enter macht einen Absatz.
eingabeFeld.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("eingabe-formular").requestSubmit();
  }
});

// --- Diktieren ---------------------------------------------------------------
//
// Im Auto ist Tippen keine Option. Ein Druck auf das Mikrofon, sprechen, und
// der Text steht im Feld — abgeschickt wird erst, wenn du es willst, damit ein
// Verhörer nicht sofort bei Claude landet.

// Welches Diktat gilt: "google" (Spracherkennung des Browsers, Vorgabe) oder
// "whisper" (Aufnahme geht zum eigenen Server, Roli 31.10.2026 „10. Ja“). Die Wahl
// steht in den Einstellungen und wird auf dem Gerät gemerkt.
function diktatArt() {
  try { return localStorage.getItem("diktat_art") === "whisper" ? "whisper" : "google"; }
  catch { return "google"; }
}

// Aufnahme mit MediaRecorder, Erkennung auf dem Server. Der Text kommt erst nach
// dem zweiten Tipp (nicht mitlaufend) und wird hinter den vorhandenen Text gesetzt.
async function whisperDiktat(knopf, feld) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    alert("Dieser Browser kann nicht aufnehmen. Stelle das Diktat in den Einstellungen auf Google.");
    return;
  }
  let strom;
  try {
    strom = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    alert("Ohne Zugriff aufs Mikrofon kann ich nicht zuhören. Erlaube es in den Browser-Einstellungen.");
    return;
  }
  const vorher = feld.value ? feld.value.trimEnd() + " " : "";
  const rec = new MediaRecorder(strom);
  const stuecke = [];
  let verwerfen = false;
  let beendet = false;
  const MAX_MS = 150000;        // der Server nimmt höchstens 180 Sekunden
  const frist = setTimeout(() => zustand.fertig(), MAX_MS);

  // Stille-Erkennung (Roli 02.11.2026 „11. Ja“): Hat man gesprochen und danach 2,5 Sekunden
  // geschwiegen, endet die Aufnahme von selbst. Kommt in den ersten 12 Sekunden gar keine Sprache,
  // wird verworfen. Der Pegel wird alle 100 ms gemessen; als Sprache gilt, was deutlich über dem
  // leisesten bisherigen Pegel (Grundrauschen) liegt, mindestens 0,02.
  let wache = null, kontext = null;
  try {
    const AK = window.AudioContext || window.webkitAudioContext;
    if (AK) {
      kontext = new AK();
      const analyse = kontext.createAnalyser();
      analyse.fftSize = 1024;
      kontext.createMediaStreamSource(strom).connect(analyse);
      const werte = new Float32Array(analyse.fftSize);
      const start = Date.now();
      let boden = 0.05, gesprochen = false, letzteSprache = start;
      wache = setInterval(() => {
        analyse.getFloatTimeDomainData(werte);
        let q = 0; for (const v of werte) q += v * v;
        const pegel = Math.sqrt(q / werte.length);
        const jetzt = Date.now();
        // Grundrauschen = leisester Pegel bisher (steigt langsam wieder, höchstens 0,05)
        boden = Math.min(0.05, boden * 1.01, pegel + 1e-4);
        const schwelle = Math.max(0.02, boden * 3);
        if (pegel > schwelle) { gesprochen = true; letzteSprache = jetzt; }
        if (gesprochen && jetzt - letzteSprache >= 2500) zustand.fertig();
        else if (!gesprochen && jetzt - start >= 12000) zustand.abbrechen();
      }, 100);
    }
  } catch { /* ohne Stille-Erkennung: man tippt wie bisher zum Beenden */ }

  const aufraeumen = () => {
    clearTimeout(frist);
    clearInterval(wache);
    try { kontext?.close(); } catch { /* egal */ }
    strom.getTracks().forEach((t) => t.stop());
    knopf.classList.remove("hoert");
    $("knopf-diktat-weg").hidden = true;
    feld.placeholder = "Nachricht an Claude …";
    hoertStoppen = null;
    hoertVerwerfen = null;
  };

  const zustand = {
    whisper: true,
    // zweiter Tipp: aufhören und erkennen lassen
    fertig() { if (!beendet) { beendet = true; if (rec.state !== "inactive") rec.stop(); } },
    // alles andere (Absenden, Kartenwechsel): aufhören, nichts schreiben
    abbrechen() { verwerfen = true; zustand.fertig(); },
  };

  rec.ondataavailable = (e) => { if (e.data.size) stuecke.push(e.data); };
  rec.onstop = async () => {
    aufraeumen();
    hoert = null;
    if (verwerfen || !stuecke.length) return;
    feld.placeholder = "Ich schreibe auf …";
    knopf.classList.add("laedt");
    try {
      const antwort = await fetch("/api/diktat", {
        method: "POST",
        headers: { "Content-Type": rec.mimeType || "audio/webm" },
        body: new Blob(stuecke, { type: rec.mimeType || "audio/webm" }),
      });
      if (antwort.status === 401) { zeige("anmeldung"); return; }
      if (!antwort.ok) {
        const k = await antwort.json().catch(() => ({}));
        melde(fehlerText(k) || "Das Diktat ließ sich gerade nicht erkennen.");
        return;
      }
      const { text } = await antwort.json();
      if (!text) { melde("Ich habe nichts verstanden."); return; }
      feld.value = (feld.value && feld.value.trimEnd() ? feld.value.trimEnd() + " " : vorher) + text;
      feldAnpassen();
      feld.scrollTop = feld.scrollHeight;
      entwurfMerken();
      autoSendePlanen(2);   // Freisprech: nach kurzer Frist mit Zähler und Stopp absenden
    } catch {
      melde("Das Diktat ließ sich gerade nicht erkennen. Nimm es nochmal auf.");
    } finally {
      knopf.classList.remove("laedt");
      feld.placeholder = "Nachricht an Claude …";
    }
  };

  hoert = zustand;
  hoertStoppen = () => zustand.abbrechen();
  hoertVerwerfen = () => { zustand.abbrechen(); feld.value = vorher.trimEnd(); feldAnpassen(); };
  $("knopf-diktat-weg").hidden = false;
  knopf.classList.add("hoert");
  feld.placeholder = "Ich höre zu … zum Beenden nochmal tippen oder kurz schweigen";
  rec.start();
}

const Spracherkennung = window.SpeechRecognition || window.webkitSpeechRecognition;
let hoert = null;
let hoertStoppen = null;    // beendet das Zuhören — von überall her aufrufbar
let hoertVerwerfen = null;  // beendet es und wirft das Diktierte weg

$("knopf-diktat").addEventListener("click", () => {
  const knopf = $("knopf-diktat");
  const feld = $("eingabe");

  // Eigenes Diktat (Whisper auf dem Server): ein Tipp startet die Aufnahme,
  // der nächste beendet sie und schickt sie zur Erkennung.
  if (diktatArt() === "whisper") {
    if (hoert?.whisper) { hoert.fertig(); return; }
    if (hoert) { hoertStoppen?.(); return; }
    if (spricht) stille();
    whisperDiktat(knopf, feld);
    return;
  }

  if (!Spracherkennung) {
    alert("Dieser Browser kann nicht zuhören. Nimm das Mikrofon auf der Tastatur.");
    return;
  }

  // Nochmal tippen heißt: aufhören.
  if (hoert) {
    hoertStoppen?.();
    return;
  }

  // Läuft gerade ein Vortrag, ist das Mikrofon der Wunsch „jetzt rede ich":
  // Vortrag aus. Vorher hörte das Mikrofon zwar zu, warf aber alles weg, was
  // es während des Vortrags verstand — es leuchtete, und nichts kam an (30.08.).
  if (spricht) stille();

  // Was schon im Feld stand, bleibt stehen; das Diktat kommt dahinter.
  const vorher = feld.value ? feld.value.trimEnd() + " " : "";
  let fertig = "";        // die abgeschlossenen Sätze
  let willHoeren = true;  // erst ein zweiter Tipp beendet es
  // Wann zuletzt etwas verstanden wurde. Ein offenes Mikrofon streamt
  // pausenlos Ton zur Erkennung — im Freisprech-Modus blieb es nach jedem
  // Vortrag offen, bis man es selbst ausschaltete, und fraß den Akku (Rolis
  // Fund 07.09.). Nach zwei Minuten Stille geht es darum von selbst zu.
  let zuletztGehoert = Date.now();
  const STILLE_GRENZE = 120000;

  function lauschen() {
    const erkennung = new Spracherkennung();
    hoert = erkennung;

    erkennung.lang = "de-DE";
    erkennung.interimResults = true;

    // NICHT durchgehend zuhören.
    //
    // Chrome auf Android hält sich hier nicht an die Erwartung: Statt ein
    // Ergebnis laufend zu überarbeiten, hängt es jeden Zwischenstand als
    // neues Ergebnis an — "ich", "ich bin", "ich bin sehr". Wer die
    // aneinanderreiht, bekommt "ichich binich bin sehr".
    //
    // Also lassen wir es je einen Satz erkennen und starten danach neu. Dann
    // gibt es immer nur ein Ergebnis, und die Frage stellt sich nicht.
    erkennung.continuous = false;

    erkennung.onstart = () => {
      knopf.classList.add("hoert");
      feld.placeholder = "Ich höre …";
    };

    erkennung.onresult = (e) => {
      // Redet die App gerade selbst, ist alles, was hereinkommt, ihre eigene
      // Stimme aus dem Lautsprecher — nicht deine. Weghören. Eine Pause ist
      // aber keine Rede: Dann darf diktiert werden.
      if (spricht && !manuellPausiert) return;

      // Nur das jüngste Ergebnis zählt — alles davor ist schon in `fertig`.
      const letztes = e.results[e.results.length - 1];
      const stueck = letztes[0].transcript;
      zuletztGehoert = Date.now();
      autoSendePlanen();

      if (letztes.isFinal) {
        fertig += stueck.trim() + " ";
        feld.value = (vorher + fertig).trimStart();
      } else {
        feld.value = (vorher + fertig + stueck).trimStart();
      }

      // Mitwachsen und mitlaufen: Du sollst sehen, dass er dich hört.
      feldAnpassen();
      feld.scrollTop = feld.scrollHeight;
      // Jedes Stück sofort in den Entwurf — stirbt die Seite in der
      // Hosentasche, ist das Gesprochene trotzdem gemerkt.
      entwurfMerken();
    };

    erkennung.onerror = (e) => {
      tonEreignis("mik-erkennung-fehler", { fehler: e.error });
      if (e.error === "not-allowed") {
        willHoeren = false;
        alert("Ohne Zugriff aufs Mikrofon kann ich nicht zuhören. Erlaube es in den Browser-Einstellungen.");
      }
      // "no-speech" heißt nur: gerade war Stille. Kein Grund aufzuhören.
    };

    erkennung.onend = () => {
      // Lange nichts gehört: Mikrofon zu, statt endlos weiterzustreamen.
      if (willHoeren && Date.now() - zuletztGehoert > STILLE_GRENZE) {
        hoertStoppen?.();
        melde("Mikrofon aus — zwei Minuten nichts gehört.");
        return;
      }
      // Ein Satz ist durch. Weiter zuhören, bis du das Mikrofon ausschaltest.
      if (willHoeren) {
        lauschen();
        return;
      }
      hoert = null;
      knopf.classList.remove("hoert");
      feld.placeholder = "Nachricht an Claude …";
    };

    erkennung.start();
  }

  // Nochmal tippen — oder Absenden — heißt: aufhören.
  hoertStoppen = () => {
    autoSendeAbbrechen();
    willHoeren = false;
    fertig = "";           // nichts aufheben, was gleich wieder auftauchen könnte

    if (hoert) {
      // Ihm das Wort abschneiden, nicht nur den Mund verbieten.
      //
      // Nach einem stop() feuert die Erkennung noch ein letztes Ereignis — und
      // das schrieb den alten Feldinhalt zurück, den man gerade abgeschickt
      // hatte. Der Text stand also wieder da, obwohl er längst weg war.
      hoert.onresult = null;
      hoert.onend = null;
      hoert.stop();
      hoert = null;
    }

    knopf.classList.remove("hoert");
    $("knopf-diktat-weg").hidden = true;
    feld.placeholder = "Nachricht an Claude …";
    hoertStoppen = null;
    hoertVerwerfen = null;
  };

  // Das Kreuz: zu spät gestartet, verhaspelt, Unsinn geredet — weg damit.
  //
  // Es stellt das Feld auf den Stand vor dem Diktat zurück. Was du vorher
  // getippt hattest, bleibt also stehen; nur das Gesprochene verschwindet.
  hoertVerwerfen = () => {
    hoertStoppen?.();
    feld.value = vorher.trimEnd();
    feldAnpassen();
  };

  $("knopf-diktat-weg").hidden = false;
  lauschen();
});

$("knopf-diktat-weg").addEventListener("click", () => hoertVerwerfen?.());

// --- Diktat glätten ----------------------------------------------------------
//
// Räumt den Text im Feld auf: Füllwörter, Wortdopplungen, Verhörer, dazu
// Satzzeichen und Großschreibung. Das übernimmt das schnelle Haiku-Modell auf
// dem Server; es dauert einen Moment, darum funkelt der Knopf solange. Das
// Ergebnis steht im Feld — abgeschickt wird es erst, wenn du es willst.
$("knopf-glaetten").addEventListener("click", async () => {
  const knopf = $("knopf-glaetten");
  const feld = $("eingabe");

  // Erst das Mikrofon zur Ruhe bringen, sonst schreibt es gleich wieder rein.
  hoertStoppen?.();

  if (knopf.disabled) return;
  const text = feld.value.trim();
  if (!text) {
    melde("Erst etwas diktieren oder tippen, dann glätten.");
    return;
  }

  knopf.disabled = true;
  knopf.classList.add("laedt");
  const fuer = aktuelleSitzung?.name;
  try {
    const { text: sauber } = await (await api("/glaetten", {
      method: "POST",
      body: JSON.stringify({ text }),
    })).json();
    if (!nochOffen(fuer)) {
      // Karte gewechselt: Der geglättete Text ersetzt den Entwurf der alten Karte.
      try { if (fuer) localStorage.setItem(`relay_entwurf_${fuer}`, sauber); } catch { /* nicht merkbar */ }
      return;
    }
    feld.value = sauber;
    feldAnpassen();
    feld.focus();
  } catch (err) {
    melde(err.message || "Das Glätten hat gerade nicht geklappt.");
  } finally {
    knopf.disabled = false;
    knopf.classList.remove("laedt");
  }
});

// --- Die Sitzung umbenennen --------------------------------------------------
//
// Ein Tipp auf den Namen in der Kopfzeile. Umbenannt wird nur das Schild an der
// Tür: Die tmux-Sitzung, der Projektordner und die Mitschrift behalten ihre
// technischen Namen — an denen hängt alles andere. Der neue Name liegt auf dem
// Server, nicht im Handy, und gilt darum auf jedem Gerät.

$("sitzung-name").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;

  const jetzt = aktuelleSitzung.anzeige || "";
  const neu = prompt(
    `Wie soll diese Sitzung heißen?\n\nTechnischer Name: ${lesbar(aktuelleSitzung.name)}\n(Leer lassen, um ihn wieder zu benutzen.)`,
    jetzt
  );
  if (neu === null) return;   // abgebrochen

  const karte = aktuelleSitzung;   // der Name gilt dieser Karte, auch wenn gleich eine andere offen ist
  try {
    await api(`/sessions/${encodeURIComponent(karte.name)}`, {
      method: "PATCH",
      body: JSON.stringify({ anzeige: neu }),
    });
    karte.anzeige = neu.trim();
    if (!nochOffen(karte.name)) return;
    aktuelleSitzung.anzeige = neu.trim();
    $("sitzung-name").textContent = benannt(aktuelleSitzung);
    melde(neu.trim() ? `Heißt jetzt „${neu.trim()}“` : "Wieder der technische Name");
  } catch (err) {
    melde(err.message);
  }
});

let ungelesenBleibt = false;   // Kartenmenü: „Als ungelesen“ soll das Hinausgehen überleben
$("knopf-zurueck").addEventListener("click", () => {
  steckdoseWeg();
  clearInterval(verlaufTakt);
  verlaufTakt = null;
  entwurfMerken();
  feldFuerKarteLeeren();
  blaetterDerKarteZu();
  $("frage").hidden = true;
  offeneFrage = "";
  // Auch beim Hinausgehen: Was während des Offenseins hereinkam, hast du
  // gesehen. Ohne das leuchtete die Karte in der Liste sofort wieder auf.
  if (!ungelesenBleibt) gesehenMelden(aktuelleSitzung?.name);
  ungelesenBleibt = false;
  aktuelleSitzung = null;
  offeneSitzungMerken(null);
  starteListe();
});

// Die Kiste an der Eingabezeile: Karte direkt ins Archiv. Der Server legt
// sie dafür selbst schlafen und hält vorher den Verbrauch fest — der frühere
// Umweg über den Mond entfällt (Roli 23.09.2026).
$("knopf-archivieren").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  if (!confirm(`Die Karte „${benannt(aktuelleSitzung)}" ins Archiv stellen?`)) return;
  const fuer = aktuelleSitzung.name;
  try {
    await api(`/sessions/${encodeURIComponent(fuer)}/archivieren`, { method: "POST" });
  } catch (err) {
    melde(err.message || "Das Archivieren ging gerade nicht.");
    return;
  }
  // Nur die archivierte Karte schließen, nicht eine inzwischen geöffnete andere.
  if (nochOffen(fuer)) $("knopf-zurueck").click();
  melde("Ins Archiv gestellt — ganz unten zu finden.");
});

$("knopf-anheften").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  const neu = !aktuelleSitzung.pinned;
  const karte = aktuelleSitzung;
  try {
    await api(`/sessions/${encodeURIComponent(karte.name)}`, {
      method: "PATCH",
      body: JSON.stringify({ pinned: neu }),
    });
    karte.pinned = neu;
    if (!nochOffen(karte.name)) return;
    aktuelleSitzung.pinned = neu;
    $("knopf-anheften").classList.toggle("an", neu);
  } catch (err) {
    melde(err.message || "Anheften ging gerade nicht.");
  }
});

// --- Das Modell wechseln -----------------------------------------------------
//
// Für eine schnelle Frage braucht es kein Opus. Claude Code kennt dafür den
// Befehl /model — wir tippen ihn nur, damit man unterwegs nicht diktieren muss.

let modelle = [];

async function modelleHolen() {
  if (!modelle.length) {
    modelle = await (await api("/modelle")).json();
  }
  return modelle;
}

function zeigeModell(name, aufgeloest) {
  const treffer = modelle.find((m) => m.name === name);
  // Kennen wir Claude Codes eigene Bestätigung ("Opus 5"), zeigen wir die —
  // ehrlicher als der Alias-Name, der jede neue Version stillschweigend
  // mitnimmt. Ohne Bestätigung und ohne bekanntes Modell steht dort nur
  // "Modell": irgendeinen Namen zu behaupten, wäre geraten.
  $("modell-name").textContent = aufgeloest || (treffer ? treffer.anzeige : "Modell");
  $("knopf-modell").classList.toggle("gesetzt", Boolean(treffer));
}

// Die Info-Leiste teilen sich zwei Dinge: links die Modus-Pille zum Antippen,
// dahinter Modell und Kontext-Rest. Beide schreiben ihren Teil und lassen die
// Leiste gemeinsam malen — verschwinden tut sie nur, wenn wirklich nichts
// Bekanntes übrig ist.
let _infoText = "";
let _modus = null;

// Die kurzen Aufschriften für die Modus-Pille. "bypassPermissions" — "fragt
// nie" — lässt sich nur beim Start setzen, steht hier aber mit dabei, damit
// auch so gestartete Sitzungen richtig beschriftet sind.
const MODUS_KURZ = {
  manual: "Fragt",
  acceptEdits: "Änderungen ok",
  plan: "Nur Plan",
  auto: "Auto",
  bypassPermissions: "Fragt nie",
};

function malInfoLeiste() {
  const bekannt = _modus && MODUS_KURZ[_modus];
  const pille = $("knopf-modus");
  pille.textContent = bekannt ? MODUS_KURZ[_modus] : "Modus";
  pille.classList.toggle("gesetzt", Boolean(bekannt));

  $("sitzung-info-text").textContent = _infoText;
  $("sitzung-info").hidden = !bekannt && !_infoText && $("kontext-balken").hidden;
}

function zeigeSitzungInfo(jetzt) {
  const teile = [];
  // Der aufgelöste Name ("Opus 5") geht vor dem bloßen Alias-Etikett
  // ("Opus") — siehe zeigeModell().
  const aufgeloest = jetzt?.modellAufgeloest || aktuelleSitzung?.modellAufgeloest;
  const m = modelle.find((x) => x.name === aktuelleSitzung?.modell);
  if (aufgeloest) teile.push(aufgeloest);
  else if (m) teile.push(m.anzeige);
  if (jetzt && typeof jetzt.kontext === "number") {
    teile.push(`Kontext ${jetzt.kontext}% übrig`);
  }
  _infoText = teile.join("  ·  ");
  malInfoLeiste();
}

function zeigeModus(m) {
  _modus = m;
  malInfoLeiste();
}

// Ein Tipp schaltet den Berechtigungs-Modus weiter — genau wie Shift+Tab.
$("knopf-modus").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  const fuer = aktuelleSitzung.name;
  try {
    const { modus } = await (await api(
      `/sessions/${encodeURIComponent(fuer)}/modus`,
      { method: "POST" }
    )).json();
    if (nochOffen(fuer)) zeigeModus(modus);
  } catch (err) {
    melde(err.message);
  }
});

// --- Verbrauch: Kontextfenster und Plan-Limits --------------------------------
//
// Ein Tipp auf die Info-Zeile öffnet das Blatt: oben der Füllstand der
// laufenden Unterhaltung, darunter die Plan-Limits des Abos mit ihrer
// Zurücksetzungszeit — dieselben Zahlen, die Claude Code am Rechner unter
// /usage zeigt. Kein Dauer-Gepolle: geholt wird nur beim Öffnen.

function tokenKurz(n) {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return (m === Math.round(m) ? m : m.toFixed(1)) + "M";
  }
  return Math.round(n / 1000) + "k";
}

function resetText(iso) {
  if (!iso) return "";
  const wann = new Date(iso);
  const rest = wann - new Date();
  if (isNaN(rest) || rest <= 0) return "";
  if (rest < 24 * 3600 * 1000) {
    const std = Math.floor(rest / 3600000);
    const min = Math.round((rest % 3600000) / 60000);
    return std > 0
      ? `Zurücksetzung in ${std} Std. ${min} Min.`
      : `Zurücksetzung in ${min} Min.`;
  }
  const tag = wann.toLocaleDateString("de-DE", { weekday: "short" });
  const zeit = wann.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return `Zurücksetzung ${tag}., ${zeit}`;
}

function verbrauchZeile(titel, prozent, detail) {
  const zeile = document.createElement("div");
  zeile.className = "verbrauch-zeile";

  const kopf = document.createElement("div");
  kopf.className = "verbrauch-kopf";
  const name = document.createElement("span");
  name.textContent = titel;
  const wert = document.createElement("span");
  wert.className = "verbrauch-wert";
  wert.textContent = detail ? `${detail} · ${prozent} %` : `${prozent} %`;
  kopf.append(name, wert);

  // Der Balken: grün, ab 70 % gelb, ab 90 % rot — man sieht auf einen Blick,
  // wo es eng wird, ohne eine Zahl lesen zu müssen.
  const balken = document.createElement("div");
  balken.className = "verbrauch-balken";
  const fuellung = document.createElement("div");
  fuellung.className = "verbrauch-fuellung";
  if (prozent >= 90) fuellung.classList.add("rot");
  else if (prozent >= 70) fuellung.classList.add("gelb");
  fuellung.style.width = `${Math.max(2, Math.min(100, prozent))}%`;
  balken.appendChild(fuellung);

  zeile.append(kopf, balken);
  return zeile;
}

function verbrauchBlattZu() { $("verbrauch-blatt").hidden = true; }
$("verbrauch-schatten").addEventListener("click", verbrauchBlattZu);
$("verbrauch-schliessen").addEventListener("click", verbrauchBlattZu);

let verbrauchLauf = 0;    // zählt hoch, damit eine alte Antwort aufgibt
async function oeffneVerbrauchsBlatt() {
  if (!aktuelleSitzung) return;
  $("verbrauch-blatt").hidden = false;
  const liste = $("verbrauch-liste");
  liste.textContent = "Einen Moment …";
  const fuer = aktuelleSitzung.name;
  const lauf = ++verbrauchLauf;
  try {
    const daten = await (await api(
      `/sessions/${encodeURIComponent(fuer)}/verbrauch`
    )).json();
    // Blatt inzwischen neu geöffnet oder andere Karte offen: Antwort verwerfen.
    if (lauf !== verbrauchLauf || !nochOffen(fuer)) return;
    liste.textContent = "";
    if (daten.kontext) {
      liste.appendChild(verbrauchZeile(
        "Kontextfenster",
        daten.kontext.prozent,
        `${tokenKurz(daten.kontext.benutzt)} / ${tokenKurz(daten.kontext.limit)}`
      ));
      kontextGroesse = { name: fuer, benutzt: daten.kontext.benutzt || 0 };
      const cz = cacheZeile(daten.kontext.cache);
      if (cz) liste.appendChild(cz);
      // Der Knopf steht immer da (Roli 22.11.2026 „26. Ja“: Übergabe auch vor der
      // Grenze, etwa wenn ein Thema abgeschlossen ist). Ab 100.000 Token oder kalt
      // ist sie der günstige Weg, dann ist er farbig hervorgehoben.
      liste.appendChild(uebergabeKnopf(
        daten.kontext.benutzt >= CACHE_WARNUNG_AB || !!(daten.kontext.cache && !daten.kontext.cache.warm)
      ));
    }
    for (const limit of daten.limits || []) {
      liste.appendChild(verbrauchZeile(limit.name, limit.prozent, resetText(limit.reset)));
    }
    // Was diese Sitzung über die Schnittstelle zum Listenpreis gekostet hätte
    // (Roli 04.11.2026). Nur ein Vergleichswert, deshalb mit Erklärung dabei.
    if (daten.gegenwert) {
      const g = daten.gegenwert;
      const betrag = g.eur != null
        ? `${g.eur.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
        : `${g.usd.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Dollar`;
      const zeile = document.createElement("div");
      zeile.className = "verbrauch-zeile";
      const kopf = document.createElement("div");
      kopf.className = "verbrauch-kopf";
      const name = document.createElement("span");
      name.textContent = "Wert ohne Abo";
      const wert = document.createElement("span");
      wert.className = "verbrauch-wert";
      wert.textContent = betrag;
      kopf.append(name, wert);
      const hinweis = document.createElement("div");
      hinweis.className = "verbrauch-hinweis";
      hinweis.textContent = "So viel hätte diese Sitzung über die Schnittstelle zum Listenpreis gekostet. Nicht deine Rechnung."
        + (g.unbekannt ? ` ${g.unbekannt} Antworten mit unbekanntem Modell sind nicht eingerechnet.` : "");
      zeile.append(kopf, hinweis);
      liste.appendChild(zeile);
    }
    if (!liste.children.length) {
      liste.textContent = "Dazu ist gerade nichts bekannt.";
    }
  } catch {
    liste.textContent = "Das ließ sich gerade nicht abrufen.";
  }
}

// Die ganze Info-Zeile öffnet das Blatt — nicht nur der schmale Text. Nur die
// Modus-Pille macht weiter ihr eigenes Ding (Berechtigungs-Modus umschalten).
$("sitzung-info").addEventListener("click", (e) => {
  if (e.target.closest("#knopf-modus, #kontext-balken")) return;   // der Balken hat seinen eigenen Klick
  oeffneVerbrauchsBlatt();
});
// Der Kontext-Balken führt ins selbe Blatt — dort stehen die Zahlen dahinter.
$("kontext-balken").addEventListener("click", oeffneVerbrauchsBlatt);

// Die Daueranzeige im Kopf: wie voll die Unterhaltung ist. Quelle ist der
// schlanke /kontext-Endpunkt (nur der Füllstand, ohne den Abo-Abruf), damit
// der Balken auch bei einer Anthropic-Störung weiterläuft.
// Wie groß die Karte zuletzt war (Token) und für welche: das Modell-Blatt
// warnt daraus vor dem Wechsel. Der Name verhindert, dass die Zahl einer
// anderen Karte warnt.
let kontextGroesse = { name: "", benutzt: 0 };
// Ab hier rechnet ein Modellwechsel so viel neu, dass es die Warnung wert ist.
// Der Zwischenspeicher hängt am Modell (Skool-Lektion, 20.09.2026).
const MODELLWECHSEL_WARNUNG_AB = 100000;

async function aktualisiereKontextBalken() {
  const balken = $("kontext-balken");
  if (!aktuelleSitzung) { balken.hidden = true; return; }
  const fuer = aktuelleSitzung.name;
  let k;
  try {
    k = (await (await api(
      `/sessions/${encodeURIComponent(fuer)}/kontext`, taktOptionen()
    )).json()).kontext;
  } catch {
    return;   // Netzhänger oder Sitzung weg: die alte Anzeige stehen lassen
  }
  // Wurde inzwischen eine andere Karte geöffnet, gehört die Antwort nicht
  // mehr hierher (sonst stünde kurz der Füllstand der vorigen Karte da).
  if (!aktuelleSitzung || aktuelleSitzung.name !== fuer) return;
  if (!k || typeof k.prozent !== "number") { balken.hidden = true; return; }
  const voll = Math.max(0, Math.min(100, k.prozent));   // Prozent BENUTZT
  const frei = 100 - voll;
  const fuellung = $("kontext-fuellung");
  fuellung.style.width = voll + "%";
  // Ab 70% wird's eng, ab 90% staucht Claude bald zusammen — das zeigt die Farbe.
  // Dazu die 200.000-Token-Regel (Beschluss 20.09.2026, am 30.09.2026 von 150.000 hochgesetzt): Jeder Zug schickt den
  // ganzen Verlauf mit, also wird die Karte ab dort teuer und ein neues Fenster
  // fällig — auch wenn der Balken bei einer Million Kontext noch fast leer ist.
  kontextGroesse = { name: fuer, benutzt: typeof k.benutzt === "number" ? k.benutzt : 0 };
  const neueKarte = typeof k.benutzt === "number" && k.benutzt >= 200000;
  fuellung.classList.toggle("knapp", (voll >= 70 && voll < 90) || (neueKarte && voll < 90));
  fuellung.classList.toggle("voll", voll >= 90);
  const tokens = typeof k.benutzt === "number" ? ` · ${tokenKurz(k.benutzt)} benutzt` : "";
  $("kontext-text").textContent =
    `Kontext ${frei}% frei${tokens}${neueKarte ? " · neue Karte" : ""}`;
  cacheUhrStand = k.cache && typeof k.cache.rest_s === "number"
    ? { name: fuer, warm: !!k.cache.warm, rest: k.cache.rest_s, kaltSeit: k.cache.kalt_seit_s || 0,
        gross: kontextGroesse.benutzt >= CACHE_WARNUNG_AB, ts: Date.now() }
    : null;
  cacheUhrZeichnen();
  const cache = cacheKurz(k.cache);
  $("cache-text").textContent = cache;
  $("cache-text").classList.toggle("warnung", cache.startsWith("⚠"));
  balken.hidden = false;
  $("sitzung-info").hidden = false;
}

// Cache-Uhr unter dem Eingabefeld (Monitor-Baustein 17): Der Stand kommt mit dem Kontext-Abruf,
// die Sekunden zählt die App selbst weiter. Zustand immer auch als Wort und Zeichen, nie nur Farbe.
let cacheUhrStand = null;
function minSek(s) {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function cacheUhrZeichnen() {
  const el = $("cache-uhr");
  if (!el) return;
  const st = cacheUhrStand;
  if (!st || !aktuelleSitzung || aktuelleSitzung.name !== st.name) { el.hidden = true; return; }
  const vergangen = (Date.now() - st.ts) / 1000;
  let text, warnung = false;
  if (st.warm && st.rest - vergangen > 0) {
    const rest = st.rest - vergangen;
    if (rest <= 300 && st.gross) { text = `⚠ Cache läuft in ${minSek(rest)} ab, jetzt ist eine Übergabe günstig`; warnung = true; }
    else text = `Cache warm, noch ${minSek(rest)}`;
  } else {
    const seit = (st.warm ? 0 : st.kaltSeit) + vergangen;
    text = st.gross
      ? `⚠ Cache kalt seit ${dauerKurz(seit)}, der nächste Zug ist teuer`
      : `Cache kalt seit ${dauerKurz(seit)}`;
    warnung = st.gross;
  }
  el.textContent = text;
  el.classList.toggle("warnung", warnung);
  el.hidden = false;
}
setInterval(cacheUhrZeichnen, 1000);

// --- Prompt-Cache: wie lange die Karte noch warm ist --------------------------
// Anthropic hält den Verlauf eine Stunde (manchmal fünf Minuten) als
// Zwischenspeicher vor; jeder Zug erneuert das. Ein Zug in eine warme Karte
// zahlt für den alten Verlauf ein Zehntel, ein Zug in eine kalte legt alles
// neu an (1,25-fach) — bei einer großen Karte rund das Zwölffache. Darum
// steht hier, wie viel Wärme noch da ist, und bei kalt UND groß eine Warnung:
// dann lieber Übergabe und neue Karte (Roli 10.10.2026 16:40).
const CACHE_WARNUNG_AB = 100000;   // Token benutzt — darunter ist Neuaufbau verschmerzbar

function dauerKurz(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m <= 90) return `${m} min`;   // „60 min“ liest sich besser als „1 h 0 min“
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

function cacheKurz(c) {
  if (!c || typeof c.rest_s !== "number") return "";
  if (c.warm) return `Cache warm ${dauerKurz(c.rest_s)}`;
  const teuer = kontextGroesse.benutzt >= CACHE_WARNUNG_AB;
  return teuer ? "⚠ Cache kalt, Neuaufbau teuer" : "Cache kalt";
}

function cacheZeile(c) {
  if (!c || typeof c.rest_s !== "number") return null;
  const lebensdauer = dauerKurz(c.ttl_s) + (c.angenommen ? " (angenommen)" : "");
  if (c.warm) {
    const prozent = Math.round(100 * (1 - c.rest_s / Math.max(1, c.ttl_s)));
    const z = verbrauchZeile("Cache-Wärme", prozent,
      `warm noch ${dauerKurz(c.rest_s)} von ${lebensdauer}`);
    z.appendChild(verbrauchHinweis(
      "Der Balken zeigt, wie viel der Lebensdauer schon um ist. Jeder Zug erneuert sie; solange die Karte warm ist, kostet der alte Verlauf nur ein Zehntel."));
    return z;
  }
  const z = verbrauchZeile("Cache-Wärme", 100, `kalt seit ${dauerKurz(c.kalt_seit_s)}`);
  z.appendChild(verbrauchHinweis(
    kontextGroesse.benutzt >= CACHE_WARNUNG_AB
      ? `Der nächste Zug legt den ganzen Verlauf (${tokenKurz(kontextGroesse.benutzt)}) neu an, rund zwölfmal so teuer wie ein warmer Zug. Lieber Übergabe schreiben und eine neue Karte aufmachen.`
      : "Der nächste Zug legt den Verlauf neu an; bei dieser Größe ist das verschmerzbar."));
  return z;
}

function verbrauchHinweis(text) {
  const h = document.createElement("div");
  h.className = "verbrauch-hinweis";
  h.textContent = text;
  return h;
}

function blattZu() {
  $("modell-blatt").hidden = true;
}

$("modell-schatten").addEventListener("click", blattZu);
$("modell-schliessen").addEventListener("click", blattZu);

$("knopf-modell").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;

  const fuer = aktuelleSitzung.name;
  let liste;
  try {
    liste = await modelleHolen();
  } catch (err) {
    melde(err.message || "Die Modelle ließen sich gerade nicht laden.");
    return;
  }
  if (!nochOffen(fuer)) return;    // inzwischen andere Karte offen
  const kinder = [];
  let letzteGruppe = null;
  for (const m of liste) {
    // Vor der ersten Zeile einer neuen Gruppe eine Überschrift einziehen —
    // aber nur für "weitere", damit über den geläufigen Modellen oben kein
    // überflüssiges Etikett steht. So sieht es aus wie „Weitere Modelle" in
    // der offiziellen App: die älteren Versionen zum Ausweichen bei Störung.
    if (m.gruppe !== letzteGruppe) {
      letzteGruppe = m.gruppe;
      if (m.gruppe === "weitere") {
        const kopf = document.createElement("div");
        kopf.className = "modell-gruppe";
        kopf.textContent = "Weitere Modelle";
        kinder.push(kopf);
      }
    }
    const zeile = document.createElement("button");
    zeile.type = "button";
    zeile.className = "modell-zeile";
    // Das laufende Modell trägt den Haken — so wie in der offiziellen App.
    const gewaehlt = m.name === aktuelleSitzung.modell;
    zeile.classList.toggle("gewaehlt", gewaehlt);
    // Gerüst ohne Daten; Titel und Art über textContent, damit auch aus der
    // Modell-Liste nie HTML in die Seite gelangt.
    zeile.innerHTML = `
      <span class="modell-titel"></span>
      <span class="modell-art"></span>
      ${gewaehlt ? '<span class="modell-haken">✓</span>' : ""}`;
    zeile.querySelector(".modell-titel").textContent = m.anzeige;
    zeile.querySelector(".modell-art").textContent = m.art;
    zeile.addEventListener("click", () => waehleModell(m, fuer));
    kinder.push(zeile);
  }
  $("modell-liste").replaceChildren(...kinder);
  const warnung = $("modell-warnung");
  const gross = kontextGroesse.name === aktuelleSitzung.name
    && kontextGroesse.benutzt >= MODELLWECHSEL_WARNUNG_AB;
  warnung.hidden = !gross;
  if (gross) {
    warnung.textContent =
      `⚠ Achtung: Diese Karte ist schon groß (${tokenKurz(kontextGroesse.benutzt)} benutzt). ` +
      "Ein Modellwechsel mitten im Verlauf rechnet alles neu und kostet viele Token. " +
      "Besser: eine neue Karte mit dem anderen Modell anfangen.";
  }
  $("modell-blatt").hidden = false;
});

async function waehleModell(m, fuer) {
  blattZu();
  // Das Blatt wurde für eine bestimmte Karte geöffnet; nur an sie geht der Wechsel.
  if (!nochOffen(fuer)) return;
  const karte = aktuelleSitzung;
  try {
    // Die Antwort trägt schon Claude Codes eigene Bestätigung — das braucht
    // ein paar Sekunden (die App wartet serverseitig darauf), zeigt dafür
    // aber gleich den echten Namen statt nur des Alias.
    const antwort = await (await api(`/sessions/${encodeURIComponent(fuer)}/modell`, {
      method: "POST",
      body: JSON.stringify({ name: m.name }),
    })).json();
    karte.modell = m.name;
    karte.modellAufgeloest = antwort.modellAufgeloest;
    if (!nochOffen(fuer)) return;    // Anzeige der neuen Karte nicht überschreiben
    aktuelleSitzung.modell = m.name;
    aktuelleSitzung.modellAufgeloest = antwort.modellAufgeloest;
    zeigeModell(m.name, antwort.modellAufgeloest);
    melde(antwort.modellAufgeloest ? `${antwort.modellAufgeloest} — ${m.art}` : `${m.anzeige} — ${m.art}`);
    setTimeout(ladeVerlauf, 800);
  } catch (err) {
    melde(err.message);
  }
}

// Den Stand sichern — auf Knopfdruck, nicht durch einen Zeitgeber, der
// unbeaufsichtigt an allen Projekten herumwerkelt. Du drückst, wenn du fertig
// bist; zu Hause holt sich der Rechner den Stand.
$("knopf-sichern").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  const knopf = $("knopf-sichern");
  knopf.classList.add("laeuft");

  try {
    const { text } = await (await api(
      `/sessions/${encodeURIComponent(aktuelleSitzung.name)}/sichern`,
      { method: "POST" }
    )).json();

    knopf.classList.remove("laeuft");
    knopf.classList.add("an");
    zeichen(knopf, "#i-haken");
    setTimeout(() => {
      knopf.classList.remove("an");
      zeichen(knopf, "#i-sichern");
    }, 2000);

    melde(text);
  } catch (err) {
    knopf.classList.remove("laeuft");
    melde(err.message);
  }
});

// Eine kurze Rückmeldung, die von selbst wieder verschwindet — besser als ein
// Hinweisfenster, das man wegtippen muss.
function melde(text) {
  let zettel = document.getElementById("zettel");
  if (!zettel) {
    zettel = document.createElement("div");
    zettel.id = "zettel";
    zettel.className = "zettel";
    document.body.append(zettel);
  }
  zettel.textContent = text;
  zettel.classList.add("da");
  clearTimeout(zettel.zeit);
  zettel.zeit = setTimeout(() => zettel.classList.remove("da"), 2600);
}

$("knopf-melden").addEventListener("click", async () => {
  if (!aktuelleSitzung) return;
  const neu = !aktuelleSitzung.notifyWhenDone;
  const karte = aktuelleSitzung;

  if (neu) {
    try {
      await meldenEinschalten();
    } catch (err) {
      alert(err.message);
      return;
    }
  }

  try {
    await api(`/sessions/${encodeURIComponent(karte.name)}`, {
      method: "PATCH",
      body: JSON.stringify({ notify_when_done: neu }),
    });
    karte.notifyWhenDone = neu;
    if (!nochOffen(karte.name)) return;
    aktuelleSitzung.notifyWhenDone = neu;
    glockeZeigen(neu);
  } catch (err) {
    // Nicht durchgegangen: Der Knopf bleibt aus, damit du nicht auf eine
    // Benachrichtigung wartest, die der Server gar nicht kennt.
    melde(err.message || "Die Benachrichtigung ließ sich gerade nicht umstellen.");
  }
});

// --- Vorlesen ----------------------------------------------------------------

let spricht = false;
let sprecherKnopf = null;     // welcher Knopf gerade "spricht" anzeigt

// Vorlesen über Web Audio statt eines <audio>-Elements. Nur so lassen sich die
// einzelnen Häppchen LÜCKENLOS aneinanderreihen: Wir planen jedes Stück exakt
// auf das Ende des vorigen. Ein <audio> muss die Quelle bei jedem Stück neu
// laden — und genau diese kurze Pause klang abgehakt.
let hörCtx = null;
let aktiveQuellen = [];       // laufende Tonquellen, zum Stoppen
let sprechLauf = 0;           // Zähler, mit dem ein alter Vortrag abbricht
let restStuecke = [];         // was vom Vortrag noch aussteht
let restText = "";            // beim Klingeln abgeschnitten — hierher gerettet

// Vor/Zurück per Kopfhörer- oder Lenkradtaste (Media Session, siehe unten).
// aktuellerIndex sagt springe(), wo der Vortrag gerade steht; sprungZiel ist
// der Wunsch, den die Sprech-Schleife am Kopf jeder Runde bedient.
let aktuellerIndex = null;
let sprungZiel = null;

function springe(richtung) {
  if (!spricht || aktuellerIndex === null) return;
  if (stromKennung) { stromSpringe(aktuellerIndex + richtung); return; }
  // Zwei rasche Sprünge zählen beide: der zweite baut auf dem Wunsch des ersten auf.
  sprungZiel = (sprungZiel ?? aktuellerIndex) + richtung;
}

// Die Vorlese-Leiste (Abspiel-Pille über der Eingabe): Pause/Weiter, die
// verstrichene Zeit und ein Kreuz. Erscheint nur während des Vorlesens.
const leisteEl = $("vorlese-leiste");
const zeitEl = $("vl-zeit");
const pauseKnopf = $("vl-pause");
let dauerTakt = null;         // der Sekundentakt, der die Zeit mitlaufen lässt
let manuellPausiert = false;  // von Hand pausiert — unterscheidet vom Anruf

function zeitFormat(sek) {
  sek = Math.max(0, Math.round(sek));
  return Math.floor(sek / 60) + ":" + String(sek % 60).padStart(2, "0");
}

// Das Pause/Weiter-Symbol: zwei Balken, wenn es läuft (Druck pausiert); ein
// Dreieck, wenn es steht (Druck spielt weiter).
function pauseSymbol(pausiert) {
  pauseKnopf?.querySelector("use")?.setAttribute("href", pausiert ? "#i-abspielen" : "#i-pause");
  pauseKnopf?.setAttribute("aria-label", pausiert ? "Weiter" : "Pause");
}

// Der Media Session sagen "hier läuft echte Wiedergabe" — ohne das drosseln
// vor allem iPhones den Ton binnen Sekunden, sobald der Bildschirm sperrt,
// und ein langer Vortrag bricht mitten im Satz ab. Mit der Anmeldung zeigt
// das Handy sogar Titel und Pause/Weiter/Stopp auf dem Sperrbildschirm — und
// Kopfhörer- oder Lenkradtasten steuern "einen Satz vor/zurück" (springe()),
// ganz ohne aufs Handy zu schauen. Rein kosmetisch fürs System — geht sie
// schief (ältere Browser, kein MediaMetadata), soll das nie das eigentliche
// Vorlesen stören, darum alles in try/catch.
// Das Ton-Tagebuch: Beim Jagen des Hosentaschen-Abbruchs raten wir nicht,
// sondern lassen die App selbst Protokoll führen. Jedes wichtige Ereignis geht
// per sendBeacon zum Server — das funkt auch dann noch zuverlässig, wenn die
// Seite gerade eingefroren oder auf dem Weg in den Hintergrund ist.
// Ob es läuft, entscheidet allein der Server (HETZNER_APP_TON_TAGEBUCH=1 in
// seiner Umgebung; er trägt es beim Ausliefern in die Seite ein). Eine
// weitergegebene Fassung funkt damit von selbst nichts — vorher stand hier ein
// fest eingebautes true, das man vor jeder Weitergabe hätte umstellen müssen
// (und das Repo ist öffentlich, Rolis Sorge 07.09.). Der Server verwirft die
// Ereignisse ohnehin, solange er nicht eingeschaltet ist.
const TON_TAGEBUCH_AN =
  document.querySelector('meta[name="ton-tagebuch"]')?.content === "1";
function tonEreignis(art, mehr = {}) {
  if (!TON_TAGEBUCH_AN) return;
  try {
    const el = $("stimme");
    navigator.sendBeacon("/api/ton-tagebuch", JSON.stringify({
      t: Date.now(), art,
      sichtbar: document.visibilityState,
      kontext: hörCtx?.state || "-",
      // Seit 22.08.: Player-Zustand und Stand des Vortrags immer dabei —
      // sonst sieht man nur „hidden" und „visible" und dazwischen nichts.
      player: el ? (el.paused ? "pause" : "spielt") : "-",
      stueck: aktuellerIndex,
      // Seit 28.08.: die Abtastrate des Ton-Motors. Klingt die Stimme plötzlich
      // höher UND schneller, ist das ein Raten-Sprung (etwa Bluetooth wechselt
      // das Profil, sobald das Mikrofon aufgeht) — hier steht dann der Beleg.
      rate: hörCtx ? hörCtx.sampleRate : 0,
      ...mehr,
    }));
  } catch { /* Tagebuch ist Beiwerk, niemals Störer */ }
}

// Wechselt während des Vortrags das Ton-Gerät (Bluetooth kommt/geht, Auto
// koppelt, Mikrofon reißt das Profil um)? Genau solche Wechsel können die
// Stimme höher/tiefer und schneller/langsamer klingen lassen — ins Tagebuch.
try {
  navigator.mediaDevices?.addEventListener("devicechange", () => {
    if (spricht || restText) tonEreignis("geraetewechsel");
  });
} catch { /* dann eben ohne */ }

// Lag beim letzten Mal noch ein Vortrag in der Luft, als die Seite starb?
// Dann hat Android die App mitsamt Ton weggeworfen (oder der Browser wurde
// geschlossen) — genau der Abriss, der sonst keine Spur hinterlässt.
try {
  const lief = localStorage.getItem("relay_vortrag_lief");
  if (lief) {
    localStorage.removeItem("relay_vortrag_lief");
    tonEreignis("vortrag-abgerissen", {
      vor_s: Math.round((Date.now() - Number(lief)) / 1000),
    });
  }
} catch { /* dann eben ohne */ }

// Die letzte bekannte Ton-Uhr neben der Wand-Uhr — vom Sekundentakt des
// Vortrags gepflegt. Beim Aufwachen verrät der Vergleich, was in der dunklen
// Phase wirklich geschah: Lief die Ton-Uhr weiter (dann wurde gespielt, und
// wer nichts hörte, hatte ein Ausgabe-Problem), oder stand sie (dann hat
// Android die ganze Tonleitung angehalten und der Vortrag wartet)?
let tonUhrMerker = null;      // { wand: ms, ton: s }
let tonUhrQuelle = null;      // () => aktuelle Sekunde der Ton-Uhr des laufenden Vortrags

document.addEventListener("visibilitychange", () => {
  if (!(spricht || restText)) return;
  if (document.visibilityState === "visible" && tonUhrMerker && tonUhrQuelle) {
    const wandWeg = (Date.now() - tonUhrMerker.wand) / 1000;
    const tonWeg = tonUhrQuelle() - tonUhrMerker.ton;
    tonEreignis("wach-bericht", {
      wand_s: Math.round(wandWeg), ton_s: Math.round(tonWeg),
      rest: restStuecke ? restStuecke.length : -1,
    });
    return;
  }
  tonEreignis("sichtbarkeit");
});

// Friert Chrome die Seite ein (Android-Hosentasche, Akku-Sparen), sagt es das
// vorher — und beim Auftauen noch einmal. Beides ins Tagebuch.
document.addEventListener("freeze", () => { if (spricht || restText) tonEreignis("seite-eingefroren"); });
document.addEventListener("resume", () => { if (spricht || restText) tonEreignis("seite-aufgetaut"); });

function medienSitzungAn() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: "Antwort wird vorgelesen",
      artist: aktuelleSitzung ? benannt(aktuelleSitzung) : "Einzelstein Relay",
    });
    navigator.mediaSession.playbackState = "playing";
    navigator.mediaSession.setActionHandler("pause", () => {
      tonEreignis("system-pause");
      if (!manuellPausiert) pauseUmschalten();
    });
    navigator.mediaSession.setActionHandler("play", () => {
      tonEreignis("system-weiter");
      if (manuellPausiert) pauseUmschalten();
    });
    navigator.mediaSession.setActionHandler("stop", () => { tonEreignis("system-stopp"); stille(); });
    navigator.mediaSession.setActionHandler("previoustrack", () => springe(-1));
    navigator.mediaSession.setActionHandler("nexttrack", () => springe(1));
  } catch { /* dann eben ohne Sperrbildschirm-Anzeige */ }
}

function medienSitzungAus() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = "none";
    navigator.mediaSession.setActionHandler("pause", null);
    navigator.mediaSession.setActionHandler("play", null);
    navigator.mediaSession.setActionHandler("stop", null);
    navigator.mediaSession.setActionHandler("previoustrack", null);
    navigator.mediaSession.setActionHandler("nexttrack", null);
  } catch { /* dann eben ohne Sperrbildschirm-Anzeige */ }
}

function leisteAn() {
  manuellPausiert = false;
  pauseSymbol(false);
  if (zeitEl) zeitEl.textContent = "0:00";
  if (leisteEl) leisteEl.hidden = false;
  medienSitzungAn();
}

function dauerAus() {
  if (dauerTakt) { clearInterval(dauerTakt); dauerTakt = null; }
  manuellPausiert = false;
  if (leisteEl) leisteEl.hidden = true;
  medienSitzungAus();
}

// Wohin der Ton geht: NICHT geradewegs in den Lautsprecher (c.destination),
// sondern über ein echtes <audio>-Element.
//
// Der Grund ist Android. Für das System ist Web Audio keine Medienwiedergabe —
// nur ein Rechenwerk, das zufällig Töne macht. Ein Player, der im Sperrbildschirm
// steht und in der Hosentasche weiterlaufen darf, ist ein <audio>-Element. Ohne
// dieses Element dreht Android bei dunklem Bildschirm den Ton weg, während unsere
// Zeitachse munter weiterläuft: Man schaltet den Bildschirm wieder ein und der
// Vortrag ist zwanzig Sekunden weiter — genau die zwanzig Sekunden, die man nicht
// gehört hat.
//
// Der Umweg kostet nichts und ändert am Vortrag nichts: Die Häppchen werden
// weiterhin lückenlos auf der Ton-Uhr aneinandergereiht (siehe oben), nur landen
// sie am Ende in einem Strom, den das <audio>-Element abspielt. Klappt das
// Anwerfen nicht (ältere Browser, Autoplay-Sperre), geht es wie früher direkt in
// den Lautsprecher — dann eben nur bei hellem Bildschirm zuverlässig.
let tonAusgang = null;
let playerLief = false;       // hat das <audio> schon einmal wirklich gespielt?

// iPhone/iPad erkennen. iPadOS gibt sich seit einiger Zeit als „Mac" aus —
// darum zusätzlich an den Touch-Punkten festmachen.
const IST_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

async function tonAusgangAn(c) {
  const el = $("stimme");
  // iPhone/iPad spielt einen Web-Audio-Strom über ein <audio>-Element NICHT ab
  // — es kommt kein Fehler, nur Stille. Genau daran blieb bei Lorenz das
  // Vorlesen stumm. Auf iOS gehen wir darum direkt in den Lautsprecher
  // (c.destination); das funktioniert im Vordergrund zuverlässig. Den
  // Hosentaschen-Kniff mit dem <audio>-Element (nur für Android sinnvoll)
  // lassen wir dort aus — er brächte iOS ohnehin nur Stille.
  if (IST_IOS) {
    tonAusgang = c.destination;
    return tonAusgang;
  }
  if (!tonAusgang) {
    try {
      const senke = c.createMediaStreamDestination();
      el.srcObject = senke.stream;
      tonAusgang = senke;
      // Fürs Ton-Tagebuch: Hält jemand den PLAYER an (nicht den Kontext)?
      el.addEventListener("pause", () => { if (spricht) tonEreignis("player-pause"); });
      el.addEventListener("play", () => { if (spricht) tonEreignis("player-weiter"); });
      // Stockt der Strom zum Player, ohne dass jemand pausiert hat? Auch das
      // will das Tagebuch wissen (Jagd auf den Dunkel-Abbruch, 22.08.).
      for (const was of ["stalled", "waiting", "suspend", "ended", "error"]) {
        el.addEventListener(was, () => { if (spricht) tonEreignis(`player-${was}`); });
      }
    } catch {
      tonAusgang = c.destination;      // kein Strom-Ziel: direkter Weg
      tonEreignis("player-fehlt");
    }
  }
  if (tonAusgang === c.destination) return tonAusgang;
  try {
    await el.play();
    playerLief = true;
  } catch {
    // Der Player springt nicht an. Beim ERSTEN Mal heißt das: Dieser Browser
    // macht den Umweg nicht mit — lieber hörbar ohne Hosentaschen-Kniff als
    // stumm mit, also zurück auf den direkten Weg, bevor das erste Häppchen
    // eingereiht wird. Lief er dagegen schon einmal, ist es nur die
    // Autoplay-Sperre nach einer Unterbrechung (Weiterlesen nach einem Anruf
    // kommt ohne Fingertipp). Dann bleibt alles verbunden wie es ist, sonst
    // hinge der halbe Vortrag am einen und der halbe am anderen Ausgang.
    if (!playerLief) {
      el.srcObject = null;
      tonAusgang = c.destination;
    }
  }
  return tonAusgang;
}

function tonAusgangAus() {
  // Den Player anhalten, sonst bleibt die Wiedergabe-Anzeige im Sperrbildschirm
  // stehen, obwohl längst nichts mehr kommt. Der Strom selbst bleibt bestehen
  // und wird beim nächsten Vortrag einfach wieder angeworfen.
  try { $("stimme").pause(); } catch { /* dann eben nicht */ }
}

// Die stille Dauerquelle — sie hält die Ton-Leitung offen, solange der Vortrag
// läuft. Der Grund: Zwischen zwei Häppchen spielt manchmal sekundenlang gar
// nichts (Piper braucht für den nächsten Satz auf der kleinen Maschine seine
// Zeit). Geht in genau so einer Lücke der Bildschirm aus, sieht Android einen
// Ton-Kontext ohne einen einzigen aktiven Ton — und legt ihn schlafen. Der
// Vortrag bricht mitten in der Antwort ab, obwohl der nächste Satz schon
// unterwegs war. Eine endlos laufende Schleife aus purer Stille (ein leerer
// Puffer, unhörbar, kostet nichts) überbrückt die Lücken: Für das System
// spielt IMMER etwas, also bleibt der Ton auch bei dunklem Bildschirm am
// Leben. Genau so löst es Rolis Vox-App auf Android — das hier ist das
// PWA-Gegenstück.
let dauerTon = null;

function dauerTonAn() {
  if (dauerTon || !hörCtx) return;
  try {
    const quelle = hörCtx.createBufferSource();
    quelle.buffer = hörCtx.createBuffer(1, hörCtx.sampleRate, hörCtx.sampleRate);
    quelle.loop = true;
    quelle.connect(tonAusgang || hörCtx.destination);
    quelle.start();
    dauerTon = quelle;
  } catch { /* dann eben ohne — schlimmstenfalls wie vorher */ }
}

function dauerTonAus() {
  try { dauerTon?.stop(); } catch { /* war schon aus */ }
  dauerTon = null;
}

// Ein Schlaf, der die TON-Uhr abwartet, nicht die Wanduhr: Wir warten, bis
// `hörCtx.currentTime` die Zielzeit erreicht. Diese Uhr steht still, solange der
// Kontext pausiert ist — so hält der ganze Vortrag bei „Pause" an, ohne dass die
// Einreih-Schleife im Leerlauf weiterrennt und zu früh alles wegräumt. `abbruch`
// löst sofort aus, wenn der Vortrag gestoppt oder überholt wurde.
function warteBisTonzeit(ziel, abbruch) {
  return new Promise((fertig) => {
    const pruefe = () => {
      if (!hörCtx || abbruch() || hörCtx.currentTime >= ziel) { fertig(); return; }
      setTimeout(pruefe, 80);
    };
    pruefe();
  });
}

function tonKontext() {
  if (!hörCtx) {
    hörCtx = new (window.AudioContext || window.webkitAudioContext)();
    tonKontextUeberwachen(hörCtx);
  }
  return hörCtx;
}

// Den Ton-Motor SOFORT im Fingertipp entsperren — der Schlüssel für iPhones.
//
// iOS lässt Ton nur zu, wenn der Ton-Motor GENAU im Moment des Tippens
// geweckt wird — nicht danach. Bisher holte die App nach dem Tipp erst den
// Text vom Server (ein await), und erst DANN wurde der Motor geweckt: für iOS
// zu spät, es blieb stumm. Darum hier, ganz am Anfang jedes Ton-Knopfes und
// VOR jeder Netz-Anfrage: Motor wecken (synchron, nicht erst später) und einen
// unhörbaren Ton anstoßen, der iOS die Tür öffnet. Auf Android schadet das
// nicht — dort ist es einfach ein Nichts.
function tonEntsperren() {
  try {
    // iPhone: den Ton als „Medienwiedergabe" anmelden. Sonst behandelt iOS Web
    // Audio als bloßes Nebengeräusch, und der Stumm-Schalter am Gehäuse schluckt
    // es — dann kommt der Ton nur über Kopfhörer, nicht über den Lautsprecher
    // (genau Lorenz' Fall). Mit „playback" läuft er über den Lautsprecher, auch
    // wenn das iPhone auf lautlos steht. Gibt es die Einstellung nicht (Android,
    // ältere iOS), wird die Zeile einfach übersprungen.
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    const c = tonKontext();
    if (c.state !== "running") c.resume();       // synchron, im Gesten-Fenster
    const q = c.createBufferSource();
    q.buffer = c.createBuffer(1, 1, 22050);
    q.connect(c.destination);
    q.start(0);
  } catch { /* wenn nicht, dann eben nicht — nie den Knopf stören */ }
}

// decodeAudioData gibt es als Promise (moderne Browser) und als Rückruf (ältere).
function dekodiere(bytes) {
  return new Promise((fertig, fehler) => {
    const p = tonKontext().decodeAudioData(bytes, fertig, fehler);
    if (p && p.then) p.then(fertig, fehler);
  });
}

// Die Glocke zeigt ihren Zustand nicht nur in der Farbe, sondern auch in der
// Form: ausgeschaltet trägt sie einen Strich. Roli hat eine Rot-Grün-Schwäche,
// und das eingeschaltete Orange war vom ruhenden Grau kaum zu unterscheiden
// (14.09.). Die Beschriftung für den Vorleser wandert gleich mit.
function glockeZeigen(an) {
  const knopf = $("knopf-melden");
  if (!knopf) return;
  knopf.classList.toggle("an", !!an);
  zeichen(knopf, an ? "#i-glocke" : "#i-glocke-aus");
  knopf.setAttribute("aria-label", an
    ? "Benachrichtigungen an — melden, wenn die Karte dich braucht"
    : "Benachrichtigungen aus — antippen schaltet sie ein");
}

function zeichen(knopf, name) {
  knopf?.querySelector("use")?.setAttribute("href", name);
}

function stille() {
  spricht = false;
  sprechLauf++;               // ein laufender Vortrag erkennt daran: Schluss
  try { localStorage.removeItem("relay_vortrag_lief"); } catch { /* egal */ }
  for (const q of aktiveQuellen) {
    try { q.stop(); } catch { /* war schon vorbei */ }
  }
  aktiveQuellen = [];
  restStuecke = [];           // von Hand gestoppt heißt: nichts steht mehr aus
  tonUhrMerker = null; tonUhrQuelle = null;
  aktuellerIndex = null;
  sprungZiel = null;
  stromAus();
  dauerTonAus();
  tonAusgangAus();
  dauerAus();
  sprecherKnopf?.classList.remove("spricht");
  zeichen(sprecherKnopf, "#i-lautsprecher");
  sprecherKnopf = null;
  tonSchlafenLegen();
}

// Der Ton-Kontext nach dem Vortrag wieder schlafen legen (Roli 12.10.2026 00:45
// „65. Ja“, Verdacht auf hohen Akkuverbrauch von Chrome). Einmal geweckt lief er
// sonst bis zum Schließen der App weiter, auch auf Android, wo der Vortrag als
// Strom kommt und der Kontext nur beim Tipp mitgeweckt wird. Ein laufender
// Kontext hält die Ton-Leitung offen und kann das Handy am Tiefschlaf hindern.
// Zehn Sekunden Ruhe, dann aus. Nicht im Freisprech-Modus (im Auto soll der
// nächste Vortrag ohne Tipp bei dunklem Bildschirm anspringen), nicht bei
// offenem Mikrofon, nicht bei einem Rest nach einem Anruf und nicht bei
// Hand-Pause. Der nächste Vortrag weckt ihn selbst (Tipp und sprichHaeppchen).
let tonSchlafZeit = null;
function tonSchlafenLegen() {
  clearTimeout(tonSchlafZeit);
  tonSchlafZeit = setTimeout(() => {
    if (!hörCtx || spricht || hoert || restText || freisprech || manuellPausiert) return;
    if (hörCtx.state !== "running") return;
    tonEreignis("kontext-schlafen");
    hörCtx.suspend().catch(() => { /* dann eben nicht */ });
  }, 10000);
}

// --- Wenn das Telefon klingelt -----------------------------------------------
//
// Im Auto kommt ein Anruf über dieselbe Freisprecheinrichtung, aus der gerade
// Jonas spricht. Beide gleichzeitig geht nicht, und nach Knöpfen suchen kann man
// am Steuer nicht. Also hört Jonas von selbst auf — und liest danach weiter, wo
// er war.
//
// Das Signal dafür ist der Ton-Zustand, NICHT `visibilitychange`. Der Bildschirm
// geht im Auto nach ein paar Sekunden von selbst aus, während der Vortrag
// weiterläuft; wer daran abbricht, schaltet sich bei jedem Timeout selber ab.
// Nimmt das Telefon dagegen den Lautsprecher an sich, hält der Browser den
// Ton-Kontext an: 'interrupted' (iPhone) oder 'suspended' (Android).

function unterbrechen() {
  if (!spricht) return;
  const rest = restStuecke.join(" ");
  stille();
  hoertStoppen?.();     // das Gespräch braucht das Mikrofon dringender
  restText = rest;
}

let liestWeiter = false;      // Riegel gegen das Weiterlesen im Weiterlesen

async function weiterlesen() {
  if (liestWeiter || !restText || spricht || hoert || !freisprech) return;

  // Der Riegel ist kein Schmuck: Das Aufwecken des Tons meldet selbst wieder
  // "Ton ist da" — und das ist genau das Signal, das hierher führt. Ohne Riegel
  // ruft sich das Weiterlesen endlos selbst auf, bis der Browser aufgibt.
  liestWeiter = true;
  let text;
  try {
    // Den Rest erst aus der Hand geben, wenn der Ton wirklich da ist. Sonst
    // wäre er verloren, falls das Aufwecken scheitert, statt beim nächsten
    // Anklopfen nochmal versucht zu werden.
    text = restText;
    await tonKontext().resume();
    if (tonKontext().state !== "running") return;
    restText = "";
  } catch {
    return;                                  // dann eben beim nächsten Mal
  } finally {
    liestWeiter = false;
  }

  await sprich(text, $("knopf-vorlesen"));

  // Zu Ende gelesen, was der Anruf abgeschnitten hatte — jetzt bist du dran,
  // ohne dass du irgendwo hintippen musst.
  await mikrofonAufmachen();
}

/** Netz unter dem Weiterlesen.
 *
 *  Ob der Browser den Ton nach einem Gespräch von selbst wieder anwirft, hält
 *  jeder anders. Bleibt er hängen, käme das 'statechange'-Signal nie und der
 *  Rest der Antwort bliebe für immer liegen. Also klopfen wir alle drei
 *  Sekunden an — kostet nichts, wenn nichts aussteht.
 */
function pruefeObTonZurueck() {
  if (!restText || spricht || hoert || !freisprech || !hörCtx) return;
  weiterlesen();
}

function tonKontextUeberwachen(c) {
  c.addEventListener("statechange", async () => {
    // Ton weg, obwohl wir mitten im Satz sind. Das kann zweierlei heißen:
    // ein Anruf — oder bloß der Ausknopf, mit dem das Handy in die Hosentasche
    // wandert. Manche Androids legen dabei den Ton-Kontext schlafen, und die
    // App brach den Vortrag dann SOFORT ab, obwohl niemand anrief. Darum: erst
    // wecken, dann urteilen. Ein Anruf lässt sich nicht wecken — nur bei dem
    // wird wirklich unterbrochen. Eine Hand-Pause (manuellPausiert) hält den
    // Ton bewusst an, die bleibt ohnehin unangetastet.
    // Im Strom-Modus spielt der Ton-Kontext gar nicht mit — was Android mit
    // ihm macht, ist dann egal und darf den Vortrag nicht abbrechen.
    if (stromKennung) return;
    if (spricht && !manuellPausiert && c.state !== "running") {
      tonEreignis("kontext-angehalten");
      try { await c.resume(); } catch { /* dann ist es wohl ein Anruf */ }
      if (c.state === "running") { tonEreignis("wecken-geklappt"); return; }
      tonEreignis("wecken-gescheitert");
      if (spricht && !manuellPausiert) unterbrechen();
      return;
    }
    // Der Ton ist zurück — das Gespräch ist vorbei. Weiterlesen, sofern der
    // Freisprech-Modus an ist; sonst wartet der Rest am Lautsprecher-Knopf.
    if (c.state === "running" && restText) weiterlesen();
  });
}

/** Zerlegt einen Text in Häppchen, die sich gut sprechen lassen.
 *
 *  Ein langer Absatz am Stück braucht Sekunden, bis der erste Ton kommt — man
 *  drückt und es passiert nichts. Satzweise beginnt das Sprechen sofort,
 *  während der Rest im Hintergrund nachproduziert wird.
 */
// Der Teil von `voll`, der über das schon Gelesene hinausgeht — oder null, wenn
// nichts sauber anschließt. Grundlage des Folge-Modus: Beim Vorlesen fragt die
// App den mitwachsenden Antwort-Schnappschuss immer wieder ab; was neu ist, wird
// weitergelesen. Schließt der neue Stand nicht sauber an (Anfang aus dem Fenster
// gescrollt o. Ä.), lieber null — dann hört die App auf, statt Falsches zu lesen.
function neuerTeil(gelesen, voll) {
  if (voll.length > gelesen.length && voll.startsWith(gelesen)) {
    return voll.slice(gelesen.length);
  }
  return null;
}

function haeppchen(text, mindestens = 90) {
  // An Satzenden trennen — aber OHNE Lookbehind-Regex. `(?<=…)` kennt Safari
  // erst ab 16.4, und weil es ein Regex-Literal ist, scheitert sonst schon das
  // Einlesen der ganzen app.js: ältere iPhones sähen nur einen weißen
  // Bildschirm. Darum das Satzzeichen zuerst markieren, dann an der Marke
  // trennen — das Zeichen bleibt so beim Satz.
  const saetze = text.match(/[\s\S]*?[.!?:]\s+|[\s\S]+$/g) || [text];
  const stuecke = [];
  let aktuell = "";

  for (const satz of saetze) {
    aktuell += (aktuell ? " " : "") + satz;
    // Das allererste Häppchen so klein wie möglich: schon der erste ganze
    // Satz wird gesprochen, damit der Ton ohne Wartezeit einsetzt — bei der
    // schweren Stimme macht das den Unterschied zwischen vier Sekunden und
    // etwa einer. Erst ab dem zweiten Häppchen sammeln wir größere Portionen,
    // sonst zerhackt es den Vortrag.
    const schwelle = stuecke.length === 0 ? 1 : mindestens;
    if (aktuell.length >= schwelle) {
      stuecke.push(aktuell);
      aktuell = "";
    }
  }
  if (aktuell.trim()) stuecke.push(aktuell);
  return stuecke;
}

/** Liest einen Text vor. Ein zweiter Druck — auf denselben oder einen anderen
 *  Knopf — hört sofort auf. Es spricht immer nur eine Stimme.
 *
 *  Zwei Wege zum Lautsprecher:
 *  - Android und alles andere: der Ton-STROM (sprichStrom). Der Server liefert
 *    den ganzen Vortrag als eine endlose WAV-Datei, das <audio>-Element spielt
 *    sie wie ein Internet-Radio — und genau das lässt Android auch in der
 *    Hosentasche weiterlaufen, mit Pause-Knopf auf dem Sperrbildschirm.
 *  - iPhone/iPad: die HÄPPCHEN über Web Audio (sprichHaeppchen). Dort läuft es
 *    seit Lorenz' Test so; iOS ist mit dem Strom nicht erprobt, und der
 *    Fingertipp-Zwang beim Tonstart macht es dort eigen.
 *  `sitzung` schaltet im Strom den Folge-Modus ein (der Server liest weiter,
 *  solange Claude schreibt); `nachschub` ist das Gegenstück für die Häppchen. */
async function sprich(text, knopf, stimmeName = null, nachschub = null, sitzung = null) {
  // Läuft schon etwas? Dann erst mal Ruhe.
  const derselbe = sprecherKnopf === knopf;
  if (spricht) {
    stille();
    if (derselbe) return;    // derselbe Knopf: das war der Stopp
  }

  if (!text?.trim()) return;

  if (!IST_IOS) return sprichStrom(text, knopf, stimmeName, sitzung);
  return sprichHaeppchen(text, knopf, stimmeName, nachschub);
}

/** Der gemeinsame Anfang jedes Vortrags: Mikrofon zu, Knopf auf „Stopp",
 *  Zähler hochsetzen. Zurück kommt die Frage „wurden wir inzwischen gestoppt?"
 *  und die Nummer dieses Laufs. */
function vortragBeginnen(knopf) {
  // Nie mit offenem Mikrofon sprechen.
  //
  // Sonst hört das Mikrofon die eigene Stimme aus dem Lautsprecher und schreibt
  // sie in die Eingabe: Du diktierst, bekommst die Antwort vorgelesen — und
  // findest sie hinterher in deinem eigenen Text wieder. Das Mikrofon geht im
  // Freisprech-Modus nach dem Vortrag von selbst wieder auf.
  hoertStoppen?.();

  restText = "";       // ein neuer Vortrag hebt einen alten Rest auf
  tonUhrMerker = null; tonUhrQuelle = null;   // die Uhr des alten Vortrags gilt nicht mehr
  spricht = true;
  // Dauerhaft merken, dass ein Vortrag läuft. Wirft Android die App in der
  // Hosentasche weg, verschwindet er spurlos — beim nächsten Start verrät
  // dieser Merker dem Tagebuch, dass ein Vortrag nie sauber zu Ende kam.
  try { localStorage.setItem("relay_vortrag_lief", String(Date.now())); } catch { /* egal */ }
  sprecherKnopf = knopf;
  knopf.classList.add("spricht");
  zeichen(knopf, "#i-stopp");

  const meins = knopf;       // um zu merken, ob wir zwischendurch gestoppt wurden
  const lauf = ++sprechLauf; // diese Ausgabe; ein Stopp erhöht den Zähler
  const abgebrochen = () => !spricht || lauf !== sprechLauf || sprecherKnopf !== meins;
  return { abgebrochen, lauf };
}

// --- Der Ton-Strom (Android und alles außer iOS) ------------------------------

let stromKennung = null;      // der beim Server angemeldete Vortrag — null: kein Strom
let stromAb = 0;              // ab welchem Stück der laufende Strom zählt
let stromStartzeiten = [];    // Sekunde im Strom, ab der Stück k zu hören ist
let stromFertig = null;       // löst das wartende sprich() aus, wenn der Vortrag endet
let stromVerdrahtet = false;

function stromElement() {
  const el = $("stimme");
  if (stromVerdrahtet) return el;
  stromVerdrahtet = true;
  // Wer den Player anhält, ohne dass wir es waren (Anruf, Kopfhörer gezogen,
  // Android nimmt den Ton), soll wie eine Hand-Pause behandelt werden: Der
  // Vortrag bleibt stehen, wo er ist, und „Weiter" spielt ihn fort.
  el.addEventListener("pause", () => {
    if (!spricht || !stromKennung || el.ended) return;
    tonEreignis("player-pause");
    if (!manuellPausiert) {
      manuellPausiert = true;
      pauseSymbol(true);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    }
  });
  el.addEventListener("play", () => {
    if (!spricht || !stromKennung) return;
    tonEreignis("player-weiter");
    if (manuellPausiert) {
      manuellPausiert = false;
      pauseSymbol(false);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    }
  });
  for (const was of ["stalled", "waiting", "suspend"]) {
    el.addEventListener(was, () => { if (spricht && stromKennung) tonEreignis(`player-${was}`); });
  }
  el.addEventListener("ended", () => stromZuEnde(false));
  el.addEventListener("error", () => stromZuEnde(true));
  return el;
}

/** Der Strom ist aus — regulär zu Ende oder gestorben. Beim Server nachfragen,
 *  ob er einen Grund kennt (die Stimme kann mitten im Vortrag ausfallen; dem
 *  Player sieht das aus wie ein normales Ende). */
async function stromZuEnde(fehlerhaft) {
  if (!spricht || !stromKennung) return;
  const kennung = stromKennung;
  let stand = null;
  try { stand = await (await api(`/vortrag/${encodeURIComponent(kennung)}/stand`)).json(); }
  catch { /* dann ohne Grund */ }
  if (!spricht || stromKennung !== kennung) return;
  const grund = stand?.fehler || (fehlerhaft ? "Der Ton-Strom ist abgerissen." : "");
  if (grund) {
    tonEreignis("vortrag-fehler", { fehler: grund.slice(0, 120) });
    stille();
    melde("Das Vorlesen hat nicht geklappt: " + grund);
    return;
  }
  tonEreignis("vortrag-ende");
  stille();
}

function stromAus() {
  const fertig = stromFertig;
  stromKennung = null;
  stromStartzeiten = [];
  stromFertig = null;
  const el = $("stimme");
  if (el && el.getAttribute("src")) {
    // Quelle wegnehmen, nicht nur pausieren — sonst lädt der Browser den
    // Strom im Hintergrund weiter, und der Server spräche ins Leere.
    try { el.pause(); el.removeAttribute("src"); el.load(); } catch { /* egal */ }
  }
  fertig?.();
}

/** Den Strom ab Stück `ab` anwerfen (Start oder Sprung). */
async function stromAnwerfen(el, ab) {
  stromAb = ab;
  el.srcObject = null;             // falls noch ein Web-Audio-Strom dranhing
  el.src = `/api/vortrag/${encodeURIComponent(stromKennung)}.mp3?ab=${ab}`;
  try {
    await el.play();
  } catch (err) {
    // Pause gedrückt, bevor der erste Ton da war: Der Browser bricht das
    // angefangene play() dann mit „AbortError" ab. Das ist kein Fehler,
    // sondern genau die gewünschte Pause — „Weiter" wirft ihn wieder an.
    if (manuellPausiert && err && err.name === "AbortError") return;
    throw err;
  }
}

/** Satzweise vor/zurück (Kopfhörer- oder Lenkradtaste). Liegt die Stelle im
 *  schon geladenen Teil, wird nur gespult; sonst startet der Strom dort neu. */
let stromSprungLauf = 0;       // zählt die Sprünge; ein überholter Sprung ist kein Fehler
async function stromSpringe(ziel) {
  const el = $("stimme");
  const meiner = ++stromSprungLauf;
  const anzahl = Math.max(stromStartzeiten.length, aktuellerIndex + 1);
  ziel = Math.max(0, Math.min(ziel, anzahl - 1));
  const kennung = stromKennung;
  const start = stromStartzeiten[ziel];
  let geladen = false;
  if (ziel >= stromAb && start !== undefined) {
    try {
      for (let r = 0; r < el.buffered.length; r++) {
        if (el.buffered.start(r) <= start && start <= el.buffered.end(r)) geladen = true;
      }
    } catch { /* dann eben neu anwerfen */ }
  }
  // Gleich merken, wohin es geht: Ein zweiter rascher Sprung rechnet von hier
  // aus weiter, statt vom alten Stand aus dasselbe Ziel noch einmal zu wählen.
  aktuellerIndex = ziel;
  try {
    if (geladen) {
      el.currentTime = start;
    } else {
      await stromAnwerfen(el, ziel);
    }
  } catch {
    // Ein neuerer Sprung hat die Quelle ausgetauscht und dieses play() mit
    // einem Abbruch beendet. Das ist kein Fehler, der Vortrag läuft weiter.
    if (meiner !== stromSprungLauf) return;
    if (stromKennung === kennung) stromZuEnde(true);
  }
}

async function sprichStrom(text, knopf, stimmeName, sitzung) {
  const { abgebrochen, lauf } = vortragBeginnen(knopf);
  const el = stromElement();
  aktuellerIndex = 0;
  leisteAn();
  try {
    const anmeldung = await (await api("/vortrag", {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(stimmeName ? { stimme: stimmeName } : {}),   // nur bei der Hörprobe
        ...(sitzung ? { sitzung } : {}),                 // Folge-Modus
      }),
    })).json();
    if (abgebrochen()) return;
    stromKennung = anmeldung.id;
    stromStartzeiten = [];
    const warten = new Promise((r) => { stromFertig = r; });
    await stromAnwerfen(el, 0);
    if (abgebrochen()) return;

    let tick = 0;
    tonUhrQuelle = () => el.currentTime;   // der Strom hat seine Uhr im Player
    dauerTakt = setInterval(() => {
      if (!stromKennung) return;
      // Läuft die Player-Uhr im Takt der Wand-Uhr? Wenn nicht, wird gerade
      // gedrosselt oder es stockt — fürs Tagebuch, nur deutliche Scheren.
      if (tonUhrMerker && !el.paused) {
        const dWand = (Date.now() - tonUhrMerker.wand) / 1000;
        const dTon = el.currentTime - tonUhrMerker.ton;
        if (dWand > 0.4 && Math.abs(dTon - dWand) > 0.3) {
          tonEreignis("ton-uhr-schere", {
            wand_ms: Math.round(dWand * 1000), ton_ms: Math.round(dTon * 1000),
          });
        }
      }
      tonUhrMerker = { wand: Date.now(), ton: el.currentTime };
      // Welcher Satz ist gerade zu hören? Die Startzeiten kennt der Server —
      // alle paar Sekunden nachfragen, das reicht für Vor/Zurück.
      if (tick++ % 8 === 0) {
        const kennung = stromKennung;
        api(`/vortrag/${encodeURIComponent(kennung)}/stand`)
          .then((a) => a.json())
          .then((stand) => { if (stromKennung === kennung) stromStartzeiten = stand.startzeiten || []; })
          .catch(() => { /* dann beim nächsten Mal */ });
      }
      let hoerbar = aktuellerIndex ?? stromAb;
      for (let k = stromAb; k < stromStartzeiten.length; k++) {
        if (stromStartzeiten[k] <= el.currentTime) hoerbar = k;
      }
      aktuellerIndex = hoerbar;
      if (zeitEl) zeitEl.textContent = zeitFormat(el.currentTime);
    }, 500);

    // Erst zurückkehren, wenn der Vortrag wirklich durch ist — daran hängt
    // der Freisprech-Modus, der danach das Mikrofon aufmacht.
    await warten;
  } catch (err) {
    if (lauf !== sprechLauf) return;
    // Der Player springt nicht an: Autoplay-Sperre — oder der Server hat den
    // Strom abgelehnt (Stimme kaputt, Text leer). Den Grund erfragen.
    let grund = String((err && err.message) || err).slice(0, 120);
    if (stromKennung) {
      try {
        const stand = await (await api(`/vortrag/${encodeURIComponent(stromKennung)}/stand`)).json();
        if (stand.fehler) grund = stand.fehler;
      } catch { /* dann der Fehler des Players */ }
    }
    tonEreignis("vortrag-fehler", { fehler: grund });
    stille();
    melde(/NotAllowed/.test(grund)
      ? "Der Browser lässt den Ton erst nach einem Fingertipp zu."
      : "Das Vorlesen hat nicht geklappt: " + grund);
  }
}

// --- Die Häppchen über Web Audio (iPhone/iPad) --------------------------------

async function sprichHaeppchen(text, knopf, stimmeName = null, nachschub = null) {
  const { abgebrochen, lauf } = vortragBeginnen(knopf);
  let stuecke = haeppchen(text);   // wächst im Folge-Modus per Nachschub
  // Von der ersten Sekunde an wissen, wo wir stehen — falls gleich das Telefon
  // klingelt, bevor die Anzeige-Uhr das erste Mal getickt hat.
  aktuellerIndex = 0;
  restStuecke = stuecke.slice(0);
  const c = tonKontext();
  try { await c.resume(); } catch { /* Autoplay-Sperre — dann eben nicht */ }
  // Den Player anwerfen, BEVOR das erste Häppchen eingereiht wird — sonst hinge
  // es noch am alten Ausgang (siehe tonAusgangAn).
  await tonAusgangAn(c);
  // Wurde in der Startphase gestoppt, nichts mehr anwerfen: sonst käme die
  // Leiste zurück und der Dauerton liefe weiter.
  if (abgebrochen()) return;
  // Die Leitung offen halten, bevor die erste Synthese-Lücke entsteht —
  // sonst schläft der Ton bei dunklem Bildschirm ein (siehe dauerTonAn).
  dauerTonAn();

  async function hole(stueck) {
    // Ein einzelner Schluckauf (Funkloch im Hintergrund, Piper-Neustart) darf
    // nicht den ganzen Vortrag abreißen — genau so starb er am 28.08. um
    // 13:56 lautlos in der Hosentasche. Erst nach drei Fehlversuchen ist
    // wirklich Schluss, und jeder Fehlversuch steht im Ton-Tagebuch.
    for (let versuch = 1; ; versuch++) {
      try {
        const antwort = await api("/speak", {
          method: "POST",
          // stimmeName nur bei der Hörprobe — sonst spricht die gewählte.
          body: JSON.stringify(
            stimmeName ? { text: stueck, stimme: stimmeName } : { text: stueck }
          ),
        });
        return await dekodiere(await antwort.arrayBuffer());
      } catch (err) {
        tonEreignis("hole-fehler", {
          versuch, fehler: String((err && err.message) || err).slice(0, 80),
        });
        if (versuch >= 3 || abgebrochen()) throw err;
        await new Promise((r) => setTimeout(r, 1200 * versuch));
      }
    }
  }

  try {
    // Das erste Häppchen schon holen; das nächste läuft immer im Voraus mit.
    let naechstes = stuecke.length ? hole(stuecke[0]) : null;
    let startZeit = c.currentTime + 0.08;   // kleiner Vorlauf bis zum ersten Ton
    let i = 0;
    // Wann Stück k auf der Ton-Uhr beginnt. Daraus liest die Anzeige ab, welches
    // Stück GERADE HÖRBAR ist — denn eingereiht wird weit im Voraus (s. unten),
    // die Schleifenvariable i ist also nicht mehr "das laufende Stück".
    let startZeiten = [];

    // Ab wann der Ton wirklich läuft — erst beim ersten geplanten Stück bekannt
    // (das Holen dauert). `startZeit` ist dann das Ende des zuletzt Eingereihten,
    // also ist „startZeit − sprechBeginn" die bislang bekannte Gesamtdauer.
    let sprechBeginn = null;
    leisteAn();
    tonUhrQuelle = () => c.currentTime;
    dauerTakt = setInterval(() => {
      if (sprechBeginn === null) return;
      // Läuft die Ton-Uhr im Takt der Wand-Uhr? Wenn nicht, wird gerade
      // gedrosselt oder gedehnt — genau das hört man als „erst zäh, dann zu
      // schnell". Nur deutliche Scheren ins Tagebuch, sonst wird es geschwätzig.
      if (tonUhrMerker) {
        const dWand = (Date.now() - tonUhrMerker.wand) / 1000;
        const dTon = c.currentTime - tonUhrMerker.ton;
        if (dWand > 0.4 && Math.abs(dTon - dWand) > 0.3) {
          tonEreignis("ton-uhr-schere", {
            wand_ms: Math.round(dWand * 1000), ton_ms: Math.round(dTon * 1000),
          });
        }
      }
      tonUhrMerker = { wand: Date.now(), ton: c.currentTime };
      // Welches Stück ist GERADE ZU HÖREN? Aus den Startzeiten abgelesen —
      // daran hängen Vor/Zurück und das Weiterlesen nach einer Unterbrechung.
      // (Die Schleife unten reiht weit im Voraus ein, ihr i taugt dafür nicht.)
      let hoerbar = aktuellerIndex;
      for (let k = 0; k < startZeiten.length; k++) {
        if (startZeiten[k] !== undefined && startZeiten[k] <= c.currentTime) hoerbar = k;
      }
      aktuellerIndex = hoerbar;
      restStuecke = stuecke.slice(hoerbar);
      const gesamt = Math.max(0, startZeit - sprechBeginn);
      const jetzt = Math.min(Math.max(0, c.currentTime - sprechBeginn), gesamt);
      if (zeitEl) zeitEl.textContent = zeitFormat(jetzt);
    }, 500);

    while (true) {
      // Ein Sprung wartet: laufende Quellen abwürgen und an der Zielstelle neu
      // einreihen. Zu weit vor/zurück wird an den Rand geklemmt, statt zu
      // scheitern — am Anfang oder Ende ist "noch einer weiter" kein Fehler.
      if (sprungZiel !== null) {
        i = Math.max(0, Math.min(sprungZiel, stuecke.length - 1));
        sprungZiel = null;
        for (const q of aktiveQuellen) {
          try { q.stop(); } catch { /* war schon vorbei */ }
        }
        aktiveQuellen = [];
        startZeit = c.currentTime + 0.08;
        naechstes = hole(stuecke[i]);
        // Alte Startzeiten ab hier vergessen — die Stücke werden neu eingereiht,
        // und veraltete Einträge würden die Hörbar-Anzeige in die Irre führen.
        startZeiten = startZeiten.slice(0, i);
        aktuellerIndex = i;
        restStuecke = stuecke.slice(i);
      }

      // Bekannte Stücke aufgebraucht? Im Folge-Modus fragen wir nach, ob Claude
      // inzwischen weitergeschrieben hat — sonst ist hier Schluss.
      if (i >= stuecke.length) {
        if (!nachschub) break;
        const mehr = await nachschub(abgebrochen);
        if (abgebrochen()) return;
        if (!mehr) break;                    // Claude ist durch — es kommt nichts mehr
        const neue = haeppchen(mehr);
        if (!neue.length) continue;
        stuecke = stuecke.concat(neue);
        naechstes = hole(stuecke[i]);
      }

      const puffer = await naechstes;
      if (abgebrochen()) return;
      // Während des Holens kam ein Sprung dazwischen — dieses Stück ist schon
      // überholt, nicht mehr abspielen, sondern am Kopf der Schleife springen.
      if (sprungZiel !== null) continue;

      // Das übernächste Stück schon dekodieren, solange dieses läuft — sofern in
      // der bekannten Liste noch eins steht.
      naechstes = i + 1 < stuecke.length ? hole(stuecke[i + 1]) : null;

      const quelle = c.createBufferSource();
      quelle.buffer = puffer;
      quelle.connect(tonAusgang || c.destination);
      const start = Math.max(startZeit, c.currentTime);
      quelle.start(start);
      startZeiten[i] = start;
      if (sprechBeginn === null) sprechBeginn = start;   // ab hier läuft die Uhr
      startZeit = start + puffer.duration;   // das nächste schließt nahtlos an
      aktiveQuellen.push(quelle);
      // Ist ein Stück durch, gehört seine Quelle nicht mehr in die Liste und
      // wird vom Ausgang getrennt, sonst wächst sie bei einem langen Vortrag.
      quelle.onended = () => {
        aktiveQuellen = aktiveQuellen.filter((x) => x !== quelle);
        try { quelle.disconnect(); } catch { /* war schon getrennt */ }
      };

      // So weit wie möglich VORAB einreihen, statt bis kurz vors Stückende zu
      // warten: Die Ton-Uhr spielt Eingereihtes auf einem eigenen System-Faden
      // ab, den Android auch bei dunklem Bildschirm weiterlaufen lässt — das
      // Warten und Anhängen hier dagegen ist Browser-Arbeit, und die friert
      // Android in der Hosentasche ein. Vorher brach der Vortrag deshalb nach
      // dem gerade laufenden Stück (~20 Sekunden) einfach ab. Jetzt liegt der
      // ganze Vortrag in aller Regel komplett auf der Ton-Uhr, bevor der
      // Bildschirm ausgeht. Der Vorrat ist gedeckelt, damit ein sehr langer
      // Vortrag nicht unbegrenzt Speicher frisst (~5 MB je Minute Ton).
      const VORRAT = 900;    // Sekunden Vorsprung — 15 Minuten, reicht praktisch immer
      await warteBisTonzeit(startZeit - VORRAT, () => abgebrochen() || sprungZiel !== null);
      if (abgebrochen()) return;
      i++;
    }

    // Auf das Ende des letzten Stücks warten, dann aufräumen.
    await warteBisTonzeit(startZeit, abgebrochen);
    if (!abgebrochen()) {
      tonEreignis("vortrag-ende");
      stille();
    }
  } catch (err) {
    if (lauf === sprechLauf) {
      // Fürs Tagebuch: WARUM ist der Vortrag gestorben? Vorher endete er hier
      // wortlos, und im Hintergrund sah niemand die Meldung.
      tonEreignis("vortrag-fehler", {
        fehler: String((err && err.message) || err).slice(0, 120),
      });
      stille();
      melde("Das Vorlesen hat nicht geklappt.");
    }
  }
}

// Der Lautsprecher oben liest die letzte Antwort — der schnelle Griff.
$("knopf-vorlesen").addEventListener("click", async () => {
  const knopf = $("knopf-vorlesen");
  tonEntsperren();          // JETZT, im Fingertipp — sonst schweigt das iPhone

  if (spricht && sprecherKnopf === knopf) {
    stille();
    return;
  }
  if (!aktuelleSitzung) return;
  const vortragsSitzung = aktuelleSitzung.name;

  try {
    const { text } = await (await api(
      `/sessions/${encodeURIComponent(vortragsSitzung)}/text`
    )).json();
    if (!text) throw new Error("Da ist nichts zum Vorlesen.");
    zuletztVorgelesen = text;   // damit Freisprech es nicht gleich nochmal liest

    // Folge-Modus: Ist Claude noch am Schreiben, sammelt die App die neu
    // eintrudelnden Sätze ein und liest weiter — du drückst nur EINMAL.
    // Aufgehört wird, wenn Claude fertig ist und nichts Neues mehr nachkommt.
    // Die Sitzung wird JETZT festgehalten, nicht bei jedem Nachschub neu
    // gelesen: Wer während des Vortrags in einen anderen Chat wechselt, soll
    // weiter den alten hören — nicht plötzlich Sätze aus dem neuen.
    // (Festgehalten schon vor der ersten Anfrage, siehe oben.)
    let gelesen = text;
    const nachschub = async (abgebrochen) => {
      const beginn = Date.now();
      let fertigInFolge = 0;    // wie oft „nichts Neues UND Claude ruht" in Folge
      let holFehler = 0;        // Netz-Schluckaufe in Folge — erst bei drei Schluss
      while (!abgebrochen()) {
        let voll = "";
        try {
          voll = ((await (await api(
            `/sessions/${encodeURIComponent(vortragsSitzung)}/text`
          )).json()).text) || "";
          holFehler = 0;
        } catch {
          // Ein Funkloch im Hintergrund beendete hier sofort den ganzen
          // Folge-Vortrag. Erst nach drei Fehlschlägen in Folge aufgeben.
          holFehler++;
          tonEreignis("nachschub-fehler", { holFehler });
          if (holFehler >= 3) return null;
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        const neu = neuerTeil(gelesen, voll);
        if (neu) {
          gelesen = voll;
          zuletztVorgelesen = voll;
          return neu;
        }
        // Nichts Neues. Ist Claude fertig? Zweimal in Folge bestätigen, damit
        // eine kurze Atempause (der geglättete Zustand) nicht zu früh abbricht.
        fertigInFolge = beschaeftigt ? 0 : fertigInFolge + 1;
        if (fertigInFolge >= 2) return null;
        // Sicherheitsnetz gegen ein hängendes „beschäftigt": nach 30 s ohne
        // neuen Text ist Schluss, egal was der Zustand sagt.
        if (Date.now() - beginn > 30000) return null;
        await new Promise((r) => setTimeout(r, 700));
      }
      return null;
    };

    await sprich(text, knopf, null, nachschub, vortragsSitzung);
  } catch (err) {
    stille();
    alert(err.message);
  }
});

// Pause/Weiter der Leiste. Wir halten den ganzen Ton-Kontext an (suspend) und
// lassen ihn wieder an (resume) — so bleibt die eingereihte Kette stehen und
// spielt lückenlos weiter, ohne dass etwas neu geholt werden muss. Das Merken
// als „von Hand pausiert" verhindert, dass der Anruf-Melder das als Anruf nimmt.
async function pauseUmschalten() {
  if (!spricht && !manuellPausiert) return;
  if (stromKennung) {
    const el = $("stimme");
    if (manuellPausiert) {
      manuellPausiert = false;
      pauseSymbol(false);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
      try { await el.play(); } catch { /* dann bleibt's eben stehen */ }
    } else {
      manuellPausiert = true;
      pauseSymbol(true);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
      try { el.pause(); } catch { /* dann eben nicht */ }
    }
    return;
  }
  if (!hörCtx) return;
  if (manuellPausiert) {
    manuellPausiert = false;              // erst freigeben, dann anwerfen
    pauseSymbol(false);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    try { await hörCtx.resume(); } catch { /* dann bleibt's eben stehen */ }
  } else {
    manuellPausiert = true;               // erst merken, dann anhalten
    pauseSymbol(true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    try { await hörCtx.suspend(); } catch { /* dann eben nicht */ }
  }
}

$("vl-pause").addEventListener("click", pauseUmschalten);
$("vl-zurueck").addEventListener("click", () => springe(-1));
$("vl-vor").addEventListener("click", () => springe(1));
$("vl-schliessen").addEventListener("click", stille);

// --- Freisprech-Modus --------------------------------------------------------
//
// Im Auto will man weder lesen noch tippen. Ist der Modus an, liest die App die
// fertige Antwort von selbst vor und öffnet danach das Mikrofon — du sprichst,
// Claude arbeitet, die Antwort kommt gesprochen zurück, das Mikrofon steht schon
// offen. Abgeschickt wird weiterhin bewusst mit Senden, damit ein Verhörer nicht
// ungefragt bei Claude landet.

// Absenden nach Sprechpause (Roli 02.11.2026 10:49 „nach 4 Sekunden“): Im Freisprech-Modus geht
// das Gesprochene von selbst raus, wenn vier Sekunden lang nichts mehr dazukommt. Unten läuft
// sichtbar ein Zähler, „Stopp“ oder jedes Tippen ins Feld hält ihn an. Leeres Feld sendet nie.
let autoSendeZeit = null;
function autoSendePause() {
  const n = Number(localStorage.getItem("sendePause"));
  return n >= 2 && n <= 30 ? n : 4;
}
function autoSendeAbbrechen() {
  clearInterval(autoSendeZeit);
  autoSendeZeit = null;
  $("auto-sende").hidden = true;
}
function autoSendePlanen(sekunden) {
  autoSendeAbbrechen();
  if (!freisprech || imTerminal) return;
  const ende = Date.now() + (sekunden || autoSendePause()) * 1000;
  autoSendeZeit = setInterval(() => {
    if (!freisprech || !$("eingabe").value.trim()) { autoSendeAbbrechen(); return; }
    const rest = Math.ceil((ende - Date.now()) / 1000);
    if (rest <= 0) {
      autoSendeAbbrechen();
      $("eingabe-formular").requestSubmit();
      return;
    }
    if (rest <= 3) {
      $("auto-sende-text").textContent = `Sende in ${rest} …`;
      $("auto-sende").hidden = false;
    }
  }, 300);
}
$("auto-sende-stopp").addEventListener("click", autoSendeAbbrechen);
$("eingabe").addEventListener("input", (e) => { if (e.isTrusted) autoSendeAbbrechen(); });

function freisprechAnzeigen() {
  $("knopf-freisprech").classList.toggle("an", freisprech);
}

/** Nach dem Vortrag das Mikrofon öffnen, damit du gleich antworten kannst.
 *
 *  Manche Browser erlauben das nur nach einer Berührung — klappt es nicht,
 *  tippst du das Mikrofon eben selbst an.
 */
async function mikrofonAufmachen() {
  // Dem Lautsprecher einen Augenblick lassen — sonst fängt das Mikrofon den
  // Nachhall des letzten Wortes noch ein.
  await new Promise((r) => setTimeout(r, 400));

  // Steht noch ein Rest aus, ist der Vortrag nicht durch, sondern von einem
  // Anruf abgeschnitten. Dann läuft gerade ein Gespräch — da ist ein
  // aufgehendes Mikrofon das Letzte, was jemand gebrauchen kann.
  const bed = { freisprech, imTerminal, hoert: !!hoert, spricht, rest: !!restText, sichtbar: document.visibilityState };
  if (freisprech && !imTerminal && !hoert && !spricht && !restText &&
      document.visibilityState === "visible") {
    tonEreignis("mik-versuch", bed);
    try { $("knopf-diktat").click(); } catch (e) { tonEreignis("mik-fehler", { was: String(e) }); }
    // Eineinhalb Sekunden später nachsehen, ob das Mikrofon wirklich offen ist.
    setTimeout(() => tonEreignis("mik-ergebnis", { offen: !!hoert }), 1500);
  } else {
    tonEreignis("mik-uebersprungen", bed);   // Roli 02.11.2026 „14. Ja“: warum das Mikrofon nicht aufging
  }
}

$("knopf-freisprech").addEventListener("click", () => {
  tonEntsperren();          // den Ton-Motor gleich beim Einschalten entsperren
  freisprech = !freisprech;
  // Im strengen Privatmodus mancher Browser wirft setItem — dann schaltet der
  // Modus trotzdem für diese Sitzung, er wird nur nicht dauerhaft gemerkt.
  try { localStorage.setItem("freisprech", freisprech ? "1" : "0"); } catch { /* nicht merkbar */ }
  freisprechAnzeigen();
  melde(freisprech
    ? "Freisprech an — ich lese fertige Antworten vor und öffne danach das Mikrofon."
    : "Freisprech aus.");
});

async function freisprechVorlesen() {
  // Hörst du schon etwas oder diktierst gerade, misch dich nicht ein.
  if (spricht || hoert) return;
  if (!aktuelleSitzung) return;
  const fuer = aktuelleSitzung.name;

  try {
    // Auf die FRISCHE Antwort warten. Direkt nach "fertig" liefert die
    // Mitschrift manchmal noch den vorigen Block — den hast du schon gehört.
    // Also kurz nachfassen, bis ein neuer Text da ist (höchstens ein paar
    // Sekunden), sonst gar nicht vorlesen.
    let text = "";
    for (let versuch = 0; versuch < 6; versuch++) {
      const antwort = await (await api(
        `/sessions/${encodeURIComponent(fuer)}/text`
      )).json();
      if (!nochOffen(fuer)) return;   // Karte gewechselt: nicht vorlesen, kein Mikrofon
      text = antwort.text || "";
      if (text && text !== zuletztVorgelesen) break;
      await new Promise((r) => setTimeout(r, 700));
      if (spricht || hoert) return;   // zwischendurch hörst/diktierst du doch
    }
    if (!text || text === zuletztVorgelesen) return;   // nichts Neues
    zuletztVorgelesen = text;

    await sprich(text, $("knopf-vorlesen"));
    if (!nochOffen(fuer)) return;     // das Mikrofon schriebe sonst ins Feld der anderen Karte
    await mikrofonAufmachen();
  } catch {
    // Kein Text, kein Netz — dann eben nicht.
  }
}

// Zurück zur Liste heißt NICHT mehr: Ruhe. Roli hört sich eine Antwort an und
// will währenddessen in die Liste oder einen anderen Chat schauen — der
// Vortrag läuft dabei einfach weiter. Die schwebende Vorlese-Leiste bleibt
// über jeder Ansicht sichtbar; Pause und Beenden sind also immer erreichbar.

// --- Benachrichtigungen ------------------------------------------------------

function rohSchluessel(base64) {
  const gefuellt = (base64 + "===").slice(0, base64.length + (4 - (base64.length % 4)) % 4)
    .replace(/-/g, "+").replace(/_/g, "/");
  const roh = atob(gefuellt);
  return Uint8Array.from([...roh].map((z) => z.charCodeAt(0)));
}

async function meldenEinschalten() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("Dieses Handy kann keine Benachrichtigungen empfangen.");
  }

  const erlaubnis = await Notification.requestPermission();
  if (erlaubnis !== "granted") {
    throw new Error("Ohne deine Erlaubnis kann sich das Handy nicht melden.");
  }

  const wache = await navigator.serviceWorker.ready;
  const { schluessel } = await (await api("/melden/schluessel")).json();
  const gewuenscht = rohSchluessel(schluessel);

  let anmeldung = await wache.pushManager.getSubscription();

  // Passt die bestehende Anmeldung noch zum Ausweis des Servers?
  //
  // Hat der Server einen neuen bekommen, weist der Push-Dienst jede Nachricht
  // ab: "Die Zugangsdaten passen nicht zu denen, mit denen die Anmeldung
  // erstellt wurde." Und zwar stumm — man drückt die Glocke, alles sieht gut
  // aus, und es klingelt nie. Also: alte Anmeldung wegwerfen und neu machen.
  if (anmeldung) {
    const alt = new Uint8Array(anmeldung.options?.applicationServerKey ?? []);
    const gleich =
      alt.length === gewuenscht.length &&
      alt.every((wert, i) => wert === gewuenscht[i]);

    if (!gleich) {
      await anmeldung.unsubscribe();
      anmeldung = null;
    }
  }

  if (!anmeldung) {
    anmeldung = await wache.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: gewuenscht,
    });
  }

  await api("/melden/eintragen", {
    method: "POST",
    body: JSON.stringify(anmeldung.toJSON()),
  });
}

// Tippt man eine Benachrichtigung an, springt die App in die Sitzung.
navigator.serviceWorker?.addEventListener("message", async (e) => {
  const name = e.data?.oeffne;
  if (!name) return;
  try {
    const sitzungen = await (await api("/sessions")).json();
    const treffer = sitzungen.find((s) => s.name === name);
    if (treffer) oeffneSitzung(treffer);
  } catch {
    // dann eben nicht
  }
});

// --- Einstellungen: die Stimme ------------------------------------------------

// Die Texte der Stimmprobe — VIER verschiedene, jeder rund fünfzehn Sekunden.
// Beim Durchhören der Stimmen bekommt jede einen anderen, damit man nicht
// viermal dasselbe hört. Alle bewusst neutral: sprechen niemanden mit Namen an
// und nennen keine fremde Marke (die Probe läuft auch in der verkauften Fassung,
// wo Fremde sie hören), und sie sind selbst geschrieben — also ohne jede
// Urheberrechts- oder GEMA-Frage. Jeder zeigt die Stimme etwas anders: mal eine
// Frage, mal ein Innehalten, mal eine Zahl.
const PROBEN = [
  "Willkommen. Hören Sie einfach einen Augenblick zu. Eine gute Stimme hat es " +
  "nicht eilig — sie nimmt sich Zeit für den Satz und lässt das letzte Wort in " +
  "Ruhe ausklingen. Passt dieser Klang zu Ihnen?",

  "So klingt es, wenn Ihnen vorgelesen wird, was Sie sonst selbst lesen " +
  "müssten. Eine kurze Notiz am Morgen, ein längerer Text am Abend — unterwegs, " +
  "freihändig und ganz nebenbei.",

  "Manchmal ist das Schönste, kurz innezuhalten. Ein Wort in Ruhe hören, dem " +
  "nächsten Satz nachlauschen, und dabei merken, dass nichts drängt. So darf " +
  "sich Zuhören anfühlen.",

  "Eine klare Stimme spricht jeden Satz gleich sicher — eine ruhige Aussage, " +
  "eine Frage, oder eine Zahl wie dreihundertsiebenundzwanzig. Klingt das gut " +
  "für Sie? Dann bleiben Sie dabei.",
];

$("knopf-einstellungen").addEventListener("click", async () => {
  stoppeListe();
  zeige("einstellungen");

  const liste = $("stimmen-liste");
  liste.replaceChildren();

  // Sprache, Tempo, Verlauf, Diktat und Geräte hängen nicht an der Stimmen-Liste.
  // Sie laden zuerst, damit die Einstellungen ganz erscheinen, auch wenn die
  // Stimmen gerade nicht kommen (Durchsicht 11.11., Befund 8).
  ladeSpracheWahl();
  ladeTempo();
  ladeVerlaufWahl();
  ladeDiktatWahl();
  ladeGeraete();

  let stimmen;
  try {
    stimmen = await (await api("/stimmen")).json();
  } catch {
    liste.replaceChildren();
    const hinweis = document.createElement("p");
    hinweis.className = "hinweis";
    hinweis.textContent = "Stimmen konnten nicht geladen werden — keine Verbindung?";
    const nochmal = document.createElement("button");
    nochmal.type = "button";
    nochmal.className = "frage-knopf";
    nochmal.textContent = "Noch einmal versuchen";
    nochmal.addEventListener("click", () => $("knopf-einstellungen").click());
    liste.append(hinweis, nochmal);
    return;
  }
  liste.replaceChildren();    // zwei rasche Tipps sollen die Liste nicht doppelt füllen

  let probeNr = 0;
  for (const s of stimmen) {
    // Jede Stimme bekommt einen anderen Probetext (reihum) — so hört man beim
    // Durchprobieren nicht viermal denselben Satz.
    const probeText = PROBEN[probeNr % PROBEN.length];
    probeNr++;

    const el = document.createElement("div");
    el.className = "ordner" + (s.gewaehlt ? " gewaehlt" : "");
    el.innerHTML = `
      <span class="punkt-wahl"></span>
      <span class="stimme-name"></span>
      <span class="sub"></span>
      <button class="klein-knopf" aria-label="Anhören">
        <svg viewBox="0 0 24 24"><use href="#i-lautsprecher"/></svg>
      </button>`;
    el.querySelector(".stimme-name").textContent = s.anzeige;
    el.querySelector(".sub").textContent = s.art;

    // Anhören, ohne zu wählen.
    el.querySelector("button").addEventListener("click", async (e) => {
      e.stopPropagation();
      tonEntsperren();      // im Fingertipp entsperren (iPhone)
      const knopf = e.currentTarget;
      if (spricht && sprecherKnopf === knopf) {
        stille();
        return;
      }
      await sprich(probeText, knopf, s.name);
    });

    // Wählen.
    el.addEventListener("click", async () => {
      try {
        await api("/stimmen", {
          method: "POST",
          body: JSON.stringify({ name: s.name }),
        });
        liste.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
        el.classList.add("gewaehlt");
      } catch (err) {
        melde(err.message || "Die Stimme ließ sich gerade nicht wählen.");
      }
    });

    liste.append(el);
  }
});

// Die Wahl der Oberflächensprache (Deutsch oder Englisch), gemerkt auf dem Gerät.
function ladeSpracheWahl() {
  const wahl = $("sprache-wahl");
  wahl.replaceChildren();
  const sprachen = [["de", "Deutsch", "German"], ["en", "English", "Englisch"]];
  for (const [kuerzel, name, sub] of sprachen) {
    const el = document.createElement("div");
    el.className = "ordner" + (kuerzel === sprache() ? " gewaehlt" : "");
    el.innerHTML = `<span class="punkt-wahl"></span><span class="stimme-name"></span><span class="sub"></span>`;
    el.querySelector(".stimme-name").textContent = name;
    el.querySelector(".sub").textContent = sub;
    el.addEventListener("click", () => {
      spracheSetzen(kuerzel);
      wahl.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
      el.classList.add("gewaehlt");
    });
    wahl.append(el);
  }
}

// Das Sprechtempo — gespeichert auf dem Server, gilt also auf jedem Gerät.
// Beim Wählen kommt sofort eine kurze Probe im neuen Tempo.
const TEMPO_NAMEN = {
  gemuetlich: ["Gemütlich", "etwas langsamer — gut zum Mitdenken"],
  normal: ["Normal", "das eingebaute Tempo der Stimme"],
  flott: ["Flott", "spart Zeit bei langen Antworten"],
};

// Die Wahl, ob der Verlauf Claudes Werkzeugschritte als graue Zeilen zeigt.
function ladeVerlaufWahl() {
  const wahl = $("verlauf-wahl");
  wahl.replaceChildren();
  const arten = [
    ["0", "Nur das Gespräch", "Fragen und Antworten, sonst nichts"],
    ["1", "Mit Arbeitsschritten", "dazwischen graue Zeilen: Lesen, Bearbeiten, Befehl"],
  ];
  for (const [wert, name, sub] of arten) {
    const el = document.createElement("div");
    el.className = "ordner" + ((wert === "1") === arbeitsschritteAn() ? " gewaehlt" : "");
    el.innerHTML = `<span class="punkt-wahl"></span><span class="stimme-name"></span><span class="sub"></span>`;
    el.querySelector(".stimme-name").textContent = name;
    el.querySelector(".sub").textContent = sub;
    el.addEventListener("click", () => {
      try { localStorage.setItem("verlauf_arbeit", wert); } catch { /* nur für diese Sitzung */ }
      wahl.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
      el.classList.add("gewaehlt");
      if (typeof verlaufZeichnen === "function") verlaufZeichnen();
    });
    wahl.append(el);
  }
}

// Die Wahl des Diktats (Google oder eigener Server). Nur sichtbar, wenn der
// Server das eigene Diktat kann (Whisper eingerichtet); gemerkt auf dem Gerät.
async function ladeDiktatWahl() {
  const feld = $("diktat-feld");
  let stand;
  try { stand = await (await api("/diktat")).json(); } catch { return; }
  if (!stand.verfuegbar) { feld.hidden = true; return; }
  feld.hidden = false;
  const wahl = $("diktat-wahl");
  wahl.replaceChildren();
  const arten = [
    ["google", "Google", "schreibt mit, während du sprichst"],
    ["whisper", "Eigener Server", "nimmt auf und schreibt danach, genauer bei Fachwörtern"],
  ];
  for (const [art, name, sub] of arten) {
    const el = document.createElement("div");
    el.className = "ordner" + (art === diktatArt() ? " gewaehlt" : "");
    el.innerHTML = `<span class="punkt-wahl"></span><span class="stimme-name"></span><span class="sub"></span>`;
    el.querySelector(".stimme-name").textContent = name;
    el.querySelector(".sub").textContent = sub;
    el.addEventListener("click", () => {
      try { localStorage.setItem("diktat_art", art); } catch { /* nur für diese Sitzung */ }
      hoertStoppen?.();
      wahl.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
      el.classList.add("gewaehlt");
    });
    wahl.append(el);
  }
}

async function ladeTempo() {
  const wahl = $("tempo-wahl");
  wahl.replaceChildren();

  let stand;
  try {
    stand = await (await api("/tempo")).json();
  } catch { return; }   // dann fehlt der Abschnitt eben — kein Beinbruch

  for (const stufe of stand.stufen) {
    const [name, sub] = TEMPO_NAMEN[stufe] || [stufe, ""];
    const el = document.createElement("div");
    el.className = "ordner" + (stufe === stand.tempo ? " gewaehlt" : "");
    el.innerHTML = `
      <span class="punkt-wahl"></span>
      <span class="stimme-name"></span>
      <span class="sub"></span>
      <button class="klein-knopf" aria-label="Anhören">
        <svg viewBox="0 0 24 24"><use href="#i-lautsprecher"/></svg>
      </button>`;
    el.querySelector(".stimme-name").textContent = name;
    el.querySelector(".sub").textContent = sub;

    const waehlen = async () => {
      await api("/tempo", { method: "POST", body: JSON.stringify({ name: stufe }) });
      wahl.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
      el.classList.add("gewaehlt");
    };

    el.addEventListener("click", async () => {
      try { await waehlen(); }
      catch (err) { melde(err.message || "Das Tempo ließ sich gerade nicht wählen."); }
    });

    // Anhören wählt MIT — eine Probe in einem Tempo, das danach nicht gilt,
    // wäre nur verwirrend.
    el.querySelector("button").addEventListener("click", async (e) => {
      e.stopPropagation();
      tonEntsperren();
      const knopf = e.currentTarget;
      if (spricht && sprecherKnopf === knopf) { stille(); return; }
      try { await waehlen(); } catch { /* dann nur die Probe im alten Tempo */ }
      await sprich("In diesem Tempo lese ich dir jetzt alles vor.", knopf);
    });

    wahl.append(el);
  }
}

// Die angemeldeten Geräte, jedes mit einem Knopf zum Aussperren. Ein verlorenes
// Handy verliert damit sofort seinen Zugang — nicht erst, wenn die Anmeldung
// von selbst ausläuft.
async function ladeGeraete() {
  const liste = $("geraete-liste");
  liste.replaceChildren();

  let geraete;
  try {
    geraete = await (await api("/geraete")).json();
  } catch {
    const hinweis = document.createElement("p");
    hinweis.className = "hinweis";
    hinweis.textContent = "Geräte konnten nicht geladen werden.";
    liste.append(hinweis);
    return;
  }

  for (const g of geraete) {
    const el = document.createElement("div");
    el.className = "ordner";
    el.innerHTML = `
      <span class="geraet-name"></span>
      <button class="klein-knopf" aria-label="Gerät aussperren">
        <svg viewBox="0 0 24 24"><use href="#i-kreuz"/></svg>
      </button>`;
    el.querySelector(".geraet-name").textContent = g.name;

    el.querySelector("button").addEventListener("click", async () => {
      if (!confirm(
        `Gerät „${g.name}" aussperren? Sein Zugang erlischt sofort. `
        + `Ist das dein aktuelles Handy, wirst du abgemeldet.`
      )) return;
      try {
        await api(`/geraete/${encodeURIComponent(g.name)}`, { method: "DELETE" });
        melde(`„${g.name}" ausgesperrt.`);
        ladeGeraete();
      } catch (err) {
        melde(err.message || "Aussperren hat nicht geklappt.");
      }
    });

    liste.append(el);
  }
}

$("knopf-abmelden").addEventListener("click", async () => {
  if (!confirm("Dieses Gerät abmelden? Du musst dich danach neu anmelden.")) return;
  try {
    await api("/abmelden", { method: "POST" });
  } catch {
    // Cookie ist so oder so weg — der Neuaufbau unten fängt alles auf.
  }
  location.reload();
});

// Ein weiteres Gerät hinzufügen: Dieses (angemeldete) Gerät erzeugt einen
// Kopplungscode, den man am neuen Gerät eintippt. So kommt ein Tablet oder
// Laptop dazu, ganz ohne Server-Kommandozeile.
$("knopf-geraet-koppeln").addEventListener("click", async () => {
  const knopf = $("knopf-geraet-koppeln");
  knopf.disabled = true;
  try {
    const { code } = await (await api("/kopplung/neu", { method: "POST" })).json();
    $("koppel-code-gross").textContent = code;
    $("koppel-anzeige").hidden = false;
  } catch (err) {
    melde(err.message || "Der Code ließ sich gerade nicht erzeugen.");
  } finally {
    knopf.disabled = false;
  }
});

$("knopf-einst-zurueck").addEventListener("click", () => {
  // Nur eine laufende Stimmen-PROBE verstummen lassen — ein richtiger Vortrag
  // aus einem Chat läuft beim Verlassen der Einstellungen einfach weiter.
  if (spricht && $("ansicht-einstellungen").contains(sprecherKnopf)) stille();
  starteListe();
});

// --- Neue Sitzung ------------------------------------------------------------

let gewaehlterOrdner = null;

// Der Titel ist freiwillig: Bleibt das Feld leer, heißt die Karte wie ihr
// Ordner (V172). Das Platzhalter-Wort zeigt schon vorher, welcher Name es wird.
function zeigeNamensvorschlag() {
  const neuesProjekt = $("neu-projekt").value.trim();
  const ordner = neuesProjekt || (gewaehlterOrdner ? gewaehlterOrdner.split("/").filter(Boolean).pop() : "");
  $("neu-name").placeholder = ordner ? `Leer lassen: „${ordner}“` : "Leer lassen: wie der Ordner heißt";
}
$("neu-projekt").addEventListener("input", zeigeNamensvorschlag);

$("knopf-neu").addEventListener("click", async () => {
  stoppeListe();
  zeige("neu");
  $("neu-fehler").hidden = true;

  let ordner;
  try {
    ordner = await (await api("/dirs")).json();
  } catch {
    const feld = $("neu-fehler");
    feld.hidden = false;
    feld.textContent = "Die Ordner konnten nicht geladen werden — keine Verbindung?";
    return;
  }
  const behaelter = $("neu-ordner");
  behaelter.replaceChildren();
  gewaehlterOrdner = ordner[0] ?? null;
  $("neu-suche").value = "";
  $("neu-ordner-leer").hidden = true;

  ordner.forEach((pfad, i) => {
    const el = document.createElement("div");
    el.className = "ordner" + (i === 0 ? " gewaehlt" : "");
    el.innerHTML = `<span class="punkt-wahl"></span><span class="pfad"></span>`;
    // Der Pfad ist auf dem Handy zu lang — der letzte Teil genügt.
    el.querySelector(".pfad").textContent = pfad.replace(/^\/home\/[^/]+/, "~");
    el.addEventListener("click", () => {
      behaelter.querySelectorAll(".ordner").forEach((o) => o.classList.remove("gewaehlt"));
      el.classList.add("gewaehlt");
      gewaehlterOrdner = pfad;
      zeigeNamensvorschlag();
    });
    behaelter.append(el);
  });
  zeigeNamensvorschlag();
});

$("knopf-abbrechen").addEventListener("click", starteListe);

// Die Lupe über der Ordnerliste (V191): zeigt nur Ordner, deren Name das
// Getippte enthält. Fällt der gewählte Ordner aus der Sicht, rückt der erste
// sichtbare nach, damit „Sitzung starten“ nie einen unsichtbaren Ordner nimmt.
$("neu-suche").addEventListener("input", () => {
  const wort = $("neu-suche").value.trim().toLowerCase();
  const alle = [...$("neu-ordner").querySelectorAll(".ordner")];
  let sichtbar = [];
  alle.forEach((el) => {
    const passt = !wort || el.querySelector(".pfad").textContent.toLowerCase().includes(wort);
    el.hidden = !passt;
    if (passt) sichtbar.push(el);
  });
  $("neu-ordner-leer").hidden = sichtbar.length > 0;
  const gewaehlt = alle.find((el) => el.classList.contains("gewaehlt"));
  if ((!gewaehlt || gewaehlt.hidden) && sichtbar.length) {
    sichtbar[0].click();
  } else if (!sichtbar.length) {
    // Nichts passt: Auswahl ganz löschen, sonst nähme „Sitzung starten“
    // den verborgenen Ordner.
    alle.forEach((el) => el.classList.remove("gewaehlt"));
    gewaehlterOrdner = null;
    zeigeNamensvorschlag();
  }
});

// „Übergabe lesen“ als erster Auftrag, mit einem Tipp (V191).
$("neu-vorschlag-uebergabe").addEventListener("click", () => {
  $("neu-auftrag").value = "Übergabe lesen";
  $("neu-auftrag").focus();
});

let neueKarteLaeuft = false;   // Schutz gegen Doppeltipp auf „Sitzung starten“

$("neu-formular").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (neueKarteLaeuft) return;
  const fehler = $("neu-fehler");
  fehler.hidden = true;

  // Ein eingetipptes neues Projekt gewinnt über die Auswahl: Dann legt der
  // Server unter ~/projekte einen frischen Ordner samt Vorlage an.
  const neuesProjekt = $("neu-projekt").value.trim();
  const ordner = neuesProjekt ? `~/projekte/${neuesProjekt}` : gewaehlterOrdner;

  if (!ordner) {
    fehler.textContent = "Bitte einen Ordner wählen oder ein neues Projekt eintippen.";
    fehler.hidden = false;
    return;
  }

  const melden = $("neu-melden").checked;
  let erlaubnisFehlt = "";
  neueKarteLaeuft = true;
  const startKnopf = $("neu-formular").querySelector('button[type="submit"]');
  startKnopf.disabled = true;

  try {
    // Erst die Erlaubnis holen — danach wäre das Fenster weg, weil wir
    // schon in die Liste gesprungen sind.
    if (melden) {
      try {
        await meldenEinschalten();
      } catch (err) {
        // Kein Grund, die Sitzung deswegen platzen zu lassen.
        console.warn("Benachrichtigungen aus:", err.message);
        erlaubnisFehlt = err.message;
      }
    }

    await api("/sessions", {
      method: "POST",
      body: JSON.stringify({
        name: $("neu-name").value,
        cwd: ordner,
        first_prompt: $("neu-auftrag").value,
        pinned: $("neu-anheften").checked,
        notify_when_done: melden,
        ohne_rueckfragen: $("neu-ohne-rueckfragen").checked,
      }),
    });
    $("neu-formular").reset();
    starteListe();
    if (erlaubnisFehlt) melde(`Karte läuft, aber ohne Meldung: ${erlaubnisFehlt}`);
  } catch (err) {
    fehler.textContent = err.message;
    fehler.hidden = false;
  } finally {
    neueKarteLaeuft = false;
    startKnopf.disabled = false;
  }
});

// --- Die Bibliothek ----------------------------------------------------------
//
// Alle Skills als Karten — mit dem Namen, den du vergeben hast, deiner
// Beschreibung und einer Kategorie. Die englischen Originale bleiben, wie sie
// sind; dein Etikett liegt darüber und darf ruhig deutsch und einprägsam sein.
// Von der Startseite aus zum Ordnen, aus einer Sitzung heraus zum Einfügen.

let skills = [];
let bibFach = "Alle";
const BIB_FAV = "\u2605favoriten";   // Reiter-Kennung für die Favoriten
let bibSuche = "";              // das Suchwort aus dem Lupenfeld
let bibZiel = null;             // die Sitzung, in die "Einfügen" schreibt
let bearbeiteterSkill = null;

// V259 (Roli 22.11. „38. Ja“): Heißen mehrere Skills gleich, steht das Plugin dahinter,
// etwa „account-research (common-room)“. Ist auch das gleich, kommt die Herkunft dazu.
let _namenFuer = null, _namen = new Map();
function skillName(s) {
  const n = s.name || s.original_name;
  if (_namenFuer !== skills) {
    const zaehl = new Map(), zaehl2 = new Map();
    for (const t of skills) {
      const tn = t.name || t.original_name;
      zaehl.set(tn, (zaehl.get(tn) || 0) + 1);
      const k = tn + "\u0000" + (t.quelle || t.herkunft);
      zaehl2.set(k, (zaehl2.get(k) || 0) + 1);
    }
    _namen = new Map();
    for (const t of skills) {
      const tn = t.name || t.original_name;
      if (zaehl.get(tn) < 2) continue;
      const teil = t.quelle || t.herkunft;
      const eng = zaehl2.get(tn + "\u0000" + teil) > 1;
      _namen.set(t.id, `${tn} (${eng ? teil + ", " + t.herkunft : teil})`);
    }
    _namenFuer = skills;
  }
  return _namen.get(s.id) || n;
}
// V262: „code guard“ findet „code-guard“. Bindestriche, Unterstriche, Punkte und Schrägstriche
// zählen als Leerzeichen, jedes Wort muss vorkommen, und ohne Leerzeichen geht es auch.
// Gilt für die Bibliothek und für die Skill-Liste beim Tippen von „/“ im Eingabefeld.
const _glatt = (t) => (t || "").toLowerCase().replace(/[-_.\/]+/g, " ").replace(/\s+/g, " ").trim();
function skillTrifft(s, suche) {
  const worte = _glatt(suche).split(" ").filter(Boolean);
  if (!worte.length) return true;
  const heu = _glatt([skillName(s), s.name, s.original_name, skillText(s), s.original_beschreibung,
    s.beschreibung_de, s.beschreibung_en, s.kategorie].filter(Boolean).join(" \n "));
  return worte.every((w) => heu.includes(w)) ||
    _glatt(skillName(s)).replace(/ /g, "").includes(_glatt(suche).replace(/ /g, ""));
}

// V260 (Roli 22.11. 15:09, „39. Ja“): Beschreibungen in der Sprache der Oberfläche,
// der Knopf „Original“ zeigt den Text, wie er im Skill steht. Dein Etikett geht vor.
let bibOriginal = localStorage.getItem("relay_bib_original_v1") === "1";
const skillText = (s) => s.beschreibung ||
  (!bibOriginal && s["beschreibung_" + (window.sprache ? sprache() : "de")]) ||
  s.original_beschreibung;
function bibOriginalMalen() {
  const k = $("knopf-bib-original");
  k.setAttribute("aria-pressed", bibOriginal ? "true" : "false");
  k.classList.toggle("an", bibOriginal);
}
$("knopf-bib-original").addEventListener("click", () => {
  bibOriginal = !bibOriginal;
  try { localStorage.setItem("relay_bib_original_v1", bibOriginal ? "1" : "0"); } catch {}
  bibOriginalMalen();
  zeigeSkills();
});
bibOriginalMalen();

// Favoriten — die Skills, die du dauernd brauchst. Ihre IDs liegen im
// Gerätespeicher; in der Liste rutschen sie nach oben, damit du sie sofort hast.
const FAV_SPEICHER = "skill-favoriten";
function favoritenLesen() {
  try { return JSON.parse(localStorage.getItem(FAV_SPEICHER)) || []; }
  catch { return []; }
}
function istFavorit(id) { return favoritenLesen().includes(id); }
function favoritUmschalten(id) {
  const favs = favoritenLesen();
  const i = favs.indexOf(id);
  if (i >= 0) favs.splice(i, 1); else favs.push(id);
  try { localStorage.setItem(FAV_SPEICHER, JSON.stringify(favs)); }
  catch { /* nicht merkbar — dann eben nur für diese Sitzung */ }
}

// Zuletzt benutzt — wann welcher Skill zuletzt kopiert/eingefügt wurde. Damit
// rutscht, was du gerade oft brauchst, von selbst nach oben, ohne Stern.
const BENUTZT_SPEICHER = "skill-benutzt";
function benutztLesen() {
  try { return JSON.parse(localStorage.getItem(BENUTZT_SPEICHER)) || {}; }
  catch { return {}; }
}
function benutztMerken(id) {
  const b = benutztLesen();
  b[id] = Date.now();
  try { localStorage.setItem(BENUTZT_SPEICHER, JSON.stringify(b)); }
  catch { /* nicht merkbar — dann bleibt die Reihenfolge eben, wie sie ist */ }
}

// Ein paar Kategorien zum Anfangen — sie stehen beim Benennen gleich als
// Vorschlag bereit, damit man nicht vor einem leeren Feld sitzt und rätselt,
// was man eintippen könnte. Eigene Kategorien darf man trotzdem frei tippen.
const STANDARD_KATEGORIEN = [
  "Marketing", "Webdesign", "Entwicklung", "Recherche", "Schreiben", "Sprache",
];

// Die Fächer, die es wirklich gibt: die schon vergebenen. Nur diese werden zu
// Reitern — leere Fächer als Reiter zu zeigen, wäre nur Verwirrung.
function bibKategorien() {
  const faecher = new Set(skills.map((s) => s.kategorie).filter(Boolean));
  return [...faecher].sort((a, b) => a.localeCompare(b, "de"));
}

// Was beim Benennen zur Auswahl steht: die vergebenen plus die Vorschläge.
function kategorieVorschlaege() {
  const alle = new Set([...bibKategorien(), ...STANDARD_KATEGORIEN]);
  return [...alle].sort((a, b) => a.localeCompare(b, "de"));
}

async function oeffneBibliothek(ziel) {
  bibZiel = ziel;
  // Von der Startseite: den Fünf-Sekunden-Takt der Liste anhalten. Aus einer
  // Sitzung heraus halten wir nichts an — wir kehren gleich dorthin zurück.
  if (!ziel) stoppeListe();
  zeige("bibliothek");
  // Mit leerer Lupe starten — ein altes Suchwort von letztem Mal würde sonst
  // die halbe Bibliothek verstecken.
  bibSuche = "";
  $("bib-suchfeld").value = "";
  try {
    skills = await (await api("/skills")).json();
  } catch {
    return;   // nicht angemeldet — die Ansicht hat schon gewechselt
  }
  baueReiter();
  zeigeSkills();
  fuelleKategorien();
}

$("knopf-bibliothek").addEventListener("click", () => oeffneBibliothek(null));

// --- Befehle vom Leitstand -------------------------------------------------
//
// Zeigt der Leitstand (LEIT//PULS) diese App in seinem Reiter, will er
// manchmal etwas von ihr: Sein Server-Reiter sieht, welche Karte Speicher
// hält und lange ruht, und bietet einen Mond zum Schlafenlegen. Selbst darf
// er das nicht — angemeldet ist nur diese App hier. Also schickt er uns eine
// Nachricht (postMessage), wir tun es mit unserer Anmeldung und melden
// zurück. Angenommen wird nur, was vom eigenen Elternfenster kommt und von
// „leitstand." vor unserem eigenen Hostnamen — keine fremde Seite kann so
// Karten schlafen legen. Schlafen ist ohnehin harmlos: Aufwecken ist ein Tipp.
window.addEventListener("message", async (e) => {
  if (window.parent === window || e.source !== window.parent) return;
  if (e.origin !== `https://leitstand.${location.host}`) return;
  const d = e.data;
  // Darstellung umschalten, wenn im LEIT//PULS Hell oder Dunkel gewählt wird.
  if (d && d.tu === "farbe" && (d.wert === "hell" || d.wert === "dunkel")) {
    document.documentElement.classList.toggle("hell", d.wert === "hell");
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.content = d.wert === "hell" ? "#F5F6FA" : "#1F1E1D";
    try { sessionStorage.setItem("relay-farbe", d.wert); } catch (fehler) {}
    return;
  }
  if (!d || d.tu !== "schlafen" || typeof d.name !== "string") return;
  const antwort = { tat: "schlafen", name: d.name, ok: false };
  try {
    await api(`/sessions/${encodeURIComponent(d.name)}/schlafen`, { method: "POST" });
    antwort.ok = true;
    if (listeOffen) ladeListe();
  } catch (fehler) {
    antwort.fehler = fehler.message || "hat nicht geklappt";
  }
  e.source.postMessage(antwort, e.origin);
});

// --- Routinen: was der Server nach Zeitplan von selbst tut -----------------
//
// Der Server läuft rund um die Uhr, und mit der Zeit tut er allerhand ohne
// dich: Sicherung, Wächter, nächtliche Läufe. Bisher stand das nur in der
// crontab, vom Handy aus unsichtbar. Hier sieht man es als Liste — mit
// Zeitplan in Worten, wann es zuletzt lief und wann es wieder dran ist — und
// kann eine Routine anhalten, sofort starten oder ihr Protokoll lesen.

let routinenTakt = null;

// "heute 21:04", "morgen 7:00", sonst "Mi 26.08. 6:30".
function wannText(sek) {
  if (!sek) return "";
  const d = new Date(sek * 1000);
  const jetzt = new Date();
  const tag = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((tag(d) - tag(jetzt)) / 86400000);
  const uhr = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (diff === 0) return `heute ${uhr}`;
  if (diff === 1) return `morgen ${uhr}`;
  if (diff === -1) return `gestern ${uhr}`;
  const wt = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"][d.getDay()];
  const dm = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`;
  return `${wt} ${dm} ${uhr}`;
}

function routineKarte(r) {
  const el = document.createElement("div");
  el.className = "bib-karte routine-karte";
  if (r.pausiert) el.classList.add("pausiert");
  if (r.laeuft) el.classList.add("laeuft");

  const kopf = document.createElement("div");
  kopf.className = "bib-kopf";
  const name = document.createElement("span");
  name.className = "bib-name";
  name.textContent = r.name;
  kopf.append(name);
  if (r.projekt) {
    const projekt = document.createElement("span");
    projekt.className = "routine-projekt";
    projekt.textContent = r.projekt;
    kopf.append(projekt);
  }
  el.append(kopf);

  if (r.beschreibung) {
    const text = document.createElement("div");
    text.className = "routine-text";
    text.textContent = r.beschreibung;
    el.append(text);
  }

  const zeit = document.createElement("div");
  zeit.className = "routine-zeit";
  const stand = r.laeuft ? "läuft gerade"
    : r.pausiert ? "pausiert"
    : r.naechster ? `nächster Lauf ${wannText(r.naechster)}` : "";
  const teile = [];
  if (r.zeitplan) teile.push(r.zeitplan);
  if (r.letzter) teile.push(`zuletzt ${wannText(r.letzter)}`);
  const b = document.createElement("b");
  b.textContent = stand;
  zeit.append(b);
  if (teile.length) zeit.append(document.createTextNode((stand ? " · " : "") + teile.join(" · ")));
  el.append(zeit);

  const knoepfe = document.createElement("div");
  knoepfe.className = "routine-knoepfe";
  const knopf = (text, symbol, tun, aus = false) => {
    const k = document.createElement("button");
    k.type = "button";
    k.className = "routine-knopf";
    k.disabled = aus;
    k.innerHTML = `<svg viewBox="0 0 24 24"><use href="#${symbol}"/></svg>`;
    k.append(document.createTextNode(text));
    k.addEventListener("click", (e) => { e.stopPropagation(); tun(k); });
    knoepfe.append(k);
    return k;
  };
  if (r.quelle === "cron") {
    knopf("Jetzt", "i-abspielen", (k) => routineTun(r, "jetzt", k), r.laeuft);
    if (r.pausiert) knopf("Weiter", "i-abspielen", (k) => routineTun(r, "weiter", k));
    else knopf("Pause", "i-pause", (k) => routineTun(r, "pause", k));
  } else {
    const dienst = document.createElement("span");
    dienst.className = "hinweis";
    dienst.textContent = "Systemdienst — nur ansehen";
    knoepfe.append(dienst);
  }
  el.append(knoepfe);

  el.addEventListener("click", () => protokollZeigen(r));
  return el;
}

async function ladeRoutinen() {
  let liste;
  try {
    liste = await (await api("/routinen", taktOptionen())).json();
  } catch {
    return;
  }
  const behaelter = $("routinen-liste");
  if (!liste.length) {
    const leer = document.createElement("p");
    leer.className = "routine-leer";
    leer.textContent = "Auf diesem Server läuft noch nichts nach Zeitplan.";
    behaelter.replaceChildren(leer);
    return;
  }
  behaelter.replaceChildren(...liste.map(routineKarte));
}

// Der Takt: solange die Ansicht offen ist, alle zehn Sekunden nachsehen —
// so wandert "läuft gerade" von selbst zu "zuletzt eben". Dunkler Bildschirm:
// stillstehen, beim Aufwachen weiter (siehe visibilitychange).
function routinenTaktPlanen() {
  clearTimeout(routinenTakt);
  routinenTakt = null;
  if ($("ansicht-routinen").hidden || ruht()) return;
  routinenTakt = setTimeout(async () => {
    try { await ladeRoutinen(); } finally { routinenTaktPlanen(); }
  }, 10000);
}

async function routineTun(r, was, k) {
  k.disabled = true;
  try {
    await api(`/routinen/${encodeURIComponent(r.id)}/${was}`, { method: "POST" });
    if (was === "jetzt") melde(`${r.name} gestartet.`);
    else if (was === "pause") melde(`${r.name} pausiert — läuft nicht mehr von selbst.`);
    else melde(`${r.name} läuft wieder nach Plan.`);
  } catch (e) {
    alert(e.message || "Das hat nicht geklappt.");
  }
  await ladeRoutinen();
}

async function protokollZeigen(r) {
  $("protokoll-titel").textContent = r.name;
  $("protokoll-quelle").textContent = "";
  $("protokoll-text").textContent = "Lade …";
  $("protokoll-blatt").hidden = false;
  try {
    const p = await (await api(`/routinen/${encodeURIComponent(r.id)}/protokoll`)).json();
    $("protokoll-quelle").textContent = p.quelle || "";
    $("protokoll-text").textContent = p.text
      || (r.quelle === "timer"
          ? "Dieser Dienst schreibt sein Protokoll ins System-Journal; von hier aus ist es nicht lesbar."
          : "Noch kein Protokoll — die Routine hat bisher nichts geschrieben.");
    const pre = $("protokoll-text");
    pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    $("protokoll-text").textContent = e.message || "Protokoll ließ sich nicht laden.";
  }
}

function protokollBlattZu() { $("protokoll-blatt").hidden = true; }
$("protokoll-schatten").addEventListener("click", protokollBlattZu);
$("protokoll-schliessen").addEventListener("click", protokollBlattZu);

$("knopf-routinen").addEventListener("click", async () => {
  stoppeListe();
  zeige("routinen");
  $("routinen-liste").replaceChildren();
  await ladeRoutinen();
  routinenTaktPlanen();
});

$("knopf-routinen-zurueck").addEventListener("click", () => {
  clearTimeout(routinenTakt);
  routinenTakt = null;
  protokollBlattZu();
  starteListe();
});

// Der Brain-Knopf: ein Tipp holt den festen Ansprechpartner — egal ob er läuft,
// schläft, abgestürzt oder (auf einem frischen Server) noch gar nicht da ist.
// Der Server nimmt/weckt/erzeugt ihn; hier öffnen wir ihn dann.
async function oeffneBrain() {
  const knopf = $("knopf-brain");
  knopf.disabled = true;
  try {
    melde("Ich öffne deinen Brain …");
    const { name, neu } = await (await api("/brain", { method: "POST" })).json();
    const sitzungen = await (await api("/sessions")).json();
    const brain = sitzungen.find((s) => s.name === name);
    if (brain) oeffneSitzung(brain);
    if (neu) melde("Dein Brain ist da — er begrüßt dich gleich.");
  } catch (err) {
    melde(err.message || "Der Brain ließ sich gerade nicht öffnen.");
  } finally {
    knopf.disabled = false;
  }
}
$("knopf-brain").addEventListener("click", oeffneBrain);
$("kachel-skill").addEventListener("click", () => {
  anhangBlattZu();
  oeffneBibliothek(aktuelleSitzung);
});

// Die Lupe: tippt man, wird sofort gefiltert.
$("bib-suchfeld").addEventListener("input", (e) => {
  bibSuche = e.target.value;
  zeigeSkills();
});

$("knopf-bib-zurueck").addEventListener("click", () => {
  const zurueckZurSitzung = Boolean(bibZiel);
  bibZiel = null;
  if (zurueckZurSitzung) zeige("sitzung");
  else starteListe();
});

function baueReiter() {
  const leiste = $("bib-reiter");
  // V262: Favoriten haben einen eigenen Reiter (nur wenn es welche gibt).
  const faecher = ["Alle", ...(favoritenLesen().length ? [BIB_FAV] : []), ...bibKategorien()];
  // Ein gewähltes Fach, das es nicht mehr gibt, fällt auf "Alle" zurück.
  if (!faecher.includes(bibFach)) bibFach = "Alle";

  leiste.replaceChildren(
    ...faecher.map((fach) => {
      const knopf = document.createElement("button");
      knopf.type = "button";
      knopf.className = "reiter" + (fach === bibFach ? " an" : "");
      knopf.textContent = fach === BIB_FAV ? "★ Favoriten" : fach;
      knopf.addEventListener("click", () => {
        bibFach = fach;
        baueReiter();
        zeigeSkills();
      });
      return knopf;
    })
  );
}

function zeigeSkills() {
  const liste = $("bib-liste");
  const favMenge = new Set(favoritenLesen());
  let sichtbar = bibFach === "Alle"
    ? skills
    : bibFach === BIB_FAV
      ? skills.filter((s) => favMenge.has(s.id))
      : skills.filter((s) => s.kategorie === bibFach);

  // Das Suchwort filtert über Name UND Beschreibung — so findet man einen Skill
  // auch, wenn man nur weiß, wofür er gut war, nicht mehr, wie er heißt.
  const suche = bibSuche.trim().toLowerCase();
  if (suche) {
    sichtbar = sichtbar.filter((s) => skillTrifft(s, suche));
  }

  if (sichtbar.length === 0) {
    const leer = document.createElement("p");
    leer.className = "leer";
    leer.textContent = suche
      ? `Nichts gefunden zu „${bibSuche.trim()}".`
      : skills.length === 0
        ? "Keine Skills gefunden."
        : "In diesem Fach ist noch nichts.";
    liste.replaceChildren(leer);
    return;
  }

  // Reihenfolge: erst Favoriten, dann zuletzt Benutztes (neuestes oben), dann
  // der Rest in der Grundsortierung (alphabetisch vom Server — stabil erhalten).
  const favs = new Set(favoritenLesen());
  const benutzt = benutztLesen();
  const rang = (s) => (bibFach === BIB_FAV && favs.has(s.id) ? 0 : benutzt[s.id] ? 1 : 2);
  sichtbar = [...sichtbar].sort((a, b) => {
    const ra = rang(a), rb = rang(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return (benutzt[b.id] || 0) - (benutzt[a.id] || 0);  // Benutzte: neueste zuerst
    return 0;                                                          // Favoriten & Ungenutzte: Reihenfolge lassen
  });

  liste.replaceChildren(...sichtbar.map(skillKarte));
}

function skillKarte(s) {
  const el = document.createElement("div");
  el.className = "bib-karte";
  // Namen und Texte kommen aus SKILL.md und von dir — nie über innerHTML,
  // damit daraus kein Schadcode in die Seite gerät. Nur das Gerüst ist fest.
  el.innerHTML = `
    <div class="bib-kopf">
      <span class="bib-name"></span>
      ${s.kategorie ? '<span class="bib-fach"></span>' : ""}
      <button class="bib-stern" aria-label="Als Favorit merken"></button>
    </div>
    <div class="bib-desc"></div>
    <div class="bib-fuss">
      <span class="bib-herkunft"></span>
      <span class="fueller"></span>
      <button class="klein-knopf bib-kopie" aria-label="Befehl kopieren">
        <svg viewBox="0 0 24 24"><use href="#i-kopieren"/></svg>
      </button>
      ${bibZiel ? `<button class="klein-knopf bib-einfuegen" aria-label="In die Sitzung einfügen">
        <svg viewBox="0 0 24 24"><use href="#i-senden"/></svg>
      </button>` : ""}
    </div>`;

  el.querySelector(".bib-name").textContent = skillName(s);
  if (s.kategorie) el.querySelector(".bib-fach").textContent = s.kategorie;
  el.querySelector(".bib-desc").textContent = skillText(s) || "—";
  el.querySelector(".bib-herkunft").textContent = s.herkunft;

  // Der Stern: Favorit an/aus. Zeigt gefüllt/leer und färbt sich, wenn an.
  const stern = el.querySelector(".bib-stern");
  const sternMalen = () => {
    const an = istFavorit(s.id);
    stern.textContent = an ? "★" : "☆";
    stern.classList.toggle("an", an);
  };
  sternMalen();
  stern.addEventListener("click", (e) => {
    e.stopPropagation();          // nicht gleichzeitig das Benennen-Blatt öffnen
    favoritUmschalten(s.id);
    baueReiter();                 // der Favoriten-Reiter kommt und geht mit dem letzten Stern
    zeigeSkills();                // neu zeichnen — Favoriten rutschen nach oben
  });

  // Ein Tipp auf die Karte: benennen.
  el.addEventListener("click", () => skillBearbeiten(s));

  el.querySelector(".bib-kopie").addEventListener("click", (e) => {
    e.stopPropagation();   // sonst öffnet sich gleichzeitig das Benennen-Blatt
    skillKopieren(s, e.currentTarget);
  });

  const einf = el.querySelector(".bib-einfuegen");
  if (einf) {
    einf.addEventListener("click", (e) => {
      e.stopPropagation();
      skillEinfuegen(s);
    });
  }

  return el;
}

async function skillKopieren(s, knopf) {
  try {
    await navigator.clipboard.writeText(s.befehl);
    benutztMerken(s.id);
    knopf.classList.add("getan");
    knopf.querySelector("use").setAttribute("href", "#i-haken");
    setTimeout(() => {
      knopf.classList.remove("getan");
      knopf.querySelector("use").setAttribute("href", "#i-kopieren");
    }, 1600);
  } catch {
    melde("Kopieren hat nicht geklappt.");
  }
}

function skillEinfuegen(s) {
  if (!bibZiel) return;
  benutztMerken(s.id);
  // Nicht sofort abschicken: Der Befehl landet im Eingabefeld, damit du noch
  // etwas dahinter schreiben kannst — die meisten Skills nehmen ja einen Auftrag.
  const feld = $("eingabe");
  const vorher = feld.value.trim();
  feld.value = (vorher ? vorher + " " : "") + s.befehl + " ";
  bibZiel = null;
  zeige("sitzung");
  feldAnpassen();
  feld.focus();
  melde(`${skillName(s)} eingefügt`);
}

// --- Einen Skill benennen ---
//
// Dein Name, deine Beschreibung, deine Kategorie — im Blatt von unten. Das
// Original bleibt unberührt; alles wieder leeren nimmt dein Etikett ab.

function skillBearbeiten(s) {
  bearbeiteterSkill = s;
  $("skill-original").textContent =
    `Original: ${s.original_name} · ${s.herkunft} · ${s.befehl}`;
  $("skill-name").value = s.name;
  $("skill-name").placeholder = s.original_name;
  $("skill-beschreibung").value = s.beschreibung;
  $("skill-beschreibung").placeholder = (s.original_beschreibung || "").slice(0, 140);
  $("skill-kategorie").value = s.kategorie;
  fuelleKategorien();
  $("skill-blatt").hidden = false;
}

function skillBlattZu() {
  $("skill-blatt").hidden = true;
  bearbeiteterSkill = null;
}

$("skill-schatten").addEventListener("click", skillBlattZu);
$("skill-schliessen").addEventListener("click", skillBlattZu);

$("skill-speichern").addEventListener("click", async () => {
  if (!bearbeiteterSkill) return;
  try {
    await api("/skills", {
      method: "PATCH",
      body: JSON.stringify({
        id: bearbeiteterSkill.id,
        name: $("skill-name").value,
        beschreibung: $("skill-beschreibung").value,
        kategorie: $("skill-kategorie").value,
      }),
    });
    skillBlattZu();
    // Frisch holen: Name, Fach und damit die Reiter können sich geändert haben.
    skills = await (await api("/skills")).json();
    baueReiter();
    zeigeSkills();
    fuelleKategorien();
    melde("Gespeichert");
  } catch (err) {
    melde(err.message);
  }
});

function fuelleKategorien() {
  $("bib-kategorien").replaceChildren(
    ...kategorieVorschlaege().map((k) => {
      const o = document.createElement("option");
      o.value = k;
      return o;
    })
  );
}

// --- Einen neuen Skill anlegen ---
//
// Zwei Wege ins selbe Blatt: diktieren/tippen, was der Skill tun soll — oder
// eine fertige SKILL.md bzw. ein .zip hochladen. Danach steht der neue Skill
// gleich im Benennen-Blatt offen, damit du Kategorie und Namen setzen kannst.

function neuskillBlattZu() {
  $("neuskill-blatt").hidden = true;
}

function neuskillFehler(text) {
  const p = $("neuskill-fehler");
  p.textContent = text;
  p.hidden = false;
}

$("knopf-neuskill").addEventListener("click", () => {
  $("neuskill-name").value = "";
  $("neuskill-beschreibung").value = "";
  $("neuskill-anleitung").value = "";
  $("neuskill-fehler").hidden = true;
  $("neuskill-blatt").hidden = false;
});

$("neuskill-schatten").addEventListener("click", neuskillBlattZu);
$("neuskill-schliessen").addEventListener("click", neuskillBlattZu);

async function nachAnlegen(id) {
  neuskillBlattZu();
  try {
    skills = await (await api("/skills")).json();
  } catch {
    // Der Skill liegt schon auf dem Server; nur die Liste kam nicht neu.
    melde("Skill angelegt. Die Liste ließ sich gerade nicht neu laden, bitte die Bibliothek noch einmal öffnen.");
    return;
  }
  baueReiter();
  zeigeSkills();
  fuelleKategorien();
  // Den frisch angelegten gleich zum Benennen öffnen — besonders bei einer
  // hochgeladenen Datei, deren Name noch englisch ist.
  const neu = skills.find((s) => s.id === id);
  if (neu) skillBearbeiten(neu);
  melde("Skill angelegt");
}

$("neuskill-anlegen").addEventListener("click", async () => {
  const name = $("neuskill-name").value.trim();
  if (!name) {
    neuskillFehler("Gib dem Skill einen Namen.");
    return;
  }
  try {
    const { id } = await (await api("/skills/neu", {
      method: "POST",
      body: JSON.stringify({
        name,
        beschreibung: $("neuskill-beschreibung").value,
        anleitung: $("neuskill-anleitung").value,
      }),
    })).json();
    await nachAnlegen(id);
  } catch (err) {
    neuskillFehler(err.message);
  }
});

$("neuskill-datei-knopf").addEventListener("click", () => $("neuskill-datei").click());

$("neuskill-datei").addEventListener("change", async (e) => {
  const datei = e.target.files?.[0];
  e.target.value = "";               // damit dieselbe Datei nochmal ginge
  if (!datei) return;

  try {
    const paket = new FormData();
    paket.append("datei", datei);
    paket.append("name", $("neuskill-name").value.trim());

    // Roher fetch, kein api(): Bei einem Datei-Paket darf man den Content-Type
    // nicht selbst setzen, sonst kommt es zerrissen an.
    const antwort = await fetch("/api/skills/hochladen", { method: "POST", body: paket });
    if (!antwort.ok) {
      const koerper = await antwort.json().catch(() => ({}));
      throw new Error(koerper.detail || "Das Hochladen hat nicht geklappt.");
    }
    const { id } = await antwort.json();
    await nachAnlegen(id);
  } catch (err) {
    neuskillFehler(err.message);
  }
});

// --- Los geht's --------------------------------------------------------------

window.addEventListener("resize", () => {
  if (!fit || $("ansicht-sitzung").hidden) return;
  fit.fit();
  if (steckdose?.readyState === WebSocket.OPEN) steckdose.send(`\x00resize:${term.cols}:${term.rows}`);
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

// Beim Start: Sind wir noch angemeldet? Wenn nicht, einmal mit dem
// Geräteschlüssel anmelden. Klappt auch das nicht, ist dieses Gerät noch nicht
// freigeschaltet — dann zeigen wir seinen öffentlichen Schlüssel.
// "Kein Netz" ist etwas anderes als "nicht angemeldet": fetch wirft bei
// Netzwerkproblemen einen TypeError, unser api() dagegen bei 401 einen normalen
// Error mit Text. Nur so lässt sich ein Gerät im Funkloch von einem wirklich
// abgemeldeten unterscheiden.
function istNetzfehler(err) {
  return err instanceof TypeError;
}

function zeigeNetzHinweis() {
  zeige("anmeldung");
  const feld = $("anmelde-fehler");
  feld.hidden = false;
  feld.textContent = "Keine Verbindung zum Server — ich bin wieder da, sobald Netz da ist.";
  // Sobald das Netz zurück ist, von selbst neu versuchen (nur einmal binden).
  window.addEventListener("online", () => start(), { once: true });
}

// Zwei Wege, wie das Handy die App mit einem Auftrag im Gepäck öffnet — beide
// erst NACH der Anmeldung auswerten, sonst öffnete sich das Blatt hinter dem
// Anmelde-Bildschirm, unsichtbar und ohne Wirkung. Beide räumen ihre Adresse
// danach weg, sonst öffnet ein bloßes Neuladen sie ein zweites Mal.

// Kurzbefehl vom Homescreen: langer Druck aufs Icon, siehe "shortcuts" im
// Manifest, kommt als "?neu=1" herein.
function kurzbefehlAusfuehren() {
  const params = new URLSearchParams(location.search);
  if (params.get("neu") !== "1") return;
  history.replaceState(null, "", location.pathname);
  $("knopf-neu").click();
}

// --- Teilen aus einer anderen App --------------------------------------------
//
// Man liest etwas im Browser, schreibt anderswo eine Datei — und will es hier
// weiterverarbeiten. Über "share_target" im Manifest steht die App im
// Teilen-Menü von Android, zwischen Nachrichten und Mail.
//
// Android schickt das Geteilte allerdings nicht als Adresszeile, sondern als
// echtes Formular mit Dateien daran. Eine Seite kann so etwas nicht annehmen;
// das macht der Service Worker, der es kurz beiseitelegt (siehe sw.js). Hier
// holen wir es wieder hervor und stellen die eine Frage, die die App nicht
// raten kann: in welche Sitzung damit? Danach steht der Text im Eingabefeld und
// die Datei als Anhang bereit — abgeschickt wird nichts von selbst.
const TEILEN_LAGER = "geteiltes";

let geteiltesGut = null;      // wartet darauf, in eine Sitzung zu wandern

async function geteiltesHolen() {
  // Der alte Weg über die Adresszeile bleibt: Wer nur Text teilt, kommt auch
  // ohne Service Worker hier an — und beim allerersten Mal nach dem Einrichten
  // steht der noch gar nicht.
  const params = new URLSearchParams(location.search);
  let texte = ["titel", "text", "url"]
    .map((n) => params.get(n)?.trim())
    .filter(Boolean);
  const dateien = [];

  if ("caches" in window) {
    try {
      const lager = await caches.open(TEILEN_LAGER);
      const textAntwort = await lager.match("/geteilt/texte");
      if (textAntwort) texte = texte.concat(await textAntwort.json());
      const listeAntwort = await lager.match("/geteilt/dateien");
      if (listeAntwort) {
        for (const eintrag of await listeAntwort.json()) {
          const antwort = await lager.match(eintrag.schluessel);
          if (!antwort) continue;
          const blob = await antwort.blob();
          dateien.push(new File([blob], eintrag.name, {
            type: eintrag.typ || blob.type,
          }));
        }
      }
      // Einmal geholt ist geholt — sonst hinge dieselbe Datei beim nächsten
      // Öffnen der App nochmal an.
      await caches.delete(TEILEN_LAGER);
    } catch { /* dann eben nur, was in der Adresszeile stand */ }
  }
  return { text: texte.join("\n\n"), dateien };
}

async function teilenAusfuehren() {
  if (location.pathname !== "/teilen") return;
  const gut = await geteiltesHolen();
  history.replaceState(null, "", "/");
  if (!gut.text && !gut.dateien.length) return;
  geteiltesGut = gut;
  await teilenBlattAuf();
}

async function teilenBlattAuf() {
  const { text, dateien } = geteiltesGut;
  const teile = [];
  if (dateien.length === 1) teile.push(dateien[0].name);
  else if (dateien.length) teile.push(`${dateien.length} Dateien`);
  if (text) teile.push("Text");
  $("teilen-was").textContent = `${teile.join(" und ")} — wohin damit?`;

  // Eine Sitzung, die es noch nicht gibt, kann keinen Anhang annehmen: Beim
  // Anlegen gibt es nur das Auftragsfeld. Also steht der Weg „neue Sitzung" nur
  // offen, wenn reiner Text geteilt wurde — lieber ein Knopf weniger als einer,
  // der die Datei stillschweigend verschluckt.
  $("teilen-neu").hidden = dateien.length > 0;

  const liste = $("teilen-liste");
  liste.replaceChildren();
  let sitzungen = [];
  try {
    sitzungen = await (await api("/sessions")).json();
  } catch { /* nicht angemeldet — dann bleibt die Liste eben leer */ }

  // Schlafende Sitzungen können keinen Anhang annehmen — ihr Terminal ist ja
  // beendet. Standen sie trotzdem im Blatt, endete die Wahl mit „Diese Sitzung
  // gibt es nicht", und das geteilte Bild war verloren. Bei reinem Text ist
  // das Wecken egal — der landet nur im Eingabefeld.
  if (dateien.length) sitzungen = sitzungen.filter((s) => s.state !== "sleeping");

  for (const s of sitzungen) {
    const knopf = document.createElement("button");
    knopf.type = "button";
    knopf.className = "blatt-zeile";
    const text = document.createElement("span");
    text.className = "blatt-zeile-text";
    const titel = document.createElement("span");
    titel.className = "blatt-zeile-titel";
    titel.textContent = benannt(s);
    text.append(titel);
    knopf.append(text);
    knopf.addEventListener("click", () => teilenIn(s));
    liste.append(knopf);
  }

  if (!sitzungen.length && dateien.length) {
    const leer = document.createElement("p");
    leer.className = "hinweis";
    leer.textContent = "Noch keine Sitzung da, an die sich etwas hängen ließe.";
    liste.append(leer);
  }
  $("teilen-blatt").hidden = false;
}

function teilenBlattZu() {
  $("teilen-blatt").hidden = true;
  geteiltesGut = null;      // verworfen ist verworfen
}

async function teilenIn(sitzung) {
  const gut = geteiltesGut;
  geteiltesGut = null;
  $("teilen-blatt").hidden = true;
  if (!gut) return;

  // Erst die Sitzung, dann der Anhang: oeffneSitzung räumt die Anhänge weg,
  // weil sie zu der Sitzung gehören, aus der sie kamen.
  oeffneSitzung(sitzung);
  if (gut.text) {
    $("eingabe").value = gut.text;
    feldAnpassen();
  }

  // Fotos und Dokumente nimmt der Server an verschiedenen Stellen entgegen.
  const bilder = gut.dateien.filter((d) => (d.type || "").startsWith("image/"));
  const papiere = gut.dateien.filter((d) => !(d.type || "").startsWith("image/"));
  if (bilder.length) await anhaengeHochladen(bilder, "bild", "bild", $("knopf-anhang"));
  if (papiere.length) await anhaengeHochladen(papiere, "datei", "datei", $("knopf-anhang"));
}

$("teilen-schatten").addEventListener("click", teilenBlattZu);
$("teilen-schliessen").addEventListener("click", teilenBlattZu);
$("teilen-neu").addEventListener("click", () => {
  const gut = geteiltesGut;
  geteiltesGut = null;
  $("teilen-blatt").hidden = true;
  $("knopf-neu").click();
  if (gut?.text) $("neu-auftrag").value = gut.text;
});

function nachAnmeldung(sitzungen) {
  starteListe();
  befehleVomServerHolen();     // die Leiste auf allen Geräten gleich
  // Stand die App vorher in einer Karte, geht sie dort wieder auf — bevor ein
  // Kurzbefehl oder Geteiltes womöglich etwas anderes aufmachen.
  sitzungWiederOeffnen(sitzungen).then(() => {
    kurzbefehlAusfuehren();
    teilenAusfuehren();
  });
}

async function start() {
  zeige("anmeldung");
  $("anmelde-fehler").hidden = true;

  // Schon angemeldet?
  try {
    const sitzungen = await (await api("/sessions")).json();
    nachAnmeldung(sitzungen);
    return;
  } catch (err) {
    if (istNetzfehler(err)) { zeigeNetzHinweis(); return; }
    // sonst 401 — unten mit dem Geräteschlüssel anmelden
  }

  try {
    await anmelden();
    nachAnmeldung();
  } catch (err) {
    if (istNetzfehler(err)) { zeigeNetzHinweis(); return; }
    // Wirklich nicht freigeschaltet: den öffentlichen Schlüssel zeigen. Auch
    // das kann scheitern (z.B. blockierte IndexedDB im strengen Privatmodus) —
    // dann wenigstens eine verständliche Meldung statt einer toten Seite.
    try {
      await zeigeSchluessel();
    } catch {
      const feld = $("anmelde-fehler");
      feld.hidden = false;
      feld.textContent = "Dieses Gerät kann sich hier keinen Schlüssel anlegen "
        + "(Browser-Einstellungen prüfen: privater Modus oder blockierte Website-Daten).";
    }
  }
}

// --- Spotlight-Tour ------------------------------------------------------------
//
// Die geführte Einführung nach dem spotlight-tour-Skill: eine dunkle Abdeckung
// mit einem hellen Loch über dem gerade erklärten Element, daneben ein kurzes
// Erklär-Fenster. Zwei Kapitel, jedes startet EINMAL von selbst: die Übersicht
// direkt nach dem ersten Verbinden, das Gespräch beim ersten Öffnen einer
// Sitzung. Neustart jederzeit über die Einstellungen. Schritte, deren Ziel
// gerade nicht auf dem Bildschirm ist, werden übersprungen — der Bildschirm
// entscheidet, nicht die Liste.
const TOUR_FLAGS = { liste: "relay_tour_liste_v1", sitzung: "relay_tour_sitzung_v1" };

function tourSchritte(ansicht) {
  if (ansicht === "liste") return [
    { kapitel: "Erste Schritte", titel: "Schön, dass du da bist",
      text: "Das hier ist die Fernbedienung für deinen eigenen Claude-Server. " +
            "Jede Karte auf dieser Seite ist ein Gespräch — und alles läuft " +
            "auf deinem Server, nicht bei einem fremden Anbieter." },
    { kapitel: "Erste Schritte", sel: '[data-tour="brain"]', titel: "Dein Brain",
      text: "Der Brain ist dein erster Ansprechpartner: Er kennt alle deine " +
            "Vorhaben und behält den Überblick. Ein Tipp genügt — er wird " +
            "geöffnet, geweckt oder beim ersten Mal frisch angelegt." },
    { kapitel: "Erste Schritte", sel: '[data-tour="routinen"]', titel: "Die Routinen",
      text: "Die Uhr zeigt, was dein Server nach Zeitplan von selbst erledigt — " +
            "Sicherung, Wächter, nächtliche Läufe. Du siehst, wann etwas " +
            "zuletzt lief und wann es wieder dran ist, kannst es anhalten, " +
            "sofort starten oder sein Protokoll lesen." },
    { kapitel: "Erste Schritte", sel: '[data-tour="neue-sitzung"]', titel: "Ein Gespräch beginnen",
      text: "Mit <b>Neue Sitzung</b> startest du ein Gespräch für ein Vorhaben — " +
            "du wählst nur den Ordner (die Lupe hilft bei vielen). Neue Karten " +
            "starten sparsam mit Sonnet und fragen nicht nach; beides stellst du " +
            "vor dem Start oder später im Modell-Blatt um. Beim allerersten Mal " +
            "führt dich die App durch die Claude-Anmeldung; du brauchst dafür ein " +
            "eigenes Claude-Konto." },
    { kapitel: "Erste Schritte", sel: '[data-tour="einstellungen"]', titel: "Die Einstellungen",
      text: "Hier wählst du die Vorlese-Stimme, verwaltest deine Geräte und " +
            "findest die Erklärung aller Symbole. Auch diese Einführung " +
            "kannst du dort jederzeit noch einmal ansehen." },
  ];
  if (ansicht === "sitzung") return [
    { kapitel: "Dein erstes Gespräch", sel: '[data-tour="eingabe"]', titel: "Hier schreibst du",
      text: "Schreib Claude einfach, was du willst — ganze Sätze, kein " +
            "Fachchinesisch nötig. Der Pfeil rechts schickt es ab." },
    { kapitel: "Dein erstes Gespräch", sel: '[data-tour="diktat"]', titel: "Oder sprich einfach",
      text: "Mikrofon antippen, reden, nochmal antippen — fertig. Diktieren " +
            "ist der schnellste Weg. Am besten klappt es auf Android mit Chrome." },
    { kapitel: "Dein erstes Gespräch", sel: '[data-tour="schnellbefehle"]', titel: "Schnellbefehle",
      text: "Fertige Sätze für einen Tipp, zum Beispiel <b>Los geht's</b> oder " +
            "<b>Weiter</b>. Kurzer Tipp sendet sofort, langer Druck legt den " +
            "Satz erst ins Eingabefeld. Über den Zauberstab legst du eigene an und ziehst sie in deine Reihenfolge." },
    { kapitel: "Dein erstes Gespräch", sel: '[data-tour="vorlesen"]', titel: "Vorlesen lassen",
      text: "Der Lautsprecher liest dir Claudes Antwort vor — einmal antippen " +
            "reicht, es liest weiter, während Claude noch schreibt. Die Stimme " +
            "wählst du in den Einstellungen." },
    { kapitel: "Dein erstes Gespräch", titel: "Im Verlauf suchen",
      text: "Hinter den drei Punkten liegt „Im Verlauf suchen“: Das sucht ein Wort " +
            "im bisherigen Gespräch — direkt auf dem Handy, ohne Claude zu fragen. " +
            "Treffer werden hervorgehoben, mit den Pfeilen springst du von einem zum nächsten." },
    { kapitel: "Dein erstes Gespräch", sel: '[data-tour="linkliste"]', titel: "Gesammelte Links",
      text: "Das Ketten-Symbol oben sammelt jeden Link, den Claude in diesem " +
            "Gespräch nennt, der neueste zuerst. Hinter den drei Punkten stehen " +
            "außerdem Stand sichern, Anheften und die Benachrichtigung." },
    { kapitel: "Dein erstes Gespräch", titel: "Und wenn Claude fragt?",
      text: "Manchmal stellt Claude eine Rückfrage — die App zeigt sie dir als " +
            "Knöpfe, du tippst die Antwort einfach an. Beim allerersten " +
            "Gespräch kommt so auch die Claude-Anmeldung: Link antippen, " +
            "anmelden, zurück. Viel Freude!" },
  ];
  return [];
}

let tourAktiv = null;    // { schritte, i, ansicht } — oder null, wenn keine läuft

function tourGesehen(ansicht) {
  try { return localStorage.getItem(TOUR_FLAGS[ansicht]) === "1"; }
  catch { return true; }        // gesperrter Speicher: lieber nie aufdrängen
}

function tourMerken(ansicht) {
  try { localStorage.setItem(TOUR_FLAGS[ansicht], "1"); } catch {}
}

function tourVielleichtStarten(name) {
  if (!(name in TOUR_FLAGS) || tourGesehen(name) || tourAktiv) return;
  // Der Ansicht kurz Zeit geben, sich aufzubauen (Inhalte laden, Umbrüche).
  setTimeout(() => {
    if (!$(`ansicht-${name}`).hidden && !tourAktiv) tourStarten(name);
  }, 700);
}

function tourStarten(ansicht) {
  const schritte = tourSchritte(ansicht).filter((s) => {
    if (!s.sel) return true;
    const el = document.querySelector(s.sel);
    return el && el.offsetParent !== null;      // fehlt oder unsichtbar → überspringen
  });
  if (!schritte.length) { tourMerken(ansicht); return; }
  tourAktiv = { schritte, i: 0, ansicht };
  $("tour-overlay").hidden = false;
  tourZeigen();
}

function tourZeigen() {
  if (!tourAktiv) return;
  const s = tourAktiv.schritte[tourAktiv.i];
  $("tour-kapitel").textContent = s.kapitel;
  $("tour-titel").textContent = s.titel;
  // Feste, eigene Texte (fett markierte Knopfnamen) — keine Nutzerdaten.
  $("tour-text").innerHTML = s.text;
  $("tour-zaehler").textContent = `${tourAktiv.i + 1} von ${tourAktiv.schritte.length}`;
  $("tour-weiter").textContent =
    tourAktiv.i === tourAktiv.schritte.length - 1 ? "Fertig" : "Weiter";

  const el = s.sel ? document.querySelector(s.sel) : null;
  if (el) el.scrollIntoView({ block: "center" });
  tourMessen();
  // Nach Scroll- und Umbau-Momenten nachmessen (Skill-Regel: 1–2× verzögert).
  setTimeout(tourMessen, 80);
  setTimeout(tourMessen, 260);
}

function tourMessen() {
  if (!tourAktiv) return;
  const s = tourAktiv.schritte[tourAktiv.i];
  const loch = $("tour-loch");
  const fenster = $("tour-fenster");
  const el = s.sel ? document.querySelector(s.sel) : null;
  const rand = 10;

  let r = null;
  if (el && el.offsetParent !== null) {
    r = el.getBoundingClientRect();
    const luft = 6;
    loch.style.top = `${r.top - luft}px`;
    loch.style.left = `${r.left - luft}px`;
    loch.style.width = `${r.width + 2 * luft}px`;
    loch.style.height = `${r.height + 2 * luft}px`;
  } else {
    // Willkommens-Schritt ohne Ziel: Loch zusammenziehen, alles abdunkeln.
    loch.style.top = "50%";
    loch.style.left = "50%";
    loch.style.width = "0px";
    loch.style.height = "0px";
  }

  // Das Fenster unter das Ziel, sonst darüber — und IMMER hart in den
  // Bildschirm geklemmt. Die echte Höhe messen, nie schätzen: Mit einer
  // Schätzung ragt es bei langen Schritten unten raus und der Weiter-Knopf
  // ist nicht mehr erreichbar (Stolperfalle 1 aus dem Skill).
  const h = fenster.offsetHeight;
  const b = fenster.offsetWidth;
  let top, left;
  if (r) {
    top = r.bottom + 14;
    if (top + h > innerHeight - rand) top = r.top - h - 14;
    left = Math.min(Math.max(rand, r.left), innerWidth - b - rand);
  } else {
    top = (innerHeight - h) / 2;
    left = (innerWidth - b) / 2;
  }
  top = Math.max(rand, Math.min(top, innerHeight - h - rand));
  fenster.style.top = `${top}px`;
  fenster.style.left = `${left}px`;
}

function tourEnde() {
  if (!tourAktiv) return;
  tourMerken(tourAktiv.ansicht);
  tourAktiv = null;
  $("tour-overlay").hidden = true;
}

$("tour-weiter").addEventListener("click", () => {
  if (!tourAktiv) return;
  if (tourAktiv.i >= tourAktiv.schritte.length - 1) { tourEnde(); return; }
  tourAktiv.i += 1;
  tourZeigen();
});
$("tour-zu").addEventListener("click", tourEnde);
addEventListener("resize", tourMessen);
addEventListener("scroll", tourMessen, true);

// Einstellungen → „Die Einführung noch einmal ansehen": beide Kapitel neu
// scharf machen und dort anfangen, wo die Tour beginnt — in der Übersicht.
// Das Sitzungs-Kapitel kommt dann beim nächsten Öffnen eines Gesprächs.
$("knopf-tour").addEventListener("click", () => {
  try {
    localStorage.removeItem(TOUR_FLAGS.liste);
    localStorage.removeItem(TOUR_FLAGS.sitzung);
  } catch {}
  zeige("liste");
});

// --- Wisch-Aktualisieren ------------------------------------------------------
//
// Von oben nach unten ziehen lädt die Seite neu — statt die App zu schließen
// und neu zu öffnen, wenn mal etwas klemmt. Greift nur, wenn über dem Finger
// nichts heruntergescrollt ist und kein Blatt offen liegt; sonst käme das
// normale Hochscrollen im Verlauf in die Quere. Ausgenommen sind das rohe
// Terminal (dort scrollt xterm selbst, außerhalb unserer Sicht) und die
// Eingabezeile (ein versehentliches Neuladen würde getippten Text wegwerfen).
(() => {
  const hinweis = $("zieh-hinweis");
  const ANLAUF = 12;    // so viel Fingerweg zählt noch als Wackeln, nicht als Ziehen
  const SCHWELLE = 70;  // so weit muss der Kreis herunter, dann gilt "bereit"
  const MAX = 90;       // weiter fährt er nicht mit
  let startY = 0, startX = 0, zieht = false, geeignet = false;

  // Ist zwischen dem Finger und der Seite irgendetwas heruntergescrollt?
  // Dann gehört das Ziehen dem Scrollen, nicht dem Neuladen.
  function obenAngekommen(el) {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.scrollTop > 0) return false;
    }
    return true;
  }

  function aufraeumen() {
    hinweis.hidden = true;
    hinweis.style.transform = "";
    hinweis.classList.remove("bereit");
  }

  // Am Rechner (Breitbild) ist die Lesespalte schmal zentriert — die Raender
  // links und rechts gehoeren keinem Roll-Container. Wer mit der Maus dort
  // steht und rollt, bewegt nichts (aufgefallen 25.08. im LEIT//PULS).
  // Darum: Rad-Rollen ueber "totem" Grund an den Verlauf weiterreichen.
  // Die Schnellbefehl-Leiste rollt seitlich. Am Rechner gibt es keinen Daumen
  // zum Wischen, also rollt das Mausrad sie quer (Roli 31.10.2026, V191).
  document.querySelectorAll(".chip-reihe").forEach((reihe) => {
    reihe.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;   // echtes Quer-Rollen lassen
      if (reihe.scrollWidth <= reihe.clientWidth) return;     // nichts zu rollen
      reihe.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  });

  // Pfeile und Ziehen mit der Maus an der Schnellbefehl-Reihe (Roli 04.11.2026:
  // „am Laptop wird die Reihe abgeschnitten, ich kann nicht scrollen").
  const cr = document.querySelector("#schnellbefehle .chip-reihe");
  const pl = $("chip-pfeil-links"), pr = $("chip-pfeil-rechts");
  if (cr && pl && pr) {
    const pfeileAufdaten = () => {
      const mehr = cr.scrollWidth > cr.clientWidth + 2;
      pl.hidden = !(mehr && cr.scrollLeft > 2);
      pr.hidden = !(mehr && cr.scrollLeft + cr.clientWidth < cr.scrollWidth - 2);
    };
    cr.addEventListener("scroll", pfeileAufdaten, { passive: true });
    window.addEventListener("resize", pfeileAufdaten);
    new MutationObserver(pfeileAufdaten).observe(cr, { childList: true, subtree: true });
    if (window.ResizeObserver) new ResizeObserver(pfeileAufdaten).observe(cr);
    pl.addEventListener("click", () => cr.scrollBy({ left: -cr.clientWidth * 0.7, behavior: "smooth" }));
    pr.addEventListener("click", () => cr.scrollBy({ left: cr.clientWidth * 0.7, behavior: "smooth" }));
    let zug = null, gezogen = false;
    cr.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      zug = { x: e.clientX, start: cr.scrollLeft }; gezogen = false;
    });
    window.addEventListener("pointermove", (e) => {
      if (!zug) return;
      const dx = e.clientX - zug.x;
      if (!gezogen && Math.abs(dx) < 6) return;
      gezogen = true; cr.classList.add("zieht");
      cr.scrollLeft = zug.start - dx;
    });
    window.addEventListener("pointerup", () => {
      if (zug && gezogen) {
        // Den Klick, der dem Ziehen folgt, schlucken, sonst sendet das Loslassen einen Befehl.
        const schlucken = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        cr.addEventListener("click", schlucken, { capture: true, once: true });
        setTimeout(() => cr.removeEventListener("click", schlucken, { capture: true }), 0);
      }
      zug = null; cr.classList.remove("zieht");
    });
    pfeileAufdaten();
  }

  document.addEventListener("wheel", (e) => {
    const ziel = e.target;
    if (!(ziel instanceof Element)) return;
    if (ziel.closest("#verlauf, #terminal, textarea, input, .blatt, pre, .chip-reihe")) return;
    const v = document.getElementById("verlauf");
    if (!v || v.offsetParent === null) return;
    v.scrollTop += e.deltaY;
  }, { passive: true });

  document.addEventListener("touchstart", (e) => {
    geeignet = false;
    if (e.touches.length !== 1) return;
    const ziel = e.target;
    if (!(ziel instanceof Element)) return;
    if (ziel.closest("#terminal, #eingabe-formular, textarea, input")) return;
    if (document.querySelector(".blatt:not([hidden])")) return;
    if (!obenAngekommen(ziel)) return;
    geeignet = true;
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    zieht = false;
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!geeignet) return;
    const dy = e.touches[0].clientY - startY;
    const dx = e.touches[0].clientX - startX;
    if (!zieht) {
      if (dy < ANLAUF) {
        // Wer erst hochwischt oder klar zur Seite zieht, will nicht neu laden.
        if (dy < -ANLAUF || Math.abs(dx) > 2 * ANLAUF) geeignet = false;
        return;
      }
      if (Math.abs(dx) > dy) { geeignet = false; return; }
      zieht = true;
      hinweis.hidden = false;
    }
    // Gebremst wie ein Gummiband: der Kreis läuft langsamer als der Finger.
    const weg = Math.max(0, Math.min(MAX, (dy - ANLAUF) / 2.2));
    hinweis.style.transform = `translate(-50%, ${weg - 60}px)`;
    hinweis.classList.toggle("bereit", weg >= SCHWELLE);
  }, { passive: true });

  function ziehenEnde() {
    if (!zieht) { geeignet = false; return; }
    zieht = false;
    geeignet = false;
    if (hinweis.classList.contains("bereit")) {
      hinweis.classList.add("laedt");
      location.reload();
    } else {
      aufraeumen();
    }
  }
  document.addEventListener("touchend", ziehenEnde, { passive: true });
  document.addEventListener("touchcancel", ziehenEnde, { passive: true });
})();

start();

// V253: Bei offener Tastatur liegen die Schnellbefehle eingeklappt hinter dem Blitz,
// „auf“ holt sie vorübergehend hervor.
// V257 (Roli 22.11.2026 11:06 „Die Schnellwahltaste die muss einfahrbar sein“, „30. Ja“):
// Ohne Tastatur klappt der Blitz die Reihe dauerhaft ein oder aus; gemerkt wird das
// unter relay_schnell_zu_v1 und als Klasse body.schnell-zu.
const SCHNELL_ZU = "relay_schnell_zu_v1";
document.body.classList.toggle("schnell-zu", localStorage.getItem(SCHNELL_ZU) === "1");
function schnellZeigen() {
  const sichtbar = $("schnellbefehle").classList.contains("auf") ||
    (!document.body.classList.contains("eng") && !document.body.classList.contains("schnell-zu"));
  const k = $("knopf-schnell");
  k.setAttribute("aria-expanded", sichtbar ? "true" : "false");
  k.setAttribute("aria-label", sichtbar ? "Schnellbefehle einklappen" : "Schnellbefehle zeigen");
}
function schnellKlappe(auf) {
  $("schnellbefehle").classList.toggle("auf", auf);
  schnellZeigen();
}
$("knopf-schnell").addEventListener("click", () => {
  if (document.body.classList.contains("eng")) {
    schnellKlappe(!$("schnellbefehle").classList.contains("auf"));
    return;
  }
  const zu = !document.body.classList.contains("schnell-zu");
  document.body.classList.toggle("schnell-zu", zu);
  localStorage.setItem(SCHNELL_ZU, zu ? "1" : "0");
  schnellKlappe(false);
});
// Ein gewählter Befehl klappt die Reihe wieder ein (Zauberstab und Pfeile nicht).
$("schnellbefehle").addEventListener("click", (e) => {
  if (e.target.closest(".chip, .chip-menu")) schnellKlappe(false);
});

// --- Tastatur offen? ---------------------------------------------------------
// Dieselbe Messung wie im LEIT//PULS (dort seit 15.09.2026): Die sichtbare Höhe
// wird gegen die größte je gemessene verglichen, also gegen den Zustand ohne
// Tastatur. Schrumpft sie auf unter drei Viertel, ist die Tastatur offen und
// body.eng räumt Zeilen weg, die beim Tippen nur Platz kosten.
(function () {
  const vv = window.visualViewport;
  let basis = Math.max(window.innerHeight, vv ? vv.height : 0);
  function messen() {
    const h = vv ? vv.height : window.innerHeight;
    if (h > basis) basis = h;
    const eng = h < basis * 0.75;
    document.body.classList.toggle("eng", eng);
    if (!eng) schnellKlappe(false); else schnellZeigen();
  }
  if (vv) { vv.addEventListener("resize", messen); vv.addEventListener("scroll", messen); }
  window.addEventListener("resize", messen);
  window.addEventListener("orientationchange", () => { basis = 0; setTimeout(messen, 300); });
  messen();
})();

// --- Schnellwahl unter nummerierten Fragen ---------------------------------------
// Roli 10.10.2026 18:44: „wenn eine Zahl kommt … eine Schnellwahltaste, wo ich
// nur Ja, Nein oder Deine Empfehlung sagen kann, bevor ich jedes Mal was tippen
// muss“. Fragen an ihn stehen als Zeilen „20. Soll ich …?“. Unter der jüngsten
// Antwort bekommt jede solche Zeile drei Tasten. Ein Tipp trägt „20. Ja“ in
// das Eingabefeld ein (ein zweiter Tipp auf dieselbe Taste nimmt es zurück,
// ein anderer ersetzt es), gesendet wird erst mit dem Senden-Pfeil, so kann man
// mehrere Fragen beantworten und dann einmal abschicken.
const WAHL_ANTWORTEN = [["Ja", "Ja"], ["Nein", "Nein"], ["Empfehlung", "Deine Empfehlung"]];

// Roli 10.10.2026 20:12 „Wäre es nicht sinniger direkt unter der Frage die Antworten?“:
// Die Tasten stehen jetzt unter der jeweiligen Frage im Text, nicht gesammelt am Ende.
// Schreibt den Text wie schreibe(), setzt aber unter jede Frageszeile „N. … ?“ eine Reihe
// Ja / Nein / Empfehlung. Gibt bei mehreren Fragen die Reihe „Überall“ zurück (sonst null).
function schreibeMitWahl(ziel, text, box) {
  const nummern = [];
  const segmente = String(text || "").split(/(```[\s\S]*?```)/g);
  for (const seg of segmente) {
    if (!seg) continue;
    if (seg.startsWith("```") && seg.endsWith("```") && seg.length > 6) { schreibe(ziel, seg); continue; }
    let stueck = [];
    const leere = () => { if (stueck.length) { schreibe(ziel, stueck.join("\n")); stueck = []; } };
    for (const zeile of seg.split("\n")) {
      stueck.push(zeile);
      const t = zeile.match(/^\s*(\d{1,3})\.\s+.*\?/);   // Nummer vorn, irgendwo ein ? (die Empfehlung folgt oft dahinter)
      if (t) {
        leere();
        const nr = Number(t[1]);
        if (!nummern.includes(nr)) { nummern.push(nr); ziel.append(baueWahlReihe(nr, box, zeile)); }
      }
    }
    leere();
  }
  if (nummern.length < 2) return null;
  const reihe = document.createElement("div");
  reihe.className = "schnellwahl wahl-reihe";
  const k = document.createElement("button");
  k.type = "button";
  k.className = "wahl-taste wahl-alle";
  k.textContent = "Überall: deine Empfehlung";
  k.addEventListener("click", () => { for (const nr of nummern) waehle(nr, "Deine Empfehlung", box, true); });
  reihe.append(k);
  return reihe;
}

function baueWahlReihe(nr, box, frage = "") {
  const reihe = document.createElement("div");
  reihe.className = "schnellwahl wahl-reihe";
  reihe.dataset.frage = frage.trim();
  for (const [label, satz] of WAHL_ANTWORTEN) {
    const k = document.createElement("button");
    k.type = "button";
    k.className = "wahl-taste";
    k.dataset.nr = nr;
    k.dataset.satz = satz;
    k.textContent = label;
    k.addEventListener("click", () => waehle(nr, satz, box));
    reihe.append(k);
  }
  // Roli 13.10.2026 11:47: „direkt unter der Frage die Möglichkeit, eine eigene Antwort einzugeben“,
  // weil Ja und Nein oft nicht reichen. Vierte Taste klappt ein Feld auf; der Text landet als
  // „N. <Text>“ im Eingabefeld, gesendet wird wie bei den Tasten mit dem Senden-Pfeil.
  const eigen = document.createElement("button");
  eigen.type = "button";
  eigen.className = "wahl-taste wahl-eigen-taste";
  eigen.textContent = "Eigene Antwort";
  const feldEigen = document.createElement("textarea");
  feldEigen.className = "wahl-eigen";
  feldEigen.dataset.nr = nr;
  feldEigen.rows = 2;
  feldEigen.hidden = true;
  feldEigen.placeholder = "Deine Antwort zu Frage " + nr + " (tippen oder diktieren)";
  feldEigen.setAttribute("aria-label", "Eigene Antwort zu Frage " + nr);
  feldEigen.addEventListener("input", () => {
    const text = feldEigen.value.replace(/\s*\n\s*/g, " ").trim();
    if (text) waehle(nr, text, box, true);
    else eigenZuruecknehmen(nr);
  });
  eigen.addEventListener("click", () => {
    feldEigen.hidden = !feldEigen.hidden;
    eigen.classList.toggle("an", !feldEigen.hidden);
    if (!feldEigen.hidden) feldEigen.focus();
  });
  reihe.append(eigen, feldEigen);
  return reihe;
}

// Eigene Antwort leer geräumt: die Zeile „N. …“ aus dem Eingabefeld nehmen, Tasten neu beleuchten.
function eigenZuruecknehmen(nr) {
  const feld = $("eingabe");
  const re = new RegExp(`^${nr}\\.\\s`);
  feld.value = feld.value.split("\n").filter((z) => !re.test(z)).join("\n");
  feld.dispatchEvent(new Event("input", { bubbles: true }));
}

// Eingabefeld und Eigen-Felder gleich halten: Wurde abgeschickt oder die Zeile gelöscht, leert sich
// das Feld; steht eine Zeile da, die keine der Tasten ist, zeigt das Feld sie (auch nach Neuaufbau).
function eigeneAntwortenAbgleichen() {
  const gewaehlt = {};
  for (const z of $("eingabe").value.split("\n")) { const m = z.match(/^(\d+)\.\s(.*)$/); if (m) gewaehlt[m[1]] = m[2]; }
  const preset = WAHL_ANTWORTEN.map((a) => a[1]);
  document.querySelectorAll("textarea.wahl-eigen").forEach((t) => {
    const g = gewaehlt[t.dataset.nr];
    const eigenerText = g !== undefined && !preset.includes(g);
    if (document.activeElement === t) return;
    if (eigenerText) { if (t.value !== g) t.value = g; t.hidden = false; }
    else if (t.value) { t.value = ""; }
    const taste = t.parentElement?.querySelector(".wahl-eigen-taste");
    if (taste) taste.classList.toggle("an", !t.hidden);
  });
}

function waehle(nr, satz, box, nurSetzen = false) {
  const feld = $("eingabe");
  // Nur die nummerierten Antwortzeilen werden angefasst. Eigener Text und
  // Leerzeilen bleiben, wo sie stehen (vorher räumte jeder Tipp sie weg und
  // schob freie Zeilen ans Ende, Durchsicht 11.11.).
  const zeilen = feld.value.split("\n");
  const num = (z) => { const m = z.match(/^(\d+)\.\s/); return m ? Number(m[1]) : null; };
  const i = zeilen.findIndex((z) => num(z) === nr);
  const neu = `${nr}. ${satz}`;
  if (i >= 0 && zeilen[i] === neu && !nurSetzen) zeilen.splice(i, 1);    // nochmal getippt: zurücknehmen
  else if (i >= 0) zeilen[i] = neu;
  else {
    // Neue Zeile in der Reihenfolge der Fragen: vor die erste Antwort mit
    // größerer Nummer, sonst hinter die letzte, sonst ans Ende.
    const spaeter = zeilen.findIndex((z) => num(z) !== null && num(z) > nr);
    if (spaeter >= 0) zeilen.splice(spaeter, 0, neu);
    else {
      let letzte = -1;
      zeilen.forEach((z, k) => { if (num(z) !== null) letzte = k; });
      if (letzte >= 0) zeilen.splice(letzte + 1, 0, neu);
      else if (zeilen.length === 1 && zeilen[0] === "") zeilen[0] = neu;
      else zeilen.push(neu);
    }
  }
  feld.value = zeilen.join("\n");
  feld.dispatchEvent(new Event("input", { bubbles: true }));
  // Welche Taste gilt, sieht man an der Füllung (und am Haken, nicht nur an der Farbe).
  const gewaehlt = {};
  for (const z of zeilen) { const m = z.match(/^(\d+)\.\s(.*)$/); if (m) gewaehlt[m[1]] = m[2]; }
  document.querySelectorAll(".wahl-taste[data-nr]").forEach((k) => {
    const an = gewaehlt[k.dataset.nr] === k.dataset.satz;
    k.classList.toggle("an", an);
    k.textContent = (an ? "✓ " : "") + k.textContent.replace(/^✓ /, "");
  });
}

$("eingabe")?.addEventListener("input", eigeneAntwortenAbgleichen);
new MutationObserver(eigeneAntwortenAbgleichen).observe($("verlauf") || document.body, { childList: true, subtree: true });

// Nur unter der jüngsten Antwort zeigen: Ältere Fragen sind erledigt oder überholt.
(function () {
  const verlauf = $("verlauf");
  if (!verlauf) return;
  let wartet = false;
  const mark = () => {
    wartet = false;
    // Tasten bleiben unter jeder Frage, auf die Roli noch nicht geantwortet hat
    // (Roli 02.11.2026 10:29: schrieb er zwischendurch etwas anderes, verschwanden
    // die Tasten, obwohl die Frage offen war). Beantwortet heißt: In einer späteren
    // Nachricht von ihm steht eine Zeile „N. …“ mit der Nummer der Frage.
    const alle = [...verlauf.querySelectorAll(".antwort")];
    // Nur die beiden jüngsten Antworten halten Fragen offen. Ältere gelten als überholt, auch wenn
    // er sie frei und ohne Nummer beantwortet hat (Roli 07.11.2026: „ältere sind dabei“).
    alle.forEach((a, idx) => {
      const zuAlt = idx < alle.length - 2;
      const reihen = [...a.querySelectorAll(".schnellwahl")];
      if (!reihen.length) { a.classList.remove("juengste"); return; }
      const nummern = new Set();
      for (let n = a.nextElementSibling; n; n = n.nextElementSibling) {
        // Auch Fotos mit Unterschrift sind Antworten von ihm (Roli 07.11.2026: Antwort per Foto
        // „16. Schau Bild an …“ galt nicht als beantwortet, die Tasten blieben liegen).
        if (!n.classList.contains("gesagt") && !n.classList.contains("foto")) continue;
        for (const m of (n.textContent || "").matchAll(/(?:^|\n)\s*(?:\[[^\]]*\]\s*)?(\d{1,3})\.\s/g)) nummern.add(m[1]);
      }
      let offen = 0;
      for (const r of reihen) {
        const nr = r.querySelector(".wahl-taste[data-nr]")?.dataset.nr;
        if (!nr) continue;
        const erledigt = zuAlt || nummern.has(nr);
        r.classList.toggle("erledigt", erledigt);
        if (!erledigt) offen++;
      }
      for (const r of reihen) if (!r.querySelector(".wahl-taste[data-nr]")) r.classList.toggle("erledigt", offen < 2);
      a.classList.toggle("juengste", offen > 0);
    });
    zurHandAuffrischen();
    vorschlagAuffrischen();
  };
  new MutationObserver(() => { if (!wartet) { wartet = true; requestAnimationFrame(mark); } })
    .observe(verlauf, { childList: true });
  mark();
})();

// --- Antwort-Vorschlag über dem Eingabefeld (Monitor-Baustein 12) -----------------
// Roli 01.11.2026 „7. Deine Empfehlung“, Vorbild: der graue Antworttext in der Claude-Oberfläche.
// Aus den offenen Fragen der jüngsten Antwort wird je Frage der Satz gebildet, den Claude
// selbst als Empfehlung nennt (Ja oder Nein am Anfang), sonst „Deine Empfehlung“. Nichts wird
// je von selbst gesendet: Ein Tipp trägt die Zeilen ins Feld ein, dort lassen sie sich ändern.
function vorschlagBilden() {
  const reihen = [...document.querySelectorAll("#verlauf .antwort.juengste .wahl-reihe[data-frage]:not(.erledigt)")];
  const teile = [];
  for (const r of reihen) {
    const nr = r.querySelector("[data-nr]")?.dataset.nr;
    if (!nr) continue;
    const m = r.dataset.frage.match(/Meine Empfehlung:\s*\**\s*(Ja|Nein)\b/i);
    const satz = m ? (m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()) : "Deine Empfehlung";
    teile.push([nr, satz]);
  }
  return teile;
}
function vorschlagAuffrischen() {
  const knopf = $("antwort-vorschlag");
  if (!knopf) return;
  const teile = vorschlagBilden();
  const leer = !$("eingabe").value.trim();
  if (!teile.length || !leer) { knopf.hidden = true; return; }
  knopf.dataset.teile = JSON.stringify(teile);
  knopf.textContent = "Vorschlag: " + teile.map(([n, t]) => `${n}. ${t}`).join(", ") + "  ›";
  knopf.hidden = false;
}
$("antwort-vorschlag")?.addEventListener("click", () => {
  for (const [nr, satz] of JSON.parse($("antwort-vorschlag").dataset.teile || "[]")) waehle(Number(nr), satz, null, true);
  vorschlagAuffrischen();
  $("eingabe").focus();
});
$("eingabe")?.addEventListener("input", vorschlagAuffrischen);

// --- Übergabe vorbereiten (Knopf im Verbrauchs-Blatt) ---------------------------
// Roli 10.10.2026 18:44 „bei Nummer 20 ja bitte Übergabe vorbereiten“.
const UEBERGABE_AUFTRAG =
  "Bitte jetzt die Übergabe vorbereiten: Laufenden Stein sauber zu Ende bringen, Stand in Baubuch und Register " +
  "nachtragen, dann UEBERGABE.md im Projektordner schreiben (Stand, offen, nächster Schritt, Beschlüsse mit " +
  "Auslöser-Satz, Rolis letzter Wortlaut) und mir den Satz „Übergabe lesen“ für die neue Karte als Codeblock nennen.";

function uebergabeKnopf(dringend) {
  const k = document.createElement("button");
  k.type = "button";
  k.className = dringend ? "uebergabe-knopf dringend" : "uebergabe-knopf";
  k.textContent = "Übergabe vorbereiten";
  k.addEventListener("click", async () => {
    if (!confirm("Claude schreibt jetzt die Übergabe für eine neue Karte. Abschicken?")) return;
    verbrauchBlattZu();
    await sendeInSitzung(UEBERGABE_AUFTRAG);
  });
  return k;
}

// --- Zur Hand: rechte Spalte am breiten Rechner ---------------------------------
// Roli 12.10.2026 01:20 „rechts links ist auf jeden Fall Platz, da paar Sachen noch
// reinzunehmen“, beschlossen 01:36, Mockup abgenommen 10:04 „78. Ja“. Die Spalte
// zeigt nur, was die App schon weiß: die offenen Fragen der jüngsten Antwort mit
// denselben Tasten wie im Verlauf, den Entscheidungskorb und den Kontext-Stand.
function zurHandAuffrischen() {
  if ($("zur-hand").hidden) return;
  zurHandKontext();
  zurHandAenderungen();
  zurHandBefehle();
  zurHandDateien();
  zurHandVorschau();
}

// Laufende Befehle der Karte (Baustein 9): Liste aus der Prozessliste, Stopp mit Rückfrage.
let befehleFuer = "", befehleZuletzt = 0, befehleAbdruck = "";
function laufzeitText(s) {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
async function zurHandBefehle(erzwingen) {
  if ($("zur-hand").hidden || !aktuelleSitzung) return;
  const name = aktuelleSitzung.name;
  if (!erzwingen && befehleFuer === name && Date.now() - befehleZuletzt < 4000) return;
  if (befehleFuer !== name) befehleAbdruck = "";
  befehleFuer = name;
  befehleZuletzt = Date.now();
  let d;
  try { d = await (await api(`/sessions/${encodeURIComponent(name)}/befehle-laufend`)).json(); }
  catch { return; }
  if (aktuelleSitzung?.name !== name) return;
  // Laufzeit ändert sich ständig; verglichen wird nur, was sich in der Liste selbst ändert.
  const abdruck = name + d.befehle.map((b) => b.pid + b.befehl).join("|");
  const ziel = $("zh-befehle-liste");
  const summe = $("zh-befehle-summe");
  if (abdruck === befehleAbdruck) {
    d.befehle.forEach((b) => {
      const z = ziel.querySelector(`[data-pid="${b.pid}"] .zh-bef-zeit`);
      if (z) z.textContent = laufzeitText(b.sekunden);
    });
    return;
  }
  befehleAbdruck = abdruck;
  ziel.replaceChildren();
  summe.textContent = d.befehle.length ? String(d.befehle.length) : "";
  if (!d.befehle.length) {
    ziel.innerHTML = '<p class="zh-leer">Gerade läuft kein Befehl.</p>';
    return;
  }
  for (const b of d.befehle) {
    const box = document.createElement("div");
    box.className = "zh-bef";
    box.dataset.pid = b.pid;
    const text = document.createElement("code");
    text.className = "zh-bef-text";
    text.textContent = b.befehl;
    const zeit = document.createElement("span");
    zeit.className = "zh-bef-zeit";
    zeit.textContent = laufzeitText(b.sekunden);
    const stopp = document.createElement("button");
    stopp.type = "button";
    stopp.className = "zh-klein";
    stopp.textContent = "Stopp";
    stopp.setAttribute("aria-label", `Befehl beenden: ${b.befehl.slice(0, 60)}`);
    stopp.addEventListener("click", async () => {
      if (!confirm(`Diesen Befehl beenden?\n\n${b.befehl.slice(0, 200)}`)) return;
      stopp.disabled = true;
      try {
        await api(`/sessions/${encodeURIComponent(name)}/befehle-laufend/${b.pid}/stopp`, { method: "POST" });
      } catch { /* läuft vielleicht schon nicht mehr; die Liste zeigt es gleich */ }
      zurHandBefehle(true);
    });
    box.append(text, zeit, stopp);
    ziel.append(box);
  }
}

// Änderungen der Karte (Baustein 1 der Monitor-Ansicht): Git-Stand des Kartenordners.
// Nur lesend; höchstens alle 12 Sekunden, beim Kartenwechsel sofort.
let aendFuer = "", aendZuletzt = 0, aendAbdruck = "", aendOffen = new Set();
// Vorschau neben dem Chat (Monitor-Baustein 7, Roli 01.11.2026 „11. Ja“): eine Seite aus dem
// eigenen Webspace im Rahmen, nur ansehen und neu laden. Die Wahl merkt sich das Gerät.
let vorschauGeladen = false, vorschauFehlerAm = 0;
async function zurHandVorschau() {
  if ($("zur-hand").hidden || vorschauGeladen) return;
  // Nach einem Fehler höchstens alle 30 Sekunden neu fragen, nicht bei jedem Auffrischen.
  if (Date.now() - vorschauFehlerAm < 30000) return;
  vorschauGeladen = true;
  let d;
  try { d = await (await api("/vorschau")).json(); }
  catch { vorschauGeladen = false; vorschauFehlerAm = Date.now(); return; }
  if (!d.aktiv) return;   // ohne Webspace-Adresse bleibt der Block weg
  const wahl = $("zh-vorschau-wahl");
  const leer = document.createElement("option");
  leer.value = ""; leer.textContent = "Seite wählen …";
  wahl.replaceChildren(leer, ...d.seiten.map((x) => {
    const o = document.createElement("option");
    o.value = x.name; o.textContent = x.titel;
    return o;
  }));
  const rahmen = $("zh-vorschau-rahmen"), auf = $("zh-vorschau-auf");
  // Kommentiermodus (Baustein 11, Roli 04.11.2026): Der Webspace hängt bei ?kommentieren=1
  // ein Hilfsskript an, das Antippen per postMessage meldet (deploy/seiten_auslieferer.py).
  let kommentieren = false, komm = [];
  const schalter = $("zh-komm-schalter"), kommBlock = $("zh-komm-block"), kommListe = $("zh-komm-liste");
  const zeigen = (name, neu) => {
    if (!name) { rahmen.hidden = true; auf.hidden = true; schalter.hidden = true; rahmen.removeAttribute("src"); return; }
    const teile = [];
    if (neu) teile.push(`neu=${Date.now()}`);
    if (kommentieren) teile.push("kommentieren=1");
    const url = `${d.basis}/${encodeURIComponent(name)}/` + (teile.length ? "?" + teile.join("&") : "");
    rahmen.src = url; rahmen.hidden = false;
    auf.href = `${d.basis}/${encodeURIComponent(name)}/`; auf.hidden = false;
    schalter.hidden = false;
  };
  const kommZeichnen = () => {
    kommListe.replaceChildren(...komm.map((k) => {
      const li = document.createElement("li");
      const ziel = document.createElement("code");
      ziel.className = "zh-komm-ziel";
      ziel.textContent = `${k.selektor}${k.text ? ` („${k.text.slice(0, 60)}“)` : ""}`;
      const feld = document.createElement("textarea");
      feld.value = k.kommentar; feld.placeholder = "Was soll hier anders werden?";
      feld.addEventListener("input", () => { k.kommentar = feld.value; });
      const weg = document.createElement("button");
      weg.type = "button"; weg.className = "zh-klein"; weg.textContent = "Entfernen";
      weg.addEventListener("click", () => { komm = komm.filter((x) => x !== k); kommZeichnen(); });
      li.append(ziel, feld, weg);
      return li;
    }));
  };
  const kommText = () => {
    const mit = komm.filter((k) => k.kommentar.trim());
    if (!mit.length) return "";
    const kopf = `Kommentare zur Seite „${wahl.value}“ aus der Vorschau (${mit.length}):`;
    return kopf + "\n" + mit.map((k, i) =>
      `${i + 1}. Element ${k.selektor}${k.text ? ` mit dem Text „${k.text.slice(0, 80)}“` : ""}: ${k.kommentar.trim()}`).join("\n");
  };
  schalter.addEventListener("click", () => {
    kommentieren = !kommentieren;
    schalter.setAttribute("aria-pressed", String(kommentieren));
    schalter.textContent = "Kommentieren: " + (kommentieren ? "an" : "aus");
    kommBlock.hidden = !kommentieren;
    if (wahl.value) zeigen(wahl.value);
  });
  window.addEventListener("message", (e) => {
    if (!kommentieren || e.source !== rahmen.contentWindow) return;
    let herkunft = ""; try { herkunft = new URL(d.basis).origin; } catch { /* ohne Basis nichts annehmen */ }
    if (e.origin !== herkunft || !e.data || e.data.typ !== "relay-kommentar") return;
    const sel = String(e.data.selektor || "").slice(0, 300);
    if (!sel) return;
    komm.push({ selektor: sel, text: String(e.data.text || "").slice(0, 200), kommentar: "" });
    kommZeichnen();
    kommListe.querySelector("li:last-child textarea")?.focus();
  });
  $("zh-komm-leeren").addEventListener("click", () => { komm = []; kommZeichnen(); });
  $("zh-komm-feld").addEventListener("click", () => {
    const t = kommText();
    if (!t) { melde("Noch kein Kommentar geschrieben."); return; }
    chipInsFeld(t);
  });
  $("zh-komm-senden").addEventListener("click", async () => {
    const t = kommText();
    if (!t) { melde("Noch kein Kommentar geschrieben."); return; }
    if (!aktuelleSitzung || imTerminal) return;
    if (beschaeftigt) { melde("Claude arbeitet noch, gleich wieder frei."); return; }
    try { await sendeInSitzung(t); komm = []; kommZeichnen(); melde("Kommentare gesendet."); }
    catch (err) { melde(err.message); }
  });
  const gemerkt = localStorage.getItem("vorschau_seite") || "";
  if (gemerkt && d.seiten.some((x) => x.name === gemerkt)) { wahl.value = gemerkt; zeigen(gemerkt); }
  wahl.addEventListener("change", () => { localStorage.setItem("vorschau_seite", wahl.value); zeigen(wahl.value); });
  $("zh-vorschau-neu").addEventListener("click", () => zeigen(wahl.value, true));
  $("zh-vorschau-block").hidden = false;
}

// V265 (Roli 23.11. 00:31 „49. lass einbauen“): Zeilen der Änderungen antippen, kurz kommentieren,
// gesammelt ans Eingabefeld legen oder an die Karte senden. Liegt nur auf dem Gerät, bis es geschickt wird.
let aendKomm = { name: "", liste: [] };
function aendKommNeu(pfad, nr, art, inhalt) {
  const da = aendKomm.liste.find((k) => k.pfad === pfad && k.nr === nr && k.art === art);
  if (!da) aendKomm.liste.push({ pfad, nr, art, inhalt: inhalt.slice(0, 160), kommentar: "" });
  aendKommZeichnen();
  const felder = $("zh-aend-komm-liste").querySelectorAll("textarea");
  (da ? felder[aendKomm.liste.indexOf(da)] : felder[felder.length - 1])?.focus();
}
function aendKommZeichnen() {
  const block = $("zh-aend-komm"), liste = $("zh-aend-komm-liste");
  block.hidden = aendKomm.liste.length === 0;
  liste.replaceChildren(...aendKomm.liste.map((k) => {
    const li = document.createElement("li");
    const ziel = document.createElement("code");
    ziel.className = "zh-komm-ziel";
    ziel.textContent = `${k.pfad}, Zeile ${k.nr}${k.art === "entfernt" ? " (entfernt)" : ""}: ${k.inhalt.trim().slice(0, 70)}`;
    const feld = document.createElement("textarea");
    feld.value = k.kommentar; feld.placeholder = "Was soll hier anders werden?";
    feld.addEventListener("input", () => { k.kommentar = feld.value; });
    const weg = document.createElement("button");
    weg.type = "button"; weg.className = "zh-klein"; weg.textContent = "Entfernen";
    weg.addEventListener("click", () => { aendKomm.liste = aendKomm.liste.filter((x) => x !== k); aendKommZeichnen(); aendMarken(); });
    li.append(ziel, feld, weg);
    return li;
  }));
  aendMarken();
}
function aendMarken() {   // Zeilen mit Kommentar links markieren
  const offen = new Set();
  document.querySelectorAll("#zh-aend-liste .zh-aend-datei").forEach((box) => {
    const pfad = box.querySelector(".zh-aend-name")?.textContent.replace(/ \(neu\)$/, "");
    box.querySelectorAll(".z.klick").forEach((el) => {
      el.classList.toggle("kom", aendKomm.liste.some((k) => k.pfad === pfad && k.nr === +el.dataset.nr && k.art === el.dataset.art));
    });
  });
}
function aendKommText() {
  const mit = aendKomm.liste.filter((k) => k.kommentar.trim());
  if (!mit.length) return "";
  return `Bitte diese Anmerkungen zu deinen Änderungen bearbeiten (${mit.length}):\n\n` + mit.map((k, i) =>
    `${i + 1}. ${k.pfad}, Zeile ${k.nr}${k.art === "entfernt" ? " (die entfernte Zeile)" : ""}\n   ${k.inhalt.trim().slice(0, 120)}\n   → ${k.kommentar.trim()}`).join("\n\n");
}
$("zh-aend-komm-leeren").addEventListener("click", () => { aendKomm.liste = []; aendKommZeichnen(); });
$("zh-aend-komm-feld").addEventListener("click", () => {
  const t = aendKommText();
  if (!t) { melde("Noch kein Kommentar geschrieben."); return; }
  chipInsFeld(t);
});
$("zh-aend-komm-senden").addEventListener("click", async () => {
  const t = aendKommText();
  if (!t) { melde("Noch kein Kommentar geschrieben."); return; }
  if (!aktuelleSitzung || imTerminal) return;
  if (beschaeftigt) { melde("Claude arbeitet noch, gleich wieder frei."); return; }
  try { await sendeInSitzung(t); aendKomm.liste = []; aendKommZeichnen(); melde("Anmerkungen gesendet."); }
  catch (err) { melde(err.message); }
});

async function zurHandAenderungen(erzwingen) {
  if (($("zur-hand").hidden && $("aend-blatt").hidden) || !aktuelleSitzung) return;
  const name = aktuelleSitzung.name;
  if (!erzwingen && aendFuer === name && Date.now() - aendZuletzt < 12000) return;
  if (aendFuer !== name) { aendOffen = new Set(); aendAbdruck = ""; aendKomm = { name, liste: [] }; aendKommZeichnen(); }
  aendFuer = name;
  aendZuletzt = Date.now();
  let d;
  try {
    d = await (await api(`/sessions/${encodeURIComponent(name)}/aenderungen`)).json();
  } catch { return; }
  if (aktuelleSitzung?.name !== name) return;
  const abdruck = name + JSON.stringify(d);
  if (abdruck === aendAbdruck) return;
  aendAbdruck = abdruck;
  const ziel = $("zh-aend-liste");
  const summe = $("zh-aend-summe");
  ziel.replaceChildren();
  if (!d.git) {
    summe.textContent = "";
    ziel.innerHTML = '<p class="zh-leer">Dieser Ordner steht nicht unter Git.</p>';
    return;
  }
  if (!d.dateien.length) {
    summe.textContent = "";
    ziel.innerHTML = '<p class="zh-leer">Nichts geändert seit dem letzten Commit.</p>';
    return;
  }
  summe.textContent = `${d.dateien.length} · +${d.plus} −${d.minus}`;
  for (const f of d.dateien) {
    const box = document.createElement("div");
    box.className = "zh-aend-datei";
    const kopf = document.createElement("button");
    kopf.type = "button";
    kopf.className = "zh-aend-kopf";
    const nm = document.createElement("span");
    nm.className = "zh-aend-name";
    nm.textContent = f.pfad + (f.neu ? " (neu)" : "");
    const zahl = document.createElement("span");
    zahl.className = "zh-aend-zahl";
    zahl.textContent = f.geheim ? "Inhalt verborgen" : f.binaer ? "Binärdatei" : `+${f.plus} −${f.minus}`;
    kopf.append(nm, zahl);
    box.appendChild(kopf);
    const fuellen = async () => {
      let pre = box.querySelector(".zh-aend-diff");
      if (!pre) { pre = document.createElement("pre"); pre.className = "zh-aend-diff"; box.appendChild(pre); }
      pre.textContent = "Einen Moment …";
      try {
        const x = await (await api(
          `/sessions/${encodeURIComponent(name)}/aenderungen/datei?pfad=${encodeURIComponent(f.pfad)}`
        )).json();
        pre.textContent = "";
        if (x.geheim) { pre.textContent = "Diese Datei kann Zugangsdaten enthalten, der Inhalt wird nicht gezeigt."; return; }
        if (x.binaer) { pre.textContent = "Binärdatei, keine Zeilen zu zeigen."; return; }
        if (x.fehler) { pre.textContent = x.fehler; return; }
        let alt = 1, neu = 1;   // V265: Zeilennummern aus den @@-Köpfen mitzählen
        for (const z of x.zeilen) {
          const el = document.createElement("span");
          el.className = "z " + (z.startsWith("+") ? "p" : z.startsWith("-") ? "m" : "k");
          el.textContent = z || " ";
          const kopfZ = z.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
          if (kopfZ) { alt = +kopfZ[1]; neu = +kopfZ[2]; }
          else if (!z.startsWith("\\")) {
            const art = z.startsWith("-") ? "entfernt" : "neu";
            const nr = art === "entfernt" ? alt : neu;
            if (z.startsWith("-")) alt++; else if (z.startsWith("+")) neu++; else { alt++; neu++; }
            el.classList.add("klick");
            el.dataset.nr = nr; el.dataset.art = art;
            el.addEventListener("click", () => aendKommNeu(f.pfad, nr, art, z.slice(1)));
            if (aendKomm.liste.some((k) => k.pfad === f.pfad && k.nr === nr && k.art === art)) el.classList.add("kom");
          }
          pre.appendChild(el);
        }
        if (x.gekuerzt) pre.appendChild(Object.assign(document.createElement("span"), { className: "z k", textContent: "… gekürzt" }));
      } catch { pre.textContent = "Das ließ sich gerade nicht abrufen."; }
    };
    kopf.addEventListener("click", () => {
      const pre = box.querySelector(".zh-aend-diff");
      if (pre) { pre.remove(); aendOffen.delete(f.pfad); }
      else { aendOffen.add(f.pfad); fuellen(); }
    });
    ziel.appendChild(box);
    if (aendOffen.has(f.pfad)) fuellen();
  }
}

function zurHandKontext() {
  if ($("zur-hand").hidden) return;
  const kt = $("kontext-text").textContent.trim();
  const ct = $("cache-text").textContent.trim();
  // Die Zeile im Gespräch sagt „Kontext 85% frei · …“; hier steht das Wort schon links.
  $("zh-kontext").textContent = kt.replace(/^Kontext\s+/, "") || "noch nicht bekannt";
  $("zh-cache").textContent = ct.replace(/^Cache\s+/, "") || "noch nicht bekannt";
  $("zh-modell").textContent = $("modell-name").textContent.trim() || "noch nicht bekannt";
  const quelle = $("kontext-fuellung");
  const fuell = $("zh-fuellung");
  fuell.style.width = quelle.style.width;
  fuell.className = quelle.className;
}

function zurHandKorb(fragen) {
  const ziel = $("zur-hand-korb");
  ziel.replaceChildren();
  if (fragen.length) ziel.append(korbKasten(fragen));
  else {
    const leer = document.createElement("p");
    leer.className = "zh-leer";
    leer.textContent = "Der Korb ist leer.";
    ziel.append(leer);
  }
}

(function () {
  // Kontext, Cache und Modell ändern sich ohne neue Antwort; mitlesen statt abfragen.
  const beobachter = new MutationObserver(() => zurHandKontext());
  for (const id of ["kontext-text", "cache-text", "modell-name", "kontext-fuellung"]) {
    beobachter.observe($(id), { childList: true, characterData: true, subtree: true, attributes: true });
  }
  // Eine Antwort wächst, während Claude schreibt; die Fragen kommen oft erst am Ende.
  let wartet = false;
  new MutationObserver(() => {
    if (wartet || $("zur-hand").hidden) return;
    wartet = true;
    requestAnimationFrame(() => { wartet = false; zurHandAuffrischen(); });
  }).observe($("verlauf"), { childList: true, subtree: true });
  $("zh-kontext-block").addEventListener("click", () => oeffneVerbrauchsBlatt());
  // Fenster breiter oder schmaler gezogen: Aufteilung neu setzen.
  BREIT.addEventListener("change", () => {
    if ($("ansicht-sitzung").hidden) return;
    if (!BREIT.matches) stoppeListe();
    else if (!listeOffen) { listeOffen = true; ladeListe().then(listenTaktPlanen); }
    zeige("sitzung");
    zurHandAuffrischen();
  });
})();

// --- Tastenkürzel am Rechner (Monitor-Baustein 13, Roli 01.11.2026 „2. Ja“) ---
// Nur Kürzel, die der Browser nicht dringend selbst braucht. Am Handy gibt es keine
// Tastatur, dort bleibt alles beim Alten. Jedes Kürzel tippt den vorhandenen Knopf an.
function kuerzelBlatt(auf) { $("kuerzel-blatt").hidden = !auf; }
$("kuerzel-schatten").addEventListener("click", () => kuerzelBlatt(false));
$("kuerzel-schliessen").addEventListener("click", () => kuerzelBlatt(false));
document.addEventListener("keydown", (e) => {
  const sichtbar = (id) => { const k = $(id); return k && !k.hidden && k.getClientRects().length > 0; };
  const blattOffen = [...document.querySelectorAll(".blatt")].some((b) => !b.hidden);
  if (e.key === "Escape") {
    if (!$("kuerzel-blatt").hidden) { kuerzelBlatt(false); return; }
    if (!$("datei-blatt").hidden) { $("datei-blatt").hidden = true; return; }
    if (blattOffen) {
      // V252: Escape schließt das oberste Blatt wie ein Tipp auf den Schatten.
      const schatten = oberstesBlatt()?.querySelector(":scope > .blatt-schatten");
      if (schatten) { e.preventDefault(); schatten.click(); }
      return;
    }
    if (e.target.id === "verlauf-suchfeld") return;
    if (sichtbar("knopf-abbrechen-arbeit")) { e.preventDefault(); $("knopf-abbrechen-arbeit").click(); }
    return;
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const taste = e.key.toLowerCase();
  if (taste === "/") { e.preventDefault(); kuerzelBlatt($("kuerzel-blatt").hidden); return; }
  if (blattOffen) return;
  if (taste === "k" && !e.shiftKey && (!$("ansicht-sitzung").hidden && $("knopf-suche"))) {
    e.preventDefault(); $("knopf-suche").click();
  } else if (taste === "d" && !e.shiftKey && sichtbar("knopf-diktat")) {
    e.preventDefault(); $("knopf-diktat").click();
  } else if (taste === "d" && e.shiftKey && sichtbar("zur-hand")) {
    e.preventDefault();
    const b = $("zh-aend-block");
    b.scrollIntoView({ block: "center", behavior: "smooth" });
    b.classList.add("zh-blitz");
    setTimeout(() => b.classList.remove("zh-blitz"), 1200);
  }
});

// --- Kartenmenü (Monitor-Baustein 4, Roli 01.11.2026 „3. Ja“, 23:07 „mach mit 4 weiter“) ---
// Sammelt, was es verstreut schon gab (Name antippen, Nadel, Kiste), und ergänzt Fork,
// Als-ungelesen und Löschen. Jeder Punkt fragt bei Folgen nach, Löschen immer.
// V266: Änderungen am Handy. Der Block aus „Zur Hand“ zieht ins Blatt um und wieder zurück.
let aendTakt = null;
function aendBlatt(auf) {
  const blatt = $("aend-blatt"), block = $("zh-aend-block");
  blatt.hidden = !auf;
  if (auf) {
    $("aend-koerper").append(block);
    zurHandAenderungen(true);
    clearInterval(aendTakt);
    aendTakt = setInterval(() => { if (!$("aend-blatt").hidden) zurHandAenderungen(true); }, 12000);
  } else {
    clearInterval(aendTakt);
    const rollt = document.querySelector("#zur-hand .zh-rollt");
    rollt.insertBefore(block, $("zh-befehle-block"));
  }
}
$("aend-schatten").addEventListener("click", () => aendBlatt(false));
$("aend-schliessen").addEventListener("click", () => aendBlatt(false));

function kartenmenueBlatt(auf) { $("kartenmenue-blatt").hidden = !auf; }
$("kartenmenue-schatten").addEventListener("click", () => kartenmenueBlatt(false));
$("kartenmenue-schliessen").addEventListener("click", () => kartenmenueBlatt(false));
$("knopf-kartenmenue").addEventListener("click", () => {
  if (!aktuelleSitzung) return;
  const eigen = aktuelleSitzung.eigen !== false;
  $("kartenmenue-titel").textContent = benannt(aktuelleSitzung);
  const punkt = (n) => document.querySelector(`.kartenmenue-punkt[data-punkt="${n}"]`);
  punkt("anheften").querySelector("span").textContent = aktuelleSitzung.pinned ? "Nicht mehr anheften" : "Anheften";
  punkt("melden").querySelector("span").textContent = aktuelleSitzung.notifyWhenDone
    ? "Benachrichtigung ist an (ausschalten)" : "Melden, wenn die Karte dich braucht";
  for (const n of ["zurueckspulen", "kurzfassung", "fork", "archivieren", "loeschen"]) punkt(n).hidden = !eigen;
  kartenmenueBlatt(true);
});
document.querySelectorAll(".kartenmenue-punkt").forEach((k) => k.addEventListener("click", async () => {
  const s = aktuelleSitzung;
  if (!s) return;
  const name = encodeURIComponent(s.name);
  const art = k.dataset.punkt;
  kartenmenueBlatt(false);
  try {
    if (art === "umbenennen") { $("sitzung-name").click(); }
    else if (art === "anheften") { $("knopf-anheften").click(); }
    else if (art === "suche") { $("knopf-suche").click(); }
    else if (art === "aenderungen") { aendBlatt(true); }
    else if (art === "links") { $("knopf-linkliste").click(); }
    else if (art === "melden") { $("knopf-melden").click(); }
    else if (art === "sichern") { $("knopf-sichern").click(); }
    else if (art === "archivieren") { $("knopf-archivieren").click(); }
    else if (art === "zurueckspulen") { rewindOeffnen(); }
    else if (art === "kurzfassung") {
      await api(`/sessions/${name}/senden`, { method: "POST", body: JSON.stringify({ text: "/recap" }) });
      melde("Kurzfassung angefordert, die Antwort kommt gleich.");
    }
    else if (art === "ungelesen") {
      await api(`/sessions/${name}/ungelesen`, { method: "POST" });
      melde("Wieder als ungelesen markiert.");
      ungelesenBleibt = true;
      $("knopf-zurueck").click();
    } else if (art === "fork") {
      if (!confirm(`Von „${benannt(s)}“ eine Kopie bis zu diesem Punkt anlegen? Die Kopie läuft als eigene Karte weiter.`)) return;
      const neu = await (await api(`/sessions/${name}/fork`, { method: "POST" })).json();
      melde(`Kopie „${neu.name}“ startet.`);
      $("knopf-zurueck").click();
    } else if (art === "loeschen") {
      if (!confirm(`Die Karte „${benannt(s)}“ endgültig löschen? Das Terminal wird beendet, das Gespräch bleibt in Claude Codes eigener Ablage, kommt aber nicht zurück in die Liste.`)) return;
      await api(`/sessions/${name}`, { method: "DELETE" });
      melde("Karte gelöscht.");
      $("knopf-zurueck").click();
    }
  } catch (err) {
    melde(err.message || "Das ging gerade nicht.");
  }
}));

// --- Zurückspulen und Kurzfassung (Monitor-Baustein 5, Roli 01.11.2026 „4. Ja“) ---
// Zeigt die Nachrichten der Karte zur Wahl, danach die Möglichkeiten, die Claude Code
// selbst anbietet. Getippt wird erst nach der letzten Wahl; Schließen lässt alles, wie es war.
let rewindOffen = false;
let rewindFuer = "";     // zu welcher Karte das Blatt gehört
let rewindLauf = 0;      // zählt hoch, damit eine alte Antwort aufgibt
function rewindZu() {
  $("rewind-blatt").hidden = true;
  rewindLauf++;
  if (rewindOffen && rewindFuer) {
    api(`/sessions/${encodeURIComponent(rewindFuer)}/rewind/abbrechen`, { method: "POST" }).catch(() => {});
  }
  rewindOffen = false;
}
$("rewind-schatten").addEventListener("click", rewindZu);
$("rewind-schliessen").addEventListener("click", rewindZu);
function rewindKnopf(text, klein, auf, gefahr) {
  const k = document.createElement("button");
  k.type = "button";
  k.className = "kartenmenue-punkt" + (gefahr ? " gefahr" : "");
  k.textContent = text;
  if (klein) { const s = document.createElement("small"); s.className = "rewind-klein"; s.textContent = klein; k.appendChild(document.createElement("br")); k.appendChild(s); }
  k.addEventListener("click", auf);
  return k;
}
async function rewindOeffnen() {
  if (!aktuelleSitzung) return;
  const fuer = aktuelleSitzung.name;
  const name = encodeURIComponent(fuer);
  const lauf = ++rewindLauf;
  rewindFuer = fuer;
  $("rewind-titel").textContent = "Zurückspulen";
  $("rewind-text").textContent = "Ich öffne die Auswahl in der Karte …";
  $("rewind-liste").replaceChildren();
  $("rewind-blatt").hidden = false;
  let antwort;
  try {
    antwort = await (await api(`/sessions/${name}/rewind/start`, { method: "POST" })).json();
  } catch (err) {
    if (lauf === rewindLauf) $("rewind-text").textContent = err.message || "Das ging gerade nicht.";
    return;
  }
  if (lauf !== rewindLauf) {
    // Blatt schon zu oder Karte gewechselt: die Auswahl in der alten Karte wieder schließen.
    api(`/sessions/${name}/rewind/abbrechen`, { method: "POST" }).catch(() => {});
    return;
  }
  rewindOffen = true;
  $("rewind-text").textContent = "Zu welcher Nachricht willst du zurück? Alles ab dieser Nachricht fällt weg. Die neueste steht oben.";
  const n = antwort.eintraege.length;
  const kuerzen = (t) => (t.length > 140 ? t.slice(0, 140) + " …" : t);
  const aend = (t) => (/^no code changes/i.test(t) ? "Code unverändert" : t);
  const liste = $("rewind-liste");
  antwort.eintraege.map((e, i) => ({ e, i })).reverse().forEach(({ e, i }) => {
    liste.appendChild(rewindKnopf(kuerzen(e.text), aend(e.aenderung), () => rewindWaehlen(n - i)));
  });
}
async function rewindWaehlen(zurueck) {
  if (!nochOffen(rewindFuer)) { rewindZu(); return; }
  const name = encodeURIComponent(rewindFuer);
  const lauf = rewindLauf;
  $("rewind-text").textContent = "Einen Moment …";
  $("rewind-liste").replaceChildren();
  let a;
  try {
    a = await (await api(`/sessions/${name}/rewind/waehlen`, { method: "POST", body: JSON.stringify({ zurueck }) })).json();
  } catch (err) {
    if (lauf !== rewindLauf) return;
    rewindOffen = false;
    $("rewind-text").textContent = err.message || "Das ging gerade nicht.";
    return;
  }
  if (lauf !== rewindLauf) return;   // Blatt zu oder Karte gewechselt, abgebrochen ist schon
  $("rewind-titel").textContent = "Was soll passieren?";
  $("rewind-text").textContent = `Zurück vor die Nachricht „${a.nachricht.slice(0, 120)}“. Alles danach wird entfernt.`;
  a.optionen.forEach((o) => {
    const nein = /^never mind/i.test(o.original);
    $("rewind-liste").appendChild(rewindKnopf(o.text, "", async () => {
      try {
        if (lauf !== rewindLauf) return;
        const r = await (await api(`/sessions/${name}/rewind/ausfuehren`, { method: "POST", body: JSON.stringify({ nr: o.nr }) })).json();
        if (lauf !== rewindLauf) return;
        rewindOffen = false;
        $("rewind-blatt").hidden = true;
        melde(r.getan ? "Zurückgespult. Die Nachricht steht wieder im Eingabefeld." : "Nichts geändert.");
      } catch (err) {
        melde(err.message || "Das ging gerade nicht.");
      }
    }, !nein && /^restore/i.test(o.original)));
  });
}
// Zweimal Esc kurz hintereinander öffnet das Zurückspulen, so wie in Claude Code.
let letztesEsc = 0;
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const jetzt = Date.now();
  const zweites = jetzt - letztesEsc < 600;
  letztesEsc = jetzt;
  if (!zweites || !aktuelleSitzung) return;
  const k = $("knopf-abbrechen-arbeit");
  if ((k && !k.hidden) || [...document.querySelectorAll(".blatt")].some((b) => !b.hidden)) return;
  if (e.target.id === "verlauf-suchfeld") return;
  rewindOeffnen();
});


// --- Dateibaum zum Lesen (Monitor-Baustein 8, Roli 02.11.2026 „11. Ja“) -----------------
// Rechte Spalte: Ordner des Kartenordners klappen beim Antippen auf, eine Datei öffnet ein Blatt
// (Markdown gesetzt, sonst als Text). Nur lesen. Der Server liefert nie Inhalt von Zugangsdaten.
let baumFuer = "";
let dateiLauf = 0;       // zählt hoch, damit eine alte Datei-Antwort aufgibt
function baumZeile(e, pfad, tiefe, name) {
  const z = document.createElement("div");
  z.className = "zh-baumzeile";
  z.style.paddingLeft = (tiefe * 0.9) + "rem";
  const k = document.createElement("button");
  k.type = "button";
  k.className = "zh-baumknopf";
  k.textContent = (e.ordner ? "▸ " : "· ") + e.name + (e.geheim ? "  (geschützt)" : "");
  z.append(k);
  const kinder = document.createElement("div");
  kinder.hidden = true;
  const box = document.createElement("div");
  box.append(z, kinder);
  k.addEventListener("click", async () => {
    const rel = pfad ? pfad + "/" + e.name : e.name;
    if (e.ordner) {
      if (!kinder.hidden) { kinder.hidden = true; k.textContent = "▸ " + e.name; return; }
      k.textContent = "▾ " + e.name;
      kinder.hidden = false;
      if (!kinder.dataset.geladen) { kinder.dataset.geladen = "1"; await baumFuellen(kinder, rel, tiefe + 1, name); }
    } else {
      dateiOeffnen(rel, e, name);
    }
  });
  return box;
}
// Der Baum gehört der Karte, für die er geholt wurde: Der Name wandert in jede
// Zeile mit, statt beim Antippen die gerade offene Karte zu nehmen.
async function baumFuellen(ziel, rel, tiefe, name) {
  if (!nochOffen(name)) return;
  let d;
  try { d = await (await api(`/sessions/${encodeURIComponent(name)}/dateien?pfad=${encodeURIComponent(rel)}`)).json(); }
  catch { if (nochOffen(name)) ziel.textContent = "Nicht lesbar."; return; }
  if (!nochOffen(name)) return;      // inzwischen andere Karte offen
  ziel.replaceChildren();
  if (!d.ok || !d.eintraege.length) {
    const l = document.createElement("p"); l.className = "zh-leer"; l.textContent = "Leer."; ziel.append(l); return;
  }
  for (const e of d.eintraege) ziel.append(baumZeile(e, rel, tiefe, name));
  if (d.gekuerzt) { const l = document.createElement("p"); l.className = "zh-leer"; l.textContent = "Liste gekürzt."; ziel.append(l); }
}
function zurHandDateien() {
  if ($("zur-hand").hidden || !aktuelleSitzung) return;
  if (baumFuer === aktuelleSitzung.name) return;
  baumFuer = aktuelleSitzung.name;
  $("zh-dateien-baum").replaceChildren();    // der Baum der vorigen Karte verschwindet sofort
  baumFuellen($("zh-dateien-baum"), "", 0, baumFuer);
}
async function dateiOeffnen(rel, e, name) {
  if (!nochOffen(name)) return;
  const lauf = ++dateiLauf;
  $("datei-titel").textContent = rel;
  const ziel = $("datei-inhalt");
  ziel.replaceChildren();
  $("datei-blatt").hidden = false;
  if (e.geheim) { ziel.textContent = "Diese Datei kann Zugangsdaten enthalten, ihr Inhalt wird nie angezeigt."; return; }
  let d;
  try { d = await (await api(`/sessions/${encodeURIComponent(name)}/dateien/inhalt?pfad=${encodeURIComponent(rel)}`)).json(); }
  catch { if (lauf === dateiLauf) ziel.textContent = "Konnte die Datei nicht laden."; return; }
  if (lauf !== dateiLauf) return;    // inzwischen andere Datei oder andere Karte
  if (!d.ok) { ziel.textContent = "Datei nicht gefunden."; return; }
  if (d.geheim) { ziel.textContent = "Diese Datei kann Zugangsdaten enthalten, ihr Inhalt wird nie angezeigt."; return; }
  if (d.binaer) { ziel.textContent = `Keine Textdatei (${d.groesse} Bytes), wird nicht angezeigt.`; return; }
  if (/\.md$/i.test(rel)) { schreibe(ziel, d.text); }
  else { const pre = document.createElement("pre"); pre.className = "datei-text"; pre.textContent = d.text; ziel.append(pre); }
  if (d.gekuerzt) { const h = document.createElement("p"); h.className = "zh-leer"; h.textContent = "Nur der Anfang der Datei ist zu sehen."; ziel.append(h); }
}
$("datei-schatten").addEventListener("click", () => { $("datei-blatt").hidden = true; dateiLauf++; });
$("datei-schliessen").addEventListener("click", () => { $("datei-blatt").hidden = true; dateiLauf++; });

// Kaira-Knopf: öffnet die Kaira-Seite in einem eigenen Fenster (am Handy ein neuer Tab). Als Rahmen in der
// App ging es nicht: das Anmelde-Cookie des Werkstatt-Tors kommt im Rahmen nicht an (Roli 02.11. 16:11, 16:14 „1. Ja“).
(function kairaKnopf() {
  const knoepfe = [$("knopf-kaira"), $("knopf-kaira-liste")];
  let adresse = "";
  knoepfe.forEach((k) => k.addEventListener("click", () => {
    if (!adresse) return;
    const w = window.open(adresse, "kaira-fenster", "popup=yes,width=400,height=680");
    if (w) w.focus();
    else melde("Der Browser hat das Kaira-Fenster gesperrt. Bitte Pop-ups für diese Seite erlauben.");
  }));
  (async () => {
    let d;
    try { d = await (await api("/kaira-fenster")).json(); } catch { return; }
    if (!d || !d.url) return;
    adresse = d.url;
    knoepfe.forEach((k) => { k.hidden = false; });
  })();
})();


// --- V262: Skill-Auswahl beim Tippen von „/“ im Eingabefeld ------------------------
// Roli 23.11. 00:05/00:09: wie in der Claude-App öffnet „/“ eine Liste, „code guard“ findet
// code-guard. Ein Tipp trägt „/name “ ins Feld ein.
(() => {
  const feld = $("eingabe"), box = $("schraeg-liste");
  if (!feld || !box) return;
  // Eingebaute Befehle von Claude Code (Roli 23.11. 00:19, „45. Ja“), mit deutscher Kurzerklärung.
  const EINGEBAUT = [
    ["clear", "Neues Gespräch beginnen, der Verlauf wird geleert"],
    ["compact", "Gespräch zusammenfassen, um Platz im Kontext zu schaffen"],
    ["model", "Modell wechseln"],
    ["resume", "Ein früheres Gespräch fortsetzen"],
    ["rewind", "Gespräch oder Änderungen auf einen früheren Punkt zurücksetzen"],
    ["context", "Zeigt, wie voll der Kontext ist"],
    ["cost", "Zeigt Verbrauch und Kosten dieser Sitzung"],
    ["usage", "Zeigt die Nutzungsgrenzen des Abos"],
    ["status", "Zeigt Version, Konto und Verbindungen"],
    ["doctor", "Prüft die Installation auf Probleme"],
    ["config", "Einstellungen öffnen"],
    ["permissions", "Erlaubnisregeln für Werkzeuge ansehen und ändern"],
    ["memory", "Gedächtnisdateien (CLAUDE.md) bearbeiten"],
    ["init", "CLAUDE.md für dieses Projekt anlegen"],
    ["mcp", "MCP-Verbindungen verwalten"],
    ["agents", "Unteragenten verwalten"],
    ["hooks", "Hooks ansehen"],
    ["review", "Eine Änderung oder einen Pull Request prüfen"],
    ["security-review", "Änderungen auf Sicherheitslücken prüfen"],
    ["add-dir", "Weiteren Ordner zum Arbeiten freigeben"],
    ["export", "Gespräch als Text exportieren"],
    ["help", "Hilfe und Befehlsübersicht"],
    ["login", "Anmelden"],
    ["logout", "Abmelden"],
    ["vim", "Vim-Bedienung ein- oder ausschalten"],
    ["output-style", "Ausgabestil wählen"],
    ["todos", "Aufgabenliste ansehen"],
    ["release-notes", "Neuerungen der Version ansehen"],
  ].map(([n, b]) => ({ id: "eingebaut/" + n, original_name: n, name: "", befehl: "/" + n,
                      beschreibung: b, eingebaut: true }));
  const alle = () => {
    const da = new Set(skills.map((x) => x.befehl));
    return [...skills, ...EINGEBAUT.filter((x) => !da.has(x.befehl))];
  };
  let laedt = false;
  async function skillsSichern() {
    if (skills.length || laedt) return;
    laedt = true;
    try { skills = await (await api("/skills")).json(); } catch { /* dann bleibt die Liste leer */ }
    laedt = false;
    auffrischen();
  }
  function auffrischen() {
    const w = feld.value;
    if (!w.startsWith("/") || w.includes("\n")) { box.hidden = true; return; }
    if (!skills.length) { skillsSichern(); box.hidden = true; return; }
    // Steht schon ein vollständiger Skill-Name mit Leerzeichen da, ist die Wahl getroffen.
    const erst = w.match(/^(\/\S+)\s/);
    if (erst && alle().some((s) => s.befehl === erst[1])) { box.hidden = true; return; }
    const suche = w.slice(1);
    const favs = new Set(favoritenLesen()), benutzt = benutztLesen();
    const rang = (s) => (favs.has(s.id) ? 0 : benutzt[s.id] ? 1 : 2);
    // Treffer im Namen vor Treffern nur in der Beschreibung, Namensanfang ganz vorn.
    const q = _glatt(suche).replace(/ /g, "");
    const namensRang = (x) => { const n = _glatt(skillName(x)).replace(/ /g, ""); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : 2; };
    const treffer = alle().filter((s) => skillTrifft(s, suche))
      .sort((a, b) => rang(a) - rang(b) || (benutzt[b.id] || 0) - (benutzt[a.id] || 0) || namensRang(a) - namensRang(b) || (b.eingebaut ? 1 : 0) - (a.eingebaut ? 1 : 0))
      .slice(0, 40);
    if (!treffer.length) { box.hidden = true; return; }
    box.replaceChildren(...treffer.map((s) => {
      const k = document.createElement("button");
      k.type = "button";
      k.className = "schraeg-eintrag";
      const n = document.createElement("span"); n.className = "schraeg-name"; n.textContent = "/" + skillName(s);
      const b = document.createElement("span"); b.className = "schraeg-text"; b.textContent = skillText(s) || "";
      k.append(n, b);
      k.addEventListener("click", () => {
        feld.value = s.befehl + " ";
        benutztMerken(s.id);
        box.hidden = true;
        feld.dispatchEvent(new Event("input", { bubbles: true }));
        feld.focus();
      });
      return k;
    }));
    box.hidden = false;
    box.scrollTop = 0;
  }
  // Das Tippen soll nicht den Fokus verlieren, bevor der Tipp ankommt.
  box.addEventListener("mousedown", (e) => e.preventDefault());
  feld.addEventListener("input", auffrischen);
  feld.addEventListener("keydown", (e) => { if (e.key === "Escape" && !box.hidden) { box.hidden = true; e.stopPropagation(); } });
})();
