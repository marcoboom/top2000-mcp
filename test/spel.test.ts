// Tests van het 'Wie is het'-spel en de MusicBrainz-verrijking (alleen als de database verrijkt is).
import { afterAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { Top2000, Top2000Fout } from '../src/top2000.js';
import { WieIsHet } from '../src/spel.js';

const t2k = new Top2000(process.env.TOP2000_DB ?? resolve(__dirname, '..', 'data', 'top2000.sqlite'));
const spel = new WieIsHet(t2k.db);
afterAll(() => t2k.close());

const id = (naam: string) => t2k.zoekArtiestId(naam);

describe.runIf(spel.beschikbaar)('MusicBrainz-gegevens', () => {
  it('kent groepen, land en leden', () => {
    const m: any = spel.artiestMetadata(id('AC/DC'));
    expect(m.solo_of_groep).toBe('groep');
    expect(m.land).toBe('Australië');
    expect(m.leden.some((l: any) => l.naam === 'Angus Young')).toBe(true);
  });
  it('kent geslacht en geboortejaar van solo-artiesten', () => {
    const m: any = spel.artiestMetadata(id('Adele'));
    expect(m).toMatchObject({ solo_of_groep: 'solo', geslacht: 'vrouw', land: 'Verenigd Koninkrijk' });
    expect(m.begindatum).toMatch(/^1988/);
  });
});

describe.runIf(spel.beschikbaar)('wie_is_het', () => {
  it('filtert op voorwaarden', () => {
    const r: any = spel.kandidaten({
      voorwaarden: [
        { eigenschap: 'solo_of_groep', operator: 'is', waarde: 'groep' },
        { eigenschap: 'land', operator: 'is', waarde: 'australië' },
        { eigenschap: 'decennium', operator: 'is', waarde: 1990 },
      ],
      limiet: 100,
    });
    expect(r.totaal).toBeGreaterThan(0);
    expect(r.kandidaten.every((k: any) => k.solo_of_groep === 'groep' && k.land === 'Australië' && k.decennium === 1990)).toBe(true);
    expect(r.kandidaten.some((k: any) => k.titel === 'Thunderstruck')).toBe(true);
  });

  it('is_niet sluit uit en ja/nee werkt zonder waarde', () => {
    const alle: any = spel.kandidaten({ voorwaarden: [], in_jaar: 2025, top: 100, limiet: 0 });
    const nl: any = spel.kandidaten({ voorwaarden: [{ eigenschap: 'land', operator: 'is', waarde: 'Nederland' }], in_jaar: 2025, top: 100, limiet: 0 });
    const nietNl: any = spel.kandidaten({ voorwaarden: [{ eigenschap: 'land', operator: 'is_niet', waarde: 'Nederland' }], in_jaar: 2025, top: 100, limiet: 0 });
    expect(alle.totaal).toBe(100);
    expect(nl.totaal + nietNl.totaal).toBe(100);
    const dood: any = spel.kandidaten({ voorwaarden: [{ eigenschap: 'overleden', operator: 'is' }], in_jaar: 2025, top: 100, limiet: 100 });
    expect(dood.kandidaten.every((k: any) => k.overleden === 1)).toBe(true);
  });

  it('stelt vragen voor die de groep zo goed mogelijk halveren', () => {
    const r: any = spel.kandidaten({ voorwaarden: [], in_jaar: 2025, top: 200, limiet: 0 });
    const v = r.beste_vragen[0];
    expect(v.vraag).toMatch(/\?$/);
    expect(Math.max(v.ja, v.nee) + v.onbekend).toBeLessThanOrEqual(120);
  });

  it('geeft nette fouten', () => {
    expect(() => spel.kandidaten({ voorwaarden: [{ eigenschap: 'land', operator: 'is' }], limiet: 5 })).toThrow(Top2000Fout);
    expect(() => spel.kandidaten({ voorwaarden: [{ eigenschap: 'land', operator: 'kleiner_dan', waarde: 'NL' }], limiet: 5 })).toThrow(Top2000Fout);
  });
});
