const TARGET_SAMPLE_RATE = 16000;
const MAX_DURATION_MS = 30000;

function writeWavHeader(view, sampleCount, sampleRate) {
  const byteLength = sampleCount * 2;
  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + byteLength, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  writeString(20, 1, true);
  writeString(22, 1, true);
  writeString(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  writeString(32, 2, true);
  writeString(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, byteLength, true);
}

function encodeMonoWav(float32Samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + float32Samples.length * 2);
  const view = new DataView(buffer);
  writeWavHeader(view, float32Samples.length, sampleRate);

  let offset = 44;
  for (let i = 0; i < float32Samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, float32Samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
      true,
    );
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function uint8ToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function blobTo16kMonoWavBase64(blob) {
  const audioCtx = new AudioContext();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    if (decoded.duration < 0.2) {
      return { empty: true };
    }

    const cappedDuration = Math.min(decoded.duration, MAX_DURATION_MS / 1000);
    const frameCount = Math.max(
      1,
      Math.ceil(cappedDuration * TARGET_SAMPLE_RATE),
    );
    const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);

    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);

    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    const wavBytes = encodeMonoWav(samples, TARGET_SAMPLE_RATE);

    return {
      empty: false,
      base64: uint8ToBase64(wavBytes),
      mimeType: "audio/wav",
    };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export class VoiceRecorder {
  constructor({ onAutoStop } = {}) {
    this.onAutoStop = onAutoStop;
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.autoStopTimer = null;
    this.isRecording = false;
    this.startedAt = 0;
  }

  async ensureMic() {
    if (this.stream && this.stream.active) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone recording is not supported in this browser.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
  }

  async start() {
    if (this.isRecording) return;
    await this.ensureMic();

    this.chunks = [];
    const options = { audioBitsPerSecond: 24000 };
    if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) {
      options.mimeType = "audio/webm;codecs=opus";
    } else if (MediaRecorder.isTypeSupported("audio/webm")) {
      options.mimeType = "audio/webm";
    }

    this.recorder = new MediaRecorder(this.stream, options);
    this.recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    this.isRecording = true;
    this.startedAt = performance.now();
    this.recorder.start();

    this.autoStopTimer = setTimeout(() => {
      if (this.isRecording && this.onAutoStop) {
        this.onAutoStop();
      }
    }, MAX_DURATION_MS);
  }

  async stop() {
    if (!this.isRecording || !this.recorder) {
      return { empty: true };
    }

    clearTimeout(this.autoStopTimer);
    this.autoStopTimer = null;
    this.isRecording = false;
    const elapsedMs = performance.now() - this.startedAt;

    const recorder = this.recorder;
    const blob = await new Promise((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(this.chunks, { type: recorder.mimeType || "audio/webm" }));
      };
      recorder.stop();
    });

    if (elapsedMs < 200 || !blob || blob.size < 400) {
      return { empty: true };
    }

    // Send compact Opus/WebM directly without client-side AudioContext decoding/resampling
    if ((blob.type || "").toLowerCase().includes("webm")) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return {
        empty: false,
        base64: uint8ToBase64(bytes),
        mimeType: "audio/webm",
      };
    }

    return blobTo16kMonoWavBase64(blob);
  }
}
