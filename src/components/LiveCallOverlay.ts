import { playConnectChime, unlockMobileAudio } from '../services/audioUnlock';
import { geminiLiveService } from '../services/geminiLiveService';
import { geminiTextService } from '../services/geminiTextService';
import { storageService } from '../services/storageService';
import type { CoachFeedback, LiveConnectionState, PracticeScenario } from '../types';

interface SubtitleEntry {
  id: string;
  speaker: 'user' | 'coach';
  text: string;
  isFinal: boolean;
}

const SCENARIO_TITLES: Record<PracticeScenario, string> = {
  smart: '⚡ 智能开练 · Live 通话',
  interview: '🎯 面试实战 · Live 通话',
  daily: '💬 日常职场 · Live 通话',
  drill: '⏱️ 3分钟微练 · Live 通话',
  polish: '✍️ 文案探讨 · Live 通话',
};

function formatTimer(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class LiveCallOverlay {
  private host: HTMLElement;
  private onClose: () => void;
  private onToast: (message: string) => void;

  private rootEl: HTMLElement | null = null;
  private isOpen = false;
  private isEnding = false;
  private currentScenario: PracticeScenario = 'smart';
  private connectionState: LiveConnectionState = 'connecting';
  private stateDetail = '';
  private showSubtitles = true;
  private muted = false;

  private elapsedSec = 0;
  private timerInterval: number | null = null;
  private rafId: number | null = null;

  private targetUserLevel = 0;
  private targetCoachLevel = 0;
  private smoothUserLevel = 0;
  private smoothCoachLevel = 0;
  private phase = 0;

  private subtitles: SubtitleEntry[] = [];
  private canvasEl: HTMLCanvasElement | null = null;
  private stateEl: HTMLElement | null = null;
  private timerEl: HTMLElement | null = null;
  private toastStackEl: HTMLElement | null = null;
  private subtitleDrawerEl: HTMLElement | null = null;
  private subtitleLogEl: HTMLElement | null = null;
  private muteBtnEl: HTMLButtonElement | null = null;
  private ccBtnEl: HTMLButtonElement | null = null;
  private hangupBtnEl: HTMLButtonElement | null = null;

  constructor(options: {
    host: HTMLElement;
    onClose: () => void;
    onToast: (message: string) => void;
  }) {
    this.host = options.host;
    this.onClose = options.onClose;
    this.onToast = options.onToast;
  }

  async start(scenario: PracticeScenario): Promise<void> {
    if (this.isOpen) return;
    this.isOpen = true;
    this.isEnding = false;
    this.currentScenario = scenario;
    this.connectionState = 'connecting';
    this.stateDetail = '';
    this.elapsedSec = 0;
    this.muted = false;
    this.subtitles = [];
    this.targetUserLevel = 0;
    this.targetCoachLevel = 0;
    this.smoothUserLevel = 0;
    this.smoothCoachLevel = 0;

    const config = storageService.getConfig();
    this.showSubtitles = config.showLiveSubtitles;

    this.mountDom();
    this.startTimer();
    this.startCanvasLoop();

    const brain = storageService.getBrain();
    try {
      await geminiLiveService.startCall({
        scenario,
        brain,
        events: {
          onStateChange: (state, detail) => {
            if (this.isEnding) return;
            this.connectionState = state;
            this.stateDetail = detail || '';
            this.updateStateDisplay();
          },
          onAudioLevel: (userLevel, coachLevel) => {
            this.targetUserLevel = Math.max(0, Math.min(1, userLevel));
            this.targetCoachLevel = Math.max(0, Math.min(1, coachLevel));
          },
          onTranscript: (speaker, text, isFinal) => {
            this.handleTranscript(speaker, text, isFinal);
          },
          onAutoMemoryEvent: (evt) => {
            this.pushMemoryToast(evt);
          },
          onError: (msg) => {
            this.connectionState = 'error';
            this.stateDetail = msg;
            this.updateStateDisplay();
            this.onToast(msg);
          },
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '无法启动实时通话';
      this.connectionState = 'error';
      this.stateDetail = message;
      this.updateStateDisplay();
    }
  }

  private mountDom(): void {
    const hasGeminiKey = Boolean(storageService.getConfig().geminiApiKey.trim());
    const overlay = document.createElement('section');
    overlay.id = 'live-call-overlay';
    overlay.className = 'live-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '实时双工语音通话');

    overlay.innerHTML = `
      <header class="live-overlay__header">
        <div>
          <div class="live-overlay__scenario">${escapeHtml(SCENARIO_TITLES[this.currentScenario])}</div>
          <div id="live-call-state" class="live-overlay__state">连接中...</div>
        </div>
        <div class="live-overlay__header-actions">
          <button id="btn-live-sound-test" class="live-sound-test-btn" type="button">🔊 测试/解锁声音</button>
          <div id="live-call-timer" class="live-overlay__timer">00:00</div>
        </div>
      </header>

      <div id="live-call-stage" class="live-overlay__stage">
        <canvas id="live-audio-canvas" class="live-canvas" width="240" height="240"></canvas>
        <div id="live-toast-stack" class="live-toast-stack" aria-live="polite"></div>
      </div>

      <div id="live-subtitles-drawer" class="live-subtitles" style="display: ${this.showSubtitles ? 'flex' : 'none'}">
        ${
          !hasGeminiKey
            ? `<div id="live-demo-banner" class="live-demo-banner">当前尚未填写 Gemini API Key（正在使用手机系统合成音演示）。前往「我的/同步」填入 Key 即可开启真人级 Gemini Live 实时语音。</div>`
            : ''
        }
        <div id="live-subtitles-log" class="live-subtitles__log">
          <div class="live-subtitles__line--user">通话已接入，开口即可对话（支持随时打断）。</div>
        </div>
        <form id="form-live-inline" class="live-inline-input-row">
          <input
            id="input-live-inline-text"
            class="live-inline-input"
            type="text"
            placeholder="打字补充专业术语或数字..."
            autocomplete="off"
          />
          <button id="btn-live-inline-send" class="live-inline-send" type="submit">发送</button>
        </form>
      </div>

      <footer id="live-controls-bar" class="live-controls">
        <button id="btn-live-mute" class="live-ctrl-btn" type="button">
          <span>🎙️</span><span>静音</span>
        </button>
        <button id="btn-live-subtitles" class="live-ctrl-btn ${this.showSubtitles ? 'is-active' : ''}" type="button">
          <span>💬</span><span>字幕 CC</span>
        </button>
        <button id="btn-live-hangup" class="live-ctrl-btn live-ctrl-btn--hangup" type="button">
          <span>挂断并自动存档</span>
        </button>
      </footer>
    `;

    this.host.appendChild(overlay);
    this.rootEl = overlay;
    this.canvasEl = overlay.querySelector<HTMLCanvasElement>('#live-audio-canvas');
    this.stateEl = overlay.querySelector<HTMLElement>('#live-call-state');
    this.timerEl = overlay.querySelector<HTMLElement>('#live-call-timer');
    this.toastStackEl = overlay.querySelector<HTMLElement>('#live-toast-stack');
    this.subtitleDrawerEl = overlay.querySelector<HTMLElement>('#live-subtitles-drawer');
    this.subtitleLogEl = overlay.querySelector<HTMLElement>('#live-subtitles-log');
    this.muteBtnEl = overlay.querySelector<HTMLButtonElement>('#btn-live-mute');
    this.ccBtnEl = overlay.querySelector<HTMLButtonElement>('#btn-live-subtitles');
    this.hangupBtnEl = overlay.querySelector<HTMLButtonElement>('#btn-live-hangup');

    overlay.querySelector<HTMLButtonElement>('#btn-live-sound-test')?.addEventListener('click', () => {
      unlockMobileAudio('play-and-record');
      playConnectChime();
      this.onToast('扬声器已解锁（iPhone 请留意侧边静音键或调大媒体音量）');
    });

    this.muteBtnEl?.addEventListener('click', () => this.toggleMute());
    this.ccBtnEl?.addEventListener('click', () => this.toggleSubtitles());
    this.hangupBtnEl?.addEventListener('click', () => void this.handleHangup());

    const inlineForm = overlay.querySelector<HTMLFormElement>('#form-live-inline');
    const inlineInput = overlay.querySelector<HTMLInputElement>('#input-live-inline-text');

    inlineInput?.addEventListener('focus', () => {
      this.rootEl?.classList.add('keyboard-open');
    });
    inlineInput?.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (document.activeElement !== inlineInput) {
          this.rootEl?.classList.remove('keyboard-open');
        }
      }, 80);
    });

    inlineForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!inlineInput) return;
      const text = inlineInput.value.trim();
      if (!text) return;
      geminiLiveService.sendTextInCall(text);
      inlineInput.value = '';
    });
  }

  private updateStateDisplay(): void {
    if (!this.stateEl) return;
    const labels: Record<LiveConnectionState, string> = {
      idle: '准备就绪',
      connecting: '连接中...',
      connected: this.stateDetail ? `${this.stateDetail} · 聆听中...` : '已连接 · 聆听中...',
      listening: this.stateDetail ? `${this.stateDetail} · 聆听中...` : '聆听中...',
      speaking: '教练回应中（随时开口可打断）',
      reconnecting: '网络波动，重连中...',
      error: this.stateDetail || '连接异常',
    };
    this.stateEl.textContent = labels[this.connectionState];
  }

  private toggleMute(): void {
    this.muted = !this.muted;
    geminiLiveService.setMuted(this.muted);
    if (this.muteBtnEl) {
      this.muteBtnEl.classList.toggle('is-active', this.muted);
      this.muteBtnEl.innerHTML = this.muted
        ? '<span>🔇</span><span>已静音</span>'
        : '<span>🎙️</span><span>静音</span>';
    }
  }

  private toggleSubtitles(): void {
    this.showSubtitles = !this.showSubtitles;
    storageService.saveConfig({ showLiveSubtitles: this.showSubtitles });
    if (this.subtitleDrawerEl) {
      this.subtitleDrawerEl.style.display = this.showSubtitles ? 'flex' : 'none';
    }
    this.ccBtnEl?.classList.toggle('is-active', this.showSubtitles);
  }

  private handleTranscript(speaker: 'user' | 'coach', text: string, isFinal: boolean): void {
    const trimmed = text.trim();
    if (!trimmed) return;

    const last = this.subtitles[this.subtitles.length - 1];
    if (last && last.speaker === speaker && !last.isFinal) {
      last.text = trimmed;
      last.isFinal = isFinal;
    } else {
      this.subtitles.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        speaker,
        text: trimmed,
        isFinal,
      });
    }

    if (this.subtitles.length > 30) {
      this.subtitles = this.subtitles.slice(-30);
    }

    if (this.subtitleLogEl) {
      this.subtitleLogEl.innerHTML = this.subtitles
        .map((entry) => {
          const prefix = entry.speaker === 'user' ? 'You: ' : 'Coach: ';
          const cls =
            entry.speaker === 'user'
              ? 'live-subtitles__line--user'
              : 'live-subtitles__line--coach';
          return `<div class="${cls}"><strong>${prefix}</strong>${escapeHtml(entry.text)}</div>`;
        })
        .join('');
      this.subtitleLogEl.scrollTop = this.subtitleLogEl.scrollHeight;
    }
  }

  private pushMemoryToast(evt: {
    type: 'mistake' | 'phrase' | 'stage_note';
    title: string;
    detail: string;
  }): void {
    if (!this.toastStackEl) return;
    const prefix =
      evt.type === 'mistake'
        ? '✨ 已自动记入错题本'
        : evt.type === 'phrase'
          ? '⭐ 已自动收入句库'
          : '📝 成长记录';

    const toast = document.createElement('div');
    toast.className = 'live-toast';
    toast.innerHTML = `
      <span class="live-toast__title">${escapeHtml(prefix)}: ${escapeHtml(evt.title)}</span>
      <span>${escapeHtml(evt.detail)}</span>
    `;
    this.toastStackEl.prepend(toast);

    while (this.toastStackEl.children.length > 3) {
      this.toastStackEl.lastElementChild?.remove();
    }

    window.setTimeout(() => {
      toast.remove();
    }, 5200);
  }

  private startTimer(): void {
    if (this.timerInterval !== null) {
      window.clearInterval(this.timerInterval);
    }
    this.timerInterval = window.setInterval(() => {
      this.elapsedSec += 1;
      if (this.timerEl) {
        this.timerEl.textContent = formatTimer(this.elapsedSec);
      }
    }, 1000);
  }

  private startCanvasLoop(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 240;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      if (!this.isOpen) return;
      this.phase += 0.04;
      this.smoothUserLevel += (this.targetUserLevel - this.smoothUserLevel) * 0.22;
      this.smoothCoachLevel += (this.targetCoachLevel - this.smoothCoachLevel) * 0.22;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const activeEnergy = Math.max(this.smoothUserLevel, this.smoothCoachLevel);
      const isCoachSpeaking = this.connectionState === 'speaking' || this.smoothCoachLevel > this.smoothUserLevel + 0.05;

      // Outer subtle precision studio rings
      for (let i = 3; i >= 1; i -= 1) {
        const baseR = 46 + i * 20;
        const pulse = Math.sin(this.phase + i * 0.8) * (2 + activeEnergy * 10);
        const radius = baseR + pulse;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.strokeStyle = isCoachSpeaking
          ? `rgba(43, 182, 141, ${0.14 + (4 - i) * 0.08})`
          : `rgba(250, 248, 245, ${0.1 + (4 - i) * 0.07})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Precision 24-bar radial acoustic ring
      const barCount = 24;
      const innerR = 44;
      for (let i = 0; i < barCount; i += 1) {
        const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
        const wave = Math.abs(Math.sin(this.phase * 1.6 + i * 0.55));
        const amp = 4 + activeEnergy * 26 * (0.45 + 0.55 * wave);
        const x1 = cx + Math.cos(angle) * innerR;
        const y1 = cy + Math.sin(angle) * innerR;
        const x2 = cx + Math.cos(angle) * (innerR + amp);
        const y2 = cy + Math.sin(angle) * (innerR + amp);

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = isCoachSpeaking ? '#2bb68d' : '#faf8f5';
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Core medallion
      ctx.beginPath();
      ctx.arc(cx, cy, 34 + activeEnergy * 5, 0, Math.PI * 2);
      ctx.fillStyle = isCoachSpeaking ? 'rgba(43, 182, 141, 0.16)' : 'rgba(250, 248, 245, 0.08)';
      ctx.fill();
      ctx.strokeStyle = isCoachSpeaking ? '#2bb68d' : 'rgba(250, 248, 245, 0.45)';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Center indicator text
      ctx.fillStyle = '#faf8f5';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        this.muted ? 'MUTED' : isCoachSpeaking ? 'COACH' : 'LIVE',
        cx,
        cy
      );

      ctx.restore();
      this.rafId = window.requestAnimationFrame(draw);
    };

    this.rafId = window.requestAnimationFrame(draw);
  }

  private async handleHangup(): Promise<void> {
    if (this.isEnding) return;
    this.isEnding = true;

    if (this.stateEl) {
      this.stateEl.textContent = '正在整理通话复盘与升级表达…';
    }
    if (this.hangupBtnEl) {
      this.hangupBtnEl.disabled = true;
      this.hangupBtnEl.textContent = '整理复盘中...';
    }
    if (this.muteBtnEl) this.muteBtnEl.disabled = true;
    if (this.ccBtnEl) this.ccBtnEl.disabled = true;

    if (this.timerInterval !== null) {
      window.clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    let summary: {
      durationSec: number;
      turnsCount: number;
      mistakesLogged: number;
      phrasesSaved: number;
      transcriptSummary: string;
      feedback?: CoachFeedback;
    } = {
      durationSec: this.elapsedSec,
      turnsCount: this.subtitles.filter((s) => s.speaker === 'user').length,
      mistakesLogged: 0,
      phrasesSaved: 0,
      transcriptSummary: '实时语音通话已结束并存档。',
    };

    try {
      summary = await geminiLiveService.endCall();
    } catch {
      // Keep fallback summary if call never fully connected
    }

    const finalDuration = Math.max(summary.durationSec || 0, this.elapsedSec);

    // Append Live Call summary message into chat stream (with structured feedback if extracted)
    await storageService.updateBrain((draft) => {
      draft.chatHistory.push({
        id: `live-summary-${Date.now()}`,
        role: 'coach',
        modality: 'live_transcript',
        content: `📞 实时通话复盘（${formatTimer(finalDuration)} · ${summary.turnsCount} 轮对话）\n${summary.transcriptSummary}`,
        timestamp: new Date().toISOString(),
        durationSec: finalDuration,
        scenario: this.currentScenario,
        ...(summary.feedback ? { feedback: summary.feedback } : {}),
      });
    });

    const syncResult = await storageService.syncNow().catch(() => storageService.getSyncStatus());
    const syncLabel =
      syncResult.state === 'synced'
        ? '已同步至 shared brain'
        : syncResult.state === 'local_only'
          ? '已保存本地档案'
          : '已存档（待联网同步）';

    this.showSummarySheet(
      finalDuration,
      summary.mistakesLogged,
      summary.phrasesSaved,
      syncLabel,
      summary.transcriptSummary,
      summary.feedback
    );
  }

  private showSummarySheet(
    durationSec: number,
    mistakesLogged: number,
    phrasesSaved: number,
    syncLabel: string,
    transcriptSummary: string,
    feedback?: CoachFeedback
  ): void {
    if (!this.rootEl) {
      this.cleanupAndClose();
      return;
    }

    const stageEl = this.rootEl.querySelector<HTMLElement>('#live-call-stage');
    const drawerEl = this.rootEl.querySelector<HTMLElement>('#live-subtitles-drawer');
    const controlsEl = this.rootEl.querySelector<HTMLElement>('#live-controls-bar');
    if (drawerEl) drawerEl.style.display = 'none';
    if (controlsEl) controlsEl.style.display = 'none';

    if (this.stateEl) {
      this.stateEl.textContent = `通话已结束 · ${syncLabel}`;
    }

    const praiseHtml = feedback?.praise
      ? `<div class="live-summary-praise">👍 ${escapeHtml(feedback.praise)}</div>`
      : '';

    const upgradesHtml =
      feedback?.upgrades && feedback.upgrades.length > 0
        ? `
          <div>
            <div class="live-summary-section-title">✨ 本次通话升级表达 (${feedback.upgrades.length})</div>
            <div class="live-summary-upgrades">
              ${feedback.upgrades
                .map(
                  (u) => `
                <div class="live-summary-upgrade">
                  ${u.original ? `<div class="live-summary-upgrade__orig">原话：${escapeHtml(u.original)}</div>` : ''}
                  <div class="live-summary-upgrade__better-row">
                    <div class="live-summary-upgrade__better">→ ${escapeHtml(u.upgraded)}</div>
                    <button
                      class="live-summary-speak-btn"
                      data-summary-speak="${escapeHtml(u.upgraded)}"
                      type="button"
                      aria-label="朗读升级表达"
                    >🔊</button>
                  </div>
                  ${u.why ? `<div class="live-summary-upgrade__why">${escapeHtml(u.why)}</div>` : ''}
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `
        : '';

    const takeawayHtml = feedback?.takeawayPhrase?.phrase
      ? `
        <div class="live-summary-takeaway">
          <div class="live-summary-takeaway__head">
            <span class="live-summary-takeaway__phrase">⭐ ${escapeHtml(feedback.takeawayPhrase.phrase)}</span>
            <button
              class="live-summary-speak-btn"
              data-summary-speak="${escapeHtml(feedback.takeawayPhrase.example || feedback.takeawayPhrase.phrase)}"
              type="button"
              aria-label="朗读核心金句"
            >🔊 跟读</button>
          </div>
          ${feedback.takeawayPhrase.meaning ? `<div style="font-size: 0.76rem; color: #faf8f5;">${escapeHtml(feedback.takeawayPhrase.meaning)}</div>` : ''}
          ${feedback.takeawayPhrase.example ? `<div style="font-size: 0.72rem; color: #94a3b8;">例句：${escapeHtml(feedback.takeawayPhrase.example)}</div>` : ''}
        </div>
      `
      : '';

    if (stageEl) {
      stageEl.innerHTML = `
        <div class="live-summary-sheet">
          <div>
            <div style="font-size: 1rem; font-weight: 700; color: #faf8f5;">通话复盘报告</div>
            <div style="font-size: 0.78rem; color: #2bb68d; margin-top: 3px;">${escapeHtml(syncLabel)}</div>
          </div>
          <div class="live-summary-grid">
            <div class="live-summary-stat">
              <div class="live-summary-stat__val">${escapeHtml(formatTimer(durationSec))}</div>
              <div class="live-summary-stat__label">通话时长</div>
            </div>
            <div class="live-summary-stat">
              <div class="live-summary-stat__val">${mistakesLogged}</div>
              <div class="live-summary-stat__label">记入错题</div>
            </div>
            <div class="live-summary-stat">
              <div class="live-summary-stat__val">${phrasesSaved}</div>
              <div class="live-summary-stat__label">收入句库</div>
            </div>
          </div>
          ${praiseHtml}
          <div style="font-size: 0.8125rem; color: #cbd5e1; line-height: 1.5;">
            ${escapeHtml(transcriptSummary)}
          </div>
          ${upgradesHtml}
          ${takeawayHtml}
          <button id="btn-live-summary-close" class="btn btn--primary btn--full" type="button">
            完成并返回
          </button>
        </div>
      `;

      stageEl.querySelectorAll<HTMLButtonElement>('[data-summary-speak]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const text = btn.dataset.summarySpeak || '';
          if (!text) return;
          unlockMobileAudio('playback');
          void geminiTextService.speakText(text).catch((err) => {
            this.onToast(err instanceof Error ? err.message : '播放失败');
          });
        });
      });

      const closeBtn = stageEl.querySelector<HTMLButtonElement>('#btn-live-summary-close');
      closeBtn?.addEventListener('click', () => this.cleanupAndClose());
    }
  }

  private cleanupAndClose(): void {
    if (this.timerInterval !== null) {
      window.clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.rootEl?.remove();
    this.rootEl = null;
    this.isOpen = false;
    this.isEnding = false;
    this.onClose();
  }
}
