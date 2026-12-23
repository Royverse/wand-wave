/**
 * One Euro filter for a 2D point: smooths hard while the hand is still and
 * opens up as it moves. Works on elapsed time, so the feel does not depend on
 * the camera's or the screen's frame rate.
 */
export class OneEuroFilter {
  private x = 0;
  private y = 0;
  private dx = 0;
  private dy = 0;
  private started = false;
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  constructor(minCutoff: number, beta: number, dCutoff: number) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public reset() {
    this.started = false;
  }

  /** `dt` is the time in seconds since the previous sample. */
  public filter(x: number, y: number, dt: number): { x: number; y: number } {
    if (!this.started) {
      this.started = true;
      this.x = x;
      this.y = y;
      this.dx = this.dy = 0;
    } else if (dt > 0) {
      const av = alpha(dt, this.dCutoff);
      this.dx += ((x - this.x) / dt - this.dx) * av;
      this.dy += ((y - this.y) / dt - this.dy) * av;
      const a = alpha(dt, this.minCutoff + this.beta * Math.hypot(this.dx, this.dy));
      this.x += (x - this.x) * a;
      this.y += (y - this.y) * a;
    }
    return { x: this.x, y: this.y };
  }
}

function alpha(dt: number, cutoff: number): number {
  return dt / (dt + 1 / (2 * Math.PI * cutoff));
}
