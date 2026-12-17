import { FACE_MODEL_URL } from '/config.js';

const FACE_API_SCRIPT = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/dist/face-api.js';

let scriptPromise = null;
let modelsPromise = null;

function loadFaceApiScript() {
  if (window.faceapi) return Promise.resolve(window.faceapi);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = FACE_API_SCRIPT;
    s.async = true;
    s.onload = () => {
      if (window.faceapi) resolve(window.faceapi);
      else reject(new Error('face-api failed to initialize'));
    };
    s.onerror = () => reject(new Error('Could not load face-api from CDN'));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export async function ensureFaceModels(onProgress) {
  if (modelsPromise) return modelsPromise;

  modelsPromise = (async () => {
    onProgress?.(10, 'Loading face engine…');
    const faceapi = await loadFaceApiScript();

    onProgress?.(35, 'Loading face detector…');
    await faceapi.nets.ssdMobilenetv1.loadFromUri(FACE_MODEL_URL);

    onProgress?.(65, 'Loading facial landmarks…');
    await faceapi.nets.faceLandmark68Net.loadFromUri(FACE_MODEL_URL);

    onProgress?.(90, 'Loading recognition model…');
    await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODEL_URL);

    onProgress?.(100, 'Face engine ready');
    return faceapi;
  })().catch((err) => {
    modelsPromise = null;
    throw err;
  });

  return modelsPromise;
}

// Downscale onto a temporary canvas ONLY for face detection so 20-50MP
// camera files never run out of RAM on an Android phone.
async function fileToDetectionCanvas(fileOrBlob, maxDim = 960) {
  const url = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Used during admin upload: returns array of 128-element float arrays (0 or more faces)
export async function extractAllFaceDescriptors(fileOrBlob) {
  const faceapi = await ensureFaceModels();
  const canvas = await fileToDetectionCanvas(fileOrBlob, 960);
  try {
    const options = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45 });
    const detections = await faceapi
      .detectAllFaces(canvas, options)
      .withFaceLandmarks()
      .withFaceDescriptors();

    return detections.map((d) => Array.from(d.descriptor));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

// Used by guest selfie scan: returns 128-element Float32Array of the primary face
export async function extractSelfieDescriptor(fileOrBlob, onProgress) {
  const faceapi = await ensureFaceModels(onProgress);
  onProgress?.(92, 'Analyzing your selfie…');
  const canvas = await fileToDetectionCanvas(fileOrBlob, 720);
  try {
    const options = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 });
    const detections = await faceapi
      .detectAllFaces(canvas, options)
      .withFaceLandmarks()
      .withFaceDescriptors();

    if (!detections.length) {
      throw new Error('No face detected. Try a clear, front-facing selfie in good lighting.');
    }

    // Pick the largest / most prominent face
    detections.sort((a, b) => {
      const areaA = a.detection.box.width * a.detection.box.height;
      const areaB = b.detection.box.width * b.detection.box.height;
      return areaB - areaA;
    });

    onProgress?.(100, 'Face scanned!');
    return detections[0].descriptor;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

// Fast pure-JS Euclidean distance between two 128-D face descriptors
export function euclideanDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}
