// Demo 06 - the sheet-metal knowledge of a known part, carried to a new part through the HOOPS AI region pairs.
// No ontology: both parts are read from their geometry (sheet.js), the known part's process record is placed on its
// geometry by position, and each HAI pair says which feature of the new part corresponds to which of the known part.
import { lineDist, RULES } from './sheet.js';
const byNum = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const near = (a, b, tol) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;

// 1. the known part's process record (sm_process.json) -> its geometric features (ids of the reader)
export function bindProcess(sheet, proc) {
  const bind = new Map(); // reader id -> process record entry
  for (const pb of proc.bends) {
    const b = sheet.bends.find((x) => lineDist(pb.axis_point, x.point, x.axis) < 0.5 + x.r);
    if (b) bind.set(b.id, { ...pb, rec: pb.id });
  }
  for (const pc of proc.cuts) {
    const h = sheet.holes.find((x) => near(x.center, pc.center, Math.max(1, (pc.d || pc.w || 2) / 2)));
    if (h) bind.set(h.id, { ...pc, rec: pc.id });
  }
  return bind;
}

// 2. HAI pairs -> feature correspondences: every pair whose source faces belong to a known feature and whose target faces
// belong to a feature of the same type votes for that link (weighted by the HAI score)
export function linkFeatures(src, tgt, pairs) {
  const votes = new Map(); // target id -> Map(source id -> {w, labels})
  for (const p of pairs) {
    if (!p.source || !p.target) continue;
    const sIds = [...new Set(p.source.faces.map((f) => src.faceOf.get(f)).filter(Boolean))];
    const tIds = [...new Set(p.target.faces.map((f) => tgt.faceOf.get(f)).filter(Boolean))];
    const vote = (ti, si, w) => {
      if (!votes.has(ti)) votes.set(ti, new Map());
      const m = votes.get(ti), v = m.get(si) || { w: 0, labels: [] };
      v.w += w; if (!v.labels.includes(p.label)) v.labels.push(p.label); m.set(si, v);
    };
    for (const k of ['B', 'H', 'F']) { // bend to bend, opening to opening, flat to flat
      const S = sIds.filter((x) => x[0] === k).sort(byNum), T = tIds.filter((x) => x[0] === k).sort(byNum);
      if (!S.length || !T.length) continue;
      // one HAI region can hold several features (all bends of a Z, say): pair them in section order
      if (S.length === T.length) T.forEach((ti, i) => vote(ti, S[i], p.score || 0.01));
      else for (const ti of T) for (const si of S) vote(ti, si, (p.score || 0.01) / S.length);
    }
  }
  // one source feature per target feature: the strongest links are taken first, a weaker claim on a taken feature
  // falls back to its next candidate
  const cand = [...votes.entries()].flatMap(([ti, m]) => [...m.entries()].map(([si, v]) => ({ ti, si, ...v }))).sort((a, b) => b.w - a.w);
  const link = new Map(), taken = new Set();
  for (const c of cand) {
    if (link.has(c.ti) || taken.has(c.si)) continue;
    link.set(c.ti, { src: c.si, pairs: c.labels, w: c.w, how: 'hai' }); taken.add(c.si);
  }
  // a bend no pair could link takes the known bend at the same place in the section, when both parts have as many bends
  // (counted from the end that agrees with the links HAI did make)
  if (src.bends.length === tgt.bends.length) {
    const n = tgt.bends.length, idx = (id) => +id.slice(1) - 1;
    const agree = (rev) => [...link.entries()].filter(([ti, l]) => ti[0] === 'B' && idx(l.src) === (rev ? n - 1 - idx(ti) : idx(ti))).length;
    const rev = agree(true) > agree(false);
    for (const b of tgt.bends) {
      if (link.has(b.id)) continue;
      const si = 'B' + ((rev ? n - 1 - idx(b.id) : idx(b.id)) + 1);
      if (!taken.has(si)) { link.set(b.id, { src: si, pairs: [], w: 0, how: 'position' }); taken.add(si); }
    }
    // the last unlinked bend takes the last known bend left over
    const freeT = tgt.bends.filter((b) => !link.has(b.id)), freeS = src.bends.filter((b) => !taken.has(b.id));
    if (freeT.length === 1 && freeS.length === 1) { link.set(freeT[0].id, { src: freeS[0].id, pairs: [], w: 0, how: 'position' }); taken.add(freeS[0].id); }
  }
  return link;
}

const fmt = (n, d = 1) => (n == null || !isFinite(n) ? '–' : (Math.round(n * 10 ** d) / 10 ** d).toString());
const roundTool = (d) => RULES.ROUND.find((x) => Math.abs(x - d) < 0.02) ?? null;
const obroundTool = (l, w) => RULES.OBROUND.find(([L, W]) => Math.abs(L - l) < 0.2 && Math.abs(W - w) < 0.2) ?? null;
const pemFor = (d) => RULES.PEM.find(([x]) => Math.abs(x - d) < 0.02) ?? null;

// 3. the new part's process: carried over where a pair links it to the known part, derived from the rules otherwise
export function transfer(src, tgt, proc, bind, link) {
  const t = tgt.t, r = tgt.r, W = tgt.W, K = proc.K;
  const V = RULES.vdie(t), sameGauge = Math.abs(t - proc.t) < 1e-3;
  const bends = tgt.bends.map((b) => {
    const L = link.get(b.id), sb = L ? bind.get(L.src) : null;
    const fl = b.flats.map((id) => tgt.flats.find((f) => f.id === id)?.len || 0);
    const kN = RULES.kN(t, V, W), mf = RULES.minFlange(t, V), short = Math.min(...fl) + r + t;
    const row = { id: b.id, faces: b.faces, angle: Math.round(b.angle), r, length: W, flanges: fl, V, kN, minFlange: mf, ok: short >= mf - 1e-6,
      BA: RULES.BA(Math.round(b.angle), r, K, t), src: L?.src || null, pairs: L?.pairs || [], rec: sb, notes: [] };
    if (sb) {
      row.punch = Math.abs(sb.r - r) < 1e-3 ? sb.punch : sb.punch.replace(/R[\d.]+$/, 'R' + fmt(r)); row.seqSrc = sb.seq; row.flip = sb.flip;
      row.die = sameGauge ? sb.die : 'V' + V + ' die 88° (V = ' + V + ' mm)';
      row.how = L.how === 'position' ? 'position' : 'carried';
      row.notes.push(L.how === 'position' ? 'No HAI pair on this bend: punch and sequence from S·' + L.src + ', the one known bend left over. Check it.'
        : 'Punch and position in the sequence from S·' + L.src + ' (' + L.pairs.join(', ') + ').');
      row.notes.push(sameGauge ? 'Same gauge: the same V' + sb.V + ' die.' : 'Gauge ' + fmt(proc.t, 2) + ' → ' + fmt(t, 2) + ' mm: die re-derived, V' + sb.V + ' → V' + V + (Math.abs(sb.r - r) < 1e-3 ? '' : ', punch radius R' + fmt(sb.r) + ' → R' + fmt(r)) + '.');
      if (!sameGauge && row.how === 'carried') row.how = 'changed';
      row.notes.push('Force over ' + fmt(W, 0) + ' mm: ' + fmt(kN) + ' kN (known part ' + fmt(sb.kN) + ' kN over ' + fmt(sb.length, 0) + ' mm).');
    } else {
      row.punch = 'Straight punch 88°, R' + fmt(r); row.die = 'V' + V + ' die 88° (V = ' + V + ' mm)'; row.seqSrc = null; row.how = 'rule';
      row.notes.push('No HAI pair links this bend to the known part: tooling from the rules.');
    }
    if (!row.ok) row.notes.push('Shortest flange ' + fmt(Math.min(...fl)) + ' mm is below the minimum for V' + V + ' (' + fmt(mf - r - t) + ' mm to the tangent).');
    return row;
  });
  // bend sequence: the known part's order for the linked bends, then the others in section order
  const seq = bends.slice().sort((a, b) => (a.seqSrc ?? 99) - (b.seqSrc ?? 99) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  seq.forEach((b, i) => { b.seq = i + 1; });
  const cuts = tgt.holes.map((h) => {
    const L = link.get(h.id), sc = L ? bind.get(L.src) : null;
    const row = { id: h.id, faces: h.faces, kind: h.kind, d: h.d, l: h.l, w: h.w, flat: h.flat, edge: h.edge, src: L?.src || null, pairs: L?.pairs || [], rec: sc, notes: [] };
    const tool = h.kind === 'round' ? roundTool(h.d) : h.kind === 'slot' ? obroundTool(h.l, h.w) : null;
    row.method = tool ? 'Turret punch' : 'Laser';
    row.tool = tool ? (h.kind === 'round' ? 'Round Ø' + fmt(tool, 2) : 'Obround ' + tool[0] + '×' + tool[1]) : null;
    const sameSize = sc && (h.kind === 'round' ? sc.d != null && Math.abs(sc.d - h.d) < 0.02 : h.kind === 'slot' ? sc.kind === 'slot' && Math.abs(sc.l - h.l) < 0.2 && Math.abs(sc.w - h.w) < 0.2 : sc.kind === h.kind);
    if (sc && sameSize) {
      row.how = 'carried';
      row.notes.push('Method and tool from S·' + L.src + ' (' + L.pairs.join(', ') + ').');
      if (sc.hardware) {
        const th = sc.hardware.thread, edgeMin = sc.hardware.min_edge, shank = t >= 1.4 ? '2' : '1';
        row.hardware = { part: 'PEM CLS-' + th + '-' + shank, thread: th, min_edge: edgeMin };
        row.notes.push('Hardware from S·' + L.src + ': ' + row.hardware.part + (shank !== sc.hardware.part.slice(-1) ? ' (shank re-derived for ' + fmt(t, 2) + ' mm)' : '') + '.');
        if (h.edge < edgeMin) { row.flag = 'edge'; row.notes.push('Centre ' + fmt(h.edge) + ' mm from the edge: PEM asks for ' + edgeMin + ' mm.'); }
      }
    } else {
      row.how = sc ? 'changed' : 'rule';
      if (sc) row.notes.push('Paired with S·' + L.src + ', but the size differs: method from the tool library.');
      else row.notes.push('No HAI pair links this opening to the known part: method from the tool library.');
      const pem = h.kind === 'round' ? pemFor(h.d) : null;
      if (pem) { row.hardwareMaybe = 'PEM CLS-' + pem[1] + '-' + (t >= 1.4 ? '2' : '1'); row.notes.push('Ø' + fmt(h.d, 2) + ' is the mounting hole of a ' + row.hardwareMaybe + ': confirm whether a nut goes here.'); }
    }
    return row;
  });
  const flats = tgt.flats.map((f) => ({ id: f.id, len: f.len }));
  const blankL = flats.reduce((a, f) => a + f.len, 0) + bends.reduce((a, b) => a + b.BA, 0);
  const carried = bends.filter((b) => b.how === 'carried').length + cuts.filter((c) => c.how === 'carried').length;
  return { t, r, W, K, V, sameGauge, material: proc.material, bends, seq, cuts, flats, blank: { L: blankL, W }, carried, total: bends.length + cuts.length,
    route: ['Laser: blank ' + fmt(blankL) + ' × ' + fmt(W) + ' mm' + (cuts.some((c) => c.method === 'Laser') ? ' + ' + cuts.filter((c) => c.method === 'Laser').length + ' cut-out(s)' : ''),
      'Turret punch: ' + cuts.filter((c) => c.method === 'Turret punch').length + ' holes / slots', 'Deburr',
      'PEM insertion: ' + cuts.filter((c) => c.hardware).length + ' nuts', 'Press brake: ' + bends.length + (bends.length === 1 ? ' bend (' : ' bends (') + seq.map((b) => b.id).join(' → ') + ')'] };
}
