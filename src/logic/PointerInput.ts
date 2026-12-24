import type { ScreenPoint, Spell } from './GestureMath.ts';

const KEY_SPELLS: Record<string, Spell> = { '1': 'lift', '2': 'push', '3': 'pull' };
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]
};

/**
 * Plays the game without a camera. Press and hold on the scene casts the
 * spell picked in the bar; arrow keys aim and holding 1, 2 or 3 casts.
 */
export class PointerInput {
  public readonly aim: ScreenPoint = { x: 0.5, y: 0.5 };
  public picked: Spell = 'lift';
  /** When this input was last used, in performance.now() time. */
  public lastUsed = -Infinity;
  /** When it was last pressed (not only moved over), in performance.now() time. */
  public lastPressed = -Infinity;

  private pointerId: number | null = null;
  private keySpell: Spell = 'none';
  private keySpellKey = '';
  private arrows = new Set<string>();

  constructor(surface: HTMLElement, buttons: HTMLButtonElement[]) {
    surface.style.touchAction = 'none';
    surface.addEventListener('contextmenu', (e) => e.preventDefault());

    surface.addEventListener('pointerdown', (e) => {
      if (this.pointerId !== null || e.button !== 0) return;
      this.pointerId = e.pointerId;
      surface.setPointerCapture(e.pointerId);
      this.moveTo(e);
      this.lastPressed = this.lastUsed;
    });
    surface.addEventListener('pointermove', (e) => {
      if (this.pointerId === null || this.pointerId === e.pointerId) this.moveTo(e);
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId === this.pointerId) this.pointerId = null;
    };
    surface.addEventListener('pointerup', release);
    surface.addEventListener('pointercancel', release);
    surface.addEventListener('lostpointercapture', release);

    for (const button of buttons) {
      button.addEventListener('click', () => {
        this.picked = button.dataset.spell as Spell;
        this.lastUsed = this.lastPressed = performance.now();
        for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target instanceof HTMLInputElement) return;
      if (e.key in ARROWS) {
        this.arrows.add(e.key);
        e.preventDefault();
      } else if (e.key in KEY_SPELLS) {
        this.keySpell = KEY_SPELLS[e.key];
        this.keySpellKey = e.key;
      } else {
        return;
      }
      this.lastUsed = this.lastPressed = performance.now();
    });
    window.addEventListener('keyup', (e) => {
      this.arrows.delete(e.key);
      if (e.key === this.keySpellKey) this.keySpell = 'none';
    });
    window.addEventListener('blur', () => {
      this.arrows.clear();
      this.keySpell = 'none';
      this.pointerId = null;
    });
  }

  public get spell(): Spell {
    if (this.keySpell !== 'none') return this.keySpell;
    return this.pointerId !== null ? this.picked : 'none';
  }

  public update(dt: number, now: number) {
    for (const key of this.arrows) {
      const [x, y] = ARROWS[key];
      this.aim.x = Math.min(1, Math.max(0, this.aim.x + x * 0.6 * dt));
      this.aim.y = Math.min(1, Math.max(0, this.aim.y + y * 0.6 * dt));
    }
    if (this.arrows.size || this.spell !== 'none') this.lastUsed = this.lastPressed = now;
  }

  private moveTo(e: PointerEvent) {
    this.aim.x = e.clientX / window.innerWidth;
    this.aim.y = e.clientY / window.innerHeight;
    this.lastUsed = performance.now();
  }
}
