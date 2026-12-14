import { expect, it } from 'vitest';
import { onlineEndNotice } from './status';

it.each(['peer-left', 'server-restart', 'connection-lost', 'room-unavailable', 'history-limit', 'connection-replaced'] as const)('gives %s a truthful terminal recovery action', reason => {
  const notice = onlineEndNotice(reason);
  expect(notice.title).not.toMatch(/won|victory|defeat|opponent left/i);
  expect(notice.detail).toMatch(/new room/i);
  if (reason === 'server-restart') expect(notice.detail).toMatch(/server.*restart/i);
  if (reason === 'room-unavailable') {
    expect(notice.detail).toMatch(/expired|restart/i);
    expect(notice.detail).toMatch(/code/i);
  }
  if (reason === 'connection-lost') expect(notice.detail).toMatch(/check.*connection/i);
  if (reason === 'connection-replaced') expect(notice.detail).toMatch(/page|tab/i);
});
