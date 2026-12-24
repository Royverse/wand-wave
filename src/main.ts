import * as THREE from 'three';
import { CameraError, HandTracker, type HandFrame } from './cv/HandTracker';
import { SceneManager } from './3d/SceneManager';
import { Sound } from './audio/Sound';
import { Demo } from './logic/Demo';
import { HandReader, aimPoint, findTarget, spellStrength, type ScreenPoint, type Spell } from './logic/GestureMath';
import { PointerInput } from './logic/PointerInput';
import { PhysicsEngine, type PhysicalObject } from './logic/PhysicsEngine';

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [9, 10], [10, 11], [11, 12],          // Middle
  [13, 14], [14, 15], [15, 16],         // Ring
  [0, 17], [17, 18], [18, 19], [19, 20], // Pinky
  [5, 9], [9, 13], [13, 17]             // Palm base
];

// Each spell has its own colour: cool for lift, warm for push, rose for pull.
const SPELLS = {
  lift: { color: new THREE.Color(0x7ff5e3), name: 'Lift' },
  push: { color: new THREE.Color(0xffb35c), name: 'Push' },
  pull: { color: new THREE.Color(0xff7aa8), name: 'Pull' }
} as const;
const AIMING = new THREE.Color(0x97feed);

const CAMERA_PROBLEMS = {
  missing: 'No camera found.',
  blocked: 'The camera is blocked.',
  busy: 'Another app is using the camera.',
  tracking: 'Hand tracking could not load.'
};

const OBJECT_NAMES = { volleyball: 'ball', bat: 'bat' };
const START = { volleyball: new THREE.Vector3(-1.8, 3.5, -4), bat: new THREE.Vector3(1.8, 4.0, -4) };

// After the mouse, a finger or a key was used, the hand waits this long.
const POINTER_PRIORITY_MS = 1200;
// With nobody playing, the demo starts after this long.
const DEMO_AFTER_MS = 15000;
const FIRST_DEMO_MS = 1400;

const $ = (id: string) => document.getElementById(id)!;

function init() {
  const statusEl = $('status');
  let sceneManager: SceneManager;
  try {
    sceneManager = new SceneManager();
  } catch (err) {
    console.error(err);
    statusEl.textContent = 'This browser cannot show 3D graphics, which the game needs.';
    return;
  }

  const physicsEngine = new PhysicsEngine();
  const handTracker = new HandTracker();
  const handReader = new HandReader();
  const sound = new Sound();
  const spellButtons = [...document.querySelectorAll<HTMLButtonElement>('#spell-bar button')];
  const pointer = new PointerInput($('scene'), spellButtons);
  createRoomObjects(sceneManager.scene, physicsEngine);
  const objects = physicsEngine.getObjects();
  const byType = (type: PhysicalObject['type']) => objects.find((o) => o.type === type)!;

  const debugCanvas = $('debug-canvas') as HTMLCanvasElement;
  const debugCtx = debugCanvas.getContext('2d')!;
  const retryBtn = $('camera-retry-btn') as HTMLButtonElement;
  const ghost = $('ghost');
  const pips = [...document.querySelectorAll<HTMLElement>('#pips i')];

  // Sound starts with the first press or key, as browsers require
  const unlock = () => sound.unlock();
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  const soundBtn = $('sound-btn') as HTMLButtonElement;
  soundBtn.addEventListener('click', () => {
    sound.setMuted(!sound.muted);
    soundBtn.setAttribute('aria-pressed', String(!sound.muted));
    soundBtn.textContent = sound.muted ? 'Sound off' : 'Sound on';
  });

  // --- Camera. The game is playable with the pointer from the first frame. ---
  let camera: 'starting' | 'ready' | keyof typeof CAMERA_PROBLEMS = 'starting';

  const setCamera = (next: typeof camera) => {
    camera = next;
    document.body.classList.toggle('has-camera', next === 'ready');
    retryBtn.hidden = next === 'ready' || next === 'starting';
  };
  const startCamera = async () => {
    setCamera('starting');
    try {
      await handTracker.initialize(() => setCamera('missing'));
      setCamera('ready');
    } catch (err) {
      console.warn(err);
      setCamera(err instanceof CameraError ? err.problem : 'tracking');
    }
  };
  retryBtn.addEventListener('click', startCamera);
  startCamera();

  // --- Course ---
  let clearedGoalsCount = 0;
  let startedAt = performance.now();
  const showScore = () => {
    pips.forEach((pip, i) => pip.classList.toggle('lit', i < clearedGoalsCount));
    $('pips').setAttribute('aria-label', `Hoops cleared: ${clearedGoalsCount} of 3`);
  };
  const resetObjects = () => {
    for (const obj of objects) {
      obj.velocity.set(0, 0, 0);
      obj.position.copy(START[obj.type]);
      if (obj.type === 'bat') obj.mesh.rotation.set(0, 0, Math.PI / 8);
      obj.mesh.position.copy(obj.position);
    }
  };
  const resetCourse = (moveObjects: boolean) => {
    clearedGoalsCount = 0;
    showScore();
    $('victory-overlay').classList.remove('shown');
    sceneManager.resetGoals();
    if (moveObjects) resetObjects();
    startedAt = performance.now();
  };
  $('reset-btn').addEventListener('click', () => {
    resetCourse(true);
    sound.whoosh(0.2);
  });

  // --- Demo: the game plays itself until someone takes over ---
  const demo = new Demo({
    camera: sceneManager.getCamera(),
    ball: () => byType('volleyball').position,
    bat: () => byType('bat').position,
    hoop: (i) => sceneManager.getGoals()[i].position,
    reset: () => resetCourse(true),
  });
  let lastInput = -Infinity;
  const takeOver = (now: number) => {
    lastInput = now;
    if (!demo.active) return;
    demo.stop();
    document.body.classList.remove('demo');
    resetCourse(false);
  };

  let statusHtml = '';
  const setStatus = (html: string) => {
    if (html === statusHtml) return;
    statusHtml = html;
    statusEl.innerHTML = html;
  };

  const drawPreview = (frame: HandFrame, casting: boolean) => {
    const video = handTracker.getVideoElement();
    if (debugCanvas.width !== video.videoWidth || debugCanvas.height !== video.videoHeight) {
      debugCanvas.width = video.videoWidth;
      debugCanvas.height = video.videoHeight;
    }
    const { width, height } = debugCanvas;
    debugCtx.drawImage(video, 0, 0, width, height);
    if (!frame.landmarks) return;

    const points = frame.landmarks;
    debugCtx.strokeStyle = '#7ff5e3';
    debugCtx.lineWidth = 3;
    debugCtx.beginPath();
    for (const [start, end] of HAND_CONNECTIONS) {
      debugCtx.moveTo(points[start].x * width, points[start].y * height);
      debugCtx.lineTo(points[end].x * width, points[end].y * height);
    }
    debugCtx.stroke();

    // The index fingertip turns warm while a spell runs
    points.forEach((point, index) => {
      debugCtx.fillStyle = index === 8 && casting ? '#ffb35c' : '#ffffff';
      debugCtx.beginPath();
      debugCtx.arc(point.x * width, point.y * height, index === 8 ? 6 : 3, 0, 2 * Math.PI);
      debugCtx.fill();
    });
  };

  let lastTime = 0;
  let targetIdx = -1;
  let activeSpell: Spell = 'none';
  let lastHandTime = -Infinity;
  let pointerSeen = -Infinity;
  const shownAim: ScreenPoint = { x: 0.5, y: 0.6 };

  const loop = (timestamp: number) => {
    const dt = lastTime === 0 ? 0 : Math.min(0.1, (timestamp - lastTime) / 1000);
    lastTime = timestamp;

    // --- Input: the hand when there is one, else pointer or keys, else the demo ---
    pointer.update(dt, timestamp);
    const frame = handTracker.detect(timestamp);
    if (frame?.landmarks) handReader.update(frame.landmarks, frame.world, frame.aspect, timestamp);
    else if (frame) handReader.miss(timestamp);
    if (frame) drawPreview(frame, activeSpell !== 'none');

    const hand = camera === 'ready' && timestamp - pointer.lastUsed > POINTER_PRIORITY_MS
      ? handReader.current(timestamp)
      : null;
    // A press or a key takes over from the demo; only moving the mouse does not
    if (pointer.lastPressed > pointerSeen) {
      pointerSeen = pointer.lastPressed;
      takeOver(timestamp);
    }
    if (hand) takeOver(timestamp);

    const idleFor = timestamp - Math.max(lastInput, 0);
    if (!demo.active && idleFor > (lastInput < 0 ? FIRST_DEMO_MS : DEMO_AFTER_MS)) {
      demo.start();
      document.body.classList.add('demo');
    }
    demo.update(dt);

    if (hand) {
      lastHandTime = timestamp;
      // The camera is slower than the screen; ease between its frames.
      const ease = 1 - Math.exp(-dt / 0.025);
      shownAim.x += (hand.aim.x - shownAim.x) * ease;
      shownAim.y += (hand.aim.y - shownAim.y) * ease;
    } else if (demo.active) {
      shownAim.x = demo.aim.x;
      shownAim.y = demo.aim.y;
    } else if (pointer.lastUsed > lastHandTime) {
      shownAim.x = pointer.aim.x;
      shownAim.y = pointer.aim.y;
    }
    // Pointer controls step aside while a hand is playing
    document.body.classList.toggle('hand-playing', timestamp - lastHandTime < 2500 && lastHandTime > pointer.lastUsed);
    sceneManager.leanTowards(shownAim.x, shownAim.y);

    const spell = hand ? hand.spell : demo.active ? demo.spell : pointer.spell;

    // --- Aim ---
    const cam = sceneManager.getCamera();
    const aim = aimPoint(shownAim, cam);
    // A running spell keeps its object until it ends
    if (spell === 'none' || targetIdx === -1) {
      targetIdx = findTarget(aim, cam, objects, targetIdx);
    }
    const target = targetIdx === -1 ? null : objects[targetIdx];
    activeSpell = target ? spell : 'none';
    const color = activeSpell === 'none' ? AIMING : SPELLS[activeSpell].color;

    const aimDirection = aim.clone().sub(sceneManager.wandPivot).normalize();
    const wandDirection = aimDirection.clone();
    if (target) {
      wandDirection.lerp(target.position.clone().sub(sceneManager.wandPivot).normalize(), 0.65).normalize();
    }
    sceneManager.updateWand(wandDirection);
    sceneManager.updateTargetRing(target ? target.position : null, color);
    const wandTip = sceneManager.getWandTipPosition();

    sceneManager.castEffects(activeSpell, color, target, dt);
    sound.update(activeSpell, target ? target.velocity.length() : 0);

    for (const button of spellButtons) {
      button.classList.toggle('casting', button.dataset.spell === activeSpell);
    }

    // The ghost marks where the demo, the mouse or the keys aim
    const showGhost = !hand && (demo.active || timestamp - pointer.lastPressed < 4000);
    ghost.classList.toggle('shown', showGhost);
    ghost.classList.toggle('casting', activeSpell !== 'none');
    if (showGhost) ghost.style.transform = `translate(${shownAim.x * window.innerWidth}px, ${shownAim.y * window.innerHeight}px)`;

    // --- Words ---
    const object = target ? OBJECT_NAMES[target.type] : '';
    if (demo.active) {
      setStatus('<strong>Playing itself.</strong> Press and hold the ball to take over.');
    } else if (activeSpell === 'lift') {
      setStatus(`<strong>Lifting the ${object}.</strong> Carry it through a hoop.`);
    } else if (activeSpell !== 'none') {
      const verb = activeSpell === 'push' ? 'Pushing' : 'Pulling';
      const more = !hand ? '' : activeSpell === 'push' ? ' Move your hand closer for more.' : ' Move your hand back for more.';
      setStatus(`<strong>${verb} the ${object}.</strong>${more}`);
    } else if (hand) {
      setStatus(target
        ? `<strong>On the ${object}.</strong> Point to lift, two fingers to push, a fist to pull.`
        : '<strong>Move your hand to aim.</strong> Bring the wand onto the ball or the bat.');
    } else {
      const note = camera === 'starting' ? 'Starting the camera…'
        : camera === 'ready' ? 'Show one hand to the camera,'
        : CAMERA_PROBLEMS[camera];
      const how = camera === 'ready' ? 'or press and hold the ball or the bat.' : 'Press and hold the ball or the bat to play.';
      setStatus(`<strong>${note}</strong> ${how}`);
    }

    // --- Spells and world, in small steps so a slow frame plays the same ---
    const steps = Math.max(1, Math.ceil(dt / (1 / 60)));
    const newlyCleared: number[] = [];
    for (let k = 0; k < steps; k++) {
      const step = dt / steps;
      if (target && activeSpell !== 'none') {
        const strength = spellStrength(activeSpell, hand?.depthRatio ?? 1);
        if (activeSpell === 'lift') physicsEngine.applyHoverForce(target, aim, step);
        else if (activeSpell === 'pull') physicsEngine.applyPullForce(target, wandTip, strength, step);
        else physicsEngine.applyPushForce(target, aimDirection, strength, step);
      }
      physicsEngine.update(step);
      for (const hit of physicsEngine.impacts) {
        sceneManager.impact(hit.position, hit.speed);
        sound.thud(hit.speed);
      }
      newlyCleared.push(...sceneManager.checkGoalCollisions(objects));
    }
    for (const i of newlyCleared) {
      clearedGoalsCount += 1;
      sound.chime(i, clearedGoalsCount >= 3);
    }
    if (newlyCleared.length > 0) {
      showScore();
      if (clearedGoalsCount >= 3) {
        sceneManager.finale();
        if (!demo.active) {
          const seconds = (performance.now() - startedAt) / 1000;
          $('victory-time').textContent = `${seconds.toFixed(1)} seconds`;
          setTimeout(() => $('victory-overlay').classList.add('shown'), 900);
        }
      }
    }

    sceneManager.render(dt);
    requestAnimationFrame(loop);
  };

  requestAnimationFrame(loop);
}

function createRoomObjects(scene: THREE.Scene, physics: PhysicsEngine) {
  // A ball in bands of the room's colours
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b4f52';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#2bb3a6';
  ctx.fillRect(0, 44, 256, 40);
  ctx.fillStyle = '#e8fffb';
  ctx.fillRect(0, 38, 256, 5);
  ctx.fillRect(0, 85, 256, 5);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  const ballMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 48, 32),
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.35, metalness: 0.05 })
  );
  ballMesh.castShadow = true;
  ballMesh.position.copy(START.volleyball);
  scene.add(ballMesh);

  physics.addObject({
    id: 'volleyball',
    position: ballMesh.position,
    velocity: new THREE.Vector3(0, 0, 0),
    radius: 0.5,
    mass: 1.0,
    isStatic: false,
    mesh: ballMesh,
    type: 'volleyball'
  });

  // A bat with a faint glow
  const batMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.16, 1.8, 24),
    new THREE.MeshStandardMaterial({ color: 0x2b8f88, emissive: 0x0b4f52, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.6 })
  );
  batMesh.castShadow = true;
  batMesh.position.copy(START.bat);
  batMesh.rotation.z = Math.PI / 8;
  scene.add(batMesh);

  physics.addObject({
    id: 'cyber_bat',
    position: batMesh.position,
    velocity: new THREE.Vector3(0, 0, 0),
    radius: 0.45, // treated as a slightly flattened sphere
    mass: 2.2,
    isStatic: false,
    mesh: batMesh,
    type: 'bat'
  });
}

init();
