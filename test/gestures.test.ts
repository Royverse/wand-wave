import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENTER_MS, EXIT_MS, HandReader, LOST_MS, PoseReader, spellStrength, type Point3 } from '../src/logic/GestureMath.ts';

const FRAME = 1000 / 30;

/** A hand at x, y with the given fingers straight, palm 0.18 high. */
function hand(straight: string, x = 0.5, y = 0.45, size = 1): Point3[] {
  const points: Point3[] = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  const put = (i: number, dx: number, dy: number) => { points[i] = { x: x + dx * size, y: y + dy * size, z: 0 }; };
  put(0, 0, 0.18);
  [[5, 8, 'i', 0.02], [9, 12, 'm', 0], [13, 16, 'r', -0.02], [17, 20, 'p', -0.04]].forEach(([base, tip, key, dx]) => {
    put(base as number, dx as number, 0);
    put(tip as number, dx as number, straight.includes(key as string) ? -0.13 : 0.05);
  });
  return points;
}

/** Feeds the same pose for `ms` and returns the spell and the clock. */
function hold(pose: PoseReader, points: Point3[], from: number, ms: number) {
  let t = from;
  let spell = pose.update(points, t);
  while (t + FRAME <= from + ms) spell = pose.update(points, (t += FRAME));
  return { spell, t: t + FRAME };
}

test('each pose starts its own spell', () => {
  for (const [fingers, spell] of [['i', 'lift'], ['im', 'push'], ['', 'pull'], ['imrp', 'none']]) {
    assert.equal(hold(new PoseReader(), hand(fingers), 0, 300).spell, spell);
  }
});

test('a spell waits for the pose to hold', () => {
  const pose = new PoseReader();
  assert.equal(pose.update(hand('i'), 0), 'none');
  assert.equal(pose.update(hand('i'), ENTER_MS - 10), 'none');
  assert.equal(pose.update(hand('i'), ENTER_MS), 'lift');
});

test('single wrong frames do not switch or drop a spell', () => {
  const pose = new PoseReader();
  let { t } = hold(pose, hand('i'), 0, 300);
  for (const glitch of ['', 'im', 'imrp']) {
    assert.equal(pose.update(hand(glitch), t), 'lift');
    ({ t } = hold(pose, hand('i'), t + FRAME, 200));
  }
});

test('opening the hand ends the spell', () => {
  const pose = new PoseReader();
  const { t } = hold(pose, hand(''), 0, 300);
  assert.equal(hold(pose, hand('imrp'), t, EXIT_MS + 2 * FRAME).spell, 'none');
});

test('a short tracking loss keeps the hand, a long one lets go', () => {
  const reader = new HandReader();
  for (let t = 0; t <= 300; t += 30) reader.update(hand('i'), null, 1, t);
  reader.miss(300);
  assert.equal(reader.current(300 + LOST_MS - 50)?.spell, 'lift');
  assert.equal(reader.current(300 + LOST_MS + 50), null);
  assert.equal(reader.update(hand('i'), null, 1, 300 + LOST_MS + 60).spell, 'none');
});

test('making a fist does not move the aim', () => {
  const point = new HandReader().update(hand('i'), null, 1, 0).aim;
  const fist = new HandReader().update(hand(''), null, 1, 0).aim;
  assert.deepEqual(point, fist);
});

test('the aim keeps up with a quick sweep at 15, 30 and 60 frames a second', () => {
  for (const fps of [15, 30, 60]) {
    const reader = new HandReader();
    let aim = 0;
    let t = 0;
    for (; t < 1000; t += 1000 / fps) reader.update(hand('i', 0.65), null, 1, t);
    for (const start = t; t <= start + 550; t += 1000 / fps) {
      aim = reader.update(hand('i', 0.65 - 0.3 * Math.min(1, (t - start) / 400)), null, 1, t).aim.x;
    }
    const goal = new HandReader().update(hand('i', 0.35), null, 1, 0).aim.x;
    assert.ok(Math.abs(aim - goal) < 0.03, `${fps} fps: ${aim} against ${goal}`);
  }
});

test('push and pull are useful with a still hand and grow with movement', () => {
  assert.equal(spellStrength('push', 1), 0.6);
  assert.equal(spellStrength('pull', 1), 0.6);
  assert.ok(spellStrength('push', 1.2) > 0.8);
  assert.ok(spellStrength('pull', 0.8) > 0.8);
  assert.equal(spellStrength('push', 2), 1);
});

test('a slow camera is not mistaken for a lost hand', () => {
  const reader = new HandReader();
  for (let t = 0; t <= 1500; t += 500) reader.update(hand('i'), null, 1, t);
  assert.equal(reader.current(1900)?.spell, 'lift');
});
