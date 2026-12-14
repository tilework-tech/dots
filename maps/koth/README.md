# Authored King of the Hill maps

Three compact, fixed 220 × 180 battlefields share the approved architectural
pencil artwork. Select them by name in KOTH setup. The selected map is remembered
independently of 5CP. A seed-only KOTH launch rotates through these same maps.

| Map | Central fight | Alternate approaches |
| --- | --- | --- |
| Clock Hall | A station hall with four broad doorways, waiting benches, and a neutral hill. | Ticket offices screen the east/west entries; platforms and connected railway sidings lead to the north/south doors. |
| Transfer Yard | An exposed transfer crossing between four parked freight cars. | Gaps between wagons offer multiple angles, while outer sidings and depot alleys provide longer routes around the fight. |
| Dock Gate | A quay junction between opposed bonded warehouses and dock basins. | Inside warehouse lanes are short; waterfront flanks offer wider approaches from the north and south. |

Each map has exactly one initially neutral hill, independently capturable by
both sides. An uncontested hold earns 100 points a second and reaches the
[10,000-point target](../../src/modes/koth.ts) in 100 seconds.
All blocking geometry and spawn positions have 180° rotational symmetry. The
hill and both initial spawn formations are clear, as are the reinforcement muster
pockets used after either side captures the hill. Tracks, labels, and paving marks
are walkable; water and piers remain blocking terrain.

The JSON files own every coordinate. No per-match geometry generation or random
object placement is used. An explicitly supplied custom map still takes precedence.
These maps use the same graphite atlas, exposed paper, pencil ground marks, and
thin objective rings as the approved 5CP art pass.

Validation:

- `npx vitest run src/core/authored-koth.test.ts src/modes/koth.test.ts`
- `npm run maps:preview -- /tmp/koth-maps.svg koth`

The map tests check symmetry, clearance, independent capture, serialization,
selection, and actual AI navigation to a successful capture on every map.
Human playtesting remains useful for pacing and defensive advantage.
