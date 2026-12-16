# Demo 05 · Setup simulation with HOOPS AI 1.2

Demo 04 (setup & fixtures) plus a step 5 that plays the known part's real NC programs back on it, and shows the setups proposed for the new part.

| Step | Who | What happens |
|---|---|---|
| 1–4 | as Demo 04 | New part, HAI shape search over the MTC setup library, HAI region mapping, setup workbench (tools, stick-out, tested speed/feed, setup sheet). |
| 5 · Simulate setups | App + HVW | **Known part: NC playback.** The part's NC programs are read by the server and drawn as toolpaths on it, coloured by tool, setup by setup, with the part in a vise and seen from the spindle. ▶ Play draws the tools one after another. **New part: proposed setups.** Each setup from step 4 (Top / Bottom / Side) with the same vise, its regions in their pair colours, and its operations by tool. |

Toolpaths are not transferred to the new part: they are regenerated in CAM. The setup, the tools and the tested settings are what carry over.

## Data

- `ncFolder`: the MTC NC programs. Plate runs 1–20 (one setup, a tool length × speed × feed experiment), box OP1–OP5 (Bottom, Front, Back, Left/engraving, Cavity side), cover (engraving).
- `fixturesFolder`: workholding models (Kurt 3800V, D810, DL800, TB2C40616 tombstone, a Norelem clamp). Which vise held which part is not in the data. The demo **assumes** DL800 for the plate, 3800V for the box and D810 for the cover, and labels them as assumed.
- The MTC setup library from Demo 04 (`setupLibrary`).

## How a program is placed on the part

The program's side name says which face looks at the spindle:
- Top, Bottom, Cavity side: the thin axis of the part.
- Front, Back: the middle axis.
- Left, Right: the long axis.

The app tries both signs of that axis, the 4 in-plane turns and 5 work zeros (the face's 4 corners and its centre, with Z0 on the face). It keeps the placement where:
1. the most cut points fall on the part, its box grown by the tool radius;
2. the most of the part's holes have cut points inside them. The holes are the concave cylinders in the HOOPS AI region facts.

The panel shows both numbers. For the plate, 95% of the cut points fall on the part and the path lands in the pocket, the holes, the keyhole and the engraving. All five box setups come out consistent: Bottom Z−, Cavity side Z+, Front Y−, Back Y+, Left X−.

## NC reader (`server/nc.mjs`)

Fanuc-style programs:
- tool table from the header comments;
- G20/G21 and G90/G91;
- G0/G1, and G2/G3 arcs with I/J or R, helical;
- canned cycles G81–G89 with R and Z (G98/G99);
- tool changes `Tn M6`.

Only G54 moves are drawn: home (G28) and park (G58) moves are skipped. Times are estimated from path length and feed, with rapids at 400 in/min. They are not measured.

## Run

```
cp config.example.json config.json     # port 3304, ncFolder, fixturesFolder, setupLibrary, dataDir
cp .env.example .env                    # HOOPS_AI_LICENSE (never commit .env)
npm install && npm run build && npm run serve   # http://127.0.0.1:3304/
```

## Limits

- It is a playback, not a cutting simulation: no stock or material removal, and no collision check with the vise.
- The vise is placed from its bounding box: smallest side up, longest side across the part, gripping the lower third of the part (at most 12 mm). Its model units are detected: the DL800 file is in metres.
- G18/G19 arcs are drawn as chords (these programs have none).
