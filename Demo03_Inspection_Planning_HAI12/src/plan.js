// Demo 03 - inspection plan logic in the page, ported unchanged from HaiRegionDemoApp v2 (server/region_mapper.mjs):
// tolerance prediction (keep the source's ISO 286 IT grade at the target size) and the QIF 3 plan writer.
const fmt = (n) => String(Math.round(n * 1000) / 1000);
// ---- tolerance prediction: keep the source's ISO 286 IT grade, apply it at the target size ------------------------------
// IT5..IT16 in micrometres for the ISO 286-1 size ranges (over lo, up to and including hi).
const IT_GRADES = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const IT_TABLE = [[3, [4, 6, 10, 14, 25, 40, 60, 100, 140, 250, 400, 600]], [6, [5, 8, 12, 18, 30, 48, 75, 120, 180, 300, 480, 750]], [10, [6, 9, 15, 22, 36, 58, 90, 150, 220, 360, 580, 900]],
  [18, [8, 11, 18, 27, 43, 70, 110, 180, 270, 430, 700, 1100]], [30, [9, 13, 21, 33, 52, 84, 130, 210, 330, 520, 840, 1300]], [50, [11, 16, 25, 39, 62, 100, 160, 250, 390, 620, 1000, 1600]],
  [80, [13, 19, 30, 46, 74, 120, 190, 300, 460, 740, 1200, 1900]], [120, [15, 22, 35, 54, 87, 140, 220, 350, 540, 870, 1400, 2200]], [180, [18, 25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500]],
  [250, [20, 29, 46, 72, 115, 185, 290, 460, 720, 1150, 1850, 2900]], [315, [23, 32, 52, 81, 130, 210, 320, 520, 810, 1300, 2100, 3200]], [400, [25, 36, 57, 89, 140, 230, 360, 570, 890, 1400, 2300, 3600]],
  [500, [27, 40, 63, 97, 155, 250, 400, 630, 970, 1550, 2500, 4000]]];
const itRow = (size) => (IT_TABLE.find(([hi]) => size <= hi) || IT_TABLE[IT_TABLE.length - 1])[1];

export function predictTolerance({ srcNominal, srcPlus, srcMinus, nominal }) {
  const band = (srcPlus - srcMinus) * 1000; // micrometres
  if (!(band > 0) || !(srcNominal > 0) || !(nominal > 0)) return { plus: srcPlus, minus: srcMinus, grade: null, note: 'Source tolerance copied (no IT grade could be derived).' };
  const sRow = itRow(srcNominal);
  const gi = sRow.reduce((bi, v, i) => (Math.abs(Math.log(v / band)) < Math.abs(Math.log(sRow[bi] / band)) ? i : bi), 0);
  const grade = 'IT' + IT_GRADES[gi], tBand = itRow(nominal)[gi]; // micrometres
  const sym = Math.abs(srcPlus + srcMinus) < 1e-9, share = sym ? 0.5 : srcPlus / (srcPlus - srcMinus);
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const plus = r3((tBand * share) / 1000), minus = r3(-(tBand * (1 - share)) / 1000);
  return { plus, minus, grade, srcBand: Math.round(band), band: tBand,
    note: `Source Ø${fmt(srcNominal)} ${fmt(srcPlus - srcMinus)} mm band is closest to ${grade}; ${grade} at Ø${fmt(nominal)} is ${fmt(tBand / 1000)} mm.` };
}


// ---- QIF plan -----------------------------------------------------------------------------------------------------------
const x = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();
const QTAG = { Diameter: 'Diameter', Length: 'Length', Width: 'Width', DistanceBetween: 'DistanceBetween', Flatness: 'Flatness', Perpendicularity: 'Perpendicularity',
  Parallelism: 'Parallelism', Position: 'Position', SurfaceProfile: 'ProfileOfASurface' };
const FEAT = { hole: ['Cylinder', 'INTERNAL'], cbore: ['Cylinder', 'INTERNAL'], boss: ['Cylinder', 'EXTERNAL'], slot: ['OppositeParallelPlanes', null], plane: ['Plane', null], cavity: ['Plane', null] };

export function buildPlan({ targetName, proposals, regions = [] }) {
  let n = 0; const nid = () => ++n;
  const byRegion = new Map(regions.map((r) => [r.id, r]));
  const rids = [...new Set(proposals.map((p) => p.region))];
  const labels = [...new Set(proposals.flatMap((p) => p.drf || []))].sort();
  const datumId = Object.fromEntries(labels.map((l) => [l, nid()]));
  const frames = new Map();
  const frameOf = (drf) => { if (!drf?.length) return null; const k = drf.join('|'); if (!frames.has(k)) frames.set(k, { id: nid(), drf }); return frames.get(k).id; };
  const deviceId = nid(), partId = nid(), modelId = nid();
  const feats = new Map(); // region id -> { def, nominals, items }
  for (const rid of rids) {
    const r = byRegion.get(rid) || { id: rid, name: rid, kind: 'plane', count: 1, size: null };
    const [ft, io] = FEAT[r.kind] || FEAT.plane, defId = nid(), cnt = Math.max(1, r.count || 1), items = [];
    for (let i = 1; i <= cnt; i++) items.push({ id: nid(), nomId: nid(), name: `${slug(r.name)}_${i}` });
    feats.set(rid, { r, ft, io, defId, items });
  }
  const chDefs = [], chNoms = [], chItems = []; let nChars = 0;
  for (const p of proposals) {
    const F = feats.get(p.region), q = QTAG[p.type] || slug(p.type) || 'Generic', defId = nid(), nomId = nid(), sized = p.zone == null;
    const fr = frameOf(p.drf);
    if (sized) {
      chDefs.push(`<${q}CharacteristicDefinition id="${defId}"><Tolerance><MaxValue>${p.plus ?? 0}</MaxValue><MinValue>${p.minus ?? 0}</MinValue><DefinedAsLimit>false</DefinedAsLimit></Tolerance></${q}CharacteristicDefinition>`);
      chNoms.push(`<${q}CharacteristicNominal id="${nomId}"><CharacteristicDefinitionId>${defId}</CharacteristicDefinitionId><TargetValue>${p.nominal ?? ''}</TargetValue></${q}CharacteristicNominal>`);
    } else {
      const zoneShape = p.type === 'Position' ? '<ZoneShape><DiametricalZone/></ZoneShape>' : /Perpend|Parallel/.test(p.type) ? '<ZoneShape><PlanarZone/></ZoneShape>' : '';
      chDefs.push(`<${q}CharacteristicDefinition id="${defId}"><ToleranceValue>${p.zone}</ToleranceValue>${fr ? `<DatumReferenceFrameId>${fr}</DatumReferenceFrameId>` : ''}${/Position|Perpend|Parallel/.test(p.type) ? '<MaterialCondition>NONE</MaterialCondition>' : ''}${zoneShape}</${q}CharacteristicDefinition>`);
      chNoms.push(`<${q}CharacteristicNominal id="${nomId}"><CharacteristicDefinitionId>${defId}</CharacteristicDefinitionId></${q}CharacteristicNominal>`);
    }
    const attrs = [['TransferOrigin', p.origin], ['SourcePart', p.srcName || ''], ['SourceCharacteristic', p.feature], ['TargetRegion', `${p.region} ${p.regionName}`], ['InspectionFrequency', p.freq],
      ...(p.pred ? [['ToleranceBasis', p.pred.note]] : [])];
    F.items.forEach((fi, i) => {
      const nm = `${slug(p.type)}_${slug(p.regionName)}_${i + 1}`; nChars++;
      chItems.push(`<${q}CharacteristicItem id="${nid()}"><Name>${x(nm)}</Name><CharacteristicDesignator><Designator>${x(nm)}</Designator></CharacteristicDesignator><FeatureItemIds n="1"><Id>${fi.id}</Id></FeatureItemIds><MeasurementDeviceIds n="1"><Id>${deviceId}</Id></MeasurementDeviceIds><CharacteristicNominalId>${nomId}</CharacteristicNominalId><Attributes n="${attrs.length}">${attrs.map(([k, v]) => `<AttributeStr><Name>${k}</Name><Value>${x(v)}</Value></AttributeStr>`).join('')}</Attributes></${q}CharacteristicItem>`);
    });
  }
  const fDefs = [], fNoms = [], fItems = [];
  for (const F of feats.values()) {
    fDefs.push(`<${F.ft}FeatureDefinition id="${F.defId}">${F.io ? `<InternalExternal>${F.io}</InternalExternal>` : ''}${F.ft === 'Cylinder' && F.r.size ? `<Diameter>${F.r.size}</Diameter>` : ''}</${F.ft}FeatureDefinition>`);
    for (const fi of F.items) {
      fNoms.push(`<${F.ft}FeatureNominal id="${fi.nomId}"><FeatureDefinitionId>${F.defId}</FeatureDefinitionId></${F.ft}FeatureNominal>`);
      fItems.push(`<${F.ft}FeatureItem id="${fi.id}"><FeatureNominalId>${fi.nomId}</FeatureNominalId><FeatureName>${x(fi.name)}</FeatureName></${F.ft}FeatureItem>`);
    }
  }
  const model = String(targetName || 'target');
  const frameXml = [...frames.values()].map((f) => `<DatumReferenceFrame id="${f.id}"><Datums n="${f.drf.length}">${f.drf.map((l, i) => `<Datum><SimpleDatum><DatumDefinitionId>${datumId[l]}</DatumDefinitionId><MaterialModifier>NONE</MaterialModifier><ReferencedComponent>ACTUAL</ReferencedComponent></SimpleDatum><Precedence><PrecedenceEnum>${['PRIMARY', 'SECONDARY', 'TERTIARY'][i] || 'PRIMARY'}</PrecedenceEnum></Precedence></Datum>`).join('')}</Datums></DatumReferenceFrame>`).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Draft plan generated by the HOOPS AI inspection plan transfer demo. Structure follows QIF 3.0 (as in the source QIF files) but is NOT validated against the XSD.
     Feature nominals carry no axes or points yet: that needs face-level HOOPS AI output. -->
<QIFDocument xmlns="http://qifstandards.org/xsd/qif3" versionQIF="3.0.0" idMax="${n + 1}">
  <QPId>${(globalThis.crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()))}</QPId>
  <Version><TimeCreated>${new Date().toISOString().slice(0, 19)}</TimeCreated></Version>
  <Header><Application><Name>HOOPS AI inspection plan transfer (demo)</Name></Application></Header>
  <FileUnits><PrimaryUnits>
    <AngularUnit><SIUnitName>radian</SIUnitName><UnitName>degree</UnitName><UnitConversion><Factor>0.017453292519943</Factor></UnitConversion></AngularUnit>
    <LinearUnit><SIUnitName>meter</SIUnitName><UnitName>mm</UnitName><UnitConversion><Factor>0.001</Factor></UnitConversion></LinearUnit>
  </PrimaryUnits></FileUnits>
${labels.length ? `  <DatumDefinitions n="${labels.length}">${labels.map((l) => `<DatumDefinition id="${datumId[l]}"><DatumLabel>${l}</DatumLabel></DatumDefinition>`).join('')}</DatumDefinitions>
  <DatumReferenceFrames n="${frames.size}">${frameXml}</DatumReferenceFrames>\n` : ''}  <MeasurementResources><MeasurementDevices n="1"><MeasurementDevice id="${deviceId}"><Name>CMM (placeholder: assign the real device)</Name></MeasurementDevice></MeasurementDevices></MeasurementResources>
  <Product><PartSet n="1"><Part id="${partId}"><ModelNumber>${x(model.replace(/\.[^.]+$/, ''))}</ModelNumber><DefinitionExternal id="${nid()}" n="1"><DigitalModel id="${modelId}"><Name>${x(model)}</Name></DigitalModel></DefinitionExternal></Part></PartSet></Product>
  <Features>
    <FeatureDefinitions n="${fDefs.length}">${fDefs.join('')}</FeatureDefinitions>
    <FeatureNominals n="${fNoms.length}">${fNoms.join('')}</FeatureNominals>
    <FeatureItems n="${fItems.length}">${fItems.join('')}</FeatureItems>
  </Features>
  <Characteristics>
    <CharacteristicDefinitions n="${chDefs.length}">${chDefs.join('')}</CharacteristicDefinitions>
    <CharacteristicNominals n="${chNoms.length}">${chNoms.join('')}</CharacteristicNominals>
    <CharacteristicItems n="${chItems.length}">${chItems.join('')}</CharacteristicItems>
  </Characteristics>
</QIFDocument>
`;
  // pretty-print: one element per line is enough for a readable preview
  const xml = body.replace(/></g, '>\n<').split('\n').map((l) => l.trim()).filter(Boolean).reduce((acc, line) => {
    const close = /^<\//.test(line), open = /^<[^/!?][^>]*[^/]>$/.test(line);
    if (close) acc.d = Math.max(0, acc.d - 1);
    acc.out.push('  '.repeat(acc.d) + line);
    if (open) acc.d++;
    return acc;
  }, { d: 0, out: [] }).out.join('\n');

  const sized = proposals.filter((p) => p.zone == null), gdt = proposals.filter((p) => p.zone != null);
  const unconfirmed = proposals.filter((p) => (p.flags || []).length);
  const noPlan = regions.filter((r) => !rids.includes(r.id));
  const checks = [
    { state: 'ok', label: 'Header, units, part reference', detail: `Target model ${model}; millimetres and degrees.` },
    { state: 'ok', label: 'Characteristics', detail: `${nChars} characteristic items (${proposals.length} definitions) linked to features, nominals and tolerances.` },
    { state: unconfirmed.length ? 'fail' : 'ok', label: 'Dimensions and tolerances', detail: unconfirmed.length ? `${unconfirmed.length} accepted check(s) still need a confirmed size or tolerance.` : `${sized.length} sized check(s) confirmed (nominal and ± tolerance set).` },
    { state: 'ok', label: 'Geometric tolerances', detail: gdt.length ? `${gdt.length} with zones${labels.length ? `; datum frames ${[...frames.values()].map((f) => f.drf.join('|')).join(', ')}` : ''}.` : 'None in this plan.' },
    { state: 'ok', label: 'Features', detail: `${fItems.length} feature items on ${rids.length} region(s), each characteristic linked to its feature.` },
    { state: 'warn', label: 'Feature geometry', detail: 'Feature nominals have no axis or position yet: this needs face-level output from HOOPS AI.' },
    { state: labels.length ? 'warn' : 'ok', label: 'Datums', detail: labels.length ? `Labels ${labels.join(', ')} carried over from the source; the datum features are not yet located on the target.` : 'No datum references used.' },
    { state: 'warn', label: 'Measurement resources', detail: 'A placeholder CMM is declared; assign the real device and inspection sequence.' },
    { state: 'warn', label: 'Drawing standard', detail: 'No ASME Y14.5 / ISO 1101 reference is set; add one before release.' },
    { state: 'ok', label: 'Traceability', detail: 'Each item records source part, source characteristic, target region, frequency and tolerance basis.' },
    { state: noPlan.length ? 'warn' : 'ok', label: 'Region coverage', detail: noPlan.length ? `No accepted check for: ${noPlan.map((r) => r.id + ' ' + r.name).join(', ')}.` : 'Every target region has at least one accepted check.' },
    { state: 'warn', label: 'Schema validation', detail: 'Not validated against the QIF 3.0 XSD in this demo.' },
  ];
  return { xml, checks, stats: { features: fItems.length, characteristics: nChars, regions: rids.length } };
}
