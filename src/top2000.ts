// Alle databasevragen van de MCP server. Geeft gewone objecten terug (JSON-vriendelijk),
// zodat ze los te testen zijn zonder MCP-laag.
import Database from 'better-sqlite3';
import { maakKandidaat, zoekIn, vouw, type Kandidaat } from './zoeken.js';

/** Fout die als nette melding naar het taalmodel gaat (geen crash). */
export class Top2000Fout extends Error {}

export const MAX_LIJST = 100;
export const MAX_FILTER = 500;

export interface NummerFilter {
  min_noteringen?: number;
  max_noteringen?: number;
  releasejaar_van?: number;
  releasejaar_tot?: number;
  hoogste_positie_max?: number;
  eerste_editie_van?: number;
  eerste_editie_tot?: number;
  laatste_editie_van?: number;
  laatste_editie_tot?: number;
  in_jaar?: number;
  niet_in_jaar?: number;
  sorteer: 'artiest' | 'titel' | 'aantal_noteringen' | 'hoogste_positie' | 'gemiddelde_positie' | 'releasejaar' | 'eerste_editie' | 'laatste_editie';
  limiet: number;
  offset: number;
}

interface NummerInfo {
  nummer_id: number;
  artiest: string;
  titel: string;
  releasejaar: number | null;
  aantal_noteringen: number;
  hoogste_positie: number;
  eerste_editie: number;
  laatste_editie: number;
}

interface ArtiestInfo {
  artiest_id: number;
  naam: string;
  aantal_nummers: number;
  aantal_noteringen: number;
  hoogste_positie: number;
}

export class Top2000 {
  readonly db: Database.Database;
  readonly jaren: number[];
  readonly eersteJaar: number;
  readonly laatsteJaar: number;
  private nummers: Kandidaat<NummerInfo>[] = [];
  private artiesten: Kandidaat<ArtiestInfo>[] = [];
  private nummerById = new Map<number, NummerInfo>();

  constructor(pad: string) {
    this.db = new Database(pad, { readonly: true, fileMustExist: true });
    this.db.pragma('query_only = ON');
    this.jaren = (this.db.prepare('SELECT jaar FROM editie ORDER BY jaar').pluck().all() as number[]);
    if (this.jaren.length === 0) throw new Error(`Database ${pad} bevat geen edities`);
    this.eersteJaar = this.jaren[0]!;
    this.laatsteJaar = this.jaren[this.jaren.length - 1]!;
    this.bouwZoekindex();
  }

  close() {
    this.db.close();
  }

  private bouwZoekindex() {
    const stats = this.db.prepare('SELECT * FROM v_nummer_stats').all() as NummerInfo[];
    const varianten = new Map<number, string>();
    for (const r of this.db.prepare('SELECT nummer_id, varianten FROM zoek').all() as { nummer_id: number; varianten: string }[]) {
      varianten.set(Number(r.nummer_id), r.varianten ?? '');
    }
    const bronParen = new Map<number, string[]>();
    for (const r of this.db.prepare('SELECT DISTINCT nummer_id, artiest_bron, titel_bron FROM notering').all() as { nummer_id: number; artiest_bron: string; titel_bron: string }[]) {
      const l = bronParen.get(r.nummer_id) ?? [];
      l.push(`${r.artiest_bron} ${r.titel_bron}`, `${r.titel_bron} ${r.artiest_bron}`, r.titel_bron);
      bronParen.set(r.nummer_id, l);
    }
    for (const s of stats) {
      this.nummerById.set(s.nummer_id, s);
      const teksten = [s.titel, `${s.artiest} ${s.titel}`, `${s.titel} ${s.artiest}`, ...(bronParen.get(s.nummer_id) ?? [])];
      // De varianten-kolom bevat ook artiestnamen; die woorden helpen bij "doe maar".
      const k = maakKandidaat(s, teksten, s.aantal_noteringen * 10 + (2001 - s.hoogste_positie) / 2000);
      for (const w of vouw((varianten.get(s.nummer_id) ?? '').replace(/\|/g, ' ')).split(' ')) if (w) k.woorden.add(w);
      this.nummers.push(k);
    }
    const astats = this.db.prepare('SELECT * FROM v_artiest_stats').all() as ArtiestInfo[];
    const aliassen = new Map<number, string[]>();
    for (const r of this.db.prepare('SELECT artiest_id, alias FROM artiest_alias').all() as { artiest_id: number; alias: string }[]) {
      const l = aliassen.get(r.artiest_id) ?? [];
      l.push(r.alias);
      aliassen.set(r.artiest_id, l);
    }
    for (const a of astats) {
      this.artiesten.push(maakKandidaat(a, [a.naam, ...(aliassen.get(a.artiest_id) ?? [])], a.aantal_noteringen));
    }
  }

  private checkJaar(jaar: number) {
    if (!this.jaren.includes(jaar)) {
      throw new Top2000Fout(`Geen editie ${jaar}. Beschikbaar: ${this.eersteJaar} t/m ${this.laatsteJaar}.`);
    }
  }

  private nummer(id: number): NummerInfo {
    const n = this.nummerById.get(id);
    if (!n) throw new Top2000Fout(`Onbekend nummer_id ${id}. Gebruik eerst de tool zoek.`);
    return n;
  }

  private artiestenVanNummer(id: number) {
    return this.db
      .prepare(`SELECT a.id AS artiest_id, a.naam, na.rol FROM nummer_artiest na JOIN artiest a ON a.id = na.artiest_id
                WHERE na.nummer_id = ? ORDER BY na.volgorde`)
      .all(id) as { artiest_id: number; naam: string; rol: string }[];
  }

  // ---------- 1. zoek ----------
  zoek(tekst: string, type: 'artiest' | 'nummer' | 'beide' = 'beide', limiet = 10) {
    const uit: Record<string, unknown> = { zoekterm: tekst };
    if (type !== 'nummer') {
      uit.artiesten = zoekIn(this.artiesten, tekst, limiet).map((t) => ({ ...t.item, match: t.match, score: t.score }));
    }
    if (type !== 'artiest') {
      uit.nummers = zoekIn(this.nummers, tekst, limiet).map((t) => ({ ...t.item, match: t.match, score: t.score }));
    }
    return uit;
  }

  // ---------- 2. lijst ----------
  lijst(jaar: number, van = 1, tot?: number) {
    this.checkJaar(jaar);
    const eind = tot ?? Math.min(van + 49, 2000);
    if (eind < van) throw new Top2000Fout('"tot" moet groter of gelijk zijn aan "van".');
    if (eind - van + 1 > MAX_LIJST) throw new Top2000Fout(`Maximaal ${MAX_LIJST} posities per aanroep. Vraag de lijst in delen op.`);
    const rijen = this.db
      .prepare(`SELECT positie, nummer_id, artiest, titel, releasejaar, positie_vorig_jaar, stijging
                FROM v_notering WHERE editie_jaar = ? AND positie BETWEEN ? AND ? ORDER BY positie`)
      .all(jaar, van, eind);
    return { jaar, van, tot: eind, noteringen: rijen };
  }

  // ---------- 3. verloop_nummer ----------
  verloopNummer(nummerId: number) {
    const n = this.nummer(nummerId);
    const pos = new Map(
      (this.db.prepare('SELECT editie_jaar, positie FROM notering WHERE nummer_id = ?').all(nummerId) as { editie_jaar: number; positie: number }[]).map(
        (r) => [r.editie_jaar, r.positie],
      ),
    );
    const posities = [...pos.values()];
    const laagsteJaar = [...pos.entries()].sort((a, b) => b[1] - a[1])[0]!;
    const hoogsteJaren = [...pos.entries()].filter(([, p]) => p === n.hoogste_positie).map(([j]) => j);
    return {
      nummer_id: n.nummer_id,
      artiest: n.artiest,
      titel: n.titel,
      releasejaar: n.releasejaar,
      artiesten: this.artiestenVanNummer(nummerId),
      aantal_noteringen: n.aantal_noteringen,
      aantal_edities: this.jaren.length,
      hoogste_positie: n.hoogste_positie,
      hoogste_positie_in: hoogsteJaren,
      laagste_positie: laagsteJaar[1],
      laagste_positie_in: laagsteJaar[0],
      gemiddelde_positie: Math.round((posities.reduce((a, b) => a + b, 0) / posities.length) * 10) / 10,
      eerste_editie: n.eerste_editie,
      laatste_editie: n.laatste_editie,
      verloop: this.jaren.map((jaar) => ({ jaar, positie: pos.get(jaar) ?? null })),
    };
  }

  // ---------- 4. artiest_overzicht ----------
  zoekArtiestId(naam: string): number {
    const t = zoekIn(this.artiesten, naam, 5);
    if (t.length === 0) throw new Top2000Fout(`Geen artiest gevonden voor "${naam}".`);
    if (t[0]!.match === 'exact') return t[0]!.item.artiest_id;
    const opties = t.map((x) => `${x.item.naam} (artiest_id ${x.item.artiest_id})`).join(', ');
    throw new Top2000Fout(`Geen exacte artiest "${naam}". Bedoel je: ${opties}? Geef dan het artiest_id mee.`);
  }

  artiestOverzicht(artiestId: number, jaar?: number) {
    const a = this.db.prepare('SELECT * FROM v_artiest_stats WHERE artiest_id = ?').get(artiestId) as ArtiestInfo | undefined;
    if (!a) throw new Top2000Fout(`Onbekend artiest_id ${artiestId}. Gebruik eerst de tool zoek.`);
    if (jaar !== undefined) this.checkJaar(jaar);
    const aliassen = this.db.prepare('SELECT alias FROM artiest_alias WHERE artiest_id = ?').pluck().all(artiestId) as string[];
    const nummers = this.db
      .prepare(
        `SELECT s.nummer_id, s.artiest AS artiest_credit, s.titel, s.releasejaar, na.rol,
                s.aantal_noteringen, s.hoogste_positie, s.eerste_editie, s.laatste_editie, s.gemiddelde_positie,
                (SELECT positie FROM notering WHERE nummer_id = s.nummer_id AND editie_jaar = @jaar) AS positie_in_jaar
         FROM nummer_artiest na JOIN v_nummer_stats s ON s.nummer_id = na.nummer_id
         WHERE na.artiest_id = @id
         ORDER BY s.aantal_noteringen DESC, s.hoogste_positie`,
      )
      .all({ id: artiestId, jaar: jaar ?? this.laatsteJaar }) as Record<string, unknown>[];
    const base = {
      artiest_id: a.artiest_id,
      naam: a.naam,
      schrijfwijzen_in_bron: aliassen.filter((x) => x !== a.naam),
      aantal_nummers: a.aantal_nummers,
      aantal_noteringen: a.aantal_noteringen,
      hoogste_positie: a.hoogste_positie,
    };
    if (jaar !== undefined) {
      const inJaar = nummers
        .filter((n) => n.positie_in_jaar != null)
        .sort((x, y) => (x.positie_in_jaar as number) - (y.positie_in_jaar as number));
      return { ...base, jaar, aantal_in_jaar: inJaar.length, nummers: inJaar };
    }
    return {
      ...base,
      [`aantal_in_${this.laatsteJaar}`]: nummers.filter((n) => n.positie_in_jaar != null).length,
      nummers: nummers.map(({ positie_in_jaar, ...rest }) => ({ ...rest, [`positie_${this.laatsteJaar}`]: positie_in_jaar })),
    };
  }

  // ---------- 5. stijgers_dalers ----------
  stijgersDalers(jaar: number, richting: 'stijgers' | 'dalers', aantal = 10) {
    this.checkJaar(jaar);
    if (jaar === this.eersteJaar) throw new Top2000Fout(`${jaar} is de eerste editie; er is geen vorig jaar om mee te vergelijken.`);
    const orde = richting === 'stijgers' ? 'DESC' : 'ASC';
    const rijen = this.db
      .prepare(
        `SELECT positie, positie_vorig_jaar, stijging, nummer_id, artiest, titel, releasejaar FROM v_notering
         WHERE editie_jaar = ? AND stijging IS NOT NULL AND stijging ${richting === 'stijgers' ? '> 0' : '< 0'}
         ORDER BY stijging ${orde}, positie LIMIT ?`,
      )
      .all(jaar, aantal);
    return { jaar, vergeleken_met: jaar - 1, richting, noteringen: rijen };
  }

  // ---------- 6. nieuw_en_uitgevallen ----------
  nieuwEnUitgevallen(jaar: number, limiet = 50) {
    this.checkJaar(jaar);
    if (jaar === this.eersteJaar) throw new Top2000Fout(`${jaar} is de eerste editie; alle 2000 nummers zijn daar "nieuw".`);
    const vorig = jaar - 1;
    const nieuw = this.db
      .prepare(
        `SELECT n.positie, nu.id AS nummer_id, nu.artiest_credit AS artiest, nu.titel, nu.releasejaar
         FROM notering n JOIN nummer nu ON nu.id = n.nummer_id
         WHERE n.editie_jaar = ? AND NOT EXISTS (SELECT 1 FROM notering e WHERE e.nummer_id = n.nummer_id AND e.editie_jaar < n.editie_jaar)
         ORDER BY n.positie`,
      )
      .all(jaar) as Record<string, unknown>[];
    const terug = this.db
      .prepare(
        `SELECT n.positie, nu.id AS nummer_id, nu.artiest_credit AS artiest, nu.titel, nu.releasejaar,
                (SELECT MAX(e.editie_jaar) FROM notering e WHERE e.nummer_id = n.nummer_id AND e.editie_jaar < ?) AS laatst_genoteerd_in,
                (SELECT e.positie FROM notering e WHERE e.nummer_id = n.nummer_id AND e.editie_jaar < ? ORDER BY e.editie_jaar DESC LIMIT 1) AS laatste_positie
         FROM notering n JOIN nummer nu ON nu.id = n.nummer_id
         WHERE n.editie_jaar = ?
           AND NOT EXISTS (SELECT 1 FROM notering e WHERE e.nummer_id = n.nummer_id AND e.editie_jaar = ?)
           AND EXISTS (SELECT 1 FROM notering e WHERE e.nummer_id = n.nummer_id AND e.editie_jaar < ?)
         ORDER BY n.positie`,
      )
      .all(jaar, jaar, jaar, vorig, vorig) as Record<string, unknown>[];
    const uit = this.db
      .prepare(
        `SELECT v.positie AS positie_vorig_jaar, nu.id AS nummer_id, nu.artiest_credit AS artiest, nu.titel, nu.releasejaar
         FROM notering v JOIN nummer nu ON nu.id = v.nummer_id
         WHERE v.editie_jaar = ? AND NOT EXISTS (SELECT 1 FROM notering n WHERE n.nummer_id = v.nummer_id AND n.editie_jaar = ?)
         ORDER BY v.positie`,
      )
      .all(vorig, jaar) as Record<string, unknown>[];
    return {
      jaar,
      vergeleken_met: vorig,
      aantallen: { nieuw: nieuw.length, terugkeerders: terug.length, uitgevallen: uit.length },
      toelichting:
        'nieuw = nooit eerder genoteerd; terugkeerders = niet in het vorige jaar, wel in een eerder jaar; uitgevallen = vorig jaar wel, dit jaar niet. Lijsten zijn op positie gesorteerd en afgekapt op "limiet".',
      nieuw: nieuw.slice(0, limiet),
      terugkeerders: terug.slice(0, limiet),
      uitgevallen: uit.slice(0, limiet),
    };
  }

  // ---------- 7. uitzendmoment ----------
  uitzendJaren(): number[] {
    return this.db.prepare('SELECT DISTINCT editie_jaar FROM notering WHERE uitzend_datum IS NOT NULL ORDER BY 1').pluck().all() as number[];
  }

  uitzendmoment(opts: { nummer_id?: number; datum?: string; uur?: number }) {
    const jaren = this.uitzendJaren();
    const basis = { uitzenddata_beschikbaar_voor: jaren };
    if (opts.nummer_id !== undefined) {
      const n = this.nummer(opts.nummer_id);
      const rijen = this.db
        .prepare(`SELECT editie_jaar AS jaar, positie, uitzend_datum, uitzend_uur FROM notering
                  WHERE nummer_id = ? AND uitzend_datum IS NOT NULL ORDER BY editie_jaar`)
        .all(opts.nummer_id);
      return {
        ...basis,
        nummer_id: n.nummer_id,
        artiest: n.artiest,
        titel: n.titel,
        uitzendingen: rijen,
        ...(rijen.length === 0 ? { melding: `Geen uitzendmoment bekend: het nummer stond niet in ${jaren.join(', ')}.` } : {}),
        toelichting: 'uitzend_uur is het startuur van het uurblok (23 = 23:00-24:00).',
      };
    }
    if (!opts.datum) throw new Top2000Fout('Geef een nummer_id, of een datum (JJJJ-MM-DD) met eventueel een uur.');
    if (opts.uur === undefined) {
      const uren = this.db
        .prepare(`SELECT uitzend_uur AS uur, COUNT(*) AS aantal, MAX(positie) AS eerste_positie, MIN(positie) AS laatste_positie
                  FROM notering WHERE uitzend_datum = ? GROUP BY uitzend_uur ORDER BY uitzend_uur`)
        .all(opts.datum);
      if (uren.length === 0) throw new Top2000Fout(`Geen uitzendgegevens voor ${opts.datum}. ${this.uitzendBereik()}`);
      return { ...basis, datum: opts.datum, toelichting: 'Per uurblok: welke posities er gedraaid werden (aftellend).', uren };
    }
    const rijen = this.db
      .prepare(`SELECT positie, nummer_id, artiest, titel, releasejaar FROM v_notering
                WHERE uitzend_datum = ? AND uitzend_uur = ? ORDER BY positie DESC`)
      .all(opts.datum, opts.uur);
    if (rijen.length === 0) throw new Top2000Fout(`Niets gevonden voor ${opts.datum} om ${opts.uur}:00. ${this.uitzendBereik()}`);
    return { ...basis, datum: opts.datum, uur: opts.uur, toelichting: 'In afspeelvolgorde (hoogste positienummer eerst).', nummers: rijen };
  }

  private uitzendBereik() {
    const r = this.db.prepare('SELECT MIN(uitzend_datum) AS van, MAX(uitzend_datum) AS tot FROM notering').get() as { van: string; tot: string };
    return `Uitzenddata lopen van ${r.van} tot ${r.tot}.`;
  }

  // ---------- 8. statistiek ----------
  statistiek(onderwerp: 'decennium' | 'releasejaar' | 'artiest' | 'altijd_genoteerd', jaar?: number, aantal = 10) {
    if (jaar !== undefined) this.checkJaar(jaar);
    switch (onderwerp) {
      case 'decennium': {
        const sql = `SELECT n.editie_jaar AS jaar, (nu.releasejaar / 10) * 10 AS decennium, COUNT(*) AS aantal
                     FROM notering n JOIN nummer nu ON nu.id = n.nummer_id
                     ${jaar !== undefined ? 'WHERE n.editie_jaar = @jaar' : ''}
                     GROUP BY 1, 2 ORDER BY 1, 2`;
        const rijen = this.db.prepare(sql).all(jaar !== undefined ? { jaar } : {}) as { jaar: number; decennium: number | null; aantal: number }[];
        const label = (d: number | null) => (d == null ? 'onbekend' : `${d}s`);
        if (jaar !== undefined) {
          return {
            onderwerp,
            jaar,
            toelichting: 'Aantal noteringen per decennium van release (releasejaar volgens de meest recente editie).',
            decennia: rijen.map((r) => ({ decennium: label(r.decennium), aantal: r.aantal })),
          };
        }
        const perJaar: Record<number, Record<string, number>> = {};
        for (const r of rijen) (perJaar[r.jaar] ??= {})[label(r.decennium)] = r.aantal;
        return { onderwerp, toelichting: 'Per editie: aantal noteringen per decennium van release.', per_editie: perJaar };
      }
      case 'releasejaar': {
        const j = jaar ?? this.laatsteJaar;
        const rijen = this.db
          .prepare(`SELECT nu.releasejaar, COUNT(*) AS aantal, MIN(n.positie) AS hoogste_positie
                    FROM notering n JOIN nummer nu ON nu.id = n.nummer_id WHERE n.editie_jaar = ?
                    GROUP BY nu.releasejaar ORDER BY aantal DESC, nu.releasejaar LIMIT ?`)
          .all(j, aantal);
        return { onderwerp, jaar: j, toelichting: 'Releasejaren met de meeste noteringen in deze editie.', releasejaren: rijen };
      }
      case 'artiest': {
        if (jaar === undefined) {
          const rijen = this.db
            .prepare('SELECT artiest_id, naam, aantal_nummers, aantal_noteringen, hoogste_positie FROM v_artiest_stats ORDER BY aantal_noteringen DESC, hoogste_positie LIMIT ?')
            .all(aantal);
          return { onderwerp, toelichting: 'Artiesten met de meeste noteringen over alle edities (samenwerkingen tellen mee voor elke artiest).', artiesten: rijen };
        }
        const rijen = this.db
          .prepare(`SELECT a.id AS artiest_id, a.naam, COUNT(*) AS aantal_nummers, MIN(n.positie) AS hoogste_positie
                    FROM notering n JOIN nummer_artiest na ON na.nummer_id = n.nummer_id JOIN artiest a ON a.id = na.artiest_id
                    WHERE n.editie_jaar = ? GROUP BY a.id ORDER BY aantal_nummers DESC, hoogste_positie LIMIT ?`)
          .all(jaar, aantal);
        return { onderwerp, jaar, toelichting: 'Artiesten met de meeste nummers in deze editie (samenwerkingen tellen mee).', artiesten: rijen };
      }
      case 'altijd_genoteerd': {
        const rijen = this.db
          .prepare(`SELECT nummer_id, artiest, titel, releasejaar, hoogste_positie, gemiddelde_positie
                    FROM v_nummer_stats WHERE aantal_noteringen = ? ORDER BY gemiddelde_positie`)
          .all(this.jaren.length) as unknown[];
        return {
          onderwerp,
          toelichting: `Nummers die in alle ${this.jaren.length} edities (${this.eersteJaar}-${this.laatsteJaar}) stonden, op gemiddelde positie.`,
          aantal_totaal: rijen.length,
          nummers: rijen.slice(0, Math.max(aantal, 1)),
        };
      }
    }
  }

  // ---------- 9. nummers_filteren ----------
  nummersFilteren(f: NummerFilter) {
    if (f.in_jaar !== undefined) this.checkJaar(f.in_jaar);
    if (f.niet_in_jaar !== undefined) this.checkJaar(f.niet_in_jaar);
    const waar: string[] = [];
    const p: Record<string, number> = {};
    const bereik = (kolom: string, min: number | undefined, max: number | undefined, naam: string) => {
      if (min !== undefined) { waar.push(`${kolom} >= @${naam}_min`); p[`${naam}_min`] = min; }
      if (max !== undefined) { waar.push(`${kolom} <= @${naam}_max`); p[`${naam}_max`] = max; }
    };
    bereik('s.aantal_noteringen', f.min_noteringen, f.max_noteringen, 'not');
    bereik('s.releasejaar', f.releasejaar_van, f.releasejaar_tot, 'rel');
    bereik('s.hoogste_positie', undefined, f.hoogste_positie_max, 'pos');
    bereik('s.eerste_editie', f.eerste_editie_van, f.eerste_editie_tot, 'eerst');
    bereik('s.laatste_editie', f.laatste_editie_van, f.laatste_editie_tot, 'laatst');
    if (f.in_jaar !== undefined) { waar.push('EXISTS (SELECT 1 FROM notering x WHERE x.nummer_id = s.nummer_id AND x.editie_jaar = @in_jaar)'); p.in_jaar = f.in_jaar; }
    if (f.niet_in_jaar !== undefined) { waar.push('NOT EXISTS (SELECT 1 FROM notering x WHERE x.nummer_id = s.nummer_id AND x.editie_jaar = @niet_in_jaar)'); p.niet_in_jaar = f.niet_in_jaar; }
    const orde: Record<NummerFilter['sorteer'], string> = {
      artiest: 'a.sorteernaam COLLATE NOCASE, s.titel COLLATE NOCASE',
      titel: 's.titel COLLATE NOCASE, a.sorteernaam COLLATE NOCASE',
      aantal_noteringen: 's.aantal_noteringen DESC, s.gemiddelde_positie',
      hoogste_positie: 's.hoogste_positie, s.gemiddelde_positie',
      gemiddelde_positie: 's.gemiddelde_positie',
      releasejaar: 's.releasejaar, a.sorteernaam COLLATE NOCASE, s.titel COLLATE NOCASE',
      eerste_editie: 's.eerste_editie, s.hoogste_positie',
      laatste_editie: 's.laatste_editie DESC, s.hoogste_positie',
    };
    const from = `FROM v_nummer_stats s
      JOIN nummer_artiest na ON na.nummer_id = s.nummer_id AND na.volgorde = 1
      JOIN artiest a ON a.id = na.artiest_id
      ${waar.length ? 'WHERE ' + waar.join(' AND ') : ''}`;
    const totaal = this.db.prepare(`SELECT COUNT(*) ${from}`).pluck().get(p) as number;
    const rijen = this.db
      .prepare(
        `SELECT s.nummer_id, s.artiest, s.titel, s.releasejaar, s.aantal_noteringen, s.hoogste_positie, s.gemiddelde_positie,
                s.eerste_editie, s.laatste_editie ${from}
         ORDER BY ${orde[f.sorteer]}, s.nummer_id LIMIT @limiet OFFSET @offset`,
      )
      .all({ ...p, limiet: f.limiet, offset: f.offset }) as Record<string, unknown>[];
    // Bij precies één notering: alleen jaar en positie, de rest is dan dubbel.
    const enkel = this.db.prepare('SELECT editie_jaar, positie FROM notering WHERE nummer_id = ?');
    const nummers = rijen.map((r) => {
      if (r.aantal_noteringen !== 1) return r;
      const n = enkel.get(r.nummer_id) as { editie_jaar: number; positie: number };
      return { nummer_id: r.nummer_id, artiest: r.artiest, titel: r.titel, releasejaar: r.releasejaar, aantal_noteringen: 1, jaar: n.editie_jaar, positie: n.positie };
    });
    return {
      totaal,
      offset: f.offset,
      aantal: nummers.length,
      ...(f.offset + nummers.length < totaal ? { volgende_offset: f.offset + nummers.length } : {}),
      sortering: f.sorteer,
      toelichting: 'Sorteren op artiest gebruikt de eerstgenoemde artiest zonder lidwoord ("The Beatles" bij B).',
      nummers,
    };
  }

  // ---------- resources ----------
  over() {
    const tel = (sql: string) => this.db.prepare(sql).pluck().get() as number;
    return {
      edities: `${this.eersteJaar} t/m ${this.laatsteJaar} (${this.jaren.length})`,
      noteringen: tel('SELECT COUNT(*) FROM notering'),
      nummers: tel('SELECT COUNT(*) FROM nummer'),
      artiesten: tel('SELECT COUNT(*) FROM artiest'),
      uitzendmomenten: this.uitzendJaren(),
    };
  }

  volledigeLijst(jaar: number) {
    this.checkJaar(jaar);
    return this.db
      .prepare('SELECT positie, artiest, titel, releasejaar FROM v_notering WHERE editie_jaar = ? ORDER BY positie')
      .all(jaar) as { positie: number; artiest: string; titel: string; releasejaar: number | null }[];
  }
}
