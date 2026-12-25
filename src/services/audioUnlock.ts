let sharedAudioCtx: AudioContext | null = null;
let speechPrimed = false;

let activeTtsSource: AudioBufferSourceNode | null = null;
let activeTtsResolve: (() => void) | null = null;

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: {
    type: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';
  };
}

export function getSharedAudioContext(): AudioContext {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  // Always use the device's native hardware sample rate — forcing a custom rate breaks iOS WebKit
  sharedAudioCtx = new AudioCtx();
  return sharedAudioCtx;
}

export function unlockMobileAudio(
  mode: 'playback' | 'play-and-record' = 'playback'
): AudioContext {
  // 1. iOS 17+ Safari AudioSession: allow playback through loudspeaker even if physical Silent switch is ON
  try {
    if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
      const nav = navigator as NavigatorWithAudioSession;
      if (nav.audioSession) {
        nav.audioSession.type = mode;
      }
    }
  } catch {
    // Ignore unsupported audioSession errors
  }

  // 2. Lazily create/reuse single shared AudioContext and resume synchronously within user gesture
  const ctx = getSharedAudioContext();
  if (ctx.state !== 'running') {
    void ctx.resume().catch(() => {});
  }

  // 3. Play 1-frame silent buffer to unlock iOS WebAudio hardware immediately
  try {
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Ignore silent buffer unlock error
  }

  // 4. Prime Web Speech API on first gesture
  if (!speechPrimed && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    speechPrimed = true;
    try {
      const primer = new SpeechSynthesisUtterance('');
      primer.volume = 0;
      window.speechSynthesis.speak(primer);
      window.speechSynthesis.resume();
    } catch {
      // Ignore speechSynthesis priming error
    }
  }

  return ctx;
}

export function resetAudioSession(): void {
  try {
    if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
      const nav = navigator as NavigatorWithAudioSession;
      if (nav.audioSession) {
        nav.audioSession.type = 'auto';
      }
    }
  } catch {
    // Ignore unsupported audioSession errors
  }
}

export function playConnectChime(): void {
  try {
    const ctx = getSharedAudioContext();
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime + 0.01;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.015);
    gain.gain.setValueAtTime(0.12, now + 0.09);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    gain.connect(ctx.destination);

    // Subtle two-note studio chime: 523Hz -> 659Hz over 0.14s total
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(523, now);
    osc1.connect(gain);
    osc1.start(now);
    osc1.stop(now + 0.07);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(659, now + 0.065);
    osc2.connect(gain);
    osc2.start(now + 0.065);
    osc2.stop(now + 0.14);
  } catch {
    // Ignore chime playback error
  }
}

export function stopActiveTtsPlayback(): void {
  if (activeTtsSource) {
    try {
      activeTtsSource.onended = null;
      activeTtsSource.stop();
      activeTtsSource.disconnect();
    } catch {
      // Ignore already stopped source
    }
    activeTtsSource = null;
  }
  if (activeTtsResolve) {
    const resolve = activeTtsResolve;
    activeTtsResolve = null;
    resolve();
  }
}

export function decodePcm16Base64ToFloat32(base64Data: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64Data);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(len / 2);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    float32[i] = int16 / 32768;
  }
  return float32;
}

export async function playPcm24kBase64(
  base64Data: string,
  sampleRate = 24000
): Promise<void> {
  stopActiveTtsPlayback();

  const float32 = decodePcm16Base64ToFloat32(base64Data);
  if (float32.length === 0) return;

  const ctx = getSharedAudioContext();
  if (ctx.state !== 'running') {
    await ctx.resume().catch(() => {});
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        if (activeTtsSource === source) {
          activeTtsSource = null;
        }
        if (activeTtsResolve === finish) {
          activeTtsResolve = null;
        }
        resolve();
      }
    };

    const buffer = ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gainNode = ctx.createGain();
    gainNode.gain.value = 1.35;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    activeTtsSource = source;
    activeTtsResolve = finish;

    source.onended = () => {
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      finish();
    };

    try {
      source.start(0);
    } catch {
      finish();
    }
  });
}

export async function playAudioBase64(
  base64Data: string,
  mimeType?: string
): Promise<void> {
  if (!base64Data) return;

  if (mimeType && /wav|mpeg|mp3|ogg|mp4|webm|aac|flac/i.test(mimeType)) {
    stopActiveTtsPlayback();

    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytes.length === 0) return;

    const ctx = getSharedAudioContext();
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
    }

    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));

    return new Promise<void>((resolve) => {
      let settled = false;
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;

      const gainNode = ctx.createGain();
      gainNode.gain.value = 1.35;

      const finish = () => {
        if (!settled) {
          settled = true;
          if (activeTtsSource === source) {
            activeTtsSource = null;
          }
          if (activeTtsResolve === finish) {
            activeTtsResolve = null;
          }
          resolve();
        }
      };

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      stopActiveTtsPlayback();
      activeTtsSource = source;
      activeTtsResolve = finish;

      source.onended = () => {
        try {
          source.disconnect();
          gainNode.disconnect();
        } catch {
          // Ignore disconnect error
        }
        finish();
      };

      try {
        source.start(0);
      } catch {
        finish();
      }
    });
  }

  let parsedRate = 24000;
  if (mimeType) {
    const match = mimeType.match(/rate=(\d+)/i);
    if (match) {
      const rate = Number.parseInt(match[1], 10);
      if (Number.isFinite(rate) && rate >= 8000 && rate <= 96000) {
        parsedRate = rate;
      }
    }
  }
  return playPcm24kBase64(base64Data, parsedRate);
}
