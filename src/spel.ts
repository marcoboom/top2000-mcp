// 'Wie is het' met Top 2000-nummers: filter nummers op eigenschappen van nummer en artiest
// (MusicBrainz-verrijking, zie database/musicbrainz.py) en stel de beste volgende vraag voor.
import type Database from 'better-sqlite3';
import { Top2000Fout } from './top2000.js';

/** Eigenschappen waarop je kunt vragen, met hun kolom in v_nummer_spel en soort waarde. */
export const EIGENSCHAPPEN = {
  solo_of_groep: { kolom: 'solo_of_groep', soort: 'tekst', vraag: (w: string) => `Is het een ${w === 'solo' ? 'solo-artiest' : 'groep'}?` },
  geslacht: { kolom: 'geslacht', soort: 'tekst', vraag: (w: string) => `Is de artiest een ${w}?` },
  land: { kolom: 'land', soort: 'tekst', vraag: (w: string) => `Komt de artiest uit ${w}?` },
  afkomst: { kolom: 'afkomst', soort: 'tekst', vraag: (w: string) => `Is de artiest geboren of opgericht in ${w}?` },
  werelddeel: { kolom: 'werelddeel', soort: 'tekst', vraag: (w: string) => `Komt de artiest uit ${w}?` },
  hoofdgenre: { kolom: 'hoofdgenre', soort: 'tekst', vraag: (w: string) => `Is het hoofdgenre ${w}?` },
  genre: { kolom: 'genres', soort: 'bevat', vraag: (w: string) => `Hoort ${w} bij de genres van de artiest?` },
  overleden: { kolom: 'overleden', soort: 'ja_nee', vraag: () => 'Is de artiest overleden?' },
  opgeheven: { kolom: 'opgeheven', soort: 'ja_nee', vraag: () => 'Is de groep opgeheven?' },
  samenwerking: { kolom: 'samenwerking', soort: 'ja_nee', vraag: () => 'Is het een samenwerking van meerdere artiesten?' },
  decennium: { kolom: 'decennium', soort: 'getal', vraag: (w: string) => `Komt het nummer uit de jaren ${String(w).slice(2)}?` },
  releasejaar: { kolom: 'releasejaar', soort: 'getal', vraag: (w: string) => `Is het nummer uitgebracht vóór ${w}?` },
  geboortejaar: { kolom: 'geboortejaar', soort: 'getal', vraag: (w: string) => `Is de artiest geboren vóór ${w}?` },
  opgericht: { kolom: 'opgericht', soort: 'getal', vraag: (w: string) => `Is de groep opgericht vóór ${w}?` },
  artiest_beginjaar: { kolom: 'artiest_beginjaar', soort: 'getal', vraag: (w: string) => `Is de artiest geboren of de groep opgericht vóór ${w}?` },
  aantal_leden: { kolom: 'aantal_leden', soort: 'getal', vraag: (w: string) => `Heeft de groep minder dan ${w} (oud-)leden?` },
  hoogste_positie: { kolom: 'hoogste_positie', soort: 'getal', vraag: (w: string) => `Stond het nummer ooit in de top ${Number(w) - 1}?` },
  aantal_noteringen: { kolom: 'aantal_noteringen', soort: 'getal', vraag: (w: string) => `Stond het nummer in minder dan ${w} edities?` },
  eerste_editie: { kolom: 'eerste_editie', soort: 'getal', vraag: (w: string) => `Kwam het nummer vóór ${w} voor het eerst in de lijst?` },
} as const;

export type Eigenschap = keyof typeof EIGENSCHAPPEN;
export const EIGENSCHAP_NAMEN = Object.keys(EIGENSCHAPPEN) as [Eigenschap, ...Eigenschap[]];

export interface Voorwaarde {
  eigenschap: Eigenschap;
  /** is / is_niet voor tekst, ja_nee en bevat; voor getallen ook kleiner_dan / minstens. */
  operator: 'is' | 'is_niet' | 'kleiner_dan' | 'minstens';
  waarde?: string | number | boolean;
}

export interface SpelInvoer {
  voorwaarden: Voorwaarde[];
  in_jaar?: number;
  top?: number;
  limiet: number;
}

type Rij = Record<string, unknown>;

export class WieIsHet {
  readonly beschikbaar: boolean;

  constructor(private db: Database.Database) {
    this.beschikbaar = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'v_nummer_spel'").get();
  }

  private check() {
    if (!this.beschikbaar)
      throw new Top2000Fout('Deze database heeft nog geen MusicBrainz-verrijking. Draai database/musicbrainz.py (zie README).');
  }

  /** Artiesteigenschappen uit MusicBrainz, of null als die ontbreken. */
  artiestMetadata(artiestId: number): Rij | null {
    if (!this.beschikbaar) return null;
    const m = this.db
      .prepare(
        `SELECT mbid, mb_naam, toelichting, soort, solo_of_groep, geslacht, land, werelddeel, gebied, begin_plaats, begin_land,
                begindatum, einddatum, gestopt, aantal_leden, hoofdgenre, match_methode
         FROM artiest_mb WHERE artiest_id = ? AND mbid IS NOT NULL`,
      )
      .get(artiestId) as Rij | undefined;
    if (!m) return null;
    const genres = this.db.prepare('SELECT genre FROM artiest_genre WHERE artiest_id = ? ORDER BY volgorde LIMIT 5').pluck().all(artiestId);
    const leden = this.db
      .prepare(
        `SELECT lid_naam AS naam, lid_artiest_id AS artiest_id, begin, eind FROM artiest_lid WHERE groep_artiest_id = ?
         ORDER BY begin IS NULL, begin, lid_naam`,
      )
      .all(artiestId);
    const groepen = this.db
      .prepare(
        `SELECT groep_naam AS naam, groep_artiest_id AS artiest_id, begin, eind FROM artiest_lid WHERE lid_artiest_id = ?
         ORDER BY begin IS NULL, begin`,
      )
      .all(artiestId);
    const schoon = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== null));
    return {
      ...schoon,
      gestopt: !!m.gestopt,
      genres,
      ...(leden.length ? { leden } : {}),
      ...(groepen.length ? { lid_van: groepen } : {}),
      musicbrainz_url: `https://musicbrainz.org/artist/${m.mbid}`,
    };
  }

  private waar(invoer: SpelInvoer) {
    const waar: string[] = [];
    const p: Record<string, unknown> = {};
    if (invoer.in_jaar !== undefined) {
      waar.push(`EXISTS (SELECT 1 FROM notering x WHERE x.nummer_id = s.nummer_id AND x.editie_jaar = @in_jaar
                 ${invoer.top !== undefined ? 'AND x.positie <= @top' : ''})`);
      p.in_jaar = invoer.in_jaar;
      if (invoer.top !== undefined) p.top = invoer.top;
    } else if (invoer.top !== undefined) {
      waar.push('s.hoogste_positie <= @top');
      p.top = invoer.top;
    }
    invoer.voorwaarden.forEach((v, i) => {
      const def = EIGENSCHAPPEN[v.eigenschap];
      if (!def) throw new Top2000Fout(`Onbekende eigenschap ${v.eigenschap}.`);
      const k = `s.${def.kolom}`;
      const naam = `w${i}`;
      if (def.soort === 'ja_nee') {
        if (v.operator !== 'is' && v.operator !== 'is_niet') throw new Top2000Fout(`${v.eigenschap} kent alleen is / is_niet.`);
        const ja = (v.waarde === undefined || v.waarde === true || v.waarde === 'ja' || v.waarde === 1) === (v.operator === 'is');
        waar.push(ja ? `${k} = 1` : `(${k} = 0 OR ${k} IS NULL)`);
        return;
      }
      if (v.waarde === undefined || v.waarde === '') throw new Top2000Fout(`Geef een waarde voor ${v.eigenschap}.`);
      if (def.soort === 'getal') {
        const n = Number(v.waarde);
        if (!Number.isFinite(n)) throw new Top2000Fout(`${v.eigenschap} verwacht een getal.`);
        p[naam] = n;
        const op = { is: '=', is_niet: '<>', kleiner_dan: '<', minstens: '>=' }[v.operator];
        // Onbekend telt bij is_niet niet als 'uitgesloten': we weten het niet.
        waar.push(v.operator === 'is_niet' ? `(${k} <> @${naam} OR ${k} IS NULL)` : `${k} ${op} @${naam}`);
        return;
      }
      if (v.operator !== 'is' && v.operator !== 'is_niet') throw new Top2000Fout(`${v.eigenschap} kent alleen is / is_niet.`);
      p[naam] = String(v.waarde);
      const test = def.soort === 'bevat'
        ? `(', ' || ${k} || ', ') LIKE '%, ' || @${naam} || ', %'`
        : `${k} = @${naam} COLLATE NOCASE`;
      waar.push(v.operator === 'is' ? test : `NOT COALESCE(${test}, 0)`);
    });
    return { sql: waar.length ? 'WHERE ' + waar.join(' AND ') : '', p };
  }

  /** Filter de kandidaten en geef verdeling plus de vragen die de groep het best in tweeën delen. */
  kandidaten(invoer: SpelInvoer) {
    this.check();
    const { sql, p } = this.waar(invoer);
    const rijen = this.db
      .prepare(
        `SELECT s.nummer_id, s.titel, s.artiest, s.releasejaar, s.decennium, s.hoogste_positie, s.aantal_noteringen,
                s.eerste_editie, s.samenwerking, s.artiest_id, s.solo_of_groep, s.geslacht, s.land, s.afkomst,
                s.werelddeel, s.hoofdgenre, s.genres, s.overleden, s.opgeheven, s.geboortejaar, s.opgericht,
                s.artiest_beginjaar, s.aantal_leden
         FROM v_nummer_spel s ${sql}
         ORDER BY s.hoogste_positie, s.aantal_noteringen DESC`,
      )
      .all(p) as Rij[];
    const totaal = rijen.length;
    const toon = rijen.slice(0, invoer.limiet).map((r) =>
      Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== '')),
    );
    return {
      totaal,
      aantal_getoond: toon.length,
      kandidaten: toon,
      beste_vragen: totaal > 1 ? this.besteVragen(rijen, invoer.voorwaarden) : [],
      verdeling: totaal > 1 ? this.verdeling(rijen) : undefined,
      toelichting:
        'Kandidaten staan op hoogste notering. Bij is_niet blijven nummers met een onbekende waarde staan. ' +
        'beste_vragen splitsen de resterende groep het dichtst bij half-half (ja/nee en onbekend tellen apart). ' +
        'Artiesteigenschappen horen bij de eerstgenoemde artiest en komen uit MusicBrainz.',
    };
  }

  private verdeling(rijen: Rij[]) {
    const tel = (kolom: string, max = 8) => {
      const c = new Map<string, number>();
      for (const r of rijen) {
        const w = r[kolom] == null ? 'onbekend' : String(r[kolom]);
        c.set(w, (c.get(w) ?? 0) + 1);
      }
      return Object.fromEntries([...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, max));
    };
    return {
      solo_of_groep: tel('solo_of_groep'),
      geslacht: tel('geslacht'),
      land: tel('land'),
      werelddeel: tel('werelddeel'),
      decennium: tel('decennium'),
      hoofdgenre: tel('hoofdgenre'),
    };
  }

  private besteVragen(rijen: Rij[], gesteld: Voorwaarde[], aantal = 5) {
    const n = rijen.length;
    const al = new Set(gesteld.map((v) => `${v.eigenschap}:${v.waarde ?? ''}`));
    const kandidaten: { eigenschap: Eigenschap; operator: Voorwaarde['operator']; waarde?: string | number; vraag: string; ja: number; nee: number; onbekend: number }[] = [];
    const voeg = (eigenschap: Eigenschap, operator: Voorwaarde['operator'], waarde: string | number | undefined, isJa: (r: Rij) => boolean | null) => {
      if (al.has(`${eigenschap}:${waarde ?? ''}`)) return;
      let ja = 0, onbekend = 0;
      for (const r of rijen) {
        const u = isJa(r);
        if (u === null) onbekend++;
        else if (u) ja++;
      }
      const nee = n - ja - onbekend;
      if (ja === 0 || nee === 0) return;
      kandidaten.push({ eigenschap, operator, waarde, vraag: EIGENSCHAPPEN[eigenschap].vraag(String(waarde ?? '')), ja, nee, onbekend });
    };
    for (const [e, def] of Object.entries(EIGENSCHAPPEN) as [Eigenschap, (typeof EIGENSCHAPPEN)[Eigenschap]][]) {
      const k = def.kolom;
      if (def.soort === 'ja_nee') {
        voeg(e, 'is', undefined, (r) => (r[k] == null ? null : r[k] === 1));
      } else if (def.soort === 'tekst') {
        const waarden = new Set(rijen.map((r) => r[k]).filter((w) => w != null) as string[]);
        for (const w of waarden) voeg(e, 'is', w, (r) => (r[k] == null ? null : r[k] === w));
      } else if (def.soort === 'bevat') {
        const waarden = new Set(rijen.flatMap((r) => (r[k] ? String(r[k]).split(', ') : [])));
        for (const w of waarden) voeg(e, 'is', w, (r) => (r[k] == null ? null : String(r[k]).split(', ').includes(w)));
      } else {
        const getallen = rijen.map((r) => r[k]).filter((w) => typeof w === 'number') as number[];
        if (getallen.length < 2) continue;
        getallen.sort((a, b) => a - b);
        let mediaan = getallen[Math.floor(getallen.length / 2)]!;
        if (e === 'decennium') {
          for (const d of new Set(getallen)) voeg(e, 'is', d, (r) => (r[k] == null ? null : r[k] === d));
          continue;
        }
        if (e === 'releasejaar' || e.endsWith('jaar') || e === 'opgericht' || e === 'eerste_editie') mediaan = Math.round(mediaan);
        voeg(e, 'kleiner_dan', mediaan, (r) => (r[k] == null ? null : (r[k] as number) < mediaan));
      }
    }
    // Beste vraag: kleinste grootste-overblijvende groep, dan zo min mogelijk onbekend.
    return kandidaten
      .sort((a, b) => Math.max(a.ja, a.nee) + a.onbekend - (Math.max(b.ja, b.nee) + b.onbekend) || a.onbekend - b.onbekend)
      .slice(0, aantal);
  }
}
