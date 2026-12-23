import * as THREE from 'three';
import { OneEuroFilter } from './OneEuroFilter.ts';

export type Spell = 'none' | 'lift' | 'push' | 'pull';
export type Point3 = { x: number; y: number; z: number };
/** A place on the screen: 0,0 is the top left and 1,1 the bottom right. */
export type ScreenPoint = { x: number; y: number };

export interface HandState {
  aim: ScreenPoint;
  spell: Spell;
  /** Hand size against its resting size: above 1 is closer to the camera. */
  depthRatio: number;
}

/** A pose has to be seen for this long before its spell starts. */
export const ENTER_MS = 100;
/** A running spell survives this long without its pose. */
export const EXIT_MS = 220;
/** A running spell survives this long without any hand in view. */
export const LOST_MS = 300;

// A finger counts as straight above the first ratio and as folded below the
// second. In between it keeps whatever it was, so it cannot flicker.
const STRAIGHT = 1.38;
const FOLDED = 1.18;

// [tip, base] of the index, middle, ring and little finger
const FINGERS = [[8, 5], [12, 9], [16, 13], [20, 17]];

// Only the middle part of the camera picture is needed to reach the whole
// screen, so the hand stays in view at the edges.
const REACH = 0.7;
const CENTRE_Y = 0.45;

// The hoops hang around this depth. Aiming and lifting happen on it.
const COURSE_Z = -4.25;

const dist = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Reads finger poses and turns them into spells that start and stop cleanly. */
export class PoseReader {
  private straight = [false, false, false, false];
  private spell: Spell = 'none';
  private candidate: Spell = 'none';
  private candidateSince = 0;

  /** The spell this single picture of the hand stands for. */
  public classify(points: Point3[]): Spell {
    FINGERS.forEach(([tip, base], i) => {
      const ratio = dist(points[tip], points[0]) / (dist(points[base], points[0]) || 1);
      if (ratio > STRAIGHT) this.straight[i] = true;
      else if (ratio < FOLDED) this.straight[i] = false;
    });
    const [index, middle, ring, little] = this.straight;
    if (index && !middle && !ring) return 'lift';
    if (index && middle && !ring) return 'push';
    if (!index && [middle, ring, little].filter(Boolean).length <= 1) return 'pull';
    return 'none';
  }

  /** Forgets the last hand, so a new one starts fresh. */
  public reset() {
    this.straight.fill(false);
    this.spell = 'none';
    this.candidate = 'none';
  }

  public update(points: Point3[], now: number): Spell {
    const seen = this.classify(points);
    if (seen !== this.candidate) {
      this.candidate = seen;
      this.candidateSince = now;
    }
    const needed = seen === 'none' ? EXIT_MS : ENTER_MS;
    if (seen !== this.spell && now - this.candidateSince >= needed) this.spell = seen;
    return this.spell;
  }
}

/** Turns camera landmarks into an aim point on the screen and a spell. */
export class HandReader {
  private pose = new PoseReader();
  private filter = new OneEuroFilter(0.8, 4, 2);
  private restingSize = 0;
  private lastTime = 0;
  /** When frames without a hand began; null while the hand is in view. */
  private missingSince: number | null = null;
  private state: HandState | null = null;

  /**
   * `landmarks` are in picture coordinates (0 to 1), `world` in metres. The
   * world points still tell a straight finger that points at the camera.
   */
  public update(landmarks: Point3[], world: Point3[] | null, aspect: number, now: number): HandState {
    if (this.missingSince !== null && now - this.missingSince > LOST_MS) {
      this.filter.reset();
      this.pose.reset();
    }
    this.missingSince = null;
    const dt = this.state ? Math.max(0, (now - this.lastTime) / 1000) : 0;
    this.lastTime = now;

    // Aim where a straight index finger would end, going by the palm alone.
    // The real fingertip drops when the hand closes, which used to throw the
    // aim off the object just as the pull began.
    const wrist = landmarks[0];
    const knuckle = landmarks[5];
    const tipX = knuckle.x + (knuckle.x - wrist.x) * 0.7;
    const tipY = knuckle.y + (knuckle.y - wrist.y) * 0.7;
    const smooth = this.filter.filter(tipX, tipY, dt);
    const aim = {
      x: clamp01(0.5 + (0.5 - smooth.x) / REACH), // mirrored, like the preview
      y: clamp01(0.5 + (smooth.y - CENTRE_Y) / REACH),
    };

    // Picture x and y have different scales; make them match first.
    const flat = landmarks.map((p) => ({ x: p.x * aspect, y: p.y, z: 0 }));
    const spell = this.pose.update(world ?? flat, now);

    const size = (dist(flat[0], flat[5]) + dist(flat[0], flat[17])) / 2;
    if (!this.restingSize) this.restingSize = size;
    else if (spell === 'none') this.restingSize += (size - this.restingSize) * (1 - Math.exp(-0.5 * dt));

    this.state = { aim, spell, depthRatio: size / this.restingSize };
    return this.state;
  }

  /** Call for a camera frame that shows no hand. */
  public miss(now: number) {
    this.missingSince ??= now;
  }

  /** The current hand, kept for a moment when tracking drops out. */
  public current(now: number): HandState | null {
    const lost = this.missingSince !== null && now - this.missingSince > LOST_MS;
    return lost ? null : this.state;
  }
}

/** Push and pull work with a still hand; moving it nearer or further adds more. */
export function spellStrength(spell: Spell, depthRatio: number): number {
  const change = spell === 'push' ? depthRatio - 1 : 1 - depthRatio;
  return Math.min(1, 0.6 + Math.max(0, change) * 1.2);
}

/** The point in the room behind a place on the screen. */
export function aimPoint(screen: ScreenPoint, camera: THREE.Camera): THREE.Vector3 {
  const point = new THREE.Vector3(screen.x * 2 - 1, 1 - screen.y * 2, 0.5).unproject(camera);
  const dir = point.sub(camera.position);
  dir.multiplyScalar((COURSE_Z - camera.position.z) / dir.z);
  const hit = dir.add(camera.position);
  hit.y = Math.max(0.4, hit.y);
  return hit;
}

/**
 * The object nearest to the aim as seen on the screen, or -1. The current
 * target keeps a wider margin so it does not drop at the edge.
 */
export function findTarget(
  aim: THREE.Vector3,
  camera: THREE.Camera,
  objects: { position: THREE.Vector3 }[],
  previous: number,
): number {
  const line = aim.clone().sub(camera.position);
  let best = -1;
  let bestScore = 1;
  objects.forEach((obj, i) => {
    const angle = line.angleTo(obj.position.clone().sub(camera.position));
    const score = angle / (i === previous ? 0.26 : 0.17);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}
