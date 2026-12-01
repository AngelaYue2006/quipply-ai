import { describe, expect, it } from 'vitest';
import { makeSwipeGate } from '../web/src/pages/swipe-gate';

/** Swipe key protection (brief 01): a held arrow key can't swipe through the deck. No clock: `now` is passed in. */
describe('swipe gate', () => {
  it('ignores key-repeat events', () => {
    const g = makeSwipeGate();
    expect(g.checkKey({ repeat: false }, 1000)).toBe('ok');
    g.record('interested', 1000, true);
    for (let t = 1033; t < 4000; t += 33) expect(g.checkKey({ repeat: true }, t)).toBe('repeat');
  });

  it('keeps keyboard swipes at least 350 ms apart, dropping the ones in between', () => {
    const g = makeSwipeGate();
    g.record('skipped', 1000, true);
    expect(g.checkKey({ repeat: false }, 1200)).toBe('too-soon');
    expect(g.checkKey({ repeat: false }, 1349)).toBe('too-soon');
    expect(g.checkKey({ repeat: false }, 1350)).toBe('ok');
    // Buttons and drags don't start the key interval.
    const h = makeSwipeGate();
    h.record('skipped', 1000, false);
    expect(h.checkKey({ repeat: false }, 1010)).toBe('ok');
  });

  it('after 5 Interested swipes in 10 s: the banner, and a 3 s pause for keys', () => {
    const g = makeSwipeGate();
    const flags = [0, 400, 800, 1200, 1600].map((t) => g.record('interested', t, true));
    expect(flags).toEqual([false, false, false, false, true]);
    expect(g.pausedUntil()).toBe(4600);
    expect(g.checkKey({ repeat: false }, 3000)).toBe('paused');
    expect(g.checkKey({ repeat: false }, 4600)).toBe('ok');
    // The count starts again after the banner.
    expect(g.record('interested', 4600, true)).toBe(false);
  });

  it('counts only Interested swipes inside the 10 s window', () => {
    const g = makeSwipeGate();
    // 6 by hand over 20 s: never 5 inside 10 s.
    expect([0, 4000, 8000, 12000, 16000, 20000].map((t) => g.record('interested', t, false))).toEqual([false, false, false, false, false, false]);
    const h = makeSwipeGate();
    for (const t of [0, 400, 800, 1200, 1600, 2000]) expect(h.record('skipped', t, true)).toBe(false);
  });

  it('held for 3 s at 30 repeats a second, it lets through one swipe', () => {
    const g = makeSwipeGate();
    let swipes = 0;
    for (let i = 0; i < 90; i++) {
      const now = 1000 + i * 33;
      if (g.checkKey({ repeat: i > 0 }, now) === 'ok') {
        swipes++;
        g.record('interested', now, true);
      }
    }
    expect(swipes).toBe(1);
    // The dropped repeats ask for the banner, so you know why nothing moves.
    expect(g.heldTooLong(1000 + 89 * 33)).toBe(true);
    expect(g.heldTooLong(1000 + 89 * 33)).toBe(false); // then the count starts again
  });

  it('Undo is never held back: not right after a swipe, not during the pause; only repeats are ignored', () => {
    const g = makeSwipeGate();
    g.record('interested', 1000, true);
    expect(g.checkKey({ repeat: false }, 1030)).toBe('too-soon'); // another swipe would be dropped
    expect(g.checkUndo({ repeat: false })).toBe('ok'); // ArrowRight, then Z 30 ms later
    for (const t of [1400, 1800, 2200, 2600]) g.record('interested', t, true);
    expect(g.checkKey({ repeat: false }, 3000)).toBe('paused');
    expect(g.checkUndo({ repeat: false })).toBe('ok'); // during the 3 s pause
    expect(g.checkUndo({ repeat: true })).toBe('repeat'); // holding Z doesn't undo the whole deck
  });

  it('a few dropped keys are not "held"', () => {
    const g = makeSwipeGate();
    g.record('skipped', 0, true);
    for (const t of [100, 200, 300, 340]) g.checkKey({ repeat: false }, t);
    expect(g.heldTooLong(340)).toBe(false);
    expect(g.heldTooLong(20_000)).toBe(false); // old drops leave the window
  });
});
