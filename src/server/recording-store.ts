/**
 * Where match recordings are kept: one gzip object per match in a private S3
 * bucket. This is a Node I/O boundary like `host.ts`. A write is fire-and-forget,
 * and a failed write is reported and dropped, so storage trouble never reaches a
 * match.
 */

import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const gzipAsync = promisify(gzip);

/** Which kind of match a recording holds; the first level of the bucket layout. */
export type RecordingSource = 'online' | 'solo';

export interface RecordingStoreOptions {
  bucket: string;
  /** Sends one put; defaults to a real S3 client using the host's credentials. */
  send?: (command: PutObjectCommand) => Promise<unknown>;
  now?: () => number;
  onError?: (error: unknown) => void;
}

export interface RecordingStore {
  /** Store one recording. Returns at once; the write finishes in the background. */
  save(source: RecordingSource, text: string): void;
  /** Resolves when every write started so far has finished. */
  idle(): Promise<void>;
}

/**
 * Objects are named `matches/<source>/<UTC day>/<random id>.jsonl.gz`. The name is
 * random so nothing links a recording to a room or a log line, and each write is
 * create-only.
 */
export function createRecordingStore(options: RecordingStoreOptions): RecordingStore {
  const now = options.now ?? Date.now;
  const onError = options.onError ?? (error => console.error('recording not stored:', error));
  let send = options.send;
  const pending = new Set<Promise<void>>();
  return {
    save(source, text) {
      const day = new Date(now()).toISOString().slice(0, 10);
      const put = async (): Promise<void> => {
        if (send === undefined) {
          const client = new S3Client({});
          send = command => client.send(command);
        }
        await send(new PutObjectCommand({
          Bucket: options.bucket,
          Key: `matches/${source}/${day}/${randomUUID()}.jsonl.gz`,
          Body: await gzipAsync(text),
          ContentType: 'application/gzip',
          IfNoneMatch: '*',
        }));
      };
      const write = put().catch(onError).finally(() => pending.delete(write));
      pending.add(write);
    },
    async idle() {
      await Promise.all(pending);
    },
  };
}
