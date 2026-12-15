// Demo 03 - QIF side of the inspection plan transfer (server). Ported from HaiRegionDemoApp v2 (server/region_mapper.mjs,
// readQif) and extended with the feature GEOMETRY (cylinder axis + diameter, plane location + normal), so the page can
// match each QIF feature to the HOOPS AI region that holds it. Also: the length unit of a STEP file and of a QIF file.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) ? n : null; };
const vec = (s) => { const a = String(s || '').trim().split(/\s+/).map(Number); return a.length === 3 && a.every(Number.isFinite) ? a : null; };
const tag = (body, name) => ((body || '').match(new RegExp(`<${name}\\b[^>]*>([^<]*)</${name}>`)) || [])[1];
function* blocks(t, suffix, prefixRe = '[A-Za-z]+') {
  const re = new RegExp(`<(${prefixRe})${suffix}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</\\1${suffix}>)`, 'g');
  for (const m of t.matchAll(re)) { const id = (m[2].match(/\bid="?(\d+)"?/) || [])[1]; if (id) yield { prefix: m[1], id, body: m[3] || '' }; }
}
const normType = (s) => (/flat/i.test(s) ? 'Flatness' : /perpend/i.test(s) ? 'Perpendicularity' : /parallel/i.test(s) ? 'Parallelism' : /position/i.test(s) ? 'Position'
  : /surfaceprofile|profileofasurface/i.test(s) ? 'SurfaceProfile' : /lineprofile|profileofaline/i.test(s) ? 'LineProfile' : /distancebetween/i.test(s) ? 'DistanceBetween'
  : /diam/i.test(s) ? 'Diameter' : /radius/i.test(s) ? 'Radius' : /width/i.test(s) ? 'Width' : /length/i.test(s) ? 'Length' : /angle/i.test(s) ? 'Angularity' : (s || 'Characteristic'));

// QIF 3 product or plan file -> { unitMm, features[{id, type, name, geo}], chars[{id, type, name, designator, nominal, plus, minus, zone, drf, featIds}] }
export async function readQif(qifPath) {
  const out = { file: qifPath, unitMm: 1, features: [], chars: [] };
  const st = await fsp.stat(qifPath);
  if (st.size > 80 * 1024 * 1024) throw new Error('QIF file too large for the demo (' + Math.round(st.size / 1e6) + ' MB)');
  const t = await fsp.readFile(qifPath, 'utf8');
  const lu = (t.match(/<LinearUnit>([\s\S]*?)<\/LinearUnit>/) || [])[1];
  const f = lu && num(tag(lu, 'Factor')), un = lu && tag(lu, 'UnitName');
  out.unitMm = f ? f * 1000 : /inch|in\b/i.test(un || '') ? 25.4 : 1;
  out.unitName = un || 'mm';
  const fdef = new Map(), fnom = new Map(), datum = new Map(), frames = new Map(), cdef = new Map(), cnom = new Map();
  for (const b of blocks(t, 'FeatureDefinition')) fdef.set(b.id, { diameter: num(tag(b.body, 'Diameter')), io: tag(b.body, 'InternalExternal') || null, length: num(tag(b.body, 'Length')) });
  for (const b of blocks(t, 'FeatureNominal')) {
    const def = tag(b.body, 'FeatureDefinitionId');
    const ax = (b.body.match(/<Axis>([\s\S]*?)<\/Axis>/) || [])[1];
    let geo = null;
    if (ax) geo = { kind: 'axis', point: vec(tag(ax, 'AxisPoint')), dir: vec(tag(ax, 'Direction')) };
    else if (/<Normal>/.test(b.body)) geo = { kind: 'plane', point: vec(tag(b.body, 'Location')), normal: vec(tag(b.body, 'Normal')) };
    else if (/<Location>/.test(b.body)) geo = { kind: 'point', point: vec(tag(b.body, 'Location')) };
    fnom.set(b.id, { prefix: b.prefix, def, geo });
  }
  for (const b of blocks(t, 'DatumDefinition', '[A-Za-z]*')) datum.set(b.id, tag(b.body, 'DatumLabel'));
  for (const b of blocks(t, 'DatumReferenceFrame', '[A-Za-z]*')) frames.set(b.id, [...b.body.matchAll(/<DatumDefinitionId>(\d+)</g)].map((m) => datum.get(m[1])).filter(Boolean));
  for (const b of blocks(t, 'FeatureItem')) {
    if (out.features.length >= 600) break;
    const nom = fnom.get(tag(b.body, 'FeatureNominalId')), def = nom ? fdef.get(nom.def) : null;
    const geo = nom?.geo ? { ...nom.geo, diameter: def?.diameter ?? null, io: def?.io ?? null } : null;
    out.features.push({ id: b.id, type: b.prefix, name: tag(b.body, 'FeatureName') || `${b.prefix} #${b.id}`, geo });
  }
  for (const b of blocks(t, 'CharacteristicDefinition')) cdef.set(b.id, { max: num(tag(b.body, 'MaxValue')), min: num(tag(b.body, 'MinValue')), zone: num(tag(b.body, 'ToleranceValue')), frame: tag(b.body, 'DatumReferenceFrameId') });
  for (const b of blocks(t, 'CharacteristicNominal')) cnom.set(b.id, { def: tag(b.body, 'CharacteristicDefinitionId'), target: num(tag(b.body, 'TargetValue')) });
  const fById = new Map(out.features.map((x) => [x.id, x]));
  for (const b of blocks(t, 'CharacteristicItem')) {
    if (out.chars.length >= 400) break;
    const nom = cnom.get(tag(b.body, 'CharacteristicNominalId')), def = cdef.get(nom?.def) || {};
    const featIds = [...((b.body.match(/<FeatureItemIds[\s\S]*?<\/FeatureItemIds>/) || [''])[0].matchAll(/<Id>(\d+)</g))].map((m) => m[1]).filter((id) => fById.has(id));
    const type = normType(b.prefix);
    let nominal = nom?.target ?? null;
    if (nominal == null && type === 'Diameter') nominal = fById.get(featIds[0])?.geo?.diameter ?? null; // the size lives on the feature definition
    out.chars.push({ id: b.id, type, name: tag(b.body, 'Name') || `${b.prefix} #${b.id}`, designator: tag((b.body.match(/<CharacteristicDesignator>[\s\S]*?<\/CharacteristicDesignator>/) || [''])[0], 'Designator') || '',
      nominal, plus: def.max ?? null, minus: def.min ?? null, zone: def.zone ?? null, drf: def.frame ? (frames.get(def.frame) || []) : [], featIds });
  }
  return out;
}

// Length unit of a STEP file's geometry, in mm (1 mm, 25.4 inch, 1000 metre). Other formats: null (unknown).
const unitCache = new Map();
export function stepUnitMm(file) {
  if (!/\.(stp|step|stpz)$/i.test(file) || !fs.existsSync(file)) return null;
  if (unitCache.has(file)) return unitCache.get(file);
  let u = null;
  try {
    const t = fs.readFileSync(file, 'latin1');
    const ents = new Map(); for (const m of t.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) ents.set(m[1], m[2]);
    for (const v of ents.values()) {
      const m = v.match(/GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/); if (!m) continue;
      for (const ref of m[1].match(/#(\d+)/g) || []) {
        const e = ents.get(ref.slice(1)) || ''; if (!/LENGTH_UNIT/.test(e)) continue;
        u = /CONVERSION_BASED_UNIT\s*\(\s*'(INCH|IN)'/i.test(e) ? 25.4 : /CONVERSION_BASED_UNIT\s*\(\s*'(MILLIMETRE|MILLIMETER|MM)'/i.test(e) ? 1
          : /SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\./.test(e) ? 1 : /SI_UNIT\s*\(\s*\.CENTI\.\s*,\s*\.METRE\./.test(e) ? 10 : /SI_UNIT\s*\(\s*\$\s*,\s*\.METRE\./.test(e) ? 1000 : u;
        if (u) break;
      }
      if (u) break;
    }
  } catch { u = null; }
  unitCache.set(file, u);
  return u;
}

// The QIF of a part: an explicit link (config qifLinks), a QIF next to the CAD file with the same stem, or for NIST test
// parts the product QIF in qifRoot that carries the same test-case token (ctc_02, ftc_07, stc_07...; not _Plan/_Results).
export function qifFor(file, { links = {}, roots = [] } = {}) {
  // a link is keyed by the CAD file's full path, or by its file name alone (the same part in any folder)
  const key = Object.keys(links).find((k) => path.resolve(k).toLowerCase() === path.resolve(file).toLowerCase())
    || Object.keys(links).find((k) => !/[\\/]/.test(k) && k.toLowerCase() === path.basename(file).toLowerCase());
  if (key && fs.existsSync(links[key])) return links[key];
  const dir = path.dirname(file), stem = path.basename(file).replace(/\.[^.]+$/, '').toLowerCase();
  try { const same = fs.readdirSync(dir).find((n) => /\.qif$/i.test(n) && n.replace(/\.[^.]+$/, '').toLowerCase() === stem); if (same) return path.join(dir, same); } catch { /* none */ }
  const tok = (path.basename(file).match(/(ctc|ftc|stc)_\d\d/i) || [])[0]?.toLowerCase();
  if (!tok) return null;
  for (const root of [dir, ...roots].filter(Boolean)) {
    let names = []; try { names = fs.readdirSync(root); } catch { continue; }
    const c = names.filter((n) => /\.qif$/i.test(n) && n.toLowerCase().includes(tok) && !/_(plan|results)\b|results/i.test(n));
    if (c.length) return path.join(root, c.sort((a, b) => a.length - b.length)[0]);
  }
  return null;
}
