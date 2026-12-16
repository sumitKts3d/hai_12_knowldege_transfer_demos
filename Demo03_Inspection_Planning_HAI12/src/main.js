import { createCamLink } from './camlink.js';
import * as O from './ontology.js';
import { predictTolerance, buildPlan } from './plan.js';
// state of the inspection steps (Demo 03, see the end of this file)
const ONTO = { step: 1, episode: null, models: new Map(), src: null, tgt: null, ready: false, wb: null, sel: null, srcQif: null, srcQifErr: null,
  qifStats: null, modelErr: null, tgtUnitMm: 1, srcUnitMm: 1, tgtUnitKnown: false };
const $ = (id) => document.getElementById(id);
const status = (t, err) => { $('status').textContent = t; $('status').classList.toggle('err', !!err); };
const viewUrl = (id) => './viewer.html?model=' + encodeURIComponent('/models/' + id + '.scs');
let current = null; // {id, name}
let currentHit = null; // the similar part shown in the right viewer
const PALETTE = ['#e63946', '#2a9d8f', '#1d78e6', '#ff9f1c', '#8e44ad', '#00b4d8', '#d6288c', '#7cb518', '#f4a261', '#5c4ee5', '#c1121f', '#06d6a0',
  '#b5838d', '#3a86ff', '#fb5607', '#8338ec', '#ffbe0b', '#219ebc', '#6a994e', '#bc4749'];

// ---- talking to the viewer pages (iframes) ----------------------------------------------------
const frames = { tview: { ready: false, waiters: [] }, sview: { ready: false, waiters: [] } };
const pendingReq = {};
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin) return;
  for (const [k, f] of Object.entries(frames)) {
    if ($(k).contentWindow !== e.source) continue;
    if (e.data?.viewerReady) { f.ready = true; f.waiters.splice(0).forEach((w) => w()); }
    if (e.data?.viewerReady) syncViewer(k);
    if (e.data?.cam) CAM.onCam(k, e.data.cam);
    if (e.data?.picks && k === 'tview') onPicks(e.data.picks);
    if (e.data && 'hover' in e.data) showTip(k, e.data.hover);
    if (e.data && 'clickFace' in e.data) inspect(k, e.data.clickFace);
    if (e.data?.reqId && pendingReq[e.data.reqId]) { pendingReq[e.data.reqId](e.data.result); delete pendingReq[e.data.reqId]; }
  }
});
const waitReady = (k) => (frames[k].ready ? Promise.resolve() : new Promise((r) => frames[k].waiters.push(r)));
async function tell(k, msg) {
  await waitReady(k);
  const reqId = Math.random().toString(36).slice(2);
  return new Promise((r) => { pendingReq[reqId] = r; $(k).contentWindow.postMessage({ ...msg, reqId }, location.origin); });
}

function show(frame, nameEl, part) {
  $('insp').style.display = 'none'; $('tip').style.display = 'none';
  frames[frame].ready = false;
  resetRegions();
  $(nameEl).textContent = part ? part.name : '-';
  $(frame).src = part ? viewUrl(part.id) : 'about:blank';
}

async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

async function loadLibrary() {
  const lib = await api('/api/library');
  const sel = $('target');
  sel.innerHTML = '';
  sel.add(new Option('Choose a new part…', '')); // nothing is loaded until the user picks a part (or an episode)
  sel.options[0].disabled = true;
  const groups = {};
  for (const p of lib) {
    const g = p.group || 'Parts';
    if (!groups[g]) { groups[g] = document.createElement('optgroup'); groups[g].label = g; sel.appendChild(groups[g]); }
    groups[g].appendChild(new Option(p.name, p.id));
  }
  if (!lib.length) status('No target parts found - see /api/status', true);
  else if (current && lib.some((p) => p.id === current.id)) sel.value = current.id; // keep the user's target
  else sel.value = '';
}

// Source libraries: NIST demo set, CADSynth100 (indexed here), FabWave (prebuilt SIGNAL_v3 store)
let libs = [], buildTimer = null;
async function loadLibraries() {
  libs = await api('/api/libraries');
  const sel = $('lib'), keep = sel.value;
  sel.innerHTML = '';
  for (const l of libs) {
    const st = l.ready ? '' : l.build?.status === 'building' ? ' (indexing…)' : ' (not indexed)';
    sel.add(new Option(l.name + st, l.id));
  }
  sel.add(new Option('+ Add a folder of my parts…', '__add'));
  if (keep && keep !== '__add' && libs.some((l) => l.id === keep)) sel.value = keep;
  libChanged();
  const building = libs.some((l) => l.build?.status === 'building');
  clearTimeout(buildTimer);
  if (building) buildTimer = setTimeout(loadLibraries, 5000);
}
let lastLib = null;
function libChanged() {
  if ($('lib').value === '__add') { $('addfolder').hidden = false; $('fpath').focus(); return; }
  lastLib = $('lib').value;
  const l = libs.find((x) => x.id === $('lib').value);
  if (!l) return;
  $('removeLib').hidden = !l.user;
  $('lib').title = l.folder || '';
  const building = l.build?.status === 'building';
  // buildable libraries indexed the old way (embeddings only) can be re-indexed once for search + region matching
  $('build').hidden = !l.buildable || (l.ready && l.encodedOnce && !building);
  $('build').disabled = building;
  $('build').textContent = building ? 'Indexing… (a few minutes)' : l.ready ? 'Re-index (one encoding for search and regions)' : 'Index this library';
  $('build').title = 'Encode the library once with the SIGNAL v3 encoding: the same dataset then serves shape search, thumbnails and region mapping';
  $('go').disabled = !l.ready;
  if (l.build?.status === 'error') status('Indexing failed: ' + l.build.error, true);
  if (l.build?.status === 'ready' && l.build.result && !l.build.reported) { // say once what indexing did, and which files it could not read
    l.build.reported = true;
    const r = l.build.result, failed = r.failed || [];
    status('Indexed ' + l.name + ': ' + r.files + ' files, ' + r.indexed + ' bodies in ' + Math.round(l.build.seconds) + ' s'
      + (failed.length ? '. Could not read ' + failed.length + ': ' + failed.map((f) => f.split(/[\\/]/).pop()).join(', ') : ''), failed.length > 0);
  }
}
$('lib').addEventListener('change', libChanged);
$('hidecopies').addEventListener('change', () => { $('copycut').disabled = !$('hidecopies').checked; });
$('fcancel').addEventListener('click', () => { $('addfolder').hidden = true; if (lastLib) $('lib').value = lastLib; libChanged(); });
$('fadd').addEventListener('click', async () => {
  try {
    const r = await api('/api/library/add', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folder: $('fpath').value, name: $('fname').value, exclude: $('fexclude').value }) });
    $('addfolder').hidden = true; $('fpath').value = ''; $('fname').value = ''; $('fexclude').value = '';
    await api('/api/library/build?id=' + r.id, { method: 'POST' });
    status('Found ' + r.files + ' CAD files. HOOPS AI is indexing them with SIGNAL_v3… (about 1 s per part)');
    await loadLibraries(); $('lib').value = r.id; libChanged();
    await loadLibrary(); // the folder's parts can be targets too
  } catch (e) { status(e.message, true); }
});
$('removeLib').addEventListener('click', async () => {
  try { await api('/api/library/remove?id=' + $('lib').value, { method: 'POST' }); $('lib').value = 'nist'; await loadLibraries(); await loadLibrary(); }
  catch (e) { status(e.message, true); }
});
$('build').addEventListener('click', async () => {
  try { await api('/api/library/build?id=' + $('lib').value, { method: 'POST' }); status('HOOPS AI is indexing the library with SIGNAL_v3…'); }
  catch (e) { status(e.message, true); }
  loadLibraries();
});

function selectTarget(part) {
  current = part;
  currentHit = null;
  updateMapButton();
  show('tview', 'tname', part);
  show('sview', 'sname', null);
  $('sscore').textContent = '';
  $('hits').innerHTML = '<li class="empty">Run a search to see results.</li>';
  $('note').textContent = '';
  onSourceChanged();
}

$('target').addEventListener('change', () => {
  const o = $('target').selectedOptions[0];
  if (!o || !o.value) return;
  selectTarget({ id: o.value, name: o.textContent });
});

$('file').addEventListener('change', async () => {
  const f = $('file').files[0];
  if (!f) return;
  try {
    status('Uploading…');
    const r = await api('/api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
    const sel = $('target');
    selectTarget(r);
    await loadLibrary(); // lists the upload under "Uploaded" and keeps it selected
    status('');
  } catch (e) { status(e.message, true); }
});

$('go').addEventListener('click', async () => {
  if (!current) return;
  $('go').disabled = true;
  status('HOOPS AI is searching… (the first search loads the model, this can take a minute)');
  try {
    const r = await api('/api/search', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: current.id, topK: Number($('topk').value), library: $('lib').value, hideCopies: $('hidecopies').checked, copyThreshold: Number($('copycut').value) }) });
    status('Searched ' + r.library + ' in ' + r.seconds.toFixed(1) + ' s with HOOPS AI ' + r.haiVersion);
    renderHits(r.hits, r.targetCopies || []);
  } catch (e) { status(e.message, true); }
  $('go').disabled = false;
});

function renderHits(hits, targetCopies = []) {
  const ol = $('hits');
  ol.innerHTML = '';
  if (targetCopies.length) { // copies of the target itself, hidden from the ranking
    const li = document.createElement('li');
    li.className = 'tcopies';
    li.textContent = 'Hidden: ' + targetCopies.length + ' cop' + (targetCopies.length > 1 ? 'ies' : 'y') + ' of the target ('
      + targetCopies.map((c) => c.name + ' ' + c.score.toFixed(3)).join(', ') + ')';
    ol.appendChild(li);
  }
  if (!hits.length) { ol.innerHTML = '<li class="empty">No results.</li>'; return; }
  const max = Math.max(...hits.map((h) => h.score), 1e-6);
  hits.forEach((h, i) => {
    const li = document.createElement('li');
    li.className = 'hit';
    li.innerHTML = '<span class="rank">' + (i + 1) + '</span>'
      + '<button class="thumbbtn" title="Enlarge" aria-label="Enlarge preview">'
      + (h.thumb ? '<img class="thumb" alt="" loading="lazy" src="' + h.thumb + '">' : '<span class="thumb none">no preview</span>') + '</button>'
      + '<div class="info"><div class="row"><span class="nm"><span class="n1"></span><span class="n2"></span></span><span class="sc">' + h.score.toFixed(3) + '</span></div>'
      + '<div class="bar"><i style="width:' + Math.max(4, (h.score / max) * 100) + '%"></i></div></div>';
    const img = li.querySelector('img.thumb');
    if (img) img.addEventListener('error', () => { img.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb none', textContent: 'no preview' })); });
    li.querySelector('.thumbbtn').addEventListener('click', (e) => { e.stopPropagation(); openPreview(i); });
    const fw = $('lib').value === 'fabwave';
    li.querySelector('.n1').textContent = fw && h.category ? h.category : h.name;
    li.querySelector('.n2').textContent = fw && h.category ? h.name : h.category || '';
    if (h.qif) li.querySelector('.n2').insertAdjacentHTML('afterbegin', '<span class="qifpill">QIF</span> ');
    if (!h.viewable) { li.classList.add('missing'); li.title = 'Model not available on this computer'; }
    if (h.copies?.length) {
      const c = document.createElement('div');
      c.className = 'copies';
      c.textContent = '+' + h.copies.length + ' other file' + (h.copies.length > 1 ? 's' : '') + ' of this part';
      c.title = h.copies.join('\n');
      li.querySelector('.info').appendChild(c);
    }
    li.addEventListener('click', () => {
      if (!h.viewable) return;
      ol.querySelectorAll('li').forEach((x) => x.classList.remove('sel'));
      li.classList.add('sel');
      show('sview', 'sname', { id: h.id, name: $('lib').value === 'fabwave' && h.category ? h.category + ' — ' + h.name : h.name });
      currentHit = h;
      updateMapButton();
      onSourceChanged();
      $('sscore').textContent = 'score ' + h.score.toFixed(3);
    });
    ol.appendChild(li);
  });
  shownHits = hits;
  ol.querySelector("li:not(.tcopies)")?.click();
  $('note').textContent = 'Score is the raw HOOPS AI similarity (higher = more similar); bars are relative to the best hit. The target itself is excluded.';
}

// ---- enlarged preview: look at a result before loading its model --------------------------------
let shownHits = [], previewIndex = -1;
function hitRow(i) { return [...$('hits').querySelectorAll('li.hit')][i]; }
function openPreview(i) {
  const h = shownHits[i]; if (!h) return;
  previewIndex = i;
  $('ptitle').textContent = (i + 1) + '. ' + h.name;
  $('pscore').textContent = 'score ' + h.score.toFixed(3);
  $('psub').textContent = [h.category, h.copies?.length ? '+' + h.copies.length + ' other files of this part' : ''].filter(Boolean).join(' · ');
  $('pimg').src = h.thumb || '';
  $('pimg').hidden = !h.thumb;
  $('pload').disabled = !h.viewable;
  $('pnext').disabled = i >= shownHits.length - 1;
  $('preview').hidden = false;
  $('pload').focus();
}
const closePreview = () => { $('preview').hidden = true; };
$('pclose').addEventListener('click', closePreview);
$('preview').addEventListener('click', (e) => { if (e.target === $('preview')) closePreview(); });
document.addEventListener('keydown', (e) => {
  if ($('preview').hidden) return;
  if (e.key === 'Escape') closePreview();
  if (e.key === 'ArrowRight' && previewIndex < shownHits.length - 1) openPreview(previewIndex + 1);
  if (e.key === 'ArrowLeft' && previewIndex > 0) openPreview(previewIndex - 1);
});
$('pload').addEventListener('click', () => { closePreview(); hitRow(previewIndex)?.click(); });
$('pnext').addEventListener('click', () => openPreview(previewIndex + 1));

// ---- region mapping -------------------------------------------------------------------------
// The similar part is the source (known part, its knowledge is what transfers); the target is the new part.
// Each matched pair gets one colour on both parts; the legend focuses one pair in both viewers.
let mapping = null;
function resetRegions() {
  mapping = null;
  resetOntology();
  pickState = { on: false, faces: [], body: 0, bodies: 0 };
  if (typeof renderPick === 'function') renderPick();
  $('rlist').innerHTML = '';
  $('rnote').textContent = '';
  $('rstatus').textContent = '';
  $('rstatus').className = 'status';
}
function updateMapButton() {
  const ok = current && currentHit && currentHit.hasCad;
  $('map').disabled = !ok;
  $('pick').disabled = !ok;
  renderPick();
  $('rhint').textContent = !currentHit ? 'Pick a similar part, then map its regions onto the target.'
    : currentHit.hasCad ? 'Map the regions of ' + currentHit.name + ' onto ' + current.name + '.'
      : 'Region mapping needs the CAD file of the similar part; FabWave ships only viewable models.';
}
$('map').addEventListener('click', async () => {
  if (!current || !currentHit) return;
  const target = current, source = currentHit;
  $('map').disabled = true;
  $('rstatus').className = 'status';
  $('rstatus').textContent = 'HOOPS AI is mapping regions… (each new part is encoded once, ~15 s)';
  if (pickState.on || pickState.faces.length) { pickState.on = false; await tell('tview', { cmd: 'pick', on: false }); await tell('tview', { cmd: 'pickClear' }); }
  try {
    const r = await api('/api/regions', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: source.id, target: target.id, sourceBody: source.body || 0 }) });
    if (current !== target || currentHit !== source) return; // the user moved on
    addMapping(r, 'bulk', source, target);
  } catch (e) { $('rstatus').textContent = e.message; $('rstatus').className = 'status err'; }
  updateMapButton();
});

// The bulk map (Map regions) and every mapped selection (Pick faces → Map selection) are kept together for the
// current part pair: bulk regions are R1, R2…, selections S1, S2… (S1a, S1b… when one selection splits into several
// connected regions). Selections are painted after the bulk regions, so a picked face shows its selection colour.
const both = (p) => p.source && p.target;
function addMapping(r, kind, source, target) {
  const key = source.id + '|' + (source.body || 0) + '>' + target.id;
  const bodies = [r.body_index?.[0] || 0, r.body_index?.[1] || 0];
  let dropped = false;
  if (!mapping || mapping.key !== key || mapping.bodies[0] !== bodies[0] || mapping.bodies[1] !== bodies[1]) {
    dropped = !!mapping && mapping.key === key; // same parts, other body: one body per viewer can be coloured
    mapping = { key, bodies, bulk: null, sels: [], src: source.id, tgt: target.id };
  }
  if (kind === 'bulk') mapping.bulk = r; else mapping.sels.push(r);
  renderRegions(r, kind, dropped);
  if ($('alignCam').value === 'pairs') CAM.realign(); // the known part turned so the new pairs face the same way
  onMappingChanged();
}
function renderRegions(last = null, kind = null, dropped = false) {
  const matched = [], missing = [];
  if (mapping?.bulk) {
    const b = mapping.bulk;
    b.pairs.filter(both).sort((x, y) => y.score - x.score).forEach((p, i) => { p.label = 'P' + (i + 1); p.sel = null; matched.push(p); });
    b.pairs.filter((p) => !both(p)).forEach((p) => missing.push({ p, sel: null }));
  }
  (mapping?.sels || []).forEach((r, si) => {
    const ms = r.pairs.filter(both).sort((x, y) => y.score - x.score);
    ms.forEach((p, j) => { p.label = 'PS' + (si + 1) + (ms.length > 1 ? String.fromCharCode(97 + j) : ''); p.sel = si; matched.push(p); });
    r.pairs.filter((p) => !both(p)).forEach((p) => missing.push({ p, sel: si }));
  });
  matched.forEach((p, i) => { p.color = PALETTE[i % PALETTE.length]; });
  if (!mapping || (!mapping.bulk && !mapping.sels.length)) {
    resetRegions();
    Promise.all([tell('tview', { cmd: 'clear' }), tell('sview', { cmd: 'clear' })]);
    return;
  }
  mapping.matched = matched;
  const nb = mapping.bulk ? mapping.bulk.pairs.filter(both).length : 0, ns = matched.length - nb;
  const total = matched.length + ' region' + (matched.length === 1 ? '' : 's') + ' shown'
    + (nb && ns ? ' (' + nb + ' bulk, ' + ns + ' picked)' : ns ? ' (picked)' : '');
  if (last) {
    const m = last.pairs.filter(both).length;
    $('rstatus').className = 'status';
    $('rstatus').textContent = (kind === 'sel' ? 'Selection PS' + mapping.sels.length + ': ' + m + ' of ' + last.pairs.length + ' picked regions found on the source'
      : m + ' of ' + last.pairs.length + ' source regions found on the target') + ' · ' + last.seconds.toFixed(1) + ' s · ' + total;
  } else $('rstatus').textContent = total;
  const ol = $('rlist');
  ol.innerHTML = '';
  const all = document.createElement('li');
  all.innerHTML = '<span class="showall">Show all pairs</span>';
  all.addEventListener('click', () => focusPair(null));
  ol.appendChild(all);
  matched.forEach((p, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<div class="rrow"><span class="sw" style="background:' + p.color + '"></span>'
      + '<span class="rname"><b>' + p.label + '</b> <span class="sc">score ' + p.score.toFixed(3) + '</span>'
      + '<div class="rdesc"></div><div class="rdesc"></div></span></div>';
    const d = li.querySelectorAll('.rdesc');
    d[0].textContent = 'Source: ' + p.source.kinds;
    d[1].textContent = 'Target: ' + p.target.kinds;
    const oc = ontRow(p);
    if (oc) li.querySelector('.rname').appendChild(oc);
    if (p.sel != null) li.querySelector('.rrow').appendChild(removeSelButton(p.sel));
    li.addEventListener('click', () => focusPair(i));
    ol.appendChild(li);
  });
  missing.forEach(({ p, sel }) => {
    const li = document.createElement('li');
    li.className = 'none';
    li.innerHTML = '<div class="rrow"><span class="sw" style="background:#e3e6ea"></span><span class="rname">'
      + (sel != null ? '<b>S' + (sel + 1) + '</b> No counterpart on source' : 'No counterpart on target') + '<div class="rdesc"></div></span></div>';
    li.querySelector('.rdesc').textContent = sel != null ? 'Target: ' + p.target.kinds : 'Source: ' + p.source.kinds;
    if (sel != null) li.querySelector('.rrow').appendChild(removeSelButton(sel));
    ol.appendChild(li);
  });
  const added = mapping.bulk ? mapping.bulk.added.length : 0;
  $('rnote').textContent = (dropped ? 'Your picks were on another body, so the earlier regions were cleared. ' : '')
    + (mapping.sels.length ? 'S regions are your picked faces, grouped into connected regions and mapped onto the similar part (× removes one). ' : '')
    + (added ? added + ' target regions had no source counterpart in the bulk map (left uncoloured). ' : '')
    + 'Score is HOOPS AI region score (higher = closer match).';
  paintBoth(null);
  if (last) checkNumbering(last);
}
function removeSelButton(si) {
  const x = document.createElement('button');
  x.className = 'rdel'; x.textContent = '×'; x.title = 'Remove selection S' + (si + 1);
  x.addEventListener('click', (e) => { e.stopPropagation(); mapping.sels.splice(si, 1); renderRegions(); });
  return x;
}
// ---- pick faces on the target, map them to the source (RegionQuery + map_regions) -----------------------
let pickState = { on: false, faces: [], body: 0, bodies: 0 };
function renderPick() {
  const n = pickState.faces.length;
  $('pick').classList.toggle('on', pickState.on);
  $('pick').textContent = pickState.on ? 'Picking… click faces on the target (click here to stop)' : 'Pick faces on target';
  $('pickinfo').textContent = n ? n + ' face' + (n > 1 ? 's' : '') + ' picked' + (pickState.bodies > 1 ? ' (on ' + pickState.bodies + ' bodies: keep to one)' : '')
    : pickState.on ? 'Click faces to add them, click again to remove.' : '';
  $('mapsel').disabled = !n || pickState.bodies > 1 || $('pick').disabled;
  $('pickclear').disabled = !n;
}
function onPicks(p) { pickState.faces = p.faces; pickState.body = p.body; pickState.bodies = p.bodies; renderPick(); }
$('pick').addEventListener('click', async () => {
  pickState.on = !pickState.on;
  await tell('tview', { cmd: 'pick', on: pickState.on });
  renderPick();
});
$('pickclear').addEventListener('click', () => tell('tview', { cmd: 'pickClear' }));
$('mapsel').addEventListener('click', async () => {
  if (!current || !currentHit || !pickState.faces.length) return;
  const target = current, source = currentHit, faces = pickState.faces.slice(), tbody = pickState.body;
  $('mapsel').disabled = true;
  $('rstatus').className = 'status';
  $('rstatus').textContent = 'HOOPS AI is mapping your selection onto the source…';
  try {
    const r = await api('/api/regions-selection', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: source.id, target: target.id, faces, targetBody: tbody, sourceBody: source.body || 0 }) });
    if (current !== target || currentHit !== source) return;
    pickState.on = false;
    await tell('tview', { cmd: 'pick', on: false });
    await tell('tview', { cmd: 'pickClear' });
    addMapping(r, 'sel', source, target);
  } catch (e) { $('rstatus').textContent = e.message; $('rstatus').className = 'status err'; }
  renderPick();
});

async function paintPairs(focus) {
  if (!mapping) return;
  const m = mapping.matched;
  await Promise.all([
    tell('sview', { cmd: 'regions', body: mapping.bodies[0], regions: m.map((p) => ({ faces: p.source.faces, color: p.color })) }),
    tell('tview', { cmd: 'regions', body: mapping.bodies[1], regions: m.map((p) => ({ faces: p.target.faces, color: p.color })) }),
  ]);
  if (focus != null) await Promise.all([tell('sview', { cmd: 'focus', index: focus }), tell('tview', { cmd: 'focus', index: focus })]);
}
function focusPair(i) {
  [...$('rlist').children].forEach((li, k) => li.classList.toggle('sel', i != null && k === i + 1));
  const p = i == null ? null : mapping.matched[i];
  const kd = CAM.keepDir(); // while linked, each camera moves to its own region but keeps the angle you look from
  Promise.all([tell('sview', { cmd: 'focus', index: i, view: p ? { ...p.source.view, keepDir: kd } : null }),
    tell('tview', { cmd: 'focus', index: i, view: p ? { ...p.target.view, keepDir: kd } : null })]).then(() => CAM.afterFocus());
}
async function checkNumbering(r) {
  const [s, t] = await Promise.all([tell('sview', { cmd: 'check', kinds: r.source_kinds, body: r.body_index?.[0] || 0 }),
    tell('tview', { cmd: 'check', kinds: r.target_kinds, body: r.body_index?.[1] || 0 })]);
  if (s.ok && t.ok) { $('rstatus').textContent += ' · face numbering checked'; return; }
  const why = [s.ok ? null : 'source: ' + (s.reason || s.same + '/' + s.total + ' faces agree'), t.ok ? null : 'target: ' + (t.reason || t.same + '/' + t.total + ' faces agree')].filter(Boolean);
  $('rstatus').className = 'status warn';
  $('rstatus').textContent += ' · Warning: HOOPS AI and the viewer number faces differently (' + why.join('; ') + '), colours may be misplaced';
}

// The upload picker has no file-type filter on purpose: a long `accept` list becomes a custom filter in the Windows
// file dialog, and opening that filter list crashed the app. The server checks the format instead; the supported
// formats are shown as a tooltip on the picker.
api('/api/formats').then((f) => { $('file').closest('label').title = 'Supported: ' + f.map((e) => '.' + e).join(' '); }).catch(() => {});

loadLibrary().catch((e) => status(e.message, true));
loadLibraries().catch((e) => status(e.message, true));


// ==== Demo 03: inspection plan transfer (v7 story, v2 workbench) on live HOOPS AI 1.2 regions =========================
// 1 Add targets (external) · 2 Find source parts: HAI shape search, parts with QIF carry a plan · 3 Find regions: HAI maps the
// source's regions onto the target; each QIF feature of the source is matched to the HAI region that holds it, by geometry
// (cylinder axis + diameter, plane + normal) · 4 Example use: the source's checks are proposed for the target's paired
// regions (v2 workbench: match & accept, size and tolerance with ISO 286 prediction, QIF 3 plan).
const VOCAB_URL = 'ontology/libraries/machining-nist.json'; // names regions by function (hole, slot, face...), not shown as an ontology
const EPISODES = {
  box: { name: 'Box family → STC 07', lib: 'box', target: 'nist_stc_07_asme1_ap242-e3.stp', source: 'box',
    note: 'The v7 story: the Box family (CRADA box, with its QIF) is the known part; NIST STC 07 is the new job.' },
  nist: { name: 'NIST test parts', lib: 'nist', target: 'nist_ctc_02_asme1_ap242-e2.stp', source: 'ftc_07',
    note: 'Any NIST CTC/FTC part as the new job; every NIST part has a QIF, so any similar part can pass on its plan.' },
};
const ST_COL = { matched: '#1e9e5a', review: '#d68a00', new: '#6b7a90' };
const escH = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fm = (n) => String(Math.round(Number(n) * 1000) / 1000);
function toast(t) { const e = $('toast'); e.textContent = t; e.style.opacity = 1; clearTimeout(toast.t); toast.t = setTimeout(() => (e.style.opacity = 0), 2600); }
const pill = (cls, t) => '<span class="pill ' + cls + '">' + escH(t) + '</span>';

const TECH = {
  1: { t: ['HE'], core: 'HOOPS Exchange reads the CAD file (any B-rep format); the HOOPS Converter makes the viewer model.', app: 'The app decides which parts are the new jobs.' },
  2: { t: ['HE', 'HAI'], core: 'SIGNAL v3 shape search finds the parts you already made that look like the new one.', app: 'Knows which of them have a QIF plan or results.' },
  3: { t: ['HE', 'HAI'], core: 'Region mapping pairs the regions of the known part with the new part’s; every region comes with surface facts (kind, axis, radius).', app: 'Matches each QIF feature of the known part to its HAI region, by geometry.' },
  4: { t: ['HAI', 'HVW'], core: 'Paired regions with sizes on both parts; HOOPS Visualize Web shows each pair on both parts.', app: 'The inspection plan: which checks carry over, sizes, tolerances (ISO 286), frequency, the QIF 3 plan.' },
};
const TH = { 1: 'app', 2: 'hoops', 3: 'hoops', 4: 'app' };
const STEPS = [['Add targets', 'External input · the new parts', 'e'], ['Find source parts', 'HAI does this · shape search, QIF check', 'h'],
  ['Find regions', 'HAI does this · region mapping + QIF link', 'h'], ['Example use', 'Application · reuse the inspection plan', 'a']];
const PIPE = [
  { t: 'New part', s: 'Geometry, PMI if present', cls: 'ext', on: [1], who: ['e', 'HE · input'] },
  { t: 'HAI shape search', s: 'Similar parts you already made', cls: 'hai', on: [2], who: ['h', 'HE + HAI Framework'] },
  { t: 'HAI region mapping', s: 'Paired regions + facts', cls: 'hai', on: [3], who: ['h', 'HE + HAI Framework'] },
  { t: 'Source QIF', s: 'Plan or results of the known part', cls: 'ext', on: [2, 3], who: ['e', 'APP content'] },
  { t: 'Inspection plan', s: 'Checks for the new part · QIF 3', cls: 'app', on: [4], who: ['a', 'APP · HVW view'] },
];
const strip = (n) => { const x = TECH[n]; return '<div class="strip"><div class="core"><span>' + x.t.map((k) => '<span class="tk ' + k + '">' + k + '</span>').join('')
  + '</span><span class="ow core">HAI Framework</span><span>' + x.core + '</span></div><div class="app"><span class="ow app">APP builds</span><span>' + x.app + '</span></div></div>'; };
document.querySelectorAll('.strip-slot').forEach((el) => (el.outerHTML = strip(+el.dataset.n)));

// ---- state ----
const qifCache = new Map(), unitCache = new Map();
async function qifOf(id) { if (!qifCache.has(id)) qifCache.set(id, api('/api/qif?id=' + encodeURIComponent(id)).catch((e) => { qifCache.delete(id); throw e; })); return qifCache.get(id); }
async function unitOf(id) { if (!unitCache.has(id)) unitCache.set(id, api('/api/unit?id=' + encodeURIComponent(id)).then((r) => r.unitMm).catch(() => null)); return unitCache.get(id); }
const done = (n) => [!!current, !!(currentHit && ONTO.srcQif && ONTO.srcQif.chars.length), !!(ONTO.ready && mapping && mapping.matched?.length), !!ONTO.wb][n - 1];
const lockOf = (n) => n > 1 && !done(n - 1);
function resetOntology() { ONTO.src = ONTO.tgt = null; ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; ONTO.xml = null; if (ONTO.step > 2) renderAll(); }
function onMappingChanged() { ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; ONTO.xml = null; renderNavAndSteps(); renderLegend(); loadModels(); }

// ---- step navigation ----
function go(n) {
  while (n > 1 && lockOf(n)) { toast('Finish step ' + (n - 1) + ' first.'); n--; }
  ONTO.step = n; $('insp').style.display = 'none';
  if (n === 4 && !ONTO.wb) buildWorkbench();
  renderAll();
}
function renderPipe() {
  $('pipe').innerHTML = PIPE.map((p, i) => (i ? '<div class="pa">→</div>' : '') + '<div class="pn ' + p.cls + ' ' + (p.on.includes(ONTO.step) ? 'on' : '')
    + '"><span class="who ' + p.who[0] + '">' + p.who[1] + '</span><b>' + p.t + '</b><span>' + p.s + '</span></div>').join('');
}
function renderSteps() {
  $('steps').innerHTML = '<button class="sfold" data-act="sfold" title="' + (stepsMini ? 'Show the step names' : 'Fold the step list') + '">' + (stepsMini ? '»' : '« Steps') + '</button>' + STEPS.map((s, i) => {
    const n = i + 1, lk = lockOf(n);
    return '<div data-th="' + TH[n] + '" class="st ' + (ONTO.step === n ? 'cur' : '') + ' ' + (done(n) ? 'done' : '') + ' ' + (lk ? 'lock' : '') + '" data-act="go" data-n="' + n + '">'
      + '<span class="n">' + (done(n) ? '✓' : n) + '</span><div><b>' + s[0] + '</b><span>' + TECH[n].t.map((k) => '<span class="tk ' + k + '">' + k + '</span>').join('')
      + '<span class="ow ' + (s[2] === 'a' ? 'app' : 'core') + '">' + (s[2] === 'a' ? 'APP' : s[2] === 'e' ? 'content: APP' : 'HAI Framework') + '</span></span><small>' + s[1] + '</small></div></div>';
  }).join('') + '<div class="ofoot"><img src="./brand/hoops-ai-logo-light.png" alt="HOOPS AI" class="brandlight">Search, regions and region pairs are live HOOPS AI 1.2 results. QIF features are matched to HAI regions by geometry. Inspection frequency (Ppk) is simulated, as in the v2 app.</div>';
}
function renderNav() {
  const n = ONTO.step, ok = done(n);
  $('nav').innerHTML = '<button class="btn sec" data-act="go" data-n="' + (n - 1) + '" ' + (n === 1 ? 'disabled' : '') + '>← Back</button>'
    + (n < 4 ? '<button class="btn" data-act="go" data-n="' + (n + 1) + '" ' + (ok ? '' : 'disabled title="Finish this step first"') + '>Next: ' + STEPS[n][0] + ' →</button>' : '');
}
function renderNavAndSteps() { renderSteps(); renderNav(); }
function renderAll() {
  document.body.dataset.theme = TH[ONTO.step];
  $('bdgTheme').textContent = TH[ONTO.step] === 'hoops' ? 'HOOPS side · HAI Framework' : 'APP side · built by the end app';
  document.querySelectorAll('section.stp').forEach((s) => (s.hidden = +s.dataset.step !== ONTO.step));
  $('status').hidden = ONTO.step > 2;
  document.querySelectorAll('[data-act=episode]').forEach((b) => b.classList.toggle('on', b.dataset.ep === ONTO.episode));
  renderPipe(); renderSteps(); renderPanel(); renderNav(); renderLegend(); renderDrawer(); paintBoth(null);
}
function renderPanel() {
  const n = ONTO.step;
  if (n === 2) renderQifCard();
  if (n === 3) renderQifMatch();
  if (n === 4) { const keep = $('panel').scrollTop; document.querySelector('section.stp[data-step="4"]').innerHTML = panel4(); $('panel').scrollTop = keep; }
  applyFolds();
}
// camera sync: on by default; each viewer sends its camera relative to its own part, the shell forwards it.
// "Align by part shape": both viewers express the camera in their part's own frame (longest side, middle side, normal),
// so parts modelled in different file orientations still line up. "Axis triad": the HVW triad of each part's file axes.
// camera link (camlink.js): Sync keeps the difference between the two views as you set it; Copy view sets one part's
// view on the other once; Align by chooses the frame each camera is expressed in (HAI pairs, part shape, file axes)
const CAM = createCamLink({ $, tell, frames, mapping: () => mapping });
const camOpts = () => ({ on: $('syncCam').checked, align: $('alignCam').value !== 'file' });
async function resync() { await CAM.realign(); }
async function syncViewer(k) { await CAM.viewerReady(k); }
$('syncCam').addEventListener('change', () => CAM.syncToggled());
$('alignCam').addEventListener('change', () => CAM.realign());
$('copyL').addEventListener('click', () => CAM.copy('tview'));
$('copyR').addEventListener('click', () => CAM.copy('sview'));
$('triad').addEventListener('change', () => Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'triad', on: $('triad').checked }))));
// collapsible cards and the foldable step list (as Demo 02)
const FOLDED = new Set();
const cardKey = (c) => (c.closest('section.stp')?.dataset.step || '') + '|' + (c.querySelector(':scope > h3')?.textContent || '').replace(/\d+/g, '#').trim();
function applyFolds() { document.querySelectorAll('#panel .card').forEach((c) => { if (c.querySelector(':scope > h3')) c.classList.toggle('folded', FOLDED.has(cardKey(c))); }); }
document.addEventListener('click', (e) => {
  const h = e.target.closest('#panel .card > h3'); if (!h) return;
  const c = h.parentElement, k = cardKey(c);
  if (FOLDED.has(k)) FOLDED.delete(k); else FOLDED.add(k);
  c.classList.toggle('folded', FOLDED.has(k));
});
let stepsMini = false, stepsWidth = null;
function toggleSteps() {
  const main = document.querySelector('main');
  stepsMini = !stepsMini;
  if (stepsMini) { stepsWidth = main.style.getPropertyValue('--sw'); main.style.setProperty('--sw', '54px'); }
  else if (stepsWidth) main.style.setProperty('--sw', stepsWidth); else main.style.removeProperty('--sw');
  document.body.classList.toggle('stepsmini', stepsMini);
  renderSteps();
}

// ---- step 2: the source part's QIF ----
async function onSourceChanged() { // called when a similar part is chosen
  ONTO.srcQif = null; ONTO.srcQifErr = null; renderQifCard(); renderNavAndSteps();
  if (!currentHit) return;
  const id = currentHit.id;
  try { const q = await qifOf(id); if (currentHit?.id === id) ONTO.srcQif = q; }
  catch (e) { if (currentHit?.id === id) ONTO.srcQifErr = e.message; }
  renderQifCard(); renderNavAndSteps();
}
const typeCounts = (chars) => { const c = {}; chars.forEach((x) => (c[x.type] = (c[x.type] || 0) + 1)); return Object.entries(c).sort((a, b) => b[1] - a[1]); };
function renderQifCard() {
  const el = $('qifcard'); if (!el) return;
  if (!currentHit) { el.innerHTML = '<h3>Source QIF</h3><div class="note">Pick a similar part to see whether it carries an inspection plan.</div>'; return; }
  const q = ONTO.srcQif;
  el.innerHTML = '<h3>Source QIF · ' + escH(currentHit.name) + '</h3>' + (ONTO.srcQifErr ? '<div class="errbox">' + escH(ONTO.srcQifErr) + '</div>'
    : !q ? '<div class="note">Looking for the QIF…</div>'
    : !q.file ? '<div class="warnbox">No QIF found for this part: it has no inspection plan to pass on. Pick a part marked <b>QIF</b>.</div>'
    : '<div class="small"><code>' + escH(q.file) + '</code> · ' + escH(q.unitName) + '</div><div class="row wrap" style="margin-top:6px">'
      + '<span class="cc new">' + q.chars.length + ' characteristics</span><span class="cc">' + q.features.length + ' features</span>'
      + typeCounts(q.chars).map(([k, v]) => '<span class="cc">' + v + ' ' + escH(k) + '</span>').join('') + '</div>');
}

// ---- step 3: regions of both parts, and the QIF features on the source's regions ----
let VOCAB = null;
async function factsModel(id, body) {
  const key = id + '#' + body;
  if (!ONTO.models.has(key)) ONTO.models.set(key, api('/api/facts?id=' + encodeURIComponent(id) + '&body=' + body).then((f) => O.prepare(f))
    .catch((e) => { ONTO.models.delete(key); throw e; }));
  return ONTO.models.get(key);
}
const v3 = { dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len: (a) => Math.hypot(a[0], a[1], a[2]) };
const unit = (a) => { const l = v3.len(a) || 1; return a.map((x) => x / l); };
// each QIF feature -> the source regions whose faces carry it (geometry in model units; the QIF may be in another unit)
// A QIF may be authored in another orientation than the CAD file it belongs to (NIST FTC 09: the QIF's X is the STEP's Z).
// The 24 axis-aligned rotations are tried, the file's own frame first; the one that places the most features is kept.
const ROTS = (() => { const out = []; const P = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of P) for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (p[i] === j ? [sx, sy, sz][i] : 0)));
    const det = R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) - R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) + R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0]);
    if (det > 0) out.push(R);
  } return out; })();
function attachQif(model, qif, partUnitMm) {
  if (qif.source === 'pmi') return attachByFaces(model, qif);
  const rot = (R, v) => (v ? R.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) : v);
  const turned = (R) => ({ ...qif, features: qif.features.map((f) => (f.geo ? { ...f, geo: { ...f.geo, point: rot(R, f.geo.point), dir: rot(R, f.geo.dir), normal: rot(R, f.geo.normal) } } : f)) });
  let best = null;
  for (const R of ROTS) {
    const st = attachQifIn(model, turned(R), partUnitMm);
    if (!best || st.featsOn > best.st.featsOn) best = { R, st };
    if (R === ROTS[0] && st.featsOn >= 0.6 * st.feats) break; // the file's own frame fits: keep it
  }
  const st = attachQifIn(model, turned(best.R), partUnitMm);
  st.turned = best.R !== ROTS[0];
  return st;
}
// PMI read by HOOPS Exchange names the faces it applies to (the face numbering HOOPS AI uses): no geometry matching needed
function attachByFaces(model, qif) {
  model.reg.regions.forEach((r) => { r.qif = { feats: [], chars: [] }; });
  const fRegions = new Map();
  for (const f of qif.features) {
    const rs = [...new Set((f.faces || []).map((x) => model.f2r.get(x)).filter(Boolean))];
    fRegions.set(f.id, rs); for (const r of rs) r.qif.feats.push(f);
  }
  let charsOn = 0;
  for (const c of qif.chars) { const rs = new Set(c.featIds.flatMap((id) => fRegions.get(id) || [])); if (rs.size) charsOn++; for (const r of rs) r.qif.chars.push(c); }
  return { featsOn: [...fRegions.values()].filter((x) => x.length).length, feats: qif.features.length, charsOn, chars: qif.chars.length,
    regions: model.reg.regions.filter((r) => r.qif.chars.length).length, byFaces: true };
}
function attachQifIn(model, qif, partUnitMm) {
  const k = qif.unitMm / (partUnitMm || qif.unitMm), b = model.reg.parts[0].bbox || [0, 0, 0, 1, 1, 1];
  const diag = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1, tol = 2e-3 * diag + 1e-3;
  model.reg.regions.forEach((r) => { r.qif = { feats: [], chars: [] }; });
  const fRegions = new Map();
  for (const f of qif.features) {
    const g = f.geo; if (!g || !g.point) continue;
    const P = g.point.map((x) => x * k), hits = new Set();
    for (const r of model.reg.regions) for (const s of r.facts.surfaces || []) {
      if (!s.axis || !s.point) continue;
      if (g.kind === 'axis' && s.kind === 'cylinder' && g.dir) {
        const D = unit(g.dir); if (Math.abs(v3.dot(D, s.axis)) < 0.999) continue;
        const w = v3.sub(s.point, P), t = v3.dot(w, D), dist = v3.len(w.map((x, i) => x - t * D[i]));
        if (dist > tol) continue;
        if (g.diameter && s.radius && Math.abs(2 * s.radius - g.diameter * k) > Math.max(0.02 * g.diameter * k, tol)) continue;
        hits.add(r);
      } else if (g.kind === 'plane' && s.kind === 'plane' && g.normal) {
        const N = unit(g.normal); if (Math.abs(v3.dot(N, s.axis)) < 0.999) continue;
        if (Math.abs(v3.dot(v3.sub(s.point, P), N)) > tol) continue;
        const bb = r.facts.bbox; if (bb && [0, 1, 2].some((i) => P[i] < bb[i] - tol * 5 || P[i] > bb[i + 3] + tol * 5)) continue;
        hits.add(r);
      }
    }
    fRegions.set(f.id, [...hits]);
    for (const r of hits) r.qif.feats.push(f);
  }
  let charsOn = 0;
  for (const c of qif.chars) {
    const rs = new Set(c.featIds.flatMap((id) => fRegions.get(id) || []));
    if (rs.size) charsOn++;
    for (const r of rs) r.qif.chars.push(c);
  }
  const featsOn = [...fRegions.values()].filter((x) => x.length).length;
  return { featsOn, feats: qif.features.filter((f) => f.geo).length, charsOn, chars: qif.chars.length, regions: model.reg.regions.filter((r) => r.qif.chars.length).length };
}
async function loadModels() {
  if (!mapping || !currentHit) return;
  const key = mapping.key; ONTO.ready = false; ONTO.modelErr = null; renderQifMatch();
  try {
    if (!VOCAB) VOCAB = await api(VOCAB_URL);
    const [sm, tm, q, tu, tq] = await Promise.all([factsModel(mapping.src, mapping.bodies[0]), factsModel(mapping.tgt, mapping.bodies[1]), qifOf(mapping.src), unitOf(mapping.tgt),
      qifOf(mapping.tgt).catch(() => null)]); // the new part's own PMI (its QIF), when the file has one
    if (!mapping || mapping.key !== key) return;
    O.applyVocabulary(sm, VOCAB); O.applyVocabulary(tm, VOCAB);
    ONTO.src = sm; ONTO.tgt = tm; ONTO.tgtUnitMm = tu || 1; ONTO.tgtUnitKnown = !!tu; ONTO.srcUnitMm = q.partUnitMm || q.unitMm || 1;
    ONTO.qifStats = q.file ? attachQif(sm, q, q.partUnitMm) : null;
    ONTO.tgtQif = tq && tq.file ? tq : null;
    ONTO.tgtQifStats = ONTO.tgtQif ? attachQif(tm, tq, tq.partUnitMm) : null;
    ONTO.ready = true;
  } catch (e) { ONTO.modelErr = e.message; }
  renderQifMatch(); renderNavAndSteps(); renderRegions();
}
const fname = (m, r) => { const c = O.primary(m, r); return c ? (VOCAB?.concepts?.[c]?.label || c) : O.haiName(r); };
const regsOf = (m, faces) => (m ? O.regionsOfFaces(m, faces) : []);
// The two names come from the vocabulary, read on each part on its own; the pair comes from HOOPS AI. When they disagree on a
// pair HAI scores well, the vocabulary is the weak part: say so instead of implying the knowledge does not fit.
function namesDiffer(p, sr, tr) {
  if (!sr || !tr || O.primary(ONTO.src, sr) === O.primary(ONTO.tgt, tr)) return '';
  return ' <span class="namediff" title="HOOPS AI pairs these regions (score ' + p.score.toFixed(2) + '); the vocabulary names them differently on each part. Trust the pair; the names are the app\'s reading.">names differ</span>';
}
function ontRow(p) { // under each pair in the step 3 list: what the two regions are, and how many QIF checks the source side carries
  if (!ONTO.ready || !ONTO.src || !ONTO.tgt) return null;
  const sr = regsOf(ONTO.src, p.source.faces), tr = regsOf(ONTO.tgt, p.target.faces);
  const n = new Set(sr.flatMap((r) => r.qif?.chars || []).map((c) => c.id)).size;
  const div = document.createElement('div'); div.className = 'cline';
  div.innerHTML = '<span class="concept" style="background:#4b5d78">' + escH(sr[0] ? fname(ONTO.src, sr[0]) : '–') + '</span><span class="arrow">→</span><span class="concept" style="background:#256195">'
    + escH(tr[0] ? fname(ONTO.tgt, tr[0]) : '–') + '</span>' + namesDiffer(p, sr[0], tr[0]) + (n ? ' <span class="st2 pass">' + n + ' QIF check' + (n > 1 ? 's' : '') + '</span>' : ' <span class="mut small">no QIF check</span>');
  return div;
}
function renderQifMatch() {
  const el = $('qifmatch'); if (!el) return;
  if (!mapping) { el.innerHTML = '<h3>QIF on the source’s regions</h3><div class="note">Map the regions first.</div>'; return; }
  if (ONTO.modelErr) { el.innerHTML = '<h3>QIF on the source’s regions</h3><div class="errbox">' + escH(ONTO.modelErr) + '</div>'; return; }
  if (!ONTO.ready) { el.innerHTML = '<h3>QIF on the source’s regions</h3><div class="note">HAI is listing the regions of both parts (once per part) and the QIF features are being placed…</div>'; return; }
  const s = ONTO.qifStats;
  if (!s) { el.innerHTML = '<h3>QIF on the source’s regions</h3><div class="warnbox">The source has no QIF: there is nothing to pass on.</div>'; return; }
  const withChecks = (mapping.matched || []).filter((p) => regsOf(ONTO.src, p.source.faces).some((r) => r.qif?.chars.length)).length;
  el.innerHTML = '<h3>QIF on the source’s regions</h3><div class="stats3"><div><b>' + s.featsOn + '/' + s.feats + '</b><span>QIF features placed on HAI regions</span></div><div><b>' + s.charsOn + '/' + s.chars + '</b><span>checks placed</span></div><div><b>' + withChecks + '/' + (mapping.matched || []).length + '</b><span>pairs carry checks</span></div></div>'
    + '<div class="note" style="margin-top:6px">Each QIF feature is placed on the source region whose cylinder axis and diameter, or plane and normal, it shares. Pairs then carry those checks onto the new part (step 4).'
    + (ONTO.tgtQifStats ? ' The new part has its own PMI: ' + ONTO.tgtQifStats.charsOn + ' of its ' + ONTO.tgtQifStats.chars + ' characteristics sit on its HAI regions (' + escH(ONTO.tgtQif.file) + (ONTO.tgtQifStats.turned ? ', its QIF turned onto the CAD file’s axes' : '') + (ONTO.tgtQifStats.byFaces ? '; no QIF file, so HOOPS Exchange read the semantic PMI from the CAD file, with the faces it applies to' : '') + '); they set the nominal and tolerance of the matching checks.'
      : ' The new part has no PMI (no QIF found): sizes come from its geometry, tolerances from the known part.')
    + (ONTO.srcUnitMm !== 1 || ONTO.tgtUnitMm !== 1 ? ' Units: source ' + (ONTO.srcUnitMm === 25.4 ? 'inch' : ONTO.srcUnitMm + ' mm') + ', target ' + (ONTO.tgtUnitMm === 25.4 ? 'inch' : ONTO.tgtUnitMm + ' mm') + '; sizes in the plan are in mm.' : '') + '</div>';
}

// ---- step 4: the workbench (v2) on HAI pairs ----
const SIZE_TYPES = new Set(['Diameter', 'Length', 'Width', 'DistanceBetween', 'Radius', 'Depth']);
const GDT_DEF = { Flatness: [0.05, []], Perpendicularity: [0.1, ['A']], Position: [0.1, ['A', 'B']], SurfaceProfile: [0.2, ['A']], Parallelism: [0.1, ['A']] };
const GD = { Flatness: '⏥', Perpendicularity: '⟂', Position: '⌖', SurfaceProfile: '⌓', LineProfile: '⌒', Parallelism: '∥', Circularity: '○', Straightness: '—', Concentricity: '◎', CircularRunout: '↗', TotalRunout: '⌰', Angularity: '∠' };
const FLAG = { size: 'size differs', nominal: 'confirm nominal', new: 'new check', unit: 'unit unknown', pmionly: 'from PMI only' };
const h32 = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const ppk = (seed) => ({ ppk: 1.2 + (h32(seed) % 100) / 100, fails: h32(seed + 'f') % 5 === 0 ? 1 : 0 });
function kindOf(m, r) { // QIF feature kind for the plan, from the region's shape and concept
  if (!r) return 'plane';
  const c = r.concepts || [];
  if (c.includes('CounterboredHole')) return 'cbore';
  if (c.includes('Slot') || c.includes('Window') || c.includes('Pocket')) return 'slot';
  if (/concave/.test(r.shape) || /Cone \+ cylinder|stepped/.test(r.shape)) return 'hole';
  if (/convex/.test(r.shape)) return 'boss';
  return /Flat/.test(r.shape) ? 'plane' : 'cavity';
}
const diaMm = (r, uMm) => (r && r.params?.diameter && /Cylinder|Cone|stepped/.test(r.shape) ? Math.round(r.params.diameter * uMm * 1000) / 1000 : null);
function dimsOf(m, r, uMm) {
  if (!r) return '';
  const d = diaMm(r, uMm), f = r.faces.length;
  return (d ? 'Ø' + fm(d) + ' mm · ' : '') + f + ' face' + (f > 1 ? 's' : '') + (r.params?.depth ? ' · depth ' + fm(r.params.depth * uMm) + ' mm' : '');
}
function buildWorkbench() {
  if (!ONTO.ready || !mapping) return;
  const S = ONTO.src, T = ONTO.tgt, k = ONTO.srcQif?.unitMm || 1, tU = ONTO.tgtUnitMm, sU = ONTO.srcUnitMm;
  const rows = [], props = [];
  const srcWithChecks = S.reg.regions.filter((r) => r.qif?.chars.length);
  const addRow = (label, p, tFaces, sFaces, score) => {
    const tr = regsOf(T, tFaces)[0] || null, srs = sFaces ? regsOf(S, sFaces).filter((r) => r.qif?.chars.length) : [];
    const row = { id: label, pair: p, t: tr, tName: tr ? fname(T, tr) : 'region', tDims: dimsOf(T, tr, tU), tSize: diaMm(tr, tU), kind: kindOf(T, tr), count: 1, score,
      src: srs[0] || null, srcRegs: srs, alts: [], status: 'new' };
    // other source regions with checks of the same kind, nearest size first (the "use a different source region" list)
    row.alts = srcWithChecks.filter((r) => kindOf(S, r) === row.kind).map((r) => ({ r, d: row.tSize && diaMm(r, sU) ? Math.abs(Math.log(row.tSize / diaMm(r, sU))) : 1 })).sort((a, b) => a.d - b.d).slice(0, 6).map((x) => x.r);
    row.status = srs.length ? (score >= 0.7 ? 'matched' : 'review') : 'new';
    rows.push(row);
  };
  (mapping.matched || []).forEach((p) => addRow(p.label, p, p.target.faces, p.source.faces, p.score));
  (mapping.bulk?.added || []).forEach((a, i) => addRow('A' + (i + 1), null, a.faces, null, 0));
  ONTO.wb = { rows, props, accepted: {}, overrides: {}, tab: 'map' };
  rows.forEach(makeProposals);
  ONTO.sel = rows.find((r) => r.status !== 'new')?.id || rows[0]?.id || null;
}
function makeProposals(row) {
  makeProposalsFromSource(row);
  applyTargetPmi(row);
}
// The new part's own PMI (from its QIF, placed on its HAI regions as for the source): where it specifies a check the plan
// proposes, its nominal and tolerance are the design intent and replace the transferred or predicted values (the known
// part still gives the method, frequency and history). PMI checks the known part has no counterpart for are added, flagged.
function applyTargetPmi(row) {
  const W = ONTO.wb, T = ONTO.tgtQif; if (!T || !row.t?.qif?.chars.length) return;
  const k = T.unitMm || 1, mm = (v) => (v == null ? null : Math.round(v * k * 10000) / 10000);
  const chars = [...new Map(row.t.qif.chars.map((c) => [c.id, c])).values()], used = new Set();
  const spec = (c) => (SIZE_TYPES.has(c.type) && c.zone == null ? { nominal: mm(c.nominal), plus: mm(c.plus ?? 0), minus: mm(c.minus ?? 0), zone: null, drf: [] }
    : { nominal: null, plus: null, minus: null, zone: c.zone != null ? mm(c.zone) : (GDT_DEF[c.type]?.[0] ?? 0.1), drf: c.drf?.length ? c.drf : (GDT_DEF[c.type]?.[1] || []) });
  for (const p of W.props.filter((x) => x.region === row.id)) {
    const c = chars.find((x) => !used.has(x.id) && x.type === p.type); if (!c) continue;
    used.add(c.id);
    const v = spec(c), was = propSpec(p);
    Object.assign(p, v, { fromPmi: true, pmiChar: (c.designator ? c.designator + ' · ' : '') + c.type, wasSpec: p.origin === 'transferred' ? was : null, manual: false, pred: null,
      flags: (p.flags || []).filter((f) => !['size', 'nominal', 'unit', 'new'].includes(f)),
      basis: 'Spec from the new part’s PMI' + (p.origin === 'transferred' ? ' · method and frequency from ' + (p.srcName || 'the known part') + ' · ' + p.basis.replace(/^From [^·]+· /, '').replace(/ · (size differs|nominal copied)[^·]*$/, '') : ' · no inspection history on the known part') });
  }
  let n = W.props.filter((x) => x.region === row.id).length;
  for (const c of chars.filter((x) => !used.has(x.id))) {
    W.props.push({ id: row.id + '.' + (++n), region: row.id, regionName: row.tName, type: c.type, feature: (c.designator ? c.designator + ' · ' : '') + c.type, ...spec(c),
      freq: 'every part', flags: ['pmionly'], origin: 'pmi', fromPmi: true, pmiChar: (c.designator ? c.designator + ' · ' : '') + c.type, src: null, srcName: null, srcVals: null, pred: null,
      basis: 'From the new part’s PMI · the known part has no such check here: no inspection history, every part until proven' });
  }
}
function makeProposalsFromSource(row) {
  const W = ONTO.wb, S = ONTO.src, k = ONTO.srcQif?.unitMm || 1, sU = ONTO.srcUnitMm;
  W.props = W.props.filter((p) => p.region !== row.id);
  const ov = W.overrides[row.id];
  const srcRegs = ov === null ? [] : ov ? [ov] : row.srcRegs;
  row.status = srcRegs.length ? (ov ? 'review' : row.score >= 0.7 ? 'matched' : 'review') : 'new';
  let n = 0; const id = () => row.id + '.' + (++n);
  const chars = [...new Map(srcRegs.flatMap((r) => r.qif.chars).map((c) => [c.id, c])).values()];
  if (chars.length) {
    const sr = srcRegs[0], cap = ppk(currentHit?.id + sr.id), freq = cap.ppk >= 1.67 && !cap.fails ? '1 in 5 parts' : 'every part';
    const capS = 'Ppk ' + cap.ppk.toFixed(2) + ', ' + cap.fails + ' failure' + (cap.fails === 1 ? '' : 's') + ' (simulated)';
    for (const c of chars) {
      const common = { id: id(), region: row.id, regionName: row.tName, type: c.type, feature: (c.designator ? c.designator + ' · ' : '') + c.type, freq, origin: 'transferred',
        src: currentHit?.id, srcName: currentHit?.name, srcRegion: sr.id, srcRegionName: fname(S, sr) };
      const mm = (v) => (v == null ? null : Math.round(v * k * 10000) / 10000);
      if (SIZE_TYPES.has(c.type) && c.zone == null) {
        const srcNom = mm(c.nominal), srcPlus = mm(c.plus ?? 0.05 / k), srcMinus = mm(c.minus ?? -0.05 / k);
        const isDia = c.type === 'Diameter' && row.tSize != null;
        const nominal = isDia ? row.tSize : srcNom;
        const differs = isDia && srcNom != null && Math.abs(row.tSize - srcNom) > 1e-3;
        const pred = differs ? predictTolerance({ srcNominal: srcNom, srcPlus, srcMinus, nominal }) : null;
        const flags = differs ? ['size'] : isDia ? [] : ['nominal'];
        if (!ONTO.tgtUnitKnown && isDia) flags.push('unit');
        W.props.push({ ...common, nominal, plus: pred ? pred.plus : srcPlus, minus: pred ? pred.minus : srcMinus, zone: null, drf: [], flags,
          srcVals: { nominal: srcNom, plus: srcPlus, minus: srcMinus }, pred: pred && { grade: pred.grade, note: pred.note, plus: pred.plus, minus: pred.minus, nominal },
          basis: 'From ' + (currentHit?.name || 'source') + ' · ' + fname(S, sr) + ' · ' + capS + (differs ? ' · size differs: confirm Ø and tolerance' : isDia ? '' : ' · nominal copied from the source: confirm for the new part') });
      } else {
        const g = GDT_DEF[c.type], zone = c.zone != null ? mm(c.zone) : g ? g[0] : 0.1, drf = c.drf?.length ? c.drf : g ? g[1] : [];
        W.props.push({ ...common, nominal: null, plus: null, minus: null, zone, drf, flags: [], srcVals: null, pred: null, basis: 'From ' + (currentHit?.name || 'source') + ' · ' + fname(S, sr) + ' · ' + capS });
      }
    }
  } else {
    const hole = row.kind === 'hole' || row.kind === 'cbore';
    W.props.push({ id: id(), region: row.id, regionName: row.tName, type: hole ? 'Diameter' : 'Flatness', feature: row.tName, nominal: hole ? row.tSize : null, plus: hole ? 0.1 : null,
      minus: hole ? -0.1 : null, zone: hole ? null : 0.1, drf: [], freq: 'every part', flags: ['new'], origin: 'suggested', src: null, srcName: null, srcVals: null, pred: null,
      basis: 'No source region with QIF checks: generic suggestion, review before use' });
  }
}
const accepted = (p) => !!ONTO.wb?.accepted[p.id];
const pending = (p) => (p.flags || []).length > 0 && !accepted(p);
const tolTxt = (a, b) => (a != null && b != null && Math.abs(a + b) < 1e-9 ? '±' + fm(a) : '+' + fm(a ?? 0) + ' / ' + fm(b ?? 0));
const propSpec = (p) => (p.zone != null ? (GD[p.type] || '') + ' ' + (p.type === 'Position' ? 'Ø' : '') + fm(p.zone) + ' ' + (p.drf || []).join(' | ')
  : (/diam/i.test(p.type) ? 'Ø' : '') + (p.nominal != null ? fm(p.nominal) : '–') + ' ' + tolTxt(p.plus, p.minus));
const PSTAT = { matched: pill('pass', 'Matched'), review: pill('warn', 'Review'), new: pill('mute', 'New') };
function pnote(p) {
  if (p.fromPmi) return '<span class="predtag">PMI</span> ' + escH(p.pmiChar || p.type) + ' on the new part' + (p.wasSpec ? ' · the known part’s plan had ' + escH(p.wasSpec) : '') + '.';
  const s = p.srcVals; if (!s) return '';
  if (p.type !== 'Diameter') return 'Nominal copied from the source. Set the new part’s value if it differs.';
  if (Math.abs((p.nominal ?? 0) - (s.nominal ?? 0)) < 1e-6) return 'Same diameter as the source: tolerance ' + tolTxt(s.plus, s.minus) + ' copied.';
  if (p.manual) return 'Tolerance edited by you. <a href="#" data-act="predreset" data-pid="' + escH(p.id) + '">Reset to prediction</a>';
  return '<span class="predtag">✦ predicted</span> ' + escH(p.pred?.note || '') + ' Ø' + fm(s.nominal) + ' ' + tolTxt(s.plus, s.minus) + ' → Ø' + fm(p.nominal) + ' <b>' + tolTxt(p.plus, p.minus) + '</b>';
}
function pcard(p) {
  const acc = accepted(p), sized = p.zone == null, s = p.srcVals;
  const head = acc ? pill('pass', 'Accepted') : pending(p) ? pill('warn', p.flags.map((f) => FLAG[f] || f).join(', ')) : pill('mute', 'Ready');
  const inp = (k, v) => '<input type="number" step="0.001" class="num" data-edit="' + k + '" data-pid="' + escH(p.id) + '" value="' + (v ?? '') + '">';
  const body = sized ? '<div class="tolgrid"><i></i><b>Nominal</b><b>+ tol</b><b>− tol</b>' + (s ? '<span class="mut">Source</span><span>' + (s.nominal != null ? fm(s.nominal) : '–') + '</span><span>+' + fm(s.plus) + '</span><span>' + fm(s.minus) + '</span>' : '')
      + '<span>New part</span>' + inp('nominal', p.nominal) + inp('plus', p.plus) + inp('minus', p.minus) + '</div><div class="pnote" data-pnote="' + escH(p.id) + '">' + pnote(p) + '</div>'
    : '<div class="pspec">' + escH(propSpec(p)) + '</div>';
  const foot = acc ? pill('pass', p.freq) + ' <button class="btn sm sec" data-act="reject" data-pid="' + escH(p.id) + '">Undo</button>'
    : '<button class="btn sm" data-act="acceptone" data-pid="' + escH(p.id) + '">' + ((p.flags || []).length ? 'Accept with these values' : 'Accept') + '</button>';
  return '<div class="pcard' + (acc ? ' acc' : pending(p) ? ' pend' : '') + '" data-pcard="' + escH(p.id) + '"><div class="ph"><div><b>' + escH(p.type) + '</b> · ' + escH(p.feature || p.regionName) + '</div>' + head + '</div>' + body + '<div class="pbasis">' + escH(p.basis) + '</div><div class="pfoot">' + foot + '</div></div>';
}
function panel4() {
  if (!ONTO.wb) return '<h2>4 · Example use: reuse the inspection plan</h2>' + strip(4) + '<div class="note">Finish step 3 first.</div>';
  const W = ONTO.wb, rows = W.rows;
  const state = (rid) => { const ps = W.props.filter((p) => p.region === rid), a = ps.filter(accepted).length; return ps.length && a === ps.length ? 'done' : a ? 'part' : 'open'; };
  const doneN = rows.filter((r) => state(r.id) === 'done').length, cnt = (s) => rows.filter((r) => r.status === s).length;
  let h = '<h2>4 · Example use: reuse the inspection plan</h2>' + strip(4)
    + '<div class="how"><b>An example of how it could be used.</b> The known part’s QIF checks sit on its HAI regions (step 3). Each HAI pair proposes them for the new part: sizes follow the new part, tolerances keep the source’s ISO 286 grade. You accept, edit or drop them, then export a QIF 3 plan. The workbench is under the two views.</div>'
    + '<div class="card"><h3>Plan progress</h3><div class="prog"><div class="pbar"><i style="width:' + (rows.length ? Math.round((100 * doneN) / rows.length) : 0) + '%"></i></div><b>' + doneN + ' of ' + rows.length + '</b> regions accepted</div>'
    + '<div class="stats3"><div><b class="c-pass">' + cnt('matched') + '</b><span>matched</span></div><div><b class="c-warn">' + cnt('review') + '</b><span>to review</span></div><div><b>' + cnt('new') + '</b><span>new</span></div></div>'
    + '<div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="acceptclean">Accept all clean checks</button><button class="btn sm sec" data-act="xml">Preview QIF plan</button><button class="btn sm sec" data-act="resetwb">Reset decisions</button></div></div>';
  const r = rows.find((x) => x.id === ONTO.sel);
  if (r) {
    const ov = W.overrides[r.id], sr = ov === null ? null : ov || r.src;
    h += '<div class="card"><h3>Compare · ' + escH(r.id) + ' ' + escH(r.tName) + '</h3>';
    if (sr) {
      const sd = diaMm(sr, ONTO.srcUnitMm);
      const fit = (a, b) => (a === b ? '<td class="c-pass">✓</td>' : '<td class="c-warn">≠</td>');
      h += '<table class="cmpt"><tr><th></th><th>New part ' + escH(r.id) + '</th><th>Source ' + escH('S·' + sr.id) + '</th><th></th></tr>'
        + '<tr><td class="mut">Function</td><td>' + escH(r.tName) + '</td><td>' + escH(fname(ONTO.src, sr)) + '</td>' + fit(r.tName, fname(ONTO.src, sr)) + '</tr>'
        + '<tr><td class="mut">Size</td><td>' + (r.tSize != null ? 'Ø' + fm(r.tSize) : '–') + '</td><td>' + (sd != null ? 'Ø' + fm(sd) : '–') + '</td>' + fit(r.tSize, sd) + '</tr>'
        + '<tr><td class="mut">Surfaces</td><td>' + escH(r.t ? O.haiName(r.t) : '–') + '</td><td>' + escH(O.haiName(sr)) + '</td><td></td></tr></table>'
        + '<div class="score">' + (r.pair ? 'HOOPS AI region score <b>' + r.score.toFixed(3) + '</b> ' : '') + PSTAT[r.status] + ' <span class="mut">' + (ov ? '(your choice) ' : '') + escH(currentHit?.name || '') + '</span></div>';
    } else h += '<div class="note">No source region with QIF checks for this region. A generic check is suggested; review it before accepting.</div>';
    const list = W.props.filter((p) => p.region === r.id);
    h += '</div><div class="eyebrow">' + list.length + ' proposed check' + (list.length === 1 ? '' : 's') + '</div>' + (list.map(pcard).join('') || '<div class="note">None.</div>');
  }
  return h;
}
// the drawer under the two viewers (step 4): Region mapping | Proposed checks | QIF plan
function renderDrawer() {
  const d = $('drawer');
  if (ONTO.step !== 4 || !ONTO.wb) { d.hidden = true; return; }
  d.hidden = false;
  const W = ONTO.wb, sc = d.querySelector('.dbody')?.scrollTop || 0;
  const tabs = [['map', 'Region mapping'], ['checks', 'Proposed checks'], ['xml', 'QIF plan']].map(([k, l]) => '<button class="dtab' + (W.tab === k ? ' on' : '') + '" data-act="dtab" data-tab="' + k + '">' + l + '</button>').join('');
  const nA = W.props.filter(accepted).length;
  let body = '';
  if (W.tab === 'map') body = workbench();
  else if (W.tab === 'checks') body = tbl(['ID', 'Region', 'Check', 'Spec', 'Frequency', 'Status', 'Basis'], W.props.map((p) => '<tr data-act="selrow" data-id="' + escH(p.region) + '"><td>' + p.id + '</td><td>' + escH(p.region) + ' ' + escH(p.regionName) + '</td><td>' + escH(p.type) + ' · ' + escH(p.feature) + '</td><td class="spec">' + escH(propSpec(p)) + '</td><td>' + escH(p.freq) + '</td><td>' + (accepted(p) ? pill('pass', 'Accepted') : pending(p) ? pill('warn', p.flags.map((f) => FLAG[f] || f).join(', ')) : pill('mute', 'Ready')) + '</td><td class="mut">' + escH(p.basis) + '</td></tr>').join(''));
  else body = planView();
  d.innerHTML = '<div class="dhead"><b>Match &amp; accept</b><div class="dtabs">' + tabs + '</div><div class="dright"><span class="mut">' + nA + ' of ' + W.props.length + ' checks accepted</span><button class="btn sm" data-act="acceptclean">Accept all clean</button><button class="btn sm sec" data-act="xml">QIF plan ▸</button><button class="btn sm sec" data-act="dsize" title="Taller / shorter">⇕</button></div></div><div class="dbody">' + body + '</div>';
  d.querySelector('.dbody').scrollTop = sc;
}
const tbl = (head, rows) => '<table class="tbl"><tr>' + head.map((x) => '<th>' + x + '</th>').join('') + '</tr>' + rows + '</table>';
function workbench() {
  const W = ONTO.wb;
  return tbl(['', 'New part region', '', 'Source region (HAI pair)', 'Score', 'Checks', 'Decision'], W.rows.map((r) => {
    const props = W.props.filter((p) => p.region === r.id), acc = props.filter(accepted).length, pend = props.filter(pending).length, all = props.length && acc === props.length;
    const ov = W.overrides[r.id], sr = ov === null ? null : ov || r.src;
    const opts = (r.src ? [r.src] : []).concat(r.alts.filter((x) => x !== r.src)).map((x) => '<option value="' + x.id + '"' + (sr === x ? ' selected' : '') + '>' + escH('S·' + x.id + ' ' + fname(ONTO.src, x) + ' · ' + x.qif.chars.length + ' checks' + (x === r.src ? ' (HAI pair)' : '')) + '</option>').join('')
      + '<option value="none"' + (sr ? '' : ' selected') + '>No source: suggest a new check</option>';
    const color = r.pair ? r.pair.color : '#8a96a8';
    const decision = all ? pill('pass', '✓ Accepted') + ' <button class="link" data-act="undo" data-id="' + escH(r.id) + '">Undo</button>'
      : !props.length ? '<span class="mut">no checks</span>' : pend ? '<button class="btn sm sec" data-act="selrow" data-id="' + escH(r.id) + '">Review ' + pend + ' ▸</button>' + (acc ? ' <span class="mut">' + acc + '/' + props.length + '</span>' : '')
      : '<button class="btn sm" data-act="acceptregion" data-id="' + escH(r.id) + '">Accept ' + props.length + '</button>';
    return '<tr data-act="selrow" data-id="' + escH(r.id) + '" class="' + (ONTO.sel === r.id ? 'sel' : '') + '"><td><span class="rid" style="background:' + color + '">' + escH(r.id) + '</span></td>'
      + '<td><b>' + escH(r.tName) + '</b><span class="rc-dim">' + escH(r.tDims) + '</span></td><td class="arrow">→</td>'
      + '<td>' + (sr ? '<b>' + escH(fname(ONTO.src, sr)) + '</b><span class="rc-dim">' + escH(dimsOf(ONTO.src, sr, ONTO.srcUnitMm)) + ' · ' + sr.qif.chars.length + ' QIF checks</span>' : '<span class="mut">no source region with checks</span>')
      + '<select class="srcsel" data-act="srcpick" data-id="' + escH(r.id) + '">' + opts + '</select></td>'
      + '<td>' + (r.pair ? '<span class="scorebar"><i style="width:' + Math.round(r.score * 100) + '%"></i></span>' + r.score.toFixed(2) : '–') + '<br>' + PSTAT[r.status] + '</td>'
      + '<td>' + props.length + (pend ? ' <span class="c-warn">· ' + pend + ' to confirm</span>' : '') + '</td><td class="dec">' + decision + '</td></tr>';
  }).join(''));
}
function planView() {
  const W = ONTO.wb;
  if (!W.xml) return '<p class="mut pad">Accept checks, then build the QIF plan here. <button class="btn sm" data-act="xml">Build the QIF plan</button></p>';
  const icon = { ok: '✓', warn: '⚠', fail: '✕' };
  return '<div class="plan"><div class="ckl"><div class="eyebrow">Plan readiness</div>' + W.xmlChecks.map((c) => '<div class="ck ' + c.state + '"><b>' + icon[c.state] + '</b><div><span>' + escH(c.label) + '</span><small>' + escH(c.detail) + '</small></div></div>').join('')
    + '</div><div class="xmlcol"><div class="xmlbar"><button class="btn sm" data-act="dlxml">Download .qif</button></div><pre class="xml">' + escH(W.xml) + '</pre></div></div>';
}
function buildXml() {
  const W = ONTO.wb, acc = W.props.filter(accepted);
  const regions = W.rows.map((r) => ({ id: r.id, name: r.tName, kind: r.kind, count: 1, size: r.tSize }));
  const out = buildPlan({ targetName: current?.name, proposals: acc, regions });
  W.xml = out.xml; W.xmlChecks = out.checks; W.tab = 'xml';
}
const touch = () => { if (ONTO.wb) { ONTO.wb.xml = null; } renderPanel(); renderDrawer(); renderNavAndSteps(); };
function selectRow(id) {
  ONTO.sel = id; const r = ONTO.wb.rows.find((x) => x.id === id);
  renderPanel(); renderDrawer();
  if (r?.pair) { const i = mapping.matched.indexOf(r.pair); if (i >= 0) focusPair(i); }
}

// ---- colours: the HAI pairs on both parts (all steps); step 4 keeps them ----
async function paintBoth(focus) { if (mapping) return paintPairs(focus); }
function renderLegend() {
  const el = $('legend');
  if (ONTO.step === 4 && ONTO.wb) { el.hidden = true; return; }
  el.hidden = false;
  if (!mapping) { el.innerHTML = '<span class="lgtxt">' + (current ? (currentHit ? 'Map the regions of the known part onto the new part (step 3).' : 'Find the similar parts you already made (step 2).') : 'Add a new part (step 1).') + '</span>'; return; }
  el.innerHTML = '<span class="lgtxt">HAI pairs · same colour on both parts:</span>' + (mapping.matched || []).map((p, i) => '<span class="lg" data-act="lgpair" data-i="' + i + '"><i style="background:' + p.color + '"></i>' + p.label + '</span>').join('');
}

// ---- episodes ----
function chooseEpisode(id) {
  const ep = EPISODES[id]; ONTO.episode = id;
  const lib = $('lib');
  if ([...lib.options].some((o) => o.value === ep.lib)) { lib.value = ep.lib; lib.dispatchEvent(new Event('change')); }
  else toast(ep.lib === 'box' ? 'The Box family folder is not available on this computer (see the README: boxFolder in config.json).' : 'Library not found: ' + ep.lib);
  const o = [...$('target').options].find((x) => x.textContent.trim().toLowerCase() === ep.target.toLowerCase());
  if (o && $('target').value !== o.value) { $('target').value = o.value; $('target').dispatchEvent(new Event('change')); }
  else if (!o) toast('Target not found: ' + ep.target);
  $('epnote').textContent = ep.note;
  renderAll();
}

// ---- events ----
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]'); if (!t || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'OPTION') return;
  const a = t.dataset.act, W = ONTO.wb;
  if (a === 'sfold') return toggleSteps();
  if (a === 'go') go(+t.dataset.n);
  else if (a === 'episode') chooseEpisode(t.dataset.ep);
  else if (a === 'lgpair') focusPair(+t.dataset.i);
  else if (a === 'selrow') selectRow(t.dataset.id);
  else if (a === 'dtab') { W.tab = t.dataset.tab; if (W.tab === 'xml' && !W.xml && W.props.some(accepted)) buildXml(); renderDrawer(); }
  else if (a === 'dsize') { $('drawer').classList.toggle('tall'); }
  else if (a === 'acceptone') { W.accepted[t.dataset.pid] = true; touch(); }
  else if (a === 'reject') { delete W.accepted[t.dataset.pid]; touch(); }
  else if (a === 'acceptregion') { W.props.filter((p) => p.region === t.dataset.id).forEach((p) => (W.accepted[p.id] = true)); touch(); }
  else if (a === 'undo') { W.props.filter((p) => p.region === t.dataset.id).forEach((p) => delete W.accepted[p.id]); touch(); }
  else if (a === 'acceptclean') { const n0 = W.props.filter(accepted).length; W.props.filter((p) => !(p.flags || []).length).forEach((p) => (W.accepted[p.id] = true)); toast((W.props.filter(accepted).length - n0) + ' clean checks accepted; checks with a size or nominal to confirm wait for you.'); touch(); }
  else if (a === 'resetwb') { buildWorkbench(); renderAll(); }
  else if (a === 'xml') { if (!W.props.some(accepted)) { toast('Accept some checks first.'); return; } buildXml(); renderDrawer(); }
  else if (a === 'dlxml') { const b = new Blob([W.xml], { type: 'application/xml' }), u = URL.createObjectURL(b), l = document.createElement('a'); l.href = u; l.download = (current?.name || 'target').replace(/\.[^.]+$/, '') + '_inspection_plan_QIF3.qif'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); }
  else if (a === 'predreset') { e.preventDefault(); const p = W.props.find((x) => x.id === t.dataset.pid); if (p?.pred) { p.plus = p.pred.plus; p.minus = p.pred.minus; p.manual = false; touch(); } }
});
document.addEventListener('change', (e) => {
  const t = e.target, W = ONTO.wb;
  if (t.dataset.act === 'srcpick' && W) {
    const row = W.rows.find((r) => r.id === t.dataset.id);
    W.overrides[row.id] = t.value === 'none' ? null : t.value === row.src?.id ? undefined : ONTO.src.rmap[t.value];
    if (W.overrides[row.id] === undefined) delete W.overrides[row.id];
    W.props.filter((p) => p.region === row.id).forEach((p) => delete W.accepted[p.id]);
    makeProposals(row); ONTO.sel = row.id; touch();
  }
  if (t.dataset.edit && W) {
    const p = W.props.find((x) => x.id === t.dataset.pid), v = parseFloat(t.value); if (!p || !Number.isFinite(v)) return;
    if (t.dataset.edit === 'nominal') {
      p.nominal = v;
      if (p.type === 'Diameter' && p.srcVals?.nominal) { const pr = predictTolerance({ srcNominal: p.srcVals.nominal, srcPlus: p.srcVals.plus, srcMinus: p.srcVals.minus, nominal: v }); p.pred = { ...pr, nominal: v }; if (!p.manual) { p.plus = pr.plus; p.minus = pr.minus; } }
      p.flags = (p.flags || []).filter((f) => f !== 'nominal' && f !== 'unit');
    } else { p[t.dataset.edit] = v; p.manual = true; }
    touch();
  }
});

// ---- resizable columns (as v3) ----
(function () {
  const main = document.querySelector('main');
  const defs = { s1: { v: '--sw', min: 140, def: 200, sign: 1, other: '--pw', od: 460 }, s2: { v: '--pw', min: 320, def: 460, sign: -1, other: '--sw', od: 200 } };
  const num = (v, d) => { const x = parseFloat(main.style.getPropertyValue(v)); return isNaN(x) ? d : x; };
  for (const [id, d] of Object.entries(defs)) {
    const el = $(id); let sx = 0, sv = 0;
    const cur = () => num(d.v, d.def);
    const set = (v) => { const max = main.clientWidth - num(d.other, d.od) - 14 - 360; v = Math.max(d.min, Math.min(Math.max(d.min, max), v)); main.style.setProperty(d.v, v + 'px'); };
    el.addEventListener('pointerdown', (e) => { sx = e.clientX; sv = cur(); el.setPointerCapture(e.pointerId); el.classList.add('drag'); document.body.classList.add('dragging'); e.preventDefault(); });
    el.addEventListener('pointermove', (e) => { if (el.classList.contains('drag')) set(sv + d.sign * (e.clientX - sx)); });
    const end = () => { el.classList.remove('drag'); document.body.classList.remove('dragging'); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => set(d.def));
    el.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { set(cur() + (e.key === 'ArrowRight' ? 1 : -1) * d.sign * 24); e.preventDefault(); } });
  }
})();

// ---- hover tooltip and region inspector (as Demo 02), with the QIF checks of the region ----
const sideModel = (k) => (k === 'tview' ? ONTO.tgt : ONTO.src);
const sidePart = (k) => (k === 'tview' ? current : currentHit);
const sideBody = (k) => (mapping ? mapping.bodies[k === 'tview' ? 1 : 0] : 0);
function pairOf(k, face) { return mapping ? (mapping.matched || []).find((p) => (k === 'tview' ? p.target : p.source).faces.includes(face)) || null : null; }
// Labels: pairs are P1, P2 … (by HAI score) and PS1, PS2 … (from picked faces); a part's own regions (HAI region listing)
// are shown with their side, T·R027 on the new part (target) and S·R010 on the known part (source).
const sideId = (k, r) => (k === 'tview' ? 'T·' : 'S·') + r.id;
function showTip(k, h) {
  const tip = $('tip');
  if (!h) { tip.style.display = 'none'; return; }
  const m = sideModel(k), r = m && h.body === sideBody(k) ? m.f2r.get(h.face) : null, p = pairOf(k, h.face);
  const parts = [r ? sideId(k, r) + ' · ' + fname(m, r) + ' · ' + O.haiName(r) : 'face ' + h.face];
  if (r && k === 'sview' && r.qif?.chars.length) parts.push(r.qif.chars.length + ' QIF checks');
  if (p) parts.push('pair ' + p.label + ' (score ' + p.score.toFixed(3) + ')');
  const fr = $(k).getBoundingClientRect(), cr = $('center').getBoundingClientRect();
  tip.textContent = parts.join(' · ');
  tip.style.left = (fr.left - cr.left + h.x + 14) + 'px'; tip.style.top = (fr.top - cr.top + h.y + 10) + 'px'; tip.style.display = 'block';
}
function placeInsp(k) {
  const el = $('insp'), fr = $(k).getBoundingClientRect(), cr = $('center').getBoundingClientRect();
  el.style.left = (fr.left - cr.left + 8) + 'px'; el.style.width = Math.min(340, fr.width - 16) + 'px';
  el.style.bottom = (cr.bottom - fr.bottom + 8) + 'px'; el.style.maxHeight = Math.round(fr.height * 0.42) + 'px'; el.style.display = 'block';
}
async function inspect(k, h) {
  const el = $('insp'); $('tip').style.display = 'none';
  const part = sidePart(k);
  if (!h || !part) { el.style.display = 'none'; return; }
  let m = sideModel(k);
  if (!m || h.body !== sideBody(k)) {
    el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + escH(part.name) + '</div>HOOPS AI is listing this part’s regions…'; placeInsp(k);
    try { m = await factsModel(part.id, h.body); if (!VOCAB) VOCAB = await api(VOCAB_URL); if (m.connectedTo !== VOCAB.id) O.applyVocabulary(m, VOCAB); }
    catch (e) { el.innerHTML = '<span class="x" data-act="closeinsp">✕</span>' + escH(e.message); return; }
  }
  const r = m.f2r.get(h.face);
  if (!r) { el.style.display = 'none'; return; }
  const u = k === 'tview' ? ONTO.tgtUnitMm || 1 : ONTO.srcUnitMm || 1;
  const rows = [['Function', fname(m, r)], ['HAI region', O.haiName(r)], ['faces', r.faces.length + ' (' + r.faces.slice(0, 8).join(', ') + (r.faces.length > 8 ? ', …' : '') + ')']];
  const d = diaMm(r, u); if (d) rows.push(['diameter', 'Ø' + fm(d) + ' mm']);
  if (r.params?.depth) rows.push(['depth', fm(r.params.depth * u) + ' mm']);
  rows.push(['found by', r.src === 'fallback' ? 'fallback grouping (not HAI)' : 'HAI detect_regions']);
  const p = pairOf(k, h.face); if (p) rows.push(['HAI pair', p.label + ' · score ' + p.score.toFixed(3)]);
  let extra = '';
  if (k === 'sview' && r.qif) extra = r.qif.chars.length ? '<div class="chg on"><b>QIF on this region</b><br>' + r.qif.chars.map((c) => escH((c.designator ? c.designator + ' ' : '') + c.type + (c.nominal != null ? ' ' + fm(c.nominal) : '') + (c.zone != null ? ' ' + fm(c.zone) : '') + (c.drf?.length ? ' | ' + c.drf.join('|') : ''))).join('<br>') + '</div>' : '<div class="chg">No QIF check on this region.</div>';
  if (k === 'tview' && ONTO.wb && p) { const ps = ONTO.wb.props.filter((x) => x.region === p.label); extra = ps.length ? '<div class="chg on"><b>Proposed checks (' + escH(p.label) + ')</b><br>' + ps.map((x) => escH(x.type + ' ' + propSpec(x)) + (accepted(x) ? ' ✓' : '')).join('<br>') + '</div>' : ''; }
  el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + (k === 'tview' ? 'New part · ' : 'Known part · ') + escH(part.name) + '</div><h4>' + escH(sideId(k, r)) + '</h4>' + extra
    + '<table>' + rows.map(([a, b]) => '<tr><td>' + escH(a) + '</td><td>' + escH(b) + '</td></tr>').join('') + '</table>';
  placeInsp(k);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-act=closeinsp]')) $('insp').style.display = 'none'; });

// ---- boot ----
renderAll();
