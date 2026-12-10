#!/usr/bin/env python3
"""Importeer alle NPO Radio 2 Top 2000-lijsten (1999-2025) uit de Excel van Erwin Groenhof in SQLite.

Gebruik:
    python3 import_top2000.py <bron.xlsx> <schema.sql> <doel.sqlite> [rapport.md]

Vereist: Python 3.10+, openpyxl.

Werkwijze
1. Lees de jaartabbladen 1999..2025 (Notering, Artiest, Titel, Jaar). Rijen met positie 0
   (de alfabetische lijst onderaan tabblad 2014) worden overgeslagen.
2. Schoon tekst op: BOM, harde spaties, dubbele spaties, HTML-entities, typografische quotes.
3. Bepaal per notering een artiestsleutel en titelsleutel (kleine letters, geen accenten,
   geen leestekens, zonder "The", "&"/"and"/"en"/"vs."/"x" gelijkgetrokken, "ft."/"feat." gelijk).
4. Voeg varianten van hetzelfde nummer samen (union-find), onder de harde voorwaarde dat
   een nummer nooit twee keer in dezelfde editie staat. Zie samenvoegregels hieronder.
5. Splits samenwerkingen in losse artiesten (nummer_artiest).
6. Voeg uitzenddag en -uur toe voor 2025 (tabblad Totaaloverzichtperuur).
7. Controleer: 27 edities x 2000 unieke posities, geen nummer dubbel in een editie.
"""
import collections
import datetime
import difflib
import html
import re
import sqlite3
import sys
import unicodedata

import openpyxl

EERSTE, LAATSTE = 1999, 2025

# ---------------------------------------------------------------------------
# Handmatige correcties (artiestsleutel -> canonieke artiestsleutel).
# Gevonden met een similariteitscontrole over alle artiestsleutels.
ARTIEST_ALIAS = {
    'aha': 'a ha',
    'chris deburgh': 'chris de burgh',
    'jeugd van tegenwoordig': 'de jeugd van tegenwoordig',
    'poemas': 'de poemas',
    'derek & dominoes': 'derek & dominos',
    'emili sande': 'emeli sande',
    'golden earrings': 'golden earring',
    'grand funk rail road': 'grand funk railroad',
    'hazel oconner': 'hazel oconnor',
    'nathalie imbruglia': 'natalie imbruglia',
    'one republic': 'onerepublic',
    'ph d': 'phd',
    'pharrel williams': 'pharrell williams',
    'philip lynott': 'phil lynott',
    'pnk': 'pink',
    'sugar hill gang': 'sugarhill gang',
    'van velzen': 'vanvelzen',
    'charlie lownoise & mental theo': 'charly lownoise & mental theo',
    'goede doel': 'het goede doel',
    'hans de booy': 'hans de booij',
    'poppys': 'les poppys',
    'zucchero fornaciari': 'zucchero',
    'nilsson': 'harry nilsson',
    'koot & bie': 'van kooten & de bie',
    'daryl hall & john oates': 'hall & oates',
    'elvis & jxl': 'elvis & junkie xl',
    '2 brothers on 4th floor': '2 brothers on the 4th floor',
    'bob marley the wailers': 'bob marley & wailers',
    'kate & anna mcgarrigle': 'anna & kate mcgarrigle',
    'bill withers & grover washington': 'bill withers & grover washington jr',
    'marco borsato armin van buuren & davina michelle': 'marco borsato & armin van buuren & davina michelle',
    'blunt james': 'james blunt',
    'omd': 'orchestral manoeuvres in the dark',
    'vicky brown': 'vicki brown',
}

# Artiestvermeldingen met '&', 'en', ',' die één act zijn en niet gesplitst mogen worden,
# ook al komt een deel ervan los voor als artiest.
NIET_SPLITSEN = {
    'ike & tina turner', 'simon & garfunkel', 'earth wind & fire', 'crosby stills nash & young',
    'crosby stills & nash', 'hall & oates', 'acda & de munnik', 'anna & kate mcgarrigle',
    'van kooten & de bie', 'peter paul & mary', 'emerson lake & palmer', 'nick & simon',
    'sam & dave', 'zager & evans', 'brooks & dunn', 'kc & sunshine band', 'kool & gang',
    'mumford & sons', 'florence & machine', 'marcus & martinus', 'ashford & simpson',
    'charly lownoise & mental theo', 'bachman turner overdrive', 'macklemore & ryan lewis',
    'stealers wheel', 'chaka khan & rufus', 'blood sweat & tears', 'everything but the girl',
    'country joe & fish', 'hank the knife & jets', 'suzan & freek', 'sonny & cher', 'peter & gordon',
    'chas & dave', 'jon & vangelis', 'nancy & frank sinatra',
}

# Acts met '&' die ook binnen een langere vermelding heel moeten blijven ("Suzan & Freek & Snelle").
BESCHERMDE_ACTS = ['Suzan & Freek', 'Simon & Garfunkel', 'Acda & De Munnik', 'Acda en De Munnik',
                   'Earth, Wind & Fire', 'Crosby, Stills, Nash & Young', 'Hall & Oates', 'Sonny & Cher']

# Titelvarianten die het algoritme zou samenvoegen maar echt verschillende opnamen zijn.
NIET_SAMENVOEGEN = [
    (('coldplay', 'life in technicolor'), ('coldplay', 'life in technicolor ii')),
    (('aretha franklin', 'think'), ('aretha franklin', 'think blues brothers version')),
    (('matt simons', 'catch & release'), ('matt simons', 'catch & release deepend remix')),
    (('u2', 'one'), ('u2 & mary j blige', 'one')),
    (('u2', 'one'), ('mary j blige & u2', 'one')),
    (('alicia keys', 'empire state of mind'), ('jay z & alicia keys', 'empire state of mind')),
]

# Samenvoegingen uit het Totaaloverzicht van de bronauteur die we NIET overnemen
# (artiestsleutel van een van beide kanten). Bruce Springsteen/CCR is een fout in het overzicht.
AUTEUR_NIET_OVERNEMEN = {
    ('bruce springsteen', 'creedence clearwater revival'),
    ('hot butter', 'popcornmakers'),
    ('lou reed', 'velvet underground'),
    ('niels geusebroek', 'wildstylez ft niels geusebroek'),
}

# Titelwoorden die een andere opname aanduiden: niet automatisch samenvoegen met de versie zonder.
VERSIE_WOORDEN = {'live', 'remix', 'acoustic', 'akoestisch', 'unplugged', 'demo', 'version', 'versie', 'mix', 'edit'}

# ---------------------------------------------------------------------------
APOS = {'’': "'", '‘': "'", '´': "'", '`': "'", '\x92': "'", '“': '"',
        '”': '"', '…': '...', '–': '-', '—': '-'}
FOLD = str.maketrans({'ø': 'o', 'Ø': 'o', 'æ': 'ae', 'Æ': 'ae', 'ß': 'ss', 'Λ': 'a', 'ł': 'l', 'đ': 'd'})


def clean(s):
    """Opschonen voor weergave: BOM, harde spaties, quotes, HTML-entities, dubbele spaties."""
    if s is None:
        return None
    s = html.unescape(str(s))
    for k in ('﻿', '​'):
        s = s.replace(k, '')
    s = s.replace(' ', ' ')
    for k, v in APOS.items():
        s = s.replace(k, v)
    s = unicodedata.normalize('NFC', s)
    return re.sub(r'\s+', ' ', s).strip()


def fold(s):
    s = clean(s).translate(FOLD)
    s = ''.join(c for c in unicodedata.normalize('NFKD', s) if not unicodedata.combining(c))
    return s.casefold()


def artist_key(a, alias=True):
    s = fold(a)
    s = re.sub(r'\b(featuring|feat|ft)\b\.?', ' ft ', s)
    s = re.sub(r'\s(and|en|\+|&|x|vs\.?|versus|met)\s', ' & ', s)
    s = re.sub(r"[.'!]", '', s)
    s = re.sub(r"[^\w& ]", ' ', s)
    s = re.sub(r'\s+', ' ', s).strip()
    s = re.sub(r'^the ', '', s)
    s = re.sub(r'(&|ft) the ', r'\1 ', s)
    return ARTIEST_ALIAS.get(s, s) if alias else s


def title_key(t):
    s = fold(t)
    s = re.sub(r'\(\s*album\s*versie\s*\)|\balbumversie\b', ' ', s)   # (Albumversie) = zelfde nummer
    s = re.sub(r"[.'!?,]", '', s)
    s = re.sub(r'\s(and|&|\+)\s', ' & ', s)
    s = re.sub(r"[^\w& ]", ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def smart_case(s):
    """Weergavenaam: volledig kleine letters (2009-2011) naar Title Case; Title Case-artefacten
    als "4Th" en "T'S" terug naar "4th" en "T's"."""
    if s is None or not isinstance(s, str):
        return s
    if s == s.lower() and any(c.isalpha() for c in s):
        s = re.sub(r"(^|[\s(\-/\"])([a-zà-ÿ])", lambda m: m.group(1) + m.group(2).upper(), s)
    s = re.sub(r"\b(\d+)(St|Nd|Rd|Th)\b", lambda m: m.group(1) + m.group(2).lower(), s)
    s = re.sub(r"(\w)'S\b", r"\1's", s)
    return s


def sort_name(n):
    return re.sub(r'^(the|de|het)\s+', '', n, flags=re.I)


def parse_year(v):
    if v is None:
        return None
    m = re.search(r'\d{4}', str(v))
    return int(m.group()) if m else None


# ---------------------------------------------------------------------------
class UF:
    def __init__(self):
        self.p = {}

    def find(self, x):
        self.p.setdefault(x, x)
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.p[b] = a
        return a


def tokens_contained(small, big):
    s, b = small.split(), big.split()
    if not s or len(s) >= len(b):
        return False
    return any(b[i:i + len(s)] == s for i in range(len(b) - len(s) + 1))


def credit_parts(key):
    return set(p.strip() for p in re.split(r' & | ft ', key) if p.strip())


def main(xlsx, schema, db, rapport=None):
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    log = []
    rows = []   # (jaar, positie, artiest_bron, titel_bron, releasejaar)
    for jaar in range(EERSTE, LAATSTE + 1):
        overgeslagen = 0
        for r in wb[str(jaar)].iter_rows(values_only=True, min_row=2):
            pos = r[0]
            if pos in (None, '') and r[1] in (None, ''):
                continue
            if not isinstance(pos, int) or pos == 0:
                overgeslagen += 1
                continue
            rows.append((jaar, pos, clean(r[1]), clean(r[2]), parse_year(r[3])))
        if overgeslagen:
            log.append(f'Tabblad {jaar}: {overgeslagen} rijen zonder geldige positie overgeslagen (positie 0).')

    # ---- uitzenduren 2025
    uur = {}
    for r in wb['Totaaloverzichtperuur'].iter_rows(values_only=True, min_row=5):
        if r[1] and isinstance(r[7], int) and isinstance(r[4], datetime.datetime):
            m = re.match(r'\s*(\d{1,2}):', str(r[5]))
            uur[r[7]] = (r[4].date().isoformat(), int(m.group(1)) if m else None)

    # ---- sleutels per notering
    recs = []
    for jaar, pos, a, t, j in rows:
        recs.append(dict(jaar=jaar, pos=pos, a=a, t=t, j=j, ak=artist_key(a), tk=title_key(t)))

    # ---- groepen
    uf = UF()
    editions = collections.defaultdict(set)
    years = collections.defaultdict(set)
    for r in recs:
        k = (r['ak'], r['tk'])
        uf.find(k)
        editions[k].add(r['jaar'])
        if r['j']:
            years[k].add(r['j'])
    keys = list(editions)
    verboden = set()
    for x, y in NIET_SAMENVOEGEN:
        verboden.add((x, y)); verboden.add((y, x))
    merges = []

    leden_van = {k: {k} for k in keys}   # root -> sleutels in de groep

    def try_union(k1, k2, reden, jaren_check=True):
        r1, r2 = uf.find(k1), uf.find(k2)
        if r1 == r2:
            return
        g1, g2 = leden_van[r1], leden_van[r2]
        if any((a, b) in verboden for a in g1 for b in g2):
            return
        e1 = set().union(*[editions[q] for q in g1])
        e2 = set().union(*[editions[q] for q in g2])
        if e1 & e2:
            return   # staan samen in één editie: verschillende nummers
        y1 = set().union(*[years[q] for q in g1])
        y2 = set().union(*[years[q] for q in g2])
        if jaren_check and y1 and y2 and min(abs(a - b) for a in y1 for b in y2) > 1:
            return   # releasejaren liggen te ver uit elkaar
        root = uf.union(r1, r2)
        leden_van[root] = g1 | g2
        leden_van.pop(r2 if root == r1 else r1, None)
        merges.append((reden, k1, k2))

    def versie_verschil(t1, t2):
        w1, w2 = set(t1.split()), set(t2.split())
        return bool((w1 ^ w2) & VERSIE_WOORDEN)

    # Regel 1: zelfde artiest, titelvarianten (spelfout, ondertitel, "The", "Part 1").
    per_art = collections.defaultdict(list)
    for k in keys:
        per_art[k[0]].append(k)
    for ak, ks in per_art.items():
        ks.sort()
        for i in range(len(ks)):
            for j in range(i + 1, len(ks)):
                t1, t2 = ks[i][1], ks[j][1]
                if versie_verschil(t1, t2):
                    continue
                n1, n2 = t1.replace(' ', ''), t2.replace(' ', '')
                n1b, n2b = re.sub(r'^(the|a|an|de|het) ', '', t1).replace(' ', ''), re.sub(r'^(the|a|an|de|het) ', '', t2).replace(' ', '')
                ratio = difflib.SequenceMatcher(None, n1, n2).ratio()
                if n1 == n2 or n1b == n2b:
                    try_union(ks[i], ks[j], 'titel: spaties/lidwoord')
                elif ratio >= 0.9 and min(len(n1), len(n2)) >= 6:
                    try_union(ks[i], ks[j], f'titel: spelling ({ratio:.2f})')
                elif tokens_contained(t1, t2) or tokens_contained(t2, t1):
                    try_union(ks[i], ks[j], 'titel: ondertitel/toevoeging')

    # Regel 2: zelfde titel, artiestvermelding is variant (Prince / Prince & The Revolution,
    # Gotye / Gotye ft. Kimbra, A & B / B & A, Jimi Hendrix / Jimi Hendrix Experience).
    per_titel = collections.defaultdict(list)
    for k in keys:
        per_titel[k[1]].append(k)
    for tk, ks in per_titel.items():
        ks.sort()
        for i in range(len(ks)):
            for j in range(i + 1, len(ks)):
                a1, a2 = ks[i][0], ks[j][0]
                p1, p2 = credit_parts(a1), credit_parts(a2)
                if p1 & p2 or a1.startswith(a2 + ' ') or a2.startswith(a1 + ' ') \
                        or difflib.SequenceMatcher(None, a1, a2).ratio() >= 0.9:
                    try_union(ks[i], ks[j], 'artiest: vermeldingsvariant')

    # Regel 3: neem de indeling van het Totaaloverzicht (de bronauteur) over: elke rij daar is één nummer
    # met per editie de positie. Varianten die daar samen staan (bv. "No Woman No Cry" en "(Live)")
    # worden samengevoegd, tenzij ze samen in één editie staan of in AUTEUR_NIET_OVERNEMEN staan.
    pos2key = {(r['jaar'], r['pos']): (r['ak'], r['tk']) for r in recs}
    to = wb['Totaaloverzicht']
    hdr = None
    for r in to.iter_rows(values_only=True, min_row=1, max_col=40):
        if hdr is None:
            if r[1] == 'Artiest':
                hdr = {i: int(v) for i, v in enumerate(r) if isinstance(v, str) and v.isdigit()}
            continue
        ks = []
        for i, jaar in hdr.items():
            v = r[i] if i < len(r) else None
            if isinstance(v, int) and (jaar, v) in pos2key:
                ks.append(pos2key[(jaar, v)])
        for k in ks[1:]:
            if uf.find(k) == uf.find(ks[0]):
                continue
            if (ks[0][0], k[0]) in AUTEUR_NIET_OVERNEMEN or (k[0], ks[0][0]) in AUTEUR_NIET_OVERNEMEN:
                log.append(f'Totaaloverzicht-samenvoeging niet overgenomen: {ks[0]} + {k}')
                continue
            try_union(ks[0], k, 'totaaloverzicht bronauteur', jaren_check=False)

    # ---- nummers samenstellen
    groepen = collections.defaultdict(list)
    for r in recs:
        groepen[uf.find((r['ak'], r['tk']))].append(r)

    # ---- artiesten: bekende losse vermeldingen
    losse_credit = {}   # artiestsleutel -> meest recente spelling
    for r in sorted(recs, key=lambda r: r['jaar']):
        losse_credit[r['ak']] = r['a']

    def split_credit(credit):
        """Geeft [(naam, rol)] terug."""
        c = re.sub(r'\s*\(.*?\)\s*', ' ', credit).strip()      # "Silk Sonic (Bruno Mars & ...)" -> Silk Sonic
        delen = re.split(r'\s+(?:featuring|feat\.?|ft\.?)\s*', c, flags=re.I)
        hoofd, feat = delen[0], [d for d in delen[1:] if d]
        out = []

        def split_amp(s):
            if artist_key(s) in NIET_SPLITSEN:
                return [s]
            beschermd = {}
            for i, act in enumerate(BESCHERMDE_ACTS):
                m = re.search(re.escape(act), s, flags=re.I)
                if m:
                    ph = f'\x00{i}\x00'
                    beschermd[ph] = m.group()
                    s = s[:m.start()] + ph + s[m.end():]
            parts = [p for p in re.split(r'\s+(?:&|and|en|\+|x|vs\.?|met|avec)\s+|,\s+', s, flags=re.I) if p]
            parts = [beschermd.get(p, p) for p in parts]
            if len(parts) == 1:
                return parts
            for p in parts:
                if artist_key(p) in losse_credit or p in beschermd.values():
                    continue
                # onbekend deel: alleen splitsen als het een volledige naam lijkt (2+ woorden, geen lidwoord vooraan)
                if len(p.split()) < 2 or re.match(r'(the|his|her|zijn|haar|de|het|les)\b', p, flags=re.I):
                    return [s if not beschermd else ' & '.join(parts)]
            return parts

        for i, p in enumerate(split_amp(hoofd)):
            out.append((p, 'hoofd'))
        for f in feat:
            for p in split_amp(f):
                out.append((p, 'featuring'))
        return out

    nummers = []
    spelling = collections.defaultdict(collections.Counter)   # artiestsleutel -> Counter((jaar, naam))
    for r in recs:
        for naam, _ in split_credit(r['a']):
            spelling[artist_key(naam)][(r['jaar'], naam)] += 1
    artiesten = {}
    for k, cnt in spelling.items():
        (jaar, naam), _ = max(cnt.items(), key=lambda kv: (kv[0][0], kv[1]))
        artiesten[k] = dict(naam=smart_case(naam), alias={n for (_, n) in cnt})
    for root, rs in groepen.items():
        rs.sort(key=lambda r: (r['jaar'], -r['pos']))
        laatste = rs[-1]
        titel = smart_case(laatste['t'])
        credit = smart_case(laatste['a'])
        jaar_rel = next((r['j'] for r in reversed(rs) if r['j']), None)
        leden = []
        for naam, rol in split_credit(laatste['a']):
            k = artist_key(naam)
            if k not in [l[0] for l in leden]:
                leden.append((k, rol))
        nummers.append(dict(titel=titel, credit=credit, jaar=jaar_rel, tk=laatste['tk'], ak=laatste['ak'],
                            rs=rs, leden=leden))

    # ---- schrijven
    con = sqlite3.connect(db)
    con.executescript(open(schema, encoding='utf-8').read())
    for jaar in range(EERSTE, LAATSTE + 1):
        con.execute('INSERT INTO editie VALUES (?,?,?)', (jaar, 2000, str(jaar)))
    art_id = {}
    gebruikt = {k for n in nummers for k, _ in n['leden']}
    artiesten = {k: v for k, v in artiesten.items() if k in gebruikt}
    for i, (k, info) in enumerate(sorted(artiesten.items(), key=lambda kv: sort_name(kv[1]['naam']).casefold()), 1):
        art_id[k] = i
        con.execute('INSERT INTO artiest VALUES (?,?,?,?)', (i, info['naam'], sort_name(info['naam']), k))
        for al in sorted(info['alias'] | {info['naam']}):
            con.execute('INSERT INTO artiest_alias VALUES (?,?)', (i, al))
    nummers.sort(key=lambda n: (sort_name(n['credit']).casefold(), n['titel'].casefold()))
    for i, n in enumerate(nummers, 1):
        con.execute('INSERT INTO nummer VALUES (?,?,?,?,?,?)', (i, n['titel'], n['credit'], n['jaar'], n['tk'], n['ak']))
        for v, (k, rol) in enumerate(n['leden'], 1):
            con.execute('INSERT INTO nummer_artiest VALUES (?,?,?,?)', (i, art_id[k], rol, v))
        for r in n['rs']:
            d, u = uur.get(r['pos'], (None, None)) if r['jaar'] == 2025 else (None, None)
            con.execute('INSERT INTO notering VALUES (?,?,?,?,?,?,?,?)',
                        (r['jaar'], r['pos'], i, r['a'], r['t'], r['j'], d, u))
        varianten = sorted({r['a'] for r in n['rs']} | {r['t'] for r in n['rs']})
        con.execute('INSERT INTO zoek VALUES (?,?,?,?)', (i, n['titel'], n['credit'], ' | '.join(varianten)))
    con.commit()

    # ---- controles
    fouten = []
    for jaar, cnt, mn, mx, uniek in con.execute(
            'SELECT editie_jaar, COUNT(*), MIN(positie), MAX(positie), COUNT(DISTINCT nummer_id) FROM notering GROUP BY editie_jaar'):
        if (cnt, mn, mx, uniek) != (2000, 1, 2000, 2000):
            fouten.append(f'Editie {jaar}: {cnt} noteringen, posities {mn}-{mx}, {uniek} unieke nummers')
    n_ed = con.execute('SELECT COUNT(DISTINCT editie_jaar) FROM notering').fetchone()[0]
    if n_ed != LAATSTE - EERSTE + 1:
        fouten.append(f'{n_ed} edities gevonden')
    n_uur = con.execute('SELECT COUNT(*) FROM notering WHERE editie_jaar=2025 AND uitzend_uur IS NOT NULL').fetchone()[0]
    if n_uur != 2000:
        fouten.append(f'2025: {n_uur} noteringen met uitzenduur')
    stats = dict(
        noteringen=con.execute('SELECT COUNT(*) FROM notering').fetchone()[0],
        nummers=con.execute('SELECT COUNT(*) FROM nummer').fetchone()[0],
        artiesten=con.execute('SELECT COUNT(*) FROM artiest').fetchone()[0],
        samenwerkingen=con.execute('SELECT COUNT(*) FROM (SELECT nummer_id FROM nummer_artiest GROUP BY nummer_id HAVING COUNT(*)>1)').fetchone()[0],
        releasejaar_wisselend=con.execute('SELECT COUNT(*) FROM (SELECT nummer_id FROM notering WHERE releasejaar_bron IS NOT NULL GROUP BY nummer_id HAVING COUNT(DISTINCT releasejaar_bron)>1)').fetchone()[0],
    )
    con.execute('PRAGMA optimize')
    con.close()

    print('Statistieken:', stats)
    print('Controle:', 'OK' if not fouten else fouten)
    if rapport:
        with open(rapport, 'w', encoding='utf-8') as f:
            f.write('# Importrapport Top 2000\n\n')
            f.write('## Resultaat\n\n')
            for k, v in stats.items():
                f.write(f'- {k}: {v}\n')
            f.write(f'- uitzenddag/-uur bekend voor 2025: {n_uur} noteringen\n')
            f.write('\n## Controles\n\n')
            f.write('- Alle 27 edities hebben 2000 noteringen, posities 1-2000, 2000 verschillende nummers.\n' if not fouten
                    else ''.join(f'- FOUT: {x}\n' for x in fouten))
            for l in log:
                f.write(f'- {l}\n')
            f.write(f'\n## Automatische samenvoegingen ({len(merges)})\n\n')
            f.write('Elke regel: reden | variant 1 (artiest / titel) | variant 2. Controleer en voeg zo nodig toe aan NIET_SAMENVOEGEN.\n\n')
            for reden, k1, k2 in sorted(merges):
                f.write(f'- {reden} | {k1[0]} / {k1[1]} | {k2[0]} / {k2[1]}\n')
    return 0 if not fouten else 1


if __name__ == '__main__':
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(*sys.argv[1:5]))
