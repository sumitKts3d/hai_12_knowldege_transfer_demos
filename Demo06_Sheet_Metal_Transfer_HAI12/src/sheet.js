// Demo 06 - reads a sheet-metal part from the HOOPS AI region facts of its faces (no ontology, no feature tree):
// bends (an inner and an outer cylinder on one axis, radii r and r + t), flats (pairs of parallel planes t apart),
// holes, slots and cut-outs (walls through a flat), thickness, width and the flat blank. Works on any part read by HAI.
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const par = (a, b, tol = 0.02) => Math.abs(Math.abs(dot(a, b)) - 1) < tol;
// distance from point p to the line (q, dir)
export const lineDist = (p, q, d) => len(cross(sub(p, q), d));

export function faceTable(facts) {
  const F = new Map();
  for (const r of facts.regions) for (const s of r.facts.surfaces || []) F.set(s.face, { ...s, region: r.id });
  const bb = facts.regions.map((r) => r.facts.bbox).filter(Boolean);
  const box = [0, 1, 2].map((i) => Math.min(...bb.map((b) => b[i]))).concat([0, 1, 2].map((i) => Math.max(...bb.map((b) => b[i + 3]))));
  return { F, box };
}

export function readSheet(facts) {
  const { F, box } = faceTable(facts);
  const faces = [...F.values()];
  const cyl = faces.filter((s) => s.kind === 'cylinder' && s.axis && s.point && s.radius);
  // 1. bends: a convex cylinder of radius r + t sharing its axis line with a concave cylinder of radius r
  const bends = [];
  const used = new Set();
  for (const o of cyl.filter((c) => !c.concave)) {
    const i = cyl.find((c) => c.concave && !used.has(c.face) && par(c.axis, o.axis) && lineDist(c.point, o.point, o.axis) < 0.05 * o.radius + 0.01 && c.radius < o.radius);
    if (!i) continue;
    used.add(i.face); used.add(o.face);
    bends.push({ faces: [i.face, o.face], r: i.radius, t: o.radius - i.radius, axis: o.axis, point: o.point, inner: i, outer: o });
  }
  const t = bends.length ? median(bends.map((b) => b.t)) : null;
  // width: the part's extent along the bend axis
  const ax = bends[0]?.axis || [0, 1, 0];
  const corners = [0, 1].flatMap((a) => [0, 1].flatMap((b) => [0, 1].map((c) => [box[a * 3], box[1 + b * 3], box[2 + c * 3]])));
  const proj = corners.map((c) => dot(c, ax));
  const W = Math.max(...proj) - Math.min(...proj);
  bends.forEach((b) => { b.length = W; b.angle = (b.inner.area / (b.r * W)) * 180 / Math.PI; });
  // 2. flats: planes touching a bend cylinder; inner and outer face of one flat are parallel and t apart
  const planes = faces.filter((s) => s.kind === 'plane' && s.axis);
  const big = planes.filter((p) => Math.abs(dot(p.axis, ax)) < 0.1 && bends.some((b) => b.faces.some((f) => (p.nbrs || []).includes(f))));
  const flats = [];
  for (const p of big) {
    if (flats.some((fl) => fl.faces.includes(p.face))) continue;
    const q = big.find((x) => x !== p && par(x.axis, p.axis) && t && Math.abs(Math.abs(dot(sub(x.center, p.center), p.axis)) - t) < 0.1 * t
      && bends.some((b) => b.faces.some((f) => (p.nbrs || []).includes(f)) && b.faces.some((f) => (x.nbrs || []).includes(f))));
    flats.push({ faces: q ? [p.face, q.face] : [p.face], normal: p.axis, center: p.center, planes: q ? [p, q] : [p] });
  }
  // 3. openings through a flat: walls (faces other than bends and flat faces) touching both faces of a flat
  const flatFace = new Map(); flats.forEach((fl, i) => fl.faces.forEach((f) => flatFace.set(f, i)));
  // the two side faces of the sheet (normal along the bend axis) are not walls of an opening
  const walls = faces.filter((s) => !used.has(s.face) && !flatFace.has(s.face) && !(s.kind === 'plane' && s.axis && par(s.axis, ax, 0.05) && (s.nbrs || []).some((n) => used.has(n))));
  const holes = [], seen = new Set();
  for (const w of walls) {
    if (seen.has(w.face)) continue;
    // connected group of walls
    const grp = [], st = [w]; seen.add(w.face);
    while (st.length) { const u = st.pop(); grp.push(u); for (const n of u.nbrs || []) { const v = F.get(n); if (v && walls.includes(v) && !seen.has(n)) { seen.add(n); st.push(v); } } }
    const fi = new Set(grp.flatMap((g) => (g.nbrs || []).map((n) => flatFace.get(n)).filter((x) => x != null)));
    if (fi.size !== 1) { // a free edge of the sheet: touches the faces of one flat but is open (one wall) -> edge
      continue;
    }
    const k = [...fi][0], fl = flats[k];
    const cyls = grp.filter((g) => g.kind === 'cylinder'), pls = grp.filter((g) => g.kind === 'plane');
    const isEdge = grp.length === 1 && pls.length === 1 && t && Math.abs(pls[0].area / t - W) < 0.05 * W;
    if (isEdge) { (fl.edges = fl.edges || []).push(pls[0]); continue; }
    const c = [0, 1, 2].map((i) => grp.reduce((a, g) => a + g.center[i], 0) / grp.length);
    let h;
    if (cyls.length === 1 && !pls.length) h = { kind: 'round', d: 2 * cyls[0].radius, area: Math.PI * cyls[0].radius ** 2, center: cyls[0].point };
    else if (cyls.length === 2 && pls.length === 2) { const rr = cyls[0].radius, L = pls[0].area / t; h = { kind: 'slot', l: L + 2 * rr, w: 2 * rr, area: L * 2 * rr + Math.PI * rr * rr, center: c }; }
    else if (!cyls.length && pls.length === 4) { const L = pls.map((p) => p.area / t).sort((a, b) => a - b); h = { kind: 'cutout', l: L[3], w: L[0], area: L[0] * L[3], center: c }; }
    else h = { kind: 'opening', area: 0, center: c };
    if (cyls.length === 1 && !pls.length) h.center = project(cyls[0].point, cyls[0].axis, fl.center);
    holes.push({ ...h, faces: grp.map((g) => g.face), flat: k, axis: fl.normal });
  }
  // 4. flat lengths: (face area + openings) / width; free edges
  flats.forEach((fl, k) => {
    const open = holes.filter((h) => h.flat === k).reduce((a, h) => a + h.area, 0);
    fl.len = Math.max(...fl.planes.map((p) => p.area)) / W + open / W;
    fl.bends = bends.map((b, i) => (b.faces.some((f) => fl.faces.some((g) => (F.get(g).nbrs || []).includes(f))) ? i : -1)).filter((i) => i >= 0);
  });
  // 5. order along the section: start at a flat with one bend, walk flat - bend - flat
  const order = [], bOrder = [];
  let cur = flats.findIndex((f) => f.bends.length === 1), prevB = -1;
  if (cur < 0) cur = 0;
  while (cur >= 0 && !order.includes(cur)) {
    order.push(cur);
    const nb = flats[cur].bends.find((b) => b !== prevB && !bOrder.includes(b));
    if (nb == null) break;
    bOrder.push(nb); prevB = nb;
    cur = flats.findIndex((f, i) => i !== cur && f.bends.includes(nb));
  }
  flats.forEach((_, i) => { if (!order.includes(i)) order.push(i); });
  bends.forEach((_, i) => { if (!bOrder.includes(i)) bOrder.push(i); });
  const F2 = order.map((i, n) => ({ ...flats[i], id: 'F' + (n + 1), idx: i }));
  const B2 = bOrder.map((i, n) => ({ ...bends[i], id: 'B' + (n + 1) }));
  const flatId = new Map(F2.map((f) => [f.idx, f.id]));
  const bendId = new Map(bOrder.map((i, n) => [i, 'B' + (n + 1)]));
  F2.forEach((f) => { f.bends = f.bends.map((i) => bendId.get(i)); });
  B2.forEach((b) => { b.flats = F2.filter((f) => f.bends.includes(b.id)).map((f) => f.id); });
  const H2 = holes.sort((a, b) => order.indexOf(a.flat) - order.indexOf(b.flat) || dot(a.center, ax) - dot(b.center, ax))
    .map((h, n) => ({ ...h, id: 'H' + (n + 1), flat: flatId.get(h.flat) }));
  // distance from each opening's centre to the nearest edge of its flat: a bend tangent line or a free edge (mm)
  H2.forEach((h) => {
    const f = F2.find((x) => x.id === h.flat), ds = [];
    const a = dot(h.center, ax); ds.push(a - Math.min(...proj), Math.max(...proj) - a); // the two ends along the width
    for (const e of f.edges || []) ds.push(Math.abs(dot(sub(h.center, e.center), e.axis)));
    for (const bid of f.bends) { const b = B2.find((x) => x.id === bid), rm = b.r + b.t / 2, d = lineDist(h.center, b.point, b.axis); ds.push(Math.sqrt(Math.max(0, d * d - rm * rm))); }
    h.edge = Math.min(...ds);
  });
  const faceOf = new Map();
  B2.forEach((b) => b.faces.forEach((f) => faceOf.set(f, b.id)));
  H2.forEach((h) => h.faces.forEach((f) => faceOf.set(f, h.id)));
  F2.forEach((fl) => fl.faces.forEach((f) => faceOf.set(f, fl.id)));
  return { t, r: B2.length ? median(B2.map((b) => b.r)) : null, W, bends: B2, flats: F2, holes: H2, faceOf, box };
}
function median(a) { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
// a point on the line (q, d) closest to the plane through c with normal d
function project(q, d, c) { const k = dot(sub(c, q), d); return [q[0] + k * d[0], q[1] + k * d[1], q[2] + k * d[2]]; }

// the published rules (also in tools/sheetmetal/process.py, which made the known parts' process data)
export const RULES = {
  STD_V: [6, 8, 10, 12, 16, 20, 25],
  vdie(t) { const v = (t <= 2.5 ? 6 : t <= 8 ? 8 : 10) * t; return this.STD_V.find((x) => x >= v - 1e-9); },
  kN(t, V, L) { const ti = t / 25.4, vi = V / 25.4, li = L / 25.4; return (575 * ti * ti / vi / 12) * li * 8.896; },
  minFlange(t, V) { return 0.7 * V + t; },
  BA(angle, r, K, t) { return Math.PI / 180 * angle * (r + K * t); },
  ROUND: [3.4, 4.22, 4.5, 5.41, 5.5, 6.35, 8.0, 10.0],
  OBROUND: [[16, 6], [20, 6], [20, 6.4], [16, 6.4]],
  PEM: [[4.22, 'M3', 4.8], [5.41, 'M4', 6.9], [6.35, 'M5', 7.1]],
};
