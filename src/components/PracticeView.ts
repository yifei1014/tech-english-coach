import { unlockMobileAudio } from '../services/audioUnlock';
import { geminiTextService } from '../services/geminiTextService';
import { storageService } from '../services/storageService';
import type { BrainState, ChatMessage, PracticeScenario } from '../types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const SCENARIOS: Array<{ id: PracticeScenario; label: string }> = [
  { id: 'smart', label: '⚡ 智能开练' },
  { id: 'interview', label: '🎯 面试实战' },
  { id: 'daily', label: '💬 日常职场' },
  { id: 'drill', label: '⏱️ 3分钟微练' },
];

const STARTER_CHIPS: Array<{ label: string; prompt: string; scenario?: PracticeScenario }> = [
  {
    label: '做个 30 秒英文自我介绍',
    prompt: '我想练习一个 30 秒的英文技术自我介绍，请先引导我开始。',
    scenario: 'interview',
  },
  {
    label: '汇报今天 Stand-up 进展',
    prompt: '我想模拟今天团队 Daily Stand-up 的英文进展汇报，请听我汇报或先给我一个场景开场。',
    scenario: 'daily',
  },
  {
    label: '帮我练一道系统设计追问',
    prompt: '请给我出一道高频英文系统设计追问，我来尝试用英语作答。',
    scenario: 'interview',
  },
];

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function formatFriendlyError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  let extracted = trimmed;
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { message?: string };
        message?: string;
      };
      if (parsed?.error?.message) {
        extracted = parsed.error.message;
      } else if (parsed?.message) {
        extracted = parsed.message;
      }
    } catch {
      // Keep original text if not JSON
    }
  }

  const singleLine = extracted.replace(/\s+/g, ' ').trim();
  if (!singleLine) return fallback;
  return singleLine.length > 160 ? `${singleLine.slice(0, 157)}...` : singleLine;
}

export class PracticeView {
  private container: HTMLElement;
  private onStartCall: (scenario: PracticeScenario) => void;
  private onToast: (message: string) => void;
  private onOpenMemory: () => void;

  private selectedScenario: PracticeScenario = 'smart';
  private isSending = false;
  private draftText = '';
  private sessionLoggedThisRun = false;
  private lastRenderedMessageCount = -1;
  private wasSending = false;

  // Recording / Dictation state
  private isRecording = false;
  private isDictating = false;
  private recordElapsedSec = 0;
  private recordTimerId: number | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private audioChunks: BlobPart[] = [];
  private cancelRecordingFlag = false;
  private speechRecognition: SpeechRecognitionLike | null = null;

  private streamEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendBtnEl: HTMLButtonElement | null = null;
  private micBtnEl: HTMLButtonElement | null = null;
  private recordingBarEl: HTMLElement | null = null;
  private recordingTimerEl: HTMLElement | null = null;
  private warmupEl: HTMLElement | null = null;

  constructor(options: {
    container: HTMLElement;
    onStartCall: (scenario: PracticeScenario) => void;
    onToast: (message: string) => void;
    onOpenMemory: () => void;
  }) {
    this.container = options.container;
    this.onStartCall = options.onStartCall;
    this.onToast = options.onToast;
    this.onOpenMemory = options.onOpenMemory;
  }

  render(brain: BrainState): void {
    this.lastRenderedMessageCount = -1;
    this.wasSending = false;

    this.container.innerHTML = `
      <div class="view-root">
        <div class="scenario-bar">
          <div id="practice-scenario-strip" class="pill-strip" role="tablist" aria-label="对练场景选择">
            ${SCENARIOS.map(
              (s) => `
              <button
                id="btn-scenario-${s.id}"
                class="pill-btn ${this.selectedScenario === s.id ? 'is-active' : ''}"
                data-scenario="${s.id}"
                type="button"
                role="tab"
                aria-selected="${this.selectedScenario === s.id ? 'true' : 'false'}"
              >${s.label}</button>
            `
            ).join('')}
          </div>
          <button
            id="btn-practice-new-chat"
            class="new-chat-btn"
            type="button"
            title="清空当前对话并开启新话题"
          >↺ 新对话</button>
        </div>

        <div id="practice-warmup-container"></div>

        <div id="practice-chat-stream" class="chat-stream" aria-live="polite"></div>

        <div class="composer-bar">
          <div id="practice-recording-bar" class="composer-recording" style="display: none;">
            <div class="composer-recording__info">
              <span>🎙️ 正在录音</span>
              <span id="practice-recording-timer" class="composer-recording__timer">00:00</span>
            </div>
            <div style="display: flex; gap: 6px;">
              <button id="btn-practice-rec-cancel" class="btn btn--ghost btn--compact" type="button">取消</button>
              <button id="btn-practice-rec-send" class="btn btn--primary btn--compact" type="button">发送语音</button>
            </div>
          </div>

          <div class="composer-row">
            <button
              id="btn-practice-mic"
              class="composer-icon-btn composer-icon-btn--mic"
              type="button"
              title="按此开始录音发送语音条（不支持录音时自动启用语音听写）"
              aria-label="语音输入或发送语音条"
            >🎤</button>
            <textarea
              id="input-practice-composer"
              class="composer-input"
              rows="1"
              placeholder="用英文回答，或中英夹杂输入你想表达的意思..."
            >${escapeHtml(this.draftText)}</textarea>
            <button
              id="btn-practice-send"
              class="composer-icon-btn composer-icon-btn--send"
              type="button"
              aria-label="发送消息"
            >↑</button>
            <button
              id="btn-practice-live-call"
              class="composer-icon-btn composer-icon-btn--call"
              type="button"
              title="开启实时双工语音通话"
              aria-label="发起实时语音通话"
            >📞</button>
          </div>
        </div>
      </div>
    `;

    this.warmupEl = this.container.querySelector('#practice-warmup-container');
    this.streamEl = this.container.querySelector('#practice-chat-stream');
    this.inputEl = this.container.querySelector('#input-practice-composer');
    this.sendBtnEl = this.container.querySelector('#btn-practice-send');
    this.micBtnEl = this.container.querySelector('#btn-practice-mic');
    this.recordingBarEl = this.container.querySelector('#practice-recording-bar');
    this.recordingTimerEl = this.container.querySelector('#practice-recording-timer');

    this.bindEvents();
    this.update(brain);
  }

  update(brain: BrainState): void {
    this.renderWarmup(brain);
    this.renderMessages(brain);
  }

  private bindEvents(): void {
    const strip = this.container.querySelector('#practice-scenario-strip');
    strip?.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-scenario]');
      if (!target) return;
      const scenario = target.dataset.scenario as PracticeScenario;
      void this.handleScenarioSelect(scenario);
    });

    this.container
      .querySelector('#btn-practice-new-chat')
      ?.addEventListener('click', () => void this.handleNewChat());

    if (this.inputEl) {
      this.inputEl.addEventListener('input', () => {
        if (!this.inputEl) return;
        this.draftText = this.inputEl.value;
        this.autoResizeInput();
      });

      this.inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void this.handleSendText();
        }
      });
    }

    this.sendBtnEl?.addEventListener('click', () => void this.handleSendText());
    this.micBtnEl?.addEventListener('click', () => {
      unlockMobileAudio('play-and-record');
      void this.handleMicToggle();
    });

    this.container
      .querySelector('#btn-practice-rec-cancel')
      ?.addEventListener('click', () => this.stopMediaRecording(true));
    this.container
      .querySelector('#btn-practice-rec-send')
      ?.addEventListener('click', () => {
        unlockMobileAudio('play-and-record');
        this.stopMediaRecording(false);
      });

    this.container
      .querySelector('#btn-practice-live-call')
      ?.addEventListener('click', () => {
        unlockMobileAudio('play-and-record');
        this.onStartCall(this.selectedScenario);
      });

    // Delegated actions inside chat stream (speak, starter chips, save phrase, log mistake)
    this.streamEl?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action], button[data-starter-idx]');
      if (!btn) return;

      if (btn.dataset.starterIdx !== undefined) {
        const idx = Number(btn.dataset.starterIdx);
        const chip = STARTER_CHIPS[idx];
        if (chip) {
          if (chip.scenario) {
            this.selectedScenario = chip.scenario;
            this.syncScenarioPills(chip.scenario);
          }
          void this.sendTextPrompt(chip.prompt);
        }
        return;
      }

      const action = btn.dataset.action;

      if (action === 'speak') {
        const text = btn.dataset.text || '';
        if (text) {
          unlockMobileAudio('playback');
          void geminiTextService.speakText(text).catch((err) => {
            this.onToast(err instanceof Error ? err.message : '语音播放失败');
          });
        }
      } else if (action === 'save-phrase') {
        const phrase = btn.dataset.phrase || '';
        const meaning = btn.dataset.meaning || '';
        const example = btn.dataset.example || '';
        if (!phrase) return;
        const normPhrase = normalizeText(phrase);
        const alreadySaved = storageService
          .getBrain()
          .phrasebook.some((p) => normalizeText(p.phrase) === normPhrase);
        if (alreadySaved) return;
        btn.classList.add('is-saved');
        btn.textContent = '✓ 已存句库';
        void storageService
          .savePhrase({
            phrase,
            meaning,
            example,
            scenario: this.selectedScenario,
          })
          .then(() => this.onToast(`已存入句库：${phrase}`));
      } else if (action === 'save-mistake') {
        const pattern = btn.dataset.pattern || 'expression';
        const original = btn.dataset.original || '';
        const upgrade = btn.dataset.upgrade || '';
        const explanation = btn.dataset.explanation || '';
        const normUpgrade = normalizeText(upgrade);
        const normOriginal = normalizeText(original);
        const alreadySaved = storageService
          .getBrain()
          .mistakes.some(
            (m) =>
              (normUpgrade && normalizeText(m.upgrade) === normUpgrade) ||
              (normOriginal && normalizeText(m.original) === normOriginal)
          );
        if (alreadySaved) return;
        btn.classList.add('is-saved');
        btn.textContent = '✓ 已记入错题';
        void storageService
          .recordMistake({
            pattern,
            original,
            upgrade,
            explanation,
            scenario: this.selectedScenario,
          })
          .then(() => this.onToast('已记入错题档案'));
      }
    });
  }

  private syncScenarioPills(scenario: PracticeScenario): void {
    this.container.querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach((btn) => {
      const active = btn.dataset.scenario === scenario;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  private async handleNewChat(): Promise<void> {
    if (this.isSending) return;
    await storageService.clearChatHistory();
    this.sessionLoggedThisRun = false;
    this.lastRenderedMessageCount = -1;
    this.renderMessages(storageService.getBrain());
    this.onToast('已开启新对话');
  }

  private renderWarmup(brain: BrainState): void {
    if (!this.warmupEl) return;
    const redMistake = brain.mistakes.find((m) => m.status === 'red');
    if (!redMistake) {
      this.warmupEl.innerHTML = '';
      return;
    }

    this.warmupEl.innerHTML = `
      <div class="warmup-strip">
        <div class="warmup-strip__text">
          <span class="warmup-strip__tag">🔴 待攻克</span>
          <span>${escapeHtml(redMistake.original)} → <strong>${escapeHtml(redMistake.upgrade)}</strong></span>
        </div>
        <button id="btn-warmup-practice" class="warmup-strip__action" type="button">闪卡抽查</button>
      </div>
    `;

    this.warmupEl
      .querySelector('#btn-warmup-practice')
      ?.addEventListener('click', () => this.onOpenMemory());
  }

  private renderMessages(brain: BrainState): void {
    if (!this.streamEl) return;
    const messages = brain.chatHistory;
    const prevScrollTop = this.streamEl.scrollTop;
    const shouldScrollToBottom =
      this.lastRenderedMessageCount === -1 ||
      messages.length > this.lastRenderedMessageCount ||
      (this.isSending && !this.wasSending);

    this.lastRenderedMessageCount = messages.length;
    this.wasSending = this.isSending;

    if (messages.length === 0 && !this.isSending) {
      this.streamEl.innerHTML = `
        <div class="chat-empty">
          <div>选择上方场景开始对练，点击右下角 📞 实时通话，或直接点下方话题秒开：</div>
          <div class="chat-empty-chips">
            ${STARTER_CHIPS.map(
              (chip, idx) => `
              <button
                id="btn-starter-chip-${idx}"
                class="starter-chip"
                data-starter-idx="${idx}"
                type="button"
              >${escapeHtml(chip.label)}</button>
            `
            ).join('')}
          </div>
        </div>
      `;
      return;
    }

    const savedPhraseSet = new Set(brain.phrasebook.map((p) => normalizeText(p.phrase)));
    const savedMistakeUpgradeSet = new Set(brain.mistakes.map((m) => normalizeText(m.upgrade)));
    const savedMistakeOriginalSet = new Set(brain.mistakes.map((m) => normalizeText(m.original)));

    const htmlParts = messages.map((msg) =>
      this.renderMessageHtml(msg, savedPhraseSet, savedMistakeUpgradeSet, savedMistakeOriginalSet)
    );
    if (this.isSending) {
      htmlParts.push(`
        <div class="msg-row msg-row--coach">
          <div class="msg-bubble msg-bubble--coach">
            <div class="msg-coach-label">Tech Coach</div>
            <div style="color: var(--ink-muted); font-size: 0.875rem;">正在分析表达并生成升级建议... <span style="font-size: 0.75rem; opacity: 0.72;">（超时自动取消）</span></div>
          </div>
        </div>
      `);
    }

    this.streamEl.innerHTML = htmlParts.join('');
    if (shouldScrollToBottom) {
      this.scrollToBottom();
    } else {
      this.streamEl.scrollTop = prevScrollTop;
    }
  }

  private renderMessageHtml(
    msg: ChatMessage,
    savedPhraseSet: Set<string>,
    savedMistakeUpgradeSet: Set<string>,
    savedMistakeOriginalSet: Set<string>
  ): string {
    if (msg.role === 'system') {
      return `
        <div class="msg-row msg-row--system">
          <div class="msg-bubble msg-bubble--system">${escapeHtml(msg.content)}</div>
        </div>
      `;
    }

    if (msg.role === 'user') {
      const voiceBadge =
        msg.modality === 'voice_note'
          ? `<div class="msg-voice-badge">🎤 语音条 · ${msg.durationSec ? `${msg.durationSec}s` : '语音'}</div>`
          : '';
      return `
        <div class="msg-row msg-row--user">
          <div class="msg-bubble msg-bubble--user">
            ${voiceBadge}
            <div>${escapeHtml(msg.content)}</div>
          </div>
          <div class="msg-meta">${formatTimeShort(msg.timestamp)}</div>
        </div>
      `;
    }

    // Coach bubble
    const upgradesHtml =
      msg.feedback && msg.feedback.upgrades.length > 0
        ? `<div class="upgrade-list">
            ${msg.feedback.upgrades
              .map((u) => {
                const normUpgraded = normalizeText(u.upgraded);
                const normOriginal = normalizeText(u.original);
                const isPhraseSaved = Boolean(normUpgraded && savedPhraseSet.has(normUpgraded));
                const isMistakeSaved = Boolean(
                  (normUpgraded && savedMistakeUpgradeSet.has(normUpgraded)) ||
                    (normOriginal && savedMistakeOriginalSet.has(normOriginal))
                );
                return `
                  <div class="upgrade-item">
                    <div class="upgrade-item__top">
                      <span class="upgrade-item__tag">✨ 地道升级 · ${escapeHtml(u.patternTag || 'clarity')}</span>
                    </div>
                    <div class="upgrade-item__original">你的原话：${escapeHtml(u.original)}</div>
                    <div class="upgrade-item__better-row">
                      <div class="upgrade-item__better">→ ${escapeHtml(u.upgraded)}</div>
                      <button
                        class="mini-action-btn upgrade-item__speak"
                        data-action="speak"
                        data-text="${escapeHtml(u.upgraded)}"
                        type="button"
                        aria-label="朗读升级表达"
                      >🔊</button>
                    </div>
                    <div class="upgrade-item__why">${escapeHtml(u.why)}</div>
                    <div class="upgrade-item__actions">
                      <button
                        class="mini-action-btn ${isPhraseSaved ? 'is-saved' : ''}"
                        data-action="save-phrase"
                        data-phrase="${escapeHtml(u.upgraded)}"
                        data-meaning="${escapeHtml(u.why)}"
                        data-example="${escapeHtml(u.upgraded)}"
                        type="button"
                      >${isPhraseSaved ? '✓ 已存句库' : '⭐ 存入句库'}</button>
                      <button
                        class="mini-action-btn ${isMistakeSaved ? 'is-saved' : ''}"
                        data-action="save-mistake"
                        data-pattern="${escapeHtml(u.patternTag || 'expression')}"
                        data-original="${escapeHtml(u.original)}"
                        data-upgrade="${escapeHtml(u.upgraded)}"
                        data-explanation="${escapeHtml(u.why)}"
                        type="button"
                      >${isMistakeSaved ? '✓ 已记入错题' : '+ 记入错题'}</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : '';

    const takeawayHtml = msg.feedback?.takeawayPhrase
      ? (() => {
          const tp = msg.feedback.takeawayPhrase;
          const isSaved = savedPhraseSet.has(normalizeText(tp.phrase));
          return `
            <div class="takeaway-pill">
              <div class="takeaway-pill__text">
                <div><span class="takeaway-pill__phrase">${escapeHtml(tp.phrase)}</span> · ${escapeHtml(tp.meaning)}</div>
              </div>
              <button
                class="mini-action-btn ${isSaved ? 'is-saved' : ''}"
                data-action="save-phrase"
                data-phrase="${escapeHtml(tp.phrase)}"
                data-meaning="${escapeHtml(tp.meaning)}"
                data-example="${escapeHtml(tp.example || tp.phrase)}"
                type="button"
              >${isSaved ? '✓ 已存' : '⭐ 收藏'}</button>
            </div>
          `;
        })()
      : '';

    const praiseHtml = msg.feedback?.praise
      ? `<div class="msg-praise">👍 ${escapeHtml(msg.feedback.praise)}</div>`
      : '';

    const followUpHtml = msg.feedback?.followUpHint
      ? `<div class="follow-up-hint">💡 接话提示：${escapeHtml(msg.feedback.followUpHint)}</div>`
      : '';

    const speakTarget = escapeHtml(msg.content);

    return `
      <div class="msg-row msg-row--coach">
        <div class="msg-bubble msg-bubble--coach">
          <div class="msg-coach-header">
            <span class="msg-coach-label">${msg.modality === 'live_transcript' ? '📞 Live 通话存档' : 'Tech Coach'}</span>
            <button
              class="msg-speak-btn"
              data-action="speak"
              data-text="${speakTarget}"
              type="button"
            >🔊 朗读</button>
          </div>
          <div style="white-space: pre-wrap;">${escapeHtml(msg.content)}</div>
          ${praiseHtml}
          ${upgradesHtml}
          ${takeawayHtml}
          ${followUpHtml}
        </div>
        <div class="msg-meta">${formatTimeShort(msg.timestamp)}</div>
      </div>
    `;
  }

  private async handleScenarioSelect(scenario: PracticeScenario): Promise<void> {
    if (this.isSending) return;
    this.selectedScenario = scenario;
    this.syncScenarioPills(scenario);

    this.isSending = true;
    this.renderMessages(storageService.getBrain());

    try {
      const starterMsg = await geminiTextService.generateScenarioStarter(
        scenario,
        storageService.getBrain()
      );
      await storageService.updateBrain((draft) => {
        if (!draft.chatHistory.some((m) => m.id === starterMsg.id)) {
          draft.chatHistory.push(starterMsg);
        }
      });
    } catch (err) {
      this.onToast(err instanceof Error ? err.message : '生成场景开场白失败');
    } finally {
      this.isSending = false;
      this.renderMessages(storageService.getBrain());
    }
  }

  private async handleSendText(): Promise<void> {
    if (this.isSending || !this.inputEl) return;
    const text = this.inputEl.value.trim();
    if (!text) return;

    this.draftText = '';
    this.inputEl.value = '';
    this.autoResizeInput();

    await this.sendTextPrompt(text);
  }

  private async sendTextPrompt(text: string): Promise<void> {
    if (this.isSending) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    const brainSnapshot = storageService.getBrain();
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      modality: 'text',
      content: trimmed,
      timestamp: new Date().toISOString(),
      scenario: this.selectedScenario,
    };

    await storageService.updateBrain((draft) => {
      draft.chatHistory.push(userMsg);
    });

    this.isSending = true;
    this.renderMessages(storageService.getBrain());

    try {
      const isRealMode = geminiTextService.isConfigured();
      const response = await geminiTextService.sendCoachTurn({
        scenario: this.selectedScenario,
        userText: trimmed,
        brain: brainSnapshot,
      });

      await storageService.updateBrain((draft) => {
        if (!draft.chatHistory.some((m) => m.id === response.coachMessage.id)) {
          draft.chatHistory.push(response.coachMessage);
        }
      });

      if (isRealMode && !this.sessionLoggedThisRun) {
        this.sessionLoggedThisRun = true;
        await storageService.logSession({
          mode: 'text',
          scenario: this.selectedScenario,
          summary: trimmed.slice(0, 80),
          mistakesLogged: response.coachMessage.feedback?.upgrades?.length || 0,
          phrasesSaved: response.coachMessage.feedback?.takeawayPhrase?.phrase ? 1 : 0,
        });
      }
    } catch (err) {
      const friendlyMsg = formatFriendlyError(err, '发送失败，请重试');
      this.onToast(friendlyMsg);
      await storageService.updateBrain((draft) => {
        draft.chatHistory.push({
          id: `err-${Date.now()}`,
          role: 'system',
          modality: 'text',
          content: `⚠️ 发送失败：${friendlyMsg}`,
          timestamp: new Date().toISOString(),
          scenario: this.selectedScenario,
        });
      });
    } finally {
      this.isSending = false;
      this.renderMessages(storageService.getBrain());
    }
  }

  private async handleMicToggle(): Promise<void> {
    if (this.isSending) return;

    if (this.isRecording) {
      this.stopMediaRecording(false);
      return;
    }

    if (this.isDictating) {
      this.stopDictation();
      return;
    }

    const canRecord =
      typeof MediaRecorder !== 'undefined' &&
      Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    if (canRecord) {
      try {
        await this.startMediaRecording();
        return;
      } catch {
        // Fall through to Web Speech dictation or inform user
      }
    }

    this.startDictationFallback();
  }

  private async startMediaRecording(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.mediaStream = stream;
    this.audioChunks = [];
    this.cancelRecordingFlag = false;

    const mimeType = MediaRecorder.isTypeSupported('audio/webm')
      ? 'audio/webm'
      : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    this.mediaRecorder = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.audioChunks.push(e.data);
      }
    };

    recorder.onstop = () => {
      const durationSec = Math.max(1, this.recordElapsedSec);
      const blob = new Blob(this.audioChunks, {
        type: recorder.mimeType || 'audio/webm',
      });
      this.cleanupMediaRecorder();
      if (!this.cancelRecordingFlag && blob.size > 0) {
        void this.sendVoiceNote(blob, durationSec);
      }
    };

    this.isRecording = true;
    this.recordElapsedSec = 0;
    this.micBtnEl?.classList.add('is-recording');
    if (this.recordingBarEl) this.recordingBarEl.style.display = 'flex';
    if (this.recordingTimerEl) this.recordingTimerEl.textContent = '00:00';

    this.recordTimerId = window.setInterval(() => {
      this.recordElapsedSec += 1;
      if (this.recordingTimerEl) {
        const m = Math.floor(this.recordElapsedSec / 60);
        const s = this.recordElapsedSec % 60;
        this.recordingTimerEl.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }
    }, 1000);

    recorder.start();
  }

  private stopMediaRecording(cancel: boolean): void {
    this.cancelRecordingFlag = cancel;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    } else {
      this.cleanupMediaRecorder();
    }
  }

  private cleanupMediaRecorder(): void {
    this.isRecording = false;
    if (this.recordTimerId !== null) {
      window.clearInterval(this.recordTimerId);
      this.recordTimerId = null;
    }
    this.mediaStream?.getTracks().forEach((t) => t.stop());
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.micBtnEl?.classList.remove('is-recording');
    if (this.recordingBarEl) this.recordingBarEl.style.display = 'none';
  }

  private async sendVoiceNote(audioBlob: Blob, durationSec: number): Promise<void> {
    const brainSnapshot = storageService.getBrain();
    const userMsgId = `voice-${Date.now()}`;

    await storageService.updateBrain((draft) => {
      draft.chatHistory.push({
        id: userMsgId,
        role: 'user',
        modality: 'voice_note',
        content: '（正在转写语音内容...）',
        timestamp: new Date().toISOString(),
        durationSec,
        scenario: this.selectedScenario,
      });
    });

    this.isSending = true;
    this.renderMessages(storageService.getBrain());

    try {
      const isRealMode = geminiTextService.isConfigured();
      const response = await geminiTextService.sendCoachTurn({
        scenario: this.selectedScenario,
        audioBlob,
        durationSec,
        brain: brainSnapshot,
      });

      await storageService.updateBrain((draft) => {
        const target = draft.chatHistory.find((m) => m.id === userMsgId);
        if (target) {
          target.content = response.userTranscript || `语音回答（${durationSec}s）`;
        }
        if (!draft.chatHistory.some((m) => m.id === response.coachMessage.id)) {
          draft.chatHistory.push(response.coachMessage);
        }
      });

      if (isRealMode && !this.sessionLoggedThisRun) {
        this.sessionLoggedThisRun = true;
        await storageService.logSession({
          mode: 'voice_note',
          scenario: this.selectedScenario,
          summary: (response.userTranscript || `语音条练习 (${durationSec}s)`).slice(0, 80),
          mistakesLogged: response.coachMessage.feedback?.upgrades?.length || 0,
          phrasesSaved: response.coachMessage.feedback?.takeawayPhrase?.phrase ? 1 : 0,
        });
      }

      this.isSending = false;
      this.renderMessages(storageService.getBrain());
      void geminiTextService.speakText(response.coachMessage.content).catch(() => {});
    } catch (err) {
      const friendlyMsg = formatFriendlyError(err, '语音发送失败');
      this.onToast(friendlyMsg);
      await storageService.updateBrain((draft) => {
        const target = draft.chatHistory.find((m) => m.id === userMsgId);
        if (target && target.content === '（正在转写语音内容...）') {
          target.content = `语音回答（${durationSec}s，发送失败）`;
        }
        draft.chatHistory.push({
          id: `err-${Date.now()}`,
          role: 'system',
          modality: 'text',
          content: `⚠️ 发送失败：${friendlyMsg}`,
          timestamp: new Date().toISOString(),
          scenario: this.selectedScenario,
        });
      });
    } finally {
      this.isSending = false;
      this.renderMessages(storageService.getBrain());
    }
  }

  private startDictationFallback(): void {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      this.onToast('当前浏览器不支持麦克风录音或语音识别，请直接打字或使用通话模式');
      return;
    }

    const recognition = new Ctor();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    this.speechRecognition = recognition;
    this.isDictating = true;
    this.micBtnEl?.classList.add('is-recording');
    this.onToast('已开启语音听写（请说英文）');

    const baseDraft = this.draftText ? `${this.draftText.trim()} ` : '';
    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      if (this.inputEl) {
        this.inputEl.value = `${baseDraft}${transcript}`.trimStart();
        this.draftText = this.inputEl.value;
        this.autoResizeInput();
      }
    };

    recognition.onerror = () => {
      this.stopDictation();
    };

    recognition.onend = () => {
      this.stopDictation();
    };

    recognition.start();
  }

  private stopDictation(): void {
    if (this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {
        // ignore
      }
      this.speechRecognition = null;
    }
    this.isDictating = false;
    this.micBtnEl?.classList.remove('is-recording');
  }

  private autoResizeInput(): void {
    if (!this.inputEl) return;
    this.inputEl.style.height = 'auto';
    this.inputEl.style.height = `${Math.min(this.inputEl.scrollHeight, 112)}px`;
  }

  private scrollToBottom(): void {
    if (!this.streamEl) return;
    this.streamEl.scrollTop = this.streamEl.scrollHeight;
  }
}
