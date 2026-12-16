// Camera link between the two viewers (all demos). Each viewer reports its camera relative to its own part: direction,
// up, target offset and zoom in units of the part's diagonal, in the part's frame (see viewer.js). This module decides
// how a camera move on one part maps onto the other:
// - "Sync cameras" LINKS the two views as they are when you tick it: the difference between them (a rotation, a zoom
//   ratio) is kept, and every orbit, zoom or pan on one part moves the other by the same amount. Nothing snaps back,
//   so you can line the parts up by hand, then tick Sync.
// - "Copy view →" / "← Copy view" sets one part's view on the other once (then the link has no difference).
// - "Align by": the frame each part's camera is expressed in. "HAI pairs" turns the known part so that the regions HAI
//   paired face the same way on both parts (a best-fit rotation of the pair centres and normals, Horn's method);
//   "part shape" uses each part's longest, middle and thin sides; "file axes" uses the axes of the CAD files.
// - Focusing a pair keeps the angle you are looking from while Sync is on (each camera moves to its own region).
const T = 'tview', S = 'sview';
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
const mul = (M, v) => M.map((r) => dot(r, v));
const tr = (M) => [0, 1, 2].map((i) => M.map((r) => r[i]));
const mm = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
// orthonormal basis of a camera: viewing direction, up (made orthogonal), side; as the columns of a matrix
function basis(c) { const d = nrm(c.dir), u = nrm(c.up.map((x, i) => x - dot(c.up, d) * d[i])), s = crs(d, u); return [0, 1, 2].map((i) => [d[i], u[i], s[i]]); }

export function createCamLink({ $, tell, frames, mapping }) {
  let link = null; // { O: T->S rotation, kd, kw, a0, b0 } in the cameras' relative frames
  const syncOn = () => $('syncCam').checked;
  const mode = () => $('alignCam').value;
  const ready = () => frames[T].ready && frames[S].ready;
  const state = (k) => tell(k, { cmd: 'camState' });
  async function capture() {
    if (!ready()) { link = null; return; }
    const [a, b] = await Promise.all([state(T), state(S)]); if (!a || !b) return;
    link = { O: mm(basis(b), tr(basis(a))), kd: (Math.hypot(...b.dir) || 1) / (Math.hypot(...a.dir) || 1), kw: (b.w || 1) / (a.w || 1), a0: a, b0: b };
  }
  // a camera of one part -> the camera of the other part, keeping the difference captured in the link
  function map(from, c) {
    if (!link) return c;
    const fwd = from === T, O = fwd ? link.O : tr(link.O), kd = fwd ? link.kd : 1 / link.kd, kw = fwd ? link.kw : 1 / link.kw;
    const a0 = fwd ? link.a0 : link.b0, b0 = fwd ? link.b0 : link.a0;
    const toff = mul(O, c.toff.map((x, i) => x - a0.toff[i])).map((x, i) => b0.toff[i] + x * kw);
    return { dir: mul(O, c.dir).map((x) => x * kd), up: mul(O, c.up), toff, w: c.w * kw, h: c.h * kw };
  }
  async function onCam(from, c) { if (!syncOn()) return; const o = from === T ? S : T; if (frames[o].ready) await tell(o, { cmd: 'syncCam', cam: map(from, c) }); }
  async function copy(from) {
    const to = from === T ? S : T; if (!frames[from].ready || !frames[to].ready) return;
    const c = await state(from); if (c) await tell(to, { cmd: 'syncCam', cam: c });
    if (syncOn()) await capture();
  }
  // the frame of each viewer for the current "Align by" choice
  let pairInfo = null;
  async function applyFrames() {
    const m = mode(), opts = { on: syncOn(), align: m !== 'file' };
    let Rs = null; pairInfo = null;
    if (m === 'pairs') { pairInfo = pairRotation(mapping()); if (pairInfo) Rs = tr(pairInfo.M); }
    const note = $('alignNote');
    if (note) {
      const t = m !== 'pairs' ? ['', ''] : !mapping()?.matched?.length ? ['(part shape)', 'Map the regions first: until then the parts are lined up by their shape']
        : pairInfo ? ['✓ ' + pairInfo.n + ' pairs', 'The known part is turned by the best fit of ' + pairInfo.n + ' HAI pairs (residual ' + Math.round(pairInfo.rms * 100) + '% of the part size)']
        : ['(part shape)', 'The HAI pairs do not agree on one rotation (or there are fewer than 3 good ones): the parts are lined up by their shape'];
      note.textContent = t[0]; note.title = t[1];
    }
    await Promise.all([T, S].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'sync', ...opts })));
    await Promise.all([T, S].filter((k) => frames[k].ready).map((k) => tell(k, { cmd: 'frame', R: Rs ? (k === S ? Rs : I3) : null, align: m !== 'file' })));
  }
  // a viewer (re)loaded a part: same frame, same view as the other part, no difference
  async function viewerReady(k) {
    await applyFrames();
    await tell(k, { cmd: 'triad', on: $('triad').checked });
    const o = k === T ? S : T;
    if (syncOn() && frames[o].ready) { const c = await state(o); if (c) await tell(k, { cmd: 'syncCam', cam: c }); await capture(); }
  }
  // the user changed "Align by", or HAI produced a new mapping: re-frame and line the known part up with the new part
  async function realign() { await applyFrames(); if (ready()) await copy(T); }
  // both viewers moved to a pair (or back to the whole part): keep the angle while linked, then re-capture the link
  const keepDir = () => syncOn();
  async function afterFocus() { if (syncOn()) await capture(); }
  async function syncToggled() { await applyFrames(); if (syncOn()) await capture(); else link = null; }
  return { onCam, copy, viewerReady, realign, keepDir, afterFocus, syncToggled, applyFrames, pairInfo: () => pairInfo };
}

// best rotation M with source ≈ M · target from the HAI pairs (centres scaled by each part's diagonal, and normals),
// Horn's quaternion method; null when fewer than 3 usable pairs or when they do not agree
export function pairRotation(mp) {
  const ps = (mp?.matched || []).filter((p) => p.source?.view?.center && p.target?.view?.center && p.score >= 0.3);
  if (ps.length < 3) return null;
  const w = ps.map((p) => p.score), W = w.reduce((a, b) => a + b, 0);
  const sc = (v) => v.diag || 1;
  const X = ps.map((p) => p.target.view.center.map((x) => x / sc(p.target.view))), Y = ps.map((p) => p.source.view.center.map((x) => x / sc(p.source.view)));
  const mx = [0, 1, 2].map((i) => X.reduce((a, x, j) => a + w[j] * x[i], 0) / W), my = [0, 1, 2].map((i) => Y.reduce((a, y, j) => a + w[j] * y[i], 0) / W);
  const Sm = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const add = (x, y, k) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) Sm[i][j] += k * x[i] * y[j]; };
  ps.forEach((p, j) => {
    add(X[j].map((v, i) => v - mx[i]), Y[j].map((v, i) => v - my[i]), w[j]);
    if (p.target.view.normal && p.source.view.normal) add(p.target.view.normal, p.source.view.normal, w[j] * 0.05); // directions count, a little
  });
  const [[a, b, c], [d, e, f], [g, h, i]] = Sm;
  const N = [[a + e + i, h - f, c - g, d - b], [h - f, a - e - i, b + d, c + g], [c - g, b + d, -a + e - i, f + h], [d - b, c + g, f + h, -a - e + i]];
  const q = topEigen(N), [q0, q1, q2, q3] = q;
  const Mt = [[q0 * q0 + q1 * q1 - q2 * q2 - q3 * q3, 2 * (q1 * q2 - q0 * q3), 2 * (q1 * q3 + q0 * q2)],
    [2 * (q1 * q2 + q0 * q3), q0 * q0 - q1 * q1 + q2 * q2 - q3 * q3, 2 * (q2 * q3 - q0 * q1)],
    [2 * (q1 * q3 - q0 * q2), 2 * (q2 * q3 + q0 * q1), q0 * q0 - q1 * q1 - q2 * q2 + q3 * q3]];
  const M = tr(Mt); // with N built this way the quaternion gives target ← source: transpose
  const res = ps.map((p, j) => { const r = mul(M, X[j].map((v, k) => v - mx[k])); return Math.hypot(...r.map((v, k) => v - (Y[j][k] - my[k]))); });
  const rms = Math.sqrt(res.reduce((s, v, j) => s + w[j] * v * v, 0) / W);
  return rms > (ps.length >= 5 ? 0.25 : 0.1) ? null : { M, n: ps.length, rms }; // few pairs: they must agree closely
}
// eigenvector of the largest eigenvalue of a symmetric 4x4 matrix (Jacobi rotations)
function topEigen(A0) {
  const A = A0.map((r) => r.slice()), V = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0; for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += A[p][q] * A[p][q];
    if (off < 1e-18) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(A[p][q]) < 1e-15) continue;
      const th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const akp = A[k][p], akq = A[k][q]; A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 4; k++) { const apk = A[p][k], aqk = A[q][k]; A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 4; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
    }
  }
  let best = 0; for (let k = 1; k < 4; k++) if (A[k][k] > A[best][best]) best = k;
  const q = V.map((r) => r[best]), l = Math.hypot(...q) || 1; return q.map((x) => x / l);
}
