# Demo 06 · Sheet-metal knowledge transfer (HOOPS AI 1.2)

Reuse what the shop already knows about a sheet-metal part on a new one. This covers the bend order, the punch and die per bend, the punch or laser for each hole, the PEM hardware and the K-factor for the flat blank. Built on Demos 01 to 04, with **no ontology**: both parts are read from their geometry alone.

Port **3305**.

## The four steps

1. **Add targets.** Pick a new sheet-metal job: an episode, a part from a library, or your own upload. Geometry only: no flat pattern, feature tree or process sheet.
2. **Find source parts.** HOOPS AI SIGNAL v3 shape search runs over the six parts the shop has made. Parts with a process record are marked **PROC**. The card shows that record:
   - material, gauge and K-factor
   - per bend: sequence, punch, die and force
   - per cut: method, tool and PEM hardware
   - the flat blank and the route
3. **Find regions.** HAI pairs the regions of the known part with the new part's (`map_parts`; pick faces for `map_regions`). The app then reads both parts as sheet metal from the HAI face facts. The face facts are the surface fit, area, centre and neighbours of each face. From them the app finds:
   - **Bend:** a concave cylinder of radius r and a convex one of radius r + t on the same axis. Angle = inner face area / (r × width).
   - **Flat:** two parallel planes t apart that touch a bend. Length = (face area + its openings) / width.
   - **Opening:** walls through one flat, read as a round hole, a slot (two cylinders and two planes) or a cut-out (four planes).
   - **Free edges and edge distances.**

   The known part's process record is then placed on its features by position.
4. **Example use: reuse the process.** Each HAI pair links a bend or an opening of the new part to one of the known part. Every item is then marked:
   - **Carried:** the known part's punch, position in the bend sequence, hole method and PEM nut carry over. They are re-checked on the new part:
     - die by gauge
     - force over the new bend length
     - minimum flange for the die
     - PEM edge distance
     - nut shank for the gauge
   - **Changed:** paired, but the gauge or the hole size differs, so the tooling is re-derived.
   - **Inferred:** no pair, taken from the one known bend left over. Check it.
   - **By rule:** no counterpart; taken from the tool library. A hole that fits a PEM mounting hole is proposed as a nut, to confirm.

   The flat blank is computed with the known part's K-factor. The process sheet exports to CSV or JSON.

Colours in step 4 are the same on both parts: green carried, amber inferred or changed, grey by rule, red a failed check. Click a row or a face on the new part: both cameras move onto the feature.

## Episodes

The source is always HAI's own top hit; it is never forced. Scores are from the SIGNAL v3 search, Dec 2026.

| Episode | HAI top hit | What it shows |
| --- | --- | --- |
| NEW-U-120 ← U channel | SM-U-100 (0.95) | Every bend, hole and PEM nut carries over; force and blank are re-computed for the larger size |
| NEW-HAT-80 ← hat section | SM-HAT-60 (0.80) | One bend has no HAI pair (inferred); the extra slot comes from the tool library |
| NEW-Z-100 ← Z bracket | SM-Z-80 (0.80) | One PEM nut carries over; the second, new one is proposed and waits for you |
| NEW-L-150 ← L bracket | SM-L-80-T15 (0.84), then SM-L-120 (0.83) | Shape search does not see gauge. The 1.5 mm part ranks first: die, punch radius and holes change (0 of 6 carried). The 2 mm SM-L-120 carries 5 of 6 |

The search can also run over the shared libraries of Demo 01: NIST, CADSynth100, FabWave and the folders added there (`sharedDataDir` in `config.json`, read-only). Only the sheet-metal library has process records.

The library also lists the IoT chassis of Demo 02 (`chassis_base`, `chassis_cover`) as real new jobs. They score below 0.43 against the family, so few items have a counterpart.

## Data and rules

- **Parts.** `samples/sheetmetal/known` (six parts with a process) and `samples/sheetmetal/new` (four new jobs) are a generated part family, made by `tools/sheetmetal/gen_parts.py` (CadQuery 2.8). Each part is a W × t strip swept along its section with inside radius r = t, with holes, slots and cut-outs through the flats. `public/sheetmetal/parts.json` holds their layout.
- **Process records.** `public/sheetmetal/sm_process.json` is made from the layout by `tools/sheetmetal/process.py`, using published rules. The app uses the same rules for what it derives (`src/sheet.js`, `RULES`):
  - **V die:** 6 × t for t from 0.5 to 2.5 mm, 8 × t for 3 to 8 mm, rounded up to a standard die (AMADA tooling catalogue). The Fabricator: about 8 × t, never below 6 × t.
  - **Air-bend force, mild steel:** 575 × t² / V / 12 tons per inch (t and V in inches; The Fabricator), times the bend length, in kN.
  - **Minimum formed flange:** 0.7 × V + t. This is a rule of thumb, labelled as such.
  - **K-factor:** 0.42, within the usual 0.30 to 0.50 (SendCutSend). Bend allowance = π/180 × angle × (r + K × t).
  - **Bend order and punch type:** shop practice by section shape (gooseneck where a formed flange returns towards the punch). These are labelled rule-based.
  - **PEM self-clinching nuts:** PennEngineering S/CLS metric. Mounting hole M3 4.22, M4 5.41, M5 6.35 mm. Minimum centre-to-edge M3 4.8, M4 6.9, M5 7.1 mm. Shank -1 from 1.0 mm sheet, -2 from 1.4 mm.
  - **Clearance holes:** ISO 273 medium (M3 3.4, M4 4.5, M5 5.5).
- **Server.** `server/hai_worker.py` adds each face's centre and neighbours to the `/api/facts` output, which the sheet-metal reader needs. Delete cached `data/corpora/*/facts_b*.json` written by an older worker.

## Run

1. Copy `config.example.json` to `config.json` and `.env.example` to `.env` (HOOPS_AI_LICENSE).
2. Build and serve with CodeCraft: `build(target="Demo06_Sheet_Metal_Transfer_HAI12", product="visualize-web")`, then `serve_app(name=..., script="serve", port=3305)`.
   - Without CodeCraft: `npm install`, `npm run build`, then `npm run serve` with `HOOPS_CONVERTER` and `HOOPS_LICENSE_FILE` set.
3. Open http://127.0.0.1:3305/, go to step 2 and press **Index this library** once (about 1 minute for the six parts).

## Limits

- The reader expects constant thickness, cylindrical bends and openings through flats. Hems, jogs, louvres, formed features and rolled parts are not read.
- Bend angle comes from the face area, which assumes bends that run the full part width.
- Material is taken from the known part. The rules are for mild steel.
- The parts and their process records are a demonstration set, not shop data.
