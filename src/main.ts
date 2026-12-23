import * as THREE from 'three';
import { CameraError, HandTracker, type HandFrame } from './cv/HandTracker';
import { SceneManager } from './3d/SceneManager';
import { HandReader, aimPoint, findTarget, spellStrength, type ScreenPoint, type Spell } from './logic/GestureMath';
import { PointerInput } from './logic/PointerInput';
import { PhysicsEngine } from './logic/PhysicsEngine';

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [9, 10], [10, 11], [11, 12],          // Middle
  [13, 14], [14, 15], [15, 16],         // Ring
  [0, 17], [17, 18], [18, 19], [19, 20], // Pinky
  [5, 9], [9, 13], [13, 17]             // Palm base
];

const SPELLS = {
  lift: { card: 'card-leviosa', color: 0x97FEED, name: 'Leviosa' },
  push: { card: 'card-depulso', color: 0x35A29F, name: 'Depulso' },
  pull: { card: 'card-accio', color: 0xe0fffa, name: 'Accio' }
} as const;

const CAMERA_PROBLEMS = {
  missing: 'No camera found.',
  blocked: 'The camera is blocked.',
  busy: 'Another app is using the camera.',
  tracking: 'Hand tracking could not load.'
};

const OBJECT_NAMES = { volleyball: 'ball', bat: 'bat' };

// After the mouse, a finger or a key was used, the hand waits this long.
const POINTER_PRIORITY_MS = 1200;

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
  const pointer = new PointerInput(
    $('scene'),
    [...document.querySelectorAll<HTMLButtonElement>('#spell-bar button')]
  );
  createRoomObjects(sceneManager.scene, physicsEngine);

  const debugCanvas = $('debug-canvas') as HTMLCanvasElement;
  const debugCtx = debugCanvas.getContext('2d')!;
  const retryBtn = $('camera-retry-btn') as HTMLButtonElement;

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

  // --- Score ---
  let clearedGoalsCount = 0;
  const showScore = () => {
    $('score-status').innerText = `Hoops cleared: ${clearedGoalsCount} / 3`;
  };

  $('reset-btn').addEventListener('click', () => {
    clearedGoalsCount = 0;
    showScore();
    $('victory-overlay').style.display = 'none';
    sceneManager.resetGoals();

    physicsEngine.getObjects().forEach(obj => {
      obj.velocity.set(0, 0, 0);
      if (obj.type === 'volleyball') {
        obj.position.set(-1.8, 3.5, -4);
      } else if (obj.type === 'bat') {
        obj.position.set(1.8, 4.0, -4);
        obj.mesh.rotation.set(0, 0, Math.PI / 8);
      }
      obj.mesh.position.copy(obj.position);
    });
  });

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
    debugCtx.strokeStyle = '#00ffcc';
    debugCtx.lineWidth = 3;
    debugCtx.beginPath();
    for (const [start, end] of HAND_CONNECTIONS) {
      debugCtx.moveTo(points[start].x * width, points[start].y * height);
      debugCtx.lineTo(points[end].x * width, points[end].y * height);
    }
    debugCtx.stroke();

    // The index fingertip turns from pink to mint while a spell is running
    points.forEach((point, index) => {
      debugCtx.fillStyle = index === 8 && !casting ? '#ff0055' : '#00ffff';
      debugCtx.beginPath();
      debugCtx.arc(point.x * width, point.y * height, index === 8 ? 6 : 4, 0, 2 * Math.PI);
      debugCtx.fill();
    });
  };

  let lastTime = 0;
  let targetIdx = -1;
  let activeSpell: Spell = 'none';
  let lastHandTime = -Infinity;
  const shownAim: ScreenPoint = { x: 0.5, y: 0.5 };

  const loop = (timestamp: number) => {
    const dt = lastTime === 0 ? 0 : (timestamp - lastTime) / 1000;
    lastTime = timestamp;

    // --- Input: the hand when there is one, else pointer or keys ---
    pointer.update(dt, timestamp);
    const frame = handTracker.detect(timestamp);
    if (frame?.landmarks) handReader.update(frame.landmarks, frame.world, frame.aspect, timestamp);
    else if (frame) handReader.miss(timestamp);
    if (frame) drawPreview(frame, activeSpell !== 'none');

    const hand = camera === 'ready' && timestamp - pointer.lastUsed > POINTER_PRIORITY_MS
      ? handReader.current(timestamp)
      : null;
    if (hand) {
      lastHandTime = timestamp;
      // The camera is slower than the screen; ease between its frames.
      const ease = 1 - Math.exp(-dt / 0.025);
      shownAim.x += (hand.aim.x - shownAim.x) * ease;
      shownAim.y += (hand.aim.y - shownAim.y) * ease;
    } else if (pointer.lastUsed > lastHandTime) {
      shownAim.x = pointer.aim.x;
      shownAim.y = pointer.aim.y;
    }
    // Pointer controls step aside while a hand is playing
    document.body.classList.toggle('hand-playing', timestamp - lastHandTime < 2500 && lastHandTime > pointer.lastUsed);

    const spell = hand ? hand.spell : pointer.spell;

    // --- Aim ---
    const objects = physicsEngine.getObjects();
    const aim = aimPoint(shownAim, sceneManager.getCamera());
    // A running spell keeps its object until it ends
    if (spell === 'none' || targetIdx === -1) {
      targetIdx = findTarget(aim, sceneManager.getCamera(), objects, targetIdx);
    }
    const target = targetIdx === -1 ? null : objects[targetIdx];
    activeSpell = target ? spell : 'none';

    const aimDirection = aim.clone().sub(sceneManager.wandPivot).normalize();
    const wandDirection = aimDirection.clone();
    if (target) {
      wandDirection.lerp(target.position.clone().sub(sceneManager.wandPivot).normalize(), 0.65).normalize();
    }
    sceneManager.updateWand(wandDirection);
    sceneManager.updateTargetRing(target ? target.position : null);
    const wandTip = sceneManager.getWandTipPosition();
    sceneManager.updateAimLaser(target ? Math.max(0.1, wandTip.distanceTo(target.position) - target.radius) : null);

    // --- Spells ---
    if (target && activeSpell !== 'none') {
      const strength = spellStrength(activeSpell, hand?.depthRatio ?? 1);
      if (activeSpell === 'lift') physicsEngine.applyHoverForce(target, aim, dt);
      else if (activeSpell === 'pull') physicsEngine.applyPullForce(target, wandTip, strength, dt);
      else physicsEngine.applyPushForce(target, aimDirection, strength, dt);

      const { color } = SPELLS[activeSpell];
      sceneManager.triggerSpell(color, activeSpell === 'lift');
      sceneManager.triggerObjectAura(target.position, color);
    }

    for (const [id, { card }] of Object.entries(SPELLS)) {
      $(card).classList.toggle('casting', id === activeSpell);
    }

    // --- Words ---
    const object = target ? OBJECT_NAMES[target.type] : '';
    if (activeSpell === 'lift') {
      setStatus(`<strong>Leviosa: lifting the ${object}.</strong><br/>Carry it through a hoop.`);
    } else if (activeSpell !== 'none') {
      const verb = activeSpell === 'push' ? 'pushing' : 'pulling';
      const more = !hand ? '' : activeSpell === 'push' ? 'Move your hand closer for more.' : 'Move your hand back for more.';
      setStatus(`<strong>${SPELLS[activeSpell].name}: ${verb} the ${object}.</strong><br/>${more}`);
    } else if (hand) {
      setStatus(target
        ? `<strong>Aiming at the ${object}.</strong><br/>Point to lift, two fingers to push, fist to pull.`
        : '<strong>Move your hand to aim.</strong><br/>Bring the beam onto the ball or the bat.');
    } else {
      const note = camera === 'starting' ? 'Starting the camera…'
        : camera === 'ready' ? 'Show one hand to the camera.'
        : CAMERA_PROBLEMS[camera];
      const how = camera === 'ready' ? 'Or press and hold the ball or the bat.' : 'You can play without it: press and hold the ball or the bat.';
      setStatus(`<strong>${note}</strong><br/>${how}`);
    }

    // --- World ---
    physicsEngine.update(dt);

    const newlyCleared = sceneManager.checkGoalCollisions(objects);
    if (newlyCleared.length > 0) {
      clearedGoalsCount += newlyCleared.length;
      showScore();
      if (clearedGoalsCount >= 3) $('victory-overlay').style.display = 'flex';
    }

    sceneManager.render();
    requestAnimationFrame(loop);
  };

  requestAnimationFrame(loop);
}

function createRoomObjects(scene: THREE.Scene, physics: PhysicsEngine) {
  // 1. Create a beautiful striped Volleyball (Sphere)
  const ballGeo = new THREE.SphereGeometry(0.5, 32, 32);
  
  // Custom canvas-drawn striped texture for a premium volleyball design matching the custom palette
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0B666A'; // Deep Teal Base
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#35A29F'; // Teal Cyan Stripe
  ctx.fillRect(0, 42, 128, 42);
  ctx.fillStyle = '#97FEED'; // Electric Mint Accents
  ctx.fillRect(0, 0, 128, 10);
  ctx.fillRect(0, 84, 128, 10);

  const texture = new THREE.CanvasTexture(canvas);
  const ballMat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.3,
    metalness: 0.1
  });

  const ballMesh = new THREE.Mesh(ballGeo, ballMat);
  ballMesh.castShadow = true;
  ballMesh.receiveShadow = true;
  ballMesh.position.set(-1.8, 3.5, -4);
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

  // 2. Create a glowing/premium Cyber Baseball Bat (Cylinder)
  const batGeo = new THREE.CylinderGeometry(0.08, 0.16, 1.8, 16);
  const batMat = new THREE.MeshStandardMaterial({
    color: 0x35A29F, // Teal Cyan
    emissive: 0x0B666A, // Deep Teal glow
    emissiveIntensity: 0.8,
    roughness: 0.4,
    metalness: 0.7
  });
  
  const batMesh = new THREE.Mesh(batGeo, batMat);
  batMesh.castShadow = true;
  batMesh.receiveShadow = true;
  batMesh.position.set(1.8, 4.0, -4);
  batMesh.rotation.z = Math.PI / 8; // start with slight tilt
  scene.add(batMesh);

  physics.addObject({
    id: 'cyber_bat',
    position: batMesh.position,
    velocity: new THREE.Vector3(0, 0, 0),
    radius: 0.45, // bounding cylinder treated as slightly flattened sphere bounds
    mass: 2.2,
    isStatic: false,
    mesh: batMesh,
    type: 'bat'
  });
}

init();
