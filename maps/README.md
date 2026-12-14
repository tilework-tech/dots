# Authored battlefield catalogue

Play vs AI defaults to Random map and remembers each mode's selection.
A fixed map can be picked by name. In a fixed rotation, a seed selects a
catalogue entry and leaves its geometry intact. Explicit custom `MapData`
still takes precedence. Old replay definitions retain their snapshotted maps (or
their original legacy seed path); the procedural playground remains available.

| Mode | Maps | Design intent |
| --- | --- | --- |
| 5CP | Union Station · Switchyard · Customs Quay | Five-point fronts with alternate approach lanes. |
| KOTH | Clock Hall · Transfer Yard · Dock Gate | One central fight with multiple entries. |
| Domination | Station District · Marshalling District · Port Authority | Three independent districts, encouraging squads to split and rotate. |
| Attack/Defend | Terminal Assault · Depot Siege · Customs Breach | Three sequential defended stages, ending in a terminal, dispatch hall, or harbor office. |
| Escort | Mail Run · Quay Convoy · Foundry Delivery | Bent delivery routes with two checkpoints and a clear full-width escort lane. |
| CTF | Parcel Vaults · Freight Exchange · Bonded Vaults | Protected bases with short raids and longer escape routes. |

JSON files in each mode directory own all coordinates and initial objective
state. The `5cp/` directory corresponds to mode ID `linear-cp`. The shared
catalogue is `src/core/authored-maps.ts`. Additions must preserve three entries
per mode unless the UI/rotation contract is deliberately changed.

All maps use the approved graphite atlas, quiet paper, sparse architectural
marks, and thin objective rings. Rails connect into continuous infrastructure;
warehouses and crates stay off the tracks and outside dock basins. Water and
piers are blocking terrain. Ground marks and rails are walkable. The escort cart
is drawn as a small pencil vehicle; its faint surrounding circle shows contact
range instead of an opaque disc covering the army.

Symmetric modes (5CP, KOTH, Domination, CTF) declare 180° rotational symmetry.
Attack/Defend and Escort use asymmetric courses with the existing two-leg rules:
both sides attack the same course. Attack/Defend points begin defender-owned,
lock after capture, and require the preceding point. The [authored courses](./attack-defend/)
put the opening army at the west edge and the defenders on high ground behind
the last point. Walls narrow the approach and cover protects each post.
The armies trade these deployments for the return leg. Escort maps require 90 seconds
of pushing, checkpoint at 30 and 60 seconds, and roll back after five unattended
seconds only as far as the last checkpoint. CTF flags point to the opponent's
base region, where a carrier of that flag must deliver it.

## Random maps

The [skirmish generator](../src/core/procedural/generate.ts) builds the selected
mode's map from a seed. Attack/Defend uses a dedicated course with a gated road
and flank routes. The same generator backs online rooms and the
`?procedural=<mode>&seed=<n>` solo link.

## Review and validation

- `npm run maps:preview -- /tmp/domination.svg domination` exports that mode's
  ground-plan contact sheet. Substitute any mode ID for another rotation.
- Browser setup and its expanded inspector show the actual production artwork.
- `npx vitest run src/core/authored-5cp.test.ts src/core/authored-koth.test.ts src/core/authored-remaining.test.ts`
  checks catalogue selection, symmetry, objective access, starting armies,
  full escort-lane clearance, serialization, and infrastructure placement.
- The new mode tests also run uncontested AI objective probes: multiple Domination
  captures, all three assault stages, an Escort checkpoint, and a complete CTF
  delivery on every map. These are navigation checks, not competitive balance claims.

## Campaign maps

`campaign/` holds the campaign missions' maps, one JSON file per mission. They
are not part of the mode catalogue above: each is imported by its mission module
in `src/campaign/` and parsed with `parseMapData`, and missions are asymmetric by
design. Committed generators in [src/tools](../src/tools/docs.md) own many mission maps.
Whole-map generators own geometry and presentation; terrain-only generators read
existing JSON and preserve presentation. Maps without a committed generator keep
JSON as their directly authored source. See [campaign map documentation](./campaign/docs.md)
and [authoring notes](./campaign/authoring-notes.md) for ownership and design context.

Campaign terrain uses the [pencil terrain atlas](../design/art/terrain-pencil.md)
for trees, small and isolated larger crags, and selected lookout cottages.
The shared renderer draws bridges as overhead pencil decks and parapets, and
active stone-wall circles and rectangles as continuous warm stone caps with
sparse transverse joints. The render-only `church` (rect range or circular apse),
`cloister` and `tower` appearances draw as overhead roofed plans; touching pieces
join into one building. These drawings retain the authored footprints and gate gaps.
Active water footprints and larger rock shelves form continuous cached
wash/plateau surfaces, with hatched cliff faces; small circular crags retain
angular silhouettes with a triangular pencil fallback. Bridges and cottages are walkable presentation scenery;
existing terrain gaps and vantage regions still supply movement and sight. A
bridge's optional `closedBy` obstacle id hides the span while its raised or rubble
blocker is active. Decorative spans are explicit, so fords and causeways retain
their distinct terrain.

Human playtesting should guide subsequent pacing, cover, and defensive-advantage
adjustments. Edit geometry deliberately in JSON; do not reintroduce random
per-match obstacle placement into this catalogue.
