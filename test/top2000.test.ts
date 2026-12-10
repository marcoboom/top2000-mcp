// Tests van de databasevragen, direct tegen data/top2000.sqlite.
import { afterAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { Top2000, Top2000Fout } from '../src/top2000.js';
import { vouw, gelijkenis } from '../src/zoeken.js';

const t2k = new Top2000(process.env.TOP2000_DB ?? resolve(__dirname, '..', 'data', 'top2000.sqlite'));
afterAll(() => t2k.close());

const eersteNummer = (r: any) => r.nummers[0];

describe('normalisatie', () => {
  it('vouwt accenten, hoofdletters en "The"', () => {
    expect(vouw('Bløf')).toBe('blof');
    expect(vouw('Céline Dion')).toBe('celine dion');
    expect(vouw('The Beatles')).toBe('beatles');
    expect(vouw('Simon and Garfunkel')).toBe(vouw('Simon & Garfunkel'));
  });
  it('trigramgelijkenis is hoog bij typefouten', () => {
    expect(gelijkenis('boheimian rapsody', 'bohemian rhapsody')).toBeGreaterThan(0.5);
  });
});

describe('zoek', () => {
  it('vindt een exact nummer', () => {
    const n = eersteNummer(t2k.zoek('Bohemian Rhapsody', 'nummer'));
    expect(n.artiest).toBe('Queen');
    expect(n.match).toBe('exact');
  });
  it('vindt een nummer met typefouten', () => {
    const n = eersteNummer(t2k.zoek('Boheimian Rapsody', 'nummer'));
    expect(n.titel).toBe('Bohemian Rhapsody');
  });
  it('vindt artiest + titel samen', () => {
    expect(eersteNummer(t2k.zoek('queen bohemian', 'nummer')).titel).toBe('Bohemian Rhapsody');
  });
  it('vindt een artiest zonder accenten', () => {
    const r: any = t2k.zoek('blof', 'artiest');
    expect(r.artiesten[0].naam).toBe('Bløf');
  });
  it('vindt een artiest met typefout', () => {
    const r: any = t2k.zoek('Fleetwod Mac', 'artiest');
    expect(r.artiesten[0].naam).toBe('Fleetwood Mac');
  });
  it('vindt een artiest onder een oude schrijfwijze', () => {
    const r: any = t2k.zoek('Golden Earrings', 'artiest');
    expect(r.artiesten[0].naam).toBe('Golden Earring');
  });
  it('geeft niets bij onzin', () => {
    const r: any = t2k.zoek('qqxxzz', 'beide');
    expect(r.nummers).toHaveLength(0);
    expect(r.artiesten).toHaveLength(0);
  });
});

describe('lijst', () => {
  it('top 3 van 2025', () => {
    const r = t2k.lijst(2025, 1, 3);
    expect(r.noteringen.map((x: any) => x.titel)).toEqual(['Bohemian Rhapsody', 'Piano Man', 'Hotel California']);
  });
  it('elke editie heeft 2000 posities', () => {
    for (const j of t2k.jaren) expect(t2k.volledigeLijst(j)).toHaveLength(2000);
  });
  it('weigert meer dan 100 posities en onbekende jaren', () => {
    expect(() => t2k.lijst(2025, 1, 101)).toThrow(Top2000Fout);
    expect(() => t2k.lijst(1998, 1, 10)).toThrow(Top2000Fout);
    expect(() => t2k.lijst(2025, 10, 5)).toThrow(Top2000Fout);
  });
  it('standaard 50 posities', () => {
    expect(t2k.lijst(2003).noteringen).toHaveLength(50);
  });
});

describe('verloop_nummer', () => {
  it('Hotel California', () => {
    const id = eersteNummer(t2k.zoek('Eagles Hotel California', 'nummer')).nummer_id;
    const r = t2k.verloopNummer(id);
    expect(r.verloop).toHaveLength(t2k.jaren.length);
    expect(r.verloop.find((v) => v.jaar === 2025)!.positie).toBe(3);
    expect(r.hoogste_positie).toBeLessThanOrEqual(3);
    expect(r.aantal_noteringen).toBe(r.verloop.filter((v) => v.positie !== null).length);
  });
  it('onbekend id', () => {
    expect(() => t2k.verloopNummer(999999)).toThrow(Top2000Fout);
  });
});

describe('artiest_overzicht', () => {
  it('telt samenwerkingen mee (Amy Winehouse via Mark Ronson)', () => {
    const id = t2k.zoekArtiestId('Amy Winehouse');
    const r: any = t2k.artiestOverzicht(id);
    expect(r.nummers.some((n: any) => n.rol === 'featuring' || /Ronson/.test(n.artiest_credit))).toBe(true);
  });
  it('Queen in 2025 op positievolgorde', () => {
    const r: any = t2k.artiestOverzicht(t2k.zoekArtiestId('Queen'), 2025);
    expect(r.nummers[0].titel).toBe('Bohemian Rhapsody');
    expect(r.aantal_in_jaar).toBe(r.nummers.length);
    expect(r.aantal_in_jaar).toBeGreaterThan(5);
  });
  it('onduidelijke naam geeft suggesties', () => {
    expect(() => t2k.zoekArtiestId('Queeen')).toThrow(/Bedoel je/);
  });
});

describe('stijgers_dalers', () => {
  it('stijgers zijn positief en aflopend', () => {
    const r: any = t2k.stijgersDalers(2025, 'stijgers', 10);
    expect(r.noteringen).toHaveLength(10);
    for (const n of r.noteringen) expect(n.stijging).toBe(n.positie_vorig_jaar - n.positie);
    expect(r.noteringen[0].stijging).toBeGreaterThanOrEqual(r.noteringen[9].stijging);
  });
  it('dalers zijn negatief', () => {
    const r: any = t2k.stijgersDalers(2025, 'dalers', 5);
    expect(r.noteringen.every((n: any) => n.stijging < 0)).toBe(true);
  });
  it('1999 heeft geen vorig jaar', () => {
    expect(() => t2k.stijgersDalers(1999, 'stijgers')).toThrow(Top2000Fout);
  });
});

describe('nieuw_en_uitgevallen', () => {
  it('in = uit (lijst blijft 2000)', () => {
    for (const j of t2k.jaren.slice(1)) {
      const r = t2k.nieuwEnUitgevallen(j, 1);
      expect(r.aantallen.nieuw + r.aantallen.terugkeerders).toBe(r.aantallen.uitgevallen);
    }
  });
  it('respecteert limiet', () => {
    const r = t2k.nieuwEnUitgevallen(2025, 5);
    expect(r.uitgevallen.length).toBeLessThanOrEqual(5);
  });
});

describe('uitzendmoment', () => {
  it('nummer 1 van 2025 op 31 december 23 uur', () => {
    const id = eersteNummer(t2k.zoek('Bohemian Rhapsody', 'nummer')).nummer_id;
    const r: any = t2k.uitzendmoment({ nummer_id: id });
    expect(r.uitzendingen).toContainEqual({ jaar: 2025, positie: 1, uitzend_datum: '2025-12-31', uitzend_uur: 23 });
  });
  it('dag + uur', () => {
    const r: any = t2k.uitzendmoment({ datum: '2025-12-31', uur: 23 });
    expect(r.nummers.at(-1).positie).toBe(1);
  });
  it('dagoverzicht telt op', () => {
    let totaal = 0;
    for (const d of ['2025-12-25', '2025-12-26', '2025-12-27', '2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31']) {
      totaal += (t2k.uitzendmoment({ datum: d }) as any).uren.reduce((a: number, u: any) => a + u.aantal, 0);
    }
    expect(totaal).toBe(2000);
  });
  it('onbekende dag', () => {
    expect(() => t2k.uitzendmoment({ datum: '2024-12-31', uur: 10 })).toThrow(Top2000Fout);
  });
});

describe('statistiek', () => {
  it('decennia tellen op tot 2000', () => {
    const r: any = t2k.statistiek('decennium', 2025);
    expect(r.decennia.reduce((a: number, d: any) => a + d.aantal, 0)).toBe(2000);
  });
  it('decennia per editie', () => {
    const r: any = t2k.statistiek('decennium');
    expect(Object.keys(r.per_editie)).toHaveLength(t2k.jaren.length);
  });
  it('artiest, releasejaar en altijd_genoteerd', () => {
    expect((t2k.statistiek('artiest', undefined, 5) as any).artiesten).toHaveLength(5);
    expect((t2k.statistiek('artiest', 2025, 5) as any).artiesten).toHaveLength(5);
    expect((t2k.statistiek('releasejaar', 2025, 5) as any).releasejaren).toHaveLength(5);
    const a: any = t2k.statistiek('altijd_genoteerd', undefined, 100);
    expect(a.aantal_totaal).toBeGreaterThan(50);
    expect(a.nummers.map((n: any) => n.titel)).toContain('Bohemian Rhapsody');
  });
});

describe('nummers_filteren', () => {
  const basis = { sorteer: 'artiest' as const, limiet: 500, offset: 0 };
  it('nummers met precies één notering, op artiest en titel', () => {
    const r: any = t2k.nummersFilteren({ ...basis, min_noteringen: 1, max_noteringen: 1 });
    expect(r.totaal).toBe(687);
    expect(r.aantal).toBe(500);
    expect(r.volgende_offset).toBe(500);
    expect(r.nummers.every((n: any) => n.aantal_noteringen === 1 && n.jaar && n.positie)).toBe(true);
    const rest: any = t2k.nummersFilteren({ ...basis, min_noteringen: 1, max_noteringen: 1, offset: 500 });
    expect(rest.aantal).toBe(187);
    expect(rest.volgende_offset).toBeUndefined();
    const ids = new Set([...r.nummers, ...rest.nummers].map((n: any) => n.nummer_id));
    expect(ids.size).toBe(687);
  });
  it('sorteert op artiest zonder "The"', () => {
    const r: any = t2k.nummersFilteren({ ...basis, in_jaar: 2025 });
    const i = r.nummers.findIndex((n: any) => n.artiest === 'The Beatles');
    expect(i).toBeGreaterThan(-1);
    expect(r.nummers.slice(0, i).some((n: any) => /^[c-z]/i.test(n.artiest.replace(/^the /i, '')))).toBe(false);
  });
  it('combineert filters', () => {
    const r: any = t2k.nummersFilteren({ ...basis, sorteer: 'hoogste_positie', releasejaar_van: 1980, releasejaar_tot: 1989, hoogste_positie_max: 10 });
    expect(r.totaal).toBeGreaterThan(0);
    expect(r.nummers.every((n: any) => n.releasejaar >= 1980 && n.releasejaar <= 1989 && n.hoogste_positie <= 10)).toBe(true);
    const weg: any = t2k.nummersFilteren({ ...basis, in_jaar: 2024, niet_in_jaar: 2025 });
    expect(weg.totaal).toBe(t2k.nieuwEnUitgevallen(2025, 1).aantallen.uitgevallen);
  });
});
