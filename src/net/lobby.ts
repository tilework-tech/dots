/**
 * Room formation and recovery controls share the WebSocket with simulation input,
 * but never pass through LockstepSession. Protocol 3 adds participant credentials,
 * reconnect waiting, replay readiness and explicit departure to the lobby flow.
 * The host may name the room's reinforcements setting when it creates the room; the
 * server echoes it to the host and tells the joiner, and stamps it into the match. The
 * same goes for the room's mode, map (a random map's seed, or the fixed rotation), its fog and
 * its village count.
 */

import { SKIRMISH_MODES } from '../core/skirmish-modes';
import { parseMapSize } from '../core/procedural/size';
import type { MapSize } from '../core/procedural/size';
import type { SkirmishModeId } from '../core/skirmish-modes';
import { parseReinforcementChoice } from '../core/reinforcements';
import type { ReinforcementChoice } from '../core/reinforcements';
import type { MatchFog } from '../core/matchdef';
import { parseVillageCount } from '../core/villages';
import type { VillageCount } from '../core/villages';

/** A room on a random map: the seed both players' map is generated from. Absent ⇒ the fixed maps. */
export interface RoomMap {
  seed: number;
  size?: MapSize;
}

/** The host's mode, map, fog and village choices, as the room carries them. */
export interface RoomSetup {
  /** Control Points for existing rooms and clients that omit the mode. */
  modeId?: SkirmishModeId;
  map?: RoomMap;
  fog?: MatchFog;
  /** Villages on the map (half per side); absent ⇒ the default count. */
  villages?: VillageCount;
}

/** Why a join was refused. */
export type LobbyErrorReason = 'not-found' | 'full' | 'started' | 'resume-denied';

/** A client's request to open a fresh room and become its host. */
export interface CreateRoomMessage extends RoomSetup {
  kind: 'create';
  /** Version 2 supports negotiated timing; version 3 adds credentialed recovery. */
  protocol?: number;
  token?: string;
  /** The host's reinforcements setting for the room; absent keeps the server's tuning. */
  reinforcements?: ReinforcementChoice;
}

/** A client's request to join an existing room by its shared code. */
export interface JoinRoomMessage {
  kind: 'join';
  /** The client can simulate scaled movement and scouting grids. */
  mapSizes?: true;
  protocol?: number;
  token?: string;
  /** The room code, as typed/shared; the server matches it case-insensitively. */
  code: string;
}

/** The host's request to launch the match now that an opponent is present. */
export interface BeginMatchMessage {
  kind: 'begin';
}

/** Room controls a client may send during formation or recovery. */
export type LobbyClientMessage = CreateRoomMessage | JoinRoomMessage | BeginMatchMessage
  | { kind: 'resume'; code: string; token: string; mapSizes?: true }
  | { kind: 'resume-ready'; generation: number }
  | { kind: 'leave' }
  | { kind: 'match-finished' | 'rematch'; matchId: number };
// A `match-finished` frame may also carry the sender's `result` (winner, reason, tick). The
// server reads it from the raw frame for the match recording; rooms work without it.

/** The server's reply to a create: the room exists, here is its shareable code. */
export interface RoomCreatedMessage extends RoomSetup {
  kind: 'created';
  code: string;
  /** The room's reinforcements setting, when the host chose one. */
  reinforcements?: ReinforcementChoice;
}

/** The server's reply to a join: you are in the room, waiting for the host to begin. */
export interface RoomJoinedMessage extends RoomSetup {
  kind: 'joined';
  /** The room's reinforcements setting, when the host chose one, so the joiner sees it before the start. */
  reinforcements?: ReinforcementChoice;
}

/** Sent to the host when an opponent joins their room. */
export interface PeerJoinedMessage {
  kind: 'peer-joined';
}

/** Sent to the host when a waiting opponent leaves before the match begins. */
export interface PeerLeftMessage {
  kind: 'peer-left';
}

/** The server's refusal of a join, with the reason so the client can explain it. */
export interface RoomErrorMessage {
  kind: 'error';
  reason: LobbyErrorReason;
}

/** Room controls the server may send during formation, play or recovery. */
export type LobbyServerMessage =
  | RoomCreatedMessage
  | RoomJoinedMessage
  | PeerJoinedMessage
  | PeerLeftMessage
  | RoomErrorMessage
  | { kind: 'ended'; reason: 'peer-left' | 'history-limit' }
  | { kind: 'waiting'; participantId: string; deadline: number; remainingMs: number }
  | { kind: 'continued'; generation: number }
  | { kind: 'rematch-state'; matchId: number; ready: string[] };

/** The client control kinds the server recognizes. */
const CLIENT_KINDS: ReadonlySet<string> = new Set(['create', 'join', 'begin', 'resume', 'resume-ready', 'leave', 'match-finished', 'rematch']);

/**
 * Parse one inbound control frame from a client, or return `null` when it is not a
 * well-formed lobby message (malformed JSON, a non-lobby `kind`, or a `join` with no
 * string `code`). The server drops a `null` at its boundary rather than throwing, so
 * a stray or hostile frame can never crash the room manager.
 */
export function parseLobbyMessage(raw: string): LobbyClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null; // a malformed frame is dropped, never thrown — this is a system boundary
  }
  if (typeof value !== 'object' || value === null) return null;
  const kind = (value as { kind?: unknown }).kind;
  if (typeof kind !== 'string' || !CLIENT_KINDS.has(kind)) return null;
  const message = value as { protocol?: unknown; mapSizes?: unknown; token?: unknown; code?: unknown; generation?: unknown; matchId?: unknown; reinforcements?: unknown; modeId?: unknown; map?: unknown; fog?: unknown; villages?: unknown };
  if (kind === 'match-finished' || kind === 'rematch') {
    if (!Number.isSafeInteger(message.matchId) || (message.matchId as number) < 1) return null;
    return { kind, matchId: message.matchId as number };
  }
  if (kind === 'resume-ready') {
    if (!Number.isSafeInteger(message.generation) || (message.generation as number) < 0) return null;
    return { kind, generation: message.generation as number };
  }
  if (kind === 'leave' || kind === 'begin') return { kind };
  const token = typeof message.token === 'string' && message.token.length >= 16 && message.token.length <= 128
    ? { token: message.token } : {};
  const version = message.protocol === 2 || message.protocol === 3 ? { protocol: message.protocol } : {};
  const support = message.mapSizes === true ? { mapSizes: true as const } : {};
  if (kind === 'resume') {
    if (typeof message.code !== 'string' || token.token === undefined) return null;
    return { kind, code: message.code, token: token.token, ...support };
  }
  if (kind === 'join') {
    if (typeof message.code !== 'string') return null;
    return { kind, code: message.code, ...version, ...token, ...support };
  }
  const reinforcements = parseReinforcementChoice(message.reinforcements);
  return { kind: 'create', ...version, ...token, ...(reinforcements === null ? {} : { reinforcements }), ...parseRoomSetup(message) };
}

/** A room's mode, map, fog and villages from a create (or created/joined) frame; malformed parts are dropped. */
export function parseRoomSetup(value: { modeId?: unknown; map?: unknown; fog?: unknown; villages?: unknown }): RoomSetup {
  const choice = value.map as { seed?: unknown; size?: unknown } | null;
  const seed = choice?.seed;
  const size = parseMapSize(choice?.size);
  const map = typeof seed === 'number' && Number.isSafeInteger(seed) && Math.abs(seed) <= 0x7fffffff
    ? { seed, ...(size === 'normal' ? {} : { size }) } : undefined;
  const fog = value.fog === 'hidden' || value.fog === 'known' ? value.fog : undefined;
  const villages = parseVillageCount(value.villages);
  const modeId = SKIRMISH_MODES.find(id => id === value.modeId);
  return {
    ...(modeId === undefined ? {} : { modeId }),
    ...(map === undefined ? {} : { map }),
    ...(fog === undefined ? {} : { fog }),
    ...(villages === null ? {} : { villages }),
  };
}
