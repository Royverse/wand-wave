import { HandLandmarker, FilesetResolver, type Landmark, type NormalizedLandmark } from "@mediapipe/tasks-vision";

export type CameraProblem = 'missing' | 'blocked' | 'busy' | 'tracking';

/** Thrown when hand tracking cannot start; `problem` says why in one word. */
export class CameraError extends Error {
  public readonly problem: CameraProblem;

  constructor(problem: CameraProblem, cause: unknown) {
    super(`Hand tracking is unavailable: ${problem}`, { cause });
    this.problem = problem;
  }
}

export interface HandFrame {
  /** Null when no hand is in the picture. */
  landmarks: NormalizedLandmark[] | null;
  world: Landmark[] | null;
  aspect: number;
}

export class HandTracker {
  private videoElement: HTMLVideoElement;
  private handLandmarker: HandLandmarker | null = null;
  private isCameraReady = false;
  private lastVideoTime = -1;
  private lastTimestamp = 0;

  constructor() {
    this.videoElement = document.createElement("video");
    this.videoElement.playsInline = true;
    this.videoElement.muted = true;
  }

  /** `onEnded` runs if the camera is unplugged or taken away later. */
  public async initialize(onEnded: () => void): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 }
        }
      });
    } catch (error) {
      const name = (error as Error)?.name;
      throw new CameraError(
        name === "NotAllowedError" || name === "SecurityError" ? "blocked"
          : name === "NotReadableError" || name === "AbortError" ? "busy"
          : "missing",
        error
      );
    }

    try {
      this.videoElement.srcObject = stream;
      await Promise.all([this.videoElement.play(), this.loadModel()]);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      this.videoElement.srcObject = null;
      throw new CameraError("tracking", error);
    }

    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      this.isCameraReady = false;
      onEnded();
    });
    this.isCameraReady = true;
  }

  private async loadModel(): Promise<void> {
    if (this.handLandmarker) return;
    const vision = await FilesetResolver.forVisionTasks(
      // Same release as the bundled JS: "@latest" moved to 1.x while the
      // bundle is 0.10, and MediaPipe needs the two to match.
      `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${__MEDIAPIPE_VERSION__}/wasm`
    );
    this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
        delegate: "GPU"
      },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.35,
      minHandPresenceConfidence: 0.35,
      minTrackingConfidence: 0.35
    });
  }

  /** Reads the hand from the newest camera frame; null if there is no new frame. */
  public detect(now: number): HandFrame | null {
    const video = this.videoElement;
    if (!this.handLandmarker || !this.isCameraReady || !video.videoWidth) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;

    // The tracker wants whole, always-increasing milliseconds.
    this.lastTimestamp = Math.max(this.lastTimestamp + 1, Math.round(now));
    const results = this.handLandmarker.detectForVideo(video, this.lastTimestamp);
    return {
      landmarks: results.landmarks?.[0] ?? null,
      world: results.worldLandmarks?.[0] ?? null,
      aspect: video.videoWidth / video.videoHeight
    };
  }

  public getVideoElement(): HTMLVideoElement {
    return this.videoElement;
  }
}
