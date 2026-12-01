import { describe, expect, it } from 'vitest';
import { createRng } from '../src/browser/human/rng';
import { digraphFactor, planStats, planTyping, typedResult, UnsafeTypingError } from '../src/browser/human/typing';
import { aimPoint, fittsTime, minJerk, pathRatio, planPath } from '../src/browser/human/pointer';
import { isBotCheck } from '../src/browser/write-guard';
import { isPlaceholder } from '../src/shared/apply';

/** The humanizer's plans against the targets in docs/research/anti-bot-detection.md §4 and §6.1 (T4, T6). */

const SENTENCE = 'the quick brown fox jumps over the lazy dog while seven students answer forms quickly and carefully';

describe('typing plans', () => {
  it('hits the target speed at 90 WPM with natural spread, holds and rollover (T4)', () => {
    const plan = planTyping(SENTENCE + ' ' + SENTENCE + ' ' + SENTENCE, createRng(42), { wpm: 90 });
    const s = planStats(plan);
    const target = 12000 / 90; // 133 ms
    expect(s.medianGap).toBeGreaterThan(target * 0.85);
    expect(s.medianGap).toBeLessThan(target * 1.15);
    expect(s.cv).toBeGreaterThan(0.3);
    expect(s.cv).toBeLessThan(0.75);
    expect(s.minGap).toBeGreaterThanOrEqual(8);
    expect(s.medianHold).toBeGreaterThanOrEqual(80);
    expect(s.medianHold).toBeLessThanOrEqual(115);
    expect(s.rollover).toBeGreaterThan(0.2);
    expect(s.rollover).toBeLessThan(0.7);
  });

  it('always produces exactly the intended text, typos included, for many seeds', () => {
    const text = 'Testy McTestface, Example University (GPA 3.9) & "Quotes" ~ ok?';
    for (let seed = 1; seed <= 60; seed++) {
      const plan = planTyping(text, createRng(seed), { wpm: 100, typos: true, thinking: true });
      expect(typedResult(plan)).toBe(text);
    }
  });

  it('makes typos only when asked, and corrects them with Backspace', () => {
    let withTypos = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const plan = planTyping(SENTENCE, createRng(seed), { wpm: 90, typos: true });
      withTypos += plan.typos;
      if (plan.typos) expect(plan.events.some((e) => e.type === 'down' && e.key === 'Backspace')).toBe(true);
      const clean = planTyping(SENTENCE, createRng(seed), { wpm: 90 });
      expect(clean.typos).toBe(0);
      expect(clean.events.some((e) => e.type === 'down' && e.key === 'Backspace')).toBe(false);
    }
    expect(withTypos).toBeGreaterThan(0);
  });

  it('wraps capitals and symbols in Shift and never lets the same key go down twice before it is up', () => {
    const plan = planTyping('AAbb!!', createRng(5), { wpm: 110 });
    const shiftDowns = plan.events.filter((e) => e.type === 'down' && e.key === 'Shift').length;
    expect(shiftDowns).toBeGreaterThanOrEqual(1);
    const held = new Set<string>();
    for (const e of plan.events) {
      if (e.type === 'insert') continue;
      if (e.type === 'down') {
        expect(held.has(e.key.toLowerCase())).toBe(false);
        held.add(e.key.toLowerCase());
      } else held.delete(e.key.toLowerCase());
    }
    expect(held.size).toBe(0);
  });

  it('refuses newlines (Enter could submit a form)', () => {
    expect(() => planTyping('line one\nline two', createRng(1), { wpm: 90 })).toThrow(UnsafeTypingError);
  });

  it('types alternating hands faster than the same finger', () => {
    expect(digraphFactor('f', 'j')).toBeLessThan(digraphFactor('f', 'r'));
    expect(digraphFactor('a', '1')).toBeGreaterThan(1);
  });
});

describe('mouse paths', () => {
  it('follows Fitts time, curves a little, samples every 12–20 ms and lands on the target (T6)', () => {
    const rng = createRng(9);
    for (let i = 0; i < 30; i++) {
      const from = { x: rng.uniform(0, 400), y: rng.uniform(0, 300) };
      const to = { x: rng.uniform(500, 1200), y: rng.uniform(300, 900) };
      const path = planPath(from, to, 40, rng);
      expect(path.length).toBeGreaterThanOrEqual(8);
      expect(path.at(-1)).toMatchObject({ x: to.x, y: to.y });
      const ratio = pathRatio(from, path);
      expect(ratio).toBeGreaterThanOrEqual(1);
      expect(ratio).toBeLessThan(1.6);
      for (const s of path) expect(s.dt).toBeGreaterThanOrEqual(12);
    }
    expect(fittsTime(800, 40, createRng(1))).toBeGreaterThan(fittsTime(100, 40, createRng(1)));
  });

  it('accelerates then slows down (bell-shaped speed)', () => {
    expect(minJerk(0)).toBe(0);
    expect(minJerk(1)).toBe(1);
    const mid = minJerk(0.55) - minJerk(0.45);
    const start = minJerk(0.1) - minJerk(0);
    const end = minJerk(1) - minJerk(0.9);
    expect(mid).toBeGreaterThan(start * 5);
    expect(mid).toBeGreaterThan(end * 5);
  });

  it('aims inside the box, left of centre for text fields', () => {
    const rng = createRng(4);
    const box = { x: 100, y: 200, width: 300, height: 40 };
    for (let i = 0; i < 50; i++) {
      const p = aimPoint(box, rng, true);
      expect(p.x).toBeGreaterThanOrEqual(box.x + 0.1 * box.width - 0.01);
      expect(p.x).toBeLessThanOrEqual(box.x + 0.6 * box.width + 0.01);
      expect(p.y).toBeGreaterThan(box.y);
      expect(p.y).toBeLessThan(box.y + box.height);
    }
  });
});

describe('guard and read-back helpers', () => {
  it('recognizes bot-check traffic, which is never blocked', () => {
    expect(isBotCheck('https://api.hcaptcha.com/getcaptcha/abc')).toBe(true);
    expect(isBotCheck('https://www.recaptcha.net/recaptcha/enterprise/reload?k=x')).toBe(true);
    expect(isBotCheck('https://jobs.lever.co/cdn-cgi/challenge-platform/h/b/jsd/r/1')).toBe(true);
    expect(isBotCheck('https://challenges.cloudflare.com/cdn-cgi/x')).toBe(true);
    expect(isBotCheck('https://jobs.lever.co/acme/123/apply')).toBe(false);
    expect(isBotCheck('https://www.google.com/search?q=recaptcha')).toBe(false);
  });

  it('treats dropdown prompts as unanswered but real choices as answers', () => {
    for (const p of ['-None-', 'Select…', 'Select...', 'Please select', 'Choose one', '--', '']) expect(isPlaceholder(p)).toBe(true);
    for (const a of ['Choose not to disclose', 'Select Engineering', 'None of the above', 'Yes']) expect(isPlaceholder(a)).toBe(false);
  });
});
