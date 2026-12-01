import { clamp, type Rng } from './rng';

/**
 * Mouse paths (docs/research/anti-bot-detection.md §4.6), pure and browser-free:
 * - movement time from Fitts's law, 230 ms per bit, ×LN(1, 0.15), clamped to [180, 1500] ms;
 * - a cubic Bezier bowed to one side, traversed with a minimum-jerk (bell-shaped) speed profile;
 * - one sample every 12–20 ms with small perpendicular jitter that fades over the last 15% of the path;
 * - an overshoot and correction on long moves (over 500 px, 30% of the time).
 */

export type Point = { x: number; y: number };
/** A sample to move to after waiting `dt` ms since the previous one. */
export type PathSample = Point & { dt: number };
export type Box = { x: number; y: number; width: number; height: number };

/** Movement time in ms for distance `d` to a target `w` wide along the direction of travel. */
export function fittsTime(d: number, w: number, rng: Rng): number {
  const bits = Math.log2(d / Math.max(w, 1) + 1);
  return clamp(230 * bits * rng.logNormal(1, 0.15), 180, 1500);
}

/** Minimum-jerk progress for τ in [0, 1]. */
export const minJerk = (tau: number) => 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5;

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, s: number): Point {
  const u = 1 - s;
  return {
    x: u ** 3 * p0.x + 3 * u * u * s * p1.x + 3 * u * s * s * p2.x + s ** 3 * p3.x,
    y: u ** 3 * p0.y + 3 * u * u * s * p1.y + 3 * u * s * s * p2.y + s ** 3 * p3.y,
  };
}

/** One sub-movement from `from` to `to`. */
function segment(from: Point, to: Point, targetSize: number, rng: Rng): PathSample[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < 2) return [{ ...to, dt: rng.uniform(12, 20) }];
  const nx = -dy / d;
  const ny = dx / d;
  const side = rng.chance(0.5) ? 1 : -1;
  const bow = () => side * Math.min(Math.abs(rng.normal() * 0.12 * d), 0.3 * d);
  const a = rng.uniform(0.2, 0.4);
  const b = rng.uniform(0.6, 0.8);
  const b1 = bow();
  const b2 = bow();
  const c1 = { x: from.x + dx * a + nx * b1, y: from.y + dy * a + ny * b1 };
  const c2 = { x: from.x + dx * b + nx * b2, y: from.y + dy * b + ny * b2 };
  const mt = fittsTime(d, targetSize, rng);
  const out: PathSample[] = [];
  let elapsed = 0;
  for (;;) {
    const dt = rng.uniform(12, 20);
    elapsed = Math.min(mt, elapsed + dt);
    const tau = elapsed / mt;
    const p = bezier(from, c1, c2, to, minJerk(tau));
    const fade = tau > 0.85 ? Math.max(0, (1 - tau) / 0.15) : 1;
    const j = rng.normal() * 0.6 * fade;
    out.push({ x: p.x + nx * j, y: p.y + ny * j, dt });
    if (elapsed >= mt) break;
  }
  out[out.length - 1] = { ...to, dt: out[out.length - 1]!.dt };
  return out;
}

/** The whole path from `from` to `to`, including an occasional overshoot and correction. */
export function planPath(from: Point, to: Point, targetSize: number, rng: Rng): PathSample[] {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d > 500 && rng.chance(0.3)) {
    const over = rng.uniform(0.03, 0.07);
    const past = { x: to.x + (to.x - from.x) * over, y: to.y + (to.y - from.y) * over };
    const first = segment(from, past, targetSize, rng);
    const dwell = rng.logNormal(80, 0.4);
    const back = segment(past, to, targetSize, rng);
    back[0] = { ...back[0]!, dt: back[0]!.dt + dwell };
    return [...first, ...back];
  }
  return segment(from, to, targetSize, rng);
}

/** Where in a box to aim: near the centre, inside its inner 70%; text boxes are clicked left of centre. */
export function aimPoint(box: Box, rng: Rng, textField = false): Point {
  const fx = textField ? rng.uniform(0.1, 0.6) : clamp(0.5 + rng.normal() * 0.15, 0.15, 0.85);
  const fy = clamp(0.5 + rng.normal() * 0.15, 0.15, 0.85);
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

/** Path length divided by the straight distance (1 = a straight line). */
export function pathRatio(from: Point, samples: PathSample[]): number {
  let len = 0;
  let p = from;
  for (const s of samples) {
    len += Math.hypot(s.x - p.x, s.y - p.y);
    p = s;
  }
  const chord = Math.hypot(p.x - from.x, p.y - from.y);
  return chord ? len / chord : 1;
}
