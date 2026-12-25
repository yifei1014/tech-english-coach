import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  BrainState,
  ChatMessage,
  CoachFeedback,
  IGeminiTextService,
  ModelProbeResult,
  PolishCategory,
  PolishResult,
  PracticeScenario,
} from '../types';
import {
  playAudioBase64,
  stopActiveTtsPlayback,
  unlockMobileAudio,
} from './audioUnlock';
import { storageService } from './storageService';

const PREFERRED_TEXT_ORDER = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-3.6-flash',
  'gemini-4-neon',
  'gemini-3-flash-preview',
];

const PREFERRED_LIVE_ORDER = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
];

const PREFERRED_TTS_ORDER = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
];

const discoveredTextModelsCache = new Map<string, string[]>();

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMsg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMsg));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function hasInlineAudio(contents: unknown): boolean {
  if (!Array.isArray(contents)) return false;
  return contents.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const parts = (item as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) return false;
    return parts.some((p) =>
      Boolean(p && typeof p === 'object' && 'inlineData' in p && (p as { inlineData?: unknown }).inlineData)
    );
  });
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function mapFastFailError(err: unknown): Error | null {
  const msg = getErrorText(err).toLowerCase();
  if (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('api key') ||
    msg.includes('api_key') ||
    msg.includes('permission')
  ) {
    return new Error('Gemini API Key 无效或无权限，请在「我的/同步」重新验证。');
  }
  if (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota')
  ) {
    return new Error('Gemini API 触发限流或额度不足 (429)，请稍等几秒再试。');
  }
  if (
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('networkerror') ||
    msg.includes('超时') ||
    msg.includes('abort')
  ) {
    return new Error('无法连接 Gemini 服务器（超时或网络受阻），请检查手机网络/代理。');
  }
  return null;
}

function isModelNotFoundError(err: unknown): boolean {
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('no longer available')
  );
}

const STAGE_DESCRIPTIONS: Record<number, string> = {
  1: 'Stage 1 — 去中式化与流利骨架 (Replace literal Chinglish with natural tech verbs; answer smoothly in 3–5 sentences).',
  2: 'Stage 2 — 结构化表达（结论先行 & STAR） (Structure project stories and updates cleanly: Context -> Action -> Impact/Metrics).',
  3: 'Stage 3 — Senior 专业感与技术深度 (Articulate trade-offs, system design decisions, ownership, and data impact concisely).',
  4: 'Stage 4 — 高压追问与职场博弈 (Handle tough follow-ups, push back politely, align cross-functional teams, and manage up).',
};

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/[*`#]/g, '')
    .trim();
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function normalizeAudioMimeType(mime: string | undefined): string {
  if (!mime) return 'audio/webm';
  const base = mime.split(';')[0].trim().toLowerCase();
  if (base.startsWith('audio/')) return base;
  return 'audio/webm';
}

function rankTextModels(models: string[]): string[] {
  const unique = Array.from(new Set(models.filter(Boolean)));
  return unique.sort((a, b) => {
    const idxA = PREFERRED_TEXT_ORDER.findIndex((p) => a === p || a.startsWith(p));
    const idxB = PREFERRED_TEXT_ORDER.findIndex((p) => b === p || b.startsWith(p));
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });
}

function sortLiveModelsStandardFirst(models: string[]): string[] {
  const unique = Array.from(new Set(models.filter(Boolean)));
  return unique.sort((a, b) => {
    const extA = a.includes('extended-thinking') ? 1 : 0;
    const extB = b.includes('extended-thinking') ? 1 : 0;
    if (extA !== extB) return extA - extB;
    const idxA = PREFERRED_LIVE_ORDER.findIndex((p) => a === p || a.startsWith(p));
    const idxB = PREFERRED_LIVE_ORDER.findIndex((p) => b === p || b.startsWith(p));
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });
}

function pickBestModel(available: string[], preferredOrder: string[], fallback: string): string {
  const ordered = [
    ...available.filter((m) => !m.includes('extended-thinking')),
    ...available.filter((m) => m.includes('extended-thinking')),
  ];
  for (const candidate of preferredOrder) {
    const exact = ordered.find((m) => m === candidate);
    if (exact) return exact;
    const prefix = ordered.find((m) => m.startsWith(candidate));
    if (prefix) return prefix;
  }
  return ordered[0] || fallback;
}

async function discoverTextModels(apiKey: string): Promise<string[]> {
  const cached = discoveredTextModelsCache.get(apiKey);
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
    const filtered = (data.models || [])
      .filter(
        (m) =>
          m.supportedGenerationMethods?.includes('generateContent') &&
          m.name.includes('gemini') &&
          !/(embedding|tts|transcribe|translate|live|imagen|veo|banana|genie|cyber|aqa|robotics)/i.test(
            m.name
          )
      )
      .map((m) => m.name.replace(/^models\//, ''));
    const ranked = rankTextModels(filtered);
    if (ranked.length > 0) {
      discoveredTextModelsCache.set(apiKey, ranked);
    }
    return ranked;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildActiveMistakesBlock(brain: BrainState): string {
  const active = brain.mistakes
    .filter((m) => m.status === 'red' || m.status === 'yellow')
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'red' ? -1 : 1;
      return b.seenCount - a.seenCount;
    })
    .slice(0, 5);

  if (active.length === 0) {
    return 'No active weak spots logged yet.';
  }
  return active
    .map(
      (m, i) =>
        `${i + 1}. [${m.status.toUpperCase()} x${m.seenCount}] "${m.original}" -> "${m.upgrade}" (${m.pattern})`
    )
    .join('\n');
}

function buildMaterialsBlock(brain: BrainState): string {
  const parts: string[] = [];
  if (brain.materials.targetRoles.trim()) {
    parts.push(`Target Roles/JDs:\n${brain.materials.targetRoles.trim().slice(0, 800)}`);
  }
  if (brain.materials.resumeHighlights.trim()) {
    parts.push(`Resume Highlights:\n${brain.materials.resumeHighlights.trim().slice(0, 800)}`);
  }
  if (brain.materials.starStories.trim()) {
    parts.push(`STAR Project Stories:\n${brain.materials.starStories.trim().slice(0, 800)}`);
  }
  if (brain.materials.customNotes.trim()) {
    parts.push(`Custom Notes:\n${brain.materials.customNotes.trim().slice(0, 500)}`);
  }
  return parts.length > 0 ? parts.join('\n\n') : 'No custom materials uploaded yet.';
}

function buildScenarioGuidance(scenario: PracticeScenario): string {
  switch (scenario) {
    case 'interview':
      return 'Scenario: Tech Interview Sparring. Act as a friendly yet sharp Hiring Manager / Staff Engineer. Ask realistic behavioral or technical deep-dive follow-ups referencing their materials when available.';
    case 'daily':
      return 'Scenario: Daily Tech Workplace Speaking. Roleplay a Daily Stand-up, blocker escalation, PR/design review, or cross-team Slack/sync discussion.';
    case 'drill':
      return 'Scenario: 3-Minute Micro-Drill. Give crisp, bite-sized prompts (1–2 sentences expected from learner) targeting natural Silicon Valley phrasing.';
    case 'polish':
      return 'Scenario: Writing Polish. Upgrade written text into idiomatic, concise international tech English.';
    case 'smart':
    default:
      return 'Scenario: Smart Coach Mode. Adapt dynamically—blend a quick recall of their active mistakes with a realistic tech workplace or interview question matching their current Stage.';
  }
}

function buildCoachSystemPrompt(scenario: PracticeScenario, brain: BrainState): string {
  const stageDesc = STAGE_DESCRIPTIONS[brain.profile.currentStage] ?? STAGE_DESCRIPTIONS[1];
  return `You are an elite, warm, mobile-first Silicon Valley Tech English Coach & Long-Term Mentor for a Tech / Engineering / Data professional.

LEARNER PROFILE:
- Domain: ${brain.profile.domain}
- Current Progression: ${stageDesc}
- Completed Sessions: ${brain.profile.completedSessions}
- Coaching Style: ${brain.profile.coachingStyle}

TOP ACTIVE MISTAKES TO WATCH & REINFORCE:
${buildActiveMistakesBlock(brain)}

CUSTOM LEARNER MATERIALS:
${buildMaterialsBlock(brain)}

${buildScenarioGuidance(scenario)}

COACHING RULES:
1. Welcome messy speech-to-text transcripts and Chinese-English mixed input; never nitpick minor ASR punctuation.
2. Keep "reply" concise and mobile-friendly (2–4 crisp spoken-style sentences, continuing the roleplay naturally and ending with ONE clear question or next prompt).
3. Provide 1 brief encouraging observation in "praise".
4. Give ONLY 1–2 highest-impact "upgrades" replacing Chinglish or stiff textbook wording with authentic international tech phrasing (e.g., trade-off, unblock, align on, scope creep, ownership, ramp up, push back, end-to-end, bottleneck).
5. Always include 1 practical "takeawayPhrase" worth saving to their phrasebook.
6. If audio is attached, transcribe the learner's speech faithfully into "userTranscript" (preserving meaning even if accented or mixed with Chinese).`;
}

interface GeminiTurnJson {
  userTranscript?: string;
  reply: string;
  praise?: string;
  upgrades?: Array<{
    original: string;
    upgraded: string;
    why: string;
    patternTag: string;
  }>;
  takeawayPhrase?: {
    phrase: string;
    meaning: string;
    example: string;
  };
  followUpHint?: string;
}

function buildDemoTurn(params: {
  scenario: PracticeScenario;
  userText?: string;
  hasAudio: boolean;
  brain: BrainState;
}): { userTranscript?: string; parsed: GeminiTurnJson } {
  const rawInput = (params.userText || '').trim();
  const transcript = params.hasAudio && !rawInput
    ? 'Yesterday I helped the frontend team solve a slow API problem, and today I will open a meeting to talk about database scaling.'
    : rawInput;

  const lower = transcript.toLowerCase();
  const upgrades: NonNullable<GeminiTurnJson['upgrades']> = [];

  if (lower.includes('open a meeting') || lower.includes('talk about') || lower.includes('meeting')) {
    upgrades.push({
      original: 'open a meeting to talk about this',
      upgraded: 'kick off a quick sync to align on this',
      why: '北美研发团队习惯说 "kick off a sync" 和 "align on"，比逐字翻译 "open a meeting" 更干练地道。',
      patternTag: 'Meeting & Alignment Verb',
    });
  }

  if (lower.includes('help') || lower.includes('solve') || lower.includes('block') || lower.includes('problem')) {
    upgrades.push({
      original: 'help them solve the block / problem',
      upgraded: 'unblock the team and track down the bottleneck',
      why: '"unblock" 和 "bottleneck" 是 Daily Stand-up 里高频使用的技术职场动词/名词。',
      patternTag: 'Tech Action Verb',
    });
  }

  if (lower.includes('think') || lower.includes('good') || lower.includes('very')) {
    upgrades.push({
      original: 'I think this solution is very good',
      upgraded: 'I lean toward this approach because it scales more cleanly',
      why: '用 "I lean toward..." + 具体原因，能瞬间拉高 Senior 技术表达的说服力。',
      patternTag: 'Senior Opinion Framing',
    });
  }

  if (upgrades.length === 0) {
    if (params.scenario === 'interview') {
      upgrades.push({
        original: rawInput ? rawInput.slice(0, 72) : 'I worked on optimizing the pipeline.',
        upgraded: 'I owned the pipeline optimization end-to-end, cutting p95 latency by 40%.',
        why: '面试中用 "owned ... end-to-end" + 量化指标，能比平铺直叙更有 Ownership 感。',
        patternTag: 'STAR Ownership & Impact',
      });
    } else {
      upgrades.push({
        original: rawInput ? rawInput.slice(0, 72) : 'I am working on this feature now.',
        upgraded: "I'm currently ramping up on the auth service and targeting a PR by EOD.",
        why: '加上 "ramping up on" 和 "targeting a PR by EOD"，听起来像真实硅谷团队的日常同步。',
        patternTag: 'Stand-up Precision',
      });
    }
  }

  const topUpgrade = upgrades[0];
  const stageNum = params.brain.profile.currentStage;
  const replyByScenario: Record<PracticeScenario, string> = {
    interview:
      `Got it—that's a solid start on your technical context! As a Hiring Manager (Stage ${stageNum}), I'd love to dig one layer deeper: what was the biggest architectural trade-off you had to make there, and how did you validate the impact?`,
    daily:
      "Thanks for the clear update! Just to make sure we stay aligned before stand-up wraps up—are there any downstream dependencies you need me to help unblock today?",
    drill:
      "Nice! You got the core meaning across cleanly. Now try saying that again in one punchy sentence using today's upgrade, as if you're replying in a fast-paced Slack huddle.",
    polish:
      'Your draft already communicates the intent clearly. Check the upgraded version below for a sharper, executive-ready tone.',
    smart:
      `Nice momentum! You communicated your point clearly without overthinking. Let's push one step further for Stage ${stageNum}: how would you summarize the key bottleneck and your next action in 2 crisp sentences?`,
  };

  return {
    userTranscript: params.hasAudio && !rawInput ? transcript : undefined,
    parsed: {
      userTranscript: params.hasAudio && !rawInput ? transcript : undefined,
      praise:
        '意思表达很清晰，敢于直接用完整英文输出就是 Stage ' + stageNum + ' 最关键的一步！',
      reply: replyByScenario[params.scenario] || replyByScenario.smart,
      upgrades: upgrades.slice(0, 2),
      takeawayPhrase: {
        phrase: topUpgrade.upgraded.includes('kick off') ? 'kick off a sync' : 'own it end-to-end',
        meaning: topUpgrade.upgraded.includes('kick off')
          ? '发起一次简短同步对齐'
          : '端到端负责到底',
        example: topUpgrade.upgraded,
      },
      followUpHint:
        '演示模式 (Demo Mode)：当前正在使用离线智能演示。前往「设置」填入你的 Gemini API Key 即可解锁真实大模型多模态批改与实时语音通话。',
    },
  };
}

function buildDemoPolish(category: PolishCategory, draft: string): PolishResult {
  const clean = draft.trim() || 'Improved system speed and helped team deliver project on time.';
  switch (category) {
    case 'resume':
      return {
        primary: `Spearheaded end-to-end optimization of core data pipelines, reducing p95 latency by 38% and unblocking cross-functional product launches ahead of schedule.`,
        alternative: `Architected and shipped performance improvements across backend services, driving measurable latency gains while partnering with product and infra teams.`,
        alternativeLabel: 'Executive / Staff-Level Focus',
        notes: [
          {
            before: clean.slice(0, 60),
            after: 'Spearheaded end-to-end optimization ... unblocking launches',
            reason: '简历动词用 Spearheaded / Architected 替代平淡的 Improved / Helped，并突出可量化成果。',
          },
          {
            before: 'helped team deliver on time',
            after: 'unblocking cross-functional product launches',
            reason: '"unblocking cross-functional ..." 更能体现 Senior 级别的横向影响力。',
          },
        ],
        suggestedPhrases: [
          {
            phrase: 'spearhead end-to-end',
            meaning: '主导端到端落地',
            example: 'Spearheaded end-to-end migration of our legacy ETL workflow.',
          },
          {
            phrase: 'cross-functional alignment',
            meaning: '跨团队对齐协作',
            example: 'Drove cross-functional alignment between data engineering and product.',
          },
        ],
      };
    case 'slack':
      return {
        primary: `Hey team — quick heads-up: I tracked down the root cause of the latency spike and have a fix out for review. Could someone take a quick look at the PR so we can unblock the release?`,
        alternative: `Quick update on the latency issue: root cause is isolated and PR is ready for review. Appreciate a quick stamp whenever you have a minute!`,
        alternativeLabel: 'Ultra-Concise / Casual Peer Tone',
        notes: [
          {
            before: clean.slice(0, 60),
            after: 'quick heads-up: I tracked down the root cause ...',
            reason: 'Slack 消息开头用 "quick heads-up" 结论先行，结尾明确给出 Call to Action。',
          },
        ],
        suggestedPhrases: [
          {
            phrase: 'quick heads-up',
            meaning: '提前同步一下 / 简短提醒',
            example: 'Quick heads-up: staging will be down for 10 mins during schema migration.',
          },
          {
            phrase: 'out for review',
            meaning: '已提 PR 等待评审',
            example: 'I have a fix out for review—let me know if anything looks off.',
          },
        ],
      };
    case 'email':
      return {
        primary: `Hi team,\n\nI wanted to share a quick update following our sync. Based on our latest benchmarks, I recommend moving forward with Option B to minimize operational overhead while keeping latency within our SLA.\n\nPlease let me know if you have any concerns by Thursday EOD—otherwise, we'll proceed with the rollout.\n\nBest,\n[Your Name]`,
        alternative: `Hi all,\n\nFollowing up on our architecture review: Option B gives us the cleanest trade-off between reliability and delivery speed. Happy to walk through the trade-offs in detail if helpful; otherwise we'll kick off implementation Friday.\n\nThanks,\n[Your Name]`,
        alternativeLabel: 'Action-Oriented Stakeholder Tone',
        notes: [
          {
            before: clean.slice(0, 60),
            after: 'recommend moving forward with ... keeping latency within our SLA',
            reason: '英文技术邮件讲究 BLUF（结论先行），明确给出推荐方案、理由和默认推进时间点。',
          },
        ],
        suggestedPhrases: [
          {
            phrase: 'moving forward with',
            meaning: '推进采用某方案',
            example: 'We are moving forward with the async queue design for v2.',
          },
        ],
      };
    case 'linkedin':
    default:
      return {
        primary: `Backend & Data Engineer passionate about building resilient, low-latency distributed systems. Recently led end-to-end pipeline optimizations that cut query latency by 40% and scaled throughput 3x.`,
        alternative: `Software Engineer focused on scalable infrastructure, clean API design, and turning ambiguous data problems into reliable production systems.`,
        alternativeLabel: 'Clean & Crisp Bio Style',
        notes: [
          {
            before: clean.slice(0, 60),
            after: 'passionate about building resilient, low-latency distributed systems',
            reason: 'LinkedIn 简介避免空泛形容词，用具体技术领域 + 可感知的成果指标建立专业第一印象。',
          },
        ],
        suggestedPhrases: [
          {
            phrase: 'resilient, low-latency systems',
            meaning: '高韧性、低延迟系统',
            example: 'I specialize in designing resilient, low-latency backend services.',
          },
        ],
      };
  }
}

class GeminiTextServiceImpl implements IGeminiTextService {
  private workingTtsModel: string | null = null;
  private failedTtsModels = new Set<string>();

  isConfigured(): boolean {
    return Boolean(storageService.getConfig().geminiApiKey.trim());
  }

  async probeModels(apiKey: string): Promise<ModelProbeResult> {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      return {
        valid: false,
        textModels: [],
        liveModels: [],
        recommendedTextModel: 'gemini-3.5-flash-lite',
        recommendedLiveModel: 'gemini-4-live',
        error: 'API Key cannot be empty.',
      };
    }

    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': trimmedKey },
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        return {
          valid: false,
          textModels: [],
          liveModels: [],
          recommendedTextModel: 'gemini-3.5-flash-lite',
          recommendedLiveModel: 'gemini-4-live',
          error: `Gemini API rejected key (${res.status}): ${errBody.slice(0, 140)}`,
        };
      }

      const data = (await res.json()) as {
        models?: Array<{
          name: string;
          supportedGenerationMethods?: string[];
        }>;
      };

      const rawModels = data.models || [];
      const textModels = rankTextModels(
        rawModels
          .filter(
            (m) =>
              m.supportedGenerationMethods?.includes('generateContent') &&
              m.name.includes('gemini') &&
              !/(embedding|tts|transcribe|translate|live|imagen|veo|banana|genie|cyber|aqa|robotics)/i.test(
                m.name
              )
          )
          .map((m) => m.name.replace(/^models\//, ''))
      );

      const liveModels = sortLiveModelsStandardFirst(
        rawModels
          .filter(
            (m) =>
              m.supportedGenerationMethods?.includes('bidiGenerateContent') &&
              !/(transcribe|translate)/i.test(m.name)
          )
          .map((m) => m.name.replace(/^models\//, ''))
      );

      if (textModels.length > 0) {
        discoveredTextModelsCache.set(trimmedKey, textModels);
      }

      const recommendedTextModel = pickBestModel(
        textModels,
        PREFERRED_TEXT_ORDER,
        'gemini-3.5-flash-lite'
      );
      const recommendedLiveModel = pickBestModel(
        liveModels,
        PREFERRED_LIVE_ORDER,
        'gemini-4-live'
      );

      storageService.saveConfig({
        geminiApiKey: trimmedKey,
        preferredTextModel: recommendedTextModel,
        preferredLiveModel: recommendedLiveModel,
      });

      return {
        valid: true,
        textModels,
        liveModels,
        recommendedTextModel,
        recommendedLiveModel,
      };
    } catch (err) {
      return {
        valid: false,
        textModels: [],
        liveModels: [],
        recommendedTextModel: 'gemini-3.5-flash-lite',
        recommendedLiveModel: 'gemini-4-live',
        error: err instanceof Error ? err.message : 'Network error while verifying Gemini key.',
      };
    }
  }

  private async runStructuredGenerate<T>(
    modelName: string,
    systemInstruction: string,
    contents: unknown,
    responseSchema: unknown,
    options?: {
      maxOutputTokens?: number;
      preferFastModel?: boolean;
      timeoutMs?: number;
    }
  ): Promise<T> {
    const apiKey = storageService.getConfig().geminiApiKey.trim();
    const ai = new GoogleGenAI({ apiKey });

    const seedModels =
      options?.preferFastModel && modelName === 'gemini-3.8-flash'
        ? ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen']
        : [modelName, 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'];

    const candidates = Array.from(
      new Set(
        seedModels.filter((m) => Boolean(m) && !/^gemini-(1\.|2\.0|2\.5)/i.test(m))
      )
    ).slice(0, 3);

    const isAudio = hasInlineAudio(contents);
    const timeoutMs = options?.timeoutMs ?? (isAudio ? 20000 : 15000);
    const timeoutMsg = isAudio
      ? '请求超时（20秒），请检查手机网络或代理能否访问 Google API'
      : `请求超时（${Math.round(timeoutMs / 1000)}秒），请检查手机网络或代理能否访问 Google API`;

    const tried = new Set<string>();
    let lastError: unknown = null;
    let sawNotFound = false;

    const tryCandidate = async (candidate: string): Promise<T> => {
      tried.add(candidate);
      const needsThinkingLow =
        candidate.startsWith('gemini-3.8') ||
        candidate.startsWith('gemini-4') ||
        candidate.startsWith('gemini-3.6');

      const invoke = async (useThinkingLow: boolean): Promise<T> => {
        const config: Record<string, unknown> = {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: responseSchema as never,
        };
        if (options?.maxOutputTokens) {
          config.maxOutputTokens = options.maxOutputTokens;
        }
        if (useThinkingLow) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const response = await withTimeout(
          ai.models.generateContent({
            model: candidate,
            contents: contents as never,
            config: config as never,
          }),
          timeoutMs,
          timeoutMsg
        );
        const text = response.text;
        if (!text) throw new Error('Empty response from Gemini');
        const parsed = JSON.parse(text) as T;
        if (candidate !== storageService.getConfig().preferredTextModel) {
          storageService.saveConfig({ preferredTextModel: candidate });
        }
        return parsed;
      };

      try {
        return await invoke(needsThinkingLow);
      } catch (err) {
        const msg = getErrorText(err).toLowerCase();
        const status = (err as { status?: number })?.status;
        if (
          needsThinkingLow &&
          (status === 400 || msg.includes('400')) &&
          (msg.includes('thinking') || msg.includes('schema'))
        ) {
          return await invoke(false);
        }
        throw err;
      }
    };

    for (const candidate of candidates) {
      try {
        return await tryCandidate(candidate);
      } catch (err) {
        lastError = err;
        const fastFail = mapFastFailError(err);
        if (fastFail) {
          throw fastFail;
        }
        if (isModelNotFoundError(err)) {
          sawNotFound = true;
          continue;
        }
        throw err instanceof Error ? err : new Error(getErrorText(err));
      }
    }

    if (sawNotFound) {
      const discovered = (await discoverTextModels(apiKey))
        .filter((candidate) => !tried.has(candidate))
        .slice(0, 2);
      for (const candidate of discovered) {
        try {
          return await tryCandidate(candidate);
        } catch (err) {
          lastError = err;
          const fastFail = mapFastFailError(err);
          if (fastFail) {
            throw fastFail;
          }
          if (isModelNotFoundError(err)) {
            continue;
          }
          throw err instanceof Error ? err : new Error(getErrorText(err));
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Gemini generation failed');
  }

  async sendCoachTurn(params: {
    scenario: PracticeScenario;
    userText?: string;
    audioBlob?: Blob;
    durationSec?: number;
    brain: BrainState;
  }): Promise<{
    userTranscript?: string;
    coachMessage: ChatMessage;
  }> {
    const now = new Date().toISOString();

    if (!this.isConfigured()) {
      const demo = buildDemoTurn({
        scenario: params.scenario,
        userText: params.userText,
        hasAudio: Boolean(params.audioBlob),
        brain: params.brain,
      });

      const feedback: CoachFeedback = {
        praise: demo.parsed.praise,
        upgrades: demo.parsed.upgrades || [],
        takeawayPhrase: demo.parsed.takeawayPhrase,
        followUpHint: demo.parsed.followUpHint,
      };

      return {
        userTranscript: demo.userTranscript,
        coachMessage: {
          id: makeId('msg'),
          role: 'coach',
          modality: 'text',
          content: demo.parsed.reply,
          timestamp: now,
          scenario: params.scenario,
          feedback,
        },
      };
    }

    const recentHistory = (params.brain.chatHistory || [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Learner' : 'Coach'}: ${m.content}`)
      .join('\n');

    const promptParts: Array<Record<string, unknown>> = [];
    const contextHeader = recentHistory
      ? `Recent conversation context:\n${recentHistory}\n\n---\n`
      : '';

    if (params.audioBlob) {
      const base64Audio = await blobToBase64(params.audioBlob);
      const mimeType = normalizeAudioMimeType(params.audioBlob.type);
      promptParts.push({
        inlineData: {
          data: base64Audio,
          mimeType,
        },
      });
      promptParts.push({
        text: `${contextHeader}The learner just sent a voice note (${params.durationSec ?? 0}s).${params.userText ? ` Optional note: "${params.userText}"` : ''} Transcribe what they said in "userTranscript", then respond as their Tech English Coach.`,
      });
    } else {
      promptParts.push({
        text: `${contextHeader}Learner input:\n"${(params.userText || '').trim()}"\n\nRespond as their Tech English Coach.`,
      });
    }

    const turnSchema = {
      type: Type.OBJECT,
      properties: {
        userTranscript: {
          type: Type.STRING,
          description: 'Verbatim transcript if audio was provided; empty string otherwise.',
        },
        reply: {
          type: Type.STRING,
          description: 'Conversational coach response in natural spoken English (2-4 sentences).',
        },
        praise: {
          type: Type.STRING,
          description: 'Brief encouraging observation in Chinese or bilingual.',
        },
        upgrades: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              original: { type: Type.STRING },
              upgraded: { type: Type.STRING },
              why: { type: Type.STRING },
              patternTag: { type: Type.STRING },
            },
            required: ['original', 'upgraded', 'why', 'patternTag'],
          },
        },
        takeawayPhrase: {
          type: Type.OBJECT,
          properties: {
            phrase: { type: Type.STRING },
            meaning: { type: Type.STRING },
            example: { type: Type.STRING },
          },
          required: ['phrase', 'meaning', 'example'],
        },
        followUpHint: {
          type: Type.STRING,
          description: 'Short prompt hint in Chinese for what the learner can try next.',
        },
      },
      required: ['reply', 'upgrades', 'takeawayPhrase'],
    };

    const config = storageService.getConfig();
    const parsed = await this.runStructuredGenerate<GeminiTurnJson>(
      config.preferredTextModel,
      buildCoachSystemPrompt(params.scenario, params.brain),
      [{ role: 'user', parts: promptParts }],
      turnSchema,
      { maxOutputTokens: 700, preferFastModel: true }
    );

    const upgrades = (parsed.upgrades || []).slice(0, 2);
    for (const u of upgrades) {
      if (u.original && u.upgraded) {
        const origTrimmed = u.original.trim();
        const wordCount = origTrimmed ? origTrimmed.split(/\s+/).length : 0;
        if (wordCount < 2 && origTrimmed.length < 10) {
          continue;
        }
        await storageService.recordMistake({
          pattern: u.patternTag || 'Idiomatic Tech Upgrade',
          original: u.original,
          upgrade: u.upgraded,
          explanation: u.why || '',
          scenario: params.scenario,
        });
      }
    }

    if (parsed.takeawayPhrase?.phrase) {
      await storageService.savePhrase({
        phrase: parsed.takeawayPhrase.phrase,
        meaning: parsed.takeawayPhrase.meaning || '',
        example: parsed.takeawayPhrase.example || '',
        scenario: params.scenario,
      });
    }

    const feedback: CoachFeedback = {
      praise: parsed.praise,
      upgrades,
      takeawayPhrase: parsed.takeawayPhrase,
      followUpHint: parsed.followUpHint,
    };

    const cleanTranscript = parsed.userTranscript?.trim() || undefined;

    return {
      userTranscript: cleanTranscript,
      coachMessage: {
        id: makeId('msg'),
        role: 'coach',
        modality: 'text',
        content: parsed.reply,
        timestamp: now,
        scenario: params.scenario,
        feedback,
      },
    };
  }

  async generateScenarioStarter(
    scenario: PracticeScenario,
    brain: BrainState
  ): Promise<ChatMessage> {
    const now = new Date().toISOString();
    const activeWeak = brain.mistakes.find((m) => m.status === 'red' || m.status === 'yellow');

    if (!this.isConfigured()) {
      const recallLine = activeWeak
        ? `Quick warm-up recall first: instead of "${activeWeak.original}", how would you say it naturally?`
        : '';

      const contentMap: Record<PracticeScenario, string> = {
        smart: activeWeak
          ? `Hey! Welcome back to Stage ${brain.profile.currentStage}. ${recallLine} Once you try it, let's dive into a 2-minute stand-up update!`
          : `Hey! Ready for Stage ${brain.profile.currentStage} practice? Give me a quick 3-sentence summary of what you worked on recently—don't worry about perfection, just speak naturally.`,
        interview:
          "Hi, thanks for making time today! Let's jump right in: could you walk me through a recent technical challenge you owned end-to-end, and the key trade-off you had to make?",
        daily:
          "Morning! Let's kick off our quick stand-up sync. What did you ship yesterday, what's on your plate today, and is anything blocking you?",
        drill:
          '3-Minute Micro-Drill! Imagine your PM asks for a risky last-minute feature right before code freeze. Reply in 1–2 crisp sentences to push back politely.',
        polish:
          'Paste any Resume bullet, Slack message, Email, or LinkedIn bio in the Polish tab and I will upgrade it to crisp Silicon Valley tech English.',
      };

      return {
        id: makeId('msg'),
        role: 'coach',
        modality: 'text',
        content: contentMap[scenario] || contentMap.smart,
        timestamp: now,
        scenario,
        feedback: {
          upgrades: [],
          followUpHint:
            'Demo Mode 预览中 — 支持直接打字或发语音条体验，或在「设置」填入 Gemini API Key 解锁全能 AI 教练。',
        },
      };
    }

    const starterSchema = {
      type: Type.OBJECT,
      properties: {
        reply: { type: Type.STRING },
        followUpHint: { type: Type.STRING },
      },
      required: ['reply'],
    };

    const config = storageService.getConfig();
    try {
      const parsed = await withTimeout(
        this.runStructuredGenerate<{
          reply: string;
          followUpHint?: string;
        }>(
          config.preferredTextModel,
          buildCoachSystemPrompt(scenario, brain),
          `Generate a warm, crisp 2–3 sentence session starter for the "${scenario}" scenario. ${
            activeWeak
              ? `If natural, weave in a 15-second warm-up recall for their active weak spot: "${activeWeak.original}" -> "${activeWeak.upgrade}".`
              : ''
          } End with ONE clear prompt so the learner can reply immediately.`,
          starterSchema,
          { maxOutputTokens: 700, preferFastModel: true }
        ),
        10000,
        'Scenario starter timeout'
      );

      return {
        id: makeId('msg'),
        role: 'coach',
        modality: 'text',
        content: parsed.reply,
        timestamp: now,
        scenario,
        feedback: parsed.followUpHint
          ? { upgrades: [], followUpHint: parsed.followUpHint }
          : undefined,
      };
    } catch {
      return {
        id: makeId('msg'),
        role: 'coach',
        modality: 'text',
        content:
          "Hey! Let's start a quick tech English session. Tell me in 2–3 sentences what you're building or preparing for this week.",
        timestamp: now,
        scenario,
      };
    }
  }

  async reviewLiveTranscript(
    transcriptLines: string[],
    scenario: PracticeScenario,
    brain: BrainState
  ): Promise<{ summary: string; feedback: CoachFeedback } | null> {
    if (!this.isConfigured() || transcriptLines.length < 2) {
      return null;
    }

    try {
      const cappedLines = transcriptLines.slice(-30);
      let transcriptText = cappedLines.join('\n');
      if (transcriptText.length > 4000) {
        transcriptText = transcriptText.slice(-4000);
      }

      const reviewSchema = {
        type: Type.OBJECT,
        properties: {
          summary: {
            type: Type.STRING,
            description: 'Concise 1-2 sentence bilingual summary of the live call practice.',
          },
          feedback: {
            type: Type.OBJECT,
            properties: {
              praise: {
                type: Type.STRING,
                description: 'Brief encouraging observation in Chinese or bilingual.',
              },
              upgrades: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    original: { type: Type.STRING },
                    upgraded: { type: Type.STRING },
                    why: { type: Type.STRING },
                    patternTag: { type: Type.STRING },
                  },
                  required: ['original', 'upgraded', 'why', 'patternTag'],
                },
              },
              takeawayPhrase: {
                type: Type.OBJECT,
                properties: {
                  phrase: { type: Type.STRING },
                  meaning: { type: Type.STRING },
                  example: { type: Type.STRING },
                },
                required: ['phrase', 'meaning', 'example'],
              },
              followUpHint: {
                type: Type.STRING,
                description: 'Short suggested next step in Chinese.',
              },
            },
            required: ['upgrades'],
          },
        },
        required: ['summary', 'feedback'],
      };

      const systemInstruction = `You are a Silicon Valley Tech English Coach reviewing a finished live voice call transcript.
Learner Domain: ${brain.profile.domain}
Learner Stage: Stage ${brain.profile.currentStage}
Scenario: ${scenario}

Produce a concise post-call review JSON:
1. "summary": crisp 1-2 sentence summary of what the learner practiced and how they did.
2. "feedback.praise": 1 brief encouraging observation.
3. "feedback.upgrades": 1-2 highest-impact upgrades based on what the learner actually said (skip trivial greetings).
4. "feedback.takeawayPhrase": 1 high-value Silicon Valley phrase from or relevant to the call.
5. "feedback.followUpHint": short actionable next-step hint in Chinese.`;

      const config = storageService.getConfig();
      const parsed = await withTimeout(
        this.runStructuredGenerate<{
          summary: string;
          feedback: {
            praise?: string;
            upgrades?: Array<{
              original: string;
              upgraded: string;
              why: string;
              patternTag: string;
            }>;
            takeawayPhrase?: {
              phrase: string;
              meaning: string;
              example: string;
            };
            followUpHint?: string;
          };
        }>(
          config.preferredTextModel,
          systemInstruction,
          `Live Voice Call Transcript (${scenario}):\n${transcriptText}`,
          reviewSchema,
          { maxOutputTokens: 700, preferFastModel: true, timeoutMs: 12000 }
        ),
        12000,
        'Live transcript review timeout'
      );

      const upgrades = (parsed.feedback?.upgrades || [])
        .slice(0, 2)
        .filter((u) => Boolean(u && u.original && u.upgraded));

      return {
        summary: (parsed.summary || '').trim() || cappedLines.slice(-4).join(' | '),
        feedback: {
          praise: parsed.feedback?.praise,
          upgrades,
          takeawayPhrase: parsed.feedback?.takeawayPhrase?.phrase
            ? parsed.feedback.takeawayPhrase
            : undefined,
          followUpHint: parsed.feedback?.followUpHint,
        },
      };
    } catch {
      return null;
    }
  }

  async polishWriting(params: {
    category: PolishCategory;
    draft: string;
    contextNote?: string;
    brain: BrainState;
  }): Promise<PolishResult> {
    if (!this.isConfigured()) {
      const demo = buildDemoPolish(params.category, params.draft);
      await storageService.logSession({
        mode: 'polish',
        scenario: 'polish',
        summary: `Demo polish (${params.category})`,
        mistakesLogged: 0,
        phrasesSaved: 0,
      });
      return demo;
    }

    const polishSchema = {
      type: Type.OBJECT,
      properties: {
        primary: {
          type: Type.STRING,
          description: 'Ready-to-use idiomatic primary rewrite.',
        },
        alternative: {
          type: Type.STRING,
          description: 'Alternative version with a slightly different tone.',
        },
        alternativeLabel: {
          type: Type.STRING,
          description: 'Short label describing the alternative tone (e.g., Executive / Ultra-Concise).',
        },
        notes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              before: { type: Type.STRING },
              after: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ['before', 'after', 'reason'],
          },
        },
        suggestedPhrases: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              phrase: { type: Type.STRING },
              meaning: { type: Type.STRING },
              example: { type: Type.STRING },
            },
            required: ['phrase', 'meaning', 'example'],
          },
        },
      },
      required: ['primary', 'alternative', 'alternativeLabel', 'notes', 'suggestedPhrases'],
    };

    const config = storageService.getConfig();
    const systemInstruction = `You are a Principal Tech Communication Coach specializing in Silicon Valley ${params.category} writing.
Learner Domain: ${params.brain.profile.domain}
Materials Context:\n${buildMaterialsBlock(params.brain)}

Rewrite the draft into crisp, natural, high-impact tech English. Provide:
1. "primary": immediately usable version
2. "alternative": alternative tone version + "alternativeLabel"
3. "notes": 1-3 concrete before -> after upgrades with brief Chinese rationale
4. "suggestedPhrases": 1-2 reusable phrases with Chinese meaning & example.`;

    const result = await this.runStructuredGenerate<PolishResult>(
      config.preferredTextModel,
      systemInstruction,
      `Category: ${params.category}\n${
        params.contextNote ? `Context Note: ${params.contextNote}\n` : ''
      }Draft:\n${params.draft}`,
      polishSchema
    );

    if (result.suggestedPhrases?.[0]?.phrase) {
      await storageService.savePhrase({
        phrase: result.suggestedPhrases[0].phrase,
        meaning: result.suggestedPhrases[0].meaning,
        example: result.suggestedPhrases[0].example,
        scenario: 'polish',
      });
    }

    await storageService.logSession({
      mode: 'polish',
      scenario: 'polish',
      summary: `Polished ${params.category} draft (${params.draft.slice(0, 48)})`,
      mistakesLogged: 0,
      phrasesSaved: result.suggestedPhrases?.length ? 1 : 0,
    });

    return result;
  }

  private speakGeneration = 0;

  async speakText(text: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    unlockMobileAudio('playback');

    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;

    const myGen = ++this.speakGeneration;
    stopActiveTtsPlayback();

    let cancelledSpeech = false;
    if ('speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        try {
          synth.cancel();
          cancelledSpeech = true;
        } catch {
          // Ignore speechSynthesis cancel errors
        }
      }
    }

    // Primary: Gemini Neural Audio TTS when API key is configured
    if (this.isConfigured()) {
      const config = storageService.getConfig();
      const ai = new GoogleGenAI({ apiKey: config.geminiApiKey.trim() });
      const ttsCandidates = Array.from(
        new Set(
          [this.workingTtsModel, ...PREFERRED_TTS_ORDER]
            .filter((m): m is string => Boolean(m))
            .filter((m) => !this.failedTtsModels.has(m))
        )
      );

      for (const ttsModel of ttsCandidates) {
        if (this.speakGeneration !== myGen) {
          return;
        }
        try {
          const response = await withTimeout(
            ai.models.generateContent({
              model: ttsModel,
              contents: [
                {
                  role: 'user',
                  parts: [{ text: 'Read naturally in clear conversational English: ' + clean }],
                },
              ],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: config.voiceName || 'Aoede',
                    },
                  },
                },
              },
            }),
            10000,
            'TTS timeout'
          );

          if (this.speakGeneration !== myGen) {
            return;
          }

          const parts = response.candidates?.[0]?.content?.parts || [];
          const audioPart = parts.find((p) => Boolean(p.inlineData?.data));
          const inlineData = audioPart?.inlineData;
          if (inlineData?.data) {
            this.workingTtsModel = ttsModel;
            await playAudioBase64(inlineData.data, inlineData.mimeType);
            return;
          }
        } catch (err) {
          if (this.speakGeneration !== myGen) {
            return;
          }
          const msg = getErrorText(err).toLowerCase();
          if (isModelNotFoundError(err)) {
            this.failedTtsModels.add(ttsModel);
            if (this.workingTtsModel === ttsModel) {
              this.workingTtsModel = null;
            }
          }
          if (
            msg.includes('api key') ||
            msg.includes('401') ||
            msg.includes('403') ||
            msg.includes('429') ||
            msg.includes('timeout') ||
            msg.includes('超时') ||
            msg.includes('failed to fetch') ||
            msg.includes('load failed') ||
            msg.includes('networkerror')
          ) {
            break;
          }
        }
      }
    }

    if (this.speakGeneration !== myGen || !('speechSynthesis' in window)) {
      return;
    }

    const synth = window.speechSynthesis;
    if (cancelledSpeech || synth.speaking || synth.pending) {
      if (synth.speaking || synth.pending) {
        try {
          synth.cancel();
        } catch {
          // ignore
        }
      }
      await new Promise((r) => setTimeout(r, 70));
      if (this.speakGeneration !== myGen) return;
    }

    return new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = 'en-US';
      utterance.rate = 0.98;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      const pickVoice = () => {
        const voices = synth.getVoices();
        if (!voices.length) return;
        const preferred =
          voices.find((v) => v.name.includes('Google US English')) ||
          voices.find((v) => v.name === 'Samantha') ||
          voices.find((v) => v.lang === 'en-US' && v.localService) ||
          voices.find((v) => v.lang.startsWith('en-US')) ||
          voices.find((v) => v.lang.startsWith('en'));
        if (preferred) utterance.voice = preferred;
      };

      let onVoicesChanged: (() => void) | null = null;
      pickVoice();
      if (!utterance.voice && typeof synth.addEventListener === 'function') {
        onVoicesChanged = () => {
          pickVoice();
          if (utterance.voice && onVoicesChanged) {
            synth.removeEventListener('voiceschanged', onVoicesChanged);
            onVoicesChanged = null;
          }
        };
        synth.addEventListener('voiceschanged', onVoicesChanged);
      }

      let settled = false;
      let guardTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (guardTimer !== null) {
          clearTimeout(guardTimer);
          guardTimer = null;
        }
        if (onVoicesChanged && typeof synth.removeEventListener === 'function') {
          synth.removeEventListener('voiceschanged', onVoicesChanged);
          onVoicesChanged = null;
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      utterance.onend = finish;
      utterance.onerror = finish;
      // Safety timeout in case mobile Safari drops onend
      const guardMs = Math.min(30000, Math.max(4000, clean.length * 110));
      guardTimer = setTimeout(finish, guardMs);

      try {
        synth.resume();
        synth.speak(utterance);
      } catch {
        finish();
      }
    });
  }

  stopSpeaking(): void {
    this.speakGeneration += 1;
    stopActiveTtsPlayback();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        try {
          synth.cancel();
        } catch {
          // Ignore speechSynthesis cancel errors
        }
      }
    }
  }
}

export const geminiTextService: IGeminiTextService = new GeminiTextServiceImpl();
