import type { DisconnectReason } from './socket';

/** Neutral terminal outcomes: a connection failure never awards a fabricated win. */
export function onlineEndNotice(reason: DisconnectReason | 'room-unavailable' | 'history-limit'): { title: string; detail: string } {
  switch (reason) {
    case 'peer-left':
      return { title: 'Match ended', detail: 'A player left or ran out of time to reconnect. Create a new room to play again.' };
    case 'server-restart':
      return { title: 'Server offline', detail: 'The server restarted or shut down. Create a new room when it’s back online.' };
    case 'connection-lost':
      return { title: 'Connection lost', detail: 'Dots lost contact with the server. Check your connection and create a new room.' };
    case 'connection-replaced':
      return { title: 'Match open elsewhere', detail: 'You rejoined on another page. Keep playing there or create a new room.' };
    case 'history-limit':
      return { title: 'Match ended', detail: 'The server ran out of space to record this match. Create a new room to play again.' };
    case 'room-unavailable':
      return { title: 'Room unavailable', detail: 'Check the room code. If the room has expired, create a new room.' };
  }
}
