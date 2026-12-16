// Single-viewer page, loaded in an iframe by the shell: a viewer only loads the endpoint it was created with,
// so each model gets a fresh page. ?model=<url of .scs>
// Region colouring API (called by the shell through postMessage, or directly as window.regionApi):
//   {cmd:'regions', regions:[{faces:[int], color:'#rrggbb'}], body:<int, default 0>}  colour faces, rest neutral grey
//   {cmd:'focus', index:<int|null>}   one region at full colour, the others tinted (null = all full)
//   {cmd:'clear'}                     restore the model's own colours
import '@ts3d-hoops/web-viewer-components';
import { PickConfig, Point2, SelectionMask, MeshData, MeshInstanceData, LoadSubtreeConfig } from '@ts3d-hoops/web-viewer';

const model = new URLSearchParams(location.search).get('model');
const msg = document.getElementById('msg');
// The Color class must be the viewer's own: a Color imported from @ts3d-hoops/common is a separate copy in this
// bundle, which the model stores but the renderer silently ignores. We take the class from a colour the model returns.
let Color = null, BASE = null, DIM = null;
async function colorClass(node) {
  if (!Color) {
    Color = (await v.viewer.model.getNodeEffectiveFaceColor(node, 0)).constructor;
    BASE = new Color(232, 234, 238);   // light neutral, so region colours stand out (the model default is a blue-grey)
    DIM = new Color(242, 243, 246);
  }
}
let v = null, ready = null, state = { regions: [], body: 0 }, painted = []; // painted: [node, face] set per face
let regionColor = new Map(); // "node:face" -> the region colour last painted there (restored when a pick is removed)

const tint = (h, k) => { const n = parseInt(String(h).replace('#', ''), 16), mix = (v) => Math.round(v + (255 - v) * k);
  return new Color(mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)); };
const hex = (h) => { const n = parseInt(String(h).replace('#', ''), 16); return new Color((n >> 16) & 255, (n >> 8) & 255, n & 255); };

// B-rep bodies (nodes with faces) in tree order. HOOPS AI names a body by its index in the CAD file;
// we assume the same order here (verified on single-body parts: face counts match).
async function bodies() {
  const m = v.viewer.model, out = [];
  const walk = async (n) => {
    let fc = 0; try { fc = await m.getFaceCount(n); } catch { /* not a body */ }
    if (fc) out.push({ node: n, faces: fc });
    for (const c of m.getNodeChildren(n)) await walk(c);
  };
  await walk(m.getAbsoluteRootNode());
  return out;
}

async function paint(focus = null) {
  await ready;
  const m = v.viewer.model, all = await bodies();
  const b = all[state.body] || all[0];
  if (!b) return { error: 'no body with faces' };
  await colorClass(b.node);
  // unsetNodesFaceColor clears the node colour but not per-face colours, so clear those one by one
  for (const [n, f] of painted) m.unsetNodeFaceColor(n, f);
  painted = []; regionColor = new Map();
  await m.unsetNodesFaceColor(all.map((x) => x.node));
  m.setNodesFaceColor(all.map((x) => x.node), BASE);
  // focus keeps every region's colour: the focused pair at full strength, the others as a light tint of their own colour
  state.regions.forEach((r, i) => {
    const c = focus == null || focus === i ? hex(r.color) : tint(r.color, 0.6);
    for (const f of r.faces) if (f >= 0 && f < b.faces) { m.setNodeFaceColor(b.node, f, c); painted.push([b.node, f]); regionColor.set(b.node + ':' + f, c); }
  });
  v.viewer.redraw();
  return { node: b.node, faceCount: b.faces, bodies: all.length };
}

async function handle(d) {
  if (!d || !d.cmd) return null;
  if (d.cmd === 'regions') { state = { regions: d.regions || [], body: d.body || 0 }; return paint(); }
  if (d.cmd === 'focus') { const r = await paint(d.index ?? null); await look(d.view || null); return r; }
  if (d.cmd === 'clear') {
    await ready; const m = v.viewer.model, all = await bodies();
    for (const [n, f] of painted) m.unsetNodeFaceColor(n, f);
    painted = []; state.regions = []; regionColor = new Map();
    await m.unsetNodesFaceColor(all.map((x) => x.node)); v.viewer.redraw(); return { cleared: true };
  }
  if (d.cmd === 'info') { await ready; return { bodies: await bodies() }; }
  if (d.cmd === 'check') return checkKinds(d.kinds || [], d.body || 0);
  if (d.cmd === 'pick') {
    picking = !!d.on;
    if (!picking) { inSelection = true; try { v?.viewer?.selectionManager?.clear(); } finally { inSelection = false; } }
    return { picking };
  }
  if (d.cmd === 'pickClear') { await clearPicks(); return { faces: [] }; }
  if (d.cmd === 'sync') { syncOn = !!d.on; if (d.align != null) alignOn = !!d.align; return { sync: syncOn, align: alignOn }; }
  if (d.cmd === 'bbox') return partBBox(); // the part only, not paths or a vise
  if (d.cmd === 'paths') return addPaths(d.groups || []);
  if (d.cmd === 'pathsShow') return showPaths(d.keys || []);
  if (d.cmd === 'pathsClear') return clearPaths();
  if (d.cmd === 'fixture') return placeFixture(d);
  if (d.cmd === 'fixtureClear') return clearFixture();
  if (d.cmd === 'setCam') return setCam(d);
  if (d.cmd === 'triad') { await ready; const t = v.viewer.view.axisTriad; d.on ? await t.enable() : await t.disable(); return { triad: t.getEnabled() }; }
  if (d.cmd === 'frame') { customR = d.R || null; if (d.align != null) alignOn = !!d.align; return { ok: true }; }
  if (d.cmd === 'camState') { await ready; return relCam(); }
  if (d.cmd === 'syncCam') { await ready; await applyRelCam(d.cam); return { ok: true }; }
  return null;
}
window.regionApi = handle;
window.addEventListener('message', async (e) => {
  if (e.origin !== location.origin) return;
  const r = await handle(e.data);
  if (r && e.data.reqId) e.source.postMessage({ reqId: e.data.reqId, result: r }, e.origin);
});

if (!model) {
  msg.textContent = '';
} else {
  v = document.createElement('hoops-web-viewer');
  v.setAttribute('enginepath', './engine');
  v.setAttribute('endpointuri', model);
  ready = new Promise((ok) => v.addEventListener('hwvModelStructureReady', ok, { once: true }));
  v.addEventListener('hwvModelStructureReady', () => {
    applyPmi();
    // the dark stage of the ontology demo v3
    bodies().then(async (all) => { if (!all[0]) return; await colorClass(all[0].node);
      try { v.viewer.view.setBackgroundColor(new Color(20, 27, 38), new Color(44, 60, 82)); v.viewer.redraw(); } catch { /* keep the default */ } });
    // the HVW axis triad (file axes of this part), lower right: the region inspector sits lower left
    try { const t = v.viewer.view.axisTriad; t.setAnchor(2 /* OverlayAnchor.LowerRightCorner */).then(() => t.enable()); } catch (e) { console.warn('axis triad', e); }
    msg.remove();
    console.log('[codecraft] model ready: ' + model);
    partBBox().then(() => parent.postMessage({ viewerReady: true, model }, location.origin));
  });
  v.addEventListener('hwvModelLoadFailure', (e) => {
    msg.textContent = 'Model failed to load (see console).';
    console.error('HOOPS Web Viewer: modelLoadFailure', e.detail);
  });
  document.getElementById('host').appendChild(v);
  window.viewer = v;
}

// ---- PMI: hidden by default, shown only when the PMI button is on ----------------------------
// NodeType: PmiBody = 4, Pmi = 11. Hidden in the viewer, so one converted model serves both states.
let pmiOn = false, pmiTries = 0;
// PMI plays no part in this demo (only the Ontology and Inspection planning demos use it): the PMI the model carries is
// kept hidden and there is no PMI button.
const PMI_TOGGLE = false;
async function applyPmi() {
  const m = v?.viewer?.model; if (!m) return;
  const ids = []; let seen = 0;
  const walk = (id) => {
    if (seen++ > 20000) return;
    const t = m.getNodeType(id);
    if (t === 11 || t === 4) { ids.push(id); return; }
    for (const k of m.getNodeChildren(id)) walk(k);
  };
  walk(m.getAbsoluteRootNode());
  const btn = document.getElementById('pmi-btn');
  if (!PMI_TOGGLE) { if (ids.length) await m.setNodesVisibility(ids, false); else if (pmiTries++ < 20) setTimeout(applyPmi, 500); return; }
  if (!ids.length) { if (pmiTries++ < 20) setTimeout(applyPmi, 500); return; } // no PMI (yet): button stays hidden
  btn.hidden = false;
  btn.classList.toggle('on', pmiOn);
  btn.title = pmiOn ? 'PMI shown: click to hide' : 'PMI hidden: click to show';
  await m.setNodesVisibility(ids, pmiOn);
}
document.getElementById('pmi-btn')?.addEventListener('click', () => { pmiOn = !pmiOn; applyPmi(); });

// ---- face numbering check -------------------------------------------------------------------
// HOOPS AI names faces by B-rep index from its own load of the CAD file; colours are applied by index in this
// viewer's load (HOOPS Converter). Compare the surface kind of every face to prove both loads number faces alike.
// HAI SurfaceKind: 0 plane, 1 cylinder, 2 cone, 3 sphere, 4 torus, 5 freeform. The viewer's face properties do not
// tell a sphere from a cylinder (both carry radius/origin/normal), so 1 and 3 count as the same here.
async function checkKinds(haiKinds, body) {
  await ready;
  const m = v.viewer.model, all = await bodies(), b = all[body] || all[0];
  if (!b) return { ok: false, reason: 'no body with faces' };
  if (b.faces !== haiKinds.length) return { ok: false, reason: 'face count differs: viewer ' + b.faces + ', HOOPS AI ' + haiKinds.length };
  const norm = (k) => (k === 3 ? 1 : k);
  let same = 0;
  for (let f = 0; f < b.faces; f++) {
    let p = null; try { p = await m.getFaceProperty(b.node, f); } catch { /* none */ }
    const d = p ? JSON.parse(JSON.stringify(p)) : {};
    const k = 'halfAngle' in d ? 2 : ('majorRadius' in d || 'minorRadius' in d) ? 4 : 'radius' in d ? 1 : ('normal' in d && 'origin' in d) ? 0 : 5;
    if (norm(k) === norm(haiKinds[f])) same++;
  }
  return { ok: same === b.faces, same, total: b.faces };
}

// ---- camera: look at one region (view = {center, normal|null, size}), or the whole part (view = null) ------------
// HOOPS AI gives a region's centre and size in the units of the CAD file; the viewer shows the part in its own units
// (an inch STEP file is shown in mm). The ratio of the two diagonals of the part gives the scale (snapped to a known
// unit ratio when it is one).
async function toViewer(view) {
  const b = await v.viewer.model.getModelBounding(true, false);
  const d = Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
  let k = d / view.diag;
  for (const c of [1, 25.4, 1 / 25.4, 10, 0.1, 1000, 0.001]) if (Math.abs(k / c - 1) < 0.05) { k = c; break; }
  return k === 1 ? view : { ...view, center: view.center.map((x) => x * k), size: view.size * k };
}
async function look(view) {
  await ready;
  muteUntil = Date.now() + 900; // a focus move is set on both viewers by the shell: do not echo it
  const hwv = v.viewer;
  if (view && view.diag > 0) view = await toViewer(view);
  anchor = view ? { c: view.center, d: view.size * 8 || 1 } : null; // camera sync turns around the focused region
  if (!view) { await hwv.view.fitWorld(400); return; }
  const cam = hwv.view.getCamera();
  const P = cam.getPosition().constructor;
  const pos = cam.getPosition(), tgt = cam.getTarget(), up = cam.getUp();
  const c = view.center;
  // look along the region's outward normal when it has one (a plane, a boss); a hole or a ring averages to no
  // normal, so keep the current viewing direction
  let d = view.keepDir ? null : view.normal; // keepDir: the shell keeps the angle you look from (linked cameras)
  if (!d) { const x = pos.x - tgt.x, y = pos.y - tgt.y, z = pos.z - tgt.z, l = Math.hypot(x, y, z) || 1; d = [x / l, y / l, z / l]; }
  else { // tilt a little off the normal, so the region's walls and its surroundings read as 3D
    const side = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    d = [d[0] + 0.35 * side[0], d[1] + 0.35 * side[1], d[2] + 0.35 * side[2]];
    const l = Math.hypot(...d); d = d.map((x) => x / l);
  }
  const span = view.size * 4, dist = view.size * 8;
  cam.setTarget(new P(c[0], c[1], c[2]));
  cam.setPosition(new P(c[0] + d[0] * dist, c[1] + d[1] * dist, c[2] + d[2] * dist));
  const dot = Math.abs(up.x * d[0] + up.y * d[1] + up.z * d[2]);
  if (dot > 0.95) cam.setUp(Math.abs(d[2]) < 0.9 ? new P(0, 0, 1) : new P(0, 1, 0));
  cam.setWidth(span); cam.setHeight(span);
  await hwv.view.setCamera(cam, 500);
}

// ---- face picking (target): each click adds or removes one face; the picks are shown in amber ------------------
// The face index of a click (getCadFaceIndex) is the B-rep face index HOOPS AI uses, on the body node that was hit.
let picking = false, picks = new Map(); // "node:face" -> {node, face}
const PICK = [255, 176, 0];
async function clearPicks() {
  if (!v?.viewer) return;
  const m = v.viewer.model;
  for (const { node, face } of picks.values()) unpickColor(m, node, face);
  picks.clear();
  v.viewer.redraw();
  reportPicks();
}
// a face leaving the pick set goes back to its region colour, if it has one, else to the model colour
function unpickColor(m, node, face) {
  const c = regionColor.get(node + ':' + face);
  if (c) m.setNodeFaceColor(node, face, c); else m.unsetNodeFaceColor(node, face);
}
async function reportPicks() {
  const all = v?.viewer ? await bodies() : [];
  const list = [...picks.values()];
  const body = list.length ? all.findIndex((b) => b.node === list[0].node) : 0;
  parent.postMessage({ picks: { faces: list.map((p) => p.face).sort((a, b) => a - b), body: Math.max(body, 0),
    bodies: new Set(list.map((p) => p.node)).size } }, location.origin);
}
let inSelection = false; // selectionManager.clear() fires the selection event again: do not re-enter
function onSelection() {
  if (inSelection) return;
  const sm = v.viewer.selectionManager, m = v.viewer.model;
  if (!picking) { // a plain click: the inspector shows the region, so drop the viewer's own selection highlight (as v3)
    if ((sm.getResults ? sm.getResults() : []).length) { inSelection = true; try { sm.clear(); } finally { inSelection = false; } }
    return;
  }
  const items = sm.getResults ? sm.getResults() : [];
  if (!items.length) return; // the empty selection that clear() itself announces
  const it = items[items.length - 1];
  const fe = it?.getFaceEntity ? it.getFaceEntity() : null;
  inSelection = true;
  try { sm.clear(); } finally { inSelection = false; } // the picks are shown by colour, not by the selection highlight
  if (!fe) return;
  const node = it.getNodeId(), face = fe.getCadFaceIndex();
  const k = node + ':' + face;
  if (picks.has(k)) { picks.delete(k); unpickColor(m, node, face); }
  else {
    if (!Color) colorClass(node).then(() => { m.setNodeFaceColor(node, face, new Color(...PICK)); v.viewer.redraw(); });
    else m.setNodeFaceColor(node, face, new Color(...PICK));
    picks.set(k, { node, face });
  }
  v.viewer.redraw();
  reportPicks();
}
if (v) v.addEventListener('hwvSelectionArray', onSelection);


// ---- hover and click (ontology demo v3): the face under the mouse goes to the shell, which shows the region tooltip
// and, on a plain click, the region inspector. Off while picking faces (that click is a pick).
let bodyList = null, hoverBusy = false, downAt = null;
async function faceAt(e) {
  if (!v?.viewer) return null;
  const host = document.getElementById('host'), rc = host.getBoundingClientRect();
  try {
    const it = await v.viewer.view.pickFromPoint(new Point2(e.clientX - rc.left, e.clientY - rc.top), new PickConfig(SelectionMask.Face));
    const fe = it && it.getFaceEntity ? it.getFaceEntity() : null;
    if (!fe) return null;
    if (!bodyList) bodyList = await bodies();
    return { face: fe.getCadFaceIndex(), body: Math.max(0, bodyList.findIndex((b) => b.node === it.getNodeId())) };
  } catch { return null; }
}
const hostEl = document.getElementById('host');
hostEl.addEventListener('pointermove', async (e) => {
  if (hoverBusy || picking || e.buttons) return;
  hoverBusy = true;
  const f = await faceAt(e);
  hoverBusy = false;
  parent.postMessage({ hover: f ? { ...f, x: e.clientX, y: e.clientY } : null }, location.origin);
});
hostEl.addEventListener('pointerleave', () => parent.postMessage({ hover: null }, location.origin));
hostEl.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
hostEl.addEventListener('pointerup', async (e) => {
  if (!downAt || picking || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) { downAt = null; return; }
  downAt = null;
  // the region is shown by the inspector, not by the viewer's own selection highlight (as v3)
  inSelection = true; try { v?.viewer?.selectionManager?.clear(); } finally { inSelection = false; }
  const f = await faceAt(e);
  parent.postMessage({ clickFace: f }, location.origin);
});


// ---- camera sync (shell option "Sync cameras"): the camera is sent relative to this part's bounding box (direction,
// up, target offset and zoom in units of the part's diagonal), so parts of different size and position line up.
// With "Align by part shape" (alignOn) the camera is also expressed in the part's own frame instead of the file axes:
// x' = the longest side of the bounding box, y' = the middle one, z' = x' × y' (the thin side for a plate). Two parts
// modelled in different file orientations (a plate drawn in XY, another in YZ) are then seen the same way.
// While a region pair is focused (look(view)), the camera is sent relative to that region (its centre, and a length of
// 8 × its size) instead of the whole part, so orbiting around a region on one part orbits around its pair on the other.
let syncOn = false, alignOn = true, muteUntil = 0, box = null, camQueued = false, anchor = null;
// customR: a frame set by the shell (Align by HAI pairs: the known part turned onto the new part's frame)
let customR = null;
const frameOf = (B) => anchor || B;
async function partBox() {
  if (box) return box;
  const b = await v.viewer.model.getModelBounding(true, false);
  const c = [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2];
  const ext = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
  const ord = [0, 1, 2].sort((i, j) => ext[j] - ext[i]);
  const e = (i) => [0, 1, 2].map((k) => (k === i ? 1 : 0));
  const X = e(ord[0]), Y = e(ord[1]), Z = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
  box = { c, d: Math.hypot(...ext) || 1, R: [X, Y, Z] };
  return box;
}
// world vector -> part frame, and back (R is orthonormal: its transpose is its inverse)
const frameR = (B) => customR || (alignOn ? B.R : null);
const toPart = (B, w) => { const R = frameR(B); return R ? R.map((r) => r[0] * w[0] + r[1] * w[1] + r[2] * w[2]) : w; };
const fromPart = (B, q) => { const R = frameR(B); return R ? [0, 1, 2].map((k) => R[0][k] * q[0] + R[1][k] * q[1] + R[2][k] * q[2]) : q; };
async function relCam() {
  const B = await partBox(), F = frameOf(B), cam = v.viewer.view.getCamera(), p = cam.getPosition(), t = cam.getTarget(), u = cam.getUp();
  return { dir: toPart(B, [(p.x - t.x) / F.d, (p.y - t.y) / F.d, (p.z - t.z) / F.d]), toff: toPart(B, [(t.x - F.c[0]) / F.d, (t.y - F.c[1]) / F.d, (t.z - F.c[2]) / F.d]),
    up: toPart(B, [u.x, u.y, u.z]), w: cam.getWidth() / F.d, h: cam.getHeight() / F.d };
}
async function applyRelCam(r) {
  if (!r) return;
  const B = await partBox(), cam = v.viewer.view.getCamera(), P = cam.getPosition().constructor;
  const F = frameOf(B), off = fromPart(B, r.toff), dir = fromPart(B, r.dir), up = fromPart(B, r.up);
  const t = [0, 1, 2].map((i) => F.c[i] + off[i] * F.d);
  muteUntil = Date.now() + 150; // the camera callback fires for this change too: do not send it back
  cam.setTarget(new P(t[0], t[1], t[2]));
  cam.setPosition(new P(t[0] + dir[0] * F.d, t[1] + dir[1] * F.d, t[2] + dir[2] * F.d));
  cam.setUp(new P(up[0], up[1], up[2]));
  cam.setWidth(r.w * F.d); cam.setHeight(r.h * F.d);
  await v.viewer.view.setCamera(cam, 0);
}
function onCamera() {
  if (!syncOn || Date.now() < muteUntil || camQueued) return;
  camQueued = true;
  requestAnimationFrame(async () => { camQueued = false; if (Date.now() < muteUntil) return; parent.postMessage({ cam: await relCam() }, location.origin); });
}
if (v) ready.then(() => { try { v.viewer.setCallbacks({ camera: onCamera }); } catch (e) { console.warn('camera callback', e); } });



// ---- setup simulation (Demo 05): toolpaths as polylines, a workholding model under the part, a camera per setup ---------
// Paths come from the shell already placed in this part's frame (model units). One mesh instance per group (a tool, or a
// slice of a tool's path for the progressive drawing), shown or hidden by key.
let pathNodes = new Map(), fixtureNodes = [], partBB = null;
// the part's own box, measured once before anything (a vise, paths) is added to the scene
async function partBBox() {
  await ready;
  if (!partBB) { const all = (await bodies()).filter((x) => !fixtureNodes.length); const b = all.length ? await v.viewer.model.getNodesBounding(all.map((x) => x.node)) : await v.viewer.model.getModelBounding(true, false);
    partBB = { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] }; }
  return partBB;
}
async function lineColor(rgb) { if (!Color) { const all = await bodies(); if (all[0]) await colorClass(all[0].node); } return new Color(rgb[0], rgb[1], rgb[2]); }
async function addPaths(groups) {
  await ready; const m = v.viewer.model;
  for (const g of groups) {
    if (!g.polys?.length) continue;
    const md = new MeshData();
    for (const p of g.polys) if (p.length >= 6) md.addPolyline(new Float32Array(p));
    const mesh = await m.createMesh(md);
    const inst = new MeshInstanceData(mesh, null, 'path ' + g.key, null, await lineColor(g.color || [0, 0, 0]));
    const node = await m.createMeshInstance(inst, null, true, true);
    if (g.hidden) await m.setNodesVisibility([node], false);
    pathNodes.set(g.key, node);
  }
  v.viewer.redraw();
  return { paths: pathNodes.size };
}
async function showPaths(keys) {
  await ready; const m = v.viewer.model, on = new Set(keys), show = [], hide = [];
  for (const [k, n] of pathNodes) (on.has(k) ? show : hide).push(n);
  if (show.length) await m.setNodesVisibility(show, true);
  if (hide.length) await m.setNodesVisibility(hide, false);
  v.viewer.redraw(); return { shown: show.length };
}
async function clearPaths() {
  await ready; const ids = [...pathNodes.values()]; pathNodes = new Map();
  if (ids.length) await v.viewer.model.deleteMeshInstances(ids);
  v.viewer.redraw(); return { cleared: ids.length };
}
// A workholding model, placed by the shell's frame: its smallest bounding-box side is taken as its height (up), its longest
// as the jaw travel. It is turned so up -> d.up and travel -> d.travel (part frame), and its top centre is put at d.at.
async function placeFixture(d) {
  await ready; await clearFixture();
  const m = v.viewer.model, root = m.getAbsoluteRootNode();
  const cfg = new LoadSubtreeConfig();
  const nodes = await m.loadSubtreeFromScsFile(root, d.url, cfg);
  fixtureNodes = nodes;
  const b = await m.getNodesBounding(nodes);
  const lo = [b.min.x, b.min.y, b.min.z], hi = [b.max.x, b.max.y, b.max.z], ext = [0, 1, 2].map((i) => hi[i] - lo[i]);
  const ord = [0, 1, 2].sort((i, j) => ext[i] - ext[j]); // [height, width, travel]
  // the model's units: a workholding model is 150-1500 mm long; its file may be in metres or inches
  const big = Math.max(...ext); let k = 1; for (const c of [1, 1000, 25.4, 10]) if (big * c >= 120 && big * c <= 2000) { k = c; break; }
  const e = (i) => [0, 1, 2].map((k) => (k === i ? 1 : 0)), cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  const eUp = e(d.flipUp ? ord[0] : ord[0]), eTr = e(ord[2]), eW = cross(eUp, eTr); // local right-handed frame (travel, width, up)
  const up = d.up, tr = d.travel, w = cross(up, tr);
  // R maps local -> part frame: R = [tr w up] * [eTr eW eUp]^T
  const R = [0, 1, 2].map((r) => [0, 1, 2].map((c) => k * (tr[r] * eTr[c] + w[r] * eW[c] + up[r] * eUp[c])));
  const topLocal = [0, 1, 2].map((i) => (i === ord[0] ? hi[i] : (lo[i] + hi[i]) / 2));
  const t = [0, 1, 2].map((r) => d.at[r] - (R[r][0] * topLocal[0] + R[r][1] * topLocal[1] + R[r][2] * topLocal[2]));
  const M = (await m.getNodeMatrix(root)).constructor, mat = new M();
  const a = [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, t[0], t[1], t[2], 1]; // column-major
  for (let i = 0; i < 16; i++) mat.m[i] = a[i];
  for (const n of nodes) await m.setNodeMatrix(n, mat);
  try { await m.setNodesFaceColor(nodes, await lineColor([150, 158, 170])); } catch { /* keep its own colours */ }
  v.viewer.redraw();
  return { fixture: nodes.length, size: ext.map((v) => v * k), scale: k };
}
async function clearFixture() {
  await ready; if (!fixtureNodes.length) return { cleared: 0 };
  const m = v.viewer.model, n = fixtureNodes; fixtureNodes = [];
  for (const x of n) { try { await m.deleteNode(x); } catch { try { await m.setNodesVisibility([x], false); } catch { /* gone */ } } }
  v.viewer.redraw(); return { cleared: n.length };
}
// look at the part from the spindle of a setup: target, viewing direction (from the part to the eye), up, and size
async function setCam(d) {
  await ready; const cam = v.viewer.view.getCamera(), P = cam.getPosition().constructor, dist = d.size * 3;
  muteUntil = Date.now() + 900; anchor = null;
  cam.setTarget(new P(...d.target)); cam.setPosition(new P(d.target[0] + d.dir[0] * dist, d.target[1] + d.dir[1] * dist, d.target[2] + d.dir[2] * dist));
  cam.setUp(new P(...d.up)); cam.setWidth(d.size * 1.6); cam.setHeight(d.size * 1.6);
  await v.viewer.view.setCamera(cam, d.ms ?? 600); return { ok: true };
}
