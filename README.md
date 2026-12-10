# Top 2000 MCP server

Een MCP server over alle edities van de Top 2000 (1999 t/m 2025). Claude kan er vragen mee beantwoorden zoals "Wat was de top 10 van 2003?", "Hoe deed Hotel California het door de jaren?" of "Wat draaide er op 31 december om 23 uur?".

- TypeScript op Node.js 22+, met de officiële MCP TypeScript SDK v2 (`@modelcontextprotocol/server`) en `better-sqlite3`
- Leest de SQLite-database `data/top2000.sqlite` (alleen-lezen), gebouwd door `database/import_top2000.py`
- Draait lokaal over stdio, voor Claude Desktop en Claude Code

## Database

De database staat in `data/top2000.sqlite` (ca. 7 MB). Hij is gebouwd uit `251225-top-2000-database-2025.xlsx` van Erwin Groenhof, versie 2025.4. De Excel zelf staat niet in deze repository. Opnieuw bouwen kan zo:

```bash
pip install openpyxl
python3 database/import_top2000.py 251225-top-2000-database-2025.xlsx database/schema.sql data/top2000.sqlite database/importrapport.md
```

Hoe de import werkt staat in [database/README.md](database/README.md). Let op: de complete jaarlijsten vallen mogelijk onder het databankrecht van NPO, en de opgeschoonde verzameling is het werk van Erwin Groenhof.

## Lokaal starten

Je hebt Node.js 22 of nieuwer nodig (`node -v`) en de database in `data/` (zit in de repository).

```bash
cd top2000-mcp
npm install
npm run build
npm test          # 36 tests tegen de database, inclusief een echte MCP-verbinding
```

Met de MCP Inspector kun je elke tool met de hand proberen:

```bash
npm run inspector
```

De server zoekt de database standaard in `data/top2000.sqlite`. Een ander bestand gebruik je met de omgevingsvariabele `TOP2000_DB`.

## Toevoegen aan Claude Desktop

1. Open in Claude Desktop **Settings > Developer > Edit Config**. Dat opent de map met `claude_desktop_config.json`:
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
2. Voeg de server toe. Gebruik het volledige pad naar de map:

```json
{
  "mcpServers": {
    "top2000": {
      "command": "node",
      "args": ["/Users/marco/top2000-mcp/dist/index.js"]
    }
  }
}
```

3. Sluit Claude Desktop helemaal af en start opnieuw. In een nieuw gesprek staat "top2000" dan tussen je connectors, met acht tools. Vraag bijvoorbeeld: "Wat was de top 10 van 2003?"

Gebruik je nvm of een andere Node-versiebeheerder, zet dan bij `command` het volledige pad uit `which node`. Claude Desktop vindt anders soms een oudere Node-versie, en dan start `better-sqlite3` niet.

## Toevoegen aan Claude Code

```bash
claude mcp add top2000 -- node /Users/marco/top2000-mcp/dist/index.js
```

## Wat de server kan

### Tools

Alle tools zijn alleen-lezen. Ze geven compacte JSON terug met ids, zodat Claude een vervolgvraag kan stellen.

| Tool | Invoer | Geeft terug |
|---|---|---|
| `zoek` | tekst, type (artiest, nummer of beide), limiet | Nummers en artiesten met id. Werkt ook bij typefouten ("boheimian rapsody"), zonder accenten ("blof") en met oude schrijfwijzen ("Golden Earrings"). |
| `lijst` | jaar, van, tot | Een stuk van de lijst van één editie, met positie vorig jaar en stijging. Maximaal 100 posities per aanroep. |
| `verloop_nummer` | nummer_id | De positie per editie, de hoogste en laagste notering, het gemiddelde en het aantal keer genoteerd |
| `artiest_overzicht` | artiest_id of naam, jaar (optioneel) | Alle nummers van een artiest, ook samenwerkingen. Met jaar alleen de nummers in die editie. |
| `stijgers_dalers` | jaar, richting, aantal | De grootste stijgers of dalers ten opzichte van het jaar ervoor |
| `nieuw_en_uitgevallen` | jaar, limiet | Nieuwe binnenkomers, terugkeerders en uitvallers, met totalen |
| `uitzendmoment` | nummer_id, of datum met eventueel een uur | De dag en het uur van uitzending, of wat er op dat moment gedraaid werd. Alleen voor 2025. |
| `statistiek` | onderwerp (decennium, releasejaar, artiest of altijd_genoteerd), jaar, aantal | Tellingen en ranglijsten |

### Resources

- `top2000://over`: bron, dekking en bekende beperkingen
- `top2000://editie/{jaar}`: de volledige lijst van één jaar, tab-gescheiden, om als context toe te voegen

### Prompts

- `jaaroverzicht` (jaar): laat Claude een samenvatting van een editie schrijven
- `quiz` (aantal, jaar, niveau): maakt meerkeuzevragen uit de data

## Opbouw

```
src/
  index.ts     startpunt: opent de database en start stdio
  server.ts    registreert de tools, resources en prompts (zod-schema's)
  top2000.ts   alle databasevragen, los te testen
  zoeken.ts    normalisatie en fuzzy zoeken
test/
  top2000.test.ts  tests van de databasevragen
  mcp.test.ts      start dist/index.js en praat er MCP mee
database/
  schema.sql, import_top2000.py   bouwen de database uit de Excel
data/
  top2000.sqlite   de database
```

## Nieuwe editie toevoegen (2026)

1. Draai `database/import_top2000.py` op de nieuwe Excel, met `data/top2000.sqlite` als uitvoer.
2. Herstart de server. De jaren worden uit de tabel `editie` gelezen, dus de code hoeft niet aangepast te worden.

## Aannames (graag checken)

- **B1. Zoeken in het geheugen in plaats van FTS5.** De server laadt bij het starten ~5.000 nummers en ~2.000 artiesten met al hun schrijfwijzen in het geheugen (ca. 130 ms). Daarop zoekt hij met woordmatching en trigramgelijkenis. Typefouten vindt hij zo beter dan met de FTS5-index in de database, en het werkt straks hetzelfde op Cloudflare D1. De FTS5-tabel `zoek` blijft in de database, maar de server gebruikt hem alleen voor de lijst met schrijfwijzen.
- **B2. De database staat in de repository, de Excel niet.** Dat is op jouw verzoek, ook al is de repository publiek. Het importscript en het schema staan in `database/`.
- **B3. `lijst` geeft maximaal 100 posities per aanroep**, zoals in het advies staat. Lokaal geeft de resource `top2000://editie/{jaar}` wel de hele lijst. Haal die resource weg als je de server publiek maakt.
- **B4. Het releasejaar komt uit `nummer.releasejaar`**, dus uit de meest recente editie. Bij ruim 200 nummers stond in oudere edities een ander jaar. Dat raakt `statistiek` met de onderwerpen decennium en releasejaar.
- **B5. Een samenwerking telt mee voor elke artiest.** In `statistiek` met onderwerp artiest telt "David Bowie & Queen" dus voor allebei.
- **B6. `artiest_overzicht` met een naam** werkt alleen als de naam precies één artiest oplevert (accenten en hoofdletters doen niet mee). Anders krijgt Claude suggesties met id terug.
- **B7. Geen generieke SQL-tool.** Het advies noemt die als lokale extra. Die is nog niet gebouwd.
- **B8. Servernaam "Top 2000 archief"**, neutraal vanwege het merk "NPO Radio 2 Top 2000". In het antwoord op `top2000://over` en in de serverinstructies staat de bronvermelding.

## Publiek maken

Nog niet doen. Volgens het advies kan dat pas na toestemming van NPO en van Erwin Groenhof, de samensteller van de Excel. Technisch kan de server dan met `createMcpHandler` uit dezelfde SDK over Streamable HTTP draaien, bijvoorbeeld op Cloudflare Workers met D1.
