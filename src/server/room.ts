/**
 * The rooms server of the net stack: a `RoomManager` keeps a registry of private
 * rooms. One peer **creates** a room and is handed a short shareable code; a second
 * peer **joins** by that code; the host then **begins** the match, at which point the
 * server mints the shared match-start handshake and relays turns between the two
 * peers. Resumable rooms retain immutable input history, while each client's
 * `LockstepSession` owns its tick counter, and bit-identical
 * simulations fall out of the shared handshake (Bettner & Terrano, "1500 Archers on
 * a 28.8"; Gaffer, "Deterministic Lockstep").
 *
 * Like `SocketTransport` (which declares a DOM-free `WebSocketLike` instead of
 * importing the browser `WebSocket`), this layer depends only on a self-declared,
 * DOM-**and**-Node-free `Connection` port — the members the manager actually uses.
 * A real `ws` socket satisfies it structurally through a tiny adapter at the I/O
 * boundary (`src/server/host.ts`, used by both the standalone server and the Vite
 * dev plugin), so all room/handshake/relay logic here stays pure and unit-testable
 * with no `ws` and no real socket (Cockburn, Ports & Adapters).
 */

import type { ParticipantId } from '../core/matchdef';
import { authoredFiveCp } from '../core/authored-5cp';
import { linearCpMatchDefinition, SKIRMISH_TUNING, withReinforcements } from '../core/index';
import type { MatchDefinition, ReinforcementChoice, Tuning } from '../core/index';
import { ONLINE_INPUT_DELAY, parseLobbyMessage, parseRoomSetup } from '../net/index';
import type { LobbyServerMessage, RoomSetup, StartMessage } from '../net/index';
import { proceduralMap } from '../core/procedural/generate';
import { buildMatchDefinition, withVillages } from '../app/setup';
import { DEFAULT_VILLAGE_COUNT } from '../core/villages';
import type { TurnCommand } from '../net/command';
import { parseResultReport, recordingText } from '../logging/recording';
import type { ResultReport } from '../logging/recording';
import type { RecordingEnd } from '../logging/events';

/**
 * The subset of a peer connection the room manager uses (a real `ws` socket
 * satisfies it via a boundary adapter). Text frames carry lobby controls and
 * committed input; the manager validates and retains input in resumable rooms.
 */
export interface Connection {
  /** Send one text frame to this peer. */
  send(data: string): void;
  /** Close this peer's connection (used to tear a room down). */
  close(code?: number, reason?: string): void;
  /** Subscribe to text frames arriving from this peer. */
  onMessage(listener: (data: string) => void): void;
  /** Subscribe to this peer disconnecting (fires at most once). */
  onClose(listener: () => void): void;
}

/** Mints the shared map seed for a room; injectable so tests can pin it. */
export type SeedSource = () => number;

/** Mints a candidate room code; injectable so tests can pin it and force collisions. */
export type CodeSource = () => string;

/**
 * Schedules `callback` after `ms` and returns a function that cancels it if it has
 * not yet fired. Injected (rather than calling a global timer) so the idle reaper
 * stays deterministic under test and the pure layer names no host timer API; the
 * Node boundary supplies the real scheduler.
 */
export type TimerScheduler = (callback: () => void, ms: number) => () => void;

/**
 * Default seed source: a random signed-32-bit integer, the value the mulberry32
 * layout PRNG consumes (it coerces its seed with `seed | 0`). Spanning the full
 * 32-bit range gives every match a different map.
 */
const randomSeed: SeedSource = () => (Math.random() * 0x1_0000_0000) | 0;

/**
 * The room-code alphabet: uppercase letters and digits chosen to avoid both
 * visually ambiguous characters (no `O`/`0`, `I`/`1`) and, being vowel-free,
 * accidental words — Google's Open Location Code alphabet. Codes are read aloud and
 * typed into a link, so legibility matters more than raw entropy.
 */
const CODE_ALPHABET = '23456789CFGHJMPQRVWX';
/** Room code length: four characters, the Jackbox/netgames sweet spot. */
const CODE_LENGTH = 4;

/** Default code source: `CODE_LENGTH` characters drawn uniformly from the alphabet. */
const randomCode: CodeSource = () => {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
};

/** How long a room may sit created-but-never-begun before it is reaped (5 minutes). */
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;
/** Bound on code-mint retries before giving up (collisions are astronomically rare). */
const MAX_CODE_ATTEMPTS = 100;

export interface RoomManagerOptions {
  /** Shared sim tuning stamped into every start message. Defaults to {@link SKIRMISH_TUNING}, the pace every skirmish plays at. */
  tuning?: Tuning;
  /** Mints each room's shared map seed. Defaults to a random 32-bit seed. */
  nextSeed?: SeedSource;
  /** Mints each room's shareable code. Defaults to a random 4-character code. */
  nextCode?: CodeSource;
  /** How long an un-begun room lives before being reaped. Defaults to five minutes. */
  idleTimeoutMs?: number;
  /**
   * Schedules the idle reaper. When omitted the reaper is disabled (rooms are only
   * cleaned up on disconnect) — the Node boundary supplies a real scheduler in
   * production; unit tests supply a controllable one.
   */
  setTimer?: TimerScheduler;
  /** Wall clock used to share the reconnect deadline with clients. */
  now?: () => number;
  /** Maximum time for reconnect and replay, together. Defaults to 60 seconds. */
  reconnectTimeoutMs?: number;
  /** Maximum retained input history per match. Defaults to 16 MiB per leg. */
  maxHistoryBytes?: number;
  /**
   * Receives one replay-log text per match that had orders, when both seats have
   * finished it or when it is cut short. Omitted: matches are not recorded.
   */
  onRecording?: (text: string) => void;
  /** The commit this server runs, stamped into each recording. */
  build?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function point(value: unknown): boolean {
  return record(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
}

function validOrder(value: unknown, player: ParticipantId): boolean {
  if (!record(value) || value.owner !== player || !Array.isArray(value.path) ||
    value.path.length === 0 || !value.path.every(point) || !record(value.selection)) return false;
  const selection = value.selection;
  if (selection.kind === 'all') return true;
  if (selection.kind === 'ids') return Array.isArray(selection.ids) && selection.ids.every(id => Number.isSafeInteger(id));
  return selection.kind === 'radius' && point(selection.center) &&
    typeof selection.radius === 'number' && Number.isFinite(selection.radius) && selection.radius >= 0;
}

type EndReason = 'peer-left' | 'history-limit';

/** The lifecycle of a room: open for a joiner, full and awaiting begin, or in play. */
type RoomPhase = 'waiting' | 'ready' | 'started';

/** One private room: its code, the two peers, its phase, and its idle-reaper cancel. */
interface Room {
  code: string;
  host: Connection | null;
  guest: Connection | null;
  phase: RoomPhase;
  cancelReap: (() => void) | null;
  hostToken: string | null;
  guestToken: string | null;
  def: MatchDefinition | null;
  inputDelay: number | undefined;
  resumable: boolean;
  turns: TurnCommand[];
  accepted: Map<string, string>;
  nextExpected: Record<string, number>;
  historyBytes: number;
  deadline: number | null;
  cancelReconnect: (() => void) | null;
  recovering: boolean;
  generation: number;
  ready: Set<Connection>;
  matchId: number;
  finished: Set<ParticipantId>;
  rematch: Set<ParticipantId>;
  /** Each seat's own account of the current match's result. */
  reports: Map<ParticipantId, ResultReport>;
  /** Whether the current match has been handed to the recorder. */
  recorded: boolean;
  /** The host's reinforcements setting, applied over the manager's tuning; `null` keeps that tuning's pools. */
  reinforcements: ReinforcementChoice | null;
  /** The host's mode, map, fog and village settings, retained across rematches. */
  setup: RoomSetup;
}

/**
 * A registry of private rooms. `connect` admits a peer and listens for its control
 * frames; `create` opens a room, `join` fills it, `begin` starts the match and hands
 * the channel to accepted-input relay or legacy forwarding. Rooms are keyed by
 * code, with no cross-talk.
 */
export class RoomManager {
  private readonly tuning: Tuning;
  private readonly nextSeed: SeedSource;
  private readonly nextCode: CodeSource;
  private readonly idleTimeoutMs: number;
  private readonly setTimer: TimerScheduler | null;
  private readonly now: () => number;
  private readonly reconnectTimeoutMs: number;
  private readonly maxHistoryBytes?: number;
  private readonly onRecording: ((text: string) => void) | null;
  private readonly build: string;
  private readonly tokens = new Map<Connection, string>();
  /** Live rooms keyed by their (uppercase) code. */
  private readonly rooms = new Map<string, Room>();
  /** Which room each connection belongs to, so an inbound frame can be routed. */
  private readonly membership = new Map<Connection, string>();
  private readonly timingPeers = new Set<Connection>();
  /** Recent terminal rooms, bounded in count and lifetime so reloads get a truthful answer. */
  private readonly ended = new Map<string, { cancel: (() => void) | null; reason: EndReason }>();

  constructor(options: RoomManagerOptions = {}) {
    this.tuning = options.tuning ?? SKIRMISH_TUNING;
    this.nextSeed = options.nextSeed ?? randomSeed;
    this.nextCode = options.nextCode ?? randomCode;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.setTimer = options.setTimer ?? null;
    this.now = options.now ?? Date.now;
    this.reconnectTimeoutMs = options.reconnectTimeoutMs ?? 60_000;
    this.maxHistoryBytes = options.maxHistoryBytes;
    this.onRecording = options.onRecording ?? null;
    this.build = options.build ?? 'dev';
  }

  /** Record every match still in play; call before the process exits. */
  shutdown(): void {
    for (const room of this.rooms.values()) this.record(room, 'shutdown');
  }

  /**
   * Hand the room's current match to the recorder, once. Legacy rooms keep no
   * input history, so they are never recorded.
   */
  private record(room: Room, end: RecordingEnd): void {
    if (this.onRecording === null || room.recorded || room.phase !== 'started' || !room.resumable) return;
    room.recorded = true;
    const def = room.def!;
    const [first, second] = def.participants.map(p => room.reports.get(p.id));
    const text = recordingText({
      mode: 'online', def, turns: room.turns, build: this.build, now: this.now(), end,
      ticks: Math.min(...Object.values(room.nextExpected)),
      result: first ?? second,
      desync: first !== undefined && second !== undefined &&
        (first.winner !== second.winner || first.reason !== second.reason),
    });
    if (text !== null) this.onRecording(text);
  }

  /**
   * Admit a peer: wire its message and close handlers. The peer sends nothing yet;
   * its first control frame (`create` or `join`) decides which room it belongs to.
   */
  connect(conn: Connection): void {
    conn.onMessage((data) => this.handleFrame(conn, data));
    conn.onClose(() => this.handleClose(conn));
  }

  /**
   * Route lobby controls before begin, and accepted turns after begin. Legacy
   * matches keep their opaque peer relay; resumable matches validate committed
   * inputs and acknowledge each accepted turn to both seats.
   */
  private handleFrame(conn: Connection, data: string): void {
    const code = this.membership.get(conn);
    if (code !== undefined) {
      const room = this.rooms.get(code);
      if (room === undefined) return;
      if (room.phase === 'started') {
        if (room.resumable) this.handleMatchFrame(room, conn, data);
        else { const peer = conn === room.host ? room.guest : room.host; peer?.send(data); }
        return;
      }
      const message = parseLobbyMessage(data);
      if (message === null) return;
      if (message.kind === 'begin' && conn === room.host && room.phase === 'ready') {
        this.begin(room);
      }
      return;
    }

    const message = parseLobbyMessage(data);
    if (message === null) return;
    if ((message.kind === 'create' || message.kind === 'join') && (message.protocol ?? 0) >= 2) this.timingPeers.add(conn);
    if ((message.kind === 'create' || message.kind === 'join') && message.protocol === 3 && message.token !== undefined) {
      this.tokens.set(conn, message.token);
    }
    if (message.kind === 'resume') this.resume(conn, message.code, message.token, message.mapSizes);
    if (message.kind === 'create') this.create(conn, message.reinforcements ?? null, parseRoomSetup(message));
    else if (message.kind === 'join') this.join(conn, message.code, message.mapSizes);
    // A stray `begin` from a peer that is not in a room is ignored.
  }

  /** Open a fresh room for `conn` with the host's settings, hand back its code, and arm the idle reaper. */
  private create(conn: Connection, reinforcements: ReinforcementChoice | null, setup: RoomSetup): void {
    const code = this.mintCode();
    if (code === null) {
      // The code space is saturated (astronomically unlikely). Refuse this one
      // connection rather than throwing, which — inside the socket message handler —
      // would take the whole server (every live room) down.
      conn.close();
      return;
    }
    const room: Room = {
      code, host: conn, guest: null, phase: 'waiting', cancelReap: null,
      hostToken: this.tokens.get(conn) ?? null, guestToken: null,
      def: null, inputDelay: undefined, resumable: false, turns: [], accepted: new Map(),
      nextExpected: {}, historyBytes: 0, deadline: null, cancelReconnect: null,
      recovering: false, generation: 0, ready: new Set(),
      matchId: 0, finished: new Set(), rematch: new Set(), reports: new Map(), recorded: false, reinforcements, setup,
    };
    this.rooms.set(code, room);
    this.membership.set(conn, code);
    this.armReaper(room);
    this.sendLobby(conn, { kind: 'created', code, ...(reinforcements === null ? {} : { reinforcements }), ...setup });
  }

  /**
   * Admit `conn` to an existing room, or reject with a reason: the code is unknown
   * (`not-found`), the match has already begun (`started`), or the room already
   * holds two players (`full`). A successful join tells the joiner and the host.
   */
  private join(conn: Connection, rawCode: string, mapSizes = false): void {
    const code = rawCode.toUpperCase();
    const ended = this.ended.get(code);
    if (ended !== undefined) return this.sendLobby(conn, { kind: 'ended', reason: ended.reason });
    const room = this.rooms.get(code);
    // Older tabs can only simulate Normal. To them an expanded room is unavailable.
    if (room === undefined || (room.setup.map?.size && !mapSizes)) return this.sendLobby(conn, { kind: 'error', reason: 'not-found' });
    if (room.phase === 'started') return this.sendLobby(conn, { kind: 'error', reason: 'started' });
    if (room.guest !== null) return this.sendLobby(conn, { kind: 'error', reason: 'full' });

    room.guest = conn;
    room.guestToken = this.tokens.get(conn) ?? null;
    room.phase = 'ready';
    this.membership.set(conn, code);
    this.sendLobby(conn, { kind: 'joined', ...(room.reinforcements === null ? {} : { reinforcements: room.reinforcements }), ...room.setup });
    if (room.host !== null) this.sendLobby(room.host, { kind: 'peer-joined' });
  }

  /**
   * Start the match for a ready room: cancel the idle reaper, mint the shared match
   * definition (a fresh seed + the room's tuning at the host's reinforcements), send each peer its own `start`
   * carrying that definition and the participant id it controls (host = the first
   * participant, guest = the second), and flip to `started` for input acceptance or legacy forwarding.
   */
  private begin(room: Room): void {
    if (room.guest === null || room.host === null) return;
    this.disarmReaper(room);
    room.phase = 'started';
    room.matchId += 1;
    room.turns = []; room.accepted.clear(); room.nextExpected = {}; room.historyBytes = 0;
    room.finished.clear(); room.rematch.clear(); room.ready.clear();
    room.reports.clear(); room.recorded = false;
    room.recovering = false;
    room.cancelReconnect?.(); room.cancelReconnect = null; room.deadline = null;
    const tuning = room.reinforcements === null ? this.tuning : withReinforcements(this.tuning, room.reinforcements);
    const def = this.roomDefinition(room, tuning);
    const inputDelay = this.timingPeers.has(room.host) && this.timingPeers.has(room.guest)
      ? ONLINE_INPUT_DELAY : undefined;
    room.def = def;
    room.inputDelay = inputDelay;
    room.resumable = room.hostToken !== null && room.guestToken !== null && room.hostToken !== room.guestToken;
    for (const participant of def.participants) room.nextExpected[participant.id] = inputDelay ?? 2;
    this.sendStart(room, room.host, def.participants[0]!.id);
    this.sendStart(room, room.guest, def.participants[1]!.id);
  }

  /**
   * The room's match: the selected mode’s fixed maps from a fresh seed, or the random map from
   * the host's seed (every rematch replays that map), with the host's villages and fog.
   */
  private roomDefinition(room: Room, tuning: Tuning): MatchDefinition {
    const random = room.setup.map;
    const fog = room.setup.fog === undefined ? {} : { fog: room.setup.fog };
    const villages = room.setup.villages ?? DEFAULT_VILLAGE_COUNT;
    const seed = random?.seed ?? this.nextSeed();
    if (room.setup.modeId && room.setup.modeId !== 'linear-cp') {
      const built = buildMatchDefinition({
        modeId: room.setup.modeId, seed, layout: { sides: 2, perSide: 1 }, humanCount: 2, aiTier: 'medium', tuning, ...fog,
        map: random ? proceduralMap(room.setup.modeId, seed, random.size) : undefined,
      });
      if (!built.ok) throw new Error(built.reason);
      return withVillages(built.def, 'extra', villages);
    }
    const def = linearCpMatchDefinition({ seed, tuning });
    def.map = random === undefined ? authoredFiveCp(def.seed)! : proceduralMap('linear-cp', random.seed, random.size);
    return { ...withVillages(def, 'extra', villages), ...fog };
  }

  /**
   * A resumable running room retains its seats and history during the grace
   * window. Legacy matches end immediately. Before begin, host departure destroys
   * the room and guest departure reopens the waiting seat.
   */
  private handleClose(conn: Connection): void {
    this.timingPeers.delete(conn);
    this.tokens.delete(conn);
    const code = this.membership.get(conn);
    if (code === undefined) return;
    this.membership.delete(conn);
    const room = this.rooms.get(code);
    if (room === undefined) return;

    if (room.phase === 'started') {
      if (!room.resumable) { this.endRoom(room); return; }
      if (conn === room.host) room.host = null;
      else if (conn === room.guest) room.guest = null;
      else return;
      room.recovering = false;
      room.ready.clear();
      room.rematch.clear(); this.sendRematchState(room);
      this.armReconnect(room);
      this.sendWaiting(room);
      return;
    }

    if (conn === room.host) {
      const guest = room.guest;
      this.destroyRoom(room);
      guest?.close();
      return;
    }

    // A waiting guest left: reopen the slot, keep the room and its code alive.
    room.guest = null;
    room.phase = 'waiting';
    if (room.host !== null) this.sendLobby(room.host, { kind: 'peer-left' });
  }

  /** Authenticate the seat before replacing its old socket or exposing input history. */
  private resume(conn: Connection, rawCode: string, token: string, mapSizes = false): void {
    const code = rawCode.toUpperCase();
    const ended = this.ended.get(code);
    if (ended !== undefined) return this.sendLobby(conn, { kind: 'ended', reason: ended.reason });
    const room = this.rooms.get(code);
    if (room === undefined || !room.resumable || room.phase !== 'started' || (room.setup.map?.size && !mapSizes) ||
      (token !== room.hostToken && token !== room.guestToken)) {
      this.sendLobby(conn, { kind: 'error', reason: 'resume-denied' }); return;
    }
    if (room.deadline !== null && this.now() >= room.deadline) {
      this.endRoom(room); this.sendLobby(conn, { kind: 'ended', reason: 'peer-left' }); return;
    }
    const old = token === room.hostToken ? room.host : room.guest;
    if (old !== null) {
      this.membership.delete(old); this.timingPeers.delete(old); this.tokens.delete(old);
    }
    if (token === room.hostToken) room.host = conn; else room.guest = conn;
    this.membership.set(conn, code);
    this.timingPeers.add(conn);
    old?.close(4002, 'connection replaced');
    room.rematch.clear(); this.sendRematchState(room);
    this.armReconnect(room);
    if (room.host === null || room.guest === null) { this.sendWaiting(room); return; }
    room.recovering = true;
    room.generation += 1;
    room.ready.clear();
    this.sendStart(room, room.host, room.def!.participants[0]!.id, true);
    this.sendStart(room, room.guest, room.def!.participants[1]!.id, true);
  }

  private handleMatchFrame(room: Room, conn: Connection, data: string): void {
    let value: unknown;
    try { value = JSON.parse(data); } catch { return; }
    if (typeof value !== 'object' || value === null) return;
    const message = value as Record<string, unknown>;
    if (message.kind === 'leave') { this.endRoom(room); return; }
    if (message.kind === 'resume-ready') {
      if (!room.recovering || message.generation !== room.generation) return;
      if (room.deadline !== null && this.now() >= room.deadline) { this.endRoom(room); return; }
      room.ready.add(conn);
      if (room.host !== null && room.guest !== null && room.ready.has(room.host) && room.ready.has(room.guest)) {
        room.recovering = false;
        room.cancelReconnect?.(); room.cancelReconnect = null; room.deadline = null;
        this.broadcast(room, JSON.stringify({ kind: 'continued', generation: room.generation }));
      }
      return;
    }
    if (room.recovering) return;
    if (message.kind === 'match-finished' || message.kind === 'rematch') {
      if (message.matchId !== room.matchId || room.deadline !== null || room.host === null || room.guest === null) return;
      const player = room.def!.participants[conn === room.host ? 0 : 1]!.id;
      if (message.kind === 'match-finished') {
        room.finished.add(player);
        const report = parseResultReport(message.result, room.def!);
        if (report !== null && !room.reports.has(player)) room.reports.set(player, report);
        if (room.finished.size === 2) this.record(room, 'finished');
      }
      else if (room.finished.has(player)) room.rematch.add(player);
      this.sendRematchState(room);
      if (room.finished.size === 2 && room.rematch.size === 2) this.begin(room);
      return;
    }
    if (message.kind !== 'turn') {
      // Timing probes carry no simulation state and still use the peer relay.
      if (message.kind === 'net-ping' || message.kind === 'net-pong') {
        const peer = conn === room.host ? room.guest : room.host; peer?.send(data);
      }
      return;
    }
    const candidate = message.command;
    if (typeof candidate !== 'object' || candidate === null) return;
    const command = candidate as TurnCommand;
    const player = room.def!.participants[conn === room.host ? 0 : 1]!.id;
    if (command.player !== player || !Number.isSafeInteger(command.tick) || command.tick < 0 || !Array.isArray(command.orders) || !command.orders.every(order => validOrder(order, player))) return;
    const frame = JSON.stringify({ kind: 'turn', command: { tick: command.tick, player, orders: command.orders } });
    const key = `${player}:${command.tick}`;
    const accepted = room.accepted.get(key);
    if (accepted !== undefined) { if (accepted === frame) this.broadcast(room, frame); return; }
    if (command.tick !== room.nextExpected[player]) return;
    // Both assault legs share one replay history, including setup and overtime turns.
    const legs = room.def!.ruleset?.assault ? 2 : 1;
    const limit = this.maxHistoryBytes ?? legs * 16 * 1024 * 1024;
    if (room.historyBytes + frame.length * 2 > limit) { this.endRoom(room, 'history-limit'); return; }
    room.historyBytes += frame.length * 2;
    room.accepted.set(key, frame);
    room.turns.push(command);
    room.nextExpected[player] = command.tick + 1;
    this.broadcast(room, frame);
  }

  /** A single deadline covers the outage, reconnect retries, and replay readiness. */
  private armReconnect(room: Room): void {
    if (room.deadline !== null) return;
    room.deadline = this.now() + this.reconnectTimeoutMs;
    room.cancelReconnect = this.setTimer?.(() => this.endRoom(room), this.reconnectTimeoutMs) ?? null;
  }

  private sendWaiting(room: Room): void {
    const missing = room.host === null ? 0 : 1;
    this.broadcast(room, JSON.stringify({ kind: 'waiting', participantId: room.def!.participants[missing]!.id, deadline: room.deadline, remainingMs: Math.max(0, room.deadline! - this.now()) }));
  }

  private sendRematchState(room: Room): void {
    this.broadcast(room, JSON.stringify({ kind: 'rematch-state', matchId: room.matchId, ready: [...room.rematch] }));
  }

  private broadcast(room: Room, data: string): void {
    room.host?.send(data); room.guest?.send(data);
  }

  private endRoom(room: Room, reason: EndReason = 'peer-left'): void {
    if (!this.rooms.has(room.code)) return;
    this.record(room, reason === 'history-limit' ? 'history-limit' : 'ended');
    const peers = [room.host, room.guest];
    this.destroyRoom(room);
    this.rememberEnded(room.code, reason);
    for (const peer of peers) if (peer !== null) {
      this.sendLobby(peer, { kind: 'ended', reason });
      peer.close(4001, 'match ended');
    }
  }

  /** Send the original definition; recovery replays a frozen common input prefix. */
  private sendStart(room: Room, conn: Connection, participantId: ParticipantId, resume = false): void {
    const message: StartMessage = {
      kind: 'start', def: room.def!, participantId, inputDelay: room.inputDelay, matchId: room.matchId,
      ...(room.resumable ? { confirmation: true } : {}),
      ...(resume ? { resume: {
        turns: room.turns,
        tick: Math.min(...Object.values(room.nextExpected)), generation: room.generation,
      } } : {}),
    };
    conn.send(JSON.stringify(message));
  }

  /** Serialize and send one lobby control frame to a peer. */
  private sendLobby(conn: Connection, message: LobbyServerMessage): void {
    conn.send(JSON.stringify(message));
  }

  /** A fresh code not currently in use, or `null` if none was free within the retry bound. */
  private mintCode(): string | null {
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const code = this.nextCode().toUpperCase();
      if (!this.rooms.has(code) && !this.ended.has(code)) return code;
    }
    return null;
  }

  /** Arm the idle reaper for a room, if a scheduler was supplied. */
  private armReaper(room: Room): void {
    if (this.setTimer === null || this.idleTimeoutMs <= 0) return;
    room.cancelReap = this.setTimer(() => this.reap(room), this.idleTimeoutMs);
  }

  /** Cancel a room's pending idle reaper, if any. */
  private disarmReaper(room: Room): void {
    room.cancelReap?.();
    room.cancelReap = null;
  }

  /** Reap an un-begun room after its idle window: drop it and close both peers. */
  private reap(room: Room): void {
    const { host, guest } = room;
    this.destroyRoom(room);
    host?.close();
    guest?.close();
  }

  /** Remove a room from the registry and forget both peers' membership. */
  private destroyRoom(room: Room): void {
    this.disarmReaper(room);
    room.cancelReconnect?.(); room.cancelReconnect = null;
    this.rooms.delete(room.code);
    if (room.host !== null) { this.membership.delete(room.host); this.tokens.delete(room.host); this.timingPeers.delete(room.host); }
    if (room.guest !== null) { this.membership.delete(room.guest); this.tokens.delete(room.guest); this.timingPeers.delete(room.guest); }
  }

  private rememberEnded(code: string, reason: EndReason): void {
    if (this.ended.size >= 1000) {
      const oldest = this.ended.keys().next().value!;
      this.ended.get(oldest)?.cancel?.();
      this.ended.delete(oldest);
    }
    const cancel = this.setTimer?.(() => this.ended.delete(code), 5 * 60_000) ?? null;
    this.ended.set(code, { cancel, reason });
  }
}
