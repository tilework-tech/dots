import { beforeEach } from 'vitest';

/**
 * Vitest's worker times out any report to the main process that is not answered
 * within 60 s, and the answer can only be read when the worker returns to the event
 * loop. The runner reports each test's start just before its `beforeEach`, and a
 * synchronous simulation test never returns to the loop until it ends, so a playthrough
 * that outlasts 60 s on a loaded machine trips "Timeout calling onTaskUpdate" unless the
 * reply has landed first. A single macrotask is too short for a busy main process to
 * answer, so each test waits a short real delay first. The timer is captured here so a
 * test's fake timers cannot stall the wait.
 */
const REPLY_WAIT_MS = 25;
const realSetTimeout = globalThis.setTimeout;

beforeEach(() => new Promise<void>((resolve) => realSetTimeout(() => resolve(), REPLY_WAIT_MS)));
