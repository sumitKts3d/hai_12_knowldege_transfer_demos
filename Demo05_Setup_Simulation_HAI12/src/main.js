import { createCamLink } from './camlink.js';
import * as O from './ontology.js';
// state of the setup steps (Demo 04, see the end of this file)
const ONTO = { step: 1, episode: null, epSrcDone: false, models: new Map(), src: null, tgt: null, ready: false, wb: null, sel: null, srcSetup: null, lib: null, bind: null,
  modelErr: null, tgtUnitMm: 1, srcUnitMm: 1, tgtUnitKnown: false };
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


// ==== Demo 04: setup & fixtures transfer (setup & tooling v3 story) on live HOOPS AI 1.2 regions ===========================
// 1 Add targets (a new part, geometry only) · 2 Find source parts: HAI shape search over the MTC setup library (parts whose
// NC setups are known) · 3 Find regions: HAI maps the source's regions onto the target; the source's known setup regions
// (from its NC programs, setup sheets and QIF results) are bound to its HAI regions by kind and size · 4 Example use: each
// pair proposes the source's operations for the target region (setup, tool, stick-out, tested rpm/feed), checked against the
// target's size and depth, then a setup sheet. The setup knowledge comes from setup_tooling_transfer_v3 (public/setup).
const VOCAB_URL = 'ontology/libraries/machining-nist.json'; // names regions by function (hole, slot, face...)
const SETUP_URL = 'setup/mtc_setup.json';
// Episodes are the pairs HOOPS AI itself ranks well (SIGNAL v3 search of every NIST CTC/FTC part over the MTC library,
// Dec 2026): FTC 09 -> MTC plate 0.571 (cover 0.521), FTC 07 -> MTC box 0.616. Every other NIST part scores below 0.5
// against the three MTC parts. The source is HAI's top hit; it is never forced.
const EPISODES = {
  ftc09: { name: 'NIST FTC 09 ← MTC plate', lib: 'mtc', target: 'nist_ftc_09_asme1_ap242-e1.stp',
    note: 'A thin plate with holes, slots and a pocket: HAI ranks the MTC plate first (0.57), the part with the 20-plate NC experiment.' },
  ftc07: { name: 'NIST FTC 07 ← MTC box', lib: 'mtc', target: 'nist_ftc_07_asme1_ap242-e2.stp',
    note: 'A machined housing: HAI ranks the MTC box first (0.62), whose 5 NC setups (OP1–OP5) carry over.' },
};
const WEAK = 0.4; // below this HAI score the source is shown with a warning: few of its setups will fit
const escH = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fm = (n, d = 3) => (n == null || isNaN(n) ? '–' : String(Math.round(Number(n) * 10 ** d) / 10 ** d));
function toast(t) { const e = $('toast'); e.textContent = t; e.style.opacity = 1; clearTimeout(toast.t); toast.t = setTimeout(() => (e.style.opacity = 0), 2600); }
const pill = (cls, t) => '<span class="pill ' + cls + '">' + escH(t) + '</span>';
const stem = (n) => String(n || '').replace(/\.[^.]+$/, '').toLowerCase();

const TECH = {
  1: { t: ['HE'], core: 'HOOPS Exchange reads the CAD file (any B-rep format); the HOOPS Converter makes the viewer model.', app: 'The app decides which parts are the new jobs.' },
  2: { t: ['HE', 'HAI'], core: 'SIGNAL v3 shape search finds the parts you already machined that look like the new one.', app: 'Knows which of them have NC programs and setup data.' },
  3: { t: ['HE', 'HAI'], core: 'Region mapping pairs the regions of the known part with the new part’s; every region comes with surface facts (kind, axis, radius, depth).', app: 'Binds the known part’s setup regions (from its NC programs) to its HAI regions, by kind and size.' },
  4: { t: ['HAI', 'HVW'], core: 'Paired regions with sizes and depths on both parts; HOOPS Visualize Web shows each pair on both parts.', app: 'The setup: which operations carry over, tool, stick-out, tested speed and feed, the setup sheet.' },
  5: { t: ['HVW'], core: 'HOOPS Visualize Web draws the toolpaths as lines on the part and places the workholding model; HAI already paired the regions.', app: 'Reads the NC programs, places them on the part, plays them back per setup and tool; shows the setups proposed for the new part.' },
};
const TH = { 1: 'app', 2: 'hoops', 3: 'hoops', 4: 'app', 5: 'app' };
const STEPS = [['Add targets', 'External input · the new parts', 'e'], ['Find source parts', 'HAI does this · shape search, setup data', 'h'],
  ['Find regions', 'HAI does this · region mapping + setup link', 'h'], ['Example use', 'Application · reuse the setup', 'a'], ['Simulate setups', 'Application · NC playback, vise, setups', 'a']];
const PIPE = [
  { t: 'New part', s: 'Geometry only, no NC', cls: 'ext', on: [1], who: ['e', 'HE · input'] },
  { t: 'HAI shape search', s: 'Parts you already machined', cls: 'hai', on: [2], who: ['h', 'HE + HAI Framework'] },
  { t: 'HAI region mapping', s: 'Paired regions + facts', cls: 'hai', on: [3], who: ['h', 'HE + HAI Framework'] },
  { t: 'Source setups', s: 'NC programs, DOE, QIF results', cls: 'ext', on: [2, 3], who: ['e', 'APP content'] },
  { t: 'Setup sheet', s: 'Setups, tools, speeds and feeds', cls: 'app', on: [4], who: ['a', 'APP · HVW view'] },
  { t: 'Setup simulation', s: 'NC playback, vise, setups', cls: 'app', on: [5], who: ['a', 'APP · HVW view'] },
];
const strip = (n) => { const x = TECH[n]; return '<div class="strip"><div class="core"><span>' + x.t.map((k) => '<span class="tk ' + k + '">' + k + '</span>').join('')
  + '</span><span class="ow core">HAI Framework</span><span>' + x.core + '</span></div><div class="app"><span class="ow app">APP builds</span><span>' + x.app + '</span></div></div>'; };
document.querySelectorAll('.strip-slot').forEach((el) => (el.outerHTML = strip(+el.dataset.n)));

// ---- setup knowledge of the source library (v3 data) ----
let SETUP = null;
const setupReady = fetch(SETUP_URL).then((r) => r.json()).then((d) => { SETUP = d; markHits(); return d; }).catch((e) => { console.warn('setup data', e); });
const setupOf = (name) => SETUP?.library.find((l) => stem(l.file) === stem(name)) || null;
function hasSetup(h) { return !!setupOf(h?.name); }
function markHits() { // a SETUP badge on search hits whose part has known NC setups
  document.querySelectorAll('#hits li.hit').forEach((li, i) => {
    const h = shownHits[i]; if (!h || li.querySelector('.setpill') || !hasSetup(h)) return;
    const l = setupOf(h.name);
    li.querySelector('.n2')?.insertAdjacentHTML('afterbegin', '<span class="setpill" title="' + escH(l.nc + ' NC programs · ' + l.parts + ' parts measured') + '">NC ' + l.nc + '</span> ');
  });
}
new MutationObserver(() => markHits()).observe($('hits'), { childList: true });
const FAM = { face: 'Faces', profile: 'Profile', csink: 'Countersinks', hole_s: 'Small holes', hole_m: 'Medium holes', hole_l: 'Large holes', slot: 'Slots',
  radius: 'Radius', keyhole: 'Keyholes', engrave: 'Engraving', cbore: 'Counterbores', pocket: 'Pockets', tap: 'Tapped holes', boss: 'Bosses', other: 'Other' };
const HOLE = new Set(['hole_s', 'hole_m', 'hole_l', 'csink', 'cbore', 'tap', 'keyhole']);
const OP_ORDER = ['Face', 'Rough & face', 'Finish walls', 'Rough pocket', 'Semi-finish', 'Finish corners', 'Contour', 'Circular interpolate', 'Slot mill', 'Countersink', 'Spot', 'Tap drill', 'Tap', 'Engrave', 'No source setup'];

// ---- state helpers ----
const unitCache = new Map();
async function unitOf(id) { if (!unitCache.has(id)) unitCache.set(id, api('/api/unit?id=' + encodeURIComponent(id)).then((r) => r.unitMm).catch(() => null)); return unitCache.get(id); }
const done = (n) => [!!current, !!(currentHit && ONTO.srcSetup), !!(ONTO.ready && mapping && mapping.matched?.length), !!ONTO.wb, false][n - 1];
const lockOf = (n) => n > 1 && !done(n - 1);
function resetOntology() { ONTO.src = ONTO.tgt = null; ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; if (ONTO.step > 2) renderAll(); }
function onMappingChanged() { ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; renderNavAndSteps(); renderLegend(); loadModels(); }

// ---- step navigation ----
function go(n) {
  while (n > 1 && lockOf(n)) { toast('Finish step ' + (n - 1) + ' first.'); n--; }
  const was = ONTO.step;
  ONTO.step = n; $('insp').style.display = 'none';
  if (n === 4 && !ONTO.wb) buildWorkbench();
  renderAll();
  if (was === 5 && n !== 5) simExit().then(() => paintBoth(null));
  if (n === 5) simEnter();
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
  }).join('') + '<div class="ofoot"><img src="./brand/hoops-ai-logo-light.png" alt="HOOPS AI" class="brandlight">Search, regions and region pairs are live HOOPS AI 1.2 results. The setup knowledge is real NIST MTC data (NC programs, the 20-plate experiment, QIF results). Cutting times are scaled estimates.</div>';
}
function renderNav() {
  const n = ONTO.step, ok = done(n);
  $('nav').innerHTML = '<button class="btn sec" data-act="go" data-n="' + (n - 1) + '" ' + (n === 1 ? 'disabled' : '') + '>← Back</button>'
    + (n < 5 ? '<button class="btn" data-act="go" data-n="' + (n + 1) + '" ' + (ok ? '' : 'disabled title="Finish this step first"') + '>Next: ' + STEPS[n][0] + ' →</button>' : '');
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
  if (n === 2) renderSetupCard();
  if (n === 3) renderBindCard();
  if (n === 4) { const keep = $('panel').scrollTop; document.querySelector('section.stp[data-step="4"]').innerHTML = panel4(); $('panel').scrollTop = keep; }
  if (n === 5) { const keep = $('panel').scrollTop; document.querySelector('section.stp[data-step="5"]').innerHTML = panel5(); $('panel').scrollTop = keep; }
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

// ---- step 2: the source part's setup data ----
async function onSourceChanged() {
  await setupReady;
  ONTO.srcSetup = currentHit ? setupOf(currentHit.name) : null;
  renderSetupCard(); renderNavAndSteps();
}
function renderSetupCard() {
  const el = $('setcard'); if (!el) return;
  if (!currentHit) { el.innerHTML = '<h3>Source setups</h3><div class="note">Pick a similar part to see whether its NC setups are known.</div>'; return; }
  const l = ONTO.srcSetup;
  if (!l) { el.innerHTML = '<h3>Source setups · ' + escH(currentHit.name) + '</h3><div class="warnbox">No NC programs or setup data for this part: it has no setup to pass on. Pick a part marked <b>NC</b>.</div>'; return; }
  const withOps = l.regions.filter((r) => r.ops.length).length, sc = currentHit.score;
  el.innerHTML = '<h3>Source setups · ' + escH(l.name) + '</h3>'
    + (sc != null && sc < WEAK ? '<div class="warnbox">HOOPS AI scores this part only ' + sc.toFixed(2) + ' against the new part: it is not really similar, so few of its setups will fit. The library holds just the three MTC parts with known setups.</div>' : '')
    + '<div class="row wrap"><span class="cc new">' + l.nc + ' NC program' + (l.nc === 1 ? '' : 's') + '</span><span class="cc">' + l.parts + ' parts measured</span><span class="cc">' + withOps + ' of ' + l.regions.length + ' regions with operations</span><span class="cc">' + escH(l.dims) + '</span></div>'
    + '<table class="cmpt" style="margin-top:6px">' + (l.files || []).map((f) => '<tr><td class="mut">' + escH(f.kind) + '</td><td><code>' + escH(f.name) + '</code><div class="small mut">' + escH(f.detail) + '</div></td></tr>').join('') + '</table>'
    + ((l.observations || []).length ? '<div class="eyebrow" style="margin-top:8px">Operator notes</div><ul class="obs">' + l.observations.map((o) => '<li>' + escH(o) + '</li>').join('') + '</ul>' : '');
}

// ---- step 3: regions of both parts; the source's setup regions bound to its HAI regions ----
let VOCAB = null;
async function factsModel(id, body) {
  const key = id + '#' + body;
  if (!ONTO.models.has(key)) ONTO.models.set(key, api('/api/facts?id=' + encodeURIComponent(id) + '&body=' + body).then((f) => O.prepare(f))
    .catch((e) => { ONTO.models.delete(key); throw e; }));
  return ONTO.models.get(key);
}
// model units -> mm: STEP files carry their unit; other formats are scaled to the part's known size when we have it
function unitFromDims(model, dims) {
  const m = String(dims || '').match(/[\d.]+/g); const b = model.reg.parts[0]?.bbox; if (!m || !b) return null;
  const want = Math.max(...m.map(Number)), have = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]); if (!have) return null;
  const k = want / have;
  for (const c of [1, 25.4, 10, 1000, 0.001]) if (Math.abs(k / c - 1) < 0.03) return c;
  return k;
}
const has = (r, ...c) => (r.concepts || []).some((x) => c.includes(x));
// the setup family of a HAI region, from its vocabulary concepts and surface facts (sizes in mm)
function kindOf(r, u) {
  if (!r) return 'other';
  const p = r.params || {}, d = p.diameter ? p.diameter * u : null;
  if (has(r, 'Engraving', 'Cosmetic')) return 'engrave';
  if (has(r, 'Keyhole')) return 'keyhole';
  if (has(r, 'CounterboredHole')) return 'cbore';
  const surf = r.facts?.surfaces || [];
  const cone = surf.some((x) => x.kind === 'cone' && x.concave && x.half_angle > 0.6 && x.half_angle < 0.95); // 90-120° countersink, not a drill tip
  if ((has(r, 'Countersink', 'ConicalChamfer') || (cone && surf.some((x) => x.kind === 'cylinder'))) && d) return 'csink';
  if (cone && surf.every((x) => x.kind === 'cone')) return 'csink'; // the countersink cone on its own region
  if (has(r, 'Hole', 'BlindHole', 'PatternHole', 'BoltCircleHole') || (/concave · full turn|Cone \+ cylinder|stepped/.test(r.shape) && d)) return d == null ? 'hole_m' : d < 3.5 ? 'hole_s' : d < 8 ? 'hole_m' : 'hole_l';
  if (has(r, 'Slot', 'Window')) return 'slot';
  if (has(r, 'Pocket')) return 'pocket';
  if (has(r, 'Boss', 'Pad')) return 'boss';
  if (has(r, 'Face') || (r.shape === 'Flat' && p.on_envelope)) return 'face';
  if (has(r, 'Wall', 'OuterEnvelope', 'ThinWall', 'OuterCorner', 'EdgeRound')) return 'profile';
  if (has(r, 'InnerCorner', 'CavityCorner', 'ProfileCorner', 'MateCorner', 'FreeCorner') || /concave · partial/.test(r.shape)) return 'radius';
  return 'other';
}
const sizeOf = (r, u, kind) => {
  const p = r?.params || {};
  if (kind === 'keyhole') return p.hole_diameter ? p.hole_diameter * u : null; // a keyhole is sized by its round hole, not by the slot radius
  if (kind === 'csink' && !(r.facts?.surfaces || []).some((x) => x.kind === 'cylinder')) return null; // a cone alone: the hole size is on the next region
  if (HOLE.has(kind) || kind === 'radius') return p.diameter ? (kind === 'radius' ? p.diameter / 2 : p.diameter) * u : null;
  if (kind === 'slot' || kind === 'pocket') return p.width ? p.width * u : null;
  return null;
};
const depthOf = (r, u) => { const p = r?.params || {}; const d = p.hole_depth ?? p.depth; return d != null ? d * u : null; };
const countOf = (r) => Math.max(1, r?.params?.pattern_n || 1);
// how well a known setup region (v3) fits a HAI region: same family, then size
function fit(v, kind, size) {
  if (!v.ops.length) return 0;
  const fam = (k) => (HOLE.has(k) ? 'hole' : k);
  let s = v.kind === kind ? 1 : fam(v.kind) === fam(kind) ? 0.7 : (v.kind === 'radius' && kind === 'profile') || (v.kind === 'profile' && kind === 'radius') ? 0.4 : 0;
  if (!s) return 0;
  if (v.size && size) { const want = v.kind === 'tap' ? v.size * 0.85 : v.size; s *= Math.max(0.15, 1 - Math.abs(Math.log(size / want)) * 2); }
  return s;
}
const holeKind = (d) => (d < 3.5 ? 'hole_s' : d < 8 ? 'hole_m' : 'hole_l');
const bestOf = (lib, kind, size, only) => lib.regions.filter(only).map((v) => ({ v, s: fit(v, kind, size) })).sort((a, b) => b.s - a.s).find((x) => x.s > 0.3)?.v || null;
// A keyhole has no region of its own in the NC data: its round hole and its slot radius were cut as two features (plate P6
// Ø10 hole + P8 R2.5 keyhole radius). The app makes one known region of the two, carrying both operations.
function keyholeOf(lib, holeD, slotR) {
  const h = holeD ? bestOf(lib, holeKind(holeD), holeD, (v) => ['hole_s', 'hole_m', 'hole_l'].includes(v.kind)) : null;
  const rr = slotR ? bestOf(lib, 'radius', slotR, (v) => v.kind === 'radius') : null;
  if (!h && !rr) return null;
  if (!h || !rr) return h || rr;
  const id = h.id + '+' + rr.id;
  ONTO.virt = ONTO.virt || new Map();
  if (!ONTO.virt.has(id)) ONTO.virt.set(id, { id, parts: [h.id, rr.id], kind: 'keyhole', name: 'Keyhole (' + h.name + ' + ' + rr.name + ')', desc: h.desc + ' + ' + rr.desc,
    size: h.size, count: rr.count || 1, setup: h.setup, stats: h.stats, evidence: rr.evidence === 'issue' ? 'issue' : h.evidence, note: rr.note,
    ops: [...h.ops, ...rr.ops.map((o) => ({ ...o, _from: 'radius' }))] });
  return ONTO.virt.get(id);
}
function bindSource(model, lib, u) { // HAI region -> best known setup region of the source part
  const bind = new Map();
  ONTO.virt = new Map();
  for (const r of model.reg.regions) {
    const kind = kindOf(r, u), size = sizeOf(r, u, kind);
    if (kind === 'keyhole') { // the hole and the slot radius of the keyhole, from the region's concave cylinders
      const rs = (r.facts.surfaces || []).filter((x) => x.kind === 'cylinder' && x.concave && x.radius).map((x) => x.radius * u);
      const v = keyholeOf(lib, size, rs.length ? Math.min(...rs) : null);
      r.kind = kind; r.sizeMm = size; r.slotR = rs.length ? Math.min(...rs) : null;
      if (v) bind.set(r.id, { v, s: 0.9 });
      continue;
    }
    let best = null, bs = 0.45;
    for (const v of lib.regions) { const s = fit(v, kind, size); if (s > bs) { bs = s; best = v; } }
    r.kind = kind; r.sizeMm = size;
    if (best) bind.set(r.id, { v: best, s: bs });
  }
  return bind;
}
async function loadModels() {
  if (!mapping || !currentHit) return;
  const key = mapping.key; ONTO.ready = false; ONTO.modelErr = null; renderBindCard();
  try {
    if (!VOCAB) VOCAB = await api(VOCAB_URL);
    await setupReady;
    const [sm, tm, su, tu] = await Promise.all([factsModel(mapping.src, mapping.bodies[0]), factsModel(mapping.tgt, mapping.bodies[1]), unitOf(mapping.src), unitOf(mapping.tgt)]);
    if (!mapping || mapping.key !== key) return;
    O.applyVocabulary(sm, VOCAB); O.applyVocabulary(tm, VOCAB);
    const lib = setupOf(currentHit.name);
    ONTO.src = sm; ONTO.tgt = tm; ONTO.lib = lib;
    ONTO.srcUnitMm = su || unitFromDims(sm, lib?.dims) || 1; ONTO.tgtUnitMm = tu || 1; ONTO.tgtUnitKnown = !!tu;
    ONTO.bind = lib ? bindSource(sm, lib, ONTO.srcUnitMm) : new Map();
    tm.reg.regions.forEach((r) => { r.kind = kindOf(r, ONTO.tgtUnitMm); r.sizeMm = sizeOf(r, ONTO.tgtUnitMm, r.kind);
      if (r.kind === 'keyhole') { const rs = (r.facts.surfaces || []).filter((x) => x.kind === 'cylinder' && x.concave && x.radius).map((x) => x.radius * ONTO.tgtUnitMm); r.slotR = rs.length ? Math.min(...rs) : null; } });
    ONTO.ready = true;
  } catch (e) { ONTO.modelErr = e.message; }
  renderBindCard(); renderNavAndSteps(); renderRegions();
}
const fname = (m, r) => { const c = O.primary(m, r); return c ? (VOCAB?.concepts?.[c]?.label || c) : O.haiName(r); };
const regsOf = (m, faces) => (m ? O.regionsOfFaces(m, faces) : []);
// a known setup region (from the NC data) with its part, so plate P7 is not read as pair P7
const vid = (v) => (ONTO.lib?.name || '').replace(/^MTC /, '') + ' ' + v.id;
const boundOf = (srs) => srs.map((r) => ONTO.bind?.get(r.id)).filter(Boolean).sort((a, b) => b.s - a.s)[0]?.v || null;
// The two names come from the vocabulary, read on each part on its own; the pair comes from HOOPS AI. When they disagree on a
// pair HAI scores well, the vocabulary is the weak part: say so instead of implying the knowledge does not fit.
function namesDiffer(p, sr, tr) {
  if (!sr || !tr || O.primary(ONTO.src, sr) === O.primary(ONTO.tgt, tr)) return '';
  return ' <span class="namediff" title="HOOPS AI pairs these regions (score ' + p.score.toFixed(2) + '); the vocabulary names them differently on each part. Trust the pair; the names are the app\'s reading.">names differ</span>';
}
function ontRow(p) { // under each pair in the step 3 list: what the two regions are, and the known setup region on the source side
  if (!ONTO.ready || !ONTO.src || !ONTO.tgt) return null;
  const sr = regsOf(ONTO.src, p.source.faces), tr = regsOf(ONTO.tgt, p.target.faces), v = boundOf(sr);
  const div = document.createElement('div'); div.className = 'cline';
  div.innerHTML = '<span class="concept" style="background:#4b5d78">' + escH(sr[0] ? fname(ONTO.src, sr[0]) : '–') + '</span><span class="arrow">→</span><span class="concept" style="background:#256195">'
    + escH(tr[0] ? fname(ONTO.tgt, tr[0]) : '–') + '</span>' + namesDiffer(p, sr[0], tr[0]) + (v ? ' <span class="st2 pass">' + escH(vid(v) + ' ' + v.name) + ' · ' + v.ops.length + ' op' + (v.ops.length > 1 ? 's' : '') + '</span>' : ' <span class="mut small">no known setup</span>');
  return div;
}
function renderBindCard() {
  const el = $('bindcard'); if (!el) return;
  const H = '<h3>Setup knowledge on the source’s regions</h3>';
  if (!mapping) { el.innerHTML = H + '<div class="note">Map the regions first.</div>'; return; }
  if (ONTO.modelErr) { el.innerHTML = H + '<div class="errbox">' + escH(ONTO.modelErr) + '</div>'; return; }
  if (!ONTO.ready) { el.innerHTML = H + '<div class="note">HAI is listing the regions of both parts (once per part) and the known setup regions are being placed…</div>'; return; }
  const l = ONTO.lib;
  if (!l) { el.innerHTML = H + '<div class="warnbox">The source has no setup data: there is nothing to pass on.</div>'; return; }
  const byV = new Map(); for (const [rid, b] of ONTO.bind) for (const id of b.v.parts || [b.v.id]) { if (!byV.has(id)) byV.set(id, []); byV.get(id).push(rid); }
  const withOps = (mapping.matched || []).filter((p) => boundOf(regsOf(ONTO.src, p.source.faces))).length;
  el.innerHTML = H + '<div class="stats3"><div><b>' + [...byV.keys()].length + '/' + l.regions.filter((r) => r.ops.length).length + '</b><span>setup regions placed on HAI regions</span></div><div><b>' + ONTO.bind.size + '</b><span>HAI regions with a setup</span></div><div><b>' + withOps + '/' + (mapping.matched || []).length + '</b><span>pairs carry operations</span></div></div>'
    + '<table class="cmpt" style="margin-top:6px"><tr><th>Known region</th><th>Operations</th><th>HAI regions</th></tr>' + l.regions.map((v) => '<tr><td><b>' + escH(vid(v)) + '</b> ' + escH(v.name) + '<div class="small mut">' + escH(v.desc) + '</div></td><td class="small">' + (v.ops.map((o) => escH(o.op)).join(', ') || '<span class="mut">none</span>') + '</td><td class="small">' + (byV.get(v.id)?.map((x) => 'S·' + x).join(', ') || '<span class="mut">not found</span>') + '</td></tr>').join('') + '</table>'
    + '<div class="note" style="margin-top:6px">Each region of the known part comes from its NC programs (tool, operation, tested speeds and feeds). It is placed on the HAI regions of the same family and size. Source unit: ' + (ONTO.srcUnitMm === 25.4 ? 'inch' : ONTO.srcUnitMm === 1 ? 'mm' : fm(ONTO.srcUnitMm) + ' mm') + ', target: ' + (ONTO.tgtUnitMm === 25.4 ? 'inch' : 'mm') + '; sizes below are in mm, tools in inch (as in the NC programs).</div>';
}

// ---- step 4: the setup workbench on HAI pairs ----
const FLAG = { long: ['fail', 'long-tool risk'], tool: ['fail', 'tool too large'], reach: ['fail', 'reach'], risk: ['fail', 'no safe setting'], fail: ['fail', 'source fail'],
  size: ['warn', 'tool swap'], finish: ['warn', 'finish note'], partial: ['warn', 'partial source'], issue: ['warn', 'data issue'], new: ['warn', 'no source'], unit: ['warn', 'unit unknown'] };
const BLOCK = new Set(['tool', 'reach', 'risk', 'new', 'size', 'long']);
const toolOf = (op) => SETUP.tools[op.tool] || { name: op.name, type: op.type, dia: op.dia, short: op.short, long: op.long };
function setupName(t, r) { // which setup reaches the region: along the part's main axis from the top or bottom, or from a side
  const m = t.reg.parts[0], ax = m.main_axis || [0, 0, 1], b = m.bbox, f = r.facts, a = f.axis || r.n;
  const i = ax.map(Math.abs).indexOf(Math.max(...ax.map(Math.abs)));
  if (a && Math.abs(a[i]) < 0.3) return 'Setup 3 · Side';
  const top = f.bbox ? Math.abs(f.bbox[i + 3] - b[i + 3]) <= Math.abs(f.bbox[i] - b[i]) : true;
  return top ? 'Setup 1 · Top' : 'Setup 2 · Bottom';
}
function buildWorkbench() {
  if (!ONTO.ready || !mapping) return;
  const T = ONTO.tgt, S = ONTO.src, tU = ONTO.tgtUnitMm, rows = [];
  const add = (label, p, tFaces, sFaces, score) => {
    const tr = regsOf(T, tFaces)[0] || null, srs = sFaces ? regsOf(S, sFaces) : [];
    const kind = tr?.kind || 'other';
    const row = { id: label, pair: p, t: tr, tName: tr ? fname(T, tr) : 'region', kind, size: tr?.sizeMm ?? null, depth: depthOf(tr, tU), count: countOf(tr), score,
      setup: tr ? setupName(T, tr) : 'Setup 1 · Top', v: boundOf(srs), alts: [], status: 'new', byFamily: false };
    row.slotR = tr?.slotR ?? null;
    row.alts = [...(ONTO.lib?.regions || []), ...(ONTO.virt?.values() || [])].filter((v) => v.ops.length).map((v) => ({ v, s: fit(v, kind, row.size) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.v);
    // the HAI pair landed on a source region of another family (a hole on the engraving): use the nearest known region of
    // the target's family instead, and say so; with no such region the target region is new
    if (row.v && !fit(row.v, kind, row.size)) { row.pairV = row.v; row.v = null; }
    if (!row.v && row.alts.length) { row.v = row.alts[0]; row.byFamily = true; }
    rows.push(row);
  };
  (mapping.matched || []).forEach((p) => add(p.label, p, p.target.faces, p.source.faces, p.score));
  (mapping.bulk?.added || []).forEach((a, i) => add('A' + (i + 1), null, a.faces, null, 0));
  ONTO.wb = { rows, ops: [], accepted: {}, overrides: {}, tab: 'map', filter: 'all' };
  rows.forEach(makeOps);
  ONTO.sel = rows.find((r) => r.status !== 'new')?.id || rows[0]?.id || null;
}
// the setting to use for a tool length: the fastest tested setting with no failure on the features this tool cut
function bestCandidate(op, length) {
  const c = (op.candidates || []).filter((x) => x.length === length);
  const ok = c.filter((x) => !x.tool_fails).sort((a, b) => a.time - b.time || (a.tool_util ?? 1) - (b.tool_util ?? 1));
  return { pick: ok[0] || null, tested: c.length, failed: c.filter((x) => x.tool_fails).length };
}
function makeOps(row) {
  const W = ONTO.wb, ov = W.overrides[row.id];
  W.ops = W.ops.filter((o) => o.region !== row.id);
  const v = ov === null ? null : ov || row.v;
  row.src = v;
  row.status = v ? (ov || row.byFamily ? 'review' : row.score >= 0.7 && v.kind === row.kind ? 'matched' : 'review') : 'new';
  let n = 0; const id = () => row.id + '.' + (++n);
  const srcName = ONTO.lib?.name, cnt = v?.count || 1;
  if (!v) {
    const hole = HOLE.has(row.kind);
    W.ops.push({ key: id(), region: row.id, regionName: row.tName, setup: row.setup, op: 'No source setup', tool_name: hole ? 'Drill / end mill (choose)' : 'Choose in CAM', length: '–', rpm: null, ipm: null, time: null,
      flags: ['new'], basis: 'No region of this family on ' + (srcName || 'the source') + ' has a known setup: plan it in CAM.', src: null, strategy: [] });
    return;
  }
  for (const op of v.ops) {
    const T = toolOf(op), dMm = T.dia != null ? T.dia * 25.4 : null, flags = [];
    const reasons = [];
    let tool = { ...T, id: op.tool };
    // interpolation tools must fit the hole or slot: at most 80% of the target size
    const featD = op._from === 'radius' && row.slotR ? 2 * row.slotR : row.kind === 'radius' ? 2 * row.size : row.size; // the feature this tool cuts
    if (/Circular interpolate|Slot mill|Finish corners/.test(op.op) && row.size && dMm && dMm > 0.8 * featD) {
      const lim = 0.8 * featD;
      const swap = Object.entries(SETUP.tools).filter(([, x]) => /End mill/i.test(x.type) && x.dia * 25.4 <= lim).sort((a, b) => b[1].dia - a[1].dia)[0];
      if (swap) { tool = { ...swap[1], id: swap[0] }; flags.push('size'); reasons.push('Ø' + fm(T.dia) + '″ is too large for Ø' + fm(featD, 2) + ' mm: swapped to ' + swap[1].name); }
      else { flags.push('tool'); reasons.push('no end mill of the source fits Ø' + fm(featD, 2) + ' mm'); }
    }
    // reach: the stick-out must cover the target depth
    let length = 'Short', stick = tool.short;
    if (row.depth != null && tool.short != null && row.depth > tool.short * 25.4) {
      if (tool.long != null && row.depth <= tool.long * 25.4) { length = 'Long'; stick = tool.long; reasons.push('depth ' + fm(row.depth, 1) + ' mm needs the long stick-out'); }
      else { flags.push('reach'); reasons.push('depth ' + fm(row.depth, 1) + ' mm is beyond the long stick-out'); }
    }
    let rpm = op.rpm ?? null, ipm = op.ipm ?? null, time = op.time ?? null, plate = null, basis;
    const sameTool = tool.id === op.tool;
    if (op.candidates?.length && sameTool) {
      const b = bestCandidate(op, length);
      if (b.pick) { rpm = b.pick.rpm; ipm = b.pick.ipm; time = b.pick.time; plate = b.pick.plate; }
      if (length === 'Long' && b.failed) flags.push('long');
      if (!b.pick) flags.push('risk');
      basis = 'Plate ' + (plate ?? '–') + ' of the ' + b.tested + ' ' + length.toLowerCase() + '-tool runs: fastest with no failure' + (b.failed ? ' (' + b.failed + ' failed)' : '');
    } else if (!sameTool) {
      const i = 1; rpm = tool.rpms?.[i] ?? rpm; ipm = tool.feeds?.[i] ?? ipm; basis = 'Medium speed and feed of the swapped tool (not tested on this region)';
    } else basis = 'The setting of the ' + (ONTO.lib?.nc || 1) + ' NC program' + ((ONTO.lib?.nc || 1) > 1 ? 's' : '') + ' (one setting, ' + (v.stats?.parts ?? ONTO.lib?.parts) + ' parts)';
    const ownNote = !v.parts || op._from === 'radius'; // a keyhole's note and data issue belong to its slot radius, not to the hole
    if (v.evidence === 'issue' && ownNote) flags.push('issue');
    if (v.stats?.fails?.length) flags.push('fail');
    if (ONTO.lib?.data === 'partial') flags.push('partial');
    if (!ONTO.tgtUnitKnown) flags.push('unit');
    // cutting time scaled by the number of features and the depth (the source plate is 4.5 mm thick)
    const srcDepth = ONTO.lib?.id === 'PLATE' ? 4.5 : null;
    const k = (row.count / cnt) * (row.depth && srcDepth && HOLE.has(row.kind) ? Math.max(1, row.depth / srcDepth) : 1);
    W.ops.push({ key: id(), region: row.id, regionName: row.tName, setup: row.setup, op: op.op, tool: tool.id, tool_name: tool.name, tool_type: tool.type, dia: tool.dia, length, stickout_in: stick,
      rpm, ipm, time: time != null ? Math.round(time * k * 100) / 100 : null, plate, flags: [...new Set(flags)], src: ONTO.lib?.id, srcName, src_region: v.id, src_op: op, strategy: op.strategy || [], strategy_src: op.strategy_src,
      basis: [basis, ...reasons].join(' · ') + (row.byFamily && !ov ? ' · from the nearest ' + FAM[v.kind].toLowerCase() + ' region of the source' + (row.pairV ? ' (the HAI pair landed on ' + row.pairV.name.toLowerCase() + ')' : ' (no HAI pair)') : '') + (v.note && ownNote ? ' · ' + v.note : '') });
  }
}
const accepted = (o) => !!ONTO.wb?.accepted[o.key];
const blocking = (o) => (o.flags || []).some((f) => BLOCK.has(f));
const opsSorted = () => ONTO.wb.ops.slice().sort((a, b) => a.setup.localeCompare(b.setup) || OP_ORDER.indexOf(a.op) - OP_ORDER.indexOf(b.op) || a.region.localeCompare(b.region, undefined, { numeric: true }));
const PSTAT = { matched: pill('pass', 'Matched'), review: pill('warn', 'Review'), new: pill('mute', 'New') };
const flagTags = (o) => (o.flags || []).map((f) => '<span class="tag ' + (FLAG[f] || ['', ''])[0] + '">' + escH((FLAG[f] || ['', f])[1]) + '</span>').join(' ');
function doeGrid(o) { // the source experiment for this tool: tool length × speed × feed, each cell = one plate
  const c = o.src_op?.candidates; if (!c?.length || o.tool !== o.src_op.tool) return '';
  const LV = ['High', 'Medium', 'Low'];
  const cell = (L, sp, fd) => { const x = c.find((q) => q.length === L && q.speed === sp && q.feed === fd); if (!x) return '<td class="na">–</td>';
    const cls = x.tool_fails ? 'f' : x.tool_util > 0.5 ? 'w' : 'p';
    return '<td class="doe ' + cls + (x.plate === o.plate ? ' on' : '') + '" data-act="plate" data-key="' + escH(o.key) + '" data-plate="' + x.plate + '" title="Plate ' + x.plate + ' · ' + x.rpm + ' rpm · ' + x.ipm + ' ipm · ' + x.time + ' min">'
      + (x.tool_fails ? '✕' + x.tool_fails : x.tool_util == null ? '·' : Math.round(x.tool_util * 100) + '%') + '<small>P' + x.plate + '</small></td>'; };
  return '<div class="eyebrow">Tested settings for ' + escH(o.tool_name) + ' (20-plate experiment) · click one to use it</div><div class="doewrap">' + ['Short', 'Long'].map((L) => '<table class="doet"><tr><th>' + L + '</th>' + LV.map((f) => '<th>feed ' + f.toLowerCase() + '</th>').join('') + '</tr>'
    + LV.map((sp) => '<tr><th>' + sp.toLowerCase() + ' rpm</th>' + LV.map((fd) => cell(L, sp, fd)).join('') + '</tr>').join('') + '</table>').join('') + '</div><div class="small mut">% of tolerance used on the features cut by this tool · ✕ = failed parts</div>';
}
function opcard(o) {
  const acc = accepted(o);
  const head = acc ? pill('pass', 'Accepted') : blocking(o) ? pill('warn', 'Review') : pill('mute', 'Ready');
  const inp = (k, v) => '<input type="number" class="num" data-edit="' + k + '" data-key="' + escH(o.key) + '" value="' + (v ?? '') + '">';
  return '<div class="pcard' + (acc ? ' acc' : blocking(o) ? ' pend' : '') + '"><div class="ph"><div><b>' + escH(o.op) + '</b> · ' + escH(o.tool_name) + '</div>' + head + '</div>'
    + (o.rpm != null || o.ipm != null ? '<div class="tolgrid"><i></i><b>Stick-out</b><b>rpm</b><b>ipm</b><span>Setting</span><span>' + escH(o.length) + (o.stickout_in ? ' (' + o.stickout_in + '″)' : '') + '</span>' + inp('rpm', o.rpm) + inp('ipm', o.ipm) + '</div>' : '')
    + (o.flags.length ? '<div class="rc-tags">' + flagTags(o) + '</div>' : '')
    + '<div class="pbasis">' + escH(o.basis) + '</div>' + (o.strategy?.length ? '<div class="pbasis">Strategy: ' + escH(o.strategy.map((s) => s.label + ' ' + s.value).join(' · ')) + '</div>' : '')
    + doeGrid(o)
    + '<div class="pfoot">' + (acc ? '<button class="btn sm sec" data-act="reject" data-key="' + escH(o.key) + '">Undo</button>' : '<button class="btn sm" data-act="acceptone" data-key="' + escH(o.key) + '">' + (blocking(o) ? 'Accept anyway' : 'Accept') + '</button>') + '</div></div>';
}
const stats = () => { const acc = ONTO.wb.ops.filter(accepted); return { acc, setups: new Set(acc.map((o) => o.setup)).size, tools: new Set(acc.filter((o) => o.tool).map((o) => o.tool + '|' + o.length)).size, time: acc.reduce((a, o) => a + (o.time || 0), 0) }; };
function panel4() {
  if (!ONTO.wb) return '<h2>4 · Example use: reuse the setup</h2>' + strip(4) + '<div class="note">Finish step 3 first.</div>';
  const W = ONTO.wb, rows = W.rows, st = stats(), cnt = (s) => rows.filter((r) => r.status === s).length;
  let h = '<h2>4 · Example use: reuse the setup</h2>' + strip(4)
    + '<div class="how"><b>An example of how it could be used.</b> The known part’s setup regions sit on its HAI regions (step 3). Each HAI pair proposes their operations for the new part: the same tool if it fits the size and reaches the depth, and the fastest speed and feed that never failed in the source experiment. You accept or change them, then export the setup sheet. The table is under the two views.</div>'
    + '<div class="card"><h3>Proposed setup</h3><div class="prog"><div class="pbar"><i style="width:' + (W.ops.length ? Math.round((100 * st.acc.length) / W.ops.length) : 0) + '%"></i></div><b>' + st.acc.length + ' of ' + W.ops.length + '</b> operations accepted</div>'
    + '<div class="stats3"><div><b class="c-pass">' + cnt('matched') + '</b><span>matched</span></div><div><b class="c-warn">' + cnt('review') + '</b><span>to review</span></div><div><b>' + cnt('new') + '</b><span>new</span></div></div>'
    + '<div class="stats3"><div><b>' + st.setups + '</b><span>setups</span></div><div><b>' + st.tools + '</b><span>tools</span></div><div><b>' + fm(st.time, 1) + '</b><span>est. cutting min</span></div></div>'
    + '<div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="acceptclean">Accept all without blocking flags</button><button class="btn sm sec" data-act="sheet">Setup sheet</button><button class="btn sm sec" data-act="resetwb">Reset</button></div></div>';
  const r = rows.find((x) => x.id === ONTO.sel);
  if (r) {
    const v = r.src;
    h += '<div class="card"><h3>Compare · ' + escH(r.id) + ' ' + escH(r.tName) + '</h3><table class="cmpt"><tr><th></th><th>New part ' + escH(r.id) + '</th><th>' + escH(ONTO.lib?.name || 'Source') + (v ? ' ' + escH(v.id) : '') + '</th></tr>'
      + '<tr><td class="mut">Family</td><td>' + escH(FAM[r.kind]) + '</td><td>' + (v ? escH(FAM[v.kind] || v.kind) : '–') + '</td></tr>'
      + '<tr><td class="mut">Region</td><td>' + escH(r.tName) + '</td><td>' + (v ? escH(v.name) + '<div class="small mut">' + escH(v.desc) + '</div>' : '<span class="mut">no known setup</span>') + '</td></tr>'
      + '<tr><td class="mut">Size</td><td>' + (r.size != null ? (r.kind === 'radius' ? 'R' : HOLE.has(r.kind) ? 'Ø' : 'w ') + fm(r.size, 2) + ' mm' : '–') + (r.count > 1 ? ' × ' + r.count : '') + '</td><td>' + (v?.size != null ? (v.kind === 'radius' ? 'R' : 'Ø') + fm(v.size, 2) + ' mm × ' + v.count : '–') + '</td></tr>'
      + '<tr><td class="mut">Depth</td><td>' + (r.depth != null ? fm(r.depth, 1) + ' mm' : '–') + '</td><td>' + (ONTO.lib?.id === 'PLATE' && HOLE.has(v?.kind) ? '4.5 mm (thru)' : '–') + '</td></tr>'
      + '<tr><td class="mut">Setup</td><td>' + escH(r.setup) + '</td><td>' + escH(v?.setup || '–') + '</td></tr></table>'
      + '<div class="score">' + (r.pair ? 'HOOPS AI region score <b>' + r.score.toFixed(3) + '</b> ' : '') + PSTAT[r.status] + (W.overrides[r.id] !== undefined ? ' <span class="mut">(your choice)</span>' : r.byFamily ? ' <span class="mut">by family: ' + (r.pairV ? 'the HAI pair landed on ' + escH(vid(r.pairV) + ' ' + r.pairV.name) : 'no HAI pair') + '</span>' : '') + '</div></div>';
    const list = W.ops.filter((o) => o.region === r.id);
    h += '<div class="eyebrow">' + list.length + ' proposed operation' + (list.length === 1 ? '' : 's') + '</div>' + list.map(opcard).join('');
  }
  return h;
}
// the drawer under the two viewers (step 4): Region map | Operations | Setup sheet
function renderDrawer() {
  const d = $('drawer');
  if (ONTO.step !== 4 || !ONTO.wb) { d.hidden = true; return; }
  d.hidden = false;
  const W = ONTO.wb, sc = d.querySelector('.dbody')?.scrollTop || 0, st = stats();
  const tabs = [['map', 'Region map'], ['ops', 'Operations'], ['sheet', 'Setup sheet']].map(([k, l]) => '<button class="dtab' + (W.tab === k ? ' on' : '') + '" data-act="dtab" data-tab="' + k + '">' + l + '</button>').join('');
  const body = W.tab === 'map' ? regionMap() : W.tab === 'ops' ? opsTable() : sheetView();
  d.innerHTML = '<div class="dhead"><b>Setup transfer</b><div class="dtabs">' + tabs + '</div><div class="dright"><span class="mut">' + st.acc.length + ' of ' + W.ops.length + ' operations accepted</span><button class="btn sm" data-act="acceptclean">Accept all clean</button><button class="btn sm sec" data-act="dsize" title="Taller / shorter">⇕</button></div></div><div class="dbody">' + body + '</div>';
  d.querySelector('.dbody').scrollTop = sc;
}
const tbl = (head, rows) => '<table class="tbl"><tr>' + head.map((x) => '<th>' + x + '</th>').join('') + '</tr>' + rows + '</table>';
function regionMap() {
  const W = ONTO.wb;
  return tbl(['', 'New part region', '', 'Setup could come from', 'Score', 'Operations', 'Decision'], W.rows.map((r) => {
    const ops = W.ops.filter((o) => o.region === r.id), acc = ops.filter(accepted).length, all = ops.length && acc === ops.length, v = r.src;
    const opts = r.alts.map((x) => '<option value="' + escH(x.id) + '"' + (v === x ? ' selected' : '') + '>' + escH(vid(x) + ' ' + x.name + ' · ' + x.ops.length + ' ops' + (x === r.v ? (r.byFamily ? ' (by family)' : ' (HAI pair)') : '')) + '</option>').join('')
      + '<option value="none"' + (v ? '' : ' selected') + '>No source: plan in CAM</option>';
    const color = r.pair ? r.pair.color : '#8a96a8';
    const dec = all ? pill('pass', '✓ Accepted') + ' <button class="link" data-act="undo" data-id="' + escH(r.id) + '">Undo</button>'
      : '<button class="btn sm' + (ops.some(blocking) ? ' sec' : '') + '" data-act="acceptregion" data-id="' + escH(r.id) + '">Accept ' + ops.length + '</button>' + (acc ? ' <span class="mut">' + acc + '/' + ops.length + '</span>' : '');
    return '<tr data-act="selrow" data-id="' + escH(r.id) + '" class="' + (ONTO.sel === r.id ? 'sel' : '') + '"><td><span class="rid" style="background:' + color + '">' + escH(r.id) + '</span></td>'
      + '<td><b>' + escH(r.tName) + '</b><span class="rc-dim">' + escH(FAM[r.kind]) + (r.size != null ? ' · ' + (HOLE.has(r.kind) ? 'Ø' : r.kind === 'radius' ? 'R' : 'w ') + fm(r.size, 2) + ' mm' : '') + (r.depth != null ? ' · ' + fm(r.depth, 1) + ' deep' : '') + ' · ' + escH(r.setup) + '</span></td><td class="arrow">→</td>'
      + '<td>' + (v ? '<b>' + escH(vid(v) + ' ' + v.name) + '</b><span class="rc-dim">' + escH(v.desc) + '</span>' : '<span class="mut">no known setup</span>') + '<select class="srcsel" data-act="srcpick" data-id="' + escH(r.id) + '">' + opts + '</select></td>'
      + '<td>' + (r.pair ? '<span class="scorebar"><i style="width:' + Math.round(r.score * 100) + '%"></i></span>' + r.score.toFixed(2) : '–') + '<br>' + PSTAT[r.status] + '</td>'
      + '<td>' + ops.map((o) => escH(o.op)).join(', ') + (ops.some(blocking) ? '<br>' + [...new Set(ops.flatMap((o) => o.flags))].map((f) => '<span class="tag ' + FLAG[f][0] + '">' + FLAG[f][1] + '</span>').join(' ') : '') + '</td><td class="dec">' + dec + '</td></tr>';
  }).join(''));
}
function opsTable() {
  const W = ONTO.wb, F = W.filter;
  let ops = opsSorted();
  if (F === 'open') ops = ops.filter((o) => !accepted(o)); else if (F !== 'all') ops = ops.filter((o) => o.flags.includes(F));
  const chips = '<div class="chips">' + [['all', 'All'], ['open', 'Not accepted'], ['long', 'Long-tool risk'], ['reach', 'Reach'], ['tool', 'Tool too large'], ['size', 'Tool swap'], ['new', 'No source']]
    .map(([k, l]) => '<button class="chip-btn' + (F === k ? ' on' : '') + '" data-act="filter" data-f="' + k + '">' + l + '</button>').join('') + '</div>';
  return chips + tbl(['', 'Setup', 'Region', 'Operation', 'Tool', 'Stick-out', 'rpm', 'ipm', 'Est. min', 'Source', 'Flags', 'Why'], ops.map((o) => '<tr data-act="selrow" data-id="' + escH(o.region) + '"><td><input type="checkbox" data-accept="' + escH(o.key) + '"' + (accepted(o) ? ' checked' : '') + '></td><td>' + escH(o.setup) + '</td><td>' + escH(o.region) + '</td><td>' + escH(o.op) + '</td><td>' + escH(o.tool_name) + '</td><td>' + escH(o.length) + (o.stickout_in ? ' (' + o.stickout_in + '″)' : '') + '</td><td>' + (o.rpm ?? '–') + '</td><td>' + (o.ipm ?? '–') + '</td><td>' + fm(o.time, 2) + '</td><td>' + (o.src ? escH(o.srcName + ' · ' + o.src_region) + (o.plate ? ' · <b>plate ' + o.plate + '</b>' : '') : '<span class="mut">—</span>') + '</td><td>' + flagTags(o) + '</td><td class="mut">' + escH(o.basis) + '</td></tr>').join(''));
}
function sheet() {
  const acc = opsSorted().filter(accepted), tools = [], tk = {};
  acc.forEach((o, i) => { o.seq = String((i + 1) * 10).padStart(3, '0'); const k = o.tool_name + '|' + o.length; if (!tk[k]) { tk[k] = 'T' + (tools.length + 1); tools.push({ t: tk[k], name: o.tool_name, type: o.tool_type, dia: o.dia, length: o.length, stick: o.stickout_in, ops: 0 }); } tools.find((x) => x.t === tk[k]).ops++; o.tnum = tk[k]; });
  return { acc, tools };
}
function sheetView() {
  const { acc, tools } = sheet();
  if (!acc.length) return '<p class="mut pad">Accept operations to build the setup sheet.</p>';
  let h = '';
  [...new Set(acc.map((o) => o.setup))].forEach((su) => { const rs = acc.filter((o) => o.setup === su);
    h += '<tr class="grp"><td colspan="9"><b>' + escH(su) + '</b> · ' + rs.length + ' operations · ' + fm(rs.reduce((a, o) => a + (o.time || 0), 0), 1) + ' min</td></tr>'
      + rs.map((o) => '<tr><td class="spec">' + o.seq + '</td><td>' + escH(o.region) + '</td><td>' + escH(o.op) + '</td><td class="spec">' + o.tnum + '</td><td>' + escH(o.tool_name) + ' · ' + escH(o.length) + '</td><td>' + (o.rpm ?? '–') + '</td><td>' + (o.ipm ?? '–') + '</td><td>' + fm(o.time, 2) + '</td><td class="mut">' + (o.src ? escH(o.srcName + ' · ' + o.src_region) + (o.plate ? ' · plate ' + o.plate : '') : '—') + '</td></tr>').join(''); });
  return '<div class="plan"><div class="ckl"><div class="eyebrow">Tool list</div>' + tools.map((x) => '<div class="ck ok"><b>' + x.t + '</b><div><span>' + escH(x.name) + '</span><small>' + escH(x.length) + (x.stick ? ' (' + x.stick + '″)' : '') + (x.dia != null ? ' · Ø' + fm(x.dia) + '″ / ' + fm(x.dia * 25.4, 2) + ' mm' : '') + ' · ' + x.ops + ' op' + (x.ops > 1 ? 's' : '') + '</small></div></div>').join('')
    + '<div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="dlcsv">Download CSV</button><button class="btn sm sec" data-act="dljson">Download JSON</button></div></div>'
    + '<div class="xmlcol" style="overflow:auto">' + tbl(['Op', 'Region', 'Operation', 'Tool', '', 'rpm', 'ipm', 'min', 'Evidence'], h) + '</div></div>';
}
function csv() {
  const { acc } = sheet(), q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  return ['Op,Setup,Region,Operation,Tool #,Tool,Stick-out,RPM,Feed (ipm),Est. min,Source part,Source region,Source setting,Flags,Why'].concat(acc.map((o) => [o.seq, o.setup, o.region, o.op, o.tnum, o.tool_name, o.length, o.rpm, o.ipm, o.time, o.srcName || '', o.src_region || '', o.plate ? 'plate ' + o.plate : '', o.flags.join(' '), o.basis].map(q).join(','))).join('\n');
}
function jsonOut() {
  const { acc, tools } = sheet();
  return JSON.stringify({ part: current?.name, source: ONTO.lib?.name, tools: tools.map((x) => ({ number: x.t, name: x.name, type: x.type, diameter_in: x.dia, stick_out: x.length, stick_out_in: x.stick })),
    operations: acc.map((o) => ({ op: o.seq, setup: o.setup, region: o.region, operation: o.op, tool: o.tnum, rpm: o.rpm, feed_ipm: o.ipm, est_min: o.time, source: o.src ? { part: o.srcName, region: o.src_region, plate: o.plate } : null,
      strategy: (o.strategy || []).map((s) => ({ item: s.label, value: s.value, confidence: s.conf })), flags: o.flags })) }, null, 2);
}
function download(text, name, type) { const b = new Blob([text], { type }), u = URL.createObjectURL(b), l = document.createElement('a'); l.href = u; l.download = name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); }
const touch = () => { renderPanel(); renderDrawer(); renderNavAndSteps(); };
function selectRow(id) {
  ONTO.sel = id; const r = ONTO.wb.rows.find((x) => x.id === id);
  renderPanel(); renderDrawer();
  if (r?.pair) { const i = mapping.matched.indexOf(r.pair); if (i >= 0) focusPair(i); }
}
function usePlate(o, plate) {
  const c = o.src_op?.candidates?.find((x) => x.plate === plate); if (!c) return;
  const row = ONTO.wb.rows.find((r) => r.id === o.region), cnt = row.src?.count || 1;
  const k = (row.count / cnt) * (row.depth && HOLE.has(row.kind) ? Math.max(1, row.depth / 4.5) : 1);
  Object.assign(o, { rpm: c.rpm, ipm: c.ipm, plate, length: c.length, stickout_in: c.length === 'Long' ? toolOf(o.src_op).long : toolOf(o.src_op).short, time: Math.round(c.time * k * 100) / 100,
    basis: 'Setting changed to plate ' + plate + ' (' + c.length + ' tool, ' + c.speed + ' speed, ' + c.feed + ' feed): ' + (c.tool_fails ? c.tool_fails + ' failures on the source' : c.tool_util == null ? 'not inspected' : Math.round(c.tool_util * 100) + '% of tolerance used') + ' on the features cut by this tool' });
  o.flags = o.flags.filter((f) => f !== 'risk' && f !== 'long'); if (c.tool_fails) o.flags.push('risk');
  delete ONTO.wb.accepted[o.key];
  toast(o.region + ' now uses the plate ' + plate + ' setting');
}

// ---- colours: the HAI pairs on both parts ----
async function paintBoth(focus) { if (ONTO.step === 5) return; if (mapping) return paintPairs(focus); }
function renderLegend() {
  const el = $('legend');
  if ((ONTO.step === 4 && ONTO.wb) || ONTO.step === 5) { el.hidden = true; return; }
  el.hidden = false;
  if (!mapping) { el.innerHTML = '<span class="lgtxt">' + (current ? (currentHit ? 'Map the regions of the known part onto the new part (step 3).' : 'Find the parts you already machined (step 2).') : 'Add a new part (step 1).') + '</span>'; return; }
  el.innerHTML = '<span class="lgtxt">HAI pairs · same colour on both parts:</span>' + (mapping.matched || []).map((p, i) => '<span class="lg" data-act="lgpair" data-i="' + i + '"><i style="background:' + p.color + '"></i>' + p.label + '</span>').join('');
}

// ---- episodes ----
function chooseEpisode(id) {
  const ep = EPISODES[id]; ONTO.episode = id; ONTO.epSrcDone = false;
  const lib = $('lib');
  if ([...lib.options].some((o) => o.value === ep.lib)) { lib.value = ep.lib; lib.dispatchEvent(new Event('change')); }
  else toast('The MTC setup library is not available (see the README: setupLibrary in config.json).');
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
  else if (a === 'dtab') { W.tab = t.dataset.tab; renderDrawer(); }
  else if (a === 'filter') { W.filter = t.dataset.f; renderDrawer(); }
  else if (a === 'dsize') $('drawer').classList.toggle('tall');
  else if (a === 'sheet') { W.tab = 'sheet'; renderDrawer(); }
  else if (a === 'acceptone') { W.accepted[t.dataset.key] = true; touch(); }
  else if (a === 'reject') { delete W.accepted[t.dataset.key]; touch(); }
  else if (a === 'acceptregion') { W.ops.filter((o) => o.region === t.dataset.id).forEach((o) => (W.accepted[o.key] = true)); touch(); }
  else if (a === 'undo') { W.ops.filter((o) => o.region === t.dataset.id).forEach((o) => delete W.accepted[o.key]); touch(); }
  else if (a === 'acceptclean') { const n0 = W.ops.filter(accepted).length; W.ops.filter((o) => !blocking(o)).forEach((o) => (W.accepted[o.key] = true)); toast((W.ops.filter(accepted).length - n0) + ' operations accepted; flagged ones wait for you.'); touch(); }
  else if (a === 'resetwb') { buildWorkbench(); renderAll(); }
  else if (a === 'plate') { const o = W.ops.find((x) => x.key === t.dataset.key); if (o) { usePlate(o, +t.dataset.plate); touch(); } }
  else if (a === 'dlcsv') download(csv(), stem(current?.name) + '_setup_sheet.csv', 'text/csv');
  else if (a === 'dljson') download(jsonOut(), stem(current?.name) + '_setup_sheet.json', 'application/json');
});
document.addEventListener('change', (e) => {
  const t = e.target, W = ONTO.wb; if (!W) return;
  if (t.dataset.act === 'srcpick') {
    const row = W.rows.find((r) => r.id === t.dataset.id);
    const v = t.value === 'none' ? null : ONTO.lib.regions.find((x) => x.id === t.value) || ONTO.virt?.get(t.value) || null;
    if (v === row.v) delete W.overrides[row.id]; else W.overrides[row.id] = v;
    W.ops.filter((o) => o.region === row.id).forEach((o) => delete W.accepted[o.key]);
    makeOps(row); ONTO.sel = row.id; touch();
  }
  if (t.dataset.accept) { if (t.checked) W.accepted[t.dataset.accept] = true; else delete W.accepted[t.dataset.accept]; touch(); }
  if (t.dataset.edit) { const o = W.ops.find((x) => x.key === t.dataset.key), v = parseFloat(t.value); if (o && Number.isFinite(v)) { o[t.dataset.edit] = v; o.basis = 'Edited by you · ' + o.basis.replace(/^Edited by you · /, ''); touch(); } }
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

// ---- hover tooltip and region inspector, with the setup of the region ----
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
  const b = r && k === 'sview' ? ONTO.bind?.get(r.id) : null; if (b) parts.push('setup ' + vid(b.v) + ' ' + b.v.name);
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
  const u = k === 'tview' ? ONTO.tgtUnitMm || 1 : ONTO.srcUnitMm || 1, kind = r.kind || kindOf(r, u), size = sizeOf(r, u, kind), dep = depthOf(r, u);
  const rows = [['Function', fname(m, r)], ['Family', FAM[kind]], ['HAI region', O.haiName(r)], ['faces', r.faces.length + ' (' + r.faces.slice(0, 8).join(', ') + (r.faces.length > 8 ? ', …' : '') + ')']];
  if (size != null) rows.push(['size', (kind === 'radius' ? 'R' : HOLE.has(kind) ? 'Ø' : 'w ') + fm(size, 2) + ' mm']);
  if (dep != null) rows.push(['depth', fm(dep, 2) + ' mm']);
  const p = pairOf(k, h.face); if (p) rows.push(['HAI pair', p.label + ' · score ' + p.score.toFixed(3)]);
  let extra = '';
  const b = k === 'sview' ? ONTO.bind?.get(r.id) : null;
  if (b) extra = '<div class="chg on"><b>Known setup: ' + escH(vid(b.v) + ' ' + b.v.name) + '</b><br>' + b.v.ops.map((o) => escH(o.op + ' · ' + toolOf(o).name)).join('<br>') + '</div>';
  else if (k === 'sview' && ONTO.ready) extra = '<div class="chg">No known setup on this region.</div>';
  if (k === 'tview' && ONTO.wb && p) { const os = ONTO.wb.ops.filter((x) => x.region === p.label); extra = os.length ? '<div class="chg on"><b>Proposed operations (' + escH(p.label) + ')</b><br>' + os.map((x) => escH(x.op + ' · ' + x.tool_name + (x.rpm ? ' · ' + x.rpm + ' rpm' : '')) + (accepted(x) ? ' ✓' : '')).join('<br>') + '</div>' : ''; }
  el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + (k === 'tview' ? 'New part · ' : 'Known part · ') + escH(part.name) + '</div><h4>' + escH(sideId(k, r)) + '</h4>' + extra
    + '<table>' + rows.map(([a, b2]) => '<tr><td>' + escH(a) + '</td><td>' + escH(b2) + '</td></tr>').join('') + '</table>';
  placeInsp(k);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-act=closeinsp]')) $('insp').style.display = 'none'; });

// ==== Demo 05: setup simulation (step 5) ================================================================================
// Known part: its real NC programs (plate runs 1-20, box OP1-OP5, cover) are read by the server, placed on the part, and
// played back setup by setup and tool by tool, with the part turned to the setup's spindle direction and held in a vise.
// New part: the setups proposed in step 4 (Top / Bottom / Side) with the same vise, the regions each setup machines and
// its operations. No toolpath is drawn on the new part: paths are regenerated in CAM; the setup is what carries over.
//
// Placing a program on the part (registration): the program's side name says which face of the part looks at the
// spindle (Top/Cavity side: the thin axis, Front/Back: the middle axis, Left/Right: the long axis). The app tries the 8
// rotations about that axis with a sign, and 5 work zeros (the 4 corners and the centre of that face, Z0 on the face),
// and keeps the one that puts the most cut points inside the part's box (grown by the tool radius). It is a fit, shown
// as such in the panel.
const SIM = { on: false, side: 'source', progs: [], cache: new Map(), fixtures: [], setups: [], cur: 0, tool: -1, playing: false, run: 1, rapids: false, busy: null, err: null, fitInfo: null, tSetups: [], tCur: 0 };
const PART_OF = { PLATE: 'plate', BOX: 'box', COVER: 'cover' };
const VISE_FOR = { plate: /DL800/i, box: /3800V/i, cover: /D810/i }; // assumed: the data does not say which vise held which part
const TOOL_COL = [[230, 57, 70], [42, 157, 143], [29, 120, 230], [255, 159, 28], [142, 68, 173], [0, 180, 216], [214, 40, 140], [124, 181, 24], [244, 162, 97], [92, 78, 229], [193, 18, 31], [6, 214, 160], [58, 134, 255], [251, 86, 7], [131, 56, 236], [255, 190, 11], [33, 158, 188]];
const SLICES = 8; // a tool's path is drawn in this many slices during playback
const sideAxis = (side) => { const s = String(side || 'Top').toLowerCase();
  return /front|back/.test(s) ? { ax: 1, pref: /back/.test(s) ? 1 : -1 } : /left|right/.test(s) ? { ax: 2, pref: /right/.test(s) ? 1 : -1 } : { ax: 0, pref: /bottom/.test(s) ? -1 : 1 }; };
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross3 = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
const unitAx = (i, s = 1) => [0, 1, 2].map((k) => (k === i ? s : 0));

async function simEnter() {
  SIM.on = true; SIM.err = null;
  await Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'sync', on: false }))); // each part keeps its own setup view
  if (!SIM.progs.length) {
    SIM.busy = 'Reading the NC programs…'; renderPanel();
    try { const [l, f] = await Promise.all([api('/api/nc/list'), api('/api/fixtures')]); SIM.progs = l.programs || []; SIM.fixtures = f || []; if (l.error) SIM.err = l.error; }
    catch (e) { SIM.err = e.message; }
    SIM.busy = null;
  }
  buildSourceSetups(); buildTargetSetups();
  renderPanel(); renderDrawer();
  if (SIM.side === 'source') await showSourceSetup(SIM.cur); else await showTargetSetup(SIM.tCur);
  await showTargetSetup(SIM.tCur, true);
}
async function simExit() {
  if (!SIM.on) return; SIM.on = false; SIM.playing = false;
  await Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => Promise.all([tell(k, { cmd: 'pathsClear' }), tell(k, { cmd: 'fixtureClear' })])));
  await Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'sync', ...camOpts() })));
  if (frames.tview.ready) await tell('tview', { cmd: 'focus', index: null });
}
const partKey = () => PART_OF[ONTO.lib?.id] || null;
function buildSourceSetups() {
  const pk = partKey(); SIM.setups = [];
  if (!pk) return;
  const ps = SIM.progs.filter((p) => p.part === pk);
  if (pk === 'plate') { const p = ps.find((x) => x.run === SIM.run) || ps[0]; if (p) SIM.setups = [{ ...p, label: 'OP1 · Top (run ' + (p.run ?? 1) + ' of ' + ps.length + ')' }]; }
  else SIM.setups = ps.map((p) => ({ ...p }));
  SIM.cur = Math.min(SIM.cur, Math.max(0, SIM.setups.length - 1));
}
// target setups: the step 4 rows grouped by their setup (Top / Bottom / Side), with the accepted operations (or all of them)
function buildTargetSetups() {
  const W = ONTO.wb; SIM.tSetups = [];
  if (!W) return;
  const by = new Map();
  for (const r of W.rows) { const ops = W.ops.filter((o) => o.region === r.id && o.tool_name && o.op !== 'No source setup'); if (!ops.length) continue;
    if (!by.has(r.setup)) by.set(r.setup, { name: r.setup, rows: [], ops: [] }); const g = by.get(r.setup); g.rows.push(r); g.ops.push(...ops); }
  SIM.tSetups = [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const g of SIM.tSetups) { const acc = g.ops.filter(accepted); g.shown = acc.length ? acc : g.ops; g.time = g.shown.reduce((a, o) => a + (o.time || 0), 0); g.accepted = acc.length; }
  SIM.tCur = Math.min(SIM.tCur, Math.max(0, SIM.tSetups.length - 1));
}
async function program(file) {
  if (!SIM.cache.has(file)) SIM.cache.set(file, api('/api/nc/program?file=' + encodeURIComponent(file)).catch((e) => { SIM.cache.delete(file); throw e; }));
  return SIM.cache.get(file);
}
// part box in the viewer (model units: mm for STEP mm), the part's axes sorted by size: [thin, middle, long]
async function partFrame(k) {
  const b = await tell(k, { cmd: 'bbox' }); const ext = [0, 1, 2].map((i) => b.max[i] - b.min[i]);
  return { min: b.min, max: b.max, ext, order: [0, 1, 2].sort((i, j) => ext[i] - ext[j]), c: [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2) };
}
// fit the program's work frame onto the part (see the header of this section)
// the known part's round holes from HAI's region facts (concave cylinders), in the viewer's units (mm)
function partHoles() {
  const m = ONTO.src, k = ONTO.srcUnitMm || 1; if (!m) return [];
  const out = [];
  for (const r of m.reg.regions) for (const x of r.facts.surfaces || []) if (x.kind === 'cylinder' && x.concave && x.axis && x.point && x.radius) out.push({ p: x.point.map((v) => v * k), a: x.axis, r: x.radius * k });
  return out;
}
function fitProgram(P, pf, side) {
  const u = P.unitMm, { ax, pref } = sideAxis(side), upIdx = pf.order[ax], other = pf.order.filter((i) => i !== upIdx);
  const pts = []; for (const o of P.ops) { const r = (o.dia || 0) * u / 2; for (const p of o.cut) for (let i = 0; i < p.length; i += 3 * Math.max(1, Math.floor(p.length / 600))) pts.push([p[i] * u, p[i + 1] * u, p[i + 2] * u, r]); }
  const holes = partHoles().filter((h) => Math.abs(h.a[upIdx]) > 0.99); // holes the spindle of this setup can reach
  let best = null; const cands = [];
  for (const s of [1, -1]) for (const xi of other) for (const xs of [1, -1]) {
    const Z = unitAx(upIdx, s), X = unitAx(xi, xs), Y = cross3(Z, X); // part-frame directions of machine X, Y, Z
    const faceZ = s > 0 ? pf.max[upIdx] : pf.min[upIdx];
    const corners = []; const yi = other.find((i) => i !== xi);
    for (const a of [pf.min[xi], pf.max[xi]]) for (const c of [pf.min[yi], pf.max[yi]]) corners.push([a, c]);
    corners.push([pf.c[xi], pf.c[yi]]);
    for (const [ox, oy] of corners) {
      const o = [0, 0, 0]; o[xi] = ox; o[yi] = oy; o[upIdx] = faceZ;
      let inside = 0; const hit = new Uint16Array(holes.length);
      for (const [x, y, z, r] of pts) {
        const q = [0, 1, 2].map((k) => o[k] + X[k] * x + Y[k] * y + Z[k] * z), g = r + 1.5;
        if ([0, 1, 2].every((k) => q[k] >= pf.min[k] - g && q[k] <= pf.max[k] + g)) inside++;
        // a cut point inside a hole of the part (within its radius from the axis) supports this placement
        for (let h = 0; h < holes.length; h++) { const H = holes[h], w = [q[0] - H.p[0], q[1] - H.p[1], q[2] - H.p[2]], t = w[0] * H.a[0] + w[1] * H.a[1] + w[2] * H.a[2];
          if (Math.hypot(w[0] - t * H.a[0], w[1] - t * H.a[1], w[2] - t * H.a[2]) < H.r + 0.3) hit[h]++; }
      }
      const holesHit = holes.length ? [...hit].filter((n) => n >= 3).length / holes.length : 0;
      const score = inside / (pts.length || 1) + holesHit + (s === pref ? 0.02 : 0);
      cands.push({ score, X, Y, Z, o, inside: inside / (pts.length || 1), holesHit, holes: holes.length, xi, yi, upIdx });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  best = cands[0] || null;
  // The corners and centre of the finished part are only a first guess for the program's origin (G54 is often set on the
  // stock, a few mm outside the finished part). Register the program's hole features onto the HAI holes: the spot,
  // drill and tap plunges and the circles milled by interpolation, matched to the hole axes in the setup plane. The
  // closest few first guesses are refined and the one that lands the most features (then the smallest residual) wins.
  const feats = holeFeatures(P), H2 = (c) => holes.map((h) => ({ x: h.p[c.xi], y: h.p[c.yi], r: h.r }));
  if (feats.length >= 2 && holes.length) {
    let top = null;
    for (const c of cands.slice(0, 8)) {
      const R = registerFeatures(c, feats, H2(c), u);
      if (R && (!top || R.n > top.R.n || (R.n === top.R.n && R.rms < top.R.rms))) top = { c, R };
    }
    if (top && top.R.n >= 2) best = applyRegistration(top.c, top.R);
  }
  if (best) best.feats = feats.length;
  return best;
}
// hole features of a program, in its own frame (program units): plunges (a cut that only moves along Z: canned cycles,
// spot, drill, tap) and closed circles (circular interpolation of a hole or a bore with an end mill)
function holeFeatures(P) {
  const out = [];
  P.ops.forEach((o, ti) => {
    for (const p of o.cut) {
      const n = p.length / 3;
      if (n === 2 && Math.abs(p[0] - p[3]) < 1e-4 && Math.abs(p[1] - p[4]) < 1e-4 && p[5] < p[2]) { out.push({ x: p[0], y: p[1], kind: 'plunge', tool: ti }); continue; }
      if (n < 12) continue;
      let cx = 0, cy = 0; for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; } cx /= n; cy /= n;
      const rs = []; for (let i = 0; i < p.length; i += 3) rs.push(Math.hypot(p[i] - cx, p[i + 1] - cy));
      const m = rs.reduce((a, v) => a + v, 0) / n, sd = Math.sqrt(rs.reduce((a, v) => a + (v - m) ** 2, 0) / n);
      const closed = Math.hypot(p[0] - p[p.length - 3], p[1] - p[p.length - 2]) < Math.max(0.15 * m, 0.01);
      if (m > 0 && closed && sd / m < 0.04) out.push({ x: cx, y: cy, kind: 'circle', tool: ti, r: m });
    }
  });
  // one feature per position (a spot, a drill and a tap at the same hole count once)
  return out.filter((f, i) => !out.slice(0, i).some((g) => Math.hypot(f.x - g.x, f.y - g.y) < 1e-3));
}
// iterative closest point in the setup plane: rotation (at most 3°) and translation that bring the program's hole
// features onto the part's hole axes; the matching gate narrows from 6 mm to 1.5 mm
function registerFeatures(c, feats, holes, u) {
  const map = (f) => ({ x: c.o[c.xi] + (c.X[c.xi] * f.x + c.Y[c.xi] * f.y) * u, y: c.o[c.yi] + (c.X[c.yi] * f.x + c.Y[c.yi] * f.y) * u });
  const base = feats.map(map);
  let th = 0, tx = 0, ty = 0, pairs = [], cx = 0, cy = 0;
  for (const gate of [6, 6, 4, 3, 2, 1.5, 1.5, 1.5]) {
    const cs = Math.cos(th), sn = Math.sin(th);
    const cur = base.map((q) => ({ x: cs * (q.x - cx) - sn * (q.y - cy) + cx + tx, y: sn * (q.x - cx) + cs * (q.y - cy) + cy + ty }));
    pairs = [];
    cur.forEach((q, i) => { let b = null, bd = gate; for (const h of holes) { const d = Math.hypot(q.x - h.x, q.y - h.y); if (d < bd) { bd = d; b = h; } } if (b) pairs.push([base[i], b]); });
    if (pairs.length < 2) return pairs.length ? { th: 0, tx: pairs[0][1].x - pairs[0][0].x, ty: pairs[0][1].y - pairs[0][0].y, cx: 0, cy: 0, n: 1, rms: 0, of: feats.length } : null;
    // 2D Kabsch about the centroid of the matched program features
    const n = pairs.length, ax = pairs.reduce((a, [q]) => a + q.x, 0) / n, ay = pairs.reduce((a, [q]) => a + q.y, 0) / n,
      bx = pairs.reduce((a, [, h]) => a + h.x, 0) / n, by = pairs.reduce((a, [, h]) => a + h.y, 0) / n;
    let sxx = 0, sxy = 0; for (const [q, h] of pairs) { const px = q.x - ax, py = q.y - ay, hx = h.x - bx, hy = h.y - by; sxx += px * hx + py * hy; sxy += px * hy - py * hx; }
    th = Math.atan2(sxy, sxx); if (Math.abs(th) > 3 * Math.PI / 180) th = 0;
    cx = ax; cy = ay; tx = bx - ax; ty = by - ay;
  }
  const cs = Math.cos(th), sn = Math.sin(th);
  const res = pairs.map(([q, h]) => Math.hypot(cs * (q.x - cx) - sn * (q.y - cy) + cx + tx - h.x, sn * (q.x - cx) + cs * (q.y - cy) + cy + ty - h.y));
  return { th, tx, ty, cx, cy, n: pairs.length, rms: Math.sqrt(res.reduce((a, v) => a + v * v, 0) / res.length), max: Math.max(...res), of: feats.length };
}
// the registration applied to the program frame: origin moved and rotated in the setup plane, axes rotated
function applyRegistration(c, R) {
  const cs = Math.cos(R.th), sn = Math.sin(R.th), o = c.o.slice(), X = c.X.slice(), Y = c.Y.slice();
  const rot = (v, pivot) => { const x = v[c.xi] - pivot[0], y = v[c.yi] - pivot[1]; return [cs * x - sn * y + pivot[0], sn * x + cs * y + pivot[1]]; };
  const [ox, oy] = rot(o, [R.cx, R.cy]); o[c.xi] = ox + R.tx; o[c.yi] = oy + R.ty;
  const [xx, xy] = rot(X, [0, 0]), [yx, yy] = rot(Y, [0, 0]); X[c.xi] = xx; X[c.yi] = xy; Y[c.xi] = yx; Y[c.yi] = yy;
  const shift = Math.hypot(o[c.xi] - c.o[c.xi], o[c.yi] - c.o[c.yi]);
  return { ...c, o, X, Y, reg: { n: R.n, of: R.of, rms: R.rms, max: R.max, deg: R.th * 180 / Math.PI, shift } };
}
const place = (F, u, x, y, z) => [0, 1, 2].map((k) => F.o[k] + (F.X[k] * x + F.Y[k] * y + F.Z[k] * z) * u);
function groupsFor(P, F, setupIdx) {
  const u = P.unitMm, out = [];
  P.ops.forEach((o, ti) => {
    const col = TOOL_COL[ti % TOOL_COL.length], polys = o.cut.map((p) => { const q = []; for (let i = 0; i < p.length; i += 3) q.push(...place(F, u, p[i], p[i + 1], p[i + 2])); return q; });
    // slices of the tool's path, by order, for the progressive drawing
    const n = Math.min(SLICES, polys.length) || 1, per = Math.ceil(polys.length / n);
    for (let k = 0; k < n; k++) out.push({ key: setupIdx + ':' + ti + ':' + k, color: col, polys: polys.slice(k * per, (k + 1) * per) });
    const rp = o.rapid.map((p) => { const q = []; for (let i = 0; i < p.length; i += 3) q.push(...place(F, u, p[i], p[i + 1], p[i + 2])); return q; });
    out.push({ key: setupIdx + ':' + ti + ':r', color: [150, 150, 150], polys: rp, hidden: true });
  });
  return out;
}
const keysUpTo = (S, ti, slice = SLICES) => { const out = []; S.prog.ops.forEach((o, i) => { if (i < ti) { for (let k = 0; k < SLICES; k++) out.push(SIM.cur + ':' + i + ':' + k); if (SIM.rapids) out.push(SIM.cur + ':' + i + ':r'); }
  else if (i === ti) { for (let k = 0; k < slice; k++) out.push(SIM.cur + ':' + i + ':' + k); if (SIM.rapids) out.push(SIM.cur + ':' + i + ':r'); } }); return out; };
// the view and the vise of a setup: look down the spindle (machine Z), a little tilted so the part reads as 3D
async function stage(k, pf, Z, X, viseRe) {
  const tilt = [0, 1, 2].map((i) => Z[i] * 1 + X[i] * -0.35 + cross3(Z, X)[i] * -0.45), L = Math.hypot(...tilt), dir = tilt.map((v) => v / L);
  const size = Math.max(...pf.ext);
  await tell(k, { cmd: 'setCam', target: pf.c, dir, up: cross3(Z, X), size: size * 1.15 }); // up on screen: machine Y
  const fx = SIM.fixtures.find((f) => viseRe.test(f.name) || viseRe.test(f.label));
  if (!fx) { await tell(k, { cmd: 'fixtureClear' }); return null; }
  // the jaws close across the part: travel along the part's in-plane axis that is shorter
  const inPlane = [0, 1, 2].filter((i) => Math.abs(Z[i]) < 0.5), shortIdx = inPlane.sort((a, b) => pf.ext[a] - pf.ext[b])[0];
  const upIdx = Z.findIndex((v) => Math.abs(v) > 0.5), s = Z[upIdx], h = pf.ext[upIdx], grip = Math.min(h * 0.35, 12);
  const bottom = s > 0 ? pf.min[upIdx] : pf.max[upIdx];
  const at = pf.c.slice(); at[upIdx] = bottom + s * grip;
  const r = await tell(k, { cmd: 'fixture', url: '/models/' + fx.id + '.scs', up: Z, travel: unitAx(shortIdx), at });
  return { ...fx, r };
}
async function showSourceSetup(i) {
  SIM.cur = i; SIM.tool = -1; SIM.playing = false; SIM.err = null;
  const S = SIM.setups[i]; if (!S) { renderPanel(); return; }
  SIM.busy = 'Reading ' + S.file + '…'; renderPanel();
  try {
    const P = await program(S.file), pf = await partFrame('sview');
    const F = fitProgram(P, pf, S.side); S.prog = P; S.fit = F;
    await tell('sview', { cmd: 'pathsClear' });
    await tell('sview', { cmd: 'paths', groups: groupsFor(P, F, i) });
    await tell('sview', { cmd: 'pathsShow', keys: keysUpTo(S, P.ops.length - 1) }); // the whole program first
    S.vise = await stage('sview', pf, F.Z, F.X, VISE_FOR[partKey()] || /3800V/);
  } catch (e) { SIM.err = e.message; }
  SIM.busy = null; renderPanel(); renderDrawer();
}
async function showTargetSetup(i, quiet) {
  SIM.tCur = i; const G = SIM.tSetups[i]; if (!G || !frames.tview.ready) return;
  const pf = await partFrame('tview'), T = ONTO.tgt?.reg.parts[0];
  const ax = (T?.main_axis || [0, 0, 1]).map(Math.abs); const mi = ax.indexOf(Math.max(...ax));
  let Z = unitAx(mi, /Bottom/.test(G.name) ? -1 : 1);
  if (/Side/.test(G.name)) { // the side the setup's regions open to: the mean of their axes, snapped to a part axis
    const acc = [0, 0, 0]; for (const r of G.rows) { const a = r.t?.facts?.axis || r.t?.n; if (a) a.forEach((v, k) => (acc[k] += Math.abs(v))); }
    acc[mi] = 0; const k = acc.indexOf(Math.max(...acc)); Z = unitAx(k, 1);
  }
  const X = unitAx([0, 1, 2].filter((k) => !Z[k]).sort((a, b) => pf.ext[b] - pf.ext[a])[0]);
  // colour the regions of this setup with their pair colours, the rest neutral
  const regs = G.rows.map((r) => ({ faces: r.pair ? r.pair.target.faces : (mapping.bulk?.added?.[+r.id.slice(1) - 1]?.faces || []), color: r.pair?.color || '#8a96a8' }));
  await tell('tview', { cmd: 'regions', body: mapping.bodies[1], regions: regs });
  G.vise = await stage('tview', pf, Z, X, VISE_FOR[partKey()] || /3800V/);
  if (!quiet) { renderPanel(); renderDrawer(); }
}
async function play() {
  const S = SIM.setups[SIM.cur]; if (!S?.prog) return;
  SIM.playing = true; renderPanel();
  for (let ti = 0; ti < S.prog.ops.length && SIM.playing; ti++) {
    SIM.tool = ti; renderPanel(); renderDrawer();
    for (let k = 1; k <= SLICES && SIM.playing; k++) { await tell('sview', { cmd: 'pathsShow', keys: keysUpTo(S, ti, k) }); await new Promise((r) => setTimeout(r, 180)); }
    await new Promise((r) => setTimeout(r, 350));
  }
  SIM.playing = false; renderPanel(); renderDrawer();
}
async function showTool(ti) { const S = SIM.setups[SIM.cur]; if (!S?.prog) return; SIM.playing = false; SIM.tool = ti; await tell('sview', { cmd: 'pathsShow', keys: keysUpTo(S, ti) }); renderPanel(); renderDrawer(); }
const fmin = (m) => (m == null ? '–' : m < 1 ? Math.round(m * 60) + ' s' : fm(m, 1) + ' min');
const inch = (v) => (v == null ? '–' : fm(v, 3) + '″');
function panel5() {
  let h = '<h2>5 · Simulate the setups</h2>' + strip(5)
    + '<div class="how"><b>An example of how it could be used.</b> The known part’s NC programs are played back on it: setup by setup, tool by tool, with the part held in a vise and seen from the spindle. On the new part the proposed setups show which regions each setup machines and with which operations. Toolpaths are not transferred: they are regenerated in CAM. The setup, the tools and the tested settings are what carry over.</div>';
  if (SIM.err) h += '<div class="errbox">' + escH(SIM.err) + '</div>';
  if (SIM.busy) h += '<div class="note">' + escH(SIM.busy) + '</div>';
  h += '<div class="row wrap" style="margin:6px 0"><button class="btn' + (SIM.side === 'source' ? '' : ' sec') + '" data-act="simside" data-s="source">Known part · NC playback</button><button class="btn' + (SIM.side === 'target' ? '' : ' sec') + '" data-act="simside" data-s="target">New part · proposed setups</button></div>';
  if (SIM.side === 'source') {
    const pk = partKey();
    if (!pk) return h + '<div class="warnbox">The known part has no NC programs here.</div>';
    if (pk === 'plate') { const runs = SIM.progs.filter((p) => p.part === 'plate'); h += '<div class="card"><h3>Plate run</h3><label class="fld">The 20 plate programs are one setup with different tool lengths, speeds and feeds <select data-act="simrun">' + runs.map((p) => '<option value="' + p.run + '"' + (p.run === SIM.run ? ' selected' : '') + '>Run ' + p.run + (SETUP?.doe?.[p.run] ? ' · ' + SETUP.doe[p.run].length + ' tool, ' + SETUP.doe[p.run].speed.toLowerCase() + ' speed, ' + SETUP.doe[p.run].feed.toLowerCase() + ' feed' : '') + '</option>').join('') + '</select></label></div>'; }
    h += '<div class="card"><h3>Setups of ' + escH(ONTO.lib.name) + '</h3><div class="setlist">' + SIM.setups.map((S, i) => '<button class="setbtn' + (i === SIM.cur ? ' on' : '') + '" data-act="simsetup" data-i="' + i + '"><b>' + escH(S.label) + '</b><small>' + escH(S.file) + (S.prog ? ' · ' + S.prog.ops.length + ' tools · ' + fmin(S.prog.time) : '') + '</small></button>').join('') + '</div></div>';
    const S = SIM.setups[SIM.cur];
    if (S?.prog) {
      h += '<div class="card"><h3>' + escH(S.label) + '</h3><div class="row wrap"><button class="btn sm" data-act="simplay">' + (SIM.playing ? 'Playing…' : '▶ Play') + '</button><button class="btn sm sec" data-act="simstop">■ Stop</button><button class="btn sm sec" data-act="simall">Whole program</button><label class="check"><input type="checkbox" data-act="simrapids"' + (SIM.rapids ? ' checked' : '') + '> Rapid moves</label></div>'
        + '<div class="small mut" style="margin-top:4px">Placed on the part by fit: ' + Math.round(S.fit.inside * 100) + '% of the cut points fall on the part (grown by the tool radius)' + (S.fit.reg ? ', then registered on the HAI holes: ' + S.fit.reg.n + ' of ' + S.fit.reg.of + ' hole features of the program land on a hole axis (residual ' + fm(S.fit.reg.rms, 2) + ' mm rms, ' + fm(S.fit.reg.max, 2) + ' mm max; moved ' + fm(S.fit.reg.shift, 1) + ' mm' + (Math.abs(S.fit.reg.deg) > 0.01 ? ', turned ' + fm(S.fit.reg.deg, 2) + '°' : '') + ' from the first guess)' : S.fit.holes ? ', paths enter ' + Math.round(S.fit.holesHit * S.fit.holes) + ' of its ' + S.fit.holes + ' hole faces this spindle reaches (HAI facts); no hole features to register on' : '') + ' · spindle along ' + ['X', 'Y', 'Z'][S.fit.Z.findIndex((v) => v)] + (S.fit.Z.find((v) => v) > 0 ? '+' : '−') + ' of the part · ' + (S.vise ? escH(S.vise.label) + ' (assumed)' : 'no vise model') + '</div>'
        + '<table class="cmpt" style="margin-top:6px"><tr><th></th><th>Tool</th><th>rpm</th><th>ipm</th><th>Depth</th><th>Time</th></tr>' + S.prog.ops.map((o, i) => '<tr class="simrow' + (i === SIM.tool ? ' on' : '') + '" data-act="simtool" data-i="' + i + '"><td><i class="sw" style="background:rgb(' + TOOL_COL[i % TOOL_COL.length].join(',') + ')"></i></td><td><b>T' + o.tool + '</b> ' + escH(o.name) + '<div class="small mut">' + escH(o.kind) + ' · Ø' + inch(o.dia) + '</div></td><td>' + (o.rpm ?? '–') + '</td><td>' + (o.feed ?? '–') + '</td><td>' + (o.zMin != null ? inch(-o.zMin) : '–') + '</td><td>' + fmin(o.time) + '</td></tr>').join('')
        + '<tr><td></td><td><b>Total</b></td><td></td><td></td><td></td><td><b>' + fmin(S.prog.time) + '</b></td></tr></table>'
        + '<div class="small mut">Times are estimated from path length and feed (rapids at 400 ipm), not measured.</div></div>';
    }
  } else {
    if (!ONTO.wb) return h + '<div class="note">Finish step 4 first.</div>';
    if (!SIM.tSetups.length) return h + '<div class="note">No operation with a known source: nothing to set up.</div>';
    h += '<div class="card"><h3>Proposed setups for ' + escH(current?.name || 'the new part') + '</h3><div class="setlist">' + SIM.tSetups.map((G, i) => '<button class="setbtn' + (i === SIM.tCur ? ' on' : '') + '" data-act="simtsetup" data-i="' + i + '"><b>' + escH(G.name) + '</b><small>' + G.rows.length + ' regions · ' + G.shown.length + ' operations' + (G.accepted ? ' (accepted)' : ' (proposed)') + ' · ~' + fmin(G.time) + '</small></button>').join('') + '</div></div>';
    const G = SIM.tSetups[SIM.tCur];
    if (G) {
      const tools = new Map(); for (const o of G.shown) { const k = o.tool_name + '|' + o.length; if (!tools.has(k)) tools.set(k, { name: o.tool_name, length: o.length, stick: o.stickout_in, ops: [] }); tools.get(k).ops.push(o); }
      h += '<div class="card"><h3>' + escH(G.name) + '</h3><div class="small mut">' + (G.vise ? escH(G.vise.label) + ' (assumed, as on the known part)' : 'no vise model') + ' · regions of this setup in their pair colours</div>'
        + '<table class="cmpt" style="margin-top:6px"><tr><th>Tool</th><th>Operations</th><th>Time</th></tr>' + [...tools.values()].map((t) => '<tr><td><b>' + escH(t.name) + '</b><div class="small mut">' + escH(t.length) + (t.stick ? ' (' + t.stick + '″)' : '') + '</div></td><td class="small">' + t.ops.map((o) => escH(o.region + ' ' + o.op) + (o.rpm ? ' · ' + o.rpm + ' rpm / ' + o.ipm + ' ipm' : '') + (o.flags?.length ? ' · ' + o.flags.map((f) => (FLAG[f] || ['', f])[1]).join(', ') : '')).join('<br>') + '</td><td>' + fmin(t.ops.reduce((a, o) => a + (o.time || 0), 0)) + '</td></tr>').join('') + '</table>'
        + '<div class="note" style="margin-top:6px">From the source: the tool, stick-out and tested setting per operation (step 4). In CAM: the toolpaths, from these operations, for this part.</div></div>';
    }
  }
  return h;
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]'); if (!t || !SIM.on) return;
  const a = t.dataset.act;
  if (a === 'simside') { SIM.side = t.dataset.s; SIM.playing = false; renderPanel(); if (SIM.side === 'source') await showSourceSetup(SIM.cur); else await showTargetSetup(SIM.tCur); }
  else if (a === 'simsetup') await showSourceSetup(+t.dataset.i);
  else if (a === 'simtsetup') await showTargetSetup(+t.dataset.i);
  else if (a === 'simplay') { if (!SIM.playing) play(); }
  else if (a === 'simstop') { SIM.playing = false; renderPanel(); }
  else if (a === 'simall') { const S = SIM.setups[SIM.cur]; SIM.playing = false; SIM.tool = -1; if (S?.prog) await tell('sview', { cmd: 'pathsShow', keys: keysUpTo(S, S.prog.ops.length - 1) }); renderPanel(); }
  else if (a === 'simtool') await showTool(+t.dataset.i);
});
document.addEventListener('change', async (e) => {
  const t = e.target; if (!SIM.on) return;
  if (t.dataset.act === 'simrun') { SIM.run = +t.value; buildSourceSetups(); await showSourceSetup(0); }
  if (t.dataset.act === 'simrapids') { SIM.rapids = t.checked; const S = SIM.setups[SIM.cur]; if (S?.prog) await tell('sview', { cmd: 'pathsShow', keys: keysUpTo(S, SIM.tool < 0 ? S.prog.ops.length - 1 : SIM.tool) }); }
});

// ---- boot ----
renderAll();
