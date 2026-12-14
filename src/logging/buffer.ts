/**
 * A tiny FIFO batching buffer for log events. The client accumulates events and
 * flushes periodically (T3 wiring); `takeBatch(max)` drains up to `max` events so
 * a large burst — a full-board snapshot, say — goes out in bounded chunks that
 * stay under sendBeacon's ~64 KiB payload cap.
 */

import type { LogEvent } from './events';

export class LogBuffer {
  private events: LogEvent[] = [];

  push(event: LogEvent): void {
    this.events.push(event);
  }

  get size(): number {
    return this.events.length;
  }

  /** Remove and return up to `maxEvents` buffered events, oldest first. */
  takeBatch(maxEvents = Infinity): LogEvent[] {
    if (maxEvents >= this.events.length) {
      const all = this.events;
      this.events = [];
      return all;
    }
    return this.events.splice(0, maxEvents);
  }
}
