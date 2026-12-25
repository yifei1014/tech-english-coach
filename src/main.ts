import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';

import { LiveCallOverlay } from './components/LiveCallOverlay';
import { MaterialsSettingsView } from './components/MaterialsSettingsView';
import { MemoryView } from './components/MemoryView';
import { PolishView } from './components/PolishView';
import { PracticeView } from './components/PracticeView';
import { unlockMobileAudio } from './services/audioUnlock';
import { geminiTextService } from './services/geminiTextService';
import { storageService } from './services/storageService';
import type { BrainState, PracticeScenario, ProgressionStage, SyncStatus } from './types';

type AppTab = 'practice' | 'polish' | 'memory' | 'settings';

const STAGE_PILLS: Record<ProgressionStage, string> = {
  1: 'Stage 1 · 去中式化',
  2: 'Stage 2 · 结构化 STAR',
  3: 'Stage 3 · Senior 深度',
  4: 'Stage 4 · 高压博弈',
};

function getSyncBadgeInfo(status: SyncStatus): { label: string; cls: string } {
  if (status.state === 'syncing') {
    return { label: '同步中', cls: 'badge--sync-busy' };
  }
  if (status.state === 'error') {
    return { label: '同步异常', cls: 'badge--sync-error' };
  }
  if (status.state === 'synced') {
    return { label: '已与导师同步', cls: 'badge--sync-ok' };
  }
  return { label: '本地模式', cls: 'badge--sync-local' };
}

function capToastText(text: string, maxLen = 180): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 3)}...` : text;
}

function formatToastMessage(raw: string): string {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');

  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    const candidate = trimmed.slice(jsonStart, jsonEnd + 1);
    try {
      const parsed = JSON.parse(candidate) as {
        error?: { code?: number | string; status?: string; message?: string } | string;
        code?: number | string;
        status?: string;
        message?: string;
      };

      const errObj =
        parsed && typeof parsed.error === 'object' && parsed.error !== null
          ? parsed.error
          : parsed;

      const code = errObj?.code ?? errObj?.status;
      const rawMessage =
        typeof parsed?.error === 'string'
          ? parsed.error
          : typeof errObj?.message === 'string'
            ? errObj.message
            : '';

      if (rawMessage) {
        const cleanMessage = rawMessage.replace(/\s+/g, ' ').trim();
        const codeLabel = code !== undefined && code !== '' ? ` (${String(code)})` : '';
        return capToastText(`Gemini API 错误${codeLabel}: ${cleanMessage}`);
      }
    } catch {
      // Fall through to plain-text capping if JSON parsing fails
    }
  }

  return capToastText(trimmed);
}

class CoachApp {
  private root: HTMLElement;
  private activeTab: AppTab = 'practice';
  private toastTimeoutId: number | null = null;

  private shellEl: HTMLElement | null = null;
  private mainEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private stagePillEl: HTMLElement | null = null;
  private syncBadgeEl: HTMLElement | null = null;
  private modeBadgeEl: HTMLElement | null = null;

  private practiceView: PracticeView | null = null;
  private polishView: PolishView | null = null;
  private memoryView: MemoryView | null = null;
  private settingsView: MaterialsSettingsView | null = null;
  private liveOverlay: LiveCallOverlay | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async mount(): Promise<void> {
    const pairedFromHash = storageService.consumePairingHashIfPresent();
    const brain = await storageService.init();

    this.renderShell(brain);
    this.setupViewportKeyboardHandling();
    this.initViews(brain);
    this.registerSubscriptions();
    this.registerServiceWorker();

    if (pairedFromHash) {
      const isStandalone =
        window.matchMedia?.('(display-mode: standalone)').matches ||
        (window.navigator as { standalone?: boolean }).standalone === true;
      if (isStandalone) {
        this.showToast('✅ 已自动导入配对配置并同步档案');
      } else {
        this.showToast(
          '✅ 已同步密钥与仓库！现在点浏览器「分享→添加到主屏幕」即可把配置一起带到桌面',
          5000
        );
      }
    }
  }

  private setupViewportKeyboardHandling(): void {
    let baselineHeight = window.innerHeight;
    let focusSyncTimer: number | null = null;

    const isEditableFocused = (): boolean => {
      const active = document.activeElement;
      if (!active) return false;
      if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
      if (active instanceof HTMLInputElement) {
        const nonTextTypes = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color']);
        return !nonTextTypes.has(active.type) && !active.readOnly && !active.disabled;
      }
      return active instanceof HTMLElement && active.isContentEditable;
    };

    const syncViewport = () => {
      const vv = window.visualViewport;
      const currentHeight = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--app-height', `${Math.round(currentHeight)}px`);

      const editableFocused = isEditableFocused();
      if (!editableFocused) {
        baselineHeight = Math.max(baselineHeight, window.innerHeight, currentHeight);
      }

      const shrinkFromWindow = vv ? window.innerHeight - vv.height : 0;
      const shrinkFromBaseline = baselineHeight - currentHeight;
      const shrink = Math.max(shrinkFromWindow, shrinkFromBaseline);
      const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
      const keyboardOpen =
        shrinkFromWindow > 140 || (isTouch && editableFocused && shrink > 140);

      this.shellEl?.classList.toggle('keyboard-open', keyboardOpen);
    };

    const scheduleSync = () => {
      if (focusSyncTimer !== null) {
        window.clearTimeout(focusSyncTimer);
      }
      focusSyncTimer = window.setTimeout(() => {
        focusSyncTimer = null;
        syncViewport();
      }, 60);
    };

    syncViewport();

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncViewport);
      window.visualViewport.addEventListener('scroll', syncViewport);
    }
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', () => {
      baselineHeight = window.innerHeight;
      scheduleSync();
    });
    document.addEventListener('focusin', scheduleSync);
    document.addEventListener('focusout', scheduleSync);
  }

  private renderShell(brain: BrainState): void {
    const syncInfo = getSyncBadgeInfo(storageService.getSyncStatus());
    const liveReady = geminiTextService.isConfigured();

    this.root.innerHTML = `
      <div class="app-viewport">
        <div id="app-shell" class="app-shell">
          <header class="top-bar">
            <div class="top-bar__brand">
              <div class="top-bar__title-row">
                <h1 class="top-bar__title">TechCoach</h1>
                <span id="topbar-stage-pill" class="badge badge--stage">${STAGE_PILLS[brain.profile.currentStage]}</span>
              </div>
              <div class="top-bar__meta">
                <span id="topbar-sync-badge" class="badge ${syncInfo.cls}">${syncInfo.label}</span>
                <span id="topbar-mode-badge" class="badge ${liveReady ? 'badge--sync-ok' : 'badge--demo'}">
                  ${liveReady ? 'Gemini Live 已就绪' : '体验模式'}
                </span>
              </div>
            </div>

            <button id="btn-topbar-live-call" class="btn btn--call-cta" type="button">
              📞 实时通话
            </button>
          </header>

          <main id="main-content" class="main-content"></main>

          <nav class="bottom-nav" aria-label="主导航">
            <button id="btn-tab-practice" class="bottom-nav__item is-active" data-tab="practice" type="button">
              <span class="bottom-nav__icon">💬</span>
              <span class="bottom-nav__label">对练</span>
            </button>
            <button id="btn-tab-polish" class="bottom-nav__item" data-tab="polish" type="button">
              <span class="bottom-nav__icon">✍️</span>
              <span class="bottom-nav__label">润色</span>
            </button>
            <button id="btn-tab-memory" class="bottom-nav__item" data-tab="memory" type="button">
              <span class="bottom-nav__icon">🗂️</span>
              <span class="bottom-nav__label">档案</span>
            </button>
            <button id="btn-tab-settings" class="bottom-nav__item" data-tab="settings" type="button">
              <span class="bottom-nav__icon">⚙️</span>
              <span class="bottom-nav__label">我的/同步</span>
            </button>
          </nav>

          <div id="app-toast" class="app-toast" role="status" aria-live="polite"></div>
        </div>
      </div>
    `;

    this.shellEl = this.root.querySelector('#app-shell');
    this.mainEl = this.root.querySelector('#main-content');
    this.toastEl = this.root.querySelector('#app-toast');
    this.toastEl?.addEventListener('click', () => {
      this.toastEl?.classList.remove('is-visible');
      if (this.toastTimeoutId !== null) {
        window.clearTimeout(this.toastTimeoutId);
        this.toastTimeoutId = null;
      }
    });
    this.stagePillEl = this.root.querySelector('#topbar-stage-pill');
    this.syncBadgeEl = this.root.querySelector('#topbar-sync-badge');
    this.modeBadgeEl = this.root.querySelector('#topbar-mode-badge');

    this.root.querySelector('#btn-topbar-live-call')?.addEventListener('click', () => {
      unlockMobileAudio('play-and-record');
      this.startLiveCall('smart');
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.tab as AppTab;
        this.switchTab(nextTab);
      });
    });
  }

  private initViews(brain: BrainState): void {
    if (!this.mainEl || !this.shellEl) return;

    this.practiceView = new PracticeView({
      container: this.mainEl,
      onStartCall: (scenario) => this.startLiveCall(scenario),
      onToast: (msg) => this.showToast(msg),
      onOpenMemory: () => this.switchTab('memory'),
    });

    this.polishView = new PolishView({
      container: this.mainEl,
      onToast: (msg) => this.showToast(msg),
    });

    this.memoryView = new MemoryView({
      container: this.mainEl,
      onToast: (msg) => this.showToast(msg),
    });

    this.settingsView = new MaterialsSettingsView({
      container: this.mainEl,
      onToast: (msg) => this.showToast(msg),
      onConfigUpdated: () => this.refreshTopBar(storageService.getBrain(), storageService.getSyncStatus()),
    });

    this.liveOverlay = new LiveCallOverlay({
      host: this.shellEl,
      onClose: () => {
        this.renderActiveView(storageService.getBrain());
      },
      onToast: (msg) => this.showToast(msg),
    });

    this.renderActiveView(brain);
  }

  private switchTab(tab: AppTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;

    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    });

    this.renderActiveView(storageService.getBrain());
  }

  private renderActiveView(brain: BrainState): void {
    if (this.activeTab === 'practice') {
      this.practiceView?.render(brain);
    } else if (this.activeTab === 'polish') {
      this.polishView?.render(brain);
    } else if (this.activeTab === 'memory') {
      this.memoryView?.render(brain);
    } else if (this.activeTab === 'settings') {
      this.settingsView?.render(brain);
    }
  }

  private startLiveCall(scenario: PracticeScenario): void {
    void this.liveOverlay?.start(scenario);
  }

  private registerSubscriptions(): void {
    storageService.onBrainChange((brain) => {
      this.refreshTopBar(brain, storageService.getSyncStatus());
      if (this.activeTab === 'practice') {
        this.practiceView?.update(brain);
      } else if (this.activeTab === 'polish') {
        this.polishView?.update(brain);
      } else if (this.activeTab === 'memory') {
        this.memoryView?.update(brain);
      } else if (this.activeTab === 'settings') {
        this.settingsView?.update(brain);
      }
    });

    storageService.onSyncStatusChange((status) => {
      this.refreshTopBar(storageService.getBrain(), status);
      if (this.activeTab === 'settings') {
        this.settingsView?.update(storageService.getBrain());
      }
    });
  }

  private refreshTopBar(brain: BrainState, syncStatus: SyncStatus): void {
    if (this.stagePillEl) {
      this.stagePillEl.textContent = STAGE_PILLS[brain.profile.currentStage];
    }

    if (this.syncBadgeEl) {
      const info = getSyncBadgeInfo(syncStatus);
      this.syncBadgeEl.className = `badge ${info.cls}`;
      this.syncBadgeEl.textContent = info.label;
    }

    if (this.modeBadgeEl) {
      const liveReady = geminiTextService.isConfigured();
      this.modeBadgeEl.className = `badge ${liveReady ? 'badge--sync-ok' : 'badge--demo'}`;
      this.modeBadgeEl.textContent = liveReady ? 'Gemini Live 已就绪' : '体验模式';
    }
  }

  private showToast(message: string, customDurationMs?: number): void {
    if (!this.toastEl) return;
    const formatted = formatToastMessage(message);
    this.toastEl.textContent = formatted;
    this.toastEl.classList.add('is-visible');

    const isError = /错误|失败|404|403|401|异常|error|not_found/i.test(`${message}\n${formatted}`);
    const durationMs = customDurationMs ?? (isError ? 4500 : 2800);

    if (this.toastTimeoutId !== null) {
      window.clearTimeout(this.toastTimeoutId);
    }
    this.toastTimeoutId = window.setTimeout(() => {
      this.toastEl?.classList.remove('is-visible');
      this.toastTimeoutId = null;
    }, durationMs);
  }

  private registerServiceWorker(): void {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          // Ignore registration error on unsupported environments
        });
      });
    }
  }
}

const rootEl = document.getElementById('app');
if (rootEl) {
  const app = new CoachApp(rootEl);
  void app.mount();
}
