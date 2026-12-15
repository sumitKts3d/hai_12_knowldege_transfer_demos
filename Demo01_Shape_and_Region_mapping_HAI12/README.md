# 01 · Shape and region mapping (HOOPS AI 1.2)

Demo 01 of the HOOPS AI 1.2 knowledge-transfer series. It covers the first steps that every later demo builds on:

1. **Load a target part**: pick one from a library, or upload a CAD file.
2. **Find similar parts**: HOOPS AI 1.2 shape search with HOOPS Embeddings SIGNAL v3.
3. **Map regions** between the target and a similar part:
   - automatically: every feature HOOPS AI detects on the similar part, with its counterpart on the target;
   - from your selection: faces you pick on the target, mapped onto the similar part.

Both parts are shown side by side in HOOPS Visualize Web. Each mapped region pair gets one colour on both parts, and a legend lists the pairs.

Region matching results are approximate geometric candidates, not verified manufacturing correspondences.

## What you can show

| Step | In the app | HOOPS AI 1.2 call |
| --- | --- | --- |
| Shape search | Target part, Search in, Find similar parts | `CADSearch.search_by_shape` |
| Automatic region mapping | Map regions | `RegionMatcher.map_parts(source, target)` |
| Your selection to the source | Pick faces on target, then Map selection to source | `RegionMatcher.map_regions(RegionQuery(target, faces), source)` |
| Library indexing | Add a folder of my parts, Index or Re-index | flow with the SIGNAL v3 encoding, then `embed_from_dataset`, then `CADSearch.index_shape` |

### Results panel
- **Ranking:** results are sorted by score, highest first. HOOPS AI's own result order does not follow the score it reports.
- **Hide copies** (on by default):
  - A result scoring at least *Copy if score ≥* (default 0.80) against the target counts as the target in another file or format. These are listed together in one "Hidden" line.
  - A result scoring within 0.002 of the row above is folded into that row.
- **Thumbnails:** every result has one, stored by the library flow or rendered once by the HOOPS Converter. Click a thumbnail to enlarge it before loading the model. Drag the bar to the left of the panel to resize it.

### Region legend
- **Pairs:** one row per region pair, best score first, showing the HOOPS AI `score` (not `native_score`).
- **Unmatched regions:** regions with no counterpart are listed in grey.
- **Picked selections join the map:** each *Map selection to source* adds S1, S2… after the bulk regions R1, R2…; × removes one selection. Re-running *Map regions* replaces only the R regions.
- **Focus:** clicking a pair dims the other regions and turns both cameras towards it, using the region centre and outward normal from HOOPS AI.
- **Face-numbering check:** each mapping checks that HOOPS AI and the viewer number faces the same way. The surface kind of every face must match, and a warning appears if it does not.

## Libraries ("Search in")

| Library | Source | Notes |
| --- | --- | --- |
| NIST demo set | `nistDemoFolder` in `config.json` | One copy of each NIST PMI test part |
| CADSynth100 machined parts | `haiPackages/cadfiles/cadsynth100/step` | 101 synthetic machined parts |
| FabWave standard parts | `haiPackages/vectorstores/fabwave_signal_v3` | Prebuilt store, 5,487 bodies. The CAD files are not shipped, so it is search only, with no region mapping |
| Your folders | Add a folder of my parts | Searched 6 levels down, any supported format, at most 2,000 files. Use *Skip subfolders* to leave folders out |

A library is hidden when its folder or index is not configured on this computer.

**Indexing:**
- *Index* and *Re-index* encode a library once with the SIGNAL v3 encoding, as `find_and_transfer.ipynb` does. The same dataset then serves search, thumbnails and region matching, so region mapping on library parts starts at once.
- This takes about 3–4 s per part, mostly for writing thumbnails and viewable models.

**File formats:** every B-rep format HOOPS Exchange reads:
- STEP, IGES, JT, Parasolid, ACIS, Creo/NX (`.prt`, `.prt.N`), SolidWorks, CATIA V5, 3DXML, Inventor, Solid Edge, Rhino, PRC, VDA and IFC.
- Mesh-only formats are not supported (HOOPS AI embeds and maps B-rep faces).
- Upload single-file parts: an assembly needs its referenced files next to it.

## Setup

Requirements:
- A HOOPS AI 1.2 Python environment and its license key.
- The HOOPS AI 1.2 tutorial data (`tutorials_data_1.2/packages`).
- HOOPS Visualize Web 2026.9 (viewer packages and HOOPS Converter).
- Node.js 20 or later.

1. Copy `config.example.json` to `config.json` and set the paths.
2. Copy `.env.example` to `.env` and put the HOOPS AI license key in it. Both files are git-ignored.
3. Build and serve.

**With CodeCraft (recommended):**
- Run `build(target='Demo01_Shape_and_Region_mapping_HAI12', product='visualize-web')`. This copies the `@ts3d-hoops` viewer packages into the folder and runs the Vite build.
- Then run `serve_app(name='Demo01_Shape_and_Region_mapping_HAI12', product='visualize-web', script='serve', port=3300)`. CodeCraft supplies `HOOPS_CONVERTER` and `HOOPS_LICENSE_FILE` to the server.

**Without CodeCraft:**
1. Copy `web_viewer/@ts3d-hoops` from your HOOPS Visualize Web package into this folder.
2. Run `npm install` and `npm run build`.
3. Set `HOOPS_CONVERTER` (the HOOPS Converter executable) and `HOOPS_LICENSE_FILE`.
4. Run `npm run serve`.

Open http://127.0.0.1:3300/. To check the setup, open http://127.0.0.1:3300/api/status. The first search takes about a minute while the model loads.

## Code layout

- `index.html`, `src/main.js`, `src/styles.css`: the page. It holds the search, the results panel, the region legend and face picking.
- `viewer.html`, `src/viewer.js`: one HOOPS Web Viewer per model, in an iframe. It handles region colouring, camera focus, face picking, PMI on/off and the face-numbering check.
- `server/server.mjs`: Node backend with no npm dependencies. It covers the libraries, CAD to SCS and thumbnails, the search, mapping and indexing APIs, and readable HOOPS AI errors.
- `server/hai_worker.py`: a persistent HOOPS AI 1.2 worker for embeddings, search, library flows and region matching.
- `server/tools/`: `probe_regions.py` (a step-by-step region-matching probe) and `explore_hai.py` (an inventory of the installed `hoops_ai` package).
- `data/` (created at run time, git-ignored): indexes, library datasets, SCS models, thumbnails and uploads.

## Known limits

- **Unreadable files** ([ML-279](https://techsoft3d.atlassian.net/browse/ML-279)):
  - `nist_ftc_08_asme1_ap242-e1-tg.stp` has no B-rep (tessellated only).
  - `nist_stc_08` and `nist_ftc_10` crash HOOPS AI 1.2 inside the HOOPS Exchange binding.
  - The app shows a readable message, and the worker restarts on the next request.
- **Body choice:**
  - A search hit maps the body it found.
  - A target always maps its first body.
  - Picked faces must all be on one body.
- **Not production:** this is a local demo. A product needs its own converter service and HOOPS AI deployment.
