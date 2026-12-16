# Demo 03 · Inspection planning with HOOPS AI 1.2

Reuse the inspection plan of a part you already made on a new, similar part.
This demo follows the story of *Inspection Plan Transfer v7*, with the depth of
*HaiRegionDemoApp v2* in step 4, on live HOOPS AI 1.2 results and the look of Demo 02.
It builds on Demo 01: shape search, region mapping and two synced HOOPS Visualize Web viewers.

| Step | Who | What happens |
|---|---|---|
| 1 · Add targets | External input | Pick the new part from a library, or upload a CAD file. Geometry is enough: no PMI or QIF is needed. |
| 2 · Find source parts | HAI | SIGNAL v3 shape search. Parts with a QIF carry a **QIF** badge; picking one shows its Source QIF card (unit, characteristics by type). |
| 3 · Find regions | HAI + app | `map_parts` (or picked faces with `map_regions`) pairs the regions of the two parts. The app places each QIF feature of the source on the HAI region that holds it, by geometry: cylinder axis and diameter, or plane and normal. |
| 4 · Example use | App | Workbench under the viewers (Region mapping / Proposed checks / QIF plan). Each pair proposes the source's checks for the new part. Sizes come from the new part (converted to mm), and the tolerance is predicted with ISO 286 when the size differs. You accept or edit each check, or swap the source region, then export a QIF 3 plan. |

Episodes (step 1):

- **Box family → STC 07**: the CRADA box (with its results QIF) is the known part, and `nist_stc_07_asme1_ap242-e3` is the new job.
- **NIST test parts**: for example `nist_ctc_02` as the new job, with `nist_ftc_07` found as the known part. Every NIST CTC/FTC part has a QIF.

What is real and what is simulated:

- Real: the search, regions, pairs and scores (HOOPS AI 1.2), and the QIF content (NIST MBD QIF files).
- Made by the app: matching QIF features to regions, size conversion and the ISO 286 prediction.
- Simulated: the inspection frequency (Ppk), as in v2.

## Run

Needs: the HOOPS AI 1.2 conda env, a HOOPS AI license, the HOOPS Converter, and the Demo 01 `data/` folder (indexes, corpora).

```
cp config.example.json config.json     # port 3302, dataDir, qifRoot, boxFolder
cp .env.example .env                    # HOOPS_AI_LICENSE (never commit .env)
npm install
npm run build
npm run serve                           # http://127.0.0.1:3302/
```

`config.json` settings:

- `dataDir`: the shared Demo 01 data folder.
- `qifRoot`: the NIST QIF folder.
- `boxFolder`: the folder holding `Source/` and `Target/` for the Box episode.
- `qifLinks` (optional): maps a part to its QIF file.

How the QIF of a part is found:

1. an explicit link in `qifLinks`;
2. otherwise a `.qif` with the same name next to the CAD file;
3. otherwise the NIST token of the part name (`ctc_02`, `ftc_07`, `stc_07`) in `qifRoot`. Plan and Results files are skipped in this lookup.

## Server endpoints added for this demo

- `GET /api/qif?id=<part>`: the part's QIF features and characteristics, its unit, and the part's own unit.
- `GET /api/unit?id=<part>`: the STEP length unit of a part, in mm.

## Limits

- HAI keeps file-native units (`length_unit_scale` is 1.0 for inch files, see ML-280). The app reads the STEP unit itself.
- QIF features with no geometry (some profile and datum features) are not placed. Planes are matched by plane and normal within the region's box.
- `public/ontology/libraries/machining-nist.json` names regions by function; no ontology switch or rulebook is shown. The `/api/llm` route, left over from Demo 02, is not used.

## PMI of the new part (and of a known part without a QIF)

Both parts bring their PMI. A part's QIF is used when there is one. Otherwise the server reads the semantic PMI from the CAD file
itself with HOOPS Exchange: the Exchange sample `prc_model/PRC2XML` (built with CodeCraft) writes the model as XML, and
`server/pmi.mjs` takes every dimension and feature control frame from it, with its value, tolerance, datums and the faces it
applies to. Those face indices are HOOPS AI's own face numbers, so the characteristics land on the HAI regions directly.
Set `pmiReader` in `config.json` to the built `PRC2XML.exe`; results are cached under `data/pmi`.

In step 4, a check whose type the new part's PMI also specifies takes its nominal and tolerance from that PMI (tag **PMI**);
the known part still gives the method, frequency and history. PMI characteristics with no counterpart on the known part are
added as "from PMI only". NIST STC 07 (Box episode): 24 of 24 characteristics read and placed.

