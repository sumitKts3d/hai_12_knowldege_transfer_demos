# HOOPS AI 1.2 knowledge-transfer demos

A series of small, incremental demos of HOOPS AI 1.2 with HOOPS Visualize Web, built with CodeCraft.

The common thread is knowledge transfer from a part you have already engineered to a new one:
1. Find the similar part.
2. Map its regions onto the new part.
3. Reuse what was decided for those regions: the inspection plan, setups and fixtures, PMI, and so on.

Each demo stands on its own, and later demos build on the earlier ones.

| # | Demo | What it shows | Status |
| --- | --- | --- | --- |
| 01 | [Shape and region mapping](Demo01_Shape_and_Region_mapping_HAI12/) | Shape search across libraries; automatic and user-selected region mapping between two parts | v1 |
| 02 | [Ontology in CAD](Demo02_Ontology_in_CAD_HAI12/) | Demo 01 plus an Ontology switch on the region panel: vocabulary concepts per region pair (source → target), rulebook checks on the target; machining and sheet-metal episodes | v1 |
| 03 | [Inspection planning](Demo03_Inspection_Planning_HAI12/) | Reuse a known part's QIF inspection plan on a new part: shape search with QIF badges, region mapping, QIF features placed on HAI regions, check workbench with ISO 286 tolerance prediction and QIF 3 export; Box and NIST episodes | v1 |
| 04 | [Setup and fixtures](Demo04_Setup_and_Fixtures_HAI12/) | Reuse a known part's machining setup on a new part: shape search over the MTC setup library (parts with NC programs), known setup regions placed on HAI regions, operations with tool-fit and reach checks and the tested speed/feed of the 20-plate experiment, setup sheet export | v1 |
| 05 | [Setup simulation](Demo05_Setup_Simulation_HAI12/) | Demo 04 plus NC playback: the known part's real NC programs drawn on it as toolpaths per setup and tool, placed by fit (part box + HAI hole facts), with a vise; the setups proposed for the new part with their regions and operations | v1 |
| 06 | [Sheet-metal transfer](Demo06_Sheet_Metal_Transfer_HAI12/) | Reuse a known sheet-metal part's process on a new part, without ontology: shape search over parts with a process record, bends/flats/openings read from HAI face facts, bend order, punch and die, hole method, PEM hardware and K-factor carried through HAI pairs and re-checked (gauge, force, minimum flange, PEM edge distance), process sheet export | v1 |
| 07 | *planned* | CAE, injection moulding, PMI transfer | — |

## How the demos fit together

```
Load target ──► Find similar parts ──► Compute regions between the two ──► use case (inspection plan, CAE, sheet metal,
   (or a part from a folder)               (demo 01)                         setups and fixtures, injection moulding, PMI transfer…)
```

Demo 01 produces the inputs the use-case demos need: a target part, a similar source part and their region pairs (face indices on each part, with a score).

Demo 02 reads the same region pairs with and without an ontology. A vocabulary names what each region is (hole, slot, bend, flange…), and a rulebook checks it. It runs on port 3301 and can share Demo 01's indexes (`dataDir` in its `config.json`).

## Conventions

- **Folders:** one folder per demo, `DemoNN_Name` (CodeCraft needs app names to start with a letter), each with its own README, configuration example and port.
- **Not committed:**
  - Licenses and keys: `.env` and `config.json` are git-ignored; each demo ships `.env.example` and `config.example.json`.
  - Vendored HOOPS SDK packages (`@ts3d-hoops`), `node_modules`, `dist` and run-time `data/`.
  - CAD data: the demos point to local libraries in their configuration.
- **Built with:**
  - HOOPS AI 1.2 with the HOOPS_Embeddings_SIGNAL_v3 model.
  - HOOPS Visualize Web, HOOPS Converter and HOOPS Exchange 2026.9.
  - CodeCraft 2026.9.0.
