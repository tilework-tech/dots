import { describe, expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { createRecordingStore } from './recording-store';

const NOW = Date.UTC(2026, 11, 13, 23, 59, 59);

interface Put { Bucket?: string; Key?: string; Body?: unknown; IfNoneMatch?: string }

function fakeS3(failures = 0) {
  const puts: Put[] = [];
  return {
    puts,
    send: async (command: { input: Put }) => {
      await Promise.resolve();
      if (failures-- > 0) throw new Error('AccessDenied');
      puts.push(command.input);
    },
  };
}

describe('recording store', () => {
  it('writes each recording as its own gzip object under the source and UTC day', async () => {
    const s3 = fakeS3();
    const store = createRecordingStore({ bucket: 'test-bucket', send: s3.send, now: () => NOW });
    store.save('online', 'first\n');
    store.save('solo', 'second\n');
    await store.idle();

    expect(s3.puts).toHaveLength(2);
    const online = s3.puts.find(put => put.Key!.includes('/online/'));
    const solo = s3.puts.find(put => put.Key!.includes('/solo/'));
    expect(online!.Bucket).toBe('test-bucket');
    expect(online!.Key).toMatch(/^matches\/online\/2026-12-13\/[0-9a-f-]{36}\.jsonl\.gz$/);
    expect(solo!.Key).toMatch(/^matches\/solo\/2026-12-13\/[0-9a-f-]{36}\.jsonl\.gz$/);
    expect(gunzipSync(online!.Body as Buffer).toString('utf8')).toBe('first\n');
    expect(gunzipSync(solo!.Body as Buffer).toString('utf8')).toBe('second\n');
    // Create-only writes: the server's role cannot overwrite an existing recording.
    expect(online!.IfNoneMatch).toBe('*');
  });

  it('survives a failed write', async () => {
    const errors: unknown[] = [];
    const s3 = fakeS3(1);
    const store = createRecordingStore({ bucket: 'test-bucket', send: s3.send, now: () => NOW, onError: e => errors.push(e) });
    store.save('online', 'lost\n');
    await store.idle();
    store.save('online', 'kept\n');
    await store.idle();
    expect(errors).toHaveLength(1);
    expect(s3.puts.map(put => gunzipSync(put.Body as Buffer).toString('utf8'))).toEqual(['kept\n']);
  });
});
