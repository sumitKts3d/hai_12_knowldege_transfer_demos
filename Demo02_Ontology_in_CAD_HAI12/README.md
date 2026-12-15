# 02 · Ontology in CAD (HOOPS AI 1.2)

Demo 02 of the HOOPS AI 1.2 knowledge-transfer series. It is the ontology concept demo (v3, *SheetMetal and Ontology/demo_v3*), on Demo 01's live HOOPS AI 1.2 engine.

**From v3:**
- the look: the HOOPS AI header, the pipeline and the step list;
- the **HOOPS side / APP side** theme and the *HAI Framework* vs *APP builds* strip in each step;
- the vocabularies, the rulebooks, the Ontology Connector engine, and the scripted or **live** LLM mapping.

**From Demo 01:**
- the centre: two live HOOPS Visualize Web viewers, the new job (target) and the similar part HAI found;
- real HOOPS AI regions, pairs and facts for whatever parts you load.

| Step | Who | What |
| --- | --- | --- |
| 1 Load a part | external | Pick an episode (Machining · NIST test parts, Sheet metal · IoT chassis), a library part, or upload a CAD file |
| 2 HAI similar part + regions | **HAI** | SIGNAL v3 search, then `map_parts` (and picked faces with `map_regions`): pairs R1, R2…, S1… |
| 3 Vocabulary library | external JSON | Concepts, measures, variables. Samples, or drop your own file |
| 4 Ontology Connector | **HAI** (proposed) | `detect_regions` + `fit_surfaces` on both parts; every region tagged with concepts; the pairs read source → target (✓ same concept, ≠ different) |
| 5 Rulebook + LLM | rulebook external, mapping **HAI** | Clauses to concept + measure + limit; scripted (saved answers) or live LLM; gaps come back "unmapped" |
| 6 Checks | application | Measure against limit on the new part; per-rule results in 3D; *Show without the ontology* for the contrast |

**On the two viewers:**
- **Sync cameras** (on by default): both parts are seen from the same direction and zoom. The camera is passed relative to each part's own bounding box, so parts of different size line up. Untick it to move them separately.
- **With / without ontology:** switches between concepts and HAI pairs. It works from step 4 on.
- **Hover:** a tooltip names the HAI region under the mouse, its concept and its pair.
- **Click:** the region inspector, as in v3: *What the ontology changes* (HAI says / vocabulary adds / rules that apply / check results), plus the region's faces, surfaces, concepts with *why*, and measures. Before step 4 it fetches the part's facts on demand.

**Colours:**
- Step 2: one colour per HAI pair on both parts.
- Steps 4–5: concepts on both parts. Click a concept in the table or the legend to isolate it.
- Step 6: the open rule's results on the target, with concepts on the similar part.

## What you can show

| Step | In the app | Who |
| --- | --- | --- |
| Shape search, region mapping, picked selections | as in Demo 01 | **HOOPS AI 1.2** |
| Every region of both parts, with geometric facts | Step 4 (once per part, cached) | **HOOPS AI 1.2**: `RegionMatcher.detect_regions` + `fit_surfaces`, face graph |
| Shape classes and numbers (radius, depth, width, wall, relations) | automatic | app (`src/ontology.js`, `derive`) |
| Concepts from a vocabulary library | Vocabulary | Ontology Connector, geometry side (`connect`), *proposed HAI capability* |
| Rule clauses to concept + measure + limit | Step 5 | Ontology Connector, rulebook side (`validate`): saved LLM answers (scripted) or a live LLM call |
| Checks | Step 6 | app (`runChecks`) |

### Episodes
The **episode** buttons in step 1 set the library to search, the target, and the vocabulary and rulebook offered first in steps 3 and 5:

| Episode | Vocabulary | Rulebook | Library and target |
| --- | --- | --- | --- |
| Machining | Machining · tuned on the NIST test parts | Machining · public DFM guides (NIST-tuned mapping) | NIST demo set; any target |
| Sheet metal | Sheet metal | Sheet metal · public DFM guides | Sheet-metal chassis (2 parts, shipped in `samples/sheetmetal`); target `chassis_cover.step` |

Steps 3 and 5 can take any sample or your own JSON. Swapping the vocabulary on the same regions is the point the demo makes. For example, sheet-metal rules on a machining vocabulary come back "Not checked: this vocabulary has no concept for …".

Vocabularies: machining-nist, machining-expert, machining-basic, sheetmetal, inspection-planning, injection-moulding.
Rulebooks: machining-public-dfm-nist, machining-public-dfm, machining-shop-and-expert, sheetmetal-public-dfm, sheetmetal-shop-sendcutsend, inspection-planning-example, injection-moulding-example.
Formats (`hai.ontology-library/0.2`, `hai.rulebook/0.1`) are described in the v3 README.

## Machining vocabulary tuned on the NIST parts

*Machining · tuned on the NIST test parts* (`machining-nist`) and *Machining · public DFM guides (mapped to the NIST-tuned vocabulary)* (`machining-public-dfm-nist`) are the machining defaults. The v3 originals stay in the lists for a before/after comparison. Both were tuned by running the vocabularies over HOOPS AI 1.2 regions of 10 NIST parts (CTC 01–05, FTC 06, 07, 09, 10, 11; 864 regions):

| | v3 machining-expert + public DFM | NIST-tuned |
| --- | --- | --- |
| Regions with a concept | 583 of 864 (67%) | 827 (96%) |
| Surface area with a concept | 39% | 73% |
| A3 Minimum wall: fail | 256 (250 of them a wall of 0) | 25 |
| A4 Blind hole depth: fail | 27 | 12 |
| A6 Reachable along the main axis: warn | 199 | 12 (angled features only) |

What changed:
- **New words:**
  - CavityCorner / ProfileCorner;
  - EdgeRound, Blend (torus, sphere), Chamfer, Countersink, ConicalChamfer, FreeFormSurface;
  - Pocket, Pad, OuterEnvelope;
  - SideFeature and AngledFeature, as attributes rather than labels.
- **Blind hole:** now only cone + cylinder regions. Large compound regions that happen to contain a cone are no longer blind holes.
- **New facts in `src/ontology.js` (`deriveMachining`, additive, so the v3 results are unchanged):**
  - hole depth without the drill point, from the cone's half-angle;
  - exact wall between parallel holes, skipping touching regions;
  - whether a region is open at both ends;
  - edge convexity counts (1 concave, 2 convex, 3 tangent);
  - tilted flats, blends, cones, planes on the part envelope and the number of setup directions.
- **Rulebook (same clauses, retargeted saved mappings):**
  - A1 → cavity corners only;
  - A3 → exact wall;
  - A4 → hole depth without the drill point;
  - A6 → angled features only. Side features need a second setup, not 4/5 axes.

Known limit, **units** (ML-280):
- HOOPS AI keeps lengths in each file's native unit, and `length_unit_scale` is 1.0 for mm and inch files alike.
- `nist_ftc_07` and `nist_ctc_05` are inch files, so mm rules give false fails on them (43 of the 69 fails left are on ftc_07).
- Rules assume mm.

## Live LLM (step 5)

Scripted mode uses the LLM answer saved with each rule and needs nothing. For **live** mode:
- **Key:** put `ANTHROPIC_API_KEY=…` in the demo's `.env` (next to `HOOPS_AI_LICENSE`), or set it in the environment, then restart the server.
  - The key stays on the local server (`/api/llm`). It is never logged, returned or sent to the browser.
- **Model:** `claude-sonnet-5-5` by default. Change it with `llmModel` in `config.json` or `HAI_LLM_MODEL`.
- **Answers:** each one is validated against the vocabulary exactly like a saved one. If a call fails, the saved answer is used and the rule says so.

## Setup

As Demo 01 (HOOPS AI 1.2 Python environment, `.env` with `HOOPS_AI_LICENSE`, CodeCraft build). Differences:
- **Port:** 3301, so Demo 01 (3300) can run at the same time.
- **`dataDir`** in `config.json`: the folder for indexes, encodings and caches. The example points to `../Demo01_Shape_and_Region_mapping_HAI12/data` to reuse Demo 01's indexes and per-part encodings. Leave it out to keep a separate `data/` here (then index the libraries again).
- **Sheet-metal library:** the first time, pick *Sheet-metal chassis* in **Search in** and press **Index this library** (2 parts, about 45 s).

Build and serve with CodeCraft:
- `build(target='Demo02_Ontology_in_CAD_HAI12', product='visualize-web')`
- `serve_app(name='Demo02_Ontology_in_CAD_HAI12', product='visualize-web', script='serve', port=3301)`

Without CodeCraft: `npm install`, `npm run build`, then `HOOPS_CONVERTER=… HOOPS_LICENSE_FILE=… npm run serve`.

## Code layout (what is new against Demo 01)

- `server/hai_worker.py`: `facts` command and `build_regions`, ported from v3 `tools/hai_regions.py`. It caches `facts_b<body>.json` next to the part's encoding.
- `server/server.mjs`: `GET /api/facts?id=&body=`, `POST /api/llm` (live LLM mapping), `dataDir`, the sheet-metal library and port 3301.
- `src/ontology.js`: the v3 engine (derive, connect, validate, runChecks) wrapped as a module (`prepare`, `applyVocabulary`, `mapRulebook`, `validateAnswer`, `checks`, `regionsOfFaces`), plus `deriveMachining`.
- `index.html`, `src/styles.css`: the v3 shell (header, pipeline, steps, theme) around the two viewers.
- `src/main.js`: steps 1–2 as in Demo 01. The step engine is at the end of the file: steps 3–6 panels, episodes, colours per step, legend, live LLM calls and resizable columns.
- `src/viewer.js`: the dark stage background of v3.
- `public/ontology/`: vocabularies and rulebooks. `samples/sheetmetal/`: the two chassis STEP files.

## Real versus stand-in

- **Real:** HOOPS AI 1.2 regions, facts and region mapping for the loaded pair.
- **Demo engine, not a HAI product:** the Ontology Connector is a small engine in the page. The concept chips are what a proposed HAI ontology connector would return.
- **LLM step:**
  - Scripted by default: the answers saved in each rulebook, validated like live ones.
  - Live once `ANTHROPIC_API_KEY` is set; see *Live LLM* above.
- **Measures:**
  - Walls and gaps from bounding boxes are approximate.
  - The NIST-tuned vocabulary uses exact walls between parallel holes.
  - Units are not converted (ML-280).
- **No PMI:** the inspection-planning vocabulary and rules will show "needs info".
- **Concept per pair:** taken from the facts region that overlaps the pair's faces most. A pair can touch several regions; up to two concepts are shown.
