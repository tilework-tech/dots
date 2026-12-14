/**
 * Per-mode golden determinism guards (Slice L follow-up, spec §1.12: "record a
 * short match per mode, store its final-state checksum, and fail on any drift").
 *
 * The sibling `golden.test.ts` pins only the `linear-cp` pipeline, whose log
 * header carries NO map. The five data-driven modes mint **map-carrying**
 * `MatchDefinition`s — capture points, and for escort/ctf a payload / flags /
 * regions serialized into the `run_start` header — that nothing else guards
 * through a `record -> serialize -> parse -> replay` round trip. For each mode a
 * fixed-seed short match is recorded on the real rails and its final board state
 * is fingerprinted, then three observable claims are asserted:
 *
 *   1. determinism — a second independent record of the same definition yields a
 *      bit-identical checksum (a wall-clock / RNG / unordered-iteration leak fails
 *      it);
 *   2. round-trip — the recorded match reproduces its checksum through the full
 *      serialize -> parse -> replay pipeline (the payload/flag/region-carrying
 *      header round-trips faithfully);
 *   3. drift — the checksum equals a pinned `toBe` constant (a hand-reviewed
 *      literal, never an auto-updatable snapshot, so `vitest -u` cannot launder a
 *      regression).
 *
 * Every match is 1v1 (`{ sides: 2, perSide: 1 }`) because `runReplay` only
 * reproduces the `['A','B']` roster. Point modes and escort are driven by the objective
 * AI with a scripted human on the other side: point-mode humans hold their spawn while
 * the AI presses; the escort human pushes the cart while the AI plays the mode's `deny`
 * objective and contests it; the ctf human ferries toward the enemy flag while the AI plays
 * the mode's `return` objective and drives to fetch its own enemy flag.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { cloneMatchDefinition } from '../core/matchdef';
import type { MatchDefinition, SideId } from '../core/matchdef';
import { flagsOf, parseMapData, payloadsOf, spawnZonesOf } from '../core/index';
import type { MapData } from '../core/index';
import type { MoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { AiController, SinglePlayerDriver } from '../ai/index';
import type { LogEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { createMatchSimulation } from '../app/match';
import legacyAssault from './legacy-attack-defend.json';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { parseReplay } from './parse';
import { runReplay } from './engine';

const DT = 1 / 60;
const SEED = 7;
// Run beyond the 15-second assault setup so replay coverage includes active play.
const TICKS = 1800;

/**
 * A stable fingerprint of everything a deterministic replay must reproduce for the
 * data-driven modes: dots (sorted by id, raw lossless floats, `-0` normalized),
 * capture points, per-side pools and control scores, the payloads (raw integer
 * progress + world pos), the flags (carrier + world pos + return timer), and the
 * result. Floats are stringified raw (never rounded) so real drift is caught; `-0`
 * is normalized so a sign-of-zero flip never causes spurious churn.
 */
function checksum(sim: Simulation): string {
  const norm = (n: number): number => (n === 0 ? 0 : n);
  const sides = sim.getSides();
  const dots = [...sim.dots]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}:${d.side}:${norm(d.pos.x)}:${norm(d.pos.y)}:${d.hp}`)
    .join('|');
  const points = sim.capturePoints
    .map((p) => `${p.owner ?? '-'}:${p.capturingSide ?? '-'}:${norm(p.captureProgress)}`)
    .join('|');
  const pools = sides.map((s) => `${s}=${sim.getPool(s)}`).join(',');
  const status = sim.getMatchStatus();
  const scores = status.scores.map((s) => `${s.side}=${norm(s.score)}`).join(',');
  const captures = status.flagCaptures.map((c) => `${c.side}=${c.captures}`).join(',');
  const payloads = sim.payloads
    .map((p) => `${p.id}:${p.side}:${p.progress}:${norm(p.pos.x)}:${norm(p.pos.y)}`)
    .join('|');
  const flags = sim.flags
    .map((f) => `${f.id}:${f.side}:${f.carrier ?? '-'}:${norm(f.pos.x)}:${norm(f.pos.y)}:${f.returnTimer}`)
    .join('|');
  const result = sim.getMatchResult();
  const res = result === null ? 'none' : `${result.winner ?? 'draw'}:${result.reason}`;
  return `pools=${pools} scores=${scores} caps=${captures} res=${res} dots=${dots} pts=${points} pay=${payloads} flg=${flags}`;
}

/** Load an authored map from the repo-root `maps/` directory (cwd-independent). */
function readAuthoredMap(name: string): MapData {
  const result = parseMapData(readFileSync(fileURLToPath(new URL(`../../maps/${name}`, import.meta.url)), 'utf8'));
  if (!result.ok) throw new Error(`failed to parse ${name}: ${result.reason}`);
  return result.map;
}

/** Build a definition or throw the builder's structured reason (a test wants a def, not a verdict). */
function mustBuild(params: Parameters<typeof buildMatchDefinition>[0]): MatchDefinition {
  const result = buildMatchDefinition(params);
  if (!result.ok) throw new Error(`buildMatchDefinition failed: ${result.reason}`);
  // These recordings predate explicit skirmish speed. Replay the original match settings.
  delete result.def.tuning.maxSpeed;
  return result.def;
}

interface RecordParams {
  /** The match definition; each record deep-clones it defensively (see recordMatch). */
  def: MatchDefinition;
  /** The scripted "human" side; the AI plays the other side. */
  localPlayer: SideId;
  /** The one order the human side commits at the first executed tick. */
  script: MoveOrder;
}

/**
 * Record a headless single-player match through the real logging pipeline: one
 * scripted human side, one live AI (wired with the mode's objective source when it
 * has one), driven a fixed number of ticks. The definition is deep-cloned per record
 * defensively: the sim already re-creates every map entity through its factory (so it
 * never writes back to `def.map`), but cloning keeps each record independent even if a
 * future sim aliased the map.
 */
function recordMatch({ def, localPlayer, script }: RecordParams): { sim: Simulation; log: LogEvent[] } {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const runDef = cloneMatchDefinition(def);
  const { sim } = createMatchSimulation(runDef);
  const session = new LockstepSession({
    localPlayer,
    onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: (t) => logger.observe(sim, t),
  });
  logger.runStart({
    runId: 'golden-mode',
    mode: 'solo',
    difficulty: 'hard',
    localTeam: localPlayer,
    version: LOG_VERSION,
    wallClock: 0,
    matchDef: runDef,
  });
  const aiTeam: SideId = localPlayer === 'A' ? 'B' : 'A';
  const driver = new SinglePlayerDriver(
    session,
    new AiController(aiTeam, { difficulty: 'hard', objectivesFor: objectivesForDef(runDef), skirmish: true }),
  );
  driver.queueOrder(script);
  for (let t = 0; t < TICKS; t++) driver.runFrame(sim, DT, 1);
  return { sim, log };
}

/**
 * Assert the three golden claims for one mode: two independent records are
 * bit-identical (determinism), the recorded match reproduces its checksum through
 * the serialize -> parse -> replay round trip, and the checksum matches its pin.
 */
function assertGolden(def: MatchDefinition, localPlayer: SideId, script: MoveOrder, pin: string): void {
  const first = recordMatch({ def, localPlayer, script });
  const second = recordMatch({ def, localPlayer, script });
  const fingerprint = checksum(first.sim);

  expect(checksum(second.sim)).toBe(fingerprint); // determinism

  const replay = parseReplay(serializeEvents(first.log));
  const { sim: replayed } = runReplay(replay, { maxTicks: TICKS });
  expect(checksum(replayed)).toBe(fingerprint); // record -> replay round trip

  expect(fingerprint).toBe(pin); // drift guard
}

/** Hold a side's whole army still at its spawn zone, so the AI opponent plays uncontested. */
function idleAtSpawn(def: MatchDefinition, side: SideId): MoveOrder {
  const spawn = spawnZonesOf(def.map!).find((z) => z.side === side)!;
  return { owner: side, selection: { kind: 'all' }, path: [{ x: spawn.pos.x, y: spawn.pos.y }] };
}

// Pins are computed from a first green run and frozen; each is a hand-reviewed
// `toBe` literal (never a snapshot) so `vitest -u` cannot rewrite it. Side B/A is a
// live `hard` AI on the point modes, so a deliberate AI-tuning change legitimately
// churns these — re-pin consciously; the determinism and round-trip assertions above
// guard the pipeline via checksum equality independent of the pinned value.
// Reviewed for the authored catalogue and two-leg assault rules at 1,800 ticks.
// Independent recordings and serialized replays must still match every literal.
// Escort and CTF re-pinned for cohesion and contact resistance; replay parity remains asserted.
// Re-pinned for manoeuvre combat (WS3): real acceleration, drawn-route bends, halted dots that close on a nearby foe, flank and envelopment damage. Re-pinned again for the skirmish opening and pace: a human army waits for its first order, at most six dots count on a point, and held points speed respawns. And again for the AI's pincer: medium and hard split a wave that clearly outweighs its opposition into a pinning half and a flanking half.
// Re-pinned: skirmish replacements walk up from their side's rear edge (`Tuning.arrivals`) and the pool is 44.
// Re-pinned for the reinforcements setting: skirmish pools default to 100 (every other field unchanged).
// Re-pinned for the pathing rework: cover-aware formation slots, orders that settle short of unreachable ground, and the progress watchdog (corner skip, re-plan, settle, a holding dot making way for a jammed latecomer of its own order).
const PINS = {
  'linear-cp': "pools=A=100,B=100 scores=A=0,B=0 caps=A=0,B=0 res=none dots=1:A:17.799999999999983:105.59999999999992:7|2:A:15.600000000000009:107.79999999999993:7|3:A:17.80000000000002:107.79999999999993:7|4:A:19.99999999999998:107.79999999999993:7|5:A:22.200000000000017:107.79999999999993:7|6:A:19.99999999999998:105.60000000000007:7|7:A:15.600000000000009:109.99999999999991:7|8:A:17.80000000000002:110.00000000000007:7|9:A:19.99999999999998:110.00000000000007:7|10:A:22.200000000000017:110.00000000000007:7|11:A:22.19999999999998:105.59999999999992:7|12:A:15.600000000000009:112.19999999999993:7|13:A:17.799999999999983:112.20000000000007:7|14:A:20.00000000000002:112.19999999999993:7|15:A:22.19999999999998:112.20000000000007:7|16:A:24.40000000000002:105.59999999999992:7|17:A:15.59999999999999:114.40000000000009:7|18:A:17.80000000000002:114.40000000000008:7|19:A:19.99999999999998:114.39999999999993:7|20:A:22.19999999999998:114.40000000000009:7|21:A:24.399999999999977:107.80000000000007:7|22:A:24.40000000000002:110.00000000000007:7|23:A:24.399999999999977:112.20000000000007:7|24:A:24.40000000000002:114.40000000000009:7|25:B:80.76819151630238:109.66262144842354:7|26:B:80.76819155822477:107.46262148033681:7|27:B:76.36819146926558:103.06262141261752:7|28:B:82.96819604235515:100.86262489303701:7|29:B:78.5681916265807:100.8626215323752:7|30:B:82.96819275313841:105.26262238991437:7|31:B:76.36819140978064:105.26262136530674:7|32:B:85.16821007892963:103.06263556420271:7|33:B:80.76819202213781:103.0626218334869:7|34:B:80.76819156938403:105.26262148883087:7|35:B:76.36819139808311:109.6626213584262:7|36:B:82.96819179645544:107.4626216616897:7|37:B:78.56819141760568:109.66262137328805:7|38:B:85.16819877417625:105.26262697124574:7|39:B:78.56819171574772:105.26262160025274:7|40:B:82.96819259409533:103.06262226885688:7|41:B:76.36819142619774:100.8626213798297:7|42:B:80.76819209579345:100.86262188955587:7|43:B:78.56819153258876:103.06262146082048:7|44:B:85.16819229183996:107.46262203878683:7|45:B:76.36819140361197:107.46262136263465:7|46:B:82.96819177051194:109.66262164194039:7|47:B:78.56819143955232:107.46262138999562:7|48:B:85.16819661913837:109.6626253318753:7 pts=A:-:0|B:-:0|B:-:0|B:-:0|B:-:0 pay= flg=",
  koth: "pools=A=100,B=100 scores=A=0,B=1853 caps=A=0,B=0 res=none dots=1:A:15.59999999999999:87.79999999999993:7|2:A:15.600000000000009:89.99999999999991:7|3:A:15.59999999999999:92.19999999999993:7|4:A:15.59999999999999:94.40000000000008:7|5:A:17.80000000000002:94.39999999999993:7|6:A:17.799999999999983:85.60000000000007:7|7:A:19.99999999999998:85.60000000000007:7|8:A:22.19999999999998:85.60000000000007:7|9:A:24.40000000000002:85.59999999999992:7|10:A:20.00000000000002:94.40000000000008:7|11:A:17.799999999999983:87.80000000000007:7|12:A:20.000000000000018:87.80000000000007:7|13:A:22.200000000000017:87.79999999999993:7|14:A:24.40000000000002:87.80000000000007:7|15:A:22.200000000000017:94.39999999999992:7|16:A:17.799999999999983:89.99999999999993:7|17:A:20.00000000000002:89.99999999999993:7|18:A:22.19999999999998:90.00000000000009:7|19:A:24.399999999999977:89.99999999999991:7|20:A:24.40000000000002:94.40000000000008:7|21:A:17.799999999999983:92.20000000000007:7|22:A:20.00000000000002:92.20000000000007:7|23:A:22.200000000000017:92.19999999999993:7|24:A:24.40000000000002:92.19999999999993:7|25:B:105.59999999999992:90.00000000000009:7|26:B:112.20000000000007:94.39999999999992:7|27:B:107.80000000000007:92.19999999999993:7|28:B:112.19999999999993:89.99999999999991:7|29:B:110.00000000000009:85.60000000000007:7|30:B:109.99999999999991:89.99999999999993:7|31:B:107.80000000000007:94.39999999999992:7|32:B:110.00000000000009:92.19999999999993:7|33:B:107.80000000000007:87.79999999999993:7|34:B:114.40000000000009:89.99999999999993:7|35:B:105.60000000000008:94.39999999999993:7|36:B:112.19999999999993:92.19999999999993:7|37:B:107.79999999999993:90.00000000000007:7|38:B:114.40000000000009:94.39999999999993:7|39:B:110.00000000000009:87.80000000000007:7|40:B:107.80000000000007:85.59999999999992:7|41:B:105.60000000000008:87.80000000000007:7|42:B:112.20000000000007:87.79999999999993:7|43:B:110.00000000000009:94.39999999999993:7|44:B:112.20000000000007:85.60000000000007:7|45:B:105.60000000000008:92.20000000000007:7|46:B:114.39999999999992:92.20000000000007:7|47:B:105.60000000000008:85.60000000000007:7|48:B:114.40000000000009:87.79999999999993:7 pts=B:-:0 pay= flg=",
  // Capture crews stay committed until ownership changes; spare reserves claim other points.
  domination: "pools=A=100,B=100 scores=A=0,B=1670 caps=A=0,B=0 res=none dots=1:A:19.799999999999983:105.59999999999992:7|2:A:17.60000000000002:107.79999999999993:7|3:A:19.80000000000002:107.79999999999993:7|4:A:21.99999999999998:107.79999999999993:7|5:A:24.200000000000017:107.79999999999993:7|6:A:21.99999999999998:105.60000000000007:7|7:A:17.600000000000023:109.99999999999991:7|8:A:19.80000000000002:110.00000000000007:7|9:A:21.99999999999998:110.00000000000007:7|10:A:24.200000000000017:110.00000000000007:7|11:A:24.19999999999998:105.59999999999992:7|12:A:17.600000000000023:112.19999999999993:7|13:A:19.799999999999983:112.20000000000007:7|14:A:22.00000000000002:112.19999999999993:7|15:A:24.19999999999998:112.20000000000007:7|16:A:26.40000000000002:105.59999999999992:7|17:A:17.59999999999998:114.40000000000008:7|18:A:19.80000000000002:114.40000000000008:7|19:A:21.99999999999998:114.39999999999993:7|20:A:24.19999999999998:114.40000000000009:7|21:A:26.399999999999977:107.80000000000007:7|22:A:26.40000000000002:110.00000000000007:7|23:A:26.399999999999977:112.20000000000007:7|24:A:26.40000000000002:114.40000000000009:7|25:B:80.00000020552795:159.99999986881917:7|26:B:75.60000012149207:155.599999849539:7|27:B:84.40000192722596:157.79999801621557:7|28:B:75.6000000000131:162.2000000000054:7|29:B:82.20000017606685:159.9999998103916:7|30:B:77.80000007014475:157.79999991609262:7|31:B:84.40000005087154:162.19999994160202:7|32:B:77.79999999992583:164.4000000000902:7|33:B:82.2000000000286:164.39999999995288:7|34:B:82.20000098253308:157.79999809600557:7|35:B:80.00000019547531:157.79999978990642:7|36:B:82.19999990890926:162.1999998394571:7|37:B:75.60000000020807:159.99999999987827:7|38:B:77.80000063872667:155.599998767383:7|39:B:77.80000004496131:159.99999996931453:7|40:B:79.99999999985343:164.39999999993685:7|41:B:84.40000001936727:164.3999999682463:7|42:B:75.60000007992828:157.7999999050743:7|43:B:79.99999998990488:162.20000001607784:7|44:B:82.20521550596335:155.58952061096977:7|45:B:75.59999999997747:164.39999999999725:7|46:B:80.00000132059075:155.59999743318298:7|47:B:77.80000000042557:162.1999999999875:7|48:B:84.40000019705107:159.9999991381758:7 pts=B:-:0|B:-:0|B:-:0 pay= flg=",
  // Re-pinned attack-defend for production skirmish commitment: attackers press farther before regrouping.
  attackDefend: "pools=A=100,B=100 scores=A=0,B=0 caps=A=0,B=0 res=none dots=1:A:132.43493188448332:103.94109453824683:7|2:A:128.8391596101:108.09275946387653:7|3:A:135.4250835536663:102.1040332661872:7|4:A:121.76610049926013:105.0387945663198:7|5:A:137.78097778432095:100.45117468981869:7|6:A:125.5280566527108:105.81876525895272:7|7:A:136.26319304575563:105.18494096411908:7|8:A:127.35617283049484:105.00759866661531:7|9:A:135.59840026466165:100.11155708874121:7|10:A:125.44745802139875:109.43560621523025:7|11:A:134.63278125546387:103.93893623301064:7|12:A:121.31013281283992:107.25198229863763:7|13:A:138.85129141381552:107.09552517057442:7|14:A:123.30596845120346:107.12298576907948:7|15:A:137.006568012362:103.32822513798332:7|16:A:121.18979342150297:109.46070389749191:7|17:A:132.65922940568743:101.88007331809736:7|18:A:130.72069617654208:107.41465906633832:7|19:A:139.35682833932435:103.01385626656841:7|20:A:130.8898446773531:109.67559267404766:7|21:A:131.52351488896252:99.71999515197733:7|22:A:123.17996895620362:109.26271061205279:7|23:A:139.13287804654232:105.06142275688069:7|24:A:129.2761035457092:111.74826809967547:7|25:B:293.5999999999997:127.79999999999993:7|26:B:293.5999999999997:134.39999999999986:7|27:B:295.7999999999997:134.39999999999986:7|28:B:297.99999999999966:134.39999999999986:7|29:B:300.1999999999997:134.39999999999986:7|30:B:293.59999999999974:130.00000000000014:7|31:B:295.7999999999997:129.99999999999983:7|32:B:297.9999999999997:130.00000000000014:7|33:B:300.1999999999997:130.00000000000014:7|34:B:302.39999999999964:130.00000000000014:7|35:B:293.59999999999974:132.19999999999985:7|36:B:295.7999999999997:132.19999999999985:7|37:B:297.9999999999997:132.20000000000013:7|38:B:300.1999999999997:132.19999999999985:7|39:B:302.39999999999964:132.19999999999985:7|40:B:295.7999999999997:125.60000000000007:7|41:B:297.99999999999966:125.60000000000008:7|42:B:300.1999999999997:125.60000000000007:7|43:B:302.39999999999964:125.60000000000007:7|44:B:302.39999999999964:134.39999999999986:7|45:B:295.7999999999997:127.79999999999993:7|46:B:297.99999999999966:127.79999999999993:7|47:B:300.1999999999997:127.79999999999993:7|48:B:302.39999999999964:127.79999999999993:7 pts=A:-:0|B:-:0|B:-:0 pay= flg=",
  escort: "pools=A=79,B=82 scores=A=0,B=0 caps=A=0,B=0 res=none dots=1:A:146.47755328349464:31.31662041257955:7|2:A:161.22982130609742:29.00171365332497:7|3:A:165.96092960727543:28.542165525782398:7|4:A:170.72795305514825:28.07071068957968:7|5:A:174.34701526327947:27.809771273634414:7|10:A:174.36738997076006:30.005981107285486:7|15:A:174.36646809168323:32.20612329498185:7|20:A:174.37716625730405:34.40419322768125:7|24:A:167.67987753212236:26.83088422156997:7|28:B:28.306966832169085:30.510191811995433:1.5912962962963026|29:B:26.579614870972332:32.73048683714117:5.300000000000006|32:B:30.219235532088558:32.548106749873206:0.4264814814814839|33:B:26.953604544990768:28.938370104635737:4.961296296296312|37:B:28.907209816084602:34.05731938220859:2.1954421810699594|39:B:26.201557738849747:30.759161020928893:6.777381986639672|41:B:24.942460846932214:29.1644505678144:2.585277777777793|45:B:23.440260149089788:33.60047583576657:2.9629421810699688|46:B:24.645214223312067:32.02318904757356:3.4731481481482316|47:B:25.70200637685041:27.12924805573749:0.7931273662551562|48:B:30.783090559316356:30.629420315493025:6.866666666666667|50:A:56.95847188495928:20.238087902017533:1.5333333333333443|51:B:28.90296777123288:28.49117550250493:6.233333333333336|52:A:53.642214788198835:21.06097094787516:1.363626133770238|54:A:51.81168073936644:20.272362779019574:2.392912708451371|55:A:55.547216707846246:21.64807616434325:0.2873013078555028|57:A:50.51810738879209:21.795959581085896:4.993734814017694|60:A:44.8742345607176:22.86567406823759:5.524995428049399|63:A:49.48129213392487:23.505290480306616:5.815450879439402|64:A:47.580458550595644:22.88333253278302:1.6710801372570574|66:A:42.382247820866006:25.1822822176255:3.7788368237567926|69:B:32.42517108155401:24.333079595619147:5.348460671442618|71:B:52.068120353906586:17.43163462441823:7|72:B:56.88967047636864:18.242304067224502:6.800000000000001|73:B:58.230741572719324:16.023155529950728:7|74:A:22.47887475848756:31.578424465836743:3.733333333333345|75:A:19.580368962830978:29.642294526379104:7|76:B:70.81443942040437:8.241163860817323:7|77:B:79.09462342426973:4.870537186631726:7|78:B:84.4164723205654:2.1306945564134274:7|79:A:-1.6113429400155965:29.986573994431907:7 pts= pay=cart:A:0:30:30 flg=",
  ctf: "pools=A=92,B=94 scores=A=0,B=0 caps=A=0,B=0 res=none dots=1:A:24.278711346738653:47.188309930562966:7|2:A:28.237018404981626:47.23444267888642:7|3:A:30.248719625397822:47.21988402336127:7|4:A:32.428110222135594:47.556329860419794:4.591666666666697|6:A:26.087243399990154:50.74184567181494:7|7:A:28.088425437534966:50.7436593470643:7|8:A:30.04721113084472:50.78943885896559:7|11:A:25.362514650192164:52.59538461896908:7|12:A:27.601020396560223:52.67242291990373:7|13:A:29.95846023767237:52.786322042169445:7|16:A:25.620869521097095:54.56519053905116:7|17:A:27.827502333213822:54.64457221155008:7|18:A:30.009664424598856:54.761472457877204:7|19:A:32.200000000000045:54.39999999999996:6.233333333333455|21:A:27.72822414519576:45.32159118473613:7|22:A:29.951263561978507:45.23913863251514:7|25:B:145.87279559236106:47.65196984510512:4.333333333333346|26:B:138.92721059507636:47.27823626761407:7|27:B:143.8766094537145:47.528822851601284:7|28:B:141.9463010276263:46.99456308255225:7|29:B:147.81954412726898:48.10088877363222:7|31:B:139.27466345155324:49.24782417185344:3.1583333333333328|32:B:138.8966109124461:51.214051906429155:7|33:B:142.45155222938322:48.93006347747156:7|34:B:148.7734028260407:49.984240206081054:7|37:B:137.13007238119746:49.07389546003379:6.066666666666774|38:B:140.98178271840254:50.28734432626943:7|39:B:142.8924082796347:50.88145743837029:7|42:B:141.51816558970827:52.3480350091815:7|43:B:144.90167538214862:51.01820278724803:7|44:B:146.86220127255905:50.573569165126365:7|46:B:143.7645357329106:52.68007393961812:7|47:B:146.27641511297065:52.48865925123076:7|48:B:148.34624947213533:51.94044152933588:7|49:B:172.20000000000013:54.39999999999996:7|50:A:32.052820459244835:50.752719843976614:7|51:B:174.40000000000015:47.80000000000004:7|52:A:31.065117417964206:49.01177250129101:7|53:B:174.40000000000015:45.60000000000004:7|54:A:29.13327704026655:49.05192486692149:7|55:A:27.113846408306355:48.9739925003129:7|56:A:25.175661821790953:48.994272093126284:7|57:A:26.284803444404265:47.157047580702425:7|58:B:174.40000000000015:50.00000000000004:7|59:B:174.40000000000094:52.19999999999992:7|60:B:174.4000000000042:54.399999999999324:7|61:A:24.109157919278015:51.00229876317813:7|62:A:23.18306861281363:49.21658244387226:7 pts= pay= flg=flag-A:A:37:137.13007238119746:49.07389546003379:0|flag-B:B:-:170:50:0",
};

// Each case records and replays a full AI-vs-AI match, so it needs more headroom
// than the global test timeout.
describe('per-mode golden determinism (Slice L follow-up)', { timeout: 120_000 }, () => {
  it('linear-cp: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    // The shipped solo linear game, now minted through the same builder as the other
    // modes (a generated map + snapshotted ruleset in the header). AI plays B and
    // presses the linear chain; A idles at its spawn. Guards the map+ruleset-carrying
    // pipeline through the record -> replay round trip (the match stays live at tick 900,
    // so this pins the mid-match state, not a ruleset outcome).
    const def = mustBuild({ modeId: 'linear-cp', seed: SEED, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'hard' });
    assertGolden(def, 'A', idleAtSpawn(def, 'A'), PINS['linear-cp']);
  });

  it('koth: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    const def = mustBuild({ modeId: 'koth', seed: SEED, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'hard' });
    // AI plays B and takes the central hill; A idles at its spawn.
    assertGolden(def, 'A', idleAtSpawn(def, 'A'), PINS.koth);
  });

  it('domination: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    const def = mustBuild({ modeId: 'domination', seed: SEED, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'hard' });
    assertGolden(def, 'A', idleAtSpawn(def, 'A'), PINS.domination);
  });

  it('attack-defend: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    const def = legacyAssault as MatchDefinition;
    // Make the AI the attacker (side A) so it presses the linear chain; the defender B idles.
    assertGolden(def, 'B', idleAtSpawn(def, 'B'), PINS.attackDefend);
  });

  it('escort: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    const def = mustBuild({
      modeId: 'escort',
      seed: SEED,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      map: readAuthoredMap('escort.json'),
    });
    // Preserve the recorded pre-fence setup and checkpoint deployments.
    def.ruleset!.assault = { kind: 'escort', attacker: 'A', setupTicks: 900,
      roundTicks: def.ruleset!.assault!.roundTicks, overtimeTicks: 3600 };
    // The escorting side (A) walks its army along the cart's path, pushing it toward the goal;
    // the AI on side B now plays the escort mode's `deny` objective and converges to contest it.
    const cart = payloadsOf(def.map!)[0]!;
    const push: MoveOrder = { owner: 'A', selection: { kind: 'all' }, path: cart.path.map((p) => ({ x: p.x, y: p.y })) };
    assertGolden(def, 'A', push, PINS.escort);
  });

  it('ctf: deterministic, round-trips through record -> replay, and matches its pinned checksum', () => {
    const def = mustBuild({
      modeId: 'ctf',
      seed: SEED,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      map: readAuthoredMap('ctf.json'),
    });
    // Side A (human) ferries its army toward the enemy flag and back; side B (AI) plays the
    // ctf `return` objective and drives to fetch flag-A. Within the fixed budget neither side
    // has completed a carry, so this golden guards the flag + base-region *definitions*
    // through the record -> replay round trip and the sim's determinism on a CTF map with a
    // live flag brain driving one side; the flag carry/score path itself is exercised
    // end-to-end in `ai/ctf-planning.test.ts` and unit-tested in `core/flag.test.ts`.
    const flags = flagsOf(def.map!);
    const enemyFlag = flags.find((f) => f.side === 'B')!;
    const ownFlag = flags.find((f) => f.side === 'A')!;
    const ferry: MoveOrder = {
      owner: 'A',
      selection: { kind: 'all' },
      path: [
        { x: enemyFlag.home.x, y: enemyFlag.home.y },
        { x: ownFlag.home.x, y: ownFlag.home.y },
      ],
    };
    assertGolden(def, 'A', ferry, PINS.ctf);
  });
});
