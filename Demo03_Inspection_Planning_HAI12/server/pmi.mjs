// Semantic PMI of a CAD file (STEP AP242, NX, CATIA, Creo…) read with HOOPS Exchange, for parts without a QIF.
// The HOOPS Exchange sample PRC2XML writes the model as XML: every markup with its semantic definition (dimension value and
// tolerance, feature control frame rows with zone and datums) and the faces it applies to (face index in the body, the same
// numbering HOOPS AI uses). This module runs it once per file (cached) and returns the same shape as readQif():
//   { source: 'pmi', unitMm: 1, features[{id, type, name, faces}], chars[{id, type, name, designator, nominal, plus, minus,
//     zone, drf, featIds}] }
// Values are in mm (dimensions come in mm, frame values are scaled from the model unit); features carry face indices instead
// of geometry. The result is cached by reader version, file path, size and date (data/pmi).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const DIM = { 'Dimension diameter': 'Diameter', 'Dimension radius': 'Radius', 'Dimension length': 'Length', 'Dimension distance': 'DistanceBetween', 'Dimension angle': 'Angle' };
const GDT = { Parallel: 'Parallelism', Perpendicular: 'Perpendicularity', Positional: 'Position', Position: 'Position', Flatness: 'Flatness', Perpendicularity: 'Perpendicularity', Parallelism: 'Parallelism', Angularity: 'Angularity',
  Circularity: 'Circularity', Cylindricity: 'Cylindricity', Straightness: 'Straightness', Concentricity: 'Concentricity', Symmetry: 'Symmetry',
  'Profile of a surface': 'SurfaceProfile', SurfaceProfile: 'SurfaceProfile', 'Surface profile': 'SurfaceProfile', 'Profile of a line': 'LineProfile', LineProfile: 'LineProfile',
  'Circular runout': 'CircularRunout', CircularRunout: 'CircularRunout', 'Total runout': 'TotalRunout', TotalRunout: 'TotalRunout' };
const attr = (s, a) => { const m = s.match(new RegExp('\\b' + a.replace(/\./g, '\\.') + '="([^"]*)"')); return m ? m[1] : null; };
const num = (v) => (v == null || v === 'null' || v === '' ? null : Number(v));

export function parsePmiXml(xml) {
  const out = { source: 'pmi', unitMm: 1, features: [], chars: [] };
  // dimension values come in mm; feature control frame values stay in the model's unit (m_dUnit, mm per unit)
  const modelUnit = num(attr(xml.slice(0, 20000), 'm_dUnit')) || 1;
  const blocks = xml.split('<A3DMkpMarkupData ').slice(1).map((raw) => {
    const b = raw.slice(0, raw.indexOf('</A3DMkpMarkupData>') >= 0 ? raw.indexOf('</A3DMkpMarkupData>') : raw.length);
    // the faces of this markup: its own LinkedItems block (not the references to other markups)
    const li = b.indexOf('<LinkedItems'), le = b.indexOf('</LinkedItems>', li);
    const faces = li >= 0 ? [...new Set([...b.slice(li, le > 0 ? le : undefined).matchAll(/topotype="Face" face_indice="(\d+)"/g)].map((m) => +m[1]))] : [];
    return { b, faces, type: attr(b, 'm_eType'), sub: attr(b, 'm_eSubType'), name: attr(b, 'm_pcName') };
  });
  // datum features: their faces, by name (a feature control frame names the datum feature it refers to)
  const datumFaces = new Map();
  for (const x of blocks) if (x.type === 'Datum' && x.name) datumFaces.set(x.name, [...new Set([...(datumFaces.get(x.name) || []), ...x.faces])]); // a datum can appear in several views
  let nf = 0;
  for (const { b, faces: allFaces, type, sub, name: nm } of blocks) {
    const name = nm || sub || type;
    if (type !== 'Dimension' && type !== 'GDT') continue;
    // a frame's linked items also point at its datum features: those faces are the reference, not the toleranced feature
    const refFaces = new Set(type === 'GDT' ? [...b.matchAll(/<m_ps(?:Primary|Secondary|Tertiary)Ref [\s\S]*?name="([^"]+)"/g)].flatMap((m) => datumFaces.get(m[1]) || []) : []);
    const faces = allFaces.filter((f) => !refFaces.has(f));
    if (!faces.length) continue;
    if (type === 'Dimension' && /no definition/.test(b.slice(0, 200))) continue; // a dimension without a semantic value
    const fid = 'pmi' + ++nf;
    out.features.push({ id: fid, type: sub, name, faces: [...new Set(faces)] });
    if (type === 'Dimension') {
      const d = b.match(/<A3DMarkupDimensionData[^>]*>/)?.[0] || '', v = b.match(/<A3DMDDimensionValueData[^>]*>/)?.[0] || '';
      const t = DIM[sub] || 'Length', nominal = num(attr(d, 'm_dValue')), sup = num(attr(v, 'm_dTolNumSup')), inf = num(attr(v, 'm_dTolNumInf'));
      if (nominal == null || (sup != null && nominal > 0 && Math.abs(sup) > 0.25 * nominal)) continue; // no value, or not a size tolerance
      out.chars.push({ id: fid + '.1', type: t, name, designator: name, nominal: t === 'Radius' && nominal != null ? nominal : nominal,
        plus: sup ?? null, minus: inf != null ? -Math.abs(inf) : null, zone: null, drf: [], featIds: [fid] });
    } else {
      let k = 0;
      for (const row of b.split('<A3DMDFCFDrawingRowData ').slice(1)) {
        const r = row.slice(0, row.indexOf('</A3DMDFCFDrawingRowData>') >= 0 ? row.indexOf('</A3DMDFCFDrawingRowData>') : row.length);
        const gt = attr(r, 'm_eType'), t = GDT[gt] || (gt || 'Tolerance').replace(/\s+(\w)/g, (_, c) => c.toUpperCase());
        const z = num(attr(r, 'm_sValue.m_dValue')), zone = z == null ? null : Math.round(z * modelUnit * 100000) / 100000;
        const drf = ['m_psPrimaryRef', 'm_psSecondaryRef', 'm_psTertiaryRef'].map((p) => r.match(new RegExp('<' + p + ' m_pcDatum="([^"]*)"'))?.[1]).filter((x) => x && x !== 'null');
        out.chars.push({ id: fid + '.' + ++k, type: t, name, designator: name, nominal: null, plus: null, minus: null, zone, drf, featIds: [fid] });
      }
    }
  }
  // a markup is listed once per annotation set and once per view that shows it: keep one
  const seen = new Map(), keep = new Set();
  for (const c of out.chars) {
    const f = out.features.find((x) => x.id === c.featIds[0]), k = [c.name, c.type, c.zone, c.nominal, f.faces.slice().sort((a, b) => a - b).join(',')].join('|');
    if (!seen.has(k)) { seen.set(k, c); keep.add(c.featIds[0]); }
  }
  out.chars = [...seen.values()];
  out.features = out.features.filter((f) => keep.has(f.id));
  return out;
}

// run PRC2XML once per file (keyed by path, size and date), parse, cache the result as JSON
const running = new Map();
export function readPmi(cadFile, exe, cacheDir) {
  const st = fs.statSync(cadFile), key = crypto.createHash('sha1').update('v2|' + path.resolve(cadFile) + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
  const json = path.join(cacheDir, key + '.json');
  if (fs.existsSync(json)) return Promise.resolve(JSON.parse(fs.readFileSync(json, 'utf8')));
  if (running.has(key)) return running.get(key);
  fs.mkdirSync(cacheDir, { recursive: true });
  const xml = path.join(cacheDir, key + '.xml');
  const p = new Promise((ok, bad) => execFile(exe, [cadFile, xml], { windowsHide: true, timeout: 300000, maxBuffer: 1 << 26, cwd: path.dirname(exe) }, (err) => {
    if (err && !fs.existsSync(xml)) return bad(new Error('HOOPS Exchange could not read the PMI: ' + (err.message || err)));
    try {
      const r = parsePmiXml(fs.readFileSync(xml, 'utf8'));
      r.file = path.basename(cadFile);
      fs.writeFileSync(json, JSON.stringify(r));
      try { fs.unlinkSync(xml); } catch { /* keep */ }
      ok(r);
    } catch (e) { bad(e); }
  })).finally(() => running.delete(key));
  running.set(key, p);
  return p;
}
