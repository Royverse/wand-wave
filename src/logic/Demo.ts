import * as THREE from 'three';
import type { ScreenPoint, Spell } from './GestureMath';

interface Step {
  /** Seconds. */
  seconds: number;
  spell: Spell;
  /** Where the aim should be by the end of the step; read every frame. */
  to: () => THREE.Vector3;
  /** Runs once, as the step begins. */
  start?: () => void;
}

export interface DemoWorld {
  camera: THREE.Camera;
  ball: () => THREE.Vector3;
  bat: () => THREE.Vector3;
  hoop: (i: number) => THREE.Vector3;
  reset: () => void;
}

const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * Plays the course by itself until someone takes over, so the first thing a
 * visitor sees is the game being played: the ball lifted through all three
 * hoops, then the bat pulled in and pushed away. It drives the same aim and
 * spells as the mouse does, through the same physics.
 */
export class Demo {
  public active = false;
  public readonly aim: ScreenPoint = { x: 0.5, y: 0.6 };
  public spell: Spell = 'none';
  private steps: Step[];
  private index = 0;
  private elapsed = 0;
  private from: ScreenPoint = { x: 0.5, y: 0.6 };
  private world: DemoWorld;

  constructor(world: DemoWorld) {
    this.world = world;
    const up = (v: THREE.Vector3, y: number) => v.clone().setY(v.y + y);
    const toward = (v: THREE.Vector3, dx: number, dy: number) => v.clone().add(new THREE.Vector3(dx, dy, 0));
    const w = world;
    this.steps = [
      { seconds: 1.1, spell: 'none', to: () => w.ball() },
      { seconds: 0.9, spell: 'lift', to: () => up(w.ball(), 0.9) },
      { seconds: 1.3, spell: 'lift', to: () => toward(w.hoop(0), 1.1, 0.4) },
      { seconds: 1.2, spell: 'lift', to: () => toward(w.hoop(0), -1.0, -0.1) },
      { seconds: 1.6, spell: 'lift', to: () => toward(w.hoop(1), -1.1, -0.3) },
      { seconds: 1.3, spell: 'lift', to: () => toward(w.hoop(1), 1.2, 0.1) },
      { seconds: 1.2, spell: 'lift', to: () => toward(w.hoop(2), -1.2, 0.2) },
      { seconds: 1.0, spell: 'lift', to: () => toward(w.hoop(2), 1.1, -0.2) },
      { seconds: 0.8, spell: 'none', to: () => toward(w.hoop(2), 0.4, -1.4) },
      { seconds: 1.0, spell: 'none', to: () => w.bat() },
      { seconds: 1.2, spell: 'pull', to: () => w.bat() },
      { seconds: 1.0, spell: 'push', to: () => up(w.bat(), 0.6) },
      { seconds: 1.8, spell: 'none', to: () => new THREE.Vector3(0, 2.4, -4.25) },
      { seconds: 0.1, spell: 'none', to: () => new THREE.Vector3(0, 2.4, -4.25), start: () => w.reset() },
    ];
  }

  public start() {
    this.active = true;
    this.index = 0;
    this.elapsed = 0;
    this.from = { ...this.aim };
  }

  public stop() {
    this.active = false;
    this.spell = 'none';
  }

  public update(dt: number) {
    if (!this.active) return;
    let step = this.steps[this.index];
    this.elapsed += dt;
    if (this.elapsed >= step.seconds) {
      this.elapsed = 0;
      this.from = { ...this.aim };
      this.index = (this.index + 1) % this.steps.length;
      step = this.steps[this.index];
      step.start?.();
    }
    const to = this.toScreen(step.to());
    const t = ease(Math.min(1, this.elapsed / step.seconds));
    this.aim.x = this.from.x + (to.x - this.from.x) * t;
    this.aim.y = this.from.y + (to.y - this.from.y) * t;
    this.spell = step.spell;
  }

  private toScreen(v: THREE.Vector3): ScreenPoint {
    const p = v.clone().project(this.world.camera);
    return { x: Math.min(0.98, Math.max(0.02, (p.x + 1) / 2)), y: Math.min(0.98, Math.max(0.02, (1 - p.y) / 2)) };
  }
}
