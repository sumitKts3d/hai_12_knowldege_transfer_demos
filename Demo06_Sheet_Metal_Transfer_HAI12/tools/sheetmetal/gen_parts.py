"""Generate a family of sheet-metal parts (STEP) and their ground-truth layout for the HOOPS AI sheet-metal demo (Demo 06).

Each part is a sheet cross-section (flats joined by bends of inner radius r) swept along the bend length W, so every bend
is a true pair of cylindrical faces (inner radius r, outer r + t) and every flat is a pair of parallel planes. Holes,
slots and cut-outs are then cut through the flats. Families: L, U (channel), Z, hat, J. Sizes in mm.

Output per part: <name>.step and an entry in parts.json with the material, thickness, the flats and bends in order
(lengths, angles, bend axis line), and every cut feature (kind, size, centre, axis, flat it sits on). The demo's process
data for the KNOWN parts is computed from this layout (process.py); NEW parts are used by geometry only.
"""
import json, math, os, sys
import cadquery as cq

OUT = sys.argv[1] if len(sys.argv) > 1 else 'out'
os.makedirs(OUT, exist_ok=True)

# PEM self-clinching nut mounting holes (PennEngineering, types S/CLS metric): M3 4.22, M4 5.41, M5 6.35 mm
PEM_HOLE = {'M3': 4.22, 'M4': 5.41, 'M5': 6.35}
CLEAR = {'M3': 3.4, 'M4': 4.5, 'M5': 5.5}  # ISO 273 medium clearance holes


def build(name, t, segs, W, feats, role, family, material='CRS (mild steel)'):
    """segs: [L0, a1, L1, a2, L2, ...] flat lengths (mm, between bend tangent lines) and bend angles (deg, + = up)."""
    r = t  # inner bend radius = thickness (a common default)
    rc = r + t / 2  # centreline radius
    p = (0.0, 0.0); h = (1.0, 0.0)  # position and heading in the section plane (x, z)
    edges, flats, bends = [], [], []
    P3 = lambda q: cq.Vector(q[0], 0, q[1])
    for i, s in enumerate(segs):
        if i % 2 == 0:  # flat
            q = (p[0] + s * h[0], p[1] + s * h[1])
            edges.append(cq.Edge.makeLine(P3(p), P3(q)))
            n = (-h[1], h[0])
            flats.append({'id': 'F%d' % (len(flats) + 1), 'len': s, 'start': p, 'dir': h, 'normal': n})
            p = q
        else:  # bend
            a = math.radians(s); sg = 1 if a > 0 else -1
            n = (-h[1] * sg, h[0] * sg)  # towards the bend centre
            c = (p[0] + rc * n[0], p[1] + rc * n[1])
            def rot(v, ang):
                return (v[0] * math.cos(ang) - v[1] * math.sin(ang), v[0] * math.sin(ang) + v[1] * math.cos(ang))
            v = (p[0] - c[0], p[1] - c[1])
            vm, ve = rot(v, a / 2), rot(v, a)
            m, q = (c[0] + vm[0], c[1] + vm[1]), (c[0] + ve[0], c[1] + ve[1])
            edges.append(cq.Edge.makeThreePointArc(P3(p), P3(m), P3(q)))
            bends.append({'id': 'B%d' % (len(bends) + 1), 'angle': abs(s), 'dir': 'up' if a > 0 else 'down', 'r': r,
                          'axis_point': [c[0], 0, c[1]], 'axis_dir': [0, 1, 0], 'length': W})
            h = rot(h, a); p = q
    path = cq.Wire.assembleEdges(edges)
    prof = cq.Workplane('YZ').center(W / 2, 0).rect(W, t)
    solid = prof.sweep(cq.Workplane().add(path), transition='round').val()
    # cut features on flats: (flat index, along fraction, across position y, kind, size)
    cuts = []
    for f in feats:
        fl = flats[f['flat']]
        u = f['at'] * fl['len']
        cx = fl['start'][0] + u * fl['dir'][0]; cz = fl['start'][1] + u * fl['dir'][1]
        nrm = cq.Vector(fl['normal'][0], 0, fl['normal'][1]); ctr = cq.Vector(cx, f['y'], cz)
        base = ctr - nrm * (t + 2)
        if f['kind'] in ('pem', 'clear', 'hole'):
            d = PEM_HOLE[f['size']] if f['kind'] == 'pem' else CLEAR[f['size']] if f['kind'] == 'clear' else f['d']
            tool = cq.Solid.makeCylinder(d / 2, 2 * t + 4, base, nrm)
            info = {'d': d}
        else:  # slot or rectangular cut-out in the flat's plane: x along the flat, y across
            pl = cq.Plane(origin=base, xDir=cq.Vector(fl['dir'][0], 0, fl['dir'][1]), normal=nrm)
            wp = cq.Workplane(pl)
            tool = (wp.slot2D(f['l'], f['w']) if f['kind'] == 'slot' else wp.rect(f['l'], f['w'])).extrude(2 * t + 4).val()
            info = {'l': f['l'], 'w': f['w']}
        solid = solid.cut(tool)
        cuts.append({'id': 'H%d' % (len(cuts) + 1), 'kind': f['kind'], 'size': f.get('size'), **info, 'flat': fl['id'],
                     'center': [cx, f['y'], cz], 'axis': [fl['normal'][0], 0, fl['normal'][1]]})
    cq.exporters.export(cq.Workplane().add(solid), os.path.join(OUT, name + '.step'))
    bb = solid.BoundingBox()
    return {'name': name, 'file': name + '.step', 'role': role, 'family': family, 'material': material, 't': t, 'r': r, 'W': W,
            'segs': segs, 'flats': [{k: v for k, v in f.items()} for f in flats], 'bends': bends, 'cuts': cuts,
            'bbox': [bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax]}


H = lambda flat, at, y, kind, size=None, **kw: {'flat': flat, 'at': at, 'y': y, 'kind': kind, 'size': size, **kw}
parts = []
# ---- known parts (the shop has made these: process data in process.py) -------------------------------------------------
parts.append(build('SM-L-120', 2.0, [60, 90, 40], 120, [H(0, 0.5, 30, 'pem', 'M4'), H(0, 0.5, 90, 'pem', 'M4'), H(1, 0.6, 25, 'clear', 'M5'), H(1, 0.6, 95, 'clear', 'M5')], 'known', 'L'))
parts.append(build('SM-U-100', 2.0, [35, 90, 100, 90, 35], 160, [H(1, 0.5, 40, 'pem', 'M5'), H(1, 0.5, 120, 'pem', 'M5'), H(1, 0.5, 80, 'cutout', l=40, w=30), H(0, 0.55, 80, 'clear', 'M4'), H(2, 0.55, 80, 'clear', 'M4')], 'known', 'U'))
parts.append(build('SM-Z-80', 1.5, [30, 90, 45, -90, 30], 80, [H(0, 0.5, 20, 'clear', 'M4'), H(0, 0.5, 60, 'clear', 'M4'), H(2, 0.5, 40, 'pem', 'M3'), H(1, 0.5, 40, 'slot', l=16, w=6)], 'known', 'Z'))
parts.append(build('SM-HAT-60', 1.5, [20, -90, 30, 90, 60, 90, 30, -90, 20], 150, [H(0, 0.5, 30, 'clear', 'M4'), H(0, 0.5, 120, 'clear', 'M4'), H(4, 0.5, 30, 'clear', 'M4'), H(4, 0.5, 120, 'clear', 'M4'), H(2, 0.5, 75, 'pem', 'M5')], 'known', 'HAT'))
parts.append(build('SM-J-70', 2.0, [15, 90, 50, 90, 70, 90, 40], 100, [H(2, 0.5, 30, 'pem', 'M4'), H(2, 0.5, 70, 'pem', 'M4'), H(1, 0.5, 50, 'slot', l=20, w=6.4)], 'known', 'J'))
parts.append(build('SM-L-80-T15', 1.5, [45, 90, 30], 80, [H(0, 0.5, 20, 'pem', 'M3'), H(0, 0.5, 60, 'pem', 'M3'), H(1, 0.5, 40, 'clear', 'M3')], 'known', 'L'))
# ---- new jobs (geometry only) -----------------------------------------------------------------------------------------
parts.append(build('NEW-L-150', 2.0, [70, 90, 35], 150, [H(0, 0.5, 25, 'pem', 'M4'), H(0, 0.5, 75, 'pem', 'M4'), H(0, 0.5, 125, 'pem', 'M4'), H(1, 0.6, 40, 'clear', 'M5'), H(1, 0.6, 110, 'clear', 'M5')], 'new', 'L'))
parts.append(build('NEW-U-120', 2.0, [45, 90, 120, 90, 45], 200, [H(1, 0.5, 50, 'pem', 'M5'), H(1, 0.5, 150, 'pem', 'M5'), H(1, 0.5, 100, 'cutout', l=50, w=40), H(0, 0.5, 100, 'clear', 'M4'), H(2, 0.5, 100, 'clear', 'M4')], 'new', 'U'))
parts.append(build('NEW-HAT-80', 1.5, [25, -90, 35, 90, 80, 90, 35, -90, 25], 180, [H(0, 0.5, 40, 'clear', 'M4'), H(0, 0.5, 140, 'clear', 'M4'), H(4, 0.5, 40, 'clear', 'M4'), H(4, 0.5, 140, 'clear', 'M4'), H(2, 0.4, 90, 'pem', 'M5'), H(2, 0.7, 90, 'slot', l=20, w=6)], 'new', 'HAT'))
parts.append(build('NEW-Z-100', 1.5, [35, 90, 60, -90, 35], 100, [H(0, 0.5, 25, 'clear', 'M4'), H(0, 0.5, 75, 'clear', 'M4'), H(2, 0.5, 30, 'pem', 'M3'), H(2, 0.5, 70, 'pem', 'M3')], 'new', 'Z'))
json.dump({'about': 'Generated sheet-metal part family (CadQuery). Sizes in mm. Bends: inner radius r = t. flats/bends in section order.', 'parts': parts},
          open(os.path.join(OUT, 'parts.json'), 'w'), indent=1)
print('\n'.join('%-12s %-5s %-4s t=%.1f bends=%d cuts=%d bbox=%s' % (p['name'], p['role'], p['family'], p['t'], len(p['bends']), len(p['cuts']), [round(v, 1) for v in p['bbox']]) for p in parts))
