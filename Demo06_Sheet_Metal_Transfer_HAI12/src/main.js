import { createCamLink } from './camlink.js';
import { readSheet } from './sheet.js';
import { bindProcess, linkFeatures, transfer } from './transfer.js';
// state of the sheet-metal steps (Demo 06, see the end of this file); no ontology: both parts are read from geometry
const ONTO = { step: 1, episode: null, models: new Map(), src: null, tgt: null, ready: false, wb: null, sel: null, srcProc: null, bind: null, modelErr: null };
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

// Source libraries: the known sheet-metal parts (indexed here with SIGNAL_v3), plus folders the user adds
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




// ==== Demo 06: sheet-metal knowledge transfer on live HOOPS AI 1.2 regions (no ontology) ==============================
// 1 Add targets (a new sheet-metal part, geometry only) · 2 Find source parts: HAI shape search over parts the shop has
// already made, with their process record (bends, tooling, cuts, hardware, blank) · 3 Find regions: HAI pairs the regions
// of the known part with the new part's; the app reads both parts' sheet-metal features from the HAI face facts (bends,
// flats, openings) and places the known process on the known part's features · 4 Example use: each HAI pair carries the
// known part's process to the new part (bend order, punch and die, hole method, PEM hardware, K-factor for the blank),
// re-checked on the new part (gauge, force over the new length, minimum flange, PEM edge distance).
const PROC_URL = 'sheetmetal/sm_process.json';
// Episodes: HAI's own ranking (SIGNAL v3 search of each new job over the six known parts, Dec 2026). The source is HAI's
// top hit; it is never forced.
const EPISODES = {
  u120: { name: 'NEW-U-120 ← U channel', target: 'NEW-U-120.step', note: 'A wider, longer U channel: HAI ranks SM-U-100 first (0.95). Every bend, hole and PEM nut carries over; force and blank are re-computed for the new size.' },
  hat80: { name: 'NEW-HAT-80 ← hat section', target: 'NEW-HAT-80.step', note: 'A larger hat section with an extra slot: HAI ranks SM-HAT-60 first (0.80). The slot has no counterpart on the known part, so the app takes it from the tool library.' },
  z100: { name: 'NEW-Z-100 ← Z bracket', target: 'NEW-Z-100.step', note: 'A Z bracket with two PEM nuts where the known one has one: HAI ranks SM-Z-80 first (0.80). One nut carries over, the other is proposed and waits for you.' },
  l150: { name: 'NEW-L-150 ← L bracket', target: 'NEW-L-150.step', note: 'A 2 mm L bracket: HAI ranks the 1.5 mm SM-L-80-T15 first (0.84), just above the 2 mm SM-L-120 (0.83). Shape search does not see gauge: try both and compare what carries over.' },
};
const WEAK = 0.4;
const escH = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fm = (n, d = 1) => (n == null || isNaN(n) ? '–' : String(Math.round(Number(n) * 10 ** d) / 10 ** d));
function toast(t) { const e = $('toast'); e.textContent = t; e.style.opacity = 1; clearTimeout(toast.t); toast.t = setTimeout(() => (e.style.opacity = 0), 2600); }
const pill = (cls, t) => '<span class="pill ' + cls + '">' + escH(t) + '</span>';
const stem = (n) => String(n || '').replace(/\.[^.]+$/, '').toLowerCase();

const TECH = {
  1: { t: ['HE'], core: 'HOOPS Exchange reads the CAD file (any B-rep format); the HOOPS Converter makes the viewer model.', app: 'The app decides which parts are the new jobs.' },
  2: { t: ['HE', 'HAI'], core: 'SIGNAL v3 shape search finds the sheet-metal parts you already made that look like the new one.', app: 'Knows which of them have a process record (bends, tooling, cuts, hardware).' },
  3: { t: ['HE', 'HAI'], core: 'Region mapping pairs the regions of the known part with the new part’s; every face comes with its surface fit (kind, axis, radius), area and neighbours.', app: 'Reads bends, flats and openings from those face facts on both parts and places the known process on the known part.' },
  4: { t: ['HAI', 'HVW'], core: 'The pairs link each bend and opening of the new part to one of the known part; HOOPS Visualize Web shows them on both parts.', app: 'Carries the process over, re-checks it on the new part and writes the process sheet.' },
};
const TH = { 1: 'app', 2: 'hoops', 3: 'hoops', 4: 'app' };
const STEPS = [['Add targets', 'External input · the new parts', 'e'], ['Find source parts', 'HAI does this · shape search, process record', 'h'],
  ['Find regions', 'HAI does this · region mapping + sheet-metal read', 'h'], ['Example use', 'Application · reuse the process', 'a']];
const PIPE = [
  { t: 'New part', s: 'Geometry only, no process', cls: 'ext', on: [1], who: ['e', 'HE · input'] },
  { t: 'HAI shape search', s: 'Parts you already made', cls: 'hai', on: [2], who: ['h', 'HE + HAI Framework'] },
  { t: 'HAI region mapping', s: 'Paired regions + face facts', cls: 'hai', on: [3], who: ['h', 'HE + HAI Framework'] },
  { t: 'Known process', s: 'Bends, tooling, cuts, PEM', cls: 'ext', on: [2, 3], who: ['e', 'APP content'] },
  { t: 'Process sheet', s: 'Sequence, tools, blank', cls: 'app', on: [4], who: ['a', 'APP · HVW view'] },
];
const strip = (n) => { const x = TECH[n]; return '<div class="strip"><div class="core"><span>' + x.t.map((k) => '<span class="tk ' + k + '">' + k + '</span>').join('')
  + '</span><span class="ow core">HAI Framework</span><span>' + x.core + '</span></div><div class="app"><span class="ow app">APP builds</span><span>' + x.app + '</span></div></div>'; };
document.querySelectorAll('.strip-slot').forEach((el) => (el.outerHTML = strip(+el.dataset.n)));

// ---- process records of the known parts ----
let PROC = null;
const procReady = fetch(PROC_URL).then((r) => r.json()).then((d) => { PROC = d; markHits(); return d; }).catch((e) => { console.warn('process data', e); });
const procOf = (name) => PROC?.parts.find((l) => stem(l.file) === stem(name)) || null;
function markHits() { // a PROC badge on search hits whose part has a known process
  document.querySelectorAll('#hits li.hit').forEach((li, i) => {
    const h = shownHits[i]; const l = h && procOf(h.name); if (!l || li.querySelector('.setpill')) return;
    li.querySelector('.n2')?.insertAdjacentHTML('afterbegin', '<span class="setpill" title="' + escH(l.bends.length + ' bends · ' + l.cuts.length + ' cuts · t ' + l.t + ' mm') + '">PROC</span> ');
  });
}
new MutationObserver(() => markHits()).observe($('hits'), { childList: true });

// ---- state helpers ----
const done = (n) => [!!current, !!(currentHit && ONTO.srcProc), !!(ONTO.ready && mapping && mapping.matched?.length), !!ONTO.wb][n - 1];
const lockOf = (n) => n > 1 && !done(n - 1);
function resetOntology() { ONTO.src = ONTO.tgt = null; ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; if (ONTO.step > 2) renderAll(); }
function onMappingChanged() { ONTO.ready = false; ONTO.wb = null; ONTO.sel = null; renderNavAndSteps(); renderLegend(); loadModels(); }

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
  }).join('') + '<div class="ofoot"><img src="./brand/hoops-ai-logo-light.png" alt="HOOPS AI" class="brandlight">Search, regions, region pairs and face facts are live HOOPS AI 1.2 results. The parts are a generated family; their process records follow published rules (AMADA, The Fabricator, SendCutSend, PennEngineering).</div>';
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
  if (n === 2) renderProcCard();
  if (n === 3) renderBindCard();
  if (n === 4) { const keep = $('panel').scrollTop; document.querySelector('section.stp[data-step="4"]').innerHTML = panel4(); $('panel').scrollTop = keep; }
  applyFolds();
}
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

// ---- step 2: the known part's process record ----
async function onSourceChanged() {
  await procReady;
  ONTO.srcProc = currentHit ? procOf(currentHit.name) : null;
  renderProcCard(); renderNavAndSteps();
}
function renderProcCard() {
  const el = $('setcard'); if (!el) return;
  if (!currentHit) { el.innerHTML = '<h3>Known process</h3><div class="note">Pick a similar part to see whether its process is known.</div>'; return; }
  const l = ONTO.srcProc;
  if (!l) { el.innerHTML = '<h3>Known process · ' + escH(currentHit.name) + '</h3><div class="warnbox">No process record for this part: it has nothing to pass on. Pick a part marked <b>PROC</b>.</div>'; return; }
  const sc = currentHit.score;
  el.innerHTML = '<h3>Known process · ' + escH(l.part) + '</h3>'
    + (sc != null && sc < WEAK ? '<div class="warnbox">HOOPS AI scores this part only ' + sc.toFixed(2) + ' against the new part: few of its bends and holes will have a counterpart.</div>' : '')
    + '<div class="row wrap"><span class="cc new">' + escH(l.material) + '</span><span class="cc">t ' + l.t + ' mm · R' + l.r + '</span><span class="cc">K ' + l.K + '</span><span class="cc">blank ' + fm(l.blank.L) + ' × ' + l.blank.W + ' mm</span></div>'
    + '<table class="cmpt" style="margin-top:6px"><tr><th>Bend</th><th>Seq</th><th>Tooling</th><th>Force</th></tr>' + l.bends.map((b) => '<tr><td><b>' + b.id + '</b> ' + b.angle + '°</td><td>' + b.seq + '</td><td class="small">' + escH(b.punch) + '<br>' + escH(b.die) + '</td><td class="small">' + b.kN + ' kN</td></tr>').join('') + '</table>'
    + '<table class="cmpt" style="margin-top:6px"><tr><th>Cut</th><th>Method</th><th>Hardware</th></tr>' + l.cuts.map((c) => '<tr><td><b>' + c.id + '</b> ' + escH(cutName(c)) + '</td><td class="small">' + escH(c.method + (c.tool ? ' · ' + c.tool : '')) + '</td><td class="small">' + escH(c.hardware?.part || '–') + '</td></tr>').join('') + '</table>'
    + '<div class="eyebrow" style="margin-top:8px">Route</div><div class="small">' + l.ops.map(escH).join(' → ') + '</div>';
}
const cutName = (c) => c.kind === 'pem' || c.kind === 'clear' || c.kind === 'round' ? 'Ø' + fm(c.d, 2) : c.kind === 'slot' ? 'slot ' + fm(c.l) + '×' + fm(c.w) : c.kind === 'cutout' ? 'cut-out ' + fm(c.l) + '×' + fm(c.w) : c.kind;

// ---- step 3: both parts read as sheet metal from the HAI face facts; the known process placed on the known part ----
async function factsOf(id, body) {
  const key = id + '#' + body;
  if (!ONTO.models.has(key)) ONTO.models.set(key, api('/api/facts?id=' + encodeURIComponent(id) + '&body=' + body).then((f) => {
    const f2r = new Map(); f.regions.forEach((r) => r.faces.forEach((x) => f2r.set(x, r)));
    return { facts: f, f2r, sheet: readSheet(f), diag: f.part.diagonal };
  }).catch((e) => { ONTO.models.delete(key); throw e; }));
  return ONTO.models.get(key);
}
async function loadModels() {
  if (!mapping) return;
  const key = mapping.key; ONTO.ready = false; ONTO.modelErr = null; renderBindCard();
  try {
    const [sm, tm] = await Promise.all([factsOf(mapping.src, mapping.bodies[0]), factsOf(mapping.tgt, mapping.bodies[1])]);
    if (!mapping || mapping.key !== key) return;
    ONTO.src = sm; ONTO.tgt = tm;
    ONTO.bind = ONTO.srcProc ? bindProcess(sm.sheet, ONTO.srcProc) : new Map();
    ONTO.ready = true;
  } catch (e) { ONTO.modelErr = e.message; }
  const st = $('rstatus').textContent, cls = $('rstatus').className; // keep HAI's mapping status line
  renderBindCard(); renderRegions(); $('rstatus').textContent = st; $('rstatus').className = cls; renderNavAndSteps();
}
function featName(sheet, id) {
  if (!id) return '–';
  if (id[0] === 'B') { const b = sheet.bends.find((x) => x.id === id); return id + ' · bend ' + Math.round(b.angle) + '° R' + fm(b.r); }
  if (id[0] === 'F') { const f = sheet.flats.find((x) => x.id === id); return id + ' · flat ' + fm(f.len) + ' mm'; }
  const h = sheet.holes.find((x) => x.id === id); return id + ' · ' + cutName(h);
}
function ontRow(p) { // under each pair in the step 3 list: the sheet-metal features the pair covers on both parts
  if (!ONTO.ready || !ONTO.src || !ONTO.tgt) return null;
  const sf = [...new Set(p.source.faces.map((f) => ONTO.src.sheet.faceOf.get(f)).filter(Boolean))], tf = [...new Set(p.target.faces.map((f) => ONTO.tgt.sheet.faceOf.get(f)).filter(Boolean))];
  if (!sf.length && !tf.length) return null;
  const div = document.createElement('div'); div.className = 'rc-tags';
  const known = sf.map((id) => ONTO.bind.get(id)).filter(Boolean);
  div.innerHTML = '<span class="concept" style="background:#4b5d78">S·' + escH(sf.join(', ') || '–') + '</span><span class="arrow">→</span><span class="concept" style="background:#256195">T·' + escH(tf.join(', ') || '–') + '</span>'
    + (known.length ? ' <span class="st2 pass">' + escH(known.map((k) => k.punch ? 'seq ' + k.seq + ' · ' + k.punch.replace(/ 88°.*/, '') : k.hardware ? k.hardware.part : k.method + (k.tool ? ' ' + k.tool : '')).join(' · ')) + '</span>' : '');
  return div;
}
function renderBindCard() {
  const el = $('bindcard'); if (!el) return;
  const H = '<h3>Sheet metal read from the HAI face facts</h3>';
  if (!mapping) { el.innerHTML = H + '<div class="note">Map the regions first.</div>'; return; }
  if (ONTO.modelErr) { el.innerHTML = H + '<div class="errbox">' + escH(ONTO.modelErr) + '</div>'; return; }
  if (!ONTO.ready) { el.innerHTML = H + '<div class="note">HAI is listing the faces of both parts (once per part); the app then reads bends, flats and openings from them…</div>'; return; }
  const S = ONTO.src.sheet, T = ONTO.tgt.sheet, P = ONTO.srcProc;
  const row = (lbl, s, t) => '<tr><td class="mut">' + lbl + '</td><td>' + s + '</td><td>' + t + '</td></tr>';
  const nOf = (sh, k) => sh.holes.filter((h) => h.kind === k).length;
  el.innerHTML = H + '<table class="cmpt"><tr><th></th><th>Known · ' + escH(currentHit?.name || '') + '</th><th>New · ' + escH(current?.name || '') + '</th></tr>'
    + row('Thickness t', fm(S.t, 2) + ' mm', fm(T.t, 2) + ' mm' + (S.t && T.t && Math.abs(S.t - T.t) > 1e-3 ? ' ' + pill('warn', 'other gauge') : ''))
    + row('Inside radius', 'R' + fm(S.r, 2), 'R' + fm(T.r, 2)) + row('Width (bend length)', fm(S.W) + ' mm', fm(T.W) + ' mm')
    + row('Bends', S.bends.map((b) => Math.round(b.angle) + '°').join(' · ') || '–', T.bends.map((b) => Math.round(b.angle) + '°').join(' · ') || '–')
    + row('Flats (mm)', S.flats.map((f) => fm(f.len)).join(' · '), T.flats.map((f) => fm(f.len)).join(' · '))
    + row('Round holes · slots · cut-outs', nOf(S, 'round') + ' · ' + nOf(S, 'slot') + ' · ' + nOf(S, 'cutout'), nOf(T, 'round') + ' · ' + nOf(T, 'slot') + ' · ' + nOf(T, 'cutout')) + '</table>'
    + '<div class="stats3" style="margin-top:6px"><div><b>' + ONTO.bind.size + '/' + (P ? P.bends.length + P.cuts.length : 0) + '</b><span>known process items placed on the known part</span></div><div><b>' + T.bends.length + '</b><span>bends read on the new part</span></div><div><b>' + T.holes.length + '</b><span>openings read on the new part</span></div></div>'
    + '<div class="note" style="margin-top:6px">No ontology and no feature tree: a bend is a concave cylinder of radius r and a convex one of radius r + t on the same axis; a flat is two parallel planes t apart; an opening is a set of walls through a flat. Bend angle = inner face area / (r × width); flat length = (face area + its openings) / width. The known process is placed on the known part’s features by position.</div>';
}

// ---- step 4: the process carried to the new part ----
const STAT = { carried: ['pass', 'Carried'], position: ['warn', 'Inferred'], changed: ['warn', 'Changed'], rule: ['mute', 'By rule'] };
const SCOL = { carried: '#2a9d8f', position: '#ff9f1c', changed: '#ff9f1c', rule: '#9aa6b8', flag: '#e63946' };
function buildWorkbench() {
  if (!ONTO.ready || !mapping || !ONTO.srcProc) return;
  const link = linkFeatures(ONTO.src.sheet, ONTO.tgt.sheet, mapping.matched || []);
  const tx = transfer(ONTO.src.sheet, ONTO.tgt.sheet, ONTO.srcProc, ONTO.bind, link);
  const rows = [...tx.bends.map((b) => ({ ...b, type: 'bend' })), ...tx.cuts.map((c) => ({ ...c, type: 'cut' }))];
  ONTO.wb = { tx, rows, accepted: {}, tab: 'bends' };
  ONTO.sel = null;
}
const rowColor = (r) => (r.flag || (r.type === 'bend' && !r.ok) ? SCOL.flag : SCOL[r.how]);
const rowState = (r) => (r.flag || (r.type === 'bend' && !r.ok) ? ['fail', r.flag === 'edge' ? 'Edge distance' : 'Short flange'] : STAT[r.how]);
const accepted = (r) => !!ONTO.wb?.accepted[r.id];
const srcFacesOf = (id) => { const s = ONTO.src.sheet; return (s.bends.find((x) => x.id === id) || s.holes.find((x) => x.id === id))?.faces || []; };
function featView(sheet, id, diag) { // a camera view on one feature, in the part's own units (mm here)
  const b = sheet.bends.find((x) => x.id === id), h = sheet.holes.find((x) => x.id === id);
  if (b) { const mid = [0, 1, 2].map((i) => (sheet.box[i] + sheet.box[i + 3]) / 2), k = (mid[0] - b.point[0]) * b.axis[0] + (mid[1] - b.point[1]) * b.axis[1] + (mid[2] - b.point[2]) * b.axis[2];
    const c = b.point.map((v, i) => v + k * b.axis[i]), o = b.outer.center, d = o.map((v, i) => v - c[i]), dn = d.reduce((a, v, i) => a + v * b.axis[i], 0);
    const n = d.map((v, i) => v - dn * b.axis[i]), l = Math.hypot(...n) || 1; // from the bend axis out through the outside of the bend
    return { center: c, size: Math.max(20, sheet.W / 6), normal: n.map((v) => v / l), diag }; }
  if (h) return { center: h.center, size: Math.max(8, (h.l || h.d || 8) * 0.9), normal: h.axis, diag };
  return null;
}
function panel4() {
  const W = ONTO.wb;
  if (!W) return '<h2>4 · Reuse the process</h2><div class="card"><div class="note">Map the regions first (step 3).</div></div>';
  const x = W.tx, n = (h) => W.rows.filter((r) => r.how === h).length, flags = W.rows.filter((r) => rowState(r)[0] === 'fail').length;
  const sel = W.rows.find((r) => r.id === ONTO.sel);
  return '<h2>4 · Reuse the process</h2>' + strip(4)
    + '<div class="how"><b>Application.</b> Each HAI pair links a bend or an opening of the new part to one of the known part. Its process carries over and is re-checked on the new part; what no pair covers comes from the rules and the tool library.</div>'
    + '<div class="card"><h3>Process for ' + escH(current?.name || '') + '</h3>'
    + '<div class="stats3"><div><b>' + x.carried + '/' + x.total + '</b><span>carried over through HAI pairs</span></div><div><b>' + (n('position') + n('changed')) + '</b><span>inferred or changed, to review</span></div><div><b>' + n('rule') + '</b><span>new, by rule</span></div></div>'
    + (flags ? '<div class="warnbox" style="margin-top:6px">' + flags + ' check' + (flags > 1 ? 's' : '') + ' failed on the new part (red).</div>' : '')
    + '<div class="row wrap" style="margin-top:6px"><span class="cc new">' + escH(x.material) + '</span><span class="cc">t ' + fm(x.t, 2) + ' mm' + (x.sameGauge ? '' : ' (known part ' + ONTO.srcProc.t + ')') + '</span><span class="cc">V' + x.V + ' die</span><span class="cc">K ' + x.K + ' (from the known part)</span></div>'
    + '<div class="eyebrow" style="margin-top:8px">Flat blank</div><div><b>' + fm(x.blank.L) + ' × ' + fm(x.blank.W) + ' mm</b> <span class="small mut">= flats ' + x.flats.map((f) => fm(f.len)).join(' + ') + ' + bend allowances ' + x.bends.map((b) => fm(b.BA, 2)).join(' + ') + '</span></div>'
    + '<div class="eyebrow" style="margin-top:8px">Bend sequence</div><div>' + x.seq.map((b) => '<span class="rid" style="background:' + rowColor(b) + '">' + b.id + '</span>').join(' → ') + '</div>'
    + '<div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="acceptclean">Accept all carried</button><button class="btn sm sec" data-act="sheet">Process sheet</button><button class="btn sm sec" data-act="resetwb">Reset</button></div></div>'
    + (sel ? '<div class="card"><h3>' + escH(sel.id) + ' · ' + escH(sel.type === 'bend' ? 'bend ' + sel.angle + '°' : cutName(sel)) + '</h3><div>' + pill(...rowState(sel)) + (sel.src ? ' <span class="small">from <b>S·' + escH(sel.src) + '</b>' + (sel.pairs.length ? ' via ' + escH(sel.pairs.join(', ')) : '') + '</span>' : '') + '</div>'
      + '<table class="cmpt" style="margin-top:6px">' + (sel.type === 'bend'
        ? [['Sequence', sel.seq], ['Punch', sel.punch], ['Die', sel.die], ['Force', fm(sel.kN) + ' kN over ' + fm(sel.length, 0) + ' mm'], ['Flanges', sel.flanges.map((v) => fm(v)).join(' / ') + ' mm (min ' + fm(sel.minFlange - sel.r - (x.t || 0)) + ')'], ['Bend allowance', fm(sel.BA, 2) + ' mm']]
        : [['Method', sel.method + (sel.tool ? ' · ' + sel.tool : '')], ['Hardware', sel.hardware?.part || sel.hardwareMaybe ? (sel.hardware?.part || sel.hardwareMaybe + ' (proposed)') : '–'], ['On flat', sel.flat], ['Centre to edge', fm(sel.edge) + ' mm' + (sel.hardware ? ' (min ' + sel.hardware.min_edge + ')' : '')]]).map(([a, b]) => '<tr><td class="mut">' + escH(a) + '</td><td>' + escH(b) + '</td></tr>').join('') + '</table>'
      + '<ul class="obs">' + sel.notes.map((t) => '<li>' + escH(t) + '</li>').join('') + '</ul>'
      + '<div class="row">' + (accepted(sel) ? pill('pass', '✓ Accepted') + ' <button class="link" data-act="reject" data-id="' + escH(sel.id) + '">Undo</button>' : '<button class="btn sm" data-act="acceptone" data-id="' + escH(sel.id) + '">Accept</button>') + '</div></div>' : '<div class="card"><div class="note">Click a row below, or a coloured face on the new part, to see where its process comes from.</div></div>');
}
function renderDrawer() {
  const d = $('drawer'), W = ONTO.wb;
  if (ONTO.step !== 4 || !W) { d.hidden = true; return; }
  d.hidden = false;
  const tabs = [['bends', 'Bends'], ['cuts', 'Holes & hardware'], ['sheet', 'Process sheet']].map(([k, l]) => '<button class="dtab' + (W.tab === k ? ' on' : '') + '" data-act="dtab" data-tab="' + k + '">' + l + '</button>').join('');
  const acc = W.rows.filter(accepted).length;
  const body = W.tab === 'bends' ? bendTable() : W.tab === 'cuts' ? cutTable() : sheetView();
  d.innerHTML = '<div class="dhead"><b>Process transfer</b><div class="dtabs">' + tabs + '</div><div class="dright"><span class="mut">' + acc + ' of ' + W.rows.length + ' accepted</span><button class="btn sm" data-act="acceptclean">Accept all carried</button><button class="btn sm sec" data-act="dsize" title="Taller / shorter">⇕</button></div></div><div class="dbody">' + body + '</div>';
}
const tbl = (head, rows) => '<table class="tbl"><tr>' + head.map((x) => '<th>' + x + '</th>').join('') + '</tr>' + rows + '</table>';
const ck = (r) => '<input type="checkbox" data-accept="' + escH(r.id) + '"' + (accepted(r) ? ' checked' : '') + '>';
const rid = (r) => '<span class="rid" style="background:' + rowColor(r) + '">' + escH(r.id) + '</span>';
const srcCell = (r) => (r.src ? 'S·' + escH(r.src) + (r.pairs.length ? ' <span class="mut">(' + escH(r.pairs.join(', ')) + ')</span>' : '') : '<span class="mut">—</span>');
function bendTable() {
  return tbl(['', 'Bend', 'Status', 'Seq', 'Angle', 'Punch', 'Die', 'Force kN', 'Flanges mm', 'From', 'Why'], ONTO.wb.tx.bends.map((b) => '<tr data-act="selrow" data-id="' + b.id + '" class="' + (ONTO.sel === b.id ? 'sel' : '') + '"><td>' + ck(b) + '</td><td>' + rid(b) + '</td><td>' + pill(...rowState(b)) + '</td><td>' + b.seq + '</td><td>' + b.angle + '°</td><td>' + escH(b.punch) + '</td><td>' + escH(b.die) + '</td><td>' + fm(b.kN) + '</td><td>' + b.flanges.map((v) => fm(v)).join(' / ') + '</td><td>' + srcCell(b) + '</td><td class="mut">' + escH(b.notes[0]) + '</td></tr>').join(''));
}
function cutTable() {
  return tbl(['', 'Opening', 'Status', 'Size', 'Flat', 'Method', 'Tool', 'Hardware', 'Edge mm', 'From', 'Why'], ONTO.wb.tx.cuts.map((c) => '<tr data-act="selrow" data-id="' + c.id + '" class="' + (ONTO.sel === c.id ? 'sel' : '') + '"><td>' + ck(c) + '</td><td>' + rid(c) + '</td><td>' + pill(...rowState(c)) + '</td><td>' + escH(cutName(c)) + '</td><td>' + c.flat + '</td><td>' + escH(c.method) + '</td><td>' + escH(c.tool || '–') + '</td><td>' + escH(c.hardware?.part || (c.hardwareMaybe ? c.hardwareMaybe + '?' : '–')) + '</td><td>' + fm(c.edge) + '</td><td>' + srcCell(c) + '</td><td class="mut">' + escH(c.notes[0]) + '</td></tr>').join(''));
}
function sheetLines() {
  const x = ONTO.wb.tx, L = [];
  L.push(['Part', current?.name || ''], ['Material', x.material], ['Thickness', fm(x.t, 2) + ' mm'], ['Inside radius', fm(x.r, 2) + ' mm'], ['K-factor', x.K + ' (from ' + (currentHit?.name || '') + ')'], ['Flat blank', fm(x.blank.L) + ' × ' + fm(x.blank.W) + ' mm']);
  return L;
}
function sheetView() {
  const x = ONTO.wb.tx, acc = ONTO.wb.rows.filter(accepted).length;
  return '<div class="pad"><table class="cmpt">' + sheetLines().map(([a, b]) => '<tr><td class="mut">' + escH(a) + '</td><td><b>' + escH(b) + '</b></td></tr>').join('') + '</table>'
    + '<div class="eyebrow" style="margin-top:8px">Route</div><ol>' + x.route.map((r) => '<li>' + escH(r) + '</li>').join('') + '</ol>'
    + '<div class="eyebrow">Press brake</div>' + tbl(['Seq', 'Bend', 'Angle', 'Punch', 'Die', 'Force kN', 'Back-gauge flange mm'], x.seq.map((b) => '<tr><td>' + b.seq + '</td><td>' + b.id + '</td><td>' + b.angle + '°</td><td>' + escH(b.punch) + '</td><td>' + escH(b.die) + '</td><td>' + fm(b.kN) + '</td><td>' + fm(Math.min(...b.flanges)) + '</td></tr>').join(''))
    + '<div class="eyebrow" style="margin-top:8px">Holes, slots, cut-outs and hardware</div>' + tbl(['Opening', 'Size', 'Method', 'Tool', 'Hardware'], x.cuts.map((c) => '<tr><td>' + c.id + '</td><td>' + escH(cutName(c)) + '</td><td>' + escH(c.method) + '</td><td>' + escH(c.tool || '–') + '</td><td>' + escH(c.hardware?.part || (c.hardwareMaybe ? c.hardwareMaybe + ' (to confirm)' : '–')) + '</td></tr>').join(''))
    + '<div class="note" style="margin-top:6px">' + acc + ' of ' + ONTO.wb.rows.length + ' items accepted. Forces: air bending, mild steel, 575 × t² / V / 12 tons per inch (The Fabricator). V die: 6 × t up to 2.5 mm (AMADA). PEM: PennEngineering CLS mounting holes and edge distances.</div>'
    + '<div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="dlcsv">Download CSV</button><button class="btn sm sec" data-act="dljson">Download JSON</button></div></div>';
}
function csv() {
  const x = ONTO.wb.tx, q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows = [['item', 'status', 'seq', 'spec', 'method / punch', 'tool / die', 'hardware', 'force kN', 'from', 'accepted', 'notes']];
  x.seq.forEach((b) => rows.push([b.id, b.how, b.seq, b.angle + ' deg R' + fm(b.r, 2), b.punch, b.die, '', fm(b.kN), b.src || '', accepted(b) ? 'yes' : 'no', b.notes.join(' ')]));
  x.cuts.forEach((c) => rows.push([c.id, c.how, '', cutName(c), c.method, c.tool || '', c.hardware?.part || c.hardwareMaybe || '', '', c.src || '', accepted(c) ? 'yes' : 'no', c.notes.join(' ')]));
  return sheetLines().map(([a, b]) => q(a) + ',' + q(b)).join('\n') + '\n\n' + rows.map((r) => r.map(q).join(',')).join('\n');
}
function jsonOut() {
  const x = ONTO.wb.tx;
  return JSON.stringify({ part: current?.name, known_part: currentHit?.name, hai_score: currentHit?.score, material: x.material, t: x.t, r: x.r, K: x.K, blank: x.blank, route: x.route,
    bends: x.seq.map(({ faces, rec, ...b }) => ({ ...b, accepted: accepted(b) })), cuts: x.cuts.map(({ faces, rec, ...c }) => ({ ...c, accepted: accepted(c) })) }, null, 2);
}
function download(text, name, type) { const b = new Blob([text], { type }), u = URL.createObjectURL(b), l = document.createElement('a'); l.href = u; l.download = name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); }
const touch = () => { renderPanel(); renderDrawer(); renderNavAndSteps(); };
async function selectRow(id) {
  ONTO.sel = id; renderPanel(); renderDrawer();
  const W = ONTO.wb, i = W.rows.findIndex((r) => r.id === id), r = W.rows[i]; if (!r) return;
  await paintWorkbench(null); // colours first; the focus below moves both cameras onto the feature
  const kd = CAM.keepDir(), kv = (x) => (x ? { ...x, keepDir: kd } : null);
  await Promise.all([tell('tview', { cmd: 'focus', index: i, view: kv(featView(ONTO.tgt.sheet, id, ONTO.tgt.diag)) }),
    tell('sview', { cmd: 'focus', index: i, view: r.src ? kv(featView(ONTO.src.sheet, r.src, ONTO.src.diag)) : null })]);
  await CAM.afterFocus();
}

// ---- colours: HAI pairs (steps 3), process status (step 4) ----
async function paintWorkbench(focus) {
  const W = ONTO.wb;
  await Promise.all([
    tell('tview', { cmd: 'regions', body: mapping.bodies[1], regions: W.rows.map((r) => ({ faces: r.faces, color: rowColor(r) })) }),
    tell('sview', { cmd: 'regions', body: mapping.bodies[0], regions: W.rows.map((r) => ({ faces: r.src ? srcFacesOf(r.src) : [], color: rowColor(r) })) }),
  ]);
  if (focus != null) await Promise.all([tell('sview', { cmd: 'focus', index: focus }), tell('tview', { cmd: 'focus', index: focus })]);
}
async function paintBoth(focus) { if (!mapping) return; if (ONTO.step === 4 && ONTO.wb) return paintWorkbench(focus); return paintPairs(focus); }
function renderLegend() {
  const el = $('legend');
  el.hidden = false;
  if (ONTO.step === 4 && ONTO.wb) { el.innerHTML = '<span class="lgtxt">Process on the new part, same colour on the known part:</span>' + [['carried', 'Carried through a HAI pair'], ['position', 'Inferred / changed'], ['rule', 'By rule (no counterpart)'], ['flag', 'Check failed']].map(([k, l]) => '<span class="lg"><i style="background:' + SCOL[k] + '"></i>' + l + '</span>').join(''); return; }
  if (!mapping) { el.innerHTML = '<span class="lgtxt">' + (current ? (currentHit ? 'Map the regions of the known part onto the new part (step 3).' : 'Find the sheet-metal parts you already made (step 2).') : 'Add a new part (step 1).') + '</span>'; return; }
  el.innerHTML = '<span class="lgtxt">HAI pairs · same colour on both parts:</span>' + (mapping.matched || []).map((p, i) => '<span class="lg" data-act="lgpair" data-i="' + i + '"><i style="background:' + p.color + '"></i>' + p.label + '</span>').join('');
}

// ---- episodes ----
function chooseEpisode(id) {
  const ep = EPISODES[id]; ONTO.episode = id;
  const lib = $('lib');
  if ([...lib.options].some((o) => o.value === 'smknown')) { lib.value = 'smknown'; lib.dispatchEvent(new Event('change')); }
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
  else if (a === 'dsize') $('drawer').classList.toggle('tall');
  else if (a === 'sheet') { W.tab = 'sheet'; renderDrawer(); }
  else if (a === 'acceptone') { W.accepted[t.dataset.id] = true; touch(); }
  else if (a === 'reject') { delete W.accepted[t.dataset.id]; touch(); }
  else if (a === 'acceptclean') { const n0 = W.rows.filter(accepted).length; W.rows.filter((r) => r.how === 'carried' && rowState(r)[0] !== 'fail').forEach((r) => (W.accepted[r.id] = true)); toast((W.rows.filter(accepted).length - n0) + ' items accepted; inferred, new and flagged ones wait for you.'); touch(); }
  else if (a === 'resetwb') { buildWorkbench(); renderAll(); }
  else if (a === 'dlcsv') download(csv(), stem(current?.name) + '_process_sheet.csv', 'text/csv');
  else if (a === 'dljson') download(jsonOut(), stem(current?.name) + '_process_sheet.json', 'application/json');
});
document.addEventListener('change', (e) => {
  const t = e.target, W = ONTO.wb; if (!W) return;
  if (t.dataset.accept) { if (t.checked) W.accepted[t.dataset.accept] = true; else delete W.accepted[t.dataset.accept]; touch(); }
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

// ---- hover tooltip and face inspector: the sheet-metal feature under the cursor ----
const sideModel = (k) => (k === 'tview' ? ONTO.tgt : ONTO.src);
const sidePart = (k) => (k === 'tview' ? current : currentHit);
const sideBody = (k) => (mapping ? mapping.bodies[k === 'tview' ? 1 : 0] : 0);
function pairOf(k, face) { return mapping ? (mapping.matched || []).find((p) => (k === 'tview' ? p.target : p.source).faces.includes(face)) || null : null; }
const sideId = (k, id) => (k === 'tview' ? 'T·' : 'S·') + id;
function featOfFace(k, m, face) { return m?.sheet.faceOf.get(face) || null; }
function showTip(k, h) {
  const tip = $('tip');
  if (!h) { tip.style.display = 'none'; return; }
  const m = sideModel(k), ok = m && h.body === sideBody(k), id = ok ? featOfFace(k, m, h.face) : null, r = ok ? m.f2r.get(h.face) : null, p = pairOf(k, h.face);
  const parts = [id ? sideId(k, featName(m.sheet, id)) : r ? sideId(k, r.id) : 'face ' + h.face];
  const b = id && k === 'sview' ? ONTO.bind?.get(id) : null; if (b) parts.push(b.punch ? 'seq ' + b.seq + ' · ' + b.punch : b.hardware?.part || b.method);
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
    el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + escH(part.name) + '</div>HOOPS AI is listing this part’s faces…'; placeInsp(k);
    try { m = await factsOf(part.id, h.body); } catch (e) { el.innerHTML = '<span class="x" data-act="closeinsp">✕</span>' + escH(e.message); return; }
  }
  const id = featOfFace(k, m, h.face), r = m.f2r.get(h.face), s = r?.facts.surfaces.find((x) => x.face === h.face);
  if (k === 'tview' && ONTO.step === 4 && ONTO.wb && id && ONTO.wb.rows.some((x) => x.id === id)) { el.style.display = 'none'; selectRow(id); return; }
  const rows = [['Feature', id ? featName(m.sheet, id) : 'side or edge face'], ['HAI region', r ? r.id : '–'], ['Face', h.face + (s ? ' · ' + s.kind + (s.radius ? ' R' + fm(s.radius, 2) : '') + (s.concave != null ? (s.concave ? ' concave' : ' convex') : '') : '')], ['Area', s ? fm(s.area) + ' mm²' : '–']];
  const p = pairOf(k, h.face); if (p) rows.push(['HAI pair', p.label + ' · score ' + p.score.toFixed(3)]);
  let extra = '';
  const b = id && k === 'sview' ? ONTO.bind?.get(id) : null;
  if (b) extra = '<div class="chg on"><b>Known process (' + escH(b.rec) + ')</b><br>' + escH(b.punch ? 'Sequence ' + b.seq + ' · ' + b.punch + ' · ' + b.die + ' · ' + b.kN + ' kN' : b.method + (b.tool ? ' · ' + b.tool : '') + (b.hardware ? ' · ' + b.hardware.part : '')) + '</div>';
  el.innerHTML = '<span class="x" data-act="closeinsp">✕</span><div class="side">' + (k === 'tview' ? 'New part · ' : 'Known part · ') + escH(part.name) + '</div><h4>' + escH(id ? sideId(k, id) : 'face ' + h.face) + '</h4>' + extra
    + '<table>' + rows.map(([a, b2]) => '<tr><td>' + escH(a) + '</td><td>' + escH(b2) + '</td></tr>').join('') + '</table>';
  placeInsp(k);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-act=closeinsp]')) $('insp').style.display = 'none'; });

// ---- boot ----
renderAll();
