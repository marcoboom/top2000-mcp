-- Top 2000 database: schema (SQLite 3.35+)
PRAGMA foreign_keys = ON;

-- Eén rij per jaarlijkse uitzending van de Top 2000.
CREATE TABLE editie (
    jaar            INTEGER PRIMARY KEY,          -- 1999..2025
    aantal_noteringen INTEGER NOT NULL,           -- altijd 2000 (gecontroleerd bij import)
    bron_tabblad    TEXT NOT NULL                 -- tabblad in de bron-Excel
);

-- Eén rij per individuele artiest of groep (na normalisatie en splitsing van samenwerkingen).
CREATE TABLE artiest (
    id              INTEGER PRIMARY KEY,
    naam            TEXT NOT NULL,                -- weergavenaam (meest recente spelling)
    sorteernaam     TEXT NOT NULL,                -- zonder lidwoord "The", voor sorteren
    sleutel         TEXT NOT NULL UNIQUE          -- genormaliseerde zoeksleutel (kleine letters, zonder accenten/"the"/leestekens)
);

-- Alle spellingen van een artiest zoals ze in de bron voorkomen (voor zoeken).
CREATE TABLE artiest_alias (
    artiest_id      INTEGER NOT NULL REFERENCES artiest(id),
    alias           TEXT NOT NULL,
    PRIMARY KEY (artiest_id, alias)
);

-- Eén rij per nummer (opname). Samengevoegd over alle edities heen.
CREATE TABLE nummer (
    id              INTEGER PRIMARY KEY,
    titel           TEXT NOT NULL,                -- weergavetitel (meest recente spelling)
    artiest_credit  TEXT NOT NULL,                -- artiestvermelding zoals op de lijst, bv. "Rihanna ft. Mikky Ekko"
    releasejaar     INTEGER,                      -- releasejaar volgens de meest recente notering
    titel_sleutel   TEXT NOT NULL,                -- genormaliseerde titel
    credit_sleutel  TEXT NOT NULL                 -- genormaliseerde artiestvermelding
);

-- Koppeling nummer <-> artiest (samenwerkingen: meerdere artiesten per nummer).
CREATE TABLE nummer_artiest (
    nummer_id       INTEGER NOT NULL REFERENCES nummer(id),
    artiest_id      INTEGER NOT NULL REFERENCES artiest(id),
    rol             TEXT NOT NULL CHECK (rol IN ('hoofd', 'featuring')),
    volgorde        INTEGER NOT NULL,             -- 1 = eerstgenoemde artiest
    PRIMARY KEY (nummer_id, artiest_id)
);

-- Eén rij per positie per editie: 27 x 2000 = 54.000 rijen.
CREATE TABLE notering (
    editie_jaar     INTEGER NOT NULL REFERENCES editie(jaar),
    positie         INTEGER NOT NULL CHECK (positie BETWEEN 1 AND 2000),
    nummer_id       INTEGER NOT NULL REFERENCES nummer(id),
    artiest_bron    TEXT NOT NULL,                -- artiest exact zoals in de Excel (opgeschoond: spaties/BOM)
    titel_bron      TEXT NOT NULL,                -- titel exact zoals in de Excel (opgeschoond)
    releasejaar_bron INTEGER,                     -- releasejaar zoals in dit jaartabblad
    uitzend_datum   TEXT,                         -- 'YYYY-MM-DD', alleen bekend voor 2025
    uitzend_uur     INTEGER CHECK (uitzend_uur BETWEEN 0 AND 23),  -- startuur van het uurblok, alleen 2025
    PRIMARY KEY (editie_jaar, positie),
    UNIQUE (editie_jaar, nummer_id)
);
CREATE INDEX idx_notering_nummer ON notering(nummer_id, editie_jaar);
CREATE INDEX idx_nummer_artiest_artiest ON nummer_artiest(artiest_id);
CREATE INDEX idx_nummer_releasejaar ON nummer(releasejaar);

-- Volledige tekst-zoekindex (accentongevoelig) over titels en artiesten, incl. alle bronspellingen.
CREATE VIRTUAL TABLE zoek USING fts5(
    nummer_id UNINDEXED, titel, artiest, varianten,
    tokenize = "unicode61 remove_diacritics 2"
);

-- Handige views voor de MCP-server.
CREATE VIEW v_notering AS
SELECT n.editie_jaar, n.positie, nu.id AS nummer_id, nu.artiest_credit AS artiest, nu.titel,
       nu.releasejaar, n.uitzend_datum, n.uitzend_uur,
       vorig.positie AS positie_vorig_jaar,
       CASE WHEN vorig.positie IS NULL THEN NULL ELSE vorig.positie - n.positie END AS stijging
FROM notering n
JOIN nummer nu ON nu.id = n.nummer_id
LEFT JOIN notering vorig ON vorig.nummer_id = n.nummer_id AND vorig.editie_jaar = n.editie_jaar - 1;

CREATE VIEW v_nummer_stats AS
SELECT nu.id AS nummer_id, nu.artiest_credit AS artiest, nu.titel, nu.releasejaar,
       COUNT(*) AS aantal_noteringen,
       MIN(n.positie) AS hoogste_positie,
       MIN(n.editie_jaar) AS eerste_editie,
       MAX(n.editie_jaar) AS laatste_editie,
       ROUND(AVG(n.positie), 1) AS gemiddelde_positie
FROM nummer nu JOIN notering n ON n.nummer_id = nu.id
GROUP BY nu.id;

CREATE VIEW v_artiest_stats AS
SELECT a.id AS artiest_id, a.naam,
       COUNT(DISTINCT na.nummer_id) AS aantal_nummers,
       COUNT(n.positie) AS aantal_noteringen,
       MIN(n.positie) AS hoogste_positie
FROM artiest a
JOIN nummer_artiest na ON na.artiest_id = a.id
JOIN notering n ON n.nummer_id = na.nummer_id
GROUP BY a.id;
