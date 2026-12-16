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
    if (e.data?.cam && $('syncCam').checked) { const o = k === 'tview' ? 'sview' : 'tview'; if (frames[o].ready) tell(o, { cmd: 'syncCam', cam: e.data.cam }); }
    if (e.data?.picks && k === 'tview') onPicks(e.data.picks);
    if (e.data?.reqId && pendingReq[e.data.reqId]) { pendingReq[e.data.reqId](e.data.result); delete pendingReq[e.data.reqId]; }
  }
});
const waitReady = (k) => (frames[k].ready ? Promise.resolve() : new Promise((r) => frames[k].waiters.push(r)));
async function tell(k, msg) {
  await waitReady(k);
  const reqId = Math.random().toString(36).slice(2);
  return new Promise((r) => { pendingReq[reqId] = r; $(k).contentWindow.postMessage({ ...msg, reqId }, location.origin); });
}

// ---- camera sync between the two viewers: on by default; each viewer sends its camera relative to its own part, the shell forwards it.
// "Align by part shape": both viewers express the camera in their part's own frame (longest side, middle side, normal),
// so parts modelled in different file orientations still line up. "Axis triad": the HVW triad of each part's file axes.
const camOpts = () => ({ on: $('syncCam').checked, align: $('alignCam').checked });
async function resync() {
  if ($('syncCam').checked && frames.tview.ready && frames.sview.ready) { const c = await tell('tview', { cmd: 'camState' }); if (c) await tell('sview', { cmd: 'syncCam', cam: c }); }
}
async function syncViewer(k) {
  await tell(k, { cmd: 'sync', ...camOpts() });
  await tell(k, { cmd: 'triad', on: $('triad').checked });
  const o = k === 'tview' ? 'sview' : 'tview';
  if ($('syncCam').checked && frames[o].ready) { const c = await tell(o, { cmd: 'camState' }); if (c) await tell(k, { cmd: 'syncCam', cam: c }); }
}
for (const id of ['syncCam', 'alignCam']) $(id).addEventListener('change', async () => {
  await Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'sync', ...camOpts() })));
  await resync();
});
$('triad').addEventListener('change', () => Promise.all(['tview', 'sview'].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'triad', on: $('triad').checked }))));

function show(frame, nameEl, part) {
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

// Default target: chosen by HOOPS AI's own scores (SIGNAL v3 search of each NIST part over the NIST set, Dec 2026). CTC 02
// finds FTC 07 at 0.515, the best pair of the set; the first part of the list (CTC 01) finds only 0.45.
const DEFAULT_TARGET = 'nist_ctc_02_asme1_ap242-e2.stp';
async function loadLibrary() {
  const lib = await api('/api/library');
  const sel = $('target');
  sel.innerHTML = '';
  const groups = {};
  for (const p of lib) {
    const g = p.group || 'Parts';
    if (!groups[g]) { groups[g] = document.createElement('optgroup'); groups[g].label = g; sel.appendChild(groups[g]); }
    groups[g].appendChild(new Option(p.name, p.id));
  }
  if (!lib.length) status('No target parts found - see /api/status', true);
  else if (current && lib.some((p) => p.id === current.id)) sel.value = current.id; // keep the user's target
  else { // first start: the NIST part with the best match in the NIST set (CTC 02 -> FTC 07, HAI score 0.515), else the first part
    const d = lib.find((p) => p.name.toLowerCase() === DEFAULT_TARGET) || lib[0];
    sel.value = d.id; selectTarget({ id: d.id, name: d.name });
  }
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

// ---- resizable results panel: drag the splitter; thumbnails grow with the panel ---------------------
(function splitter() {
  const main = document.querySelector('main'), sp = $('splitter');
  const setW = (w) => { main.style.setProperty('--aside', Math.round(w) + 'px'); };
  try { const w = Number(localStorage.getItem('hai-aside')); if (w) setW(w); } catch { /* storage unavailable */ }
  sp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging'); // iframes must not swallow the pointer while dragging
    const right = main.getBoundingClientRect().right - 22;
    const move = (ev) => setW(Math.min(Math.max(right - ev.clientX, 240), main.clientWidth * 0.6));
    const up = () => {
      document.body.classList.remove('dragging');
      sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up);
      try { localStorage.setItem('hai-aside', parseInt(getComputedStyle(main).getPropertyValue('--aside'), 10)); } catch { /* ignore */ }
    };
    sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
  });
})();

// ---- region mapping -------------------------------------------------------------------------
// The similar part is the source (known part, its knowledge is what transfers); the target is the new part.
// Each matched pair gets one colour on both parts; the legend focuses one pair in both viewers.
let mapping = null;
function resetRegions() {
  mapping = null;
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
    mapping = { key, bodies, bulk: null, sels: [] };
  }
  if (kind === 'bulk') mapping.bulk = r; else mapping.sels.push(r);
  renderRegions(r, kind, dropped);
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

async function paintBoth(focus) {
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
  Promise.all([tell('sview', { cmd: 'focus', index: i, view: p ? p.source.view : null }),
    tell('tview', { cmd: 'focus', index: i, view: p ? p.target.view : null })]);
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
