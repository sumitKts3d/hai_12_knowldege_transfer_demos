# Demo 04 · Setup & fixtures with HOOPS AI 1.2

Reuse the machining setup of a part you already machined on a new, similar part.
This demo follows the story of *setup_tooling_transfer_v3*, using live HOOPS AI 1.2 results and the shell of Demo 03.
It builds on Demo 01: shape search, region mapping and two synced HOOPS Visualize Web viewers.

| Step | Who | What happens |
|---|---|---|
| 1 · Add targets | External input | Pick the new part. Geometry is enough: no NC program, setup sheet or PMI is needed. |
| 2 · Find source parts | HAI | SIGNAL v3 shape search over the **MTC setup library**, the NIST MTC CRADA parts whose NC setups are known. A hit marked **NC n** has n NC programs, and picking it shows its Source setups card (files, parts measured, operator notes). |
| 3 · Find regions | HAI + app | `map_parts` (or picked faces with `map_regions`) pairs the regions of the two parts. The app places each known setup region of the source (from its NC programs) on the source's HAI regions of the same family and size. |
| 4 · Example use | App | Each pair proposes the source's operations for the new region (details below). Under the viewers are the Region map, Operations and Setup sheet tabs; you can export the setup sheet as CSV or JSON. |

How step 4 builds each proposed operation:

- **Tool:** the same tool if it fits. An interpolation tool must be at most 80% of the hole or slot size; if it isn't, the app swaps to a smaller end mill of the source.
- **Stick-out:** short or long, whichever reaches the target depth. A depth beyond the long stick-out is flagged *reach*.
- **Setting:** the fastest speed and feed of the 20-plate experiment that never failed on the features cut by that tool. The full test grid is shown, and you can click a cell to use another setting.
- **No usable pair:** when the HAI pair landed on another family (say, a hole on the engraving), or when no pair was found, the nearest known region of the same family is used. These rows are marked *by family* and need review.

Episodes (step 1) are the pairs HOOPS AI itself ranks well: **FTC 09 ← MTC plate** (0.571, the plate with the 20-plate experiment) and **FTC 07 ← MTC box** (0.616, 5 NC setups). Every other NIST part scores below 0.5 against the three MTC parts. The source is always HAI's top hit, and a source scoring below 0.4 is shown with a warning.

## Data

- `public/setup/mtc_setup.json`: the setup knowledge of the MTC plate, box and cover, extracted for setup_tooling_transfer_v3. It holds:
  - per region: operations, tools, toolpath strategy, and the 20-plate tool length × speed × feed experiment with its QIF results;
  - the box's OP1–OP5 settings;
  - the cover's engraving setting.
- `data/mtc_setup_library/`: the three CAD files as STEP, git-ignored. Copy them there yourself.
  - The plate and the cover were converted from `nist_mtc_crada_plate_rev-A.SLDPRT` and `nist_mtc_crada_cover_rev-B.SAT` with the HOOPS Exchange ImportExport sample.
  - The box is `nist_mtc_crada_box_rev-A.stp`.
- The first time, index the library: in step 2, pick *MTC setup library* and build it, or `POST /api/library/build?id=mtc`.

What is real and what is made by the app:

- Real: the search, regions, pairs and scores (HOOPS AI 1.2), and the setup knowledge (NIST MTC NC programs, the DOE and the QIF results).
- Made by the app:
  - placing the known setup regions on HAI regions;
  - the tool-fit and reach checks;
  - the cutting-time estimate, scaled by the feature count and depth from the source.

## Run

```
cp config.example.json config.json     # port 3303, dataDir, nistDemoFolder, setupLibrary
cp .env.example .env                    # HOOPS_AI_LICENSE (never commit .env)
npm install
npm run build
npm run serve                           # http://127.0.0.1:3303/
```

## Limits

- **Reading parts from a library dataset:** in HOOPS AI 1.2, `RegionPart.from_catalog` can fail on a part read back from an encode-once library dataset with `int(None)` in `records.py from_parts_row`. The server then encodes the part on its own and retries (`haiFlow` in `server/server.mjs`). The same fallback is in Demo 03.
- **Countersinks and the keyhole radius on the plate:** P3 and P8 are not found among the plate's HAI regions, so their operations reach a target only through the *by family* fallback or your own choice.
- **Setup per region:** found from the main axis of the part (top, bottom or side). There is no fixture design.
- **Tool units:** tools stay in inch, as in the NC programs. Sizes and depths are in mm.
