export type MasteryStatus = 'red' | 'yellow' | 'green';

export type ProgressionStage = 1 | 2 | 3 | 4;

export type PracticeScenario = 'smart' | 'interview' | 'daily' | 'drill' | 'polish';

export type PolishCategory = 'resume' | 'slack' | 'email' | 'linkedin';

export type VoiceName = 'Aoede' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';

export interface LearnerProfile {
  domain: string;
  levelNote: string;
  coachingStyle: string;
  currentStage: ProgressionStage;
  completedSessions: number;
  streakDays: number;
  lastPracticeDate: string | null;
  nextRecommendedStep: string;
}

export interface MistakeItem {
  id: string;
  pattern: string;
  original: string;
  upgrade: string;
  explanation: string;
  scenario: PracticeScenario;
  seenCount: number;
  masteryStreak: number;
  status: MasteryStatus;
  createdAt: string;
  lastReviewedAt: string;
}

export interface PhraseItem {
  id: string;
  phrase: string;
  meaning: string;
  example: string;
  scenario: PracticeScenario;
  reviews: number;
  createdAt: string;
}

export interface CustomMaterials {
  targetRoles: string;
  resumeHighlights: string;
  starStories: string;
  customNotes: string;
}

export interface SessionRecord {
  id: string;
  date: string;
  mode: 'text' | 'voice_note' | 'live_call' | 'polish';
  scenario: PracticeScenario;
  summary: string;
  mistakesLogged: number;
  phrasesSaved: number;
}

export interface UpgradePoint {
  original: string;
  upgraded: string;
  why: string;
  patternTag: string;
}

export interface CoachFeedback {
  praise?: string;
  upgrades: UpgradePoint[];
  takeawayPhrase?: {
    phrase: string;
    meaning: string;
    example: string;
  };
  followUpHint?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'coach' | 'system';
  modality: 'text' | 'voice_note' | 'live_transcript';
  content: string;
  timestamp: string;
  durationSec?: number;
  scenario?: PracticeScenario;
  feedback?: CoachFeedback;
}

export interface BrainState {
  version: number;
  updatedAt: string;
  profile: LearnerProfile;
  mistakes: MistakeItem[];
  phrasebook: PhraseItem[];
  materials: CustomMaterials;
  sessions: SessionRecord[];
  chatHistory: ChatMessage[];
}

export interface PolishResult {
  primary: string;
  alternative: string;
  alternativeLabel: string;
  notes: Array<{
    before: string;
    after: string;
    reason: string;
  }>;
  suggestedPhrases: Array<{
    phrase: string;
    meaning: string;
    example: string;
  }>;
}

export interface AppConfig {
  geminiApiKey: string;
  preferredTextModel: string;
  preferredLiveModel: string;
  voiceName: VoiceName;
  githubToken: string;
  githubRepo?: string;
  gistId: string;
  showLiveSubtitles: boolean;
}

export interface SyncStatus {
  state: 'synced' | 'syncing' | 'local_only' | 'error';
  channel: 'local_bridge_and_gist' | 'local_bridge' | 'github_gist' | 'browser_storage';
  lastSyncedAt: string | null;
  message?: string;
}

export interface ModelProbeResult {
  valid: boolean;
  textModels: string[];
  liveModels: string[];
  recommendedTextModel: string;
  recommendedLiveModel: string;
  error?: string;
}

export type LiveConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'speaking'
  | 'listening'
  | 'reconnecting'
  | 'error';

export interface LiveCallEvents {
  onStateChange: (state: LiveConnectionState, detail?: string) => void;
  onAudioLevel: (userLevel: number, coachLevel: number) => void;
  onTranscript: (speaker: 'user' | 'coach', text: string, isFinal: boolean) => void;
  onAutoMemoryEvent: (event: {
    type: 'mistake' | 'phrase' | 'stage_note';
    title: string;
    detail: string;
  }) => void;
  onError: (message: string) => void;
}

export interface LiveCallSummary {
  durationSec: number;
  turnsCount: number;
  mistakesLogged: number;
  phrasesSaved: number;
  transcriptSummary: string;
  feedback?: CoachFeedback;
}

export interface IStorageService {
  init(): Promise<BrainState>;
  getBrain(): BrainState;
  updateBrain(mutator: (draft: BrainState) => void): Promise<BrainState>;
  recordMistake(input: {
    pattern: string;
    original: string;
    upgrade: string;
    explanation: string;
    scenario: PracticeScenario;
  }): Promise<MistakeItem>;
  reviewMistake(id: string, remembered: boolean): Promise<MistakeItem | null>;
  deleteMistake(id: string): BrainState;
  savePhrase(input: {
    phrase: string;
    meaning: string;
    example: string;
    scenario: PracticeScenario;
  }): Promise<PhraseItem>;
  deletePhrase(id: string): BrainState;
  clearChatHistory(): BrainState;
  logSession(input: Omit<SessionRecord, 'id' | 'date'>): Promise<SessionRecord>;
  getConfig(): AppConfig;
  saveConfig(partial: Partial<AppConfig>): AppConfig;
  getSyncStatus(): SyncStatus;
  onSyncStatusChange(listener: (status: SyncStatus) => void): () => void;
  onBrainChange(listener: (brain: BrainState) => void): () => void;
  syncNow(): Promise<SyncStatus>;
  createOrLinkGist(githubToken: string, existingGistId?: string): Promise<{ gistId: string; url: string }>;
  generatePairingUrl(): string;
  importPairingPayload(rawUrlOrToken: string): boolean;
  consumePairingHashIfPresent(): boolean;
}

export interface IGeminiTextService {
  isConfigured(): boolean;
  probeModels(apiKey: string): Promise<ModelProbeResult>;
  sendCoachTurn(params: {
    scenario: PracticeScenario;
    userText?: string;
    audioBlob?: Blob;
    durationSec?: number;
    brain: BrainState;
  }): Promise<{
    userTranscript?: string;
    coachMessage: ChatMessage;
  }>;
  generateScenarioStarter(scenario: PracticeScenario, brain: BrainState): Promise<ChatMessage>;
  reviewLiveTranscript(
    transcriptLines: string[],
    scenario: PracticeScenario,
    brain: BrainState
  ): Promise<{ summary: string; feedback: CoachFeedback } | null>;
  polishWriting(params: {
    category: PolishCategory;
    draft: string;
    contextNote?: string;
    brain: BrainState;
  }): Promise<PolishResult>;
  speakText(text: string): Promise<void>;
  stopSpeaking(): void;
}

export interface IGeminiLiveService {
  startCall(params: {
    scenario: PracticeScenario;
    brain: BrainState;
    events: LiveCallEvents;
  }): Promise<void>;
  sendTextInCall(text: string): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  endCall(): Promise<LiveCallSummary>;
}
