import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer, PreviewServer } from 'vite';
import type { BrainState, MistakeItem, ProgressionStage } from '../src/types';

const REFERENCES_DIR = '/home/antigravity/tech-english-coach/references';
const BRAIN_JSON_PATH = path.join(REFERENCES_DIR, 'brain_state.json');
const LEARNER_MEMORY_MD_PATH = path.join(REFERENCES_DIR, 'learner_memory.md');
const CUSTOM_MATERIALS_MD_PATH = path.join(REFERENCES_DIR, 'custom_materials.md');

const STAGE_META: Record<ProgressionStage, { title: string; goal: string }> = {
  1: {
    title: 'Stage 1 — 去中式化与流利骨架',
    goal: 'Build natural tech-workplace verb/phrase habits and deliver smooth 3–5 sentence answers without literal Chinese-to-English translation.',
  },
  2: {
    title: 'Stage 2 — 结构化表达（结论先行 & STAR）',
    goal: 'Structure project stories and meeting updates clearly (Context → Action → Impact/Metrics).',
  },
  3: {
    title: 'Stage 3 — Senior 专业感与技术深度',
    goal: 'Articulate trade-offs, system design decisions, ownership, and data impact concisely.',
  },
  4: {
    title: 'Stage 4 — 高压追问与职场博弈',
    goal: 'Handle tough interviewer follow-ups, push back politely, align cross-functional teams, and manage up.',
  },
};

export function createSeedBrainState(): BrainState {
  const now = new Date().toISOString();
  return {
    version: 1,
    updatedAt: now,
    profile: {
      domain: 'Tech / Engineering / Data (技术 / 研发 / 数据方向)',
      levelNote:
        'Can communicate basically; goal is upgrading to idiomatic, crisp, professional tech-workplace English.',
      coachingStyle:
        'Warm encouragement + surgical feedback (1–2 highest-impact upgrades per turn).',
      currentStage: 1,
      completedSessions: 0,
      streakDays: 0,
      lastPracticeDate: null,
      nextRecommendedStep:
        'Run a 3-minute baseline warmup (1 self-intro or 1 daily stand-up update) to capture initial strengths and top 2–3 recurring patterns.',
    },
    mistakes: [
      {
        id: 'm_seed_1',
        pattern: 'Literal Verb Collocation (中式动词搭配)',
        original: 'Let us open a meeting to talk about this.',
        upgrade: "Let's kick off a quick sync to align on this.",
        explanation:
          'Tech teams say "kick off a sync" and "align on" rather than translating "开个会" literally as "open a meeting".',
        scenario: 'daily',
        seenCount: 1,
        masteryStreak: 0,
        status: 'red',
        createdAt: now,
        lastReviewedAt: now,
      },
      {
        id: 'm_seed_2',
        pattern: 'Tech Action Verb (研发协同高频词)',
        original: 'We need to help the downstream team solve their block.',
        upgrade: 'We need to unblock the downstream team.',
        explanation:
          'Use the crisp verb "unblock" in stand-ups and Slack instead of wordy phrases like "solve their block".',
        scenario: 'daily',
        seenCount: 1,
        masteryStreak: 1,
        status: 'yellow',
        createdAt: now,
        lastReviewedAt: now,
      },
    ],
    phrasebook: [
      {
        id: 'p_seed_1',
        phrase: 'kick off a sync',
        meaning: '发起一次简短同步会 / 开启对齐沟通',
        example: "Let's kick off a quick sync with infra to finalize the API contract.",
        scenario: 'daily',
        reviews: 0,
        createdAt: now,
      },
      {
        id: 'p_seed_2',
        phrase: 'unblock the downstream team',
        meaning: '帮下游团队扫清卡点 / 解除阻塞',
        example: 'Shipping this schema fix today will unblock the downstream data team.',
        scenario: 'daily',
        reviews: 0,
        createdAt: now,
      },
    ],
    materials: {
      targetRoles: '',
      resumeHighlights: '',
      starStories: '',
      customNotes: '',
    },
    sessions: [],
    chatHistory: [],
  };
}

function escapeCell(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function statusBadge(status: MistakeItem['status']): string {
  switch (status) {
    case 'red':
      return '🔴 未攻克';
    case 'yellow':
      return '🟡 改善中';
    case 'green':
      return '🟢 已内化';
    default:
      return '🔴 未攻克';
  }
}

export function renderLearnerMemoryMarkdown(brain: BrainState): string {
  const stage = STAGE_META[brain.profile.currentStage] ?? STAGE_META[1];

  const mistakeRows =
    brain.mistakes.length > 0
      ? brain.mistakes
          .map(
            (m, idx) =>
              `| M${idx + 1} | ${escapeCell(m.pattern)} | ${escapeCell(m.original)} | ${escapeCell(m.upgrade)} | ${m.seenCount} | ${statusBadge(m.status)} |`
          )
          .join('\n')
      : '| — | *(尚无记录，首次练习后自动录入)* | — | — | 0 | — |';

  const phraseRows =
    brain.phrasebook.length > 0
      ? brain.phrasebook
          .map(
            (p) =>
              `| ${escapeCell(p.phrase)} | ${escapeCell(p.scenario)} | ${escapeCell(p.meaning)}${p.example ? ` — _"${escapeCell(p.example)}"_` : ''} | ${p.reviews} |`
          )
          .join('\n')
      : '| *(练习中积累的地道表达将自动存入这里)* | — | — | 0 |';

  const sessionLines =
    brain.sessions.length > 0
      ? brain.sessions
          .slice(-15)
          .reverse()
          .map(
            (s) =>
              `- **${s.date.slice(0, 10)}** [\`${s.mode}\` / \`${s.scenario}\`]: ${escapeCell(s.summary)} (mistakes: ${s.mistakesLogged}, phrases: ${s.phrasesSaved})`
          )
          .join('\n')
      : '- *(尚未开始首次训练)*';

  return `# Learner Long-Term Memory & Growth Ledger (长期成长档案)

> Last synced from PWA: \`${brain.updatedAt}\`

## 1. Learner Profile
- **Domain**: ${brain.profile.domain}
- **Baseline**: ${brain.profile.levelNote}
- **Coaching Style**: ${brain.profile.coachingStyle}
- **Device**: Mobile-first (PWA + Antigravity Shared Brain).

## 2. Current Progression Stage
- **Active Stage**: \`${stage.title}\`
- **Stage Goal**: ${stage.goal}
- **Completed Sessions**: ${brain.profile.completedSessions} (Streak: ${brain.profile.streakDays} days)
- **Next Recommended Step**: ${brain.profile.nextRecommendedStep}

## 3. Recurring Weaknesses & Chinglish Tracker (高频问题追踪)
> Status legend: \`🔴 未攻克\` (needs active recall) | \`🟡 改善中\` (getting better, verify again) | \`🟢 已内化\` (mastered!)

| ID | Pattern / Issue | Original Example | Idiomatic Upgrade | Seen | Status |
|---|---|---|---|---|---|
${mistakeRows}

## 4. Personal Phrasebook (专属高光句库)
| Expression | Scenario | Meaning / Usage | Reviews |
|---|---|---|---|
${phraseRows}

## 5. Session History (最近练习记录)
${sessionLines}
`;
}

export function renderCustomMaterialsMarkdown(brain: BrainState): string {
  const sectionBody = (text: string) => {
    const trimmed = (text || '').trim();
    return trimmed ? trimmed : '- *(待补充)*';
  };

  return `# Custom Training Materials (专属训练素材库)

> 用户后续补充的简历、目标 JD、项目经历、面试题库、职场邮件模板或自定义词表都会整理保存在这里，练习时自动调用。
> Last synced: \`${brain.updatedAt}\`

## 1. Target Roles & JDs (目标岗位与 JD)
${sectionBody(brain.materials.targetRoles)}

## 2. Resume & Self-Introduction Drafts (简历与自我介绍素材)
${sectionBody(brain.materials.resumeHighlights)}

## 3. STAR Project Stories (核心项目经历)
${sectionBody(brain.materials.starStories)}

## 4. Custom Study Notes & Scenarios (其他补充材料)
${sectionBody(brain.materials.customNotes)}
`;
}

function ensureReferencesDir(): void {
  fs.mkdirSync(REFERENCES_DIR, { recursive: true });
}

function readOrInitBrainState(): BrainState {
  ensureReferencesDir();
  if (!fs.existsSync(BRAIN_JSON_PATH)) {
    const seed = createSeedBrainState();
    persistBrainState(seed);
    return seed;
  }
  try {
    const raw = fs.readFileSync(BRAIN_JSON_PATH, 'utf-8');
    return JSON.parse(raw) as BrainState;
  } catch {
    const seed = createSeedBrainState();
    persistBrainState(seed);
    return seed;
  }
}

function persistBrainState(brain: BrainState): void {
  ensureReferencesDir();
  fs.writeFileSync(BRAIN_JSON_PATH, JSON.stringify(brain, null, 2) + '\n', 'utf-8');
  fs.writeFileSync(LEARNER_MEMORY_MD_PATH, renderLearnerMemoryMarkdown(brain), 'utf-8');
  fs.writeFileSync(CUSTOM_MATERIALS_MD_PATH, renderCustomMaterialsMarkdown(brain), 'utf-8');
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function attachMemoryMiddleware(server: ViteDevServer | PreviewServer): void {
  server.middlewares.use('/api/memory', async (req, res, next) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '' && urlPath !== '/') {
      return next();
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'GET') {
      try {
        const brain = readOrInitBrainState();
        sendJson(res, 200, brain);
      } catch (err) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Failed to read brain state',
        });
      }
      return;
    }

    if (req.method === 'POST') {
      try {
        const bodyText = await readRequestBody(req);
        const parsed = JSON.parse(bodyText) as BrainState;
        if (!parsed || typeof parsed !== 'object' || !parsed.profile) {
          sendJson(res, 400, { error: 'Invalid BrainState payload' });
          return;
        }
        persistBrainState(parsed);
        sendJson(res, 200, { ok: true, updatedAt: parsed.updatedAt });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Failed to save brain state',
        });
      }
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  });
}

export function memoryBridgePlugin(): Plugin {
  return {
    name: 'tech-english-coach-memory-bridge',
    configureServer(server) {
      attachMemoryMiddleware(server);
    },
    configurePreviewServer(server) {
      attachMemoryMiddleware(server);
    },
  };
}
