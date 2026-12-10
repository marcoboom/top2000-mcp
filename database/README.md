# Top 2000-database (1999-2025)

Alle 27 edities van de NPO Radio 2 Top 2000 in één SQLite-database, gebouwd uit
`251225-top-2000-database-2025.xlsx` (Erwin Groenhof, versie 2025.4).

| Bestand | Wat |
|---|---|
| `top2000.sqlite` | De database (SQLite 3, ca. 7 MB) |
| `schema.sql` | Tabellen, indexen, zoekindex en views |
| `import_top2000.py` | Importscript (Python 3.10+, `openpyxl`) |
| `importrapport.md` | Controles en elke automatische samenvoeging, om na te lopen |

Opnieuw bouwen:

```bash
pip install openpyxl
python3 import_top2000.py 251225-top-2000-database-2025.xlsx schema.sql top2000.sqlite importrapport.md
```

## Inhoud

| | Aantal |
|---|---|
| Edities | 27 (1999 t/m 2025) |
| Noteringen | 54.000 (27 × 2000, gecontroleerd) |
| Nummers | 4.930 |
| Artiesten | 2.069 |
| Nummers met meer dan één artiest | 255 |
| Noteringen met uitzenddag en -uur | 2.000 (alleen 2025) |

## Datamodel

```mermaid
erDiagram
    editie ||--o{ notering : heeft
    nummer ||--o{ notering : "staat in"
    nummer ||--|{ nummer_artiest : "van"
    artiest ||--o{ nummer_artiest : "maakt"
    artiest ||--o{ artiest_alias : "heet ook"

    editie { int jaar PK
             int aantal_noteringen
             text bron_tabblad }
    notering { int editie_jaar PK
               int positie PK
               int nummer_id FK
               text artiest_bron
               text titel_bron
               int releasejaar_bron
               text uitzend_datum
               int uitzend_uur }
    nummer { int id PK
             text titel
             text artiest_credit
             int releasejaar
             text titel_sleutel
             text credit_sleutel }
    nummer_artiest { int nummer_id PK
                     int artiest_id PK
                     text rol
                     int volgorde }
    artiest { int id PK
              text naam
              text sorteernaam
              text sleutel }
    artiest_alias { int artiest_id PK
                    text alias PK }
```

- **notering** is het hart: één rij per positie per editie. De kolommen `*_bron` bewaren de tekst zoals die in dat jaartabblad stond, zodat er niets verloren gaat.
- **nummer** is één opname over alle jaren heen, met de meest recente spelling als weergave.
- **nummer_artiest** legt samenwerkingen vast. `rol` is `hoofd` of `featuring`. "Mark Ronson ft. Amy Winehouse" telt zo ook mee bij Amy Winehouse.
- **zoek** is een FTS5-zoekindex die accentongevoelig zoekt over titel, artiest en alle bronspellingen (`blof` vindt Bløf).
- **Views** voor de MCP-server:
  - `v_notering` geeft de lijst per jaar met positie vorig jaar en stijging.
  - `v_nummer_stats` geeft per nummer het aantal noteringen, de hoogste en gemiddelde positie, en de eerste en laatste editie.
  - `v_artiest_stats` geeft per artiest het aantal nummers, het aantal noteringen en de hoogste positie.

### Voorbeeldvragen

```sql
-- Top 10 van 2025 met verschil t.o.v. 2024
SELECT positie, artiest, titel, positie_vorig_jaar, stijging FROM v_notering
WHERE editie_jaar = 2025 AND positie <= 10;

-- Verloop van één nummer
SELECT editie_jaar, positie FROM v_notering WHERE titel = 'Piano Man' ORDER BY editie_jaar;

-- Alle nummers van een artiest, ook samenwerkingen
SELECT s.* FROM v_nummer_stats s
JOIN nummer_artiest na ON na.nummer_id = s.nummer_id
JOIN artiest a ON a.id = na.artiest_id WHERE a.naam = 'Dua Lipa';

-- Zoeken zonder accenten
SELECT nummer_id, artiest, titel FROM zoek WHERE zoek MATCH 'celine dion';

-- Welk uur werd een nummer in 2025 gedraaid?
SELECT positie, artiest, titel, uitzend_datum, uitzend_uur FROM v_notering
WHERE editie_jaar = 2025 AND artiest LIKE '%Golden Earring%';
```

## Normalisatie

1. **Tekst** wordt opgeschoond: BOM, harde spaties, dubbele en afsluitende spaties, HTML-entities (`&amp;`), typografische en Windows-quotes (`’`, `´`, `\x92`). Titels die als getal in Excel stonden ("1999") worden tekst.
2. **Sleutels** worden gebruikt om te vergelijken. Ze bestaan uit kleine letters zonder accenten (ø wordt o), zonder leestekens en zonder voorloop-"The". `&`, `and`, `en`, `vs.` en `x` tellen als hetzelfde, en `ft.`, `feat.` en `featuring` ook. Zo worden "ABBA" en "Abba", "The Beatles" en "Beatles", en "Céline Dion" en "Celine Dion" gelijk.
3. **Weergave** volgt de meest recente spelling. Volledig kleine titels (2009-2011) worden Title Case.
4. **Releasejaar** staat als tekst in 2012 en deels 2015 en wordt omgezet naar een getal. Bij 205 nummers wisselt het releasejaar tussen edities. `nummer.releasejaar` volgt de meest recente editie, en het jaar per editie staat in `notering.releasejaar_bron`.
5. **Varianten van hetzelfde nummer** worden samengevoegd in drie stappen:
   - Titelvarianten van dezelfde artiest worden samengevoegd: spelfouten, `(Albumversie)`, ondertitels en "Part 1".
   - Artiestvarianten met dezelfde titel worden samengevoegd, bijvoorbeeld "Prince" en "Prince & The Revolution", of "A & B" en "B & A".
   - De indeling van het tabblad *Totaaloverzicht* van de bronauteur wordt overgenomen, bijvoorbeeld voor live-versies.

   Een harde regel daarbij: twee varianten die samen in één editie staan, zijn altijd verschillende nummers. Het resultaat (4.930 nummers) wijkt maar 5 af van het Totaaloverzicht (4.925). Het verschil wordt verklaard door de bewuste uitzonderingen hieronder.
6. **Samenwerkingen** worden gesplitst op `&`, `,`, `en`, `x`, `vs.`, `ft.` en `feat.`. Dat gebeurt alleen als de delen herkenbare losse artiesten zijn. Acts als "Simon & Garfunkel", "Earth, Wind & Fire", "Acda en De Munnik" en "Bob Marley & The Wailers" blijven één artiest.
7. **Tabblad 2014** heeft onderaan 1.906 rijen met positie 0 (een alfabetische lijst). Die zijn overgeslagen.
8. **Uitzenddag en -uur 2025** komen uit tabblad *Totaaloverzichtperuur* (gekoppeld op positie). Het tabblad *Playlist per uur* is een gefilterde weergave en is niet gebruikt.

## Aannames (graag checken)

- **A1. Albumversie is hetzelfde nummer.** "(Albumversie)" en de gewone versie staan nooit samen in één editie, dus ze zijn samengevoegd. De oorspronkelijke titel per jaar staat in `titel_bron`.
- **A2. Live-versies volgen de bronauteur.** Als het Totaaloverzicht "No Woman No Cry" en "No Woman No Cry (Live)" als één nummer telt, doen wij dat ook.
- **A3. Uitzonderingen op het Totaaloverzicht.** Deze worden apart gehouden:
  - Bruce Springsteen "I'm On Fire" en CCR "I Heard It Through The Grapevine" (een fout in het overzicht)
  - Hot Butter en Popcornmakers "Popcorn"
  - Lou Reed en Velvet Underground "Sweet Jane"
  - Wildstylez "Year Of Summer" en de akoestische versie van Niels Geusebroek
  - Coldplay "Life In Technicolor" en "Life In Technicolor ii"
  - Aretha Franklin "Think" en de Blues Brothers-versie
  - Matt Simons "Catch & Release" en de Deepend Remix
- **A4. Typfouten in artiestnamen** zijn handmatig gelijkgetrokken, bijvoorbeeld Golden Earrings → Golden Earring, P!nk/Pnk → Pink en Goede Doel → Het Goede Doel. De volledige lijst staat in `ARTIEST_ALIAS` in het script.
- **A5. Weergavenamen** volgen de meest recente spelling in de bron. Daardoor staan er soms eigenaardigheden in die er in de Excel ook in staan, zoals "Major Lazor" en "Claudia De Breij".
- **A6. Uitzenduren zijn er alleen voor 2025.** De Excel bevat geen uurgegevens voor eerdere jaren.
- **A7. Afgeleide tabbladen zijn niet geïmporteerd.** Statistieken, Verloop en Totaaloverzichtabc kun je uit de database berekenen. Het Totaaloverzicht is alleen gebruikt voor de samenvoeging.

Correcties zijn makkelijk aan te brengen. Voeg ze toe aan `ARTIEST_ALIAS`, `NIET_SPLITSEN`, `NIET_SAMENVOEGEN` of `AUTEUR_NIET_OVERNEMEN` bovenin het script en draai de import opnieuw.

## Waarom SQLite

Het gaat om een kleine dataset die alleen gelezen wordt: 54.000 noteringen en één update per jaar. SQLite is één bestand zonder server en heeft ingebouwde full-text search. Het werkt direct met Python- en TypeScript-MCP-SDK's, en het bestand kan zo mee in een Docker-image of naar een hostingplatform. Een overstap naar Postgres kan later met hetzelfde schema, als de server publiek gaat met veel gelijktijdig gebruik.
