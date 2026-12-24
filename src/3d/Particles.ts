import * as THREE from 'three';

/** How a particle moves after it is born. */
export interface Emit {
  position: THREE.Vector3;
  velocity?: THREE.Vector3;
  color: THREE.Color;
  /** Seconds. */
  life: number;
  /** World units across. */
  size: number;
  /** Pulls the particle down (negative) or up (positive), in units/s². */
  lift?: number;
  /** How much speed is lost each second, 0 to 1. */
  drag?: number;
}

const vertexShader = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying float vAlpha;
  varying vec3 vColor;
  uniform float uScale;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSize * uScale / -mv.z;
    vAlpha = aAlpha;
    vColor = aColor;
  }
`;

const fragmentShader = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = dot(p, p);
    if (r > 1.0) discard;
    // A hot white core inside a soft coloured halo
    float halo = pow(1.0 - r, 2.2);
    float core = pow(1.0 - r, 10.0);
    vec3 color = vColor * halo + vec3(1.0) * core * 0.9;
    gl_FragColor = vec4(color * vAlpha, 1.0);
  }
`;

/**
 * One pool of glowing points for every effect in the room: the trail of the
 * wand, the spell stream, sparks round a held object and the bursts at the
 * hoops. A single draw call, simulated on the CPU.
 */
export class Particles {
  public readonly points: THREE.Points;
  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly alpha: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly lift: Float32Array;
  private readonly drag: Float32Array;
  private next = 0;
  private readonly material: THREE.ShaderMaterial;

  constructor(max = 5000) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.baseSize = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.lift = new Float32Array(max);
    this.drag = new Float32Array(max);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000);

    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: { uScale: { value: 400 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
  }

  /** Point sprites are sized in pixels; keep them the same size in the world. */
  public setViewHeight(pixels: number, fovDegrees: number) {
    this.material.uniforms.uScale.value = pixels / (2 * Math.tan((fovDegrees * Math.PI) / 360));
  }

  public emit(e: Emit) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const j = i * 3;
    this.pos[j] = e.position.x; this.pos[j + 1] = e.position.y; this.pos[j + 2] = e.position.z;
    const v = e.velocity;
    this.vel[j] = v ? v.x : 0; this.vel[j + 1] = v ? v.y : 0; this.vel[j + 2] = v ? v.z : 0;
    this.col[j] = e.color.r; this.col[j + 1] = e.color.g; this.col[j + 2] = e.color.b;
    this.baseSize[i] = e.size;
    this.size[i] = e.size;
    this.alpha[i] = 1;
    this.age[i] = 0;
    this.life[i] = e.life;
    this.lift[i] = e.lift ?? 0;
    this.drag[i] = e.drag ?? 0;
  }

  /** A round burst, as when a hoop is cleared. */
  public burst(at: THREE.Vector3, color: THREE.Color, count: number, speed: number, size = 0.12, life = 1.2) {
    const v = new THREE.Vector3();
    for (let k = 0; k < count; k++) {
      v.randomDirection().multiplyScalar(speed * (0.35 + Math.random() * 0.65));
      this.emit({
        position: at, velocity: v, color, size: size * (0.5 + Math.random()),
        life: life * (0.5 + Math.random() * 0.5), lift: -3.5, drag: 0.9,
      });
    }
  }

  /** A flat ring that spreads out, facing `normal`. */
  public ring(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, count: number, speed: number) {
    const a = new THREE.Vector3(1, 0, 0);
    if (Math.abs(normal.dot(a)) > 0.9) a.set(0, 1, 0);
    const u = a.cross(normal).normalize();
    const w = normal.clone().cross(u).normalize();
    const v = new THREE.Vector3();
    for (let k = 0; k < count; k++) {
      const t = (k / count) * Math.PI * 2;
      v.copy(u).multiplyScalar(Math.cos(t)).addScaledVector(w, Math.sin(t)).multiplyScalar(speed);
      this.emit({ position: at, velocity: v, color, size: 0.16, life: 0.7, drag: 0.94 });
    }
  }

  public update(dt: number) {
    if (dt <= 0) return;
    const { pos, vel, age, life, alpha, size, baseSize, lift, drag } = this;
    for (let i = 0; i < this.max; i++) {
      if (alpha[i] <= 0) continue;
      age[i] += dt;
      const t = age[i] / life[i];
      if (t >= 1) {
        alpha[i] = 0;
        size[i] = 0;
        continue;
      }
      const j = i * 3;
      const keep = Math.pow(1 - drag[i], dt);
      vel[j] *= keep; vel[j + 1] = vel[j + 1] * keep + lift[i] * dt; vel[j + 2] *= keep;
      pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
      // Quick to light, slow to fade
      alpha[i] = t < 0.08 ? t / 0.08 : 1 - (t - 0.08) / 0.92;
      size[i] = baseSize[i] * (1 - t * 0.6);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aColor.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
  }
}
