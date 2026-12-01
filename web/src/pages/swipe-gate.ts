/**
 * Swipe key protection (brief 01, SPEC "Swipe"). Pure: every call takes `now`, so it's tested without a clock.
 *
 * - A held key's repeat events are ignored.
 * - Keyboard swipes are at least `minIntervalMs` apart; one inside the window is dropped, not queued.
 * - After `burstCount` Interested swipes (any input) inside `burstWindowMs`, it asks for the "Slow down" banner and
 *   pauses key-swiping for `pauseMs`.
 * - Undo (Z or Backspace) is never held back, except a held key's repeats.
 * - After `burstCount` dropped keys inside `burstWindowMs` (a held key), it asks for the banner too, so you know why
 *   nothing moves. That doesn't pause anything: dropped keys already do nothing.
 */
export type SwipeGateOptions = { minIntervalMs: number; burstCount: number; burstWindowMs: number; pauseMs: number };

export const SWIPE_GATE_DEFAULTS: SwipeGateOptions = { minIntervalMs: 350, burstCount: 5, burstWindowMs: 10_000, pauseMs: 3_000 };

export type KeyVerdict = 'ok' | 'repeat' | 'too-soon' | 'paused';

export type SwipeGate = {
  /** May a keydown swipe go ahead at `now`? A refused key is counted as dropped. */
  checkKey(e: { repeat: boolean }, now: number): KeyVerdict;
  /** Undo by key: never held back by the interval or the pause (it is how you stop a swipe); only repeats are ignored. */
  checkUndo(e: { repeat: boolean }): 'ok' | 'repeat';
  /** True once `burstCount` keys were dropped inside the window (then the count starts again). */
  heldTooLong(now: number): boolean;
  /** A swipe happened (keyboard, button or drag). True when the "Slow down" banner should show. */
  record(decision: 'interested' | 'skipped', now: number, fromKey: boolean): boolean;
  /** Key-swiping is paused until this time (0 when it isn't). */
  pausedUntil(): number;
};

export function makeSwipeGate(opts: SwipeGateOptions = SWIPE_GATE_DEFAULTS): SwipeGate {
  let lastKey = Number.NEGATIVE_INFINITY;
  let paused = 0;
  let interested: number[] = [];
  let dropped: number[] = [];
  const inWindow = (list: number[], now: number) => list.filter((t) => now - t < opts.burstWindowMs);
  return {
    checkKey(e, now) {
      const verdict: KeyVerdict = e.repeat ? 'repeat' : now < paused ? 'paused' : now - lastKey < opts.minIntervalMs ? 'too-soon' : 'ok';
      if (verdict !== 'ok') dropped = [...inWindow(dropped, now), now];
      return verdict;
    },
    checkUndo: (e) => (e.repeat ? 'repeat' : 'ok'),
    heldTooLong(now) {
      dropped = inWindow(dropped, now);
      if (dropped.length < opts.burstCount) return false;
      dropped = [];
      return true;
    },
    record(decision, now, fromKey) {
      if (fromKey) lastKey = now;
      if (decision !== 'interested') return false;
      interested = [...inWindow(interested, now), now];
      if (interested.length < opts.burstCount) return false;
      interested = [];
      paused = now + opts.pauseMs;
      return true;
    },
    pausedUntil: () => paused,
  };
}
