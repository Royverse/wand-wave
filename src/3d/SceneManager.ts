import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Particles } from './Particles';
import type { Spell } from '../logic/GestureMath';

const FOV = 70;
const PIXEL_FLOOR = window.devicePixelRatio >= 2 ? 1 : 0.75;
const BLOOM = 0.7; // enough to glow, not so much that the hoops fill with fog
const CAMERA_HOME = new THREE.Vector3(0, 3, 5);
const LOOK_AT = new THREE.Vector3(0, 2.2, -2);
const TIP = 2.08; // length of the wand to the middle of its tip
const IDLE = new THREE.Color(0x7fe9da);
const CLEARED = new THREE.Color(0xffd89a);
const RIPPLES = 4;

interface Goal {
  mesh: THREE.Mesh;
  glow: THREE.Mesh;
  originalY: number;
  radius: number;
  color: THREE.Color;
  cleared: boolean;
  /** Seconds since it was cleared. */
  since: number;
}

interface Wave { mesh: THREE.Mesh; age: number }

export class SceneManager {
  public scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private wand!: THREE.Group;
  private tipCore!: THREE.Mesh;
  private tipLight!: THREE.PointLight;
  private targetRing!: THREE.Mesh;
  private goals: Goal[] = [];
  private waves: Wave[] = [];
  private waveGeometry = new THREE.TorusGeometry(1, 0.025, 8, 96);
  public readonly particles = new Particles(6000);

  /** Where the wand is held: bottom right, nearer the middle on narrow screens. */
  public readonly wandPivot = new THREE.Vector3(1.4, 0.8, 2.5);

  private time = 0;
  private lean = new THREE.Vector2();
  private shake = 0;
  private flash = 0;
  private pixelRatio = Math.min(window.devicePixelRatio, 2);
  private lastFrame = 0;
  private lastStep = 0;
  private slowMs = 16;
  private lastTip = new THREE.Vector3();
  private tipColor = IDLE.clone();
  private casting = 0;
  private floorUniforms!: {
    uTime: { value: number }; uEye: { value: THREE.Vector3 }; uTip: { value: THREE.Vector3 }; uTipColor: { value: THREE.Color };
    uHoopPos: { value: THREE.Vector3[] }; uHoopNormal: { value: THREE.Vector3[] }; uHoopColor: { value: THREE.Color[] };
    uRipples: { value: THREE.Vector4[] };
  };
  private nextRipple = 0;
  private reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x04121a, 0.045);

    this.camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.1, 200);
    this.camera.position.copy(CAMERA_HOME);
    this.camera.lookAt(LOOK_AT);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.id = 'scene';
    document.body.appendChild(this.renderer.domElement);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2), BLOOM, 0.4, 0.62);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.setupBackdrop();
    this.setupLights();
    this.setupFloor();
    this.setupWand();
    this.setupTargetRing();
    this.setupGoals();
    this.scene.add(this.particles.points);

    this.fitCamera();
    window.addEventListener('resize', () => this.onWindowResize());
  }

  /** A soft sky: deep teal at the horizon into near black overhead. */
  private setupBackdrop() {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(80, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            float h = vDir.y;
            vec3 top = vec3(0.001, 0.003, 0.006);
            vec3 horizon = vec3(0.005, 0.02, 0.025);
            vec3 c = mix(horizon, top, smoothstep(0.0, 0.5, h));
            // A soft warm band just above the horizon, far away
            c += vec3(0.035, 0.018, 0.006) * exp(-pow((h - 0.04) * 10.0, 2.0)) * smoothstep(0.3, -1.0, vDir.z);
            gl_FragColor = vec4(c, 1.0);
          }`,
      }),
    );
    this.scene.add(sky);
  }

  private setupLights() {
    this.scene.add(new THREE.HemisphereLight(0x4a7f8c, 0x05080a, 0.9));

    const key = new THREE.DirectionalLight(0xdff7ff, 1.4);
    key.position.set(4, 11, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 30;
    const d = 8;
    Object.assign(key.shadow.camera, { left: -d, right: d, top: d, bottom: -d });
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x2dd4bf, 0.8);
    rim.position.set(-6, 4, -8);
    this.scene.add(rim);

    // The wand lights the room in the colour of its spell
    this.tipLight = new THREE.PointLight(0x7fe9da, 2, 9, 1.6);
    this.scene.add(this.tipLight);
  }

  /**
   * A dark stone floor under a thin film of still water. It mirrors the sky,
   * the hoops and the wand's light, softly and a little unsteadily, catches a
   * pool of the spell's colour under the tip, and rings out where things land.
   */
  private setupFloor() {
    const uniforms = {
      uTime: { value: 0 },
      uEye: { value: new THREE.Vector3() },
      uTip: { value: new THREE.Vector3() },
      uTipColor: { value: new THREE.Color() },
      uHoopPos: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uHoopNormal: { value: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)] },
      uHoopColor: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color()] },
      // xy: where, z: when it started (seconds), w: strength
      uRipples: { value: Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0)) },
    };
    this.floorUniforms = uniforms;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(160, 160),
      new THREE.ShaderMaterial({
        uniforms,
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uEye;
          uniform vec3 uTip;
          uniform vec3 uTipColor;
          uniform vec3 uHoopPos[3];
          uniform vec3 uHoopNormal[3];
          uniform vec3 uHoopColor[3];
          uniform vec4 uRipples[${RIPPLES}];
          varying vec3 vWorld;

          // The same sky as the backdrop, so the reflection and the horizon agree
          vec3 sky(vec3 d) {
            float h = d.y;
            vec3 c = mix(vec3(0.005, 0.02, 0.025), vec3(0.001, 0.003, 0.006), smoothstep(0.0, 0.5, h));
            return c + vec3(0.035, 0.018, 0.006) * exp(-pow((h - 0.04) * 10.0, 2.0)) * smoothstep(0.3, -1.0, d.z);
          }

          void main() {
            vec2 p = vWorld.xz;
            float far = length(p);
            vec3 toEye = uEye - vWorld;
            float dist = length(toEye);
            vec3 V = toEye / dist;

            // A slow, faint swell, and rings where things landed
            vec2 slope = vec2(
              0.012 * cos(p.x * 1.3 + p.y * 0.4 + uTime * 0.5) + 0.008 * cos(p.x * 2.9 - p.y * 1.7 - uTime * 0.8),
              0.012 * cos(p.y * 1.1 - p.x * 0.6 + uTime * 0.4) + 0.008 * cos(p.y * 3.3 + p.x * 1.2 + uTime * 0.7)
            );
            for (int i = 0; i < ${RIPPLES}; i++) {
              vec4 r = uRipples[i];
              float age = uTime - r.z;
              if (age < 0.0 || age > 3.0) continue;
              vec2 d = p - r.xy;
              float l = length(d) + 1e-4;
              float x = l - age * 1.1;
              float a = r.w * exp(-x * x * 6.0) * exp(-age * 1.3) / (1.0 + l * 1.5);
              slope += (d / l) * cos(x * 14.0) * a * 0.5;
            }
            // Shimmer fades out with distance, so the far floor stays calm and smooth
            slope *= 1.0 / (1.0 + dist * 0.06);
            vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
            vec3 R = reflect(-V, N);

            // Dark stone, a little lighter near the middle of the room
            float r0 = length(p - vec2(0.0, -3.0));
            vec3 base = mix(vec3(0.004, 0.011, 0.013), vec3(0.009, 0.02, 0.024), exp(-r0 * 0.18));

            // What the water mirrors: the sky, the hoops and the tip of the wand
            vec3 refl = sky(R);
            for (int i = 0; i < 3; i++) {
              vec3 n = uHoopNormal[i];
              float dn = dot(R, n);
              float t = dot(uHoopPos[i] - vWorld, n) / (abs(dn) < 1e-3 ? 1e-3 : dn);
              if (t > 0.0) {
                float off = abs(length(vWorld + R * t - uHoopPos[i]) - 0.8);
                refl += uHoopColor[i] * (exp(-off * off * 140.0) * 0.32 + exp(-off * 4.0) * 0.05);
              }
            }
            vec3 w = uTip - vWorld;
            float along = max(dot(w, R), 0.0);
            float miss = length(w - R * along);
            refl += uTipColor * (exp(-miss * miss * 60.0) * 0.4 + exp(-miss * 3.0) * 0.07);

            // More mirror at a glancing angle, more stone looking down
            float fres = 0.06 + 0.94 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
            vec3 c = base * (1.0 - fres) + refl * mix(0.35, 1.0, fres);

            // The spell's light falls on the floor below the tip in a soft pool
            float below = length(vec3(w.x, w.y * 1.4, w.z));
            c += uTipColor * 0.07 / (1.0 + below * below * 0.7);

            // Far away it all settles into the horizon colour, with no line where floor meets sky
            float haze = smoothstep(8.0, 60.0, far);
            vec3 horizon = vec3(0.005, 0.02, 0.025) + vec3(0.035, 0.018, 0.006) * 0.852 * smoothstep(0.3, -1.0, p.y / far);
            gl_FragColor = vec4(mix(c, horizon, haze), 1.0);
          }`,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

    // A shadow catcher just above, so objects sit on the floor
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.45 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.005;
    shadow.receiveShadow = true;
    this.scene.add(shadow);
  }

  public getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  private setupWand() {
    this.wand = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: 0x2a1a10, roughness: 0.55, metalness: 0.05 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xb08d5c, roughness: 0.45, metalness: 0.7 });

    const forward = (g: THREE.BufferGeometry, from: number) => g.rotateX(Math.PI / 2).translate(0, 0, from);
    const handle = new THREE.Mesh(forward(new THREE.CylinderGeometry(0.075, 0.06, 0.62, 20), 0.31), wood);
    const band = new THREE.Mesh(forward(new THREE.CylinderGeometry(0.068, 0.068, 0.05, 20), 0.64), brass);
    const shaft = new THREE.Mesh(forward(new THREE.CylinderGeometry(0.028, 0.055, 1.36, 20), 1.34), wood);
    const pommel = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), brass);
    for (const m of [handle, band, shaft, pommel]) {
      m.castShadow = true;
      this.wand.add(m);
    }

    this.tipCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.05, 16, 12),
      new THREE.MeshBasicMaterial({ color: IDLE.clone().multiplyScalar(3) }),
    );
    this.tipCore.position.z = TIP;
    this.wand.add(this.tipCore);
    this.scene.add(this.wand);
  }

  private setupTargetRing() {
    const ringGeo = new THREE.RingGeometry(0.66, 0.74, 64);
    ringGeo.rotateX(-Math.PI / 2);
    this.targetRing = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
      color: 0x97feed, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.targetRing.position.y = 0.02;
    this.scene.add(this.targetRing);
  }

  private setupGoals() {
    const goalData = [
      { x: -3.2, y: 1.8, z: -4.0, color: 0x97feed },
      { x: 0.0, y: 4.8, z: -4.5, color: 0x5eead4 },
      { x: 3.2, y: 3.2, z: -4.0, color: 0xc4fff4 },
    ];
    const torus = new THREE.TorusGeometry(0.8, 0.045, 16, 120);
    const disc = new THREE.CircleGeometry(0.78, 48);

    for (const data of goalData) {
      const color = new THREE.Color(data.color);
      const mesh = new THREE.Mesh(torus, new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.6) }));
      mesh.position.set(data.x, data.y, data.z);
      const glow = new THREE.Mesh(disc, new THREE.MeshBasicMaterial({
        color: color.clone(), transparent: true, opacity: 0.06, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }));
      mesh.add(glow);
      this.scene.add(mesh);
      this.goals.push({ mesh, glow, originalY: data.y, radius: 0.8, color, cleared: false, since: 0 });
    }
  }

  /** Where the hoops are and which are cleared, for the demo. */
  public getGoals(): { position: THREE.Vector3; cleared: boolean }[] {
    return this.goals.map((g) => ({ position: g.mesh.position, cleared: g.cleared }));
  }

  /** Widens the view on narrow screens so all three hoops fit. */
  private fitCamera() {
    const aspect = window.innerWidth / window.innerHeight;
    const halfHeight = Math.max(Math.tan((FOV / 2) * Math.PI / 180), 0.52 / aspect);
    this.camera.aspect = aspect;
    this.camera.fov = (Math.atan(halfHeight) * 2 * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.wandPivot.x = aspect < 1 ? 0.6 : 1.4;
    this.particles.setViewHeight(window.innerHeight * this.renderer.getPixelRatio(), this.camera.fov);
  }

  private onWindowResize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.fitCamera();
  }

  public getWandTipPosition(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, TIP).applyMatrix4(this.wand.matrixWorld);
  }

  public updateWand(direction: THREE.Vector3) {
    this.wand.position.copy(this.wandPivot);
    const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
    // A slight sway, as if held, and a small tremor while a spell runs
    const t = this.time * 2.5;
    const tremor = this.casting * Math.sin(this.time * 38) * 0.006;
    const drift = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(t) * 0.012 + tremor, Math.cos(t * 0.7) * 0.015, 0));
    this.wand.quaternion.copy(quaternion.multiply(drift));
    this.wand.updateMatrixWorld();
  }

  public updateTargetRing(targetPos: THREE.Vector3 | null, color: THREE.Color) {
    const mat = this.targetRing.material as THREE.MeshBasicMaterial;
    if (targetPos) {
      this.targetRing.position.set(targetPos.x, 0.02, targetPos.z);
      const s = 1 + Math.sin(this.time * 6) * 0.04;
      this.targetRing.scale.set(s, 1, s);
      mat.color.copy(color);
      mat.opacity += (0.9 - mat.opacity) * 0.2;
    } else {
      mat.opacity *= 0.85;
    }
  }

  /**
   * The light of the spell: a stream from the wand to its object that flows
   * one way for push, the other for pull and winds round for lift, and sparks
   * that cling to the object.
   */
  public castEffects(spell: Spell, color: THREE.Color, target: { position: THREE.Vector3; radius: number; velocity: THREE.Vector3 } | null, dt: number) {
    const tip = this.getWandTipPosition();
    const casting = spell !== 'none' && target !== null;
    this.casting += ((casting ? 1 : 0) - this.casting) * (1 - Math.exp(-dt * 10));
    this.tipColor.lerp(casting ? color : IDLE, 1 - Math.exp(-dt * 8));
    (this.tipCore.material as THREE.MeshBasicMaterial).color.copy(this.tipColor).multiplyScalar(2.2 + this.casting * 3);
    this.tipCore.scale.setScalar(1 + this.casting * 0.8 + Math.sin(this.time * 9) * 0.08 * this.casting);
    this.tipLight.position.copy(tip);
    this.tipLight.color.copy(this.tipColor);
    this.tipLight.intensity = 1.6 + this.casting * 9 + this.flash * 12;
    this.tipLight.distance = 7 + this.casting * 5;

    // The tip leaves a faint trail when it moves
    const moved = tip.distanceTo(this.lastTip);
    const trail = Math.min(10, Math.floor(moved * 40) + (casting ? 2 : 0));
    for (let k = 0; k < trail; k++) {
      const at = this.lastTip.clone().lerp(tip, (k + 1) / trail);
      this.particles.emit({
        position: at, velocity: new THREE.Vector3().randomDirection().multiplyScalar(0.15), color: this.tipColor,
        size: 0.07 + Math.random() * 0.05, life: 0.35 + Math.random() * 0.3, drag: 0.6, lift: 0.2,
      });
    }
    this.lastTip.copy(tip);

    if (!casting || !target) return;

    // A curve from the tip to the object that bows upwards
    const end = target.position;
    const mid = tip.clone().lerp(end, 0.5);
    mid.y += 0.35 + tip.distanceTo(end) * 0.08;
    const curve = new THREE.QuadraticBezierCurve3(tip, mid, end);

    // A steady core...
    const core = 26;
    for (let k = 0; k < core; k++) {
      const u = (k + Math.random()) / core;
      this.particles.emit({
        position: curve.getPoint(u).add(new THREE.Vector3().randomDirection().multiplyScalar(0.015)),
        color, size: 0.05 + 0.03 * Math.sin(u * Math.PI), life: 0.07,
      });
    }
    // ...and beads that travel along it
    const beads = 7;
    const speed = spell === 'lift' ? 0.9 : 1.8;
    for (let k = 0; k < beads; k++) {
      let u = (this.time * speed + k / beads) % 1;
      if (spell === 'pull') u = 1 - u;
      const p = curve.getPoint(u);
      if (spell === 'lift') {
        const tangent = curve.getTangent(u);
        const side = new THREE.Vector3(0, 1, 0).cross(tangent).normalize();
        const up = tangent.clone().cross(side).normalize();
        const a = this.time * 9 + k * 2.4;
        p.addScaledVector(side, Math.cos(a) * 0.12).addScaledVector(up, Math.sin(a) * 0.12);
      }
      this.particles.emit({ position: p, color, size: 0.14, life: 0.12 });
    }

    // Sparks round the object; push throws them back off it, pull draws them in
    const shell = 5;
    for (let k = 0; k < shell; k++) {
      const n = new THREE.Vector3().randomDirection();
      const at = end.clone().addScaledVector(n, target.radius * (spell === 'pull' ? 1.6 : 1.05));
      const v = spell === 'pull' ? n.clone().multiplyScalar(-1.6)
        : spell === 'push' ? n.clone().multiplyScalar(0.6).addScaledVector(target.velocity, -0.25)
        : new THREE.Vector3(n.x * 0.3, 0.6 + Math.random() * 0.6, n.z * 0.3);
      this.particles.emit({ position: at, velocity: v, color, size: 0.08 + Math.random() * 0.06, life: 0.45, drag: 0.8 });
    }
  }

  /** Floor and wall hits throw up a few sparks. */
  public impact(at: THREE.Vector3, speed: number) {
    if (at.y < 1.2 && speed > 0.8) {
      const r = this.floorUniforms.uRipples.value[this.nextRipple];
      this.nextRipple = (this.nextRipple + 1) % RIPPLES;
      r.set(at.x, at.z, this.time, Math.min(1, speed / 6));
    }
    if (speed < 1.5) return;
    const n = Math.min(30, Math.floor(speed * 3));
    const v = new THREE.Vector3();
    const from = at.clone().setY(Math.max(0.05, at.y - 0.4));
    for (let k = 0; k < n; k++) {
      v.randomDirection();
      v.y = Math.abs(v.y) * 1.5;
      this.particles.emit({
        position: from, velocity: v.multiplyScalar(speed * 0.35),
        color: IDLE, size: 0.06, life: 0.5, lift: -6, drag: 0.5,
      });
    }
  }

  public checkGoalCollisions(objects: { position: THREE.Vector3; radius: number }[]): number[] {
    const newlyCleared: number[] = [];
    this.goals.forEach((goal, i) => {
      if (goal.cleared) return;
      for (const obj of objects) {
        if (obj.position.distanceTo(goal.mesh.position) < goal.radius + obj.radius * 0.6) {
          goal.cleared = true;
          goal.since = 0;
          newlyCleared.push(i);
          this.celebrate(goal);
          break;
        }
      }
    });
    return newlyCleared;
  }

  private celebrate(goal: Goal) {
    const at = goal.mesh.position.clone();
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(goal.mesh.quaternion);
    this.particles.burst(at, CLEARED, 180, 6, 0.13, 1.6);
    this.particles.burst(at, goal.color, 120, 3.5, 0.09, 1.1);
    this.particles.ring(at, normal, CLEARED, 90, 5);
    const wave = new THREE.Mesh(this.waveGeometry, new THREE.MeshBasicMaterial({
      color: CLEARED.clone().multiplyScalar(2), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    wave.position.copy(at);
    wave.quaternion.copy(goal.mesh.quaternion);
    this.scene.add(wave);
    this.waves.push({ mesh: wave, age: 0 });
    this.flash = 1;
    if (!this.reduceMotion) this.shake = 0.18;
  }

  /** The last hoop: a burst from every hoop at once. */
  public finale() {
    for (const goal of this.goals) this.particles.burst(goal.mesh.position, CLEARED, 120, 8, 0.12, 2.2);
    this.flash = 1.6;
  }

  public resetGoals() {
    for (const goal of this.goals) {
      goal.cleared = false;
      (goal.mesh.material as THREE.MeshBasicMaterial).color.copy(goal.color).multiplyScalar(1.6);
      (goal.glow.material as THREE.MeshBasicMaterial).color.copy(goal.color);
      // Each hoop draws itself back in
      this.particles.ring(goal.mesh.position, new THREE.Vector3(0, 0, 1).applyQuaternion(goal.mesh.quaternion), goal.color, 60, -1.2);
    }
  }

  /** Leans the view a little towards where the player aims. */
  public leanTowards(x: number, y: number) {
    this.lean.set(x - 0.5, y - 0.5);
  }

  /** Drop the resolution a step when frames stay slow, so a phone keeps up. It never goes back up, so it can't flicker. */
  private keepPace() {
    const now = performance.now();
    const ms = now - this.lastFrame;
    this.lastFrame = now;
    if (now < 4000 || ms > 400) return; // still loading, or the tab was away
    this.slowMs += (ms - this.slowMs) * 0.04;
    if (this.slowMs < 26 || now - this.lastStep < 2500 || this.pixelRatio <= PIXEL_FLOOR) return;
    this.lastStep = now;
    this.slowMs = 16;
    this.pixelRatio = Math.max(PIXEL_FLOOR, this.pixelRatio * 0.8);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.composer.setPixelRatio(this.pixelRatio);
  }

  public render(dt: number) {
    this.keepPace();
    this.time += dt;
    this.particles.update(dt);

    // Camera: lean, settle, shake
    const k = 1 - Math.exp(-dt * 3);
    const lean = this.reduceMotion ? 0 : 1;
    const want = CAMERA_HOME.clone().add(new THREE.Vector3(this.lean.x * 0.7 * lean, -this.lean.y * 0.35 * lean, 0));
    this.camera.position.lerp(want, k);
    this.shake *= Math.exp(-dt * 6);
    if (this.shake > 0.002) {
      this.camera.position.add(new THREE.Vector3((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake, 0));
    }
    this.camera.lookAt(LOOK_AT);
    this.camera.updateMatrixWorld();
    this.flash *= Math.exp(-dt * 3);
    this.bloom.strength = BLOOM + this.flash * 0.9;

    // Hoops float and turn; a cleared one spins down and glows warm
    this.goals.forEach((goal, idx) => {
      const mat = goal.mesh.material as THREE.MeshBasicMaterial;
      const glow = goal.glow.material as THREE.MeshBasicMaterial;
      if (!goal.cleared) {
        goal.mesh.rotation.y = Math.sin(this.time * 0.5 + idx) * 0.5;
        goal.mesh.rotation.x = Math.sin(this.time * 0.9 + idx) * 0.12;
        goal.mesh.position.y = goal.originalY + Math.sin(this.time * 1.8 + idx) * 0.12;
        glow.opacity = 0.05 + Math.sin(this.time * 2 + idx) * 0.02;
      } else {
        goal.since += dt;
        goal.mesh.rotation.y += dt * (1 + 14 * Math.exp(-goal.since * 1.5));
        mat.color.copy(CLEARED).multiplyScalar(1.4 + 4 * Math.exp(-goal.since * 2));
        glow.opacity = 0.18 * Math.exp(-goal.since * 1.2) + 0.03;
        glow.color.copy(CLEARED);
      }
    });

    // Shockwaves spread out from cleared hoops
    this.waves = this.waves.filter((w) => {
      w.age += dt;
      const t = w.age / 0.8;
      if (t >= 1) {
        this.scene.remove(w.mesh);
        (w.mesh.material as THREE.Material).dispose();
        return false;
      }
      w.mesh.scale.setScalar(0.8 + t * 3.2);
      (w.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * (1 - t);
      return true;
    });

    // A few motes always drift up through the room
    if (Math.random() < dt * 14) {
      this.particles.emit({
        position: new THREE.Vector3((Math.random() - 0.5) * 14, Math.random() * 1.5, -1 - Math.random() * 9),
        velocity: new THREE.Vector3(0, 0.18 + Math.random() * 0.2, 0),
        color: IDLE, size: 0.04 + Math.random() * 0.05, life: 7 + Math.random() * 5,
      });
    }

    // The water's picture of the room
    const u = this.floorUniforms;
    u.uTime.value = this.time;
    u.uEye.value.copy(this.camera.position);
    u.uTip.value.copy(this.lastTip);
    u.uTipColor.value.copy(this.tipColor).multiplyScalar(0.6 + this.casting * 1.4 + this.flash * 1.5);
    this.goals.forEach((goal, i) => {
      u.uHoopPos.value[i].copy(goal.mesh.position);
      u.uHoopNormal.value[i].set(0, 0, 1).applyQuaternion(goal.mesh.quaternion);
      u.uHoopColor.value[i].copy((goal.mesh.material as THREE.MeshBasicMaterial).color).multiplyScalar(0.45);
    });

    this.composer.render(dt);
  }
}
