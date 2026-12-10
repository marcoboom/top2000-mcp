// Tekstnormalisatie en fuzzy zoeken (typefouten, accenten, oude spellingen).
// Alles draait in het geheugen: ~5.000 nummers en ~2.000 artiesten is klein genoeg.

const SPECIAAL: Record<string, string> = {
  ø: 'o', Ø: 'o', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ß: 'ss', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', ı: 'i',
};

/** Kleine letters, zonder accenten en leestekens, "&"/"and"/"en" gelijk, zonder voorloop-"the". */
export function vouw(s: string): string {
  let t = s.replace(/[øØæÆœŒßłŁđĐı]/g, (c) => SPECIAAL[c] ?? c);
  t = t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  t = t.replace(/['’`´.!]/g, '');
  t = t.replace(/\s(and|en|\+|&|x|vs|versus)\s/g, ' & ');
  t = t.replace(/\b(featuring|feat|ft)\b/g, ' ft ');
  t = t.replace(/[^\p{L}\p{N}& ]+/gu, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t.replace(/^the /, '');
}

function trigrammen(s: string): Set<string> {
  const t = `  ${s.replace(/ /g, '  ')}  `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

/** Dice-overeenkomst op trigrammen, 0..1. */
export function gelijkenis(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = trigrammen(a);
  const tb = trigrammen(b);
  let gemeen = 0;
  for (const g of ta) if (tb.has(g)) gemeen++;
  return (2 * gemeen) / (ta.size + tb.size);
}

export interface Kandidaat<T> {
  item: T;
  /** Volledige vormen (gevouwen), bv. titel, "artiest titel", aliassen. */
  vormen: string[];
  /** Losse woorden uit alle vormen, voor prefix-matching. */
  woorden: Set<string>;
  /** Hoe bekend (voor volgorde bij gelijke score). */
  gewicht: number;
}

export function maakKandidaat<T>(item: T, teksten: string[], gewicht: number): Kandidaat<T> {
  const vormen = [...new Set(teksten.map(vouw).filter(Boolean))];
  const woorden = new Set(vormen.flatMap((v) => v.split(' ')));
  return { item, vormen, woorden, gewicht };
}

export interface Treffer<T> {
  item: T;
  score: number;
  match: 'exact' | 'woorden' | 'fuzzy';
}

const DREMPEL_FUZZY = 0.42;

export function zoekIn<T>(kandidaten: Kandidaat<T>[], tekst: string, limiet: number): Treffer<T>[] {
  const q = vouw(tekst);
  if (!q) return [];
  const qWoorden = q.split(' ');
  const treffers: Treffer<T>[] = [];
  for (const k of kandidaten) {
    if (k.vormen.includes(q)) {
      treffers.push({ item: k.item, score: 1, match: 'exact' });
      continue;
    }
    // Alle zoekwoorden komen voor als (begin van een) woord.
    const alleWoorden = qWoorden.every((w) => {
      if (k.woorden.has(w)) return true;
      if (w.length < 2) return false;
      for (const kw of k.woorden) if (kw.startsWith(w)) return true;
      return false;
    });
    if (alleWoorden) {
      treffers.push({ item: k.item, score: 0.9, match: 'woorden' });
      continue;
    }
    let beste = 0;
    for (const v of k.vormen) beste = Math.max(beste, gelijkenis(q, v));
    if (beste >= DREMPEL_FUZZY) treffers.push({ item: k.item, score: Math.round(beste * 0.85 * 100) / 100, match: 'fuzzy' });
  }
  // Zijn er directe treffers, laat dan alleen sterke fuzzy-treffers staan (minder ruis).
  const heeftDirect = treffers.some((t) => t.match !== 'fuzzy');
  const gefilterd = heeftDirect ? treffers.filter((t) => t.match !== 'fuzzy' || t.score >= 0.5) : treffers;
  const gewicht = new Map(kandidaten.map((k) => [k.item, k.gewicht]));
  gefilterd.sort((a, b) => b.score - a.score || (gewicht.get(b.item) ?? 0) - (gewicht.get(a.item) ?? 0));
  return gefilterd.slice(0, limiet);
}
