import { createCamLink } from './camlink.js';
import * as O from './ontology.js';
// state of the ontology steps (Demo 02, see the end of this file)
const ONTO = { step: 1, episode: null, vocabs: {}, rulebooks: {}, lib: null, rb: null, models: new Map(), src: null, tgt: null, connected: false,
  busy: false, rmap: null, use: {}, inputs: {}, mode: 'scripted', llm: false, llmModel: null, results: null, openIdx: null, hlConcept: null, ont: true, showJson: false, factsErr: null };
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


// ==== Demo 02: the ontology demo v3 flow on live HAI regions ==========================================================
// Six steps as in the ontology concept demo v3: 1 part (external) · 2 HAI similar part + region mapping · 3 vocabulary
// (external) · 4 Ontology Connector (HAI, proposed) · 5 rulebook mapped by an LLM (scripted or live) · 6 checks (app).
// Steps 1-2 are Demo 01. From step 4 on, HAI also lists every region of both parts with its facts (/api/facts), the
// connector (src/ontology.js) tags them with the vocabulary's concepts, and the checks run on the target.
const VOCABS = ['machining-nist', 'machining-expert', 'machining-basic', 'sheetmetal', 'inspection-planning', 'injection-moulding'];
const RULEBOOKS = ['machining-public-dfm-nist', 'machining-public-dfm', 'machining-shop-and-expert', 'sheetmetal-public-dfm',
  'sheetmetal-shop-sendcutsend', 'inspection-planning-example', 'injection-moulding-example'];
const EPISODES = {
  machining: { name: 'Machining · NIST test parts', vocab: 'machining-nist', rulebook: 'machining-public-dfm-nist', lib: 'nist', target: 'nist_ctc_02_asme1_ap242-e2.stp' },
  sheetmetal: { name: 'Sheet metal · IoT chassis', vocab: 'sheetmetal', rulebook: 'sheetmetal-public-dfm', lib: 'sheetmetal', target: 'chassis_cover.step' },
};
const ST_COL = { pass: '#1e9e5a', warn: '#d68a00', fail: '#d6372f', needs_info: '#6b4fd8' };
const ST_LAB = { pass: 'Pass', warn: 'Warn', fail: 'Fail', needs_info: 'Needs info' };
const escH = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const jget = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + u); return r.json(); };
const clone = (o) => JSON.parse(JSON.stringify(o));
function toast(t) { const e = $('toast'); e.textContent = t; e.style.opacity = 1; clearTimeout(toast.t); toast.t = setTimeout(() => (e.style.opacity = 0), 2600); }

const TECH = {
  1: { t: ['HE'], core: 'HOOPS Exchange reads the CAD file (any B-rep format); the HOOPS Converter makes the viewer model.', app: 'The app decides which part is the new job.' },
  2: { t: ['HE', 'HAI'], core: 'SIGNAL v3 shape search finds the known part; region mapping pairs its regions with the new part. Regions carry surface facts, no names.', app: 'Nothing: the app consumes parts, regions and pairs.' },
  3: { t: ['HAI'], core: 'Library format, loader and validation.', app: 'Library content: partners, shops and experts write the JSON.' },
  4: { t: ['HAI'], core: 'Ontology Connector engine (proposed): tags the regions of both parts with concepts and records why.', app: 'Nothing: the app consumes the tagged regions.' },
  5: { t: ['HAI'], core: 'LLM mapping of clauses onto the vocabulary, with validation and an “unmapped” answer.', app: 'Rulebook content: standards, guides and shop limits.' },
  6: { t: ['HVW', 'HAI'], core: 'HAI supplies the connected regions, HOOPS Visualize Web the 3D highlight.', app: 'Check logic, limits, results screens, workflow, waivers.' },
};
const TH = { 1: 'app', 2: 'hoops', 3: 'app', 4: 'hoops', 5: 'hoops', 6: 'app' };
const STEPS = [
  ['Load a part', 'External input · the new job', 'e'],
  ['HAI similar part + regions', 'HAI does this · search and region mapping', 'h'],
  ['Load a vocabulary library', 'External input · JSON from you or a partner', 'e'],
  ['Ontology Connector', 'HAI does this · regions ↔ vocabulary', 'h'],
  ['Load a rulebook, map with LLM', 'Rulebook is external · HAI maps it to the vocabulary', 'h'],
  ['Checks', 'Application · uses the connected result', 'a'],
];
const PIPE = [
  { t: 'Part', s: 'Any CAD file', cls: 'ext', on: [1], who: ['e', 'HE · input'] },
  { t: 'HAI search + region mapping', s: 'Similar part · paired regions + facts', cls: 'hai', on: [2], who: ['h', 'HE + HAI Framework'] },
  { t: 'Vocabulary library', s: 'JSON: concepts, measures', cls: 'ext', on: [3], who: ['e', 'APP / partner content'] },
  { t: 'HAI Ontology Connector', s: 'Regions ↔ vocabulary ↔ rulebook (LLM)', cls: 'hai', on: [4, 5], who: ['h', 'HAI Framework'] },
  { t: 'Rulebook', s: 'Clauses in plain text', cls: 'ext', on: [5], who: ['e', 'APP content'] },
  { t: 'Checks', s: 'Application on top', cls: 'app', on: [6], who: ['a', 'APP · HVW view'] },
];
const strip = (n) => { const x = TECH[n]; return '<div class="strip"><div class="core"><span>' + x.t.map((k) => '<span class="tk ' + k + '">' + k + '</span>').join('')
  + '</span><span class="ow core">HAI Framework</span><span>' + x.core + '</span></div><div class="app"><span class="ow app">APP builds</span><span>' + x.app + '</span></div></div>'; };
document.querySelectorAll('.strip-slot').forEach((el) => (el.outerHTML = strip(+el.dataset.n)));

// ---- state ----
const rulesDone = () => !!ONTO.rb && !!ONTO.rmap && !ONTO.busy && ONTO.rb.rules.every((r) => ONTO.rmap[r.id]);
const done = (n) => [!!current, !!(mapping && mapping.matched && mapping.matched.length), !!ONTO.lib, ONTO.connected, rulesDone(), !!ONTO.results][n - 1];
const lockOf = (n) => n > 1 && !done(n - 1);
function resetOntology() { // the pair changed: the connector and the checks must run again
  ONTO.src = ONTO.tgt = null; ONTO.connected = false; ONTO.results = null; ONTO.hlConcept = null; ONTO.openIdx = null; ONTO.factsErr = null;
  if (ONTO.step > 2) renderAll();
}
function onMappingChanged() { ONTO.connected = false; ONTO.results = null; ONTO.hlConcept = null; renderNavAndSteps(); renderLegend(); }

async function loadOntologyFiles() {
  await Promise.all([
    ...VOCABS.map(async (id) => { ONTO.vocabs[id] = await jget('ontology/libraries/' + id + '.json'); }),
    ...RULEBOOKS.map(async (id) => { ONTO.rulebooks[id] = await jget('ontology/rulebooks/' + id + '.json'); }),
  ]);
}
const conceptLabel = (c) => (ONTO.lib?.concepts?.[c]?.label || c);
function setLib(lib) { ONTO.lib = lib; ONTO.connected = false; ONTO.rmap = null; ONTO.results = null; ONTO.hlConcept = null; ONTO.showJson = false; }
function setRb(rb) { ONTO.rb = rb; ONTO.rmap = null; ONTO.use = {}; ONTO.inputs = {}; ONTO.results = null; ONTO.openIdx = null; }

// ---- step navigation ----
function go(n) {
  while (n > 1 && lockOf(n)) { toast('Finish step ' + (n - 1) + ' first.'); n--; }
  ONTO.step = n; ONTO.hlConcept = null;
  $('insp').style.display = 'none';
  const ep = EPISODES[ONTO.episode || 'machining'];
  if (n === 3 && !ONTO.lib && ONTO.vocabs[ep.vocab]) setLib(clone(ONTO.vocabs[ep.vocab]));
  if (n === 5 && !ONTO.rb && ONTO.rulebooks[ep.rulebook]) setRb(clone(ONTO.rulebooks[ep.rulebook]));
  if (n === 6) { runChecks(); ONTO.openIdx = Object.keys(ONTO.results || {})[0] || null; }
  renderAll();
  if (n === 4 && ONTO.lib && !ONTO.connected && mapping) connect();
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
  }).join('') + '<div class="ofoot"><img src="./brand/hoops-ai-logo-light.png" alt="HOOPS AI" class="brandlight">Regions, pairs and facts are live HOOPS AI 1.2 results for the parts you load. The Ontology Connector is a demo engine in the page (a proposed HAI capability). Vocabularies and rulebooks are samples: load your own JSON in steps 3 and 5.</div>';
}
function renderNav() {
  const n = ONTO.step, ok = done(n);
  $('nav').innerHTML = '<button class="btn sec" data-act="go" data-n="' + (n - 1) + '" ' + (n === 1 ? 'disabled' : '') + '>← Back</button>'
    + (n < 6 ? '<button class="btn" data-act="go" data-n="' + (n + 1) + '" ' + (ok ? '' : 'disabled title="Finish this step first"') + '>Next: ' + STEPS[n][0] + ' →</button>' : '');
}
function renderNavAndSteps() { renderSteps(); renderNav(); }
function renderAll() {
  document.body.dataset.theme = TH[ONTO.step];
  $('bdgTheme').textContent = TH[ONTO.step] === 'hoops' ? 'HOOPS side · HAI Framework' : 'APP side · built by the end app';
  $('bdgMode').textContent = 'LLM: ' + (ONTO.mode === 'live' ? 'live' + (ONTO.llmModel ? ' · ' + ONTO.llmModel : '') : 'scripted');
  $('bdgMode').className = 'badge ' + (ONTO.mode === 'live' ? 'ok' : '');
  document.querySelectorAll('section.stp').forEach((s) => (s.hidden = +s.dataset.step !== ONTO.step));
  $('status').hidden = ONTO.step > 2;
  document.querySelectorAll('[data-act=episode]').forEach((b) => b.classList.toggle('on', b.dataset.ep === ONTO.episode));
  renderPipe(); renderSteps(); renderPanel(); renderNav(); renderLegend(); paintBoth(null); renderOntSwitch();
}
// with / without ontology (toolbar above the viewers): available once the connector has run (step 4)
function renderOntSwitch() {
  $('ontSw').checked = ONTO.ont; $('ontSw').disabled = !ONTO.connected;
  $('ontSwL').classList.toggle('off', !ONTO.connected);
  $('ontSwT').textContent = ONTO.ont ? 'With ontology' : 'Without ontology';
  $('ontHint').textContent = ONTO.connected ? (ONTO.ont ? 'regions read through “' + (ONTO.lib?.name || '') + '”' : 'HAI regions and pairs only') : 'the ontology switch works from step 4 (Ontology Connector)';
}
$('ontSw').addEventListener('change', () => { if (!ONTO.connected) return renderOntSwitch(); ONTO.ont = $('ontSw').checked; ONTO.hlConcept = null; renderAll(); });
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
function renderPanel() {
  const n = ONTO.step, el = document.querySelector('section.stp[data-step="' + n + '"]');
  if (n < 3) return applyFolds();
  const keep = $('panel').scrollTop;
  el.innerHTML = [null, null, null, panel3, panel4, panel5, panel6][n]();
  applyFolds();
  $('panel').scrollTop = keep;
}
// collapsible cards: click a card title to fold it; folded cards stay folded when the panel is drawn again
const FOLDED = new Set();
const cardKey = (c) => (c.closest('section.stp')?.dataset.step || '') + '|' + (c.querySelector(':scope > h3')?.textContent || '').replace(/\d+/g, '#').trim();
function applyFolds() { document.querySelectorAll('#panel .card').forEach((c) => { if (c.querySelector(':scope > h3')) c.classList.toggle('folded', FOLDED.has(cardKey(c))); }); }
document.addEventListener('click', (e) => {
  const h = e.target.closest('#panel .card > h3'); if (!h) return;
  const c = h.parentElement, k = cardKey(c);
  if (FOLDED.has(k)) FOLDED.delete(k); else FOLDED.add(k);
  c.classList.toggle('folded', FOLDED.has(k));
});
// the step list folds to its numbers (button at its top), to give the two viewers more room
let stepsMini = false, stepsWidth = null;
function toggleSteps() {
  const main = document.querySelector('main');
  stepsMini = !stepsMini;
  if (stepsMini) { stepsWidth = main.style.getPropertyValue('--sw'); main.style.setProperty('--sw', '54px'); }
  else if (stepsWidth) main.style.setProperty('--sw', stepsWidth); else main.style.removeProperty('--sw');
  document.body.classList.toggle('stepsmini', stepsMini);
  renderSteps();
}

// ---- step 3: vocabulary ----
function dropzone(kind, samples, cur, rec) {
  return '<div class="drop" data-act="browse" data-kind="' + kind + '"><b>Drop a ' + (kind === 'lib' ? 'vocabulary library' : 'rulebook') + ' .json here</b><br><span class="small">or click to browse</span></div>'
    + '<div class="note" style="margin:10px 0 4px">Or take a sample' + (rec ? ' (the episode\'s is marked ★)' : '') + ':</div><div class="row wrap">'
    + samples.map((x) => '<button class="btn sm ' + (cur && cur.id === x.id ? '' : 'sec') + '" data-act="sample' + kind + '" data-id="' + x.id + '">' + (rec === x.id ? '★ ' : '') + escH(x.name) + '</button>').join('') + '</div>';
}
function panel3() {
  const ep = EPISODES[ONTO.episode || 'machining'];
  let h = '<h2>3 · Load a vocabulary library</h2>' + strip(3)
    + '<div class="how"><b>Outside HAI.</b> A library is a JSON file that names the things an engineer talks about (<i>cavity corner, counterbored hole, bend, flange</i>) and says how each one is found among HAI regions. A partner, a shop or an expert writes it. HAI does not need to know it in advance.</div>'
    + dropzone('lib', VOCABS.map((id) => ONTO.vocabs[id]).filter(Boolean), ONTO.lib, ep.vocab);
  if (ONTO.lib) {
    const L = ONTO.lib;
    h += '<div class="card new" style="margin-top:12px"><h3>' + escH(L.name) + '</h3><div class="note">' + escH(L.description || '') + '</div>'
      + '<div style="margin-top:6px"><b class="small">' + Object.keys(L.concepts).length + ' concepts</b><br>' + Object.entries(L.concepts).map(([k, c]) =>
        '<span class="cc ' + (c.where && c.where.some((w) => w.related || w.concept || w.not || w.has_pmi) ? 'new' : '') + '" title="' + escH(c.desc || '') + '">' + escH(c.label || k) + '</span>').join('') + '</div>'
      + '<div style="margin-top:4px"><b class="small">' + Object.keys(L.measures).length + ' measures</b><br>' + Object.entries(L.measures).map(([k, c]) => '<span class="cc" title="' + escH(c.label) + '">' + escH(k) + '</span>').join('') + '</div>'
      + '<div class="note" style="margin-top:4px">Purple concepts depend on other regions, other concepts or PMI. Plain ones read a region\'s own facts.</div>'
      + '<div class="row" style="margin-top:8px"><button class="btn sec sm" data-act="showjson">' + (ONTO.showJson ? 'Hide' : 'Show') + ' JSON</button></div>'
      + (ONTO.showJson ? '<pre>' + escH(JSON.stringify(L, null, 1).slice(0, 2400)) + '</pre>' : '') + '</div>';
  }
  return h;
}

// ---- step 4: Ontology Connector ----
async function factsModel(id, body) {
  const key = id + '#' + body;
  if (!ONTO.models.has(key)) ONTO.models.set(key, api('/api/facts?id=' + encodeURIComponent(id) + '&body=' + body).then((f) => O.prepare(f))
    .catch((e) => { ONTO.models.delete(key); throw e; }));
  return ONTO.models.get(key);
}
async function connect() {
  if (!mapping || !ONTO.lib || ONTO.busy) return;
  ONTO.busy = 'connect'; ONTO.factsErr = null; renderPanel();
  const t0 = Date.now(), key = mapping.key;
  try {
    const [sm, tm] = await Promise.all([factsModel(mapping.src, mapping.bodies[0]), factsModel(mapping.tgt, mapping.bodies[1])]);
    if (!mapping || mapping.key !== key) return;
    O.applyVocabulary(sm, ONTO.lib); O.applyVocabulary(tm, ONTO.lib);
    ONTO.src = sm; ONTO.tgt = tm; ONTO.connected = true; ONTO.connectSec = (Date.now() - t0) / 1000;
  } catch (e) { ONTO.factsErr = e.message; }
  finally { ONTO.busy = false; }
  renderAll();
}
function conceptCounts(m) { const c = {}; for (const r of m.reg.regions) { const p = O.primary(m, r); if (p) c[p] = (c[p] || 0) + 1; } return c; }
function conceptsOf(model, faces) {
  const out = [];
  for (const r of O.regionsOfFaces(model, faces)) { const c = O.primary(model, r) || r.concepts[0]; if (c && !out.includes(c)) out.push(c); }
  return out;
}
const chip = (c, m) => '<span class="concept" style="background:' + (m.conCol?.[c] || '#6b7280') + '" title="' + escH(c) + '">' + escH(conceptLabel(c)) + '</span>';
function ontRow(p) { // concepts of a pair, source → target (step 4 list, and the step 2 list once connected)
  if (!ONTO.connected || !ONTO.ont || !ONTO.src || !ONTO.tgt) return null;
  const sc = conceptsOf(ONTO.src, p.source.faces), tc = conceptsOf(ONTO.tgt, p.target.faces);
  const side = (cs, m) => (cs.length ? cs.slice(0, 2).map((c) => chip(c, m)).join('') + (cs.length > 2 ? '<span class="arrow">+' + (cs.length - 2) + '</span>' : '') : '<span class="concept none">no concept</span>');
  const div = document.createElement('div');
  div.className = 'cline';
  let st = '';
  if (ONTO.results) {
    const ids = new Set(O.regionsOfFaces(ONTO.tgt, p.target.faces).map((r) => r.id)), n = {};
    for (const res of Object.values(ONTO.results)) for (const i of res.list) if (ids.has(i.region)) n[i.status] = (n[i.status] || 0) + 1;
    st = Object.entries(n).map(([k, v]) => ' <span class="st2 ' + k + '">' + v + ' ' + ST_LAB[k].toLowerCase() + '</span>').join('');
  }
  div.innerHTML = side(sc, ONTO.src) + '<span class="arrow">→</span>' + side(tc, ONTO.tgt)
    + (sc.length && tc.length ? (sc[0] === tc[0] ? ' <span class="same" title="Same concept on both parts: the knowledge carries over">✓</span>'
      : ' <span class="diff" title="The vocabulary reads the two regions differently">≠</span>') : '') + st;
  return div;
}
function panel4() {
  let h = '<h2>4 · Ontology Connector</h2>' + strip(4)
    + '<div class="how"><b>HAI capability 2, part 1 (proposed).</b> HAI lists every region of both parts with its facts (<code>detect_regions</code> + <code>fit_surfaces</code>). The connector reads the library and tags each region with the concepts it satisfies, and shows why, so an expert can check it. The pairs from step 2 can then be read in the vocabulary\'s words: same concept on both sides, the knowledge carries over.</div>';
  if (ONTO.factsErr) h += '<div class="errbox">' + escH(ONTO.factsErr) + '</div>';
  if (!ONTO.connected) return h + '<div class="row"><button class="btn" data-act="connect" ' + (ONTO.busy ? 'disabled' : '') + '>' + (ONTO.busy === 'connect' ? 'HAI is listing the regions of both parts… (once per part)' : 'Connect regions to “' + escH(ONTO.lib.name) + '”') + '</button></div>';
  const C = ONTO.lib.concepts, ct = conceptCounts(ONTO.tgt), cs = conceptCounts(ONTO.src);
  const nt = ONTO.tgt.reg.regions.length, tagged = ONTO.tgt.reg.regions.filter((r) => O.primary(ONTO.tgt, r)).length;
  const keys = Object.keys(C).filter((k) => !C[k].abstract && (ct[k] || cs[k]));
  const miss = Object.keys(C).filter((k) => !C[k].abstract && !ct[k] && !cs[k]);
  h += '<div class="card new"><h3>' + tagged + ' of ' + nt + ' target regions now carry a concept</h3><div class="note">Connected in ' + (ONTO.connectSec || 0).toFixed(1) + ' s. Click a concept to see its regions on both parts.</div>'
    + '<div class="row" style="margin-top:6px"><button class="btn sm ' + (ONTO.ont ? '' : 'sec') + '" data-act="ont">' + (ONTO.ont ? 'Ontology on: colours are concepts' : 'Ontology off: colours are HAI pairs') + '</button></div>'
    + '<table class="ctab"><tr><th>Concept</th><th>Target</th><th>Similar part</th></tr>' + keys.map((k) => '<tr data-act="hlc" data-c="' + k + '" class="' + (ONTO.hlConcept === k ? 'on' : '') + '"><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:' + (ONTO.tgt.conCol[k] || '#999') + '"></i> <b>' + escH(conceptLabel(k)) + '</b></td><td style="text-align:right">' + (ct[k] || '<span class="mut">0</span>') + '</td><td style="text-align:right">' + (cs[k] || '<span class="mut">0</span>') + '</td></tr>').join('') + '</table>'
    + (nt - tagged ? '<div class="warnbox">' + (nt - tagged) + ' target regions have no concept in this vocabulary. Rules about them cannot be checked.</div>' : '')
    + (miss.length ? '<div class="note" style="margin-top:6px">Not on these parts: ' + miss.map((k) => escH(conceptLabel(k))).join(', ') + '.</div>' : '') + '</div>';
  h += '<div class="card"><h3>The HAI pairs, read through the vocabulary</h3><div class="note">Source (similar part) → target. ✓ same concept on both sides, ≠ the vocabulary reads them differently. Click a pair to see it on both parts.</div><ol class="plist">';
  (mapping.matched || []).forEach((p, i) => {
    const row = ontRow(p);
    h += '<li data-act="pair" data-i="' + i + '"><div class="rrow"><span class="sw" style="background:' + p.color + '"></span><span class="rname"><b>' + p.label + '</b> <span class="mut small">score ' + p.score.toFixed(3) + '</span>' + (row ? row.outerHTML : '') + '</span></div></li>';
  });
  return h + '</ol></div>';
}

// ---- step 5: rulebook + LLM ----
async function mapRules() {
  ONTO.busy = 'rules'; ONTO.rmap = {}; renderPanel(); renderNav();
  for (const rule of ONTO.rb.rules) {
    let raw = null, live = false, errTxt = null;
    if (ONTO.mode === 'live') {
      try {
        const L = ONTO.lib;
        const res = await fetch('/api/llm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
          clause: { id: rule.id, title: rule.title, text: rule.clause }, process: L.process,
          concepts: Object.entries(L.concepts).map(([k, v]) => ({ id: k, label: v.label, desc: v.desc, parent: v.parent || null })),
          measures: Object.entries(L.measures).map(([k, v]) => ({ id: k, label: v.label, unit: v.unit })), variables: Object.keys(L.variables || {}) }) }).then((r) => r.json());
        if (res.error) throw new Error(res.error);
        raw = res.proposal; live = true;
      } catch (e) { errTxt = 'Live LLM failed, saved answer used: ' + (e.message || e); }
    }
    if (!raw) raw = rule.saved_llm_answer;
    const v = O.validateAnswer(ONTO.lib, raw);
    ONTO.rmap[rule.id] = { ...v, live, fallback: errTxt };
    if (v.m) for (const i of v.m.inputs || []) if (ONTO.inputs[i.id] == null && i.default != null) ONTO.inputs[i.id] = String(i.default);
    if (ONTO.use[rule.id] == null) ONTO.use[rule.id] = true;
    renderPanel();
    await new Promise((r) => setTimeout(r, ONTO.mode === 'live' ? 0 : 220));
  }
  ONTO.busy = false; ONTO.results = null; renderAll();
}
function panel5() {
  const ep = EPISODES[ONTO.episode || 'machining'];
  let h = '<h2>5 · Rulebook and LLM mapping</h2>' + strip(5)
    + '<div class="how"><b>Rulebook: outside HAI.</b> Plain-text clauses from guides, standards or the shop. <b>Mapping: HAI.</b> The LLM reads each clause and picks concepts and measures from <i>your</i> vocabulary. Anything the vocabulary cannot express comes back as <b>unmapped</b>, with the reason.</div>'
    + dropzone('rb', RULEBOOKS.map((id) => ONTO.rulebooks[id]).filter(Boolean), ONTO.rb, ep.rulebook);
  if (!ONTO.rb) return h;
  h += '<div class="row wrap" style="margin:12px 0 6px"><button class="btn" data-act="maprules" ' + (ONTO.busy ? 'disabled' : '') + '>' + (ONTO.busy === 'rules' ? 'Mapping…' : ONTO.rmap ? 'Map again' : 'Map rules with LLM') + '</button>'
    + '<span class="seg"><button data-act="mode" data-m="scripted" class="' + (ONTO.mode === 'scripted' ? 'on' : '') + '">scripted</button><button data-act="mode" data-m="live" class="' + (ONTO.mode === 'live' ? 'on' : '') + '" ' + (ONTO.llm ? '' : 'disabled title="Set ANTHROPIC_API_KEY (environment or the demo .env) and restart the server"') + '>live LLM</button></span></div>'
    + '<div class="note">' + (ONTO.mode === 'scripted' ? 'Scripted: each rule uses the LLM answer saved in the rulebook file, validated against your vocabulary like a live one.'
      : 'Live: each clause goes to ' + escH(ONTO.llmModel || 'the model') + ' through this demo\'s server; the answer is validated against your vocabulary. If a call fails, the saved answer is used.')
    + (ONTO.llm ? '' : ' Live mode needs <code>ANTHROPIC_API_KEY</code> on the server.') + '</div>';
  for (const rule of ONTO.rb.rules) {
    const rm = ONTO.rmap && ONTO.rmap[rule.id];
    h += '<div class="rule ' + (ONTO.openIdx === rule.id ? 'open' : '') + '"><div class="rh" data-act="open" data-id="' + rule.id + '"><span class="pill ' + (rm && rm.m ? 'map' : 'unm') + '">' + (rm ? (rm.m ? 'mapped' : 'unmapped') : '…') + '</span><b class="small">' + escH(rule.id) + ' · ' + escH(rule.title) + '</b></div>'
      + '<div class="rb"><div class="small" style="margin-bottom:6px">“' + escH(rule.clause) + '”</div><div class="note">' + escH(rule.source?.name || '') + (rule.source?.url ? ' · <a href="' + escH(rule.source.url) + '" target="_blank" rel="noopener">link</a>' : '') + ' · ' + escH(rule.source?.read || '') + '</div>';
    if (rm && rm.m) {
      const m = rm.m;
      h += '<div class="mcard"><div><span class="k">targets</span>' + m.targets.map((t) => '<span class="cc new">' + escH(conceptLabel(t)) + '</span>').join('') + (m.exclude || []).map((t) => '<span class="cc bad">' + escH(conceptLabel(t)) + '</span>').join('') + '</div>'
        + '<div><span class="k">measure</span><code>' + escH(m.measure) + '</code> ' + m.cmp + ' <code>' + escH(m.limit) + '</code>' + (m.warn_limit ? ' (warn <code>' + escH(m.warn_limit) + '</code>)' : '') + '</div>'
        + (m.overrides || []).map((o) => '<div class="small mut">special case: ' + escH(o.concept) + ' → ' + escH(String(o.status).replace('_', ' ')) + '</div>').join('')
        + '<div class="small mut" style="margin-top:3px">' + (rm.live ? 'live LLM' : 'saved answer') + ' · confidence ' + Math.round(m.confidence * 100) + '% · ' + escH(m.rationale) + '</div></div>'
        + (rm.warns || []).map((w) => '<div class="warnbox">' + escH(w) + '</div>').join('') + (rm.fallback ? '<div class="warnbox">' + escH(rm.fallback) + '</div>' : '')
        + (m.inputs || []).map((i) => '<div class="row small" style="margin-top:4px"><span>' + escH(i.label) + '</span><input data-act="inp" data-id="' + i.id + '" value="' + escH(ONTO.inputs[i.id] ?? '') + '" placeholder="' + escH(i.help || '') + '" style="width:90px"></div>').join('')
        + '<label class="check" style="margin-top:6px"><input type="checkbox" data-act="use" data-id="' + rule.id + '" ' + (ONTO.use[rule.id] !== false ? 'checked' : '') + '> use this rule</label>';
    } else if (rm) h += '<div class="errbox"><b>Unmapped.</b> ' + escH(rm.err) + '<br>That is a gap in the vocabulary, not in the rule. Add the concept to the library and map again.</div>' + (rm.fallback ? '<div class="warnbox">' + escH(rm.fallback) + '</div>' : '');
    h += '</div></div>';
  }
  return h;
}

// ---- step 6: checks ----
function runChecks() {
  if (!ONTO.tgt || !ONTO.rmap) { ONTO.results = null; return; }
  ONTO.results = O.checks(ONTO.tgt, ONTO.lib, ONTO.rb, { rmap: ONTO.rmap, inputs: ONTO.inputs }, ONTO.use);
}
function panel6() {
  const R = ONTO.results || {}, tot = { pass: 0, warn: 0, fail: 0, needs_info: 0 };
  Object.values(R).forEach((x) => x.list.forEach((i) => tot[i.status]++));
  const nt = ONTO.tgt ? ONTO.tgt.reg.regions.length : 0;
  let h = '<h2>6 · Checks</h2>' + strip(6)
    + '<div class="how"><b>The application.</b> Everything here uses the connected result: for each mapped rule, measure each matching region of the new part and compare with the limit.</div>'
    + '<div class="card" style="background:#f6f2ff"><b class="small">Without vs with the ontology</b><div class="small" style="margin-top:4px">Without: HAI alone gives ' + nt + ' regions on the new part with surface facts, and ' + (mapping?.matched?.length || 0) + ' pairs with the known part. No rule can be applied, because a clause says “hole”, “bend” or “counterbore”, not “concave cylinder, full turn”.<br>With <b>' + escH(ONTO.lib?.name) + '</b>: '
    + Object.keys(R).length + ' rules applied, ' + Object.values(R).reduce((a, x) => a + x.list.length, 0) + ' region checks, ' + new Set(Object.values(R).flatMap((x) => x.list.map((i) => i.region))).size + ' of ' + nt + ' regions covered.</div>'
    + '<div class="row" style="margin-top:6px"><button class="btn sec sm" data-act="ont">' + (ONTO.ont ? 'Show without the ontology' : 'Show with the ontology') + '</button></div></div>'
    + '<div class="row wrap" style="margin-bottom:8px">' + Object.entries(tot).map(([k, v]) => '<span class="pill" style="background:' + ST_COL[k] + '">' + v + ' ' + ST_LAB[k] + '</span>').join('') + '</div>';
  const miss = ONTO.rb.rules.filter((r) => !ONTO.rmap[r.id] || !ONTO.rmap[r.id].m);
  for (const [id, x] of Object.entries(R)) {
    const c = {}; x.list.forEach((i) => (c[i.status] = (c[i.status] || 0) + 1));
    h += '<div class="rule ' + (ONTO.openIdx === id ? 'open cur' : '') + '"><div class="rh" data-act="ropen" data-id="' + id + '"><b class="small">' + escH(id) + ' · ' + escH(x.rule.title) + '</b><span style="margin-left:auto" class="row">'
      + (Object.entries(c).map(([k, v]) => '<span class="pill" style="background:' + ST_COL[k] + '">' + v + '</span>').join('') || '<span class="note">no regions match</span>') + '</span></div>'
      + '<div class="rb">' + (x.excluded ? '<div class="note">' + x.excluded + ' excluded by the vocabulary.</div>' : '')
      + x.list.map((i) => '<div class="inst" data-act="inst" data-id="' + i.region + '" data-st="' + i.status + '"><span><b>' + escH('T·' + i.region) + '</b> <span class="mut">' + escH(conceptLabel(i.concept)) + '</span></span><span class="pill" style="background:' + ST_COL[i.status] + '">' + ST_LAB[i.status] + '</span><span class="mut" style="grid-column:1/3">'
        + (i.val == null ? 'no value' : O.fmt(i.val) + ' ' + i.unit) + ' ' + x.rm.m.cmp + ' ' + (i.limit != null ? O.fmt(i.limit) + ' ' + i.unit : '?') + (i.note ? ' · ' + escH(i.note) : '') + '</span></div>').join('') + '</div></div>';
  }
  if (miss.length) h += '<div class="card"><h3>' + miss.length + ' rule(s) not checked</h3>' + miss.map((r) => '<div class="small"><b>' + escH(r.id) + '</b> ' + escH(r.title) + ': ' + escH((ONTO.rmap[r.id] || {}).err || 'not mapped') + '</div>').join('') + '</div>';
  return h + '<div class="note">Change an input, the vocabulary or the rulebook and the result follows.</div><div class="row" style="margin-top:6px"><button class="btn sec sm" data-act="go" data-n="3">Try another vocabulary</button><button class="btn sec sm" data-act="go" data-n="5">Try another rulebook</button></div>';
}

// ---- colours on the two parts ----
// step 2 (or ontology off): HAI pairs, one colour on both parts · steps 4-5: concepts of every region of both parts ·
// step 6: the open rule's results on the target, concepts on the similar part
const paintMode = () => (ONTO.step >= 4 && ONTO.connected && ONTO.ont ? (ONTO.step === 6 && ONTO.results ? 'checks' : 'concepts') : 'pairs');
function conceptRegions(m, only) {
  const out = [];
  for (const r of m.reg.regions) { const c = O.primary(m, r); if (c && (!only || r.concepts.includes(only))) out.push({ faces: r.faces, color: m.conCol[c] || '#999' }); }
  return out;
}
async function paintBoth(focus) {
  if (!mapping) return;
  const mode = paintMode();
  if (mode === 'pairs') return paintPairs(focus);
  const src = conceptRegions(ONTO.src, ONTO.hlConcept);
  let tgt;
  if (mode === 'concepts') tgt = conceptRegions(ONTO.tgt, ONTO.hlConcept);
  else {
    const worst = new Map(), rank = { fail: 4, warn: 3, needs_info: 2, pass: 1 };
    const lists = ONTO.openIdx && ONTO.results[ONTO.openIdx] ? [ONTO.results[ONTO.openIdx]] : Object.values(ONTO.results);
    for (const x of lists) for (const i of x.list) if (!worst.has(i.region) || rank[i.status] > rank[worst.get(i.region)]) worst.set(i.region, i.status);
    tgt = [...worst.entries()].map(([id, s]) => ({ faces: ONTO.tgt.rmap[id].faces, color: ST_COL[s] }));
  }
  await Promise.all([tell('sview', { cmd: 'regions', body: mapping.bodies[0], regions: src }), tell('tview', { cmd: 'regions', body: mapping.bodies[1], regions: tgt })]);
}
// one facts region in a viewer: colour it (status or concept), keep the others tinted, turn the camera to it
async function focusRegion(view, model, id, color) {
  const r = model.rmap[id]; if (!r) return;
  const b = r.facts.bbox, s = r.facts.surfaces || [];
  const size = b ? Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1 : 1;
  const normal = s.length === 1 && s[0].kind === 'plane' ? s[0].axis : null;
  await tell(view, { cmd: 'regions', body: view === 'tview' ? mapping.bodies[1] : mapping.bodies[0], regions: [{ faces: r.faces, color }] });
  await tell(view, { cmd: 'focus', index: 0, view: r.facts.centroid ? { center: r.facts.centroid, normal, size } : null });
}
function renderLegend() {
  const el = $('legend'), mode = paintMode();
  if (!mapping) { el.innerHTML = '<span class="lgtxt">' + (current ? 'Find a similar part and map its regions (step 2).' : 'Load a part (step 1).') + '</span>'; return; }
  if (mode === 'pairs') {
    el.innerHTML = '<span class="lgtxt">HAI pairs · same colour on both parts' + (ONTO.connected && !ONTO.ont ? ' · ontology off' : '') + ':</span>'
      + (mapping.matched || []).map((p, i) => '<span class="lg" data-act="lgpair" data-i="' + i + '"><i style="background:' + p.color + '"></i>' + p.label + '</span>').join('');
  } else if (mode === 'concepts') {
    const ct = conceptCounts(ONTO.tgt), cs = conceptCounts(ONTO.src);
    const keys = [...new Set([...Object.keys(ct), ...Object.keys(cs)])];
    el.innerHTML = '<span class="lgtxt">Concepts (' + escH(ONTO.lib.name) + '):</span>' + keys.map((k) => '<span class="lg ' + (ONTO.hlConcept === k ? 'on' : '') + '" data-act="hlc" data-c="' + k + '"><i style="background:' + (ONTO.tgt.conCol[k] || '#999') + '"></i>' + escH(conceptLabel(k)) + ' <em>' + (ct[k] || 0) + ' · ' + (cs[k] || 0) + '</em></span>').join('');
  } else {
    el.innerHTML = '<span class="lgtxt">Target: ' + (ONTO.openIdx ? 'rule ' + escH(ONTO.openIdx) : 'worst result per region') + ' · similar part: concepts</span>'
      + Object.entries(ST_LAB).map(([k, v]) => '<span class="lg"><i style="background:' + ST_COL[k] + '"></i>' + v + '</span>').join('');
  }
}

// ---- episodes ----
function chooseEpisode(id) {
  const ep = EPISODES[id]; ONTO.episode = id;
  if (ONTO.vocabs[ep.vocab]) setLib(clone(ONTO.vocabs[ep.vocab]));
  if (ONTO.rulebooks[ep.rulebook]) setRb(clone(ONTO.rulebooks[ep.rulebook]));
  const lib = $('lib');
  if ([...lib.options].some((o) => o.value === ep.lib)) { lib.value = ep.lib; lib.dispatchEvent(new Event('change')); }
  const o = [...$('target').options].find((x) => x.textContent.trim() === ep.target);
  if (o && $('target').value !== o.value) { $('target').value = o.value; $('target').dispatchEvent(new Event('change')); }
  $('epnote').textContent = ep.name + ': search in “' + (lib.selectedOptions[0]?.textContent || ep.lib) + '”, target ' + ep.target + ', vocabulary “' + (ONTO.lib?.name || ep.vocab) + '”, rulebook “' + (ONTO.rb?.name || ep.rulebook) + '”.';
  renderAll();
}

// ---- events ----
let PICKJSON = null;
async function takeFile(kind, f) {
  try {
    const o = JSON.parse(await f.text());
    if (kind === 'lib') { if (!o.concepts || !o.measures) throw new Error('not a vocabulary library (needs concepts and measures)'); o.id = o.id || f.name; o.name = o.name || f.name; setLib(o); toast('Library loaded: ' + o.name); }
    else { if (!Array.isArray(o.rules)) throw new Error('not a rulebook (needs rules)'); o.id = o.id || f.name; o.name = o.name || f.name; setRb(o); toast('Rulebook loaded: ' + o.name); }
  } catch (e) { toast('Could not load: ' + e.message); }
  renderAll();
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]'); if (!t || t.tagName === 'INPUT') return;
  const a = t.dataset.act;
  if (a === 'sfold') return toggleSteps();
  if (a === 'go') go(+t.dataset.n);
  else if (a === 'episode') chooseEpisode(t.dataset.ep);
  else if (a === 'samplelib') { setLib(clone(ONTO.vocabs[t.dataset.id])); renderAll(); }
  else if (a === 'samplerb') { setRb(clone(ONTO.rulebooks[t.dataset.id])); renderAll(); }
  else if (a === 'browse') { PICKJSON = t.dataset.kind; $('pickjson').value = ''; $('pickjson').click(); }
  else if (a === 'showjson') { ONTO.showJson = !ONTO.showJson; renderPanel(); }
  else if (a === 'connect') connect();
  else if (a === 'ont') { ONTO.ont = !ONTO.ont; ONTO.hlConcept = null; renderAll(); }
  else if (a === 'hlc') { ONTO.hlConcept = ONTO.hlConcept === t.dataset.c ? null : t.dataset.c; if (ONTO.step === 4) renderPanel(); renderLegend(); paintBoth(null); }
  else if (a === 'pair' || a === 'lgpair') {
    const p = mapping.matched[+t.dataset.i]; if (!p) return;
    document.querySelectorAll('.plist li').forEach((li) => li.classList.toggle('sel', li === t));
    if (paintMode() === 'pairs') return focusPair(+t.dataset.i);
    await Promise.all([tell('sview', { cmd: 'regions', body: mapping.bodies[0], regions: [{ faces: p.source.faces, color: p.color }] }),
      tell('tview', { cmd: 'regions', body: mapping.bodies[1], regions: [{ faces: p.target.faces, color: p.color }] })]);
    await Promise.all([tell('sview', { cmd: 'focus', index: 0, view: p.source.view }), tell('tview', { cmd: 'focus', index: 0, view: p.target.view })]);
  }
  else if (a === 'maprules') mapRules();
  else if (a === 'mode') { if (!t.disabled) { ONTO.mode = t.dataset.m; renderAll(); } }
  else if (a === 'open') { ONTO.openIdx = ONTO.openIdx === t.dataset.id ? null : t.dataset.id; renderPanel(); }
  else if (a === 'ropen') { ONTO.openIdx = ONTO.openIdx === t.dataset.id ? null : t.dataset.id; renderPanel(); renderLegend(); paintBoth(null); }
  else if (a === 'inst') focusRegion('tview', ONTO.tgt, t.dataset.id, ST_COL[t.dataset.st]);
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'pickjson') { if (t.files[0]) takeFile(PICKJSON, t.files[0]); return; }
  if (t.dataset.act === 'inp') { ONTO.inputs[t.dataset.id] = t.value; ONTO.results = null; renderNavAndSteps(); }
  if (t.dataset.act === 'use') { ONTO.use[t.dataset.id] = t.checked; ONTO.results = null; renderNavAndSteps(); }
});
document.addEventListener('dragover', (e) => { const d = e.target.closest?.('.drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
document.addEventListener('dragleave', (e) => { const d = e.target.closest?.('.drop'); if (d) d.classList.remove('over'); });
document.addEventListener('drop', (e) => { const d = e.target.closest?.('.drop'); if (!d) return; e.preventDefault(); d.classList.remove('over'); if (e.dataTransfer.files[0]) takeFile(d.dataset.kind, e.dataTransfer.files[0]); });

// ---- resizable columns (as v3): drag, arrow keys, double-click to reset ----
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

// ---- boot ----
(async () => {
  try { const s = await api('/api/status'); ONTO.llm = !!s.llm?.available; ONTO.llmModel = s.llm?.model || null; } catch { /* status optional */ }
  try { await loadOntologyFiles(); } catch (e) { toast('Could not load the vocabularies: ' + e.message); }
  renderAll();
})();


// ---- hover tooltip and region inspector (ontology demo v3) ----
const sideModel = (k) => (k === 'tview' ? ONTO.tgt : ONTO.src);
const sidePart = (k) => (k === 'tview' ? current : currentHit);
const sideBody = (k) => (mapping ? mapping.bodies[k === 'tview' ? 1 : 0] : 0);
function pairOf(k, face) {
  if (!mapping) return null;
  return (mapping.matched || []).find((p) => (k === 'tview' ? p.target : p.source).faces.includes(face)) || null;
}
// Labels: pairs are P1, P2 … (by HAI score) and PS1, PS2 … (from picked faces); a part's own regions (HAI region listing)
// are shown with their side, T·R027 on the new part (target) and S·R010 on the known part (source).
const sideId = (k, r) => (k === 'tview' ? 'T·' : 'S·') + r.id;
function showTip(k, h) {
  const tip = $('tip');
  if (!h) { tip.style.display = 'none'; return; }
  const m = sideModel(k), r = m && h.body === sideBody(k) ? m.f2r.get(h.face) : null, p = pairOf(k, h.face);
  const parts = [];
  if (r) {
    parts.push(sideId(k, r) + ' · ' + O.haiName(r));
    const c = ONTO.connected && ONTO.ont ? O.primary(m, r) : null;
    if (c) parts.push(conceptLabel(c));
  } else parts.push('face ' + h.face);
  if (p) parts.push('pair ' + p.label + ' (score ' + p.score.toFixed(3) + ')');
  const fr = $(k).getBoundingClientRect(), cr = $('center').getBoundingClientRect();
  tip.textContent = parts.join(' · ');
  tip.style.left = (fr.left - cr.left + h.x + 14) + 'px';
  tip.style.top = (fr.top - cr.top + h.y + 10) + 'px';
  tip.style.display = 'block';
}
// the inspector sits at the bottom of the pane that was clicked, low enough to leave the part in view
function placeInsp(k) {
  const el = $('insp'), fr = $(k).getBoundingClientRect(), cr = $('center').getBoundingClientRect();
  el.style.left = (fr.left - cr.left + 8) + 'px';
  el.style.width = Math.min(340, fr.width - 16) + 'px';
  el.style.bottom = (cr.bottom - fr.bottom + 8) + 'px';
  el.style.maxHeight = Math.round(fr.height * 0.42) + 'px';
  el.style.display = 'block';
}
async function inspect(k, h) {
  const el = $('insp');
  $('tip').style.display = 'none';
  const part = sidePart(k);
  if (!h || !part) { el.style.display = 'none'; return; }
  let m = sideModel(k);
  if (!m || h.body !== sideBody(k)) { // facts not loaded yet (before step 4): fetch them for this part
    el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + escH(part.name) + '</div>HOOPS AI is listing this part\'s regions…';
    placeInsp(k);
    try { m = await factsModel(part.id, h.body); } catch (e) { el.innerHTML = '<span class="x" data-act="closeinsp">✕</span>' + escH(e.message); return; }
    if (ONTO.lib && ONTO.connected && m.connectedTo !== ONTO.lib.id) O.applyVocabulary(m, ONTO.lib);
  }
  const r = m.f2r.get(h.face);
  if (!r) { el.style.display = 'none'; return; }
  const on = ONTO.connected && ONTO.ont && m.connectedTo === ONTO.lib?.id;
  const rows = [['HAI region', O.haiName(r)], ['Shape class (app)', r.shape]];
  rows.push(['faces', r.faces.length + ' (' + r.faces.slice(0, 8).join(', ') + (r.faces.length > 8 ? ', …' : '') + ')']);
  rows.push(['surfaces', Object.entries(r.facts.surface_kinds).map(([a, b]) => b + ' ' + a).join(', ')]);
  rows.push(['found by', r.src === 'fallback' ? 'fallback grouping (not HAI)' : 'HAI detect_regions']);
  if (r.facts.radii) rows.push(['radii', r.facts.radii.map((x) => O.fmt(x)).join(', ')]);
  const p = pairOf(k, h.face);
  if (p) rows.push(['HAI pair', p.label + ' · score ' + p.score.toFixed(3)]);
  if (on) { rows.push(['Concepts', r.concepts.map(conceptLabel).join(' ⊂ ') || 'none']); for (const [c, w] of Object.entries(r.why || {})) rows.push(['why ' + conceptLabel(c), w]); }
  for (const [a, b] of Object.entries(r.params || {})) if (typeof b !== 'object' && b != null) rows.push([a.replace(/_/g, ' '), b]);
  for (const [a, b] of Object.entries(r.measures || {})) if (typeof b !== 'object' && b != null) rows.push([a.replace(/_/g, ' '), b]);
  let chg = '';
  if (ONTO.lib && ONTO.connected) {
    const pc = O.primary(m, r);
    const rules = ONTO.rmap && ONTO.rb ? ONTO.rb.rules.filter((u) => { const mm = ONTO.rmap[u.id]?.m; return mm && ONTO.use[u.id] !== false && mm.targets.some((t) => r.concepts.includes(t)) && !(mm.exclude || []).some((t) => r.concepts.includes(t)); }).map((u) => u.id) : null;
    const res = k === 'tview' && ONTO.results ? Object.values(ONTO.results).flatMap((x) => x.list.filter((i) => i.region === r.id).map((i) => x.rule.id + ' ' + ST_LAB[i.status].toLowerCase())) : [];
    chg = '<div class="chg ' + (ONTO.ont ? 'on' : '') + '"><b>What the ontology changes</b><br>HAI says: <b>' + escH(r.shape) + '</b> (no name)<br>'
      + (ONTO.ont ? 'Vocabulary adds: <b>' + (pc ? escH(conceptLabel(pc)) : 'nothing, no concept matches') + '</b> <span style="opacity:.7">(' + escH(ONTO.lib.name) + ')</span><br>Rules that now apply: <b>'
        + (rules === null ? 'load a rulebook (step 5)' : rules.length ? rules.join(', ') : 'none') + '</b>' + (res.length ? '<br>Checks: <b>' + escH(res.join(', ')) + '</b>' : '')
        : 'Ontology is off: no vocabulary, no rules. Switch it on to see the difference.') + '</div>';
  }
  el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + (k === 'tview' ? 'Target · ' : 'Similar part · ') + escH(part.name) + '</div><h4>' + escH(sideId(k, r)) + '</h4>' + chg
    + '<table>' + rows.map(([a, b]) => '<tr><td>' + escH(a) + '</td><td>' + escH(b) + '</td></tr>').join('') + '</table>';
  placeInsp(k);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-act=closeinsp]')) $('insp').style.display = 'none'; });
