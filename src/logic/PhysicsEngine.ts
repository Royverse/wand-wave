import * as THREE from 'three';

export interface PhysicalObject {
  id: string;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  radius: number;
  mass: number;
  isStatic: boolean;
  mesh: THREE.Mesh;
  type: 'volleyball' | 'bat';
}

export class PhysicsEngine {
  private objects: PhysicalObject[] = [];
  private gravity = new THREE.Vector3(0, -9.8, 0);
  private dragCoefficient = 0.98; // Air resistance dampening
  
  // Room boundary dimensions
  private minX = -6;
  private maxX = 6;
  private minY = 0.1; // Floor level
  private maxY = 8;
  private minZ = -8;
  private maxZ = 2; // Closer to camera

  /** Hits on the floor and walls during the last update, by speed into the surface. */
  public impacts: { position: THREE.Vector3; speed: number }[] = [];

  public addObject(obj: PhysicalObject) {
    this.objects.push(obj);
  }

  public getObjects(): PhysicalObject[] {
    return this.objects;
  }

  public update(dt: number) {
    this.impacts.length = 0;
    if (dt <= 0) return;
    // Cap dt to prevent massive physics jumps on frame stutter
    const clampedDt = Math.min(dt, 0.03);

    for (let i = 0; i < this.objects.length; i++) {
      const obj = this.objects[i];
      if (obj.isStatic) continue;

      // 1. Apply Gravity
      obj.velocity.addScaledVector(this.gravity, clampedDt);

      // 2. Apply Air Drag
      obj.velocity.multiplyScalar(Math.pow(this.dragCoefficient, clampedDt * 60));

      // 3. Update Position
      obj.position.addScaledVector(obj.velocity, clampedDt);

      // 4. Handle Room Boundary Collisions (Bouncing off walls)
      const elasticity = 0.7; // Bounce dampening
      const before = obj.velocity.clone();

      // Floor
      if (obj.position.y - obj.radius < this.minY) {
        obj.position.y = this.minY + obj.radius;
        obj.velocity.y = -obj.velocity.y * elasticity;
        // Friction on floor
        const friction = Math.pow(0.9, clampedDt * 60);
        obj.velocity.x *= friction;
        obj.velocity.z *= friction;
      }
      // Ceiling
      if (obj.position.y + obj.radius > this.maxY) {
        obj.position.y = this.maxY - obj.radius;
        obj.velocity.y = -obj.velocity.y * elasticity;
      }
      // Left/Right walls (X)
      if (obj.position.x - obj.radius < this.minX) {
        obj.position.x = this.minX + obj.radius;
        obj.velocity.x = -obj.velocity.x * elasticity;
      }
      if (obj.position.x + obj.radius > this.maxX) {
        obj.position.x = this.maxX - obj.radius;
        obj.velocity.x = -obj.velocity.x * elasticity;
      }
      // Back/Front walls (Z)
      if (obj.position.z - obj.radius < this.minZ) {
        obj.position.z = this.minZ + obj.radius;
        obj.velocity.z = -obj.velocity.z * elasticity;
      }
      if (obj.position.z + obj.radius > this.maxZ) {
        obj.position.z = this.maxZ - obj.radius;
        obj.velocity.z = -obj.velocity.z * elasticity;
      }

      const hit = before.sub(obj.velocity).length() / (1 + elasticity);
      if (hit > 0.5) this.impacts.push({ position: obj.position.clone(), speed: hit });

      // Sync 3D Mesh; the bat tumbles as it flies
      obj.mesh.position.copy(obj.position);
      if (obj.type === 'bat') {
        obj.mesh.rotation.z += obj.velocity.x * -0.6 * clampedDt;
        obj.mesh.rotation.x += obj.velocity.z * 0.6 * clampedDt;
      } else {
        obj.mesh.rotation.z -= obj.velocity.x * clampedDt / obj.radius;
        obj.mesh.rotation.x += obj.velocity.z * clampedDt / obj.radius;
      }
    }

    // 5. Handle Sphere-Sphere Elastic Collisions between objects
    this.handleObjectCollisions();
  }

  private handleObjectCollisions() {
    for (let i = 0; i < this.objects.length; i++) {
      for (let j = i + 1; j < this.objects.length; j++) {
        const objA = this.objects[i];
        const objB = this.objects[j];

        const dist = objA.position.distanceTo(objB.position);
        const minDist = objA.radius + objB.radius;

        if (dist < minDist) {
          // Resolve overlap
          const overlap = minDist - dist;
          const normal = new THREE.Vector3().subVectors(objB.position, objA.position).normalize();

          // Push objects apart equally (or based on mass if dynamic)
          if (!objA.isStatic && !objB.isStatic) {
            objA.position.addScaledVector(normal, -overlap * 0.5);
            objB.position.addScaledVector(normal, overlap * 0.5);

            // Elastic collision physics (velocities exchange)
            const relativeVelocity = new THREE.Vector3().subVectors(objB.velocity, objA.velocity);
            const velAlongNormal = relativeVelocity.dot(normal);

            if (velAlongNormal < 0) {
              const restitution = 0.8;
              const impulseScalar = -(1 + restitution) * velAlongNormal / (1/objA.mass + 1/objB.mass);
              
              objA.velocity.addScaledVector(normal, -impulseScalar / objA.mass);
              objB.velocity.addScaledVector(normal, impulseScalar / objB.mass);
            }
          }
        }
      }
    }
  }

  // Spells. `strength` runs from 0 to 1.

  /** Draws the object to the target and holds it there. */
  public applyPullForce(obj: PhysicalObject, target: THREE.Vector3, strength: number, dt: number) {
    const clampedDt = Math.min(dt, 0.03);
    obj.velocity.addScaledVector(this.gravity, -clampedDt);

    // Aim for a speed that eases off near the target, so it never swings past.
    const wanted = new THREE.Vector3().subVectors(target, obj.position).multiplyScalar(4);
    wanted.clampLength(0, 14 * strength);
    obj.velocity.lerp(wanted, 1 - Math.exp(-7 * clampedDt));
  }

  /** Floats the object to the target on a damped spring. */
  public applyHoverForce(obj: PhysicalObject, target: THREE.Vector3, dt: number) {
    const clampedDt = Math.min(dt, 0.03);
    obj.velocity.addScaledVector(this.gravity, -clampedDt);
    obj.velocity.addScaledVector(new THREE.Vector3().subVectors(target, obj.position), 45 * clampedDt);
    obj.velocity.multiplyScalar(Math.exp(-10 * clampedDt));
  }

  /** Drives the object away along the aim. */
  public applyPushForce(obj: PhysicalObject, direction: THREE.Vector3, strength: number, dt: number) {
    const clampedDt = Math.min(dt, 0.03);
    obj.velocity.addScaledVector(direction, 70 * strength * clampedDt);
  }
}
