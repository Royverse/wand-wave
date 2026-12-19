import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// MediaPipe's wasm must be the same release as the bundled @mediapipe/tasks-vision
// JS. Read the installed version so the CDN path follows `npm install`.
const mediapipeVersion: string = JSON.parse(
  readFileSync(new URL('./node_modules/@mediapipe/tasks-vision/package.json', import.meta.url), 'utf8'),
).version;

export default defineConfig({
  base: '/wonderwave/',
  define: {
    __MEDIAPIPE_VERSION__: JSON.stringify(mediapipeVersion),
  },
});
