// NC (G-code) reader for the setup simulation (Demo 05). Reads the Fanuc-style programs of the NIST MTC CRADA parts:
// tool table in the header comments "(T5| 1/8 FLAT ENDMILL|H0|...)", G20 inch / G21 mm, G90/G91, G17 arcs with I J,
// helical arcs, canned cycles (G81-G89 with R and Z, G98/G99), tool changes "Tn M6", G28 home moves and a G58 park move
// at the end. Moves under G54 only are drawn (the part's work offset); home and park moves are not.
// Output: one operation per tool change with its cut and rapid polylines (in the program's units), feed, speed, lengths
// and an estimated time. Coordinates are rounded to 1e-4 and points closer than `tol` on a straight run are merged.
import fs from 'node:fs';
import path from 'node:path';

const RAPID_IPM = 400; // rapid traverse for the time estimate (in/min); a 3-axis VMC is typically 400-1000
const ARC_STEP = Math.PI / 36; // 5 degrees per arc segment
const DRILL_GAUGE = { 29: 0.136, 30: 0.1285, 31: 0.120, 32: 0.116, 33: 0.113, 34: 0.111, 35: 0.110, 36: 0.1065, 43: 0.089, 50: 0.070 }; // number drills (inch)

// tool diameter from the header name: 1/2, .093, 3", 6. (mm when written "6." or "6MM"), 4.00-0.7 TAP (M4)
function toolDia(name, inch) {
  const n = name.toUpperCase();
  let m = n.match(/(\d+\.?\d*)\s*-\s*(\d*\.\d+)\s*TAP/); if (m) return inch ? +m[1] / 25.4 : +m[1]; // metric tap M4 x 0.7 -> 4 mm
  m = n.match(/NO\.?\s*(\d+)\s*DRILL/); if (m) { const g = DRILL_GAUGE[+m[1]]; return g ? (inch ? g : g * 25.4) : null; }
  m = n.match(/(\d+)\s*\/\s*(\d+)/); if (m) return +m[1] / +m[2];
  m = n.match(/(\d*\.\d+|\d+)\s*(MM|\.)?\s*(?:"|FLAT|BULL|BALL|SPOT|FACE|EM|END|TAP|DRILL|CHAMFER|ENGRAV)/);
  if (m) { const v = +m[1]; return /MM/.test(m[2] || '') || (m[2] === '.' && v >= 3) || /TAP/.test(n) ? (inch ? v / 25.4 : v) : v; }
  return null;
}
const kindOf = (name) => { const n = name.toUpperCase();
  return /FACE MILL/.test(n) ? 'Face mill' : /SPOT/.test(n) ? 'Spot drill' : /TAP/.test(n) ? 'Tap' : /DRILL/.test(n) ? 'Drill' : /BALL/.test(n) ? 'Ball end mill'
    : /BULL/.test(n) ? 'Bull end mill' : /CHAMFER|COUNTERSINK/.test(n) ? 'Chamfer mill' : 'End mill'; };

export function parseNc(text, { name = '', tol = 0.002 } = {}) {
  const lines = text.split(/\r?\n/);
  const tools = {};
  for (const l of lines.slice(0, 60)) { const m = l.match(/^\(T(\d+)\|\s*([^|)]*)/); if (m) tools[m[1]] = { t: +m[1], name: m[2].trim() }; }
  let inch = true, abs = true, mode = 0, cyc = null, retract = 98, wcs = 54, F = 0, S = 0, T = null, plane = 17;
  let x = 0, y = 0, z = 0, known = false, rPlane = null, initZ = null, cycZ = null;
  const ops = []; let op = null, poly = null, polyKind = null;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const startOp = (t) => {
    const td = tools[t] || { t, name: 'T' + t };
    op = { tool: t, name: td.name, kind: kindOf(td.name), dia: null, rpm: null, feeds: {}, cut: [], rapid: [], lenCut: 0, lenRapid: 0, timeCut: 0, zMin: Infinity, zMax: -Infinity, bbox: null };
    ops.push(op); poly = null;
  };
  const push = (kind, nx, ny, nz, feed) => {
    if (!op) startOp(T ?? 0);
    if (!known) { x = nx; y = ny; z = nz; known = true; return; }
    const d = Math.hypot(nx - x, ny - y, nz - z); if (d < 1e-6) return;
    if (wcs === 54) {
      if (polyKind !== kind || !poly) { poly = [r4(x), r4(y), r4(z)]; (kind === 'cut' ? op.cut : op.rapid).push(poly); polyKind = kind; }
      const n = poly.length;
      // merge a point on a straight run: the previous point lies within tol of the line from its predecessor to the new point
      if (n >= 6) { const ax = poly[n - 6], ay = poly[n - 5], az = poly[n - 4], bx = poly[n - 3], by = poly[n - 2], bz = poly[n - 1];
        const ux = nx - ax, uy = ny - ay, uz = nz - az, L = Math.hypot(ux, uy, uz) || 1, wx = bx - ax, wy = by - ay, wz = bz - az, t = (wx * ux + wy * uy + wz * uz) / L;
        if (t > 0 && t < L && Math.hypot(wx - t * ux / L, wy - t * uy / L, wz - t * uz / L) < tol) poly.length = n - 3; }
      poly.push(r4(nx), r4(ny), r4(nz));
      if (kind === 'cut') { op.lenCut += d; if (feed) { op.timeCut += d / feed; op.feeds[feed] = (op.feeds[feed] || 0) + d; } op.zMin = Math.min(op.zMin, nz); op.zMax = Math.max(op.zMax, nz);
        const b = op.bbox || (op.bbox = [nx, ny, nz, nx, ny, nz]); b[0] = Math.min(b[0], nx); b[1] = Math.min(b[1], ny); b[2] = Math.min(b[2], nz); b[3] = Math.max(b[3], nx); b[4] = Math.max(b[4], ny); b[5] = Math.max(b[5], nz); }
      else op.lenRapid += d;
    }
    x = nx; y = ny; z = nz;
  };
  for (let raw of lines) {
    const l = raw.replace(/\([^)]*\)/g, '').replace(/;.*$/, '').toUpperCase().trim();
    if (!l || l === '%') continue;
    const words = {}; const gs = []; const ms = [];
    for (const m of l.matchAll(/([A-Z])\s*([-+]?\d*\.?\d+)/g)) { const k = m[1], v = parseFloat(m[2]); if (k === 'G') gs.push(v); else if (k === 'M') ms.push(v); else words[k] = v; }
    let home = false;
    for (const g of gs) {
      if (g === 20) inch = true; else if (g === 21) inch = false;
      else if (g === 90) abs = true; else if (g === 91) abs = false;
      else if (g >= 0 && g <= 3 && Number.isInteger(g)) { mode = g; cyc = null; }
      else if (g === 17 || g === 18 || g === 19) plane = g;
      else if (g >= 54 && g <= 59) wcs = g;
      else if (g === 28) home = true;
      else if (g === 80) { cyc = null; mode = 0; }
      else if (g >= 81 && g <= 89) { cyc = g; initZ = z; }
      else if (g === 98 || g === 99) retract = g;
    }
    if (words.F != null) F = words.F;
    if (words.S != null) { S = words.S; if (op && !op.rpm) op.rpm = S; }
    if (words.T != null) T = words.T;
    if (ms.includes(6)) { startOp(T); continue; }
    if (home) { abs = true; continue; } // G91 G28 Z0: to machine home, not drawn
    const has = words.X != null || words.Y != null || words.Z != null;
    if (!has) continue;
    const tgt = (k, cur) => (words[k] == null ? cur : abs ? words[k] : cur + words[k]);
    if (cyc) { // canned cycle at X Y: rapid to R, feed to Z, back to R (G99) or the initial level (G98)
      if (words.R != null) rPlane = words.R; if (words.Z != null) cycZ = words.Z;
      const nx = tgt('X', x), ny = tgt('Y', y), back = retract === 99 ? rPlane : Math.max(initZ ?? z, rPlane ?? z);
      push('rapid', nx, ny, z, 0); push('rapid', nx, ny, rPlane ?? z, 0); push('cut', nx, ny, cycZ ?? z, F); push('rapid', nx, ny, back ?? z, 0);
      continue;
    }
    const nx = tgt('X', x), ny = tgt('Y', y), nz = tgt('Z', z);
    if (mode === 0) push('rapid', nx, ny, nz, 0);
    else if (mode === 1) push('cut', nx, ny, nz, F);
    else if (plane === 17) { // G2/G3 in XY with I J (centre offsets from the start point), helical in Z
      let cx, cy;
      if (words.R != null) { // radius form: the shorter arc (R>0)
        const r = Math.abs(words.R), mx = (x + nx) / 2, my = (y + ny) / 2, dx = nx - x, dy = ny - y, q = Math.hypot(dx, dy) / 2, h = Math.sqrt(Math.max(0, r * r - q * q));
        const s = (mode === 2) === (words.R > 0) ? -1 : 1; cx = mx + (s * h * -dy) / (2 * q || 1); cy = my + (s * h * dx) / (2 * q || 1);
      } else { cx = x + (words.I || 0); cy = y + (words.J || 0); }
      const r = Math.hypot(x - cx, y - cy);
      let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
      let sweep = a1 - a0; if (mode === 2) { if (sweep >= -1e-9) sweep -= 2 * Math.PI; } else if (sweep <= 1e-9) sweep += 2 * Math.PI;
      const n = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP)), z0 = z;
      for (let i = 1; i <= n; i++) { const a = a0 + (sweep * i) / n; push('cut', i === n ? nx : cx + r * Math.cos(a), i === n ? ny : cy + r * Math.sin(a), z0 + ((nz - z0) * i) / n, F); }
    } else push('cut', nx, ny, nz, F); // G18/G19 arcs are not used by these programs: drawn as a chord
  }
  for (const o of ops) {
    o.dia = toolDia(o.name, inch);
    const fs_ = Object.entries(o.feeds).sort((a, b) => b[1] - a[1]); o.feed = fs_.length ? +fs_[0][0] : null; delete o.feeds;
    o.timeRapid = o.lenRapid / RAPID_IPM; o.time = o.timeCut + o.timeRapid;
    if (!isFinite(o.zMin)) { o.zMin = o.zMax = null; } else { o.zMin = r4(o.zMin); o.zMax = r4(o.zMax); }
  }
  const used = ops.filter((o) => o.cut.length);
  const all = used.map((o) => o.bbox).filter(Boolean);
  const bbox = all.length ? [0, 1, 2].map((i) => Math.min(...all.map((b) => b[i]))).concat([3, 4, 5].map((i) => Math.max(...all.map((b) => b[i])))) : null;
  return { name, units: inch ? 'inch' : 'mm', unitMm: inch ? 25.4 : 1, ops: used, bbox,
    time: used.reduce((a, o) => a + o.time, 0), lines: lines.length };
}

// The programs of a folder, grouped by part: "NIST_MTC_CRADA_BOX_REV-A OP3 (Back).NC" -> part box, setup OP3, side Back;
// "NIST_MTC_CRADA_PLATE-7.NC" -> part plate, run 7 (one setup, Top). Side names say which face of the part points up.
export function listPrograms(dir) {
  let names = []; try { names = fs.readdirSync(dir).filter((n) => /\.(nc|tap|ngc|cnc)$/i.test(n)); } catch { return []; }
  return names.map((n) => {
    const u = n.toUpperCase(), part = /PLATE/.test(u) ? 'plate' : /BOX/.test(u) ? 'box' : /COVER/.test(u) ? 'cover' : 'other';
    const op = (u.match(/\bOP\s*(\d+)/) || [])[1], run = (u.match(/PLATE-(\d+)/) || [])[1], side = (n.match(/\(([^)]*)\)/) || [])[1] || (part === 'box' ? null : 'Top');
    return { file: n, part, setup: op ? 'OP' + op : 'OP1', op: op ? +op : 1, run: run ? +run : null, side, label: op ? 'OP' + op + (side ? ' · ' + side : '') : run ? 'Run ' + run : 'OP1 · Top' };
  }).sort((a, b) => a.part.localeCompare(b.part) || a.op - b.op || (a.run || 0) - (b.run || 0));
}

const cache = new Map();
export function readProgram(dir, file) {
  const f = path.join(dir, path.basename(file));
  const st = fs.statSync(f), key = f + '|' + st.mtimeMs;
  if (!cache.has(key)) cache.set(key, parseNc(fs.readFileSync(f, 'latin1'), { name: path.basename(f) }));
  return cache.get(key);
}
