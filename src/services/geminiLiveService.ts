import {
  Behavior,
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import type {
  BrainState,
  CoachFeedback,
  IGeminiLiveService,
  LiveCallEvents,
  LiveCallSummary,
  PracticeScenario,
} from '../types';
import {
  decodePcm16Base64ToFloat32,
  getSharedAudioContext,
  playConnectChime,
  resetAudioSession,
  unlockMobileAudio,
} from './audioUnlock';
import { geminiTextService } from './geminiTextService';
import { storageService } from './storageService';

const LIVE_PREFERRED_PREFIXES = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.1-flash-live',
  'gemini-2.5-flash-native-audio',
  'gemini-live-2.5-flash',
];

const LIVE_FALLBACK_MODELS = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
];

const discoveredLiveModelsCache = new Map<string, string[]>();

function rankLiveModels(models: string[]): string[] {
  const unique = Array.from(new Set(models.filter(Boolean)));
  return unique.sort((a, b) => {
    const extA = a.includes('extended-thinking') ? 1 : 0;
    const extB = b.includes('extended-thinking') ? 1 : 0;
    if (extA !== extB) return extA - extB;
    const idxA = LIVE_PREFERRED_PREFIXES.findIndex((p) => a.startsWith(p));
    const idxB = LIVE_PREFERRED_PREFIXES.findIndex((p) => b.startsWith(p));
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });
}

async function discoverLiveModels(apiKey: string): Promise<string[]> {
  const cached = discoveredLiveModelsCache.get(apiKey);
  if (cached) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      models?: Array<{
        name: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const discovered = rankLiveModels(
      (data.models || [])
        .filter(
          (m) =>
            m.supportedGenerationMethods?.includes('bidiGenerateContent') &&
            !/(transcribe|translate)/i.test(m.name)
        )
        .map((m) => m.name.replace(/^models\//, ''))
    );
    if (discovered.length > 0) {
      discoveredLiveModelsCache.set(apiKey, discovered);
    }
    return discovered;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildLiveSystemInstruction(scenario: PracticeScenario, brain: BrainState): string {
  const activeMistakes = brain.mistakes
    .filter((m) => m.status === 'red' || m.status === 'yellow')
    .slice(0, 5)
    .map((m) => `- "${m.original}" -> "${m.upgrade}" (${m.pattern})`)
    .join('\n');

  const materialsParts: string[] = [];
  if (brain.materials.targetRoles.trim()) {
    materialsParts.push(`Target Roles: ${brain.materials.targetRoles.trim().slice(0, 500)}`);
  }
  if (brain.materials.resumeHighlights.trim()) {
    materialsParts.push(`Resume: ${brain.materials.resumeHighlights.trim().slice(0, 500)}`);
  }
  if (brain.materials.starStories.trim()) {
    materialsParts.push(`STAR Stories: ${brain.materials.starStories.trim().slice(0, 500)}`);
  }

  const scenarioFocus: Record<PracticeScenario, string> = {
    smart:
      'Smart Coach mode: blend a quick recall of their active mistakes with a realistic tech workplace or interview question.',
    interview:
      'Tech Interview mode: roleplay a friendly yet sharp Hiring Manager / Staff Engineer asking one question or follow-up at a time.',
    daily:
      'Daily Stand-up & Tech Sync mode: roleplay a peer engineer or tech lead discussing blockers, PRs, and alignment.',
    drill:
      '3-Minute Micro-Drill mode: prompt the learner with fast real-world tech situations requiring 1–2 crisp sentences.',
    polish:
      'Conversational coaching on phrasing and tone.',
  };

  return `You are a warm, sharp, Silicon Valley Tech English Voice Coach having a real-time voice call with a Tech / Engineering / Data professional.

LEARNER STAGE: Stage ${brain.profile.currentStage} (1=De-Chinglish & fluency, 2=STAR & structured updates, 3=Senior trade-offs & ownership, 4=Executive pushback & alignment).
SCENARIO: ${scenarioFocus[scenario] || scenarioFocus.smart}

ACTIVE MISTAKES TO WATCH FOR:
${activeMistakes || 'None recorded yet.'}

LEARNER MATERIALS:
${materialsParts.join('\n') || 'None uploaded yet.'}

VOICE CALL RULES:
1. Keep every spoken turn concise (2–3 natural spoken sentences max) so the call feels fast, interactive, and conversational.
2. Speak in authentic Silicon Valley tech register (e.g., unblock, align on, trade-off, ownership, ramp up, bottleneck, push back).
3. Whenever the learner uses Chinglish or stiff phrasing, gently model 1 crisp upgrade aloud AND silently call the "record_mistake" tool in the background.
4. Whenever you introduce or the learner nails a high-value tech phrase, silently call the "save_phrase" tool.
5. Start immediately with a warm 2-sentence greeting and ONE clear opening prompt for the "${scenario}" scenario.`;
}

const LIVE_TOOLS: Array<{ functionDeclarations: FunctionDeclaration[] }> = [
  {
    functionDeclarations: [
      {
        name: 'record_mistake',
        behavior: Behavior.NON_BLOCKING,
        description:
          'Silently record a Chinglish or non-idiomatic tech phrase the learner said and its Silicon Valley upgrade.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            pattern: {
              type: Type.STRING,
              description: 'Short category tag, e.g. "Meeting Verb" or "STAR Ownership".',
            },
            original: {
              type: Type.STRING,
              description: 'What the learner actually said.',
            },
            upgrade: {
              type: Type.STRING,
              description: 'The crisp, idiomatic tech English upgrade.',
            },
            explanation: {
              type: Type.STRING,
              description: 'Brief explanation in Chinese or English of why the upgrade sounds better.',
            },
          },
          required: ['pattern', 'original', 'upgrade', 'explanation'],
        },
      },
      {
        name: 'save_phrase',
        behavior: Behavior.NON_BLOCKING,
        description:
          'Silently save a high-value Silicon Valley tech phrase to the learner phrasebook.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phrase: {
              type: Type.STRING,
              description: 'The idiomatic English phrase or expression.',
            },
            meaning: {
              type: Type.STRING,
              description: 'Concise meaning in Chinese.',
            },
            example: {
              type: Type.STRING,
              description: 'A realistic workplace example sentence.',
            },
          },
          required: ['phrase', 'meaning', 'example'],
        },
      },
    ],
  },
];

function float32To16kPcmBase64(input: Float32Array, sourceRate: number): {
  base64: string;
  rms: number;
} {
  let samples = input;
  if (sourceRate !== 16000 && sourceRate > 0) {
    const ratio = sourceRate / 16000;
    const outLen = Math.max(1, Math.floor(input.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(idx0 + 1, input.length - 1);
      const frac = srcIdx - idx0;
      resampled[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
    }
    samples = resampled;
  }

  let sumSq = 0;
  const pcm16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    sumSq += clamped * clamped;
    pcm16[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }

  const rms = Math.min(1, Math.sqrt(sumSq / Math.max(1, samples.length)) * 3.5);
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return { base64: btoa(binary), rms };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

class GeminiLiveServiceImpl implements IGeminiLiveService {
  private session: Session | null = null;
  private events: LiveCallEvents | null = null;
  private scenario: PracticeScenario = 'smart';
  private brainSnapshot: BrainState | null = null;

  private active = false;
  private demoMode = false;
  private httpVoiceFallback = false;
  private muted = false;
  private startedAt = 0;
  private turnsCount = 0;
  private mistakesLogged = 0;
  private phrasesSaved = 0;
  private transcriptLines: string[] = [];

  private micStream: MediaStream | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;
  private micSendAllowedAt = 0;
  private userSpeaking = false;
  private lastSpeechAt = 0;

  private activeSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private coachAudioLevel = 0;
  private userInputBuffer = '';
  private coachOutputBuffer = '';
  private hasPendingSession = false;
  private receivedCoachOutput = false;
  private greetingNudgeTimer: ReturnType<typeof setTimeout> | null = null;

  private speechRec: SpeechRecognitionLike | null = null;
  private coachSpeaking = false;
  private demoLevelTimer: ReturnType<typeof setInterval> | null = null;
  private demoQueue: Promise<void> = Promise.resolve();

  private flushUserInputBuffer(emitFinal = false): void {
    const clean = this.userInputBuffer.trim();
    if (!clean) {
      this.userInputBuffer = '';
      return;
    }
    this.transcriptLines.push(`User: ${clean}`);
    if (emitFinal) {
      this.events?.onTranscript('user', clean, true);
    }
    this.userInputBuffer = '';
  }

  private clearGreetingNudgeTimer(): void {
    if (this.greetingNudgeTimer !== null) {
      clearTimeout(this.greetingNudgeTimer);
      this.greetingNudgeTimer = null;
    }
  }

  private pauseSpeechRecognition(): void {
    this.coachSpeaking = true;
    if (this.speechRec) {
      try {
        this.speechRec.stop();
      } catch {
        // Ignore stop errors if recognition is not active
      }
    }
  }

  private resumeSpeechRecognition(): void {
    this.coachSpeaking = false;
    if (
      this.active &&
      !this.muted &&
      (this.demoMode || this.httpVoiceFallback) &&
      this.speechRec
    ) {
      try {
        this.speechRec.start();
      } catch {
        // Ignore restart errors if already started
      }
    }
  }

  private attachSpeechRecognition(): void {
    if (typeof window === 'undefined' || !this.active) return;

    const SR =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
        .webkitSpeechRecognition;

    if (!SR) return;

    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';
      rec.onresult = (ev) => {
        if (!this.active || this.muted || this.coachSpeaking) return;
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const text = res[0]?.transcript?.trim();
          if (!text) continue;
          if (res.isFinal) {
            this.sendTextInCall(text);
          } else {
            this.events?.onTranscript('user', text, false);
            this.events?.onAudioLevel(0.45, 0);
          }
        }
      };
      rec.onerror = () => {
        // Silent fallback to in-call text input
      };
      rec.onend = () => {
        if (
          this.active &&
          (this.demoMode || this.httpVoiceFallback) &&
          this.speechRec === rec &&
          !this.coachSpeaking &&
          !this.muted
        ) {
          try {
            rec.start();
          } catch {
            // ignore restart errors
          }
        }
      };
      this.speechRec = rec;
      if (!this.muted && !this.coachSpeaking) {
        rec.start();
      }
    } catch {
      // Browser denied speech recognition; in-call text still works
    }
  }

  private clearPlaybackQueue(): void {
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already stopped source
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.coachAudioLevel = 0;
  }

  private scheduleCoachPcmChunk(base64Data: string, mimeType?: string): void {
    if (!this.active) return;

    let ctx: AudioContext;
    try {
      ctx = getSharedAudioContext();
    } catch {
      return;
    }

    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
    }

    const float32 = decodePcm16Base64ToFloat32(base64Data);
    if (float32.length === 0) return;

    let sampleRate = 24000;
    if (mimeType) {
      const rateMatch = mimeType.match(/rate=(\d+)/i);
      if (rateMatch) {
        const parsed = Number.parseInt(rateMatch[1], 10);
        if (Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000) {
          sampleRate = parsed;
        }
      }
    }

    let sumSq = 0;
    for (let i = 0; i < float32.length; i += 8) {
      sumSq += float32[i] * float32[i];
    }
    this.coachAudioLevel = Math.min(1, Math.sqrt(sumSq / Math.max(1, float32.length / 8)) * 3.0);

    const buffer = ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gainNode = ctx.createGain();
    gainNode.gain.value = 1.4;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    const now = ctx.currentTime;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + 0.02;
    }
    source.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;

    this.activeSources.add(source);
    this.events?.onStateChange('speaking');

    source.onended = () => {
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.active) {
        this.coachAudioLevel = 0;
        this.events?.onAudioLevel(0, 0);
        this.events?.onStateChange('listening');
      }
    };
  }

  private async handleToolCalls(message: LiveServerMessage): Promise<void> {
    const calls = message.toolCall?.functionCalls;
    if (!calls || calls.length === 0 || !this.session) return;

    const functionResponses: Array<{
      id?: string;
      name?: string;
      response: Record<string, unknown>;
    }> = [];

    for (const call of calls) {
      const args = (call.args || {}) as Record<string, string>;
      if (call.name === 'record_mistake') {
        const original = args.original || '';
        const upgrade = args.upgrade || '';
        if (original || upgrade) {
          await storageService.recordMistake({
            pattern: args.pattern || 'Voice Call Upgrade',
            original,
            upgrade,
            explanation: args.explanation || '',
            scenario: this.scenario,
          });
          this.mistakesLogged += 1;
          this.events?.onAutoMemoryEvent({
            type: 'mistake',
            title: `已自动记录卡壳点：${args.pattern || '表达升级'}`,
            detail: `${original} → ${upgrade}`,
          });
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { ok: true, saved: true },
        });
      } else if (call.name === 'save_phrase') {
        const phrase = args.phrase || '';
        if (phrase) {
          await storageService.savePhrase({
            phrase,
            meaning: args.meaning || '',
            example: args.example || '',
            scenario: this.scenario,
          });
          this.phrasesSaved += 1;
          this.events?.onAutoMemoryEvent({
            type: 'phrase',
            title: `已存入句库：${phrase}`,
            detail: args.meaning || args.example || '',
          });
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { ok: true, saved: true },
        });
      } else {
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { ok: false, error: 'Unknown function' },
        });
      }
    }

    try {
      this.session.sendToolResponse({ functionResponses });
    } catch {
      // Session may have closed mid-call
    }
  }

  private handleServerMessage(message: LiveServerMessage): void {
    if (!this.active) return;

    if (message.toolCall) {
      void this.handleToolCalls(message);
    }

    const sc = message.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      this.clearPlaybackQueue();
      if (this.coachOutputBuffer.trim()) {
        const partial = this.coachOutputBuffer.trim();
        this.transcriptLines.push(`Coach: ${partial} (interrupted)`);
        this.events?.onTranscript('coach', `${partial} (interrupted)`, true);
      }
      this.coachOutputBuffer = '';
      this.events?.onStateChange('listening');
    }

    const interimUser = sc.interimInputTranscription?.text;
    if (interimUser) {
      const preview = (this.userInputBuffer + interimUser).trim();
      if (preview) {
        this.events?.onTranscript('user', preview, false);
      }
    }

    const finalUser = sc.inputTranscription?.text;
    if (finalUser) {
      this.userInputBuffer += finalUser;
      const buffered = this.userInputBuffer.trim();
      if (buffered) {
        this.events?.onTranscript('user', buffered, false);
      }
    }

    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.data) {
          this.flushUserInputBuffer(true);
          this.receivedCoachOutput = true;
          this.clearGreetingNudgeTimer();
          this.scheduleCoachPcmChunk(part.inlineData.data, part.inlineData.mimeType);
        }
      }
    }

    const outText = sc.outputTranscription?.text;
    if (outText) {
      this.flushUserInputBuffer(true);
      this.receivedCoachOutput = true;
      this.clearGreetingNudgeTimer();
      this.coachOutputBuffer += outText;
      this.events?.onTranscript('coach', this.coachOutputBuffer, Boolean(sc.turnComplete));
    }

    if (sc.turnComplete) {
      this.flushUserInputBuffer(true);
      if (this.coachOutputBuffer.trim()) {
        this.transcriptLines.push(`Coach: ${this.coachOutputBuffer.trim()}`);
        this.turnsCount += 1;
      }
      this.coachOutputBuffer = '';
      if (this.activeSources.size === 0) {
        this.events?.onStateChange('listening');
      }
    }
  }

  private async setupMicCapture(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone API is not available in this browser.');
    }

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const ctx = getSharedAudioContext();
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
    }

    const source = ctx.createMediaStreamSource(this.micStream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    const actualRate = ctx.sampleRate;
    processor.onaudioprocess = (ev) => {
      if (!this.active || this.demoMode || this.httpVoiceFallback) return;
      const inputData = ev.inputBuffer.getChannelData(0);
      if (this.muted) {
        this.events?.onAudioLevel(0, this.coachAudioLevel);
        return;
      }
      const { base64, rms } = float32To16kPcmBase64(inputData, actualRate);
      const now = Date.now();
      const canSendMic = now >= this.micSendAllowedAt;
      this.events?.onAudioLevel(canSendMic ? rms : 0, this.coachAudioLevel);

      if (this.session && canSendMic) {
        try {
          this.session.sendRealtimeInput({
            audio: {
              data: base64,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // Ignore transient send errors while closing
        }

        if (rms > 0.035) {
          this.userSpeaking = true;
          this.lastSpeechAt = now;
        } else if (this.userSpeaking && now - this.lastSpeechAt > 1100) {
          this.userSpeaking = false;
          try {
            this.session.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignore transient send errors while closing
          }
        }
      }
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
    this.micSourceNode = source;
    this.processorNode = processor;
    this.silentGainNode = silentGain;
  }

  private async connectWithFallback(
    apiKey: string,
    candidateModels: string[],
    scenario: PracticeScenario,
    brain: BrainState,
    discoveredSet?: Set<string>
  ): Promise<{ session: Session; model: string }> {
    const ai = new GoogleGenAI({ apiKey });
    const voiceName = storageService.getConfig().voiceName || 'Aoede';
    const systemInstruction = buildLiveSystemInstruction(scenario, brain);

    const filteredCandidates = Array.from(
      new Set(
        candidateModels.filter(
          (m) => Boolean(m) && (!/^gemini-2\.0/i.test(m) || Boolean(discoveredSet?.has(m)))
        )
      )
    );

    const isAuthOrNotFoundError = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      return (
        msg.includes('401') ||
        msg.includes('403') ||
        msg.includes('api key') ||
        msg.includes('404') ||
        msg.includes('not_found') ||
        msg.includes('not found') ||
        msg.includes('no longer available')
      );
    };

    const isAuthError = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      return msg.includes('401') || msg.includes('403') || msg.includes('api key');
    };

    const attemptConnect = async (model: string, withTools: boolean): Promise<Session> => {
      let isSettingUp = true;
      const bufferedMessages: LiveServerMessage[] = [];
      let timedOut = false;

      const connectPromise = ai.live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction,
          tools: withTools ? LIVE_TOOLS : undefined,
        },
        callbacks: {
          onopen: () => {
            // @google/genai awaits setupComplete internally
          },
          onmessage: (msg) => {
            if (isSettingUp) {
              bufferedMessages.push(msg);
            } else {
              this.handleServerMessage(msg);
            }
          },
          onerror: (err) => {
            const errMsg = err?.message || `Live WebSocket error on ${model}`;
            if (!isSettingUp && this.active && !this.httpVoiceFallback) {
              this.events?.onError(errMsg);
              this.events?.onStateChange('error', errMsg);
            }
          },
          onclose: (ev) => {
            if (!isSettingUp && this.active && !this.httpVoiceFallback) {
              this.active = false;
              this.flushUserInputBuffer(true);
              if (this.coachOutputBuffer.trim()) {
                const partial = this.coachOutputBuffer.trim();
                this.transcriptLines.push(`Coach: ${partial}`);
                this.events?.onTranscript('coach', partial, true);
                this.coachOutputBuffer = '';
              }
              void this.cleanupResources().finally(() => {
                resetAudioSession();
              });
              this.events?.onAudioLevel(0, 0);
              this.events?.onStateChange('idle', ev?.reason || 'Call ended by server');
            }
          },
        },
      });

      const connectedSession = await new Promise<Session>((resolve, reject) => {
        const timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Live connection timeout on ${model} (10s)`));
        }, 10000);
        connectPromise.then(
          (sess) => {
            clearTimeout(timer);
            if (timedOut) {
              try {
                sess.close();
              } catch {
                // ignore
              }
              return;
            }
            resolve(sess);
          },
          (err) => {
            clearTimeout(timer);
            if (!timedOut) {
              reject(err);
            }
          }
        );
      });

      if (!this.active) {
        try {
          connectedSession.close();
        } catch {
          // ignore
        }
        throw new Error('Call cancelled');
      }

      this.session = connectedSession;
      isSettingUp = false;

      for (const buffered of bufferedMessages) {
        this.handleServerMessage(buffered);
      }

      storageService.saveConfig({ preferredLiveModel: model });
      return connectedSession;
    };

    let lastError: unknown = null;

    for (const model of filteredCandidates) {
      if (!this.active) {
        throw new Error('Call cancelled');
      }

      try {
        const session = await attemptConnect(model, true);
        return { session, model };
      } catch (err) {
        lastError = err;
        if (!this.active) throw err;
        if (isAuthError(err)) throw err;

        if (!isAuthOrNotFoundError(err)) {
          try {
            const session = await attemptConnect(model, false);
            return { session, model };
          } catch (retryErr) {
            lastError = retryErr;
            if (!this.active) throw retryErr;
            if (isAuthError(retryErr)) throw retryErr;
          }
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('All Gemini Live models failed to connect.');
  }

  private async startDemoLiveCall(
    scenario: PracticeScenario,
    brain: BrainState,
    events: LiveCallEvents
  ): Promise<void> {
    this.demoMode = true;
    playConnectChime();
    events.onStateChange('connected', 'Demo Voice Mode (Web Speech + Coach)');
    events.onAutoMemoryEvent({
      type: 'stage_note',
      title: '演示通话模式已启动',
      detail: '未检测到 Gemini API Key，已开启本地语音/文字模拟通话。',
    });

    const starter = await geminiTextService.generateScenarioStarter(scenario, brain);
    this.transcriptLines.push(`Coach: ${starter.content}`);
    this.turnsCount += 1;
    events.onTranscript('coach', starter.content, true);
    events.onStateChange('speaking');

    this.pauseSpeechRecognition();
    this.demoLevelTimer = setInterval(() => {
      if (!this.active) return;
      const pulse = 0.25 + Math.random() * 0.45;
      events.onAudioLevel(0, pulse);
    }, 140);

    try {
      await geminiTextService.speakText(starter.content);
    } finally {
      if (this.demoLevelTimer) {
        clearInterval(this.demoLevelTimer);
        this.demoLevelTimer = null;
      }
      this.coachSpeaking = false;
    }

    if (!this.active) return;
    events.onAudioLevel(0, 0);
    events.onStateChange('listening');
    this.attachSpeechRecognition();
  }

  private async startHttpVoiceCall(
    scenario: PracticeScenario,
    brain: BrainState,
    events: LiveCallEvents
  ): Promise<void> {
    this.httpVoiceFallback = true;
    playConnectChime();
    events.onStateChange('connected', 'Gemini 3.8 稳定语音通道');
    events.onAutoMemoryEvent({
      type: 'stage_note',
      title: '已切换为稳定语音通道',
      detail: '实时直连受限，已自动启用 Gemini 3.8 语音对话模式（支持开口对话与打字）。',
    });

    const starter = await geminiTextService.generateScenarioStarter(scenario, brain);
    if (!this.active) return;

    this.transcriptLines.push(`Coach: ${starter.content}`);
    this.turnsCount += 1;
    events.onTranscript('coach', starter.content, true);
    events.onStateChange('speaking');

    this.pauseSpeechRecognition();
    this.demoLevelTimer = setInterval(() => {
      if (!this.active) return;
      const pulse = 0.25 + Math.random() * 0.45;
      events.onAudioLevel(0, pulse);
    }, 140);

    try {
      await geminiTextService.speakText(starter.content);
    } finally {
      if (this.demoLevelTimer) {
        clearInterval(this.demoLevelTimer);
        this.demoLevelTimer = null;
      }
      this.coachSpeaking = false;
    }

    if (!this.active) return;
    events.onAudioLevel(0, 0);
    events.onStateChange('listening');
    this.attachSpeechRecognition();
  }

  async startCall(params: {
    scenario: PracticeScenario;
    brain: BrainState;
    events: LiveCallEvents;
  }): Promise<void> {
    // MUST unlock mobile WebAudio synchronously before any await
    unlockMobileAudio('play-and-record');

    if (this.active) {
      await this.endCall();
    }

    this.active = true;
    this.hasPendingSession = true;
    this.demoMode = false;
    this.httpVoiceFallback = false;
    this.muted = false;
    this.startedAt = Date.now();
    this.turnsCount = 0;
    this.mistakesLogged = 0;
    this.phrasesSaved = 0;
    this.transcriptLines = [];
    this.userInputBuffer = '';
    this.coachOutputBuffer = '';
    this.receivedCoachOutput = false;
    this.userSpeaking = false;
    this.lastSpeechAt = 0;
    this.coachSpeaking = false;
    this.clearGreetingNudgeTimer();
    this.events = params.events;
    this.scenario = params.scenario;
    this.brainSnapshot = params.brain;
    this.micSendAllowedAt = Number.MAX_SAFE_INTEGER;

    params.events.onStateChange('connecting');

    const config = storageService.getConfig();
    const apiKey = config.geminiApiKey.trim();

    if (!apiKey) {
      await this.startDemoLiveCall(params.scenario, params.brain, params.events);
      return;
    }

    try {
      const [, discoveredModels] = await Promise.all([
        this.setupMicCapture(),
        discoverLiveModels(apiKey),
      ]);

      const discoveredSet = new Set(discoveredModels);
      const candidates = Array.from(
        new Set(
          [
            ...discoveredModels,
            config.preferredLiveModel,
            ...LIVE_FALLBACK_MODELS,
          ].filter(Boolean)
        )
      );

      const connected = await this.connectWithFallback(
        apiKey,
        candidates,
        params.scenario,
        params.brain,
        discoveredSet
      );
      this.session = connected.session;

      if (!this.active) {
        this.session.close();
        this.session = null;
        return;
      }

      params.events.onStateChange('connected', `已连接 ${connected.model}`);
      playConnectChime();

      const greetingPrompt = `Hi Coach! Let's start the "${params.scenario}" voice practice now. Please greet me and ask the first prompt.`;
      try {
        this.session.sendRealtimeInput({ text: greetingPrompt });
      } catch {
        try {
          this.session.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [{ text: greetingPrompt }],
              },
            ],
            turnComplete: true,
          });
        } catch {
          // Ignore if session already processing
        }
      }

      this.greetingNudgeTimer = setTimeout(() => {
        this.greetingNudgeTimer = null;
        if (
          !this.receivedCoachOutput &&
          this.active &&
          this.session &&
          !this.httpVoiceFallback &&
          !this.demoMode
        ) {
          try {
            this.session.sendClientContent({
              turns: [{ role: 'user', parts: [{ text: 'Hello Coach, please greet me.' }] }],
              turnComplete: true,
            });
          } catch {
            try {
              this.session.sendRealtimeInput({ text: 'Hello Coach, please greet me.' });
            } catch {
              // Ignore nudge send errors
            }
          }
        }
      }, 5500);

      // Gate microphone PCM streaming for 800ms after opening prompt so initial mic pop doesn't trigger VAD interrupt
      this.micSendAllowedAt = Date.now() + 800;
      params.events.onStateChange('listening');
    } catch (err) {
      if (!this.active) {
        await this.cleanupResources();
        return;
      }
      await this.cleanupResources();
      this.httpVoiceFallback = true;
      try {
        await this.startHttpVoiceCall(params.scenario, params.brain, params.events);
      } catch (fallbackErr) {
        const msg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : err instanceof Error
              ? err.message
              : 'Failed to connect Gemini Live voice call';
        params.events.onError(msg);
        params.events.onStateChange('error', msg);
        await this.cleanupResources();
        resetAudioSession();
        this.active = false;
        this.hasPendingSession = false;
        this.httpVoiceFallback = false;
      }
    }
  }

  sendTextInCall(text: string): void {
    const clean = text.trim();
    if (!clean || !this.active) return;

    this.flushUserInputBuffer(true);
    this.events?.onTranscript('user', clean, true);
    this.transcriptLines.push(`User: ${clean}`);

    if (!this.demoMode && !this.httpVoiceFallback && this.session) {
      try {
        this.session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: clean }] }],
          turnComplete: true,
        });
      } catch (err) {
        this.events?.onError(err instanceof Error ? err.message : 'Failed to send text in call');
      }
      return;
    }

    if (this.demoMode || this.httpVoiceFallback) {
      this.demoQueue = this.demoQueue.then(async () => {
        if (!this.active) return;
        try {
          const latestBrain = this.brainSnapshot || storageService.getBrain();
          const prevMistakes = latestBrain.mistakes.length;
          const prevPhrases = latestBrain.phrasebook.length;

          const res = await geminiTextService.sendCoachTurn({
            scenario: this.scenario,
            userText: clean,
            brain: latestBrain,
          });
          if (!this.active) return;

          const updatedBrain = storageService.getBrain();
          this.brainSnapshot = updatedBrain;

          const addedMistakes = this.demoMode
            ? 0
            : Math.max(0, updatedBrain.mistakes.length - prevMistakes);
          if (addedMistakes > 0) {
            this.mistakesLogged += addedMistakes;
            const top = res.coachMessage.feedback?.upgrades[0];
            if (top) {
              this.events?.onAutoMemoryEvent({
                type: 'mistake',
                title: `已记录表达升级：${top.patternTag}`,
                detail: `${top.original} → ${top.upgraded}`,
              });
            }
          }
          if (
            res.coachMessage.feedback?.takeawayPhrase?.phrase &&
            updatedBrain.phrasebook.length > prevPhrases
          ) {
            this.phrasesSaved += 1;
            this.events?.onAutoMemoryEvent({
              type: 'phrase',
              title: `已存入句库：${res.coachMessage.feedback.takeawayPhrase.phrase}`,
              detail: res.coachMessage.feedback.takeawayPhrase.meaning,
            });
          }

          this.turnsCount += 1;
          this.transcriptLines.push(`Coach: ${res.coachMessage.content}`);
          this.events?.onTranscript('coach', res.coachMessage.content, true);
          this.events?.onStateChange('speaking');

          this.pauseSpeechRecognition();
          const waveTimer = setInterval(() => {
            if (!this.active) return;
            this.events?.onAudioLevel(0, 0.25 + Math.random() * 0.45);
          }, 140);
          try {
            await geminiTextService.speakText(res.coachMessage.content);
          } finally {
            clearInterval(waveTimer);
          }

          if (this.active) {
            this.events?.onAudioLevel(0, 0);
            this.events?.onStateChange('listening');
            this.resumeSpeechRecognition();
          } else {
            this.coachSpeaking = false;
          }
        } catch (err) {
          this.coachSpeaking = false;
          if (this.active) {
            this.events?.onError(
              err instanceof Error ? err.message : 'Failed to generate coach response'
            );
            this.events?.onAudioLevel(0, 0);
            this.events?.onStateChange('listening');
            this.resumeSpeechRecognition();
          }
        }
      });
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.micStream) {
      for (const track of this.micStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (muted && this.userSpeaking) {
      this.userSpeaking = false;
      try {
        this.session?.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore transient send errors
      }
    }
    if (this.demoMode || this.httpVoiceFallback) {
      if (muted) {
        if (this.speechRec) {
          try {
            this.speechRec.stop();
          } catch {
            // ignore
          }
        }
      } else if (!this.coachSpeaking) {
        this.resumeSpeechRecognition();
      }
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private async cleanupResources(): Promise<void> {
    this.micSendAllowedAt = 0;
    this.userSpeaking = false;
    this.lastSpeechAt = 0;
    this.receivedCoachOutput = false;
    this.coachSpeaking = false;
    this.clearGreetingNudgeTimer();
    this.clearPlaybackQueue();

    if (this.demoLevelTimer) {
      clearInterval(this.demoLevelTimer);
      this.demoLevelTimer = null;
    }

    if (this.speechRec) {
      try {
        this.speechRec.onend = null;
        this.speechRec.stop();
      } catch {
        // ignore
      }
      this.speechRec = null;
    }

    if (this.demoMode || this.httpVoiceFallback) {
      geminiTextService.stopSpeaking();
    }

    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.micSourceNode = null;
    }

    if (this.processorNode) {
      try {
        this.processorNode.onaudioprocess = null;
        this.processorNode.disconnect();
      } catch {
        // ignore
      }
      this.processorNode = null;
    }

    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // ignore
      }
      this.silentGainNode = null;
    }

    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.micStream = null;
    }

    if (this.session) {
      try {
        this.session.close();
      } catch {
        // ignore
      }
      this.session = null;
    }
  }

  async endCall(): Promise<LiveCallSummary> {
    const durationSec = this.startedAt
      ? Math.max(1, Math.round((Date.now() - this.startedAt) / 1000))
      : 0;

    this.flushUserInputBuffer(true);
    if (this.coachOutputBuffer.trim()) {
      const remainingCoach = this.coachOutputBuffer.trim();
      this.transcriptLines.push(`Coach: ${remainingCoach}`);
      this.events?.onTranscript('coach', remainingCoach, true);
      this.coachOutputBuffer = '';
    }

    const wasActive = this.active;
    const shouldFinalize = (wasActive || this.hasPendingSession) && durationSec > 0;
    const scenario = this.scenario;
    const turnsCount = this.turnsCount;
    const transcriptSnapshot = [...this.transcriptLines];

    this.active = false;
    this.hasPendingSession = false;
    await this.cleanupResources();
    resetAudioSession();
    this.demoMode = false;
    this.httpVoiceFallback = false;
    this.events?.onAudioLevel(0, 0);
    this.events?.onStateChange('idle');
    this.events = null;

    let summary =
      transcriptSnapshot.slice(-6).join(' | ') ||
      `${scenario} live voice practice (${durationSec}s)`;
    let feedback: CoachFeedback | undefined;

    if (shouldFinalize && transcriptSnapshot.length >= 2) {
      const review = await geminiTextService.reviewLiveTranscript(
        transcriptSnapshot,
        scenario,
        storageService.getBrain()
      );
      if (review) {
        if (review.summary) {
          summary = review.summary;
        }
        feedback = review.feedback;

        if (this.mistakesLogged === 0 && review.feedback.upgrades.length > 0) {
          for (const u of review.feedback.upgrades.slice(0, 2)) {
            const origTrimmed = (u.original || '').trim();
            const wordCount = origTrimmed ? origTrimmed.split(/\s+/).length : 0;
            if (!u.original || !u.upgraded || (wordCount < 2 && origTrimmed.length < 10)) {
              continue;
            }
            await storageService.recordMistake({
              pattern: u.patternTag || 'Voice Call Upgrade',
              original: u.original,
              upgrade: u.upgraded,
              explanation: u.why || '',
              scenario,
            });
            this.mistakesLogged += 1;
          }
          if (review.feedback.takeawayPhrase?.phrase && this.phrasesSaved === 0) {
            await storageService.savePhrase({
              phrase: review.feedback.takeawayPhrase.phrase,
              meaning: review.feedback.takeawayPhrase.meaning || '',
              example: review.feedback.takeawayPhrase.example || '',
              scenario,
            });
            this.phrasesSaved += 1;
          }
        } else if (this.phrasesSaved === 0 && review.feedback.takeawayPhrase?.phrase) {
          await storageService.savePhrase({
            phrase: review.feedback.takeawayPhrase.phrase,
            meaning: review.feedback.takeawayPhrase.meaning || '',
            example: review.feedback.takeawayPhrase.example || '',
            scenario,
          });
          this.phrasesSaved += 1;
        }
      }
    }

    const result: LiveCallSummary = {
      durationSec,
      turnsCount,
      mistakesLogged: this.mistakesLogged,
      phrasesSaved: this.phrasesSaved,
      transcriptSummary: summary,
      feedback,
    };

    if (shouldFinalize) {
      await storageService.logSession({
        mode: 'live_call',
        scenario,
        summary: `Live voice call (${durationSec}s, ${result.turnsCount} turns): ${summary.slice(0, 120)}`,
        mistakesLogged: result.mistakesLogged,
        phrasesSaved: result.phrasesSaved,
      });
    }

    return result;
  }
}

export const geminiLiveService: IGeminiLiveService = new GeminiLiveServiceImpl();
