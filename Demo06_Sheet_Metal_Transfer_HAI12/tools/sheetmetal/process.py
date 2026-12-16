"""Process data of the KNOWN sheet-metal parts (Demo 06), computed from their layout (parts.json) with published rules.

Every value says where it comes from:
- V-die opening: AMADA tooling catalogue, material thickness 0.5-2.5 mm -> V = 6 x t (3-8 mm -> 8 x t), rounded up to a
  standard die (6, 8, 10, 12, 16, 20, 25 mm). The Fabricator: 8 x t is the common rule, never less than 6 x t.
- Air-bend force, mild steel: tons per inch = 575 x t^2 / V / 12 (t and V in inches; The Fabricator, "Choose the right
  press brake tooling"), times the bend length. Reported in tonnes-force and kN (1 short ton = 8.896 kN).
- Minimum formed flange: rule of thumb 0.7 x V + t (the flange must span the die shoulder); labelled as such.
- K-factor 0.42 for air-bent mild steel with r = t (SendCutSend: K usually 0.30-0.50). Bend allowance
  BA = pi/180 x angle x (r + K x t); flat blank = sum of flats (between tangent lines) + sum of BA, by the bend length.
- Bend order and punch: shop practice by family (outer bends first; a gooseneck punch where a formed flange points back
  at the punch); labelled "rule-based".
- Holes: turret punch when a standard round or obround tool exists, laser otherwise; cut-outs laser. PEM self-clinching
  nuts (PennEngineering types S/CLS metric): mounting hole M3 4.22, M4 5.41, M5 6.35 mm; shank -1 for sheet >= 1.0 mm,
  -2 for >= 1.4 mm; min distance hole centre to edge M3 4.8, M4 6.9, M5 7.1 mm.
"""
import json, math, sys

src = json.load(open(sys.argv[1]))
STD_V = [6, 8, 10, 12, 16, 20, 25]
ROUND_TOOLS = [3.4, 4.22, 4.5, 5.41, 5.5, 6.35, 8.0, 10.0]  # turret round punches in the shop's library
OBROUND_TOOLS = [(16, 6), (20, 6), (20, 6.4), (16, 6.4)]  # obround punches (length, width)
PEM = {4.22: ('M3', 4.8), 5.41: ('M4', 6.9), 6.35: ('M5', 7.1)}
K = 0.42


def vdie(t):
    v = (6 if t <= 2.5 else 8 if t <= 8 else 10) * t
    return next(x for x in STD_V if x >= v - 1e-9)


def tons(t, V, L):  # air bend, mild steel; t, V, L in mm -> short tons
    ti, vi, li = t / 25.4, V / 25.4, L / 25.4
    return 575 * ti * ti / vi / 12 * li


SEQ = {'L': [['B1']], 'U': [['B1'], ['B2', 'goose']], 'Z': [['B1'], ['B2', 'flip']],
       'HAT': [['B1'], ['B4'], ['B2', 'goose'], ['B3', 'goose']], 'J': [['B1'], ['B2'], ['B3', 'goose']]}

out = []
for p in src['parts']:
    if p['role'] != 'known':
        continue
    t, r, W = p['t'], p['r'], p['W']
    V = vdie(t)
    flats = p['flats']
    bends = []
    order = {b[0]: (i + 1, b[1:]) for i, b in enumerate(SEQ[p['family']])}
    for i, b in enumerate(p['bends']):
        a, c = flats[i]['len'], flats[i + 1]['len']
        T = tons(t, V, W)
        mf = 0.7 * V + t
        seq, opts = order[b['id']]
        punch = 'Gooseneck punch 88°, R%.1f' % r if 'goose' in opts else 'Straight punch 88°, R%.1f' % r
        short = min(a, c)
        bends.append({'id': b['id'], 'angle': b['angle'], 'dir': b['dir'], 'r': r, 'length': W, 'flanges': [a, c],
                      'seq': seq, 'flip': 'flip' in opts, 'punch': punch, 'die': 'V%d die 88° (V = %.0f mm)' % (V, V), 'V': V,
                      'tonnes': round(T * 0.9072, 2), 'kN': round(T * 8.896, 1), 'min_flange': round(mf, 1),
                      'backgauge': round(short + r + t, 1), 'ok': short + r + t >= mf,
                      'axis_point': b['axis_point'], 'axis_dir': b['axis_dir'],
                      'BA': round(math.pi / 180 * b['angle'] * (r + K * t), 3)})
    cuts = []
    for c in p['cuts']:
        if c['kind'] in ('pem', 'clear', 'hole'):
            d = c['d']; tool = next((x for x in ROUND_TOOLS if abs(x - d) < 0.02), None)
            m = {'method': 'Turret punch' if tool else 'Laser', 'tool': ('Round Ø%.2f' % tool) if tool else None}
            if c['kind'] == 'pem':
                th, edge = PEM[min(PEM, key=lambda x: abs(x - d))]
                shank = '2' if t >= 1.4 else '1'
                m['hardware'] = {'part': 'PEM CLS-%s-%s' % (th, shank), 'thread': th, 'min_edge': edge, 'side': 'punch side'}
        elif c['kind'] == 'slot':
            tool = next(((l, w) for l, w in OBROUND_TOOLS if abs(l - c['l']) < 0.1 and abs(w - c['w']) < 0.1), None)
            m = {'method': 'Turret punch' if tool else 'Laser', 'tool': ('Obround %gx%g' % tool) if tool else None}
        else:
            m = {'method': 'Laser', 'tool': None}
        cuts.append({**c, **m})
    blank_L = sum(f['len'] for f in flats) + sum(b['BA'] for b in bends)
    out.append({'part': p['name'], 'file': p['file'], 'family': p['family'], 'material': p['material'], 't': t, 'r': r, 'K': K,
                'V': V, 'bends': bends, 'cuts': cuts, 'flats': [{'id': f['id'], 'len': f['len']} for f in flats],
                'blank': {'L': round(blank_L, 2), 'W': W, 'note': 'sum of flats + bend allowances (K = %.2f)' % K},
                'ops': ['Laser: blank outline' + (' + cut-outs' if any(c['method'] == 'Laser' for c in cuts) else ''),
                        'Turret punch: %d holes / slots' % sum(1 for c in cuts if c['method'] == 'Turret punch'),
                        'Deburr', 'PEM insertion: %d nuts' % sum(1 for c in cuts if c.get('hardware')),
                        'Press brake: %d bends' % len(bends)]})
json.dump({'about': __doc__.strip(), 'K': K, 'parts': out}, open(sys.argv[2], 'w'), indent=1)
for o in out:
    print(o['part'], 't', o['t'], 'V', o['V'], 'blank', o['blank'], '| bends', [(b['id'], b['seq'], b['kN'], b['ok']) for b in o['bends']], '| cuts', [(c['id'], c['method'], c.get('hardware', {}).get('part')) for c in o['cuts']])
