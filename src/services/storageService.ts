import type {
  AppConfig,
  BrainState,
  ChatMessage,
  IStorageService,
  MistakeItem,
  PhraseItem,
  PracticeScenario,
  SessionRecord,
  SyncStatus,
} from '../types';

const BRAIN_STORAGE_KEY = 'tec_brain_v1';
const CONFIG_STORAGE_KEY = 'tec_config_v1';
const GIST_FILENAME = 'tech-english-coach-brain.json';
const REPO_BRAIN_PATH = 'brain_state.json';
const DEFAULT_GITHUB_REPO = 'yifei1014/tech-english-coach-brain';

const DEFAULT_CONFIG: AppConfig = {
  geminiApiKey: '',
  preferredTextModel: 'gemini-3.5-flash-lite',
  preferredLiveModel: 'gemini-4-live',
  voiceName: 'Aoede',
  githubToken: '',
  githubRepo: DEFAULT_GITHUB_REPO,
  gistId: '',
  showLiveSubtitles: true,
};

function sanitizeTextModel(model?: string): string {
  const trimmed = (model || '').trim();
  if (
    !trimmed ||
    /^gemini-(1\.|2\.0|2\.5-flash($|-lite)|2\.5-pro)/i.test(trimmed) ||
    /embedding|tts|transcribe|translate|live|imagen|veo|banana|genie|cyber|aqa|robotics/i.test(
      trimmed
    )
  ) {
    return 'gemini-3.5-flash-lite';
  }
  return trimmed;
}

function sanitizeLiveModel(model?: string): string {
  const trimmed = (model || '').trim();
  if (
    !trimmed ||
    /^gemini-(2\.0|2\.5|live-2\.5)/i.test(trimmed) ||
    /transcribe|translate/i.test(trimmed)
  ) {
    return 'gemini-4-live';
  }
  return trimmed;
}

function createInitialBrainState(): BrainState {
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

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function encodeBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(encoded: string): string {
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s/g, '');
  const binary = atob(cleaned);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function isStandaloneApp(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as { standalone?: boolean }).standalone === true)
  );
}

function cloneBrain(brain: BrainState): BrainState {
  return JSON.parse(JSON.stringify(brain)) as BrainState;
}

function mergeMistakes(a: MistakeItem[], b: MistakeItem[]): MistakeItem[] {
  const result: MistakeItem[] = [];
  const byUpgrade = new Map<string, number>();
  const byOriginal = new Map<string, number>();

  const upsert = (item: MistakeItem) => {
    const uKey = normalizeText(item.upgrade);
    const oKey = normalizeText(item.original);
    let idx = uKey ? byUpgrade.get(uKey) : undefined;
    if (idx === undefined && oKey) {
      idx = byOriginal.get(oKey);
    }

    if (idx === undefined) {
      const nextIdx = result.length;
      result.push({ ...item });
      if (uKey) byUpgrade.set(uKey, nextIdx);
      if (oKey) byOriginal.set(oKey, nextIdx);
    } else {
      const existing = result[idx];
      const existingReview = Date.parse(existing.lastReviewedAt || existing.createdAt || '0') || 0;
      const incomingReview = Date.parse(item.lastReviewedAt || item.createdAt || '0') || 0;
      const newer = incomingReview >= existingReview ? item : existing;
      result[idx] = {
        ...newer,
        seenCount: Math.max(existing.seenCount, item.seenCount),
        createdAt:
          (Date.parse(existing.createdAt) || Infinity) <= (Date.parse(item.createdAt) || Infinity)
            ? existing.createdAt
            : item.createdAt,
      };
    }
  };

  for (const m of a) upsert(m);
  for (const m of b) upsert(m);
  return result;
}

function mergePhrasebook(a: PhraseItem[], b: PhraseItem[]): PhraseItem[] {
  const result: PhraseItem[] = [];
  const byPhrase = new Map<string, number>();

  const upsert = (item: PhraseItem) => {
    const key = normalizeText(item.phrase);
    const idx = key ? byPhrase.get(key) : undefined;
    if (idx === undefined) {
      const nextIdx = result.length;
      result.push({ ...item });
      if (key) byPhrase.set(key, nextIdx);
    } else {
      const existing = result[idx];
      result[idx] = {
        ...existing,
        meaning: existing.meaning || item.meaning,
        example: existing.example || item.example,
        reviews: Math.max(existing.reviews, item.reviews),
      };
    }
  };

  for (const p of a) upsert(p);
  for (const p of b) upsert(p);
  return result;
}

function mergeSessions(a: SessionRecord[], b: SessionRecord[]): SessionRecord[] {
  const byId = new Map<string, SessionRecord>();
  for (const s of [...a, ...b]) {
    if (s && s.id) byId.set(s.id, s);
  }
  return Array.from(byId.values()).sort((x, y) => x.date.localeCompare(y.date));
}

function mergeChatHistory(
  a: ChatMessage[],
  b: ChatMessage[],
  newerHasCleared: boolean
): ChatMessage[] {
  if (newerHasCleared) return [];
  const byId = new Map<string, ChatMessage>();
  for (const msg of [...a, ...b]) {
    if (msg && msg.id) {
      byId.set(msg.id, msg);
    }
  }
  const sorted = Array.from(byId.values()).sort((x, y) => {
    const tx = Date.parse(x.timestamp || '0') || 0;
    const ty = Date.parse(y.timestamp || '0') || 0;
    if (tx !== ty) return tx - ty;
    return (x.timestamp || '').localeCompare(y.timestamp || '');
  });
  return sorted.length > 80 ? sorted.slice(-80) : sorted;
}

function mergeBrains(local: BrainState, remote: BrainState): BrainState {
  const localTs = Date.parse(local.updatedAt || '0') || 0;
  const remoteTs = Date.parse(remote.updatedAt || '0') || 0;
  const newer = remoteTs > localTs ? remote : local;
  const older = remoteTs > localTs ? local : remote;
  const newerTs = Math.max(localTs, remoteTs);
  const olderTs = Math.min(localTs, remoteTs);

  const mergedSessions = mergeSessions(local.sessions || [], remote.sessions || []);

  const localDate = local.profile?.lastPracticeDate || null;
  const remoteDate = remote.profile?.lastPracticeDate || null;
  const localStreak = local.profile?.streakDays || 0;
  const remoteStreak = remote.profile?.streakDays || 0;

  let mergedLastDate: string | null = null;
  let mergedStreak = 0;

  if (localDate && remoteDate) {
    if (localDate === remoteDate) {
      mergedLastDate = localDate;
      mergedStreak = Math.max(localStreak, remoteStreak);
    } else if (localDate > remoteDate) {
      mergedLastDate = localDate;
      mergedStreak = localStreak;
    } else {
      mergedLastDate = remoteDate;
      mergedStreak = remoteStreak;
    }
  } else if (localDate) {
    mergedLastDate = localDate;
    mergedStreak = localStreak;
  } else if (remoteDate) {
    mergedLastDate = remoteDate;
    mergedStreak = remoteStreak;
  } else {
    mergedLastDate = null;
    mergedStreak = Math.max(localStreak, remoteStreak);
  }

  const newerHasClearedChat =
    newerTs > olderTs &&
    (newer.chatHistory?.length || 0) === 0 &&
    (older.chatHistory?.length || 0) > 0;

  return {
    version: Math.max(local.version || 1, remote.version || 1),
    updatedAt: newer.updatedAt || new Date().toISOString(),
    profile: {
      ...older.profile,
      ...newer.profile,
      completedSessions: Math.max(
        local.profile?.completedSessions || 0,
        remote.profile?.completedSessions || 0,
        mergedSessions.length
      ),
      lastPracticeDate: mergedLastDate,
      streakDays: mergedStreak,
    },
    mistakes: mergeMistakes(local.mistakes || [], remote.mistakes || []),
    phrasebook: mergePhrasebook(local.phrasebook || [], remote.phrasebook || []),
    materials: {
      targetRoles: newer.materials?.targetRoles || older.materials?.targetRoles || '',
      resumeHighlights: newer.materials?.resumeHighlights || older.materials?.resumeHighlights || '',
      starStories: newer.materials?.starStories || older.materials?.starStories || '',
      customNotes: newer.materials?.customNotes || older.materials?.customNotes || '',
    },
    sessions: mergedSessions,
    chatHistory: mergeChatHistory(
      local.chatHistory || [],
      remote.chatHistory || [],
      newerHasClearedChat
    ),
  };
}

class StorageServiceImpl implements IStorageService {
  private brain: BrainState = createInitialBrainState();
  private config: AppConfig = { ...DEFAULT_CONFIG };
  private syncStatus: SyncStatus = {
    state: 'local_only',
    channel: 'browser_storage',
    lastSyncedAt: null,
  };
  private syncListeners = new Set<(status: SyncStatus) => void>();
  private brainListeners = new Set<(brain: BrainState) => void>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private localBridgeAvailable = false;
  private initialized = false;
  private visibilityBound = false;
  private repoFileSha: string | null = null;
  private syncInFlight: Promise<SyncStatus> | null = null;
  private syncQueued = false;

  constructor() {
    this.config = this.loadConfigFromStorage();
    const stored = this.loadBrainFromStorage();
    if (stored) {
      this.brain = stored;
    }
  }

  private loadConfigFromStorage(): AppConfig {
    try {
      if (typeof localStorage === 'undefined') return { ...DEFAULT_CONFIG };
      const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG };
      const parsed = JSON.parse(raw) as Partial<AppConfig>;
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        preferredTextModel: sanitizeTextModel(parsed.preferredTextModel),
        preferredLiveModel: sanitizeLiveModel(parsed.preferredLiveModel),
        githubRepo:
          typeof parsed.githubRepo === 'string' && parsed.githubRepo.trim()
            ? parsed.githubRepo.trim()
            : DEFAULT_GITHUB_REPO,
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  private saveConfigToStorage(cfg: AppConfig): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  private loadBrainFromStorage(): BrainState | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(BRAIN_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as BrainState;
      if (!parsed || typeof parsed !== 'object' || !parsed.profile) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private saveBrainToStorage(brain: BrainState): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BRAIN_STORAGE_KEY, JSON.stringify(brain));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  private notifyBrainListeners(): void {
    const snapshot = this.getBrain();
    for (const listener of this.brainListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate listener failures
      }
    }
  }

  private setSyncStatus(next: SyncStatus): void {
    this.syncStatus = { ...next };
    for (const listener of this.syncListeners) {
      try {
        listener(this.getSyncStatus());
      } catch {
        // Isolate listener failures
      }
    }
  }

  private resolveChannel(localOk: boolean, gistOk: boolean): SyncStatus['channel'] {
    if (localOk && gistOk) return 'local_bridge_and_gist';
    if (localOk) return 'local_bridge';
    if (gistOk) return 'github_gist';
    return 'browser_storage';
  }

  private async fetchLocalBridge(): Promise<BrainState | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch('./api/memory', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        return null;
      }
      const data = (await res.json()) as BrainState;
      if (!data || !data.profile) return null;
      this.localBridgeAvailable = true;
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async pushLocalBridge(brain: BrainState): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch('./api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(brain),
        signal: controller.signal,
      });
      if (res.ok) {
        this.localBridgeAvailable = true;
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchGithubGist(): Promise<BrainState | null> {
    const { githubToken, gistId } = this.config;
    const cleanGistId = gistId.trim();
    const cleanToken = githubToken.trim();
    if (!cleanGistId) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (cleanToken) {
        headers.Authorization = `Bearer ${cleanToken}`;
      }
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cleanGistId)}`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const gist = (await res.json()) as {
        files?: Record<string, { content?: string; raw_url?: string }>;
      };
      const file = gist.files?.[GIST_FILENAME];
      if (!file) return null;
      let rawContent = file.content;
      if (!rawContent && file.raw_url) {
        const rawRes = await fetch(file.raw_url);
        if (rawRes.ok) rawContent = await rawRes.text();
      }
      if (!rawContent) return null;
      const parsed = JSON.parse(rawContent) as BrainState;
      return parsed && parsed.profile ? parsed : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async pushGithubGist(brain: BrainState): Promise<boolean> {
    const { githubToken, gistId } = this.config;
    if (!githubToken || !gistId) return false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          files: {
            [GIST_FILENAME]: {
              content: JSON.stringify(brain, null, 2),
            },
          },
        }),
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private getRepoParts(): { owner: string; repo: string; fullName: string } | null {
    const raw = (this.config.githubRepo || '').trim();
    if (!raw.includes('/')) return null;
    const parts = raw.split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length !== 2) return null;
    return { owner: parts[0], repo: parts[1], fullName: `${parts[0]}/${parts[1]}` };
  }

  private hasRepoSyncConfigured(): boolean {
    return Boolean(this.config.githubToken.trim() && this.getRepoParts());
  }

  private async fetchGithubRepoBrain(): Promise<BrainState | null> {
    const token = this.config.githubToken.trim();
    const repo = this.getRepoParts();
    if (!token || !repo) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/contents/${REPO_BRAIN_PATH}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
        },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.status === 404) {
        this.repoFileSha = null;
        return null;
      }
      if (!res.ok) return null;
      const data = (await res.json()) as {
        sha?: string;
        content?: string;
      };
      if (data.sha) {
        this.repoFileSha = data.sha;
      }
      if (!data.content) return null;
      const decoded = decodeBase64Utf8(data.content);
      const parsed = JSON.parse(decoded) as BrainState;
      return parsed && parsed.profile ? parsed : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async pushGithubRepoBrain(brain: BrainState, isRetry = false): Promise<boolean> {
    const token = this.config.githubToken.trim();
    const repo = this.getRepoParts();
    if (!token || !repo) return false;

    const url = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/contents/${REPO_BRAIN_PATH}`;

    // Fetch current SHA first if unknown so updates to existing files succeed cleanly
    if (this.repoFileSha === null) {
      const remote = await this.fetchGithubRepoBrain();
      if (remote) {
        brain = mergeBrains(this.brain, remote);
        this.brain = brain;
        this.saveBrainToStorage(this.brain);
        this.notifyBrainListeners();
      } else {
        brain = this.brain;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const payload: {
        message: string;
        content: string;
        sha?: string;
      } = {
        message: 'Auto-sync coach memory',
        content: encodeBase64Utf8(JSON.stringify(brain, null, 2) + '\n'),
      };
      if (this.repoFileSha) {
        payload.sha = this.repoFileSha;
      }

      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if ((res.status === 409 || res.status === 422) && !isRetry) {
        this.repoFileSha = null;
        return this.pushGithubRepoBrain(this.brain, true);
      }
      if (!res.ok) return false;

      const result = (await res.json()) as { content?: { sha?: string } };
      if (result.content?.sha) {
        this.repoFileSha = result.content.sha;
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private bindVisibilityFlush(): void {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        void this.syncNow();
      }
    });
  }

  private scheduleDebouncedSync(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow();
    }, 800);
  }

  async init(): Promise<BrainState> {
    this.consumePairingHashIfPresent();
    this.config = this.loadConfigFromStorage();
    this.bindVisibilityFlush();

    const localStored = this.loadBrainFromStorage();
    const initialNow = new Date().toISOString();
    let merged = localStored ? localStored : createInitialBrainState();
    if (!localStored) {
      merged.updatedAt = '1970-01-01T00:00:00.000Z';
    }

    const hasRepoSync = this.hasRepoSyncConfigured();
    const hasGistRead = !hasRepoSync && Boolean(this.config.gistId.trim() && !this.config.gistId.includes('/'));
    const hasGistWrite = hasGistRead && Boolean(this.config.githubToken.trim());

    const [bridgeBrain, cloudBrain] = await Promise.all([
      this.fetchLocalBridge(),
      hasRepoSync
        ? this.fetchGithubRepoBrain()
        : hasGistRead
          ? this.fetchGithubGist()
          : Promise.resolve(null),
    ]);

    if (bridgeBrain) {
      merged = mergeBrains(merged, bridgeBrain);
    }
    if (cloudBrain) {
      merged = mergeBrains(merged, cloudBrain);
    }
    if (!localStored && !bridgeBrain && !cloudBrain) {
      merged.updatedAt = initialNow;
    }

    this.brain = merged;
    this.saveBrainToStorage(this.brain);

    const gistPullOk = hasGistRead && Boolean(cloudBrain);

    if (this.localBridgeAvailable || hasRepoSync || hasGistWrite || gistPullOk) {
      // Push back merged state if writable remote exists
      const [localPushOk, cloudPushOk] = await Promise.all([
        this.localBridgeAvailable ? this.pushLocalBridge(this.brain) : Promise.resolve(false),
        hasRepoSync
          ? this.pushGithubRepoBrain(this.brain)
          : hasGistWrite
            ? this.pushGithubGist(this.brain)
            : Promise.resolve(false),
      ]);
      const finalChannel = this.resolveChannel(localPushOk, cloudPushOk || gistPullOk);
      this.setSyncStatus({
        state: finalChannel === 'browser_storage' ? 'error' : 'synced',
        channel: finalChannel,
        lastSyncedAt:
          finalChannel === 'browser_storage' ? null : new Date().toISOString(),
        message:
          finalChannel === 'browser_storage'
            ? '云端仓库连接失败，请检查仓库名与 Token 权限'
            : !hasRepoSync && !hasGistWrite && gistPullOk
              ? '已拉取云端档案（只读模式，填入 GitHub Token 可写回）'
              : undefined,
      });
    } else if (hasGistRead) {
      this.setSyncStatus({
        state: 'error',
        channel: 'browser_storage',
        lastSyncedAt: null,
        message: '无法拉取云端 Gist，请检查 Gist ID',
      });
    } else {
      this.setSyncStatus({
        state: 'local_only',
        channel: 'browser_storage',
        lastSyncedAt: null,
        message: 'Saved locally in browser storage',
      });
    }

    this.initialized = true;
    this.notifyBrainListeners();
    return this.getBrain();
  }

  getBrain(): BrainState {
    return cloneBrain(this.brain);
  }

  async updateBrain(mutator: (draft: BrainState) => void): Promise<BrainState> {
    const draft = cloneBrain(this.brain);
    mutator(draft);
    if (draft.chatHistory.length > 80) {
      draft.chatHistory = draft.chatHistory.slice(-80);
    }
    draft.updatedAt = new Date().toISOString();
    this.brain = draft;
    this.saveBrainToStorage(this.brain);
    this.notifyBrainListeners();
    this.scheduleDebouncedSync();
    return this.getBrain();
  }

  deleteMistake(id: string): BrainState {
    const draft = cloneBrain(this.brain);
    const next = draft.mistakes.filter((m) => m.id !== id);
    if (next.length !== draft.mistakes.length) {
      draft.mistakes = next;
      draft.updatedAt = new Date().toISOString();
      this.brain = draft;
      this.saveBrainToStorage(this.brain);
      this.notifyBrainListeners();
      this.scheduleDebouncedSync();
    }
    return this.getBrain();
  }

  deletePhrase(id: string): BrainState {
    const draft = cloneBrain(this.brain);
    const next = draft.phrasebook.filter((p) => p.id !== id);
    if (next.length !== draft.phrasebook.length) {
      draft.phrasebook = next;
      draft.updatedAt = new Date().toISOString();
      this.brain = draft;
      this.saveBrainToStorage(this.brain);
      this.notifyBrainListeners();
      this.scheduleDebouncedSync();
    }
    return this.getBrain();
  }

  clearChatHistory(): BrainState {
    const draft = cloneBrain(this.brain);
    draft.chatHistory = [];
    draft.updatedAt = new Date().toISOString();
    this.brain = draft;
    this.saveBrainToStorage(this.brain);
    this.notifyBrainListeners();
    this.scheduleDebouncedSync();
    return this.getBrain();
  }

  async recordMistake(input: {
    pattern: string;
    original: string;
    upgrade: string;
    explanation: string;
    scenario: PracticeScenario;
  }): Promise<MistakeItem> {
    const now = new Date().toISOString();
    const normUpgrade = normalizeText(input.upgrade);
    const normOriginal = normalizeText(input.original);
    let savedItem!: MistakeItem;

    await this.updateBrain((draft) => {
      const existing = draft.mistakes.find(
        (m) =>
          (normUpgrade && normalizeText(m.upgrade) === normUpgrade) ||
          (normOriginal && normalizeText(m.original) === normOriginal)
      );

      if (existing) {
        existing.seenCount += 1;
        existing.status = 'red';
        existing.masteryStreak = 0;
        existing.lastReviewedAt = now;
        if (input.pattern) existing.pattern = input.pattern;
        if (input.original) existing.original = input.original;
        if (input.upgrade) existing.upgrade = input.upgrade;
        if (input.explanation) existing.explanation = input.explanation;
        existing.scenario = input.scenario;
        savedItem = { ...existing };
      } else {
        const created: MistakeItem = {
          id: makeId('m'),
          pattern: input.pattern || 'Idiomatic Tech Expression',
          original: input.original,
          upgrade: input.upgrade,
          explanation: input.explanation,
          scenario: input.scenario,
          seenCount: 1,
          masteryStreak: 0,
          status: 'red',
          createdAt: now,
          lastReviewedAt: now,
        };
        draft.mistakes.unshift(created);
        savedItem = { ...created };
      }
    });

    return savedItem;
  }

  async reviewMistake(id: string, remembered: boolean): Promise<MistakeItem | null> {
    const now = new Date().toISOString();
    let updatedItem: MistakeItem | null = null;

    await this.updateBrain((draft) => {
      const target = draft.mistakes.find((m) => m.id === id);
      if (!target) return;

      target.lastReviewedAt = now;
      if (remembered) {
        target.masteryStreak += 1;
        target.status = target.masteryStreak >= 2 ? 'green' : 'yellow';
      } else {
        target.masteryStreak = 0;
        target.status = 'red';
      }
      updatedItem = { ...target };
    });

    return updatedItem;
  }

  async savePhrase(input: {
    phrase: string;
    meaning: string;
    example: string;
    scenario: PracticeScenario;
  }): Promise<PhraseItem> {
    const now = new Date().toISOString();
    const normPhrase = normalizeText(input.phrase);
    let savedPhrase!: PhraseItem;

    await this.updateBrain((draft) => {
      const existing = draft.phrasebook.find(
        (p) => normPhrase && normalizeText(p.phrase) === normPhrase
      );

      if (existing) {
        existing.reviews += 1;
        if (input.meaning) existing.meaning = input.meaning;
        if (input.example) existing.example = input.example;
        savedPhrase = { ...existing };
      } else {
        const created: PhraseItem = {
          id: makeId('p'),
          phrase: input.phrase.trim(),
          meaning: input.meaning.trim(),
          example: input.example.trim(),
          scenario: input.scenario,
          reviews: 0,
          createdAt: now,
        };
        draft.phrasebook.unshift(created);
        savedPhrase = { ...created };
      }
    });

    return savedPhrase;
  }

  async logSession(input: Omit<SessionRecord, 'id' | 'date'>): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const todayStr = now.slice(0, 10);
    let record!: SessionRecord;

    await this.updateBrain((draft) => {
      record = {
        ...input,
        id: makeId('s'),
        date: now,
      };
      draft.sessions.push(record);
      draft.profile.completedSessions += 1;

      const lastDate = draft.profile.lastPracticeDate;
      if (!lastDate) {
        draft.profile.streakDays = 1;
      } else if (lastDate === todayStr) {
        draft.profile.streakDays = Math.max(1, draft.profile.streakDays);
      } else {
        const lastMs = Date.parse(lastDate);
        const todayMs = Date.parse(todayStr);
        const diffDays = Math.round((todayMs - lastMs) / 86400000);
        draft.profile.streakDays = diffDays === 1 ? draft.profile.streakDays + 1 : 1;
      }
      draft.profile.lastPracticeDate = todayStr;
    });

    return record;
  }

  getConfig(): AppConfig {
    return { ...this.config };
  }

  saveConfig(partial: Partial<AppConfig>): AppConfig {
    if (
      partial.githubRepo !== undefined &&
      partial.githubRepo.trim() !== (this.config.githubRepo || '').trim()
    ) {
      this.repoFileSha = null;
    }
    const merged: AppConfig = { ...this.config, ...partial };
    merged.preferredTextModel = sanitizeTextModel(merged.preferredTextModel);
    merged.preferredLiveModel = sanitizeLiveModel(merged.preferredLiveModel);
    this.config = merged;
    this.saveConfigToStorage(this.config);
    return this.getConfig();
  }

  getSyncStatus(): SyncStatus {
    return { ...this.syncStatus };
  }

  onSyncStatusChange(listener: (status: SyncStatus) => void): () => void {
    this.syncListeners.add(listener);
    listener(this.getSyncStatus());
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  onBrainChange(listener: (brain: BrainState) => void): () => void {
    this.brainListeners.add(listener);
    if (this.initialized) {
      listener(this.getBrain());
    }
    return () => {
      this.brainListeners.delete(listener);
    };
  }

  async syncNow(): Promise<SyncStatus> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.syncInFlight) {
      this.syncQueued = true;
      return this.syncInFlight;
    }

    const run = (async (): Promise<SyncStatus> => {
      let lastStatus: SyncStatus = this.getSyncStatus();
      do {
        this.syncQueued = false;
        lastStatus = await this.performSync();
      } while (this.syncQueued);
      return lastStatus;
    })();

    this.syncInFlight = run;
    try {
      return await run;
    } finally {
      this.syncInFlight = null;
    }
  }

  private async performSync(): Promise<SyncStatus> {
    const hasRepoSync = this.hasRepoSyncConfigured();
    const hasGistRead = !hasRepoSync && Boolean(this.config.gistId.trim() && !this.config.gistId.includes('/'));
    const hasGistWrite = hasGistRead && Boolean(this.config.githubToken.trim());

    if (!this.localBridgeAvailable && !hasRepoSync && !hasGistRead) {
      // Re-probe local bridge once in case server restarted
      const probed = await this.fetchLocalBridge();
      if (probed) {
        this.brain = mergeBrains(this.brain, probed);
        this.saveBrainToStorage(this.brain);
        this.notifyBrainListeners();
      }
    }

    if (!this.localBridgeAvailable && !hasRepoSync && !hasGistRead) {
      this.setSyncStatus({
        state: 'local_only',
        channel: 'browser_storage',
        lastSyncedAt: this.syncStatus.lastSyncedAt,
        message: 'Saved in browser storage (no cloud repo or Gist configured)',
      });
      return this.getSyncStatus();
    }

    this.setSyncStatus({
      ...this.syncStatus,
      state: 'syncing',
      message: 'Syncing shared brain...',
    });

    const [probedBridge, cloudBrain] = await Promise.all([
      !this.localBridgeAvailable ? this.fetchLocalBridge() : Promise.resolve(null),
      hasRepoSync
        ? this.fetchGithubRepoBrain()
        : hasGistRead
          ? this.fetchGithubGist()
          : Promise.resolve(null),
    ]);

    let mergedChanged = false;
    if (probedBridge) {
      this.brain = mergeBrains(this.brain, probedBridge);
      mergedChanged = true;
    }
    if (cloudBrain) {
      this.brain = mergeBrains(this.brain, cloudBrain);
      mergedChanged = true;
    }
    if (mergedChanged) {
      this.saveBrainToStorage(this.brain);
      this.notifyBrainListeners();
    }

    const [localOk, cloudPushOk] = await Promise.all([
      this.localBridgeAvailable ? this.pushLocalBridge(this.brain) : Promise.resolve(false),
      hasRepoSync
        ? this.pushGithubRepoBrain(this.brain)
        : hasGistWrite
          ? this.pushGithubGist(this.brain)
          : Promise.resolve(false),
    ]);

    const gistPullOk = hasGistRead && Boolean(cloudBrain);
    const channel = this.resolveChannel(localOk, cloudPushOk || gistPullOk);

    if (localOk || cloudPushOk || gistPullOk) {
      this.setSyncStatus({
        state: 'synced',
        channel,
        lastSyncedAt: new Date().toISOString(),
        message:
          !hasRepoSync && !hasGistWrite && gistPullOk
            ? '已拉取云端档案（只读模式，填入 GitHub Token 可写回）'
            : undefined,
      });
    } else {
      this.setSyncStatus({
        state: 'error',
        channel: 'browser_storage',
        lastSyncedAt: this.syncStatus.lastSyncedAt,
        message: hasRepoSync
          ? '私有仓库同步失败 — 请确认仓库已创建且 Token 具有 Contents 读写权限'
          : 'Sync failed — changes remain safely stored locally',
      });
    }

    return this.getSyncStatus();
  }

  async createOrLinkGist(
    githubToken: string,
    existingGistId?: string
  ): Promise<{ gistId: string; url: string }> {
    const token = githubToken.trim();
    const cleanedId = existingGistId?.trim();
    if (!token && !cleanedId) {
      throw new Error('GitHub token or existing Gist ID is required.');
    }

    if (cleanedId) {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const getRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(cleanedId)}`, {
        method: 'GET',
        headers,
      });
      if (!getRes.ok) {
        throw new Error(`Failed to link Gist (${getRes.status}): check token and Gist ID.`);
      }
      const data = (await getRes.json()) as {
        id: string;
        html_url: string;
        files?: Record<string, { content?: string }>;
      };

      const fileContent = data.files?.[GIST_FILENAME]?.content;
      if (fileContent) {
        try {
          const remoteBrain = JSON.parse(fileContent) as BrainState;
          if (remoteBrain && remoteBrain.profile) {
            this.brain = mergeBrains(this.brain, remoteBrain);
            this.saveBrainToStorage(this.brain);
            this.notifyBrainListeners();
          }
        } catch {
          // Ignore malformed remote JSON and overwrite with local
        }
      }

      this.saveConfig({ githubToken: token, gistId: data.id });
      await this.syncNow();
      return { gistId: data.id, url: data.html_url };
    }

    const createRes = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: 'Tech English Coach Shared Brain',
        public: false,
        files: {
          [GIST_FILENAME]: {
            content: JSON.stringify(this.brain, null, 2),
          },
        },
      }),
    });

    if (!createRes.ok) {
      throw new Error(`Failed to create Gist (${createRes.status}): ensure "gist" scope is enabled.`);
    }

    const created = (await createRes.json()) as { id: string; html_url: string };
    this.saveConfig({ githubToken: token, gistId: created.id });
    await this.syncNow();
    return { gistId: created.id, url: created.html_url };
  }

  generatePairingUrl(): string {
    const payload: Partial<
      Pick<AppConfig, 'geminiApiKey' | 'githubToken' | 'githubRepo' | 'gistId' | 'voiceName'>
    > = {};
    if (this.config.geminiApiKey.trim()) {
      payload.geminiApiKey = this.config.geminiApiKey.trim();
    }
    if (this.config.githubToken.trim()) {
      payload.githubToken = this.config.githubToken.trim();
    }
    if ((this.config.githubRepo || '').trim()) {
      payload.githubRepo = (this.config.githubRepo || '').trim();
    }
    if (this.config.gistId.trim()) {
      payload.gistId = this.config.gistId.trim();
    }
    if (this.config.voiceName) {
      payload.voiceName = this.config.voiceName;
    }

    const encoded = encodeBase64Url(JSON.stringify(payload));
    if (typeof window === 'undefined') {
      return `#connect=${encoded}`;
    }
    return `${window.location.origin}${window.location.pathname}#connect=${encoded}`;
  }

  private extractPairingToken(rawUrlOrToken: string): string {
    const trimmed = (rawUrlOrToken || '').trim();
    if (!trimmed) return '';
    const match = trimmed.match(/connect=([A-Za-z0-9\-_=]+)/);
    if (match && match[1]) {
      return match[1];
    }
    if (/^[A-Za-z0-9\-_=]+$/.test(trimmed)) {
      return trimmed;
    }
    return '';
  }

  importPairingPayload(rawUrlOrToken: string): boolean {
    const token = this.extractPairingToken(rawUrlOrToken);
    if (!token) return false;

    try {
      const jsonStr = decodeBase64Url(token);
      const payload = JSON.parse(jsonStr) as Partial<
        Pick<AppConfig, 'geminiApiKey' | 'githubToken' | 'githubRepo' | 'gistId' | 'voiceName'>
      >;
      if (!payload || typeof payload !== 'object') return false;

      const updates: Partial<AppConfig> = {};
      if (typeof payload.geminiApiKey === 'string' && payload.geminiApiKey.trim()) {
        updates.geminiApiKey = payload.geminiApiKey.trim();
      }
      if (typeof payload.githubToken === 'string' && payload.githubToken.trim()) {
        updates.githubToken = payload.githubToken.trim();
      }
      if (typeof payload.githubRepo === 'string' && payload.githubRepo.trim()) {
        updates.githubRepo = payload.githubRepo.trim();
      }
      if (typeof payload.gistId === 'string' && payload.gistId.trim()) {
        updates.gistId = payload.gistId.trim();
      }
      if (
        payload.voiceName === 'Aoede' ||
        payload.voiceName === 'Kore' ||
        payload.voiceName === 'Puck' ||
        payload.voiceName === 'Charon' ||
        payload.voiceName === 'Fenrir'
      ) {
        updates.voiceName = payload.voiceName;
      }

      if (Object.keys(updates).length > 0) {
        this.saveConfig(updates);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  consumePairingHashIfPresent(): boolean {
    if (typeof window === 'undefined' || !window.location.hash) return false;
    if (!/connect=([A-Za-z0-9\-_=]+)/.test(window.location.hash)) return false;

    const imported = this.importPairingPayload(window.location.hash);
    if (!imported) return false;

    if (isStandaloneApp()) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    return true;
  }
}

export const storageService: IStorageService = new StorageServiceImpl();
