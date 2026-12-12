// Registreert de tools, resources en prompts op een McpServer.
import { McpServer, ResourceTemplate, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { MAX_FILTER, MAX_LIJST, Top2000, Top2000Fout } from './top2000.js';
import { EIGENSCHAP_NAMEN, WieIsHet } from './spel.js';

export const BRON =
  'Bron: Top 2000-database 1999-2025 van Erwin Groenhof (versie 2025.4), samengesteld uit de lijsten van NPO Radio 2. Alleen voor eigen gebruik.';

function json(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function fout(e: unknown): CallToolResult {
  if (e instanceof Top2000Fout) return { isError: true, content: [{ type: 'text', text: e.message }] };
  throw e;
}

/** Voert een tool uit en zet Top2000Fout om in een nette foutmelding voor het model. */
function veilig<A>(fn: (args: A) => unknown) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return json(fn(args));
    } catch (e) {
      return fout(e);
    }
  };
}

const ALLEEN_LEZEN = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export function maakServer(t2k: Top2000): McpServer {
  const spel = new WieIsHet(t2k.db);
  const jaar = z
    .number()
    .int()
    .min(t2k.eersteJaar)
    .max(t2k.laatsteJaar)
    .describe(`Editie (jaar van uitzending), ${t2k.eersteJaar} t/m ${t2k.laatsteJaar}`);

  const server = new McpServer(
    { name: 'top2000-archief', title: 'Top 2000 archief', version: '0.1.0' },
    {
      instructions:
        `Archief van alle Top 2000-edities ${t2k.eersteJaar}-${t2k.laatsteJaar}: 2000 posities per jaar. ` +
        'Zoek altijd eerst met de tool zoek om een nummer_id of artiest_id te vinden; de andere tools werken met die ids. ' +
        'Een positie: 1 is de hoogste notering. stijging = positie vorig jaar min positie nu (positief is gestegen). ' +
        'Uitzendmomenten (dag en uur) zijn alleen bekend voor ' +
        t2k.uitzendJaren().join(', ') +
        '. ' +
        BRON,
    },
  );

  // 1. zoek
  server.registerTool(
    'zoek',
    {
      title: 'Zoek nummer of artiest',
      description:
        'Zoek nummers en/of artiesten op naam of titel. Tolerant voor typefouten, accenten en oude spellingen (bv. "blof", "boheimian rapsody"). Geeft ids terug voor de andere tools.',
      inputSchema: z.object({
        tekst: z.string().min(1).describe('Zoektekst: titel, artiest of beide, bv. "Queen Bohemian Rhapsody"'),
        type: z.enum(['artiest', 'nummer', 'beide']).default('beide').describe('Waarnaar zoeken'),
        limiet: z.number().int().min(1).max(50).default(10).describe('Maximaal aantal treffers per soort'),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ tekst, type, limiet }) => t2k.zoek(tekst, type, limiet)),
  );

  // 2. lijst
  server.registerTool(
    'lijst',
    {
      title: 'Lijst van een editie',
      description: `Een deel van de lijst van één editie, met positie vorig jaar en stijging. Maximaal ${MAX_LIJST} posities per aanroep.`,
      inputSchema: z.object({
        jaar,
        van: z.number().int().min(1).max(2000).default(1).describe('Eerste positie (1 = nummer 1)'),
        tot: z.number().int().min(1).max(2000).optional().describe(`Laatste positie (standaard van + 49, max ${MAX_LIJST} posities)`),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ jaar, van, tot }) => t2k.lijst(jaar, van, tot)),
  );

  // 3. verloop_nummer
  server.registerTool(
    'verloop_nummer',
    {
      title: 'Verloop van een nummer',
      description: 'Positie per editie van één nummer, met hoogste en laagste notering, gemiddelde en aantal keer genoteerd.',
      inputSchema: z.object({ nummer_id: z.number().int().positive().describe('Id uit de tool zoek') }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ nummer_id }) => t2k.verloopNummer(nummer_id)),
  );

  // 4. artiest_overzicht
  server.registerTool(
    'artiest_overzicht',
    {
      title: 'Overzicht van een artiest',
      description:
        'Alle nummers van een artiest, ook samenwerkingen (rol hoofd of featuring), met statistieken en (indien bekend) MusicBrainz-gegevens: solo of groep, land, geboren/opgericht, genres, bandleden. Met jaar: alleen de nummers in die editie, op positie.',
      inputSchema: z.object({
        artiest_id: z.number().int().positive().optional().describe('Id uit de tool zoek (voorkeur)'),
        naam: z.string().min(1).optional().describe('Artiestnaam, als je geen id hebt; moet exact één artiest opleveren'),
        jaar: jaar.optional(),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ artiest_id, naam, jaar }) => {
      if (artiest_id === undefined && !naam) throw new Top2000Fout('Geef artiest_id of naam.');
      const id = artiest_id ?? t2k.zoekArtiestId(naam!);
      const overzicht = t2k.artiestOverzicht(id, jaar);
      const mb = spel.artiestMetadata(id);
      return mb ? { ...overzicht, musicbrainz: mb } : overzicht;
    }),
  );

  // 5. stijgers_dalers
  server.registerTool(
    'stijgers_dalers',
    {
      title: 'Stijgers en dalers',
      description: 'Grootste stijgers of dalers in een editie ten opzichte van het jaar ervoor (alleen nummers die in beide jaren stonden).',
      inputSchema: z.object({
        jaar,
        richting: z.enum(['stijgers', 'dalers']).default('stijgers'),
        aantal: z.number().int().min(1).max(50).default(10),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ jaar, richting, aantal }) => t2k.stijgersDalers(jaar, richting, aantal)),
  );

  // 6. nieuw_en_uitgevallen
  server.registerTool(
    'nieuw_en_uitgevallen',
    {
      title: 'Nieuw, terug en uitgevallen',
      description: 'Nieuwe binnenkomers, terugkeerders en uitvallers van een editie ten opzichte van het jaar ervoor, met totalen.',
      inputSchema: z.object({
        jaar,
        limiet: z.number().int().min(1).max(200).default(50).describe('Maximaal aantal nummers per categorie'),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ jaar, limiet }) => t2k.nieuwEnUitgevallen(jaar, limiet)),
  );

  // 7. uitzendmoment
  server.registerTool(
    'uitzendmoment',
    {
      title: 'Uitzendmoment',
      description: `Wanneer een nummer werd uitgezonden, of wat er op een dag/uur gedraaid werd. Alleen bekend voor ${t2k.uitzendJaren().join(', ')}.`,
      inputSchema: z.object({
        nummer_id: z.number().int().positive().optional().describe('Id uit de tool zoek'),
        datum: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Uitzenddag als JJJJ-MM-DD, bv. 2025-12-31'),
        uur: z.number().int().min(0).max(23).optional().describe('Startuur van het uurblok, 0-23 (alleen samen met datum)'),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig((args) => t2k.uitzendmoment(args)),
  );

  // 8. statistiek
  server.registerTool(
    'statistiek',
    {
      title: 'Statistiek',
      description:
        'Tellingen en ranglijsten. decennium: noteringen per releasedecennium (met jaar voor één editie, zonder voor het verloop per editie). ' +
        'releasejaar: populairste releasejaren in een editie. artiest: artiesten met de meeste noteringen (met of zonder jaar). ' +
        'altijd_genoteerd: nummers die in elke editie stonden.',
      inputSchema: z.object({
        onderwerp: z.enum(['decennium', 'releasejaar', 'artiest', 'altijd_genoteerd']),
        jaar: jaar.optional(),
        aantal: z.number().int().min(1).max(100).default(10).describe('Lengte van ranglijsten'),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig(({ onderwerp, jaar, aantal }) => t2k.statistiek(onderwerp, jaar, aantal)),
  );

  // 9. nummers_filteren
  const editie = z.number().int().min(t2k.eersteJaar).max(t2k.laatsteJaar);
  server.registerTool(
    'nummers_filteren',
    {
      title: 'Nummers filteren',
      description:
        'Alle nummers die aan voorwaarden voldoen, gesorteerd en met totaal. Bijvoorbeeld: nummers die maar één keer genoteerd stonden ' +
        '(min_noteringen 1, max_noteringen 1, sorteer artiest), nummers uit de jaren 80 met een top 10-notering, of nummers die in 2024 wel en in 2025 niet stonden. ' +
        `Maximaal ${MAX_FILTER} per aanroep; haal de rest op met offset (zie volgende_offset).`,
      inputSchema: z.object({
        min_noteringen: z.number().int().min(1).optional().describe('Minimaal aantal edities waarin het nummer stond'),
        max_noteringen: z.number().int().min(1).optional().describe('Maximaal aantal edities waarin het nummer stond'),
        releasejaar_van: z.number().int().optional(),
        releasejaar_tot: z.number().int().optional(),
        hoogste_positie_max: z.number().int().min(1).max(2000).optional().describe('Alleen nummers die ooit op deze positie of hoger stonden (bv. 10 = ooit in de top 10)'),
        eerste_editie_van: editie.optional().describe('Eerste notering in of na dit jaar'),
        eerste_editie_tot: editie.optional().describe('Eerste notering in of voor dit jaar'),
        laatste_editie_van: editie.optional().describe('Laatste notering in of na dit jaar'),
        laatste_editie_tot: editie.optional().describe('Laatste notering in of voor dit jaar'),
        in_jaar: editie.optional().describe('Stond in deze editie'),
        niet_in_jaar: editie.optional().describe('Stond niet in deze editie'),
        sorteer: z
          .enum(['artiest', 'titel', 'aantal_noteringen', 'hoogste_positie', 'gemiddelde_positie', 'releasejaar', 'eerste_editie', 'laatste_editie'])
          .default('artiest')
          .describe('artiest en titel sorteren alfabetisch (daarna op titel resp. artiest)'),
        limiet: z.number().int().min(1).max(MAX_FILTER).default(100),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: ALLEEN_LEZEN,
    },
    veilig((f) => t2k.nummersFilteren(f)),
  );

  // 10. wie_is_het
  if (spel.beschikbaar) {
    server.registerTool(
      'wie_is_het',
      {
        title: "Wie is het: kandidaten en beste vraag",
        description:
          "Voor een 'Wie is het'-spel met Top 2000-nummers: geef de antwoorden tot nu toe als voorwaarden en krijg de nummers die overblijven, " +
          'de verdeling van eigenschappen en de vragen die de groep het best in tweeën delen. ' +
          'Eigenschappen van de artiest (solo/groep, geslacht, land, afkomst, genre, overleden, geboortejaar, opgericht, aantal leden) komen uit MusicBrainz; ' +
          'die van het nummer (releasejaar, decennium, hoogste positie, aantal noteringen, samenwerking) uit de lijsten. ' +
          'Voorbeeld: [{eigenschap:"solo_of_groep",operator:"is",waarde:"groep"},{eigenschap:"land",operator:"is_niet",waarde:"Nederland"},{eigenschap:"decennium",operator:"is",waarde:1970}]. ' +
          'Beperk de startgroep met in_jaar en top (bv. in_jaar 2025, top 100).',
        inputSchema: z.object({
          voorwaarden: z
            .array(
              z.object({
                eigenschap: z.enum(EIGENSCHAP_NAMEN),
                operator: z.enum(['is', 'is_niet', 'kleiner_dan', 'minstens']).default('is'),
                waarde: z.union([z.string(), z.number(), z.boolean()]).optional().describe('Niet nodig bij ja/nee-eigenschappen (overleden, opgeheven, samenwerking)'),
              }),
            )
            .default([]),
          in_jaar: jaar.optional().describe('Alleen nummers uit deze editie'),
          top: z.number().int().min(1).max(2000).optional().describe('Met in_jaar: alleen posities 1..top in dat jaar; zonder: nummers die ooit zo hoog stonden'),
          limiet: z.number().int().min(0).max(MAX_LIJST).default(25).describe('Hoeveel kandidaten tonen'),
        }),
        annotations: ALLEEN_LEZEN,
      },
      veilig((a) => spel.kandidaten(a)),
    );
  }

  // Resources
  server.registerResource(
    'over',
    'top2000://over',
    { title: 'Over dit archief', description: 'Bron, dekking en bekende beperkingen', mimeType: 'text/markdown' },
    async (uri) => {
      const o = t2k.over();
      const text = [
        '# Top 2000 archief',
        '',
        BRON,
        '',
        `- Edities: ${o.edities}`,
        `- Noteringen: ${o.noteringen}, nummers: ${o.nummers}, artiesten: ${o.artiesten}`,
        `- Uitzendmoment (dag en uur) bekend voor: ${o.uitzendmomenten.join(', ')}`,
        '',
        '## Bekende beperkingen',
        '- Spellingvarianten en "(Albumversie)" zijn samengevoegd tot één nummer; live-versies volgen de indeling van de bronauteur.',
        '- Weergavenamen volgen de meest recente spelling in de bron (soms met eigenaardigheden uit de Excel).',
        '- Releasejaar is dat van de meest recente editie; ruim 200 nummers hebben in oudere edities een ander jaar.',
        '- Samenwerkingen tellen mee voor elke betrokken artiest.',
      ].join('\n');
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
    },
  );

  server.registerResource(
    'editie',
    new ResourceTemplate('top2000://editie/{jaar}', {
      list: async () => ({
        resources: t2k.jaren.map((j) => ({ uri: `top2000://editie/${j}`, name: `Top 2000 ${j}`, mimeType: 'text/tab-separated-values' })),
      }),
      complete: { jaar: (v) => t2k.jaren.map(String).filter((j) => j.startsWith(v)) },
    }),
    { title: 'Volledige lijst van een editie', description: 'Alle 2000 posities van één jaar (tab-gescheiden)', mimeType: 'text/tab-separated-values' },
    async (uri, vars) => {
      const j = Number(Array.isArray(vars.jaar) ? vars.jaar[0] : vars.jaar);
      const rijen = t2k.volledigeLijst(j);
      const text = ['positie\tartiest\ttitel\treleasejaar', ...rijen.map((r) => `${r.positie}\t${r.artiest}\t${r.titel}\t${r.releasejaar ?? ''}`)].join('\n');
      return { contents: [{ uri: uri.href, mimeType: 'text/tab-separated-values', text }] };
    },
  );

  // Prompts (argumenten zijn altijd tekst in MCP)
  server.registerPrompt(
    'jaaroverzicht',
    {
      title: 'Jaaroverzicht',
      description: 'Laat het model een samenvatting schrijven van één editie.',
      argsSchema: z.object({ jaar: z.string().describe(`Editie, ${t2k.eersteJaar}-${t2k.laatsteJaar}`) }),
    },
    ({ jaar }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Schrijf een jaaroverzicht van de Top 2000 van ${jaar} in het Nederlands. Gebruik de tools: ` +
              `lijst (top 10), stijgers_dalers (stijgers en dalers), nieuw_en_uitgevallen, en statistiek met onderwerp decennium en artiest voor ${jaar}. ` +
              'Behandel: de nummer 1 en de top 10, opvallende stijgers en dalers, de hoogste nieuwe binnenkomers en terugkeerders, ' +
              'opvallende uitvallers, en welke decennia en artiesten domineren. Houd het op ongeveer 400 woorden en noem concrete posities.',
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'quiz',
    {
      title: 'Top 2000 quiz',
      description: 'Maak quizvragen op basis van de data.',
      argsSchema: z.object({
        aantal: z.string().optional().describe('Aantal vragen (standaard 10)'),
        jaar: z.string().optional().describe('Richt de quiz op één editie (optioneel)'),
        niveau: z.string().optional().describe('makkelijk, gemiddeld of moeilijk'),
      }),
    },
    ({ aantal, jaar, niveau }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Maak een Top 2000-quiz van ${aantal || '10'} meerkeuzevragen (A-D), niveau ${niveau || 'gemiddeld'}` +
              (jaar ? `, gericht op de editie van ${jaar}` : ', verspreid over alle edities') +
              '. Haal elk feit op met de tools (zoek, lijst, verloop_nummer, artiest_overzicht, stijgers_dalers, statistiek); verzin niets. ' +
              'Geef eerst de vragen en daarna een antwoordblad met per antwoord een korte toelichting met de posities.',
          },
        },
      ],
    }),
  );

  return server;
}
