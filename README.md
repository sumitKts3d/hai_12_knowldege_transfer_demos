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
| 02 | *planned* | A first use case on top of the region map (inspection plan, setup and fixtures, CAE, sheet metal, injection moulding or PMI transfer) | — |
| 03–05 | *planned* | Further use cases and the ontology layer (vocabulary, LLM link, rule books, release checks) once HOOPS AI support exists | — |

## How the demos fit together

```
Load target ──► Find similar parts ──► Compute regions between the two ──► use case (inspection plan, CAE, sheet metal,
   (or a part from a folder)               (demo 01)                         setups and fixtures, injection moulding, PMI transfer…)
```

Demo 01 produces the inputs the use-case demos need: a target part, a similar source part and their region pairs (face indices on each part, with a score).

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
