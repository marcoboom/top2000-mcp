#!/usr/bin/env python3
"""Verrijk de artiesten in de Top 2000-database met metadata uit MusicBrainz.

Twee stappen:

    python3 musicbrainz.py ophalen   <top2000.sqlite> <musicbrainz_cache.json>
    python3 musicbrainz.py toepassen <top2000.sqlite> <musicbrainz_cache.json> [rapport.md]

`ophalen` zoekt elke artiest op in de MusicBrainz API (maximaal 1 verzoek per
seconde, zoals MusicBrainz vraagt) en bewaart een compacte uitsnede per artiest
in de cache, met de artiest-sleutel als index. Het script is hervatbaar: wat al
in de cache staat wordt overgeslagen. Met --plaatsen volgt een extra ronde die
het land van geboorte- en oprichtingsplaatsen opzoekt. Met --opnieuw <sleutel> haal je één
artiest opnieuw op.

`toepassen` leest alleen de cache (geen netwerk) en schrijft de tabellen
artiest_mb, artiest_genre en artiest_lid plus de views v_artiest_spel en
v_nummer_spel. Omdat de cache op de artiest-sleutel staat, overleeft hij een
herbouw van de database met import_top2000.py.

Alleen de standaardbibliotheek van Python 3.10+ is nodig.
"""

from __future__ import annotations

import argparse
import base64
import collections
import datetime
import http.client
import json
import os
import re
import ssl
import sqlite3
import sys
import time
import unicodedata
import urllib.parse

API = "https://musicbrainz.org/ws/2"
USER_AGENT = "top2000-mcp/0.2 ( https://github.com/marcoboom/top2000-mcp )"
PAUZE = 1.0  # seconden tussen verzoeken (MusicBrainz staat max. 1 per seconde toe)

# Handmatige correcties: artiest-sleutel -> MBID, of None voor "geen match".
# Na aanpassen: `ophalen --opnieuw <sleutel>` en daarna `toepassen`.
MBID_CORRECTIES: dict[str, str | None] = {}

TYPE_NL = {
    "Person": "persoon",
    "Group": "groep",
    "Orchestra": "orkest",
    "Choir": "koor",
    "Character": "personage",
    "Other": "anders",
}
GESLACHT_NL = {"Male": "man", "Female": "vrouw", "Non-binary": "non-binair", "Other": "anders"}

# ISO 3166-1 -> (Nederlandse naam, werelddeel)
LANDEN = {
    "NL": ("Nederland", "Europa"), "BE": ("België", "Europa"), "GB": ("Verenigd Koninkrijk", "Europa"),
    "IE": ("Ierland", "Europa"), "DE": ("Duitsland", "Europa"), "FR": ("Frankrijk", "Europa"),
    "SE": ("Zweden", "Europa"), "NO": ("Noorwegen", "Europa"), "DK": ("Denemarken", "Europa"),
    "FI": ("Finland", "Europa"), "IS": ("IJsland", "Europa"), "IT": ("Italië", "Europa"),
    "ES": ("Spanje", "Europa"), "PT": ("Portugal", "Europa"), "AT": ("Oostenrijk", "Europa"),
    "CH": ("Zwitserland", "Europa"), "GR": ("Griekenland", "Europa"), "PL": ("Polen", "Europa"),
    "CZ": ("Tsjechië", "Europa"), "HU": ("Hongarije", "Europa"), "RU": ("Rusland", "Europa"),
    "UA": ("Oekraïne", "Europa"), "LU": ("Luxemburg", "Europa"), "XE": ("Europa", "Europa"),
    "RO": ("Roemenië", "Europa"), "HR": ("Kroatië", "Europa"), "RS": ("Servië", "Europa"),
    "YU": ("Joegoslavië", "Europa"), "SU": ("Sovjet-Unie", "Europa"), "XG": ("Oost-Duitsland", "Europa"),
    "US": ("Verenigde Staten", "Noord-Amerika"), "CA": ("Canada", "Noord-Amerika"),
    "MX": ("Mexico", "Noord-Amerika"), "JM": ("Jamaica", "Noord-Amerika"), "CU": ("Cuba", "Noord-Amerika"),
    "TT": ("Trinidad en Tobago", "Noord-Amerika"), "BB": ("Barbados", "Noord-Amerika"),
    "PR": ("Puerto Rico", "Noord-Amerika"), "BS": ("Bahama's", "Noord-Amerika"),
    "BR": ("Brazilië", "Zuid-Amerika"), "AR": ("Argentinië", "Zuid-Amerika"), "CO": ("Colombia", "Zuid-Amerika"),
    "CL": ("Chili", "Zuid-Amerika"), "SR": ("Suriname", "Zuid-Amerika"), "VE": ("Venezuela", "Zuid-Amerika"),
    "AW": ("Aruba", "Noord-Amerika"), "CW": ("Curaçao", "Noord-Amerika"), "AN": ("Nederlandse Antillen", "Noord-Amerika"),
    "AU": ("Australië", "Oceanië"), "NZ": ("Nieuw-Zeeland", "Oceanië"),
    "ZA": ("Zuid-Afrika", "Afrika"), "NG": ("Nigeria", "Afrika"), "SN": ("Senegal", "Afrika"),
    "ML": ("Mali", "Afrika"), "CV": ("Kaapverdië", "Afrika"), "MA": ("Marokko", "Afrika"),
    "DZ": ("Algerije", "Afrika"), "EG": ("Egypte", "Afrika"), "GH": ("Ghana", "Afrika"),
    "CM": ("Kameroen", "Afrika"), "ZW": ("Zimbabwe", "Afrika"), "KE": ("Kenia", "Afrika"),
    "JP": ("Japan", "Azië"), "KR": ("Zuid-Korea", "Azië"), "CN": ("China", "Azië"), "IN": ("India", "Azië"),
    "ID": ("Indonesië", "Azië"), "IL": ("Israël", "Azië"), "TR": ("Turkije", "Azië"), "IR": ("Iran", "Azië"),
    "LB": ("Libanon", "Azië"), "PH": ("Filipijnen", "Azië"), "HK": ("Hongkong", "Azië"), "TW": ("Taiwan", "Azië"),
    "XW": ("Wereldwijd", None),
}

# Relaties tussen artiesten die bandlidmaatschap betekenen
LID_RELATIES = {"member of band"}


# ---------------------------------------------------------------------------
# Hulpfuncties

def sleutel(tekst: str) -> str:
    """Zelfde idee als import_top2000.py: kleine letters, zonder accenten, lidwoord en leestekens."""
    t = unicodedata.normalize("NFKD", tekst or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = t.replace("&", " and ").replace("+", " and ")
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    woorden = [w for w in t.split() if w not in ("the", "de", "and", "en")]
    return "".join(woorden)


def lucene(tekst: str) -> str:
    return '"' + tekst.replace("\\", "\\\\").replace('"', '\\"') + '"'


def schone_titel(titel: str) -> str:
    """Haal toevoegingen tussen haakjes weg: 'Imagine (Albumversie)' -> 'Imagine'."""
    t = re.sub(r"\s*[\(\[][^)\]]*[\)\]]\s*", " ", titel).strip()
    return t or titel


class Api:
    """Eén blijvende HTTPS-verbinding (ook via een proxy), met nette wachttijd en herhaalpogingen."""

    def __init__(self) -> None:
        self.laatste = 0.0
        self.aantal = 0
        self.fouten: collections.Counter[str] = collections.Counter()
        self.conn: http.client.HTTPSConnection | None = None

    def _verbind(self) -> http.client.HTTPSConnection:
        host = urllib.parse.urlparse(API).hostname
        ctx = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE") or None)
        proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
        if proxy:
            # CONNECT-tunnel via de proxy; TLS gaat daarna direct naar MusicBrainz.
            pu = urllib.parse.urlparse(proxy)
            conn = http.client.HTTPSConnection(pu.hostname, pu.port or 80, context=ctx, timeout=30)
            headers = {}
            if pu.username:
                cred = f"{urllib.parse.unquote(pu.username)}:{urllib.parse.unquote(pu.password or '')}"
                headers["Proxy-Authorization"] = "Basic " + base64.b64encode(cred.encode()).decode()
            conn.set_tunnel(host, 443, headers=headers)
            return conn
        return http.client.HTTPSConnection(host, 443, context=ctx, timeout=30)

    def get(self, pad: str, **params: str) -> dict | None:
        params["fmt"] = "json"
        pad_q = f"{urllib.parse.urlparse(API).path}/{pad}?{urllib.parse.urlencode(params)}"
        for poging in range(10):
            wacht = self.laatste + PAUZE - time.monotonic()
            if wacht > 0:
                time.sleep(wacht)
            self.laatste = time.monotonic()
            self.aantal += 1
            try:
                if self.conn is None:
                    self.conn = self._verbind()
                self.conn.request("GET", pad_q, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
                r = self.conn.getresponse()
                body = r.read()
                if r.getheader("Connection", "").lower() == "close":
                    self.conn.close()
                    self.conn = None
            except (OSError, http.client.HTTPException) as e:
                self.fouten[type(e).__name__] += 1
                if self.conn:
                    self.conn.close()
                self.conn = None
                time.sleep(min(30, 2 * (poging + 1)))
                continue
            if r.status == 200:
                return json.loads(body)
            if r.status == 404:
                return None
            if r.status in (429, 500, 502, 503, 504):
                self.fouten[str(r.status)] += 1
                time.sleep(min(30, 2 * (poging + 1)))
                continue
            raise RuntimeError(f"MusicBrainz gaf HTTP {r.status} voor {pad_q}")
        raise RuntimeError(f"MusicBrainz bleef weigeren: {pad_q}")


# ---------------------------------------------------------------------------
# Ophalen

def artiesten_met_titels(db: sqlite3.Connection) -> list[dict]:
    rijen = db.execute("SELECT id, naam, sleutel FROM artiest ORDER BY id").fetchall()
    aliassen = collections.defaultdict(set)
    for aid, alias in db.execute("SELECT artiest_id, alias FROM artiest_alias"):
        aliassen[aid].add(alias)
    titels = collections.defaultdict(list)
    for aid, titel in db.execute(
        """SELECT na.artiest_id, s.titel FROM nummer_artiest na
           JOIN v_nummer_stats s ON s.nummer_id = na.nummer_id
           ORDER BY na.artiest_id, (na.rol = 'hoofd') DESC, s.aantal_noteringen DESC, s.hoogste_positie"""
    ):
        titels[aid].append(titel)
    return [
        {"id": aid, "naam": naam, "sleutel": sl, "aliassen": sorted(aliassen[aid] | {naam}), "titels": titels[aid]}
        for aid, naam, sl in rijen
    ]


def naam_past(mb_namen: list[str], onze_sleutels: set[str]) -> bool:
    return any(sleutel(n) in onze_sleutels for n in mb_namen if n)


def zoek_via_opnames(api: Api, artiest: dict) -> tuple[str | None, str]:
    """Zoek opnames van (titel, artiest) en kies de artiest-MBID die het vaakst past."""
    onze = {sleutel(a) for a in artiest["aliassen"]}
    stemmen: collections.Counter[str] = collections.Counter()
    for titel in artiest["titels"][:3]:
        q = f"recording:{lucene(schone_titel(titel))} AND artist:{lucene(artiest['naam'])}"
        res = api.get("recording/", query=q, limit="15") or {}
        for rec in res.get("recordings", []):
            if rec.get("score", 0) < 70:
                continue
            for ac in rec.get("artist-credit", []):
                if not isinstance(ac, dict) or "artist" not in ac:
                    continue
                a = ac["artist"]
                if naam_past([a.get("name"), ac.get("name"), a.get("sort-name")], onze):
                    stemmen[a["id"]] += 1
        top = stemmen.most_common(2)
        if top and top[0][1] >= 2 and (len(top) == 1 or top[1][1] * 2 <= top[0][1]):
            break
    if not stemmen:
        return None, ""
    top = stemmen.most_common(2)
    if len(top) > 1 and top[1][1] * 2 > top[0][1]:
        return top[0][0], "opname_twijfel"
    return top[0][0], "opname"


def zoek_via_artiestnaam(api: Api, artiest: dict) -> tuple[str | None, str]:
    onze = {sleutel(a) for a in artiest["aliassen"]}
    res = api.get("artist/", query=f"artist:{lucene(artiest['naam'])}", limit="10") or {}
    exact, via_alias = [], []
    for a in res.get("artists", []):
        if a.get("score", 0) < 80:
            continue
        if naam_past([a.get("name")], onze):
            exact.append(a)
        elif naam_past([a.get("sort-name")] + [x.get("name") for x in a.get("aliases", []) or []], onze):
            via_alias.append(a)
    if len(exact) == 1 and not via_alias:
        return exact[0]["id"], "naam"
    kandidaten = exact + via_alias
    if not kandidaten:
        return None, ""
    return kandidaten[0]["id"], "naam_twijfel"


def compact(a: dict) -> dict:
    """Bewaar alleen wat we gebruiken uit een artist-lookup."""
    def gebied(x):
        if not x:
            return None
        return {"id": x.get("id"), "naam": x.get("name"), "iso": (x.get("iso-3166-1-codes") or [None])[0]}

    leden = []
    for r in a.get("relations", []):
        if r.get("type") not in LID_RELATIES or "artist" not in r:
            continue
        leden.append({
            "richting": "lid" if r.get("direction") == "backward" else "groep",
            "mbid": r["artist"]["id"],
            "naam": r["artist"]["name"],
            "type": r["artist"].get("type"),
            "begin": r.get("begin"),
            "eind": r.get("end"),
            "gestopt": bool(r.get("ended")),
            "attributen": r.get("attributes") or [],
        })
    genres = sorted(a.get("genres") or [], key=lambda g: -g.get("count", 0))
    tags = sorted([t for t in a.get("tags") or [] if t.get("count", 0) > 0], key=lambda t: -t["count"])
    ls = a.get("life-span") or {}
    return {
        "mbid": a["id"],
        "naam": a.get("name"),
        "sorteernaam": a.get("sort-name"),
        "toelichting": a.get("disambiguation") or None,
        "type": a.get("type"),
        "geslacht": a.get("gender"),
        "land": a.get("country"),
        "gebied": gebied(a.get("area")),
        "begin_gebied": gebied(a.get("begin-area")),
        "eind_gebied": gebied(a.get("end-area")),
        "begin": ls.get("begin"),
        "eind": ls.get("end"),
        "gestopt": bool(ls.get("ended")),
        "genres": [[g["name"], g.get("count", 0)] for g in genres[:10]],
        "tags": [[t["name"], t["count"]] for t in tags[:10]],
        "leden": leden,
    }


def land_van_gebied(api: Api, gebieden: dict, area_id: str | None, diepte: int = 0) -> str | None:
    """Loop de 'part of'-keten omhoog tot een gebied met een ISO-landcode."""
    if not area_id or diepte > 6:
        return None
    if area_id not in gebieden:
        a = api.get(f"area/{area_id}", inc="area-rels")
        if a is None:
            gebieden[area_id] = {"iso": None, "ouder": None}
        else:
            ouder = next((r["area"]["id"] for r in a.get("relations", [])
                          if r.get("type") == "part of" and r.get("direction") == "backward" and "area" in r), None)
            gebieden[area_id] = {"naam": a.get("name"), "iso": (a.get("iso-3166-1-codes") or [None])[0], "ouder": ouder}
    g = gebieden[area_id]
    if g.get("iso"):
        return g["iso"]
    return land_van_gebied(api, gebieden, g.get("ouder"), diepte + 1)


def bewaar(pad: str, cache: dict) -> None:
    tmp = pad + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, pad)


def haal_artiest(api: Api, art: dict) -> dict:
    s = art["sleutel"]
    if s in MBID_CORRECTIES:
        mbid, methode = MBID_CORRECTIES[s], "handmatig"
    else:
        # Eerst op naam (snel). Alleen bij een unieke exacte naam nemen we die direct;
        # anders beslissen de opnames van de Top 2000-nummers (trager, maar eenduidig).
        mbid, methode = zoek_via_artiestnaam(api, art)
        if methode != "naam":
            via_opname, m2 = zoek_via_opnames(api, art)
            if via_opname:
                mbid, methode = via_opname, m2
    item = {"naam": art["naam"], "methode": methode or "geen", "opgehaald": datetime.date.today().isoformat()}
    if mbid:
        a = api.get(f"artist/{mbid}", inc="genres+tags+artist-rels")
        if a:
            item["mb"] = compact(a)
    return item


def ophalen(db_pad: str, cache_pad: str, opnieuw: list[str], limiet: int | None, plaatsen: bool) -> None:
    db = sqlite3.connect(db_pad)
    cache = {"artiesten": {}, "gebieden": {}}
    if os.path.exists(cache_pad):
        with open(cache_pad, encoding="utf-8") as f:
            cache = json.load(f)
    for s in opnieuw:
        cache["artiesten"].pop(s, None)
    api = Api()
    artiesten = artiesten_met_titels(db)
    todo = [a for a in artiesten if a["sleutel"] not in cache["artiesten"]]
    if limiet:
        todo = todo[:limiet]
    print(f"{len(artiesten)} artiesten, {len(todo)} nog op te halen", flush=True)
    for i, art in enumerate(todo, 1):
        s = art["sleutel"]
        try:
            item = haal_artiest(api, art)
        except RuntimeError as e:
            print(f"  overgeslagen (probeer later opnieuw): {art['naam']}: {e}", flush=True)
            continue
        cache["artiesten"][s] = item
        if i % 10 == 0 or i == len(todo):
            bewaar(cache_pad, cache)
            print(f"  {i}/{len(todo)} ({api.aantal} verzoeken, fouten {dict(api.fouten)}) laatste: {art['naam']} -> {item['methode']}", flush=True)
    bewaar(cache_pad, cache)
    if not plaatsen:
        print("Klaar. (Landen van geboorte-/oprichtingsplaatsen: draai opnieuw met --plaatsen)", flush=True)
        return

    # Tweede ronde: land bepalen voor geboorte-/oprichtingsplaats en voor artiesten zonder land.
    nodig = []
    for item in cache["artiesten"].values():
        mb = item.get("mb")
        if not mb:
            continue
        for veld in ("begin_gebied", "gebied"):
            g = mb.get(veld)
            if g and not g.get("iso") and "land" not in g:
                nodig.append(g)
    print(f"Landen opzoeken voor {len(nodig)} plaatsen", flush=True)
    for i, g in enumerate(nodig, 1):
        try:
            g["land"] = land_van_gebied(api, cache["gebieden"], g["id"])
        except RuntimeError as e:
            print(f"  plaats overgeslagen: {e}", flush=True)
        if i % 25 == 0 or i == len(nodig):
            bewaar(cache_pad, cache)
            print(f"  {i}/{len(nodig)} ({api.aantal} verzoeken)", flush=True)
    bewaar(cache_pad, cache)
    print("Klaar.", flush=True)


# ---------------------------------------------------------------------------
# Toepassen

SCHEMA = """
DROP VIEW IF EXISTS v_nummer_spel;
DROP VIEW IF EXISTS v_artiest_spel;
DROP TABLE IF EXISTS artiest_lid;
DROP TABLE IF EXISTS artiest_genre;
DROP TABLE IF EXISTS artiest_mb;

-- Eén rij per artiest uit de Top 2000; mbid is NULL als er geen match is.
CREATE TABLE artiest_mb (
    artiest_id      INTEGER PRIMARY KEY REFERENCES artiest(id),
    mbid            TEXT,
    match_methode   TEXT NOT NULL,      -- opname, naam, *_twijfel, handmatig, geen
    mb_naam         TEXT,
    toelichting     TEXT,               -- disambiguation uit MusicBrainz
    soort           TEXT,               -- persoon, groep, orkest, koor, personage, anders
    solo_of_groep   TEXT,               -- solo (persoon) of groep (groep/orkest/koor)
    geslacht        TEXT,               -- man, vrouw, non-binair, anders (alleen personen)
    land_code       TEXT,               -- ISO 3166-1, land van de artiest
    land            TEXT,               -- Nederlandse naam
    werelddeel      TEXT,
    gebied          TEXT,               -- 'area' uit MusicBrainz (land, regio of stad)
    begin_plaats    TEXT,               -- geboorteplaats of plaats van oprichting
    begin_land_code TEXT,
    begin_land      TEXT,
    begindatum      TEXT,               -- geboren (persoon) of opgericht (groep), YYYY[-MM[-DD]]
    einddatum       TEXT,               -- overleden (persoon) of opgeheven (groep)
    beginjaar       INTEGER,
    eindjaar        INTEGER,
    gestopt         INTEGER NOT NULL DEFAULT 0,  -- 1 = overleden of opgeheven
    aantal_leden    INTEGER,            -- groepen: aantal (oud-)leden in MusicBrainz
    hoofdgenre      TEXT
);

CREATE TABLE artiest_genre (
    artiest_id      INTEGER NOT NULL REFERENCES artiest(id),
    genre           TEXT NOT NULL,
    stemmen         INTEGER NOT NULL,
    volgorde        INTEGER NOT NULL,   -- 1 = meeste stemmen
    PRIMARY KEY (artiest_id, genre)
);

-- Bandlidmaatschap. Van een groep staan de leden hier; van een solo-artiest
-- de groepen waarin hij of zij speelde. lid_artiest_id / groep_artiest_id
-- verwijzen naar artiest als die persoon of groep zelf in de Top 2000 staat.
CREATE TABLE artiest_lid (
    groep_mbid        TEXT NOT NULL,
    groep_naam        TEXT NOT NULL,
    groep_artiest_id  INTEGER REFERENCES artiest(id),
    lid_mbid          TEXT NOT NULL,
    lid_naam          TEXT NOT NULL,
    lid_artiest_id    INTEGER REFERENCES artiest(id),
    begin             TEXT,
    eind              TEXT,
    gestopt           INTEGER NOT NULL DEFAULT 0,
    origineel_lid     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (groep_mbid, lid_mbid, begin)
);
CREATE INDEX idx_artiest_lid_lid ON artiest_lid(lid_artiest_id);
CREATE INDEX idx_artiest_lid_groep ON artiest_lid(groep_artiest_id);

-- Eigenschappen per artiest voor een 'Wie is het'-spel.
CREATE VIEW v_artiest_spel AS
SELECT a.id AS artiest_id, a.naam, m.mbid, m.match_methode, m.soort, m.solo_of_groep, m.geslacht,
       m.land, m.werelddeel, COALESCE(m.begin_land, m.land) AS afkomst, m.begin_plaats,
       m.beginjaar, m.eindjaar, m.gestopt,
       CASE WHEN m.soort = 'persoon' THEN m.beginjaar END AS geboortejaar,
       CASE WHEN m.soort = 'persoon' THEN m.gestopt END AS overleden,
       CASE WHEN m.soort <> 'persoon' THEN m.beginjaar END AS opgericht,
       CASE WHEN m.soort <> 'persoon' THEN m.gestopt END AS opgeheven,
       m.aantal_leden, m.hoofdgenre,
       (SELECT group_concat(genre, ', ') FROM (SELECT genre FROM artiest_genre g
          WHERE g.artiest_id = a.id ORDER BY volgorde LIMIT 3)) AS genres,
       s.aantal_nummers, s.aantal_noteringen, s.hoogste_positie,
       (SELECT MIN(nu.releasejaar) FROM nummer_artiest na JOIN nummer nu ON nu.id = na.nummer_id
          WHERE na.artiest_id = a.id) AS eerste_releasejaar,
       (SELECT MAX(nu.releasejaar) FROM nummer_artiest na JOIN nummer nu ON nu.id = na.nummer_id
          WHERE na.artiest_id = a.id) AS laatste_releasejaar
FROM artiest a
LEFT JOIN artiest_mb m ON m.artiest_id = a.id
LEFT JOIN v_artiest_stats s ON s.artiest_id = a.id;

-- Eén rij per nummer met de eigenschappen van de eerstgenoemde hoofdartiest.
CREATE VIEW v_nummer_spel AS
SELECT ns.nummer_id, ns.titel, ns.artiest, ns.releasejaar,
       (ns.releasejaar / 10) * 10 AS decennium,
       ns.aantal_noteringen, ns.hoogste_positie, ns.eerste_editie, ns.laatste_editie,
       (SELECT COUNT(*) FROM nummer_artiest x WHERE x.nummer_id = ns.nummer_id) > 1 AS samenwerking,
       v.artiest_id, v.soort, v.solo_of_groep, v.geslacht, v.land, v.werelddeel, v.afkomst,
       v.beginjaar AS artiest_beginjaar, v.eindjaar AS artiest_eindjaar, v.gestopt AS artiest_gestopt,
       v.geboortejaar, v.overleden, v.opgericht, v.opgeheven, v.aantal_leden, v.hoofdgenre, v.genres
FROM v_nummer_stats ns
JOIN nummer_artiest na ON na.nummer_id = ns.nummer_id AND na.volgorde = 1
JOIN v_artiest_spel v ON v.artiest_id = na.artiest_id;
"""


def jaar(datum: str | None) -> int | None:
    return int(datum[:4]) if datum and datum[:4].isdigit() else None


def landinfo(code: str | None) -> tuple[str | None, str | None]:
    if not code:
        return None, None
    return LANDEN.get(code, (code, None))


def toepassen(db_pad: str, cache_pad: str, rapport_pad: str | None) -> None:
    with open(cache_pad, encoding="utf-8") as f:
        cache = json.load(f)
    db = sqlite3.connect(db_pad)
    db.executescript(SCHEMA)
    artiesten = db.execute("SELECT id, naam, sleutel FROM artiest").fetchall()
    per_mbid: dict[str, int] = {}
    for aid, _, s in artiesten:
        mb = cache["artiesten"].get(s, {}).get("mb")
        if mb:
            per_mbid.setdefault(mb["mbid"], aid)

    tellers: collections.Counter[str] = collections.Counter()
    twijfel, geen, onbekende_landen = [], [], collections.Counter()
    dubbel = collections.defaultdict(list)
    for aid, naam, s in artiesten:
        item = cache["artiesten"].get(s)
        if not item:
            tellers["niet opgehaald"] += 1
            db.execute("INSERT INTO artiest_mb (artiest_id, match_methode) VALUES (?, 'niet_opgehaald')", (aid,))
            continue
        mb = item.get("mb")
        methode = item["methode"] if mb else "geen"
        tellers[methode] += 1
        if not mb:
            geen.append(naam)
            db.execute("INSERT INTO artiest_mb (artiest_id, match_methode) VALUES (?, ?)", (aid, methode))
            continue
        if methode.endswith("twijfel"):
            twijfel.append((naam, mb["naam"], mb.get("toelichting"), mb["mbid"]))
        dubbel[mb["mbid"]].append(naam)

        soort = TYPE_NL.get(mb.get("type"))
        solo = "solo" if soort == "persoon" else ("groep" if soort in ("groep", "orkest", "koor") else None)
        land_code = mb.get("land") or (mb.get("gebied") or {}).get("iso") or (mb.get("gebied") or {}).get("land")
        bg = mb.get("begin_gebied") or {}
        begin_code = bg.get("iso") or bg.get("land")
        land, deel = landinfo(land_code)
        begin_land, _ = landinfo(begin_code)
        for c in (land_code, begin_code):
            if c and c not in LANDEN:
                onbekende_landen[c] += 1
        leden = [l for l in mb.get("leden", []) if l["richting"] == "lid"]
        db.execute(
            """INSERT INTO artiest_mb VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (aid, mb["mbid"], methode, mb["naam"], mb.get("toelichting"), soort, solo,
             GESLACHT_NL.get(mb.get("geslacht")) if soort == "persoon" else None,
             land_code, land, deel, (mb.get("gebied") or {}).get("naam"), bg.get("naam"),
             begin_code, begin_land, mb.get("begin"), mb.get("eind"), jaar(mb.get("begin")), jaar(mb.get("eind")),
             int(mb.get("gestopt", False)), len({l["mbid"] for l in leden}) if solo == "groep" else None,
             mb["genres"][0][0] if mb.get("genres") else None),
        )
        for i, (g, n) in enumerate(mb.get("genres", []), 1):
            db.execute("INSERT OR IGNORE INTO artiest_genre VALUES (?,?,?,?)", (aid, g, n, i))
        for l in mb.get("leden", []):
            if l["richting"] == "lid":
                groep = (mb["mbid"], mb["naam"], aid)
                lid = (l["mbid"], l["naam"], per_mbid.get(l["mbid"]))
            else:
                groep = (l["mbid"], l["naam"], per_mbid.get(l["mbid"]))
                lid = (mb["mbid"], mb["naam"], aid)
            db.execute(
                "INSERT OR IGNORE INTO artiest_lid VALUES (?,?,?,?,?,?,?,?,?,?)",
                (*groep, *lid, l.get("begin"), l.get("eind"), int(l.get("gestopt", False)),
                 int("original" in l.get("attributen", []))),
            )
    db.commit()

    if rapport_pad:
        tot = len(artiesten)
        r = db.execute
        regels = [
            "# MusicBrainz-verrijking", "",
            f"Gemaakt op {datetime.date.today().isoformat()} uit `{os.path.basename(cache_pad)}`.", "",
            "## Matches", "", "| Methode | Aantal |", "|---|---|",
        ]
        regels += [f"| {k} | {v} |" for k, v in tellers.most_common()]
        regels += [f"| **totaal** | {tot} |", ""]
        regels += ["`opname`: gevonden via een opname van dat nummer (betrouwbaarst). `naam`: alleen via de artiestnaam. "
                   "`*_twijfel`: meerdere kandidaten, de beste is gekozen; graag nalopen.", ""]
        regels += ["## Dekking per eigenschap", "", "| Eigenschap | Gevuld |", "|---|---|"]
        for kol in ("soort", "geslacht", "land_code", "begin_land_code", "beginjaar", "hoofdgenre"):
            n = r(f"SELECT COUNT(*) FROM artiest_mb WHERE {kol} IS NOT NULL").fetchone()[0]
            regels.append(f"| {kol} | {n} ({n * 100 // tot}%) |")
        n = r("SELECT COUNT(*) FROM artiest_mb WHERE soort='persoon' AND geslacht IS NOT NULL").fetchone()[0]
        p = r("SELECT COUNT(*) FROM artiest_mb WHERE soort='persoon'").fetchone()[0]
        regels += [f"| geslacht (van personen) | {n} van {p} |", ""]
        regels += ["## Verdeling", ""]
        for kol in ("soort", "land", "werelddeel", "hoofdgenre"):
            regels += [f"**{kol}**: " + ", ".join(
                f"{w or 'onbekend'} {n}" for w, n in r(
                    f"SELECT {kol}, COUNT(*) n FROM artiest_mb GROUP BY 1 ORDER BY n DESC LIMIT 15")), ""]
        if onbekende_landen:
            regels += ["Landcodes zonder Nederlandse naam: " + ", ".join(f"{c} ({n})" for c, n in onbekende_landen.most_common()), ""]
        dubbels = {k: v for k, v in dubbel.items() if len(v) > 1}
        regels += [f"## Zelfde MusicBrainz-artiest voor meerdere Top 2000-artiesten ({len(dubbels)})", ""]
        regels += [f"- {', '.join(v)} → https://musicbrainz.org/artist/{k}" for k, v in sorted(dubbels.items(), key=lambda x: x[1])]
        regels += ["", f"## Twijfelgevallen ({len(twijfel)})", "", "| Top 2000 | MusicBrainz | Toelichting |", "|---|---|---|"]
        regels += [f"| {a} | [{b}](https://musicbrainz.org/artist/{m}) | {c or ''} |" for a, b, c, m in sorted(twijfel)]
        regels += ["", f"## Geen match ({len(geen)})", "", ", ".join(sorted(geen)), ""]
        with open(rapport_pad, "w", encoding="utf-8") as f:
            f.write("\n".join(regels))
    print(dict(tellers))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("stap", choices=["ophalen", "toepassen"])
    p.add_argument("db")
    p.add_argument("cache")
    p.add_argument("rapport", nargs="?")
    p.add_argument("--opnieuw", action="append", default=[], help="artiest-sleutel om opnieuw op te halen")
    p.add_argument("--limiet", type=int, help="maximaal zoveel artiesten ophalen (om te testen)")
    p.add_argument("--plaatsen", action="store_true",
                   help="ook het land van geboorte-/oprichtingsplaatsen opzoeken (extra ronde, ca. 1 verzoek per unieke plaats)")
    a = p.parse_args()
    if a.stap == "ophalen":
        ophalen(a.db, a.cache, a.opnieuw, a.limiet, a.plaatsen)
    else:
        toepassen(a.db, a.cache, a.rapport)


if __name__ == "__main__":
    sys.exit(main())
