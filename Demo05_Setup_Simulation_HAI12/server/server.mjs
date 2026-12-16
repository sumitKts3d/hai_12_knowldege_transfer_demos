// Demo 03 - Inspection planning (HOOPS AI 1.2) backend, built on Demos 01 and 02. Adds /api/qif: the QIF of a source part
// (features with geometry, characteristics, units) and the length unit of each part. Demo 02 backend notes:
// Demo 02 - Ontology in CAD (HOOPS AI 1.2) backend, built on Demo 01. Adds /api/facts: the geometric facts of every
// region of one part (detect_regions + fit_surfaces), which the in-page Ontology Connector reads.
// Demo 01 backend: static dist/, CAD->SCS and thumbnails via the HOOPS Converter,
// shape search and region matching via a HOOPS AI 1.2 worker. No npm deps, listens on 127.0.0.1 only.
// Configuration: config.json next to package.json (copy config.example.json), or the HAI_* environment variables.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readQif, stepUnitMm, qifFor } from './inspection.mjs';
import { listPrograms, readProgram } from './nc.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(APP, 'dist');
const cfgFile = [path.join(APP, 'config.json'), path.join(APP, 'data', 'config.json')].find((f) => fs.existsSync(f));
const cfg = cfgFile ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
// dataDir: indexes, encodings and caches. Point it at Demo 01's data folder to share its indexes (relative to this folder).
const DATA = path.resolve(APP, process.env.HAI_DATA_DIR || cfg.dataDir || 'data');
const PORT = Number(process.env.PORT || cfg.port || 3304);
// HOOPS AI 1.2 tutorial data `packages` folder (read only): the SIGNAL_v3 checkpoint, CADSynth100 STEP files and the
// prebuilt FabWave SIGNAL_v3 vector store.
const PKG = process.env.HAI_PACKAGES || cfg.haiPackages || '';
const CKPT = process.env.HAI_CKPT || cfg.checkpoint || (PKG && path.join(PKG, 'trained_ml_models', 'HOOPS_Embeddings_SIGNAL_v3.ckpt'));
const PY = process.env.HAI_PYTHON || cfg.haiPython || 'python'; // the Python of a HOOPS AI 1.2 environment
const ENVF = process.env.HAI_ENV_FILE || cfg.envFile || path.join(APP, '.env'); // a file holding HOOPS_AI_LICENSE=...
// Live LLM mapping of rulebook clauses (step 5), as in the ontology demo v3: ANTHROPIC_API_KEY from the environment or
// the same .env file. The key stays on this server: it is never logged, returned or sent to the browser.
const envFileValue = (name) => { try { const m = fs.readFileSync(ENVF, 'utf8').match(new RegExp('^\\s*' + name + '\\s*=\\s*(.+?)\\s*$', 'm')); return m ? m[1].replace(/^["']|["']$/g, '') : ''; } catch { return ''; } };
const LLM_KEY = process.env.ANTHROPIC_API_KEY || envFileValue('ANTHROPIC_API_KEY');
const LLM_MODEL = process.env.HAI_LLM_MODEL || cfg.llmModel || 'claude-sonnet-5-5';
const LLM_SYS = `You map one rulebook clause onto an engineering vocabulary. Use ONLY the concept ids, measure ids and variable names you are given. Reply with one JSON object and nothing else:
{"targets":[concept ids],"exclude":[concept ids],"measure":"measure id","cmp":">=" or "<=","limit":"arithmetic expression","warn_limit":"optional expression","limit_by_concept":{"concept id":"expression"},"overrides":[{"concept":"id","from":["warn","fail"],"status":"needs_info" or "pass","note":"why"}],"on_fail":"optional fail|warn|needs_info","inputs":[{"id":"snake_case","label":"...","help":"...","default":number}],"confidence":0..1,"rationale":"one or two sentences"}
Expressions use numbers, variable names, input ids, + - * / ( ) and max(), min(). If the vocabulary has no concept or measure that fits, still answer: put the best-fitting id you can name in "targets" or "measure" even if it is not in the list, and say so in the rationale. Never invent variables; use an input instead.`;
async function llmMap(b) {
  const user = `Process: ${b.process}\nClause ${b.clause.id} (${b.clause.title}): ${b.clause.text}\n\nConcepts:\n${(b.concepts || []).map((c) => `- ${c.id}: ${c.label}. ${c.desc || ''}${c.parent ? ` (kind of ${c.parent})` : ''}`).join('\n')}\n\nMeasures:\n${(b.measures || []).map((m) => `- ${m.id}: ${m.label} [${m.unit}]`).join('\n')}\n\nVariables: ${(b.variables || []).join(', ') || 'none'}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': LLM_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: LLM_MODEL, max_tokens: 900, system: LLM_SYS, messages: [{ role: 'user', content: user }] }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || ('HTTP ' + r.status));
  const t = (j.content || []).map((x) => x.text || '').join(''); const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('No JSON in the answer');
  return JSON.parse(m[0]);
}
// Optional: a folder with one copy of each NIST test part, shown as "NIST demo set"
const LIB = process.env.HAI_LIBRARY || cfg.nistDemoFolder || '';
// QIF: explicit links (CAD path -> QIF path), and folders to look in for the NIST product QIFs (by test-case token)
const QIF_LINKS = cfg.qifLinks || {};
const QIF_ROOTS = [cfg.qifRoot, LIB].filter(Boolean);
// MTC setup library (setup & tooling demo): the parts whose NC setups are known (plate, box, cover)
// Setup simulation (Demo 05): the NC programs of the MTC parts, and the workholding models (Kurt vises, a tombstone)
const NC_DIR = cfg.ncFolder || '';
const FIX_DIR = cfg.fixturesFolder || '';
const FIX_LABEL = [[/3800V/i, 'Kurt 3800V vise'], [/D810/i, 'Kurt D810 vise'], [/DL800/i, 'Kurt DL800 double-lock vise'], [/TB2C/i, 'Kurt TB2C40616 tombstone'], [/01126/i, 'Norelem clamping element']];
const SETUP_LIB = path.resolve(APP, cfg.setupLibrary || 'data/mtc_setup_library');
const qifOf = (file) => qifFor(file, { links: QIF_LINKS, roots: QIF_ROOTS });
const INDEX = process.env.HAI_INDEX || cfg.nistIndexFile || path.join(DATA, 'index', 'nist_demo.faiss');

// Source libraries the search can run against. folder: STEP files we can index and list as targets.
// images: viewable models shipped with a prebuilt store (FabWave), used when the CAD file is not on this computer.
const LIBRARIES = [
  { id: 'nist', name: 'NIST demo set (one copy per part)', index: INDEX, folder: LIB, buildable: true },
  { id: 'cadsynth', name: 'CADSynth100 machined parts', index: path.join(DATA, 'index', 'cadsynth100.faiss'),
    folder: PKG && path.join(PKG, 'cadfiles', 'cadsynth100', 'step'), buildable: true },
  { id: 'fabwave', name: 'FabWave standard parts', index: PKG && path.join(PKG, 'vectorstores', 'fabwave_signal_v3', 'fabwave_signal_v3.faiss'),
    images: PKG && path.join(PKG, 'vectorstores', 'fabwave_signal_v3', 'images') },
  // Setup & fixtures: the MTC parts with known setups (20-plate NC experiment, box OP1-OP5, cover engraving)
  { id: 'mtc', name: 'MTC setup library (parts with NC setups)', index: path.join(DATA, 'index', 'mtc_setup.faiss'), folder: SETUP_LIB, buildable: true },
].filter((l) => (l.folder && fs.existsSync(l.folder)) || (l.index && fs.existsSync(l.index))); // hide what is not configured here
// FabWave keeps parts as <category>\\STEP\\<uuid>.stp: show the category, not the 'STEP' folder
const categoryOf = (f) => { const parts = path.dirname(f).split(/[\\/]/); const i = parts.findLastIndex((x) => !/step|raw data/i.test(x)); return (parts[i] || '').replace(/_/g, ' '); };
// Folders the user added ("Add a folder"): saved in data/libraries.json, indexed into data/index/<id>.faiss
const userLibFile = path.join(DATA, 'libraries.json');
const userLibs = fs.existsSync(userLibFile) ? JSON.parse(fs.readFileSync(userLibFile, 'utf8')) : [];
const saveUserLibs = () => fs.writeFileSync(userLibFile, JSON.stringify(userLibs, null, 2));
for (const u of userLibs) LIBRARIES.push({ ...u, index: path.join(DATA, 'index', u.id + '.faiss'), buildable: true, user: true, recursive: true });
const libById = (id) => LIBRARIES.find((l) => l.id === id);
// HOOPS AI errors in words a user can act on (the raw Python text stays in the server log)
function haiMessage(e, name) {
  const m = String(e?.message || e);
  if (/Data key 'graph' not found|no graph|UnsampledBodyError/i.test(m))
    return 'HOOPS AI 1.2 cannot encode ' + name + ': it reads the file but builds no B-rep graph to embed, so this part cannot be searched. '
      + 'The viewer and HOOPS Converter open it fine; this is a HOOPS AI limitation to report (known for nist_ftc_08).';
  if (/worker stopped/i.test(m)) return 'HOOPS AI stopped while reading ' + name + ' (it crashed on this file). ' + m;
  return m;
}

// Encode-once libraries (find_and_transfer.ipynb): data/datasets/<id>/library.json = {flow, files}. The flow's dataset
// serves the search index, the thumbnails and region matching. Libraries indexed the old way have no library.json.
const datasetDir = (lib) => path.join(DATA, 'datasets', lib.id);
const norm = (f) => path.resolve(f).toLowerCase();
function libDataset(lib) {
  if (lib._ds !== undefined) return lib._ds;
  const f = path.join(datasetDir(lib), 'library.json');
  lib._ds = null;
  try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); if (fs.existsSync(d.flow)) lib._ds = { flow: d.flow, files: new Set(d.files.map(norm)) }; } catch { /* none */ }
  return lib._ds;
}
// the dataset flow that holds this CAD file, if any library encoded it once
// HAI 1.2: a part read back from a multi-part library dataset can fail in RegionPart.from_catalog (a parts-table field is
// None: records.py from_parts_row). haiFlow() then encodes the part on its own (cached in data/corpora) and retries once.
const FLOW_BUG = /from_parts_row|NoneType/;
async function haiFlow(req, ms) {
  try { return await hai(req, ms); }
  catch (e) {
    if (!FLOW_BUG.test(String(e.message)) || !(req.flow || req.source_flow || req.target_flow || req.query_flow || req.other_flow)) throw e;
    console.warn('[hai] dataset read failed, encoding the parts on their own:', e.message);
    return hai({ ...req, flow: null, source_flow: null, target_flow: null, query_flow: null, other_flow: null }, ms);
  }
}
const flowFor = (file) => { for (const l of LIBRARIES) { const d = libDataset(l); if (d && d.files.has(norm(file))) return d.flow; } return null; };
// thumbnails stored by the flow (export_visualization): find them by file name under the library's dataset folder
function thumbFor(lib, png) {
  if (!png) return null;
  if (path.isAbsolute(png) && fs.existsSync(png)) return png;
  if (!lib._thumbs) {
    lib._thumbs = new Map();
    const walk = (d, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory() && depth > 0) walk(p, depth - 1); else if (/\.png$/i.test(e.name)) lib._thumbs.set(e.name.toLowerCase(), p); } };
    walk(datasetDir(lib), 6);
  }
  return lib._thumbs.get(path.basename(png).toLowerCase()) || null;
}
// "Hide copies": default cut-off for 'same part as the target' (the user can change it). On the NIST test parts, the same
// part in another CAD format scores 0.85-1.0 against its STEP file, while the next different part scores about 0.45.
const COPY_OF_TARGET = 0.80, SAME_PART_GAP = 0.002;
const buildJobs = new Map(); // library id -> {status, started, result|error}
for (const d of ['scs', 'targets', 'thumbs']) fs.mkdirSync(path.join(DATA, d), { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.scs': 'application/octet-stream', '.svg': 'image/svg+xml', '.png': 'image/png' };
const hashOf = (s) => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 16);
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
// B-rep CAD formats HOOPS Exchange reads (HOOPS AI and the HOOPS Converter both load through Exchange). Mesh-only
// formats (STL, OBJ, glTF...) are left out: HOOPS AI embeds and maps B-rep faces, a mesh has none. Creo files may carry a
// version suffix (part.prt.3). Assembly formats that reference other files need those files next to them.
const CAD_EXTS = ['stp', 'step', 'stpz', 'igs', 'iges', 'jt', 'x_t', 'x_b', 'xmt_txt', 'xmt_bin', 'sat', 'sab', 'prt', 'asm', 'xpr', 'xas', 'sldprt', 'sldasm', 'catpart', 'catproduct', '3dxml', 'ipt', 'iam', 'par', 'psm', 'model', 'exp', 'session', '3dm', 'prc', 'vda', 'ifc'];
const isCad = (n) => new RegExp('\\.(' + CAD_EXTS.join('|') + ')(\\.\\d+)?$', 'i').test(n);

// ---- part registry: id -> {name, file}. Only library files and uploads are viewable.
const parts = new Map();
const addPart = (file, kind, extra = {}) => {
  const id = hashOf(file);
  parts.set(id, { ...(parts.get(id) || {}), id, name: path.basename(file), file, kind, ...extra });
  return parts.get(id);
};
// CAD files of a folder; user folders are searched DEPTH levels down (a library is often split into subfolders)
function cadFiles(dir, depth, exclude = []) {
  const skip = new Set(exclude.map((x) => x.toLowerCase()));
  let out = [];
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0 && !e.name.startsWith('.') && !skip.has(e.name.toLowerCase())) out = out.concat(cadFiles(p, depth - 1, exclude)); }
    else if (isCad(e.name)) out.push(p);
  }
  return out.sort();
}
const MAX_FILES = 2000; // above this, indexing takes too long to run inside the demo (about 0.3 s per part)
const DEPTH = 6; // user folders: subfolders this deep (NIST nests its test models 5 levels down)
const listFolder = (lib) => cadFiles(lib.folder, lib.recursive ? DEPTH : 0, lib.exclude || []).map((f) => addPart(f, lib.id, { group: lib.name }));
// Targets: every library whose STEP files are on this computer
const listTargets = () => LIBRARIES.filter((l) => l.folder).flatMap(listFolder);
listTargets();

// ---- conversion
const inflight = new Map();
function converterExe() {
  const c = process.env.HOOPS_CONVERTER;
  if (!c) throw new Error('HOOPS_CONVERTER not set - start with codecraft serve_app(script="serve").');
  const exe = process.platform === 'win32' ? 'converter.exe' : 'converter';
  const plat = process.platform === 'win32' ? 'win64' : 'linux64';
  for (const p of [c, path.join(c, exe), path.join(c, plat, exe), path.join(path.dirname(c), plat, exe), path.join(path.dirname(c), exe)]) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  throw new Error('Converter executable not found; HOOPS_CONVERTER=' + c);
}
function toScs(part) {
  if (part.scs) return fs.existsSync(part.scs) ? Promise.resolve(part.scs) : Promise.reject(new Error('Shipped model not found: ' + part.scs));
  const out = path.join(DATA, 'scs', part.id + '.scs');
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (inflight.has(out)) return inflight.get(out);
  const args = ['--input', part.file, '--output_scs', out];
  if (process.env.HOOPS_LICENSE_FILE) args.push('--license_file', process.env.HOOPS_LICENSE_FILE);
  const p = new Promise((ok, bad) => execFile(converterExe(), args, { windowsHide: true, timeout: 600000, maxBuffer: 1 << 26 },
    (e, so, se) => (e || !fs.existsSync(out) ? bad(new Error('Converter failed for ' + part.name + ': ' + String(se || e?.message).slice(0, 400))) : ok(out))))
    .finally(() => inflight.delete(out));
  inflight.set(out, p);
  return p;
}

// Thumbnail for any part that has no stored one: HOOPS Converter renders a PNG (512x512, so it stays sharp enlarged).
const thumbInflight = new Map();
function toPng(part) {
  const out = path.join(DATA, 'thumbs', part.id + '_v2.png'); // v2: transparent background, no PMI
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (thumbInflight.has(out)) return thumbInflight.get(out);
  const args = ['--input', part.file, '--output_png', out, '--output_png_resolution', '512x512',
    '--png_transparent_background', 'true', '--png_export_pmi', 'false'];
  if (process.env.HOOPS_LICENSE_FILE) args.push('--license_file', process.env.HOOPS_LICENSE_FILE);
  const p = new Promise((ok, bad) => execFile(converterExe(), args, { windowsHide: true, timeout: 180000, maxBuffer: 1 << 26 },
    (e, so, se) => (e || !fs.existsSync(out) ? bad(new Error('Thumbnail failed for ' + part.name + ': ' + String(se || e?.message).slice(0, 300))) : ok(out))))
    .finally(() => thumbInflight.delete(out));
  thumbInflight.set(out, p);
  return p;
}

// ---- HOOPS AI worker (one request at a time; respawned if it crashes)
let worker = null, wbuf = '', pending = null, queue = Promise.resolve();
function startWorker() {
  worker = spawn(PY, ['-u', path.join(APP, 'server', 'hai_worker.py'), ENVF, CKPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let tail = '';
  worker.stderr.on('data', (d) => { tail = (tail + d).slice(-2000); });
  worker.stdout.on('data', (d) => {
    wbuf += d; let i;
    while ((i = wbuf.indexOf('\n')) >= 0) {
      const line = wbuf.slice(0, i); wbuf = wbuf.slice(i + 1);
      if (!line.startsWith('@@JSON@@')) continue;
      const m = JSON.parse(line.slice(8));
      if (m.event) continue;
      if (pending) { const p = pending; pending = null; m.ok ? p.ok(m.result) : (console.error('[hai]', m.error, m.where || ''), p.bad(new Error(m.error + (m.where ? ' (at ' + m.where + ')' : '')))); }
    }
  });
  const dead = (why) => { worker = null; wbuf = ''; if (pending) { const p = pending; pending = null; p.bad(new Error('HOOPS AI worker stopped (' + why + '). Last output: ' + tail.trim().split('\n').slice(-3).join(' | '))); } };
  worker.on('exit', (c) => dead('exit ' + c));
  worker.on('error', (e) => dead(e.message));
}
function hai(req, timeoutMs = 600000) {
  const job = queue.then(() => new Promise((ok, bad) => {
    if (!worker) startWorker();
    const t = setTimeout(() => { pending = null; try { worker.kill(); } catch { /* */ } bad(new Error('HOOPS AI timed out')); }, timeoutMs);
    pending = { ok: (r) => { clearTimeout(t); ok(r); }, bad: (e) => { clearTimeout(t); bad(e); } };
    worker.stdin.write(JSON.stringify(req) + '\n');
  }));
  queue = job.catch(() => {});
  return job;
}

// ---- API
async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/status') {
    // setup check: open /api/status after starting the server
    return json(res, 200, { configFile: cfgFile || null, python: PY, haiPackages: PKG || null, haiPackagesFound: !!PKG && fs.existsSync(PKG),
      checkpointFound: !!CKPT && fs.existsSync(CKPT), licenseEnvFileFound: fs.existsSync(ENVF), converter: !!process.env.HOOPS_CONVERTER,
      libraries: LIBRARIES.map((l) => ({ id: l.id, name: l.name, indexed: !!l.index && fs.existsSync(l.index) })), workerRunning: !!worker,
      llm: { available: !!LLM_KEY, model: LLM_KEY ? LLM_MODEL : null } });
  }
  if (p === '/api/llm' && req.method === 'POST') { // one rulebook clause -> the model's proposed mapping (validated in the page)
    if (!LLM_KEY) return json(res, 503, { error: 'ANTHROPIC_API_KEY is not set on the server' });
    const body = JSON.parse(await new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b || '{}')); }));
    try { return json(res, 200, { proposal: await llmMap(body) }); }
    catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  if (p === '/api/explore') { // one-off: inventory the installed hoops_ai package into data/explore/
    const outDir = path.join(DATA, 'explore');
    const r = await new Promise((ok) => execFile(PY, [path.join(APP, 'server', 'tools', 'explore_hai.py'), outDir], { windowsHide: true, timeout: 600000, maxBuffer: 1 << 26 },
      (e, so, se) => ok({ ok: !e, stdout: String(so).slice(-500), stderr: String(se).slice(-1500) })));
    return json(res, 200, r);
  }
  if (p === '/api/probe-regions') { // one-off: run server/probe_regions.py detached; results in data/probe/probe.json
    const src = parts.get(url.searchParams.get('source')), tgt = parts.get(url.searchParams.get('target'));
    if (!src || !tgt) return json(res, 404, { error: 'Unknown part' });
    const outDir = path.join(DATA, 'probe');
    const c = spawn(PY, ['-u', path.join(APP, 'server', 'tools', 'probe_regions.py'), ENVF, outDir, src.file, tgt.file],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PROBE_EMBED: CKPT } });
    const logf = fs.createWriteStream(path.join(DATA, 'probe.log')); c.stdout.pipe(logf); c.stderr.pipe(logf);
    c.on('exit', (code) => fs.writeFileSync(path.join(DATA, 'probe.exit'), String(code)));
    return json(res, 200, { started: true, source: src.name, target: tgt.name });
  }
  if (p === '/api/probe-result') { // last probe_regions.py output
    const f = path.join(DATA, 'probe', 'probe.json');
    return fs.existsSync(f) ? json(res, 200, JSON.parse(fs.readFileSync(f, 'utf8'))) : json(res, 404, { error: 'no probe yet' });
  }
  if (p === '/api/nc/list') { // NC programs in the NC folder, by part (plate runs 1-20, box OP1-OP5, cover)
    if (!NC_DIR || !fs.existsSync(NC_DIR)) return json(res, 200, { folder: NC_DIR, programs: [], error: 'NC folder not found: set ncFolder in config.json' });
    return json(res, 200, { folder: NC_DIR, programs: listPrograms(NC_DIR) });
  }
  if (p === '/api/nc/program') { // one program read into operations with cut and rapid paths (program units)
    const f = url.searchParams.get('file') || '';
    if (!NC_DIR || !listPrograms(NC_DIR).some((x) => x.file === f)) return json(res, 404, { error: 'Unknown NC program' });
    return json(res, 200, readProgram(NC_DIR, f));
  }
  if (p === '/api/fixtures') { // workholding models: viewable through /models/<id>.scs like the parts
    const files = FIX_DIR ? cadFiles(FIX_DIR, 3).filter((f) => !/[\\/]~|\.zip$/i.test(f)) : [];
    return json(res, 200, files.map((f) => { const x = addPart(f, 'fixture'); return { id: x.id, name: x.name, label: (FIX_LABEL.find(([r]) => r.test(f)) || [0, x.name])[1] }; }));
  }
  if (p === '/api/formats') return json(res, 200, CAD_EXTS);
  if (p === '/api/library') {
    const uploads = [...parts.values()].filter((x) => x.kind === 'upload').map((x) => ({ ...x, group: 'Uploaded' }));
    return json(res, 200, [...uploads, ...listTargets()].map(({ id, name, group }) => ({ id, name, group })));
  }
  if (p === '/api/libraries') {
    return json(res, 200, LIBRARIES.filter((l) => !l.targetsOnly).map((l) => ({ id: l.id, name: l.name, ready: fs.existsSync(l.index), buildable: !!l.buildable,
      user: !!l.user, folder: l.user ? l.folder : undefined, encodedOnce: !!libDataset(l),
      build: buildJobs.get(l.id) || null })));
  }
  if (p === '/api/folder-stats') { // what a folder holds before it is indexed: CAD files per subfolder (2 levels) and per format
    const folder = String(url.searchParams.get('folder') || '').trim().replace(/^["']+|["']+$/g, '');
    if (!fs.existsSync(folder)) return json(res, 400, { error: 'Folder not found' });
    const files = cadFiles(folder, DEPTH), bySub = {}, byExt = {};
    for (const f of files) {
      const rel = path.relative(folder, f).split(path.sep);
      const key = rel.length > 2 ? rel.slice(0, 2).join('/') : rel.length > 1 ? rel[0] : '.';
      bySub[key] = (bySub[key] || 0) + 1;
      const ext = (f.match(/\.([a-z0-9_]+)(\.\d+)?$/i) || [])[1]?.toLowerCase();
      byExt[ext] = (byExt[ext] || 0) + 1;
    }
    const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);
    return json(res, 200, { total: files.length, bySub: top(bySub).slice(0, 60), byExt: top(byExt) });
  }
  if (p === '/api/library/add' && req.method === 'POST') { // {folder, name}: a folder of the user's own parts
    const body = JSON.parse(await new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b || '{}')); }));
    const folder = String(body.folder || '').trim().replace(/^["']+|["']+$/g, ''); // tolerate "Copy as path" quotes
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return json(res, 400, { error: 'Folder not found: ' + folder });
    const exclude = (Array.isArray(body.exclude) ? body.exclude : String(body.exclude || '').split(/[;,]/)).map((x) => String(x).trim()).filter(Boolean);
    const files = cadFiles(folder, DEPTH, exclude);
    if (!files.length) return json(res, 400, { error: 'No CAD files in ' + folder + ' (or its subfolders)' });
    if (files.length > MAX_FILES) return json(res, 400, { error: files.length + ' CAD files in ' + folder + ': too many to index here (limit ' + MAX_FILES + '). Point to a subfolder or exclude some subfolders.' });
    const id = 'u_' + hashOf(folder + '|' + exclude.join(';'));
    if (!libById(id)) {
      const u = { id, name: String(body.name || '').trim() || path.basename(folder), folder, exclude };
      userLibs.push(u); saveUserLibs();
      LIBRARIES.push({ ...u, index: path.join(DATA, 'index', id + '.faiss'), buildable: true, user: true, recursive: true });
    }
    return json(res, 200, { id, files: files.length });
  }
  if (p === '/api/library/remove' && req.method === 'POST') { // forget a user folder (its files are untouched)
    const id = url.searchParams.get('id'); const i = userLibs.findIndex((u) => u.id === id);
    if (i < 0) return json(res, 404, { error: 'Not a user folder' });
    userLibs.splice(i, 1); saveUserLibs();
    const j = LIBRARIES.findIndex((l) => l.id === id); if (j >= 0) LIBRARIES.splice(j, 1);
    return json(res, 200, { removed: id });
  }
  if (p === '/api/library/build' && req.method === 'POST') { // index a library's STEP folder with SIGNAL_v3 (runs in the background)
    const lib = libById(url.searchParams.get('id'));
    if (!lib || !lib.buildable) return json(res, 400, { error: 'This library cannot be built here' });
    if (buildJobs.get(lib.id)?.status === 'building') return json(res, 200, buildJobs.get(lib.id));
    const job = { status: 'building', started: Date.now() };
    buildJobs.set(lib.id, job);
    fs.mkdirSync(path.dirname(lib.index), { recursive: true });
    const files = cadFiles(lib.folder, lib.recursive ? DEPTH : 0, lib.exclude || []);
    if (!files.length) { buildJobs.delete(lib.id); return json(res, 400, { error: 'No CAD files found in ' + lib.folder }); }
    job.files = files.length;
    // encode once: the SIGNAL v3 encoding serves the search index, the thumbnails and region matching
    hai({ cmd: 'build_library', files, out: lib.index, dataset_dir: datasetDir(lib) }, 3 * 60 * 60 * 1000)
      .then((r) => {
        fs.writeFileSync(path.join(datasetDir(lib), 'library.json'), JSON.stringify({ flow: r.flow, files, built: new Date().toISOString() }, null, 1));
        lib._ds = undefined; lib._thumbs = undefined;
        Object.assign(job, { status: 'ready', result: r, seconds: (Date.now() - job.started) / 1000 });
      })
      .catch((e) => Object.assign(job, { status: 'error', error: String(e.message || e) }));
    return json(res, 200, job);
  }
  if (p === '/api/upload' && req.method === 'POST') { // raw body = STEP file, ?name=<file name>
    const name = path.basename(url.searchParams.get('name') || 'upload.stp');
    if (!isCad(name)) return json(res, 400, { error: 'Not a CAD format HOOPS Exchange reads: ' + name });
    const dir = path.join(DATA, 'targets', crypto.randomBytes(4).toString('hex')); fs.mkdirSync(dir);
    const chunks = []; for await (const c of req) chunks.push(c);
    const file = path.join(dir, name); fs.writeFileSync(file, Buffer.concat(chunks));
    const part = addPart(file, 'upload'); return json(res, 200, { id: part.id, name: part.name });
  }
  if (p === '/api/diag') { // unfiltered scores for one part (diagnostics)
    const q = parts.get(url.searchParams.get('id')); if (!q) return json(res, 404, { error: 'Unknown part' });
    const r = await hai({ cmd: 'diag', index: INDEX, query: q.file, top_k: Number(url.searchParams.get('k')) || 15 });
    r.hits = r.hits.map((h) => ({ ...h, name: path.basename(h.id), isSelf: path.resolve(h.id).toLowerCase() === path.resolve(q.file).toLowerCase() }));
    return json(res, 200, { query: q.name, ...r });
  }
  if (p === '/api/regions' && req.method === 'POST') { // HOOPS AI 1.2 region mapping: source (known part) -> target (new part)
    const body = JSON.parse(await new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b || '{}')); }));
    const src = parts.get(body.source), tgt = parts.get(body.target);
    if (!src || !tgt) return json(res, 404, { error: 'Unknown part' });
    for (const x of [src, tgt]) if (!fs.existsSync(x.file)) return json(res, 409, { error: 'Region mapping needs the CAD file, which is not on this computer: ' + x.name });
    const t0 = Date.now();
    const r = await haiFlow({ cmd: 'map_parts', source: src.file, target: tgt.file, limit: Math.min(Number(body.limit) || 20, 40),
      source_body: Number(body.sourceBody) || 0, target_body: 0, source_flow: flowFor(src.file), target_flow: flowFor(tgt.file),
      source_dir: path.join(DATA, 'corpora', src.id), target_dir: path.join(DATA, 'corpora', tgt.id) }, 20 * 60 * 1000);
    return json(res, 200, { source: src.name, target: tgt.name, seconds: (Date.now() - t0) / 1000, ...r });
  }
  if (p === '/api/qif' && req.method === 'GET') { // the QIF of a part (features with geometry + characteristics) and the part's unit
    const x = parts.get(url.searchParams.get('id'));
    if (!x) return json(res, 404, { error: 'Unknown part' });
    const partUnitMm = stepUnitMm(x.file), f = fs.existsSync(x.file) ? qifOf(x.file) : null;
    if (!f) return json(res, 200, { file: null, partUnitMm, features: [], chars: [] });
    try { return json(res, 200, { ...(await readQif(f)), file: path.basename(f), partUnitMm }); }
    catch (e) { return json(res, 422, { error: 'Could not read ' + path.basename(f) + ': ' + e.message }); }
  }
  if (p === '/api/unit' && req.method === 'GET') { // length unit of a part's CAD file, in mm per model unit (null = unknown)
    const x = parts.get(url.searchParams.get('id'));
    return x ? json(res, 200, { unitMm: stepUnitMm(x.file) }) : json(res, 404, { error: 'Unknown part' });
  }
  if (p === '/api/facts' && req.method === 'GET') { // every region of one part, with geometric facts (for the ontology)
    const x = parts.get(url.searchParams.get('id'));
    if (!x) return json(res, 404, { error: 'Unknown part' });
    if (!fs.existsSync(x.file)) return json(res, 409, { error: 'Region facts need the CAD file, which is not on this computer: ' + x.name });
    const t0 = Date.now();
    const r = await haiFlow({ cmd: 'facts', cad: x.file, body: Number(url.searchParams.get('body')) || 0, flow: flowFor(x.file),
      dir: path.join(DATA, 'corpora', x.id) }, 20 * 60 * 1000);
    return json(res, 200, { name: x.name, seconds: (Date.now() - t0) / 1000, ...r });
  }
  if (p === '/api/regions-selection' && req.method === 'POST') { // faces picked on the target -> counterpart on the source
    const body = JSON.parse(await new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b || '{}')); }));
    const src = parts.get(body.source), tgt = parts.get(body.target);
    if (!src || !tgt) return json(res, 404, { error: 'Unknown part' });
    for (const x of [src, tgt]) if (!fs.existsSync(x.file)) return json(res, 409, { error: 'Region mapping needs the CAD file, which is not on this computer: ' + x.name });
    const faces = (body.faces || []).map(Number).filter(Number.isInteger);
    if (!faces.length) return json(res, 400, { error: 'Pick at least one face on the target' });
    const t0 = Date.now();
    const r = await haiFlow({ cmd: 'map_selection', query: tgt.file, other: src.file, faces, query_body: Number(body.targetBody) || 0,
      other_body: Number(body.sourceBody) || 0, query_dir: path.join(DATA, 'corpora', tgt.id), other_dir: path.join(DATA, 'corpora', src.id),
      query_flow: flowFor(tgt.file), other_flow: flowFor(src.file) }, 20 * 60 * 1000);
    // the worker answers query -> other (target -> source); turn it round so 'source' is always the similar part
    const pairs = r.pairs.map((p) => ({ source: p.target, target: p.source, score: p.score, flags: p.flags }));
    return json(res, 200, { mode: 'selection', source: src.name, target: tgt.name, seconds: (Date.now() - t0) / 1000, version: r.version,
      aligned: r.aligned, pairs, added: [], body_index: [r.body_index[1], r.body_index[0]],
      source_kinds: r.target_kinds, target_kinds: r.source_kinds });
  }
  if (p === '/api/search' && req.method === 'POST') {
    const body = JSON.parse(await new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b || '{}')); }));
    const q = parts.get(body.id); if (!q) return json(res, 404, { error: 'Unknown part' });
    const topK = Math.min(Math.max(Number(body.topK) || 5, 1), 10);
    const lib = libById(body.library || 'nist');
    if (!lib) return json(res, 400, { error: 'Unknown library' });
    if (!fs.existsSync(lib.index)) return json(res, 409, { error: lib.name + ' is not indexed yet' });
    const t0 = Date.now();
    // An index holds one vector per body, so one file can come back several times (nist_ftc_09 has six). Ask for more
    // than needed, drop the query file, keep each file's best-scoring body, then sort by score.
    const hide = !!body.hideCopies;
    const copyCut = Math.min(Math.max(Number(body.copyThreshold) || COPY_OF_TARGET, 0.5), 1);
    // with copies hidden, a library holding each part in many formats needs many more candidates for topK distinct parts
    let r;
    try {
      r = await hai({ cmd: 'search', index: lib.index, query: q.file, top_k: hide ? Math.max(200, topK * 30) : Math.max(50, topK * 6) });
    } catch (e) { return json(res, 422, { error: haiMessage(e, q.name) }); }
    const seen = new Set(); const me = path.resolve(q.file).toLowerCase();
    const hits = [];
    for (const h of r.hits) {
      const k = path.resolve(h.id).toLowerCase();
      if (k === me) continue;
      if (seen.has(k)) { const prev = hits.find((x) => x.key === k); if (prev && h.score > prev.score) prev.score = h.score; continue; }
      seen.add(k);
      const extra = { group: lib.name };
      if (!fs.existsSync(h.id) && lib.images && h.meta?.png_path) { // FabWave: CAD file is not here, use the shipped model
        const png = path.join(lib.images, path.basename(h.meta.png_path));
        extra.thumb = png;
        extra.scs = png.replace(/_white\.png$/i, '.scs');
      } else if (h.meta?.png_path) { // encode-once libraries: the flow stored a thumbnail per part
        const png = thumbFor(lib, h.meta.png_path);
        if (png) extra.thumb = png;
      }
      const part = addPart(h.id, lib.id, extra);
      hits.push({ key: k, id: part.id, name: part.name, score: h.score, body: Number(h.meta?.body_index) || 0,
        thumb: part.thumb || fs.existsSync(h.id) ? '/thumbs/' + part.id + '.png' : null,
        viewable: fs.existsSync(h.id) || (!!part.scs && fs.existsSync(part.scs)), hasCad: fs.existsSync(h.id), category: categoryOf(h.id),
        qif: fs.existsSync(h.id) && !!qifOf(h.id) });
    }
    // HAI's result order does not follow the score it reports (seen on NIST and FabWave), so rank by score here
    hits.sort((a, b) => b.score - a.score);
    // Hide copies: a score of 0.97+ against the target means the same part (another format or file); a result scoring
    // within 0.002 of the one above it is treated as a copy of that result (the same part in another format).
    let targetCopies = [];
    let shown = hits;
    if (hide) {
      targetCopies = hits.filter((h) => h.score >= copyCut).map((h) => ({ name: h.name, score: h.score }));
      shown = [];
      for (const h of hits.filter((x) => x.score < copyCut)) {
        const prev = shown[shown.length - 1];
        if (prev && prev.score - h.score < SAME_PART_GAP) { (prev.copies ||= []).push(h.name); continue; }
        shown.push(h);
      }
    }
    shown.length = Math.min(shown.length, topK);
    for (const x of hits) delete x.key;
    return json(res, 200, { query: { id: q.id, name: q.name }, library: lib.name, hits: shown, targetCopies, haiVersion: r.version, seconds: (Date.now() - t0) / 1000 });
  }
  return json(res, 404, { error: 'No such endpoint' });
}

// ---- server
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const th = /^\/thumbs\/([0-9a-f]{16})\.png$/.exec(url.pathname);
    if (th) { // a stored thumbnail (FabWave, encode-once libraries), else one rendered now from the CAD file and cached
      const part = parts.get(th[1]);
      if (!part) { res.writeHead(404); return res.end('unknown part'); }
      let f = part.thumb && fs.existsSync(part.thumb) ? part.thumb : null;
      if (!f && fs.existsSync(part.file)) { try { f = await toPng(part); } catch { f = null; } }
      if (!f) { res.writeHead(404); return res.end('no thumbnail'); }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600' }); return fs.createReadStream(f).pipe(res);
    }
    const m = /^\/models\/([0-9a-f]{16})\.scs$/.exec(url.pathname);
    if (m) {
      const part = parts.get(m[1]); if (!part) { res.writeHead(404); return res.end('unknown model'); }
      const f = await toScs(part); res.writeHead(200, { 'content-type': MIME['.scs'], 'content-length': fs.statSync(f).size });
      return fs.createReadStream(f).pipe(res);
    }
    let rel = decodeURIComponent(url.pathname); if (rel.endsWith('/')) rel += 'index.html';
    const f = path.join(DIST, path.normalize(rel));
    if (!f.startsWith(DIST) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { json(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, '127.0.0.1', () => console.log('Demo05 Setup simulation on http://127.0.0.1:' + PORT + '/  (library: ' + LIB + ')'));
