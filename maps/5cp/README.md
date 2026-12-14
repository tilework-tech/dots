# Authored 5CP rotation

These three JSON maps are the default 5CP battlefields in solo setup and online
rooms. A match seed selects a catalogue entry; it never changes its geometry.
Choose a named map in setup to keep that battlefield across matches.

| Map | Layout and tactical intent |
| --- | --- |
| Union Station | A straight five-point push through twin ticket halls and a tiled central concourse. Four concourse doors offer short attack routes and platform flanks. Offices, benches, luggage, two main tracks, and connected sidings give the station a readable floor plan. |
| Switchyard | Staggered second points across a marshalling yard. Freight depots and their loading docks divide the central route from the outer railway flanks. Two signal cabins protect the middle crossing; sidings connect into the main tracks at both ends. |
| Customs Quay | A central customs hall between opposed import/export yards. Bonded warehouses screen the diagonal approach to the second points. Quay roads, dock basins, piers, and gatehouses make the longer perimeter route legible. |

Every blocking structure is an obstacle with an explicit footprint. Ground floors,
platform paving, labels, and railway polylines live in `presentation.scenery` and
are walkable. Piers intentionally overlap the water obstacles they extend over;
they remain blocking terrain, not bridges. Symmetric modes use 180° rotation for
all gameplay geometry. Text labels remain readable from either camera orientation.

Edit the JSON directly. Coordinates are world units. Keep objective arenas and
spawn formations clear, retain generous doorways, and align freight wagons with
an authored rail segment. Maps load into fresh state for each match, and their
presentation is snapshotted into replay/network definitions with the geometry.
Legacy replay definitions without a map still use their original seed generator.
Other skirmish modes use their own authored rotations; the procedural playground
retains generation for developer exploration.

Checks: `npx vitest run src/core/authored-5cp.test.ts` validates the rotation,
reachability at an inflated unit radius, symmetry, spawn/objective clearance,
serialization, map selection, and rail placement. `npm run maps:preview` exports
a contact sheet to `/tmp/dots-maps.svg`. These checks establish structural fairness;
human playtesting is still needed to tune pacing and defensive advantage.
