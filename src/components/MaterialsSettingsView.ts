import QRCode from 'qrcode';
import { geminiTextService } from '../services/geminiTextService';
import { storageService } from '../services/storageService';
import type { BrainState, CustomMaterials, SyncStatus, VoiceName } from '../types';

type MaterialTab = keyof CustomMaterials;

const MATERIAL_TABS: Array<{ key: MaterialTab; label: string; placeholder: string }> = [
  {
    key: 'targetRoles',
    label: '目标 JD',
    placeholder: '粘贴你的目标岗位、职级（如 Senior Backend / Staff Data Engineer）和核心 JD 要求...',
  },
  {
    key: 'resumeHighlights',
    label: '简历亮点',
    placeholder: '粘贴你的 60 秒英文自我介绍或简历中最核心的 3-5 条量化成果...',
  },
  {
    key: 'starStories',
    label: 'STAR 故事',
    placeholder: '写下你的核心项目 STAR 素材（背景、挑战、架构决策、量化收益），AI 教练会据此深度追问...',
  },
  {
    key: 'customNotes',
    label: '补充笔记',
    placeholder: '记录你常踩坑的专有名词、团队背景或特别想强化的口语习惯...',
  },
];

const VOICES: Array<{ value: VoiceName; label: string }> = [
  { value: 'Aoede', label: 'Aoede（自然知性女声 · 推荐）' },
  { value: 'Kore', label: 'Kore（干练清晰女声）' },
  { value: 'Puck', label: 'Puck（轻快敏捷男声）' },
  { value: 'Charon', label: 'Charon（沉稳面试官男声）' },
  { value: 'Fenrir', label: 'Fenrir（浑厚叙事男声）' },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class MaterialsSettingsView {
  private container: HTMLElement;
  private onToast: (message: string) => void;
  private onConfigUpdated: () => void;

  private activeMaterialTab: MaterialTab = 'targetRoles';
  private showGeminiKey = false;
  private showGithubToken = false;
  private isProbing = false;
  private isBindingGist = false;
  private isSyncing = false;
  private pairingUrl = '';
  private pairingQrSvg = '';
  private probeMessage = '';

  constructor(options: {
    container: HTMLElement;
    onToast: (message: string) => void;
    onConfigUpdated: () => void;
  }) {
    this.container = options.container;
    this.onToast = options.onToast;
    this.onConfigUpdated = options.onConfigUpdated;
  }

  render(brain: BrainState): void {
    const config = storageService.getConfig();
    const syncStatus = storageService.getSyncStatus();
    const currentTab = MATERIAL_TABS.find((t) => t.key === this.activeMaterialTab) || MATERIAL_TABS[0];

    this.container.innerHTML = `
      <div class="view-root">
        <div class="view-scroll">
          <!-- Section A: Custom Materials -->
          <section class="card" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="card__header" style="margin-bottom: 2px;">
              <div>
                <div class="card__title">专属训练素材库</div>
                <div class="card__subtitle">自动注入文字与实时语音教练上下文，失焦即保存</div>
              </div>
              <button id="btn-save-materials" class="btn btn--secondary btn--compact" type="button">保存素材</button>
            </div>

            <div class="tab-strip-compact" role="tablist" aria-label="训练素材分类">
              ${MATERIAL_TABS.map(
                (t) => `
                <button
                  id="btn-mat-tab-${t.key}"
                  class="tab-strip-compact__btn ${t.key === this.activeMaterialTab ? 'is-active' : ''}"
                  data-mat-tab="${t.key}"
                  type="button"
                  role="tab"
                  aria-selected="${t.key === this.activeMaterialTab ? 'true' : 'false'}"
                >${t.label}</button>
              `
              ).join('')}
            </div>

            <div class="field-group">
              <label class="sr-only" for="textarea-material-editor">${currentTab.label}</label>
              <textarea
                id="textarea-material-editor"
                class="field-textarea"
                style="min-height: 118px;"
                placeholder="${escapeHtml(currentTab.placeholder)}"
              >${escapeHtml(brain.materials[this.activeMaterialTab] || '')}</textarea>
            </div>
          </section>

          <!-- Section B: Gemini AI Engine -->
          <section class="card" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="card__header" style="margin-bottom: 2px;">
              <div>
                <div class="card__title">Gemini AI 引擎配置</div>
                <div class="card__subtitle">配置 Key 后解锁实时双工语音通话与多模态语音分析</div>
              </div>
              <span class="badge ${geminiTextService.isConfigured() ? 'badge--sync-ok' : 'badge--demo'}">
                ${geminiTextService.isConfigured() ? '已配置' : '体验模式'}
              </span>
            </div>

            <div class="field-group">
              <label class="field-label" for="input-gemini-key">Gemini API Key</label>
              <div class="input-with-action">
                <input
                  id="input-gemini-key"
                  class="field-input"
                  type="${this.showGeminiKey ? 'text' : 'password'}"
                  value="${escapeHtml(config.geminiApiKey)}"
                  placeholder="AIza..."
                  autocomplete="off"
                />
                <button id="btn-toggle-gemini-key" class="btn btn--ghost btn--compact" type="button" style="min-height: 40px;">
                  ${this.showGeminiKey ? '隐藏' : '显示'}
                </button>
              </div>
            </div>

            <button
              id="btn-probe-models"
              class="btn btn--primary btn--full"
              type="button"
              ${this.isProbing ? 'disabled' : ''}
            >${this.isProbing ? '正在验证并探测模型...' : '验证并自动匹配最佳模型'}</button>

            <div id="gemini-model-info" class="status-row">
              <span>Text: <code style="font-family: var(--font-mono);">${escapeHtml(config.preferredTextModel || '未探测')}</code></span>
              <span>Live: <code style="font-family: var(--font-mono);">${escapeHtml(config.preferredLiveModel || '未探测')}</code></span>
            </div>

            ${
              this.probeMessage
                ? `<div style="font-size: 0.75rem; color: var(--accent-primary); font-weight: 600;">${escapeHtml(this.probeMessage)}</div>`
                : ''
            }

            <div class="field-group">
              <label class="field-label" for="select-coach-voice">实时教练音色 (Gemini Live Voice)</label>
              <select id="select-coach-voice" class="field-select">
                ${VOICES.map(
                  (v) => `
                  <option value="${v.value}" ${config.voiceName === v.value ? 'selected' : ''}>${v.label}</option>
                `
                ).join('')}
              </select>
            </div>
          </section>

          <!-- Section C: Zero-Manual Cloud Sync & Phone Pairing -->
          <section class="card" style="display: flex; flex-direction: column; gap: 10px;">
            <div class="card__header" style="margin-bottom: 2px;">
              <div>
                <div class="card__title">跨设备 0 手动云同步</div>
                <div class="card__subtitle">Antigravity 本地大脑与手机端双向自动同步</div>
              </div>
            </div>

            <div id="settings-sync-panel" style="display: flex; flex-direction: column; gap: 6px;">
              ${this.renderSyncRows(syncStatus)}
            </div>

            <div class="field-group">
              <label class="field-label" for="input-github-repo">私有云同步仓库 (owner/repo)</label>
              <input
                id="input-github-repo"
                class="field-input"
                type="text"
                value="${escapeHtml(config.githubRepo || 'yifei1014/tech-english-coach-brain')}"
                placeholder="yifei1014/tech-english-coach-brain"
                autocomplete="off"
              />
            </div>

            <div class="field-group">
              <label class="field-label" for="input-github-token">GitHub Fine-Grained Token (仅需该私有库的 Contents 读写权限)</label>
              <div class="input-with-action">
                <input
                  id="input-github-token"
                  class="field-input"
                  type="${this.showGithubToken ? 'text' : 'password'}"
                  value="${escapeHtml(config.githubToken)}"
                  placeholder="github_pat_... 或 ghp_..."
                  autocomplete="off"
                />
                <button id="btn-toggle-github-token" class="btn btn--ghost btn--compact" type="button" style="min-height: 40px;">
                  ${this.showGithubToken ? '隐藏' : '显示'}
                </button>
              </div>
            </div>

            <button
              id="btn-sync-repo"
              class="btn btn--primary btn--full"
              type="button"
              ${this.isSyncing ? 'disabled' : ''}
            >${this.isSyncing ? '正在连接并同步...' : '连接并立即同步到私有库'}</button>

            <details style="font-size: 0.75rem; color: var(--ink-secondary);">
              <summary style="cursor: pointer; font-weight: 600; padding: 4px 0;">备选：使用私有 Gist ID 同步</summary>
              <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 8px;">
                <div class="field-group">
                  <label class="field-label" for="input-gist-id">私有 Gist ID（无 <code>/</code> 时启用 Gist 回退）</label>
                  <input
                    id="input-gist-id"
                    class="field-input"
                    type="text"
                    value="${escapeHtml(config.gistId)}"
                    placeholder="例如：a1b2c3d4e5f6..."
                    autocomplete="off"
                  />
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                  <button
                    id="btn-bind-gist"
                    class="btn btn--secondary"
                    type="button"
                    ${this.isBindingGist ? 'disabled' : ''}
                  >${this.isBindingGist ? '绑定中...' : '创建/绑定 Gist'}</button>
                  <button
                    id="btn-sync-now"
                    class="btn btn--secondary"
                    type="button"
                    ${this.isSyncing ? 'disabled' : ''}
                  >${this.isSyncing ? '同步中...' : '立即同步'}</button>
                </div>
              </div>
            </details>

            <hr style="border: none; border-top: 1px solid var(--border-hairline); margin: 4px 0;" />

            <div style="display: flex; flex-direction: column; gap: 8px;">
              <div class="card__title" style="font-size: 0.875rem;">📱 手机免输密钥一键配对</div>
              <button id="btn-generate-pairing" class="btn btn--secondary btn--full" type="button">
                生成手机一键配对链接
              </button>
              <button id="btn-bake-url-for-homescreen" class="btn btn--secondary btn--full" type="button">
                📲 把当前配置写入网址（添加到桌面前点我）
              </button>
              ${
                this.pairingUrl
                  ? `
                ${
                  this.pairingQrSvg
                    ? `<div id="pairing-qr-preview" class="pairing-qr-box" aria-label="手机扫码配对二维码">${this.pairingQrSvg}</div>`
                    : ''
                }
                <div id="pairing-url-preview" class="pairing-box">${escapeHtml(this.pairingUrl)}</div>
                <button id="btn-copy-pairing" class="btn btn--primary btn--compact" type="button">复制配对链接</button>
              `
                  : ''
              }
              <div class="field-group" style="margin-top: 4px;">
                <label class="field-label" for="input-import-pairing">📥 从配对链接导入（桌面图标如果丢配置点这里）</label>
                <div class="input-with-action">
                  <input
                    id="input-import-pairing"
                    class="field-input"
                    type="text"
                    placeholder="粘贴 #connect=... 配对链接"
                    autocomplete="off"
                  />
                  <button id="btn-import-pairing" class="btn btn--primary btn--compact" type="button">粘贴导入</button>
                </div>
              </div>
              <ol class="guide-steps">
                <li>把应用部署到 HTTPS 后，手机打开此配对链接即可自动导入 Key 与云同步配置。</li>
                <li>在手机 Safari / Chrome 点击「添加到主屏幕」，即可作为独立原生 App 随时语音开练。</li>
              </ol>
            </div>
          </section>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  update(brain: BrainState): void {
    const syncPanel = this.container.querySelector<HTMLElement>('#settings-sync-panel');
    if (syncPanel) {
      syncPanel.innerHTML = this.renderSyncRows(storageService.getSyncStatus());
    }

    const active = document.activeElement;
    const isEditingMaterial =
      active instanceof HTMLElement && active.id === 'textarea-material-editor';
    if (!isEditingMaterial) {
      const editor = this.container.querySelector<HTMLTextAreaElement>('#textarea-material-editor');
      if (editor) {
        editor.value = brain.materials[this.activeMaterialTab] || '';
      }
    }
  }

  private renderSyncRows(syncStatus: SyncStatus): string {
    const config = storageService.getConfig();
    const hasLocalBridge =
      syncStatus.channel === 'local_bridge' || syncStatus.channel === 'local_bridge_and_gist';
    const hasCloud =
      syncStatus.channel === 'github_gist' || syncStatus.channel === 'local_bridge_and_gist';
    const cloudLabel =
      config.githubToken.trim() && (config.githubRepo || '').includes('/')
        ? `GitHub 私有库 (${config.githubRepo})`
        : config.gistId.trim()
          ? 'GitHub Private Gist 云同步'
          : 'GitHub 私有库云同步';
    const lastTime = syncStatus.lastSyncedAt
      ? new Date(syncStatus.lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '尚未同步';

    return `
      <div class="status-row">
        <span>Antigravity 本地桥接 (<code>/api/memory</code>)</span>
        <span class="badge ${hasLocalBridge && syncStatus.state === 'synced' ? 'badge--sync-ok' : 'badge--sync-local'}">
          ${hasLocalBridge ? '已连接' : '仅云端/浏览器'}
        </span>
      </div>
      <div class="status-row">
        <span>${escapeHtml(cloudLabel)}</span>
        <span class="badge ${
          syncStatus.state === 'error'
            ? 'badge--sync-error'
            : hasCloud && syncStatus.state === 'synced'
              ? 'badge--sync-ok'
              : 'badge--sync-local'
        }">
          ${hasCloud ? (syncStatus.state === 'synced' ? '已同步' : syncStatus.state) : '未连接'} · ${escapeHtml(lastTime)}
        </span>
      </div>
    `;
  }

  private bindEvents(): void {
    const editorEl = this.container.querySelector<HTMLTextAreaElement>('#textarea-material-editor');

    const persistMaterial = async (showToast: boolean) => {
      if (!editorEl) return;
      const val = editorEl.value;
      const tabKey = this.activeMaterialTab;
      await storageService.updateBrain((draft) => {
        draft.materials[tabKey] = val;
      });
      if (showToast) {
        this.onToast('专属训练素材已保存并触发同步');
      }
    };

    this.container.querySelectorAll<HTMLButtonElement>('[data-mat-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.matTab as MaterialTab;
        if (nextTab === this.activeMaterialTab) return;
        void persistMaterial(false).then(() => {
          this.activeMaterialTab = nextTab;
          this.render(storageService.getBrain());
        });
      });
    });

    editorEl?.addEventListener('blur', () => {
      void persistMaterial(true);
    });

    this.container.querySelector('#btn-save-materials')?.addEventListener('click', () => {
      void persistMaterial(true);
    });

    // Gemini API Key & Models
    const geminiInput = this.container.querySelector<HTMLInputElement>('#input-gemini-key');
    const persistGeminiKey = () => {
      if (!geminiInput) return;
      storageService.saveConfig({ geminiApiKey: geminiInput.value.trim() });
      this.onConfigUpdated();
    };
    geminiInput?.addEventListener('input', persistGeminiKey);
    geminiInput?.addEventListener('change', persistGeminiKey);

    this.container.querySelector('#btn-toggle-gemini-key')?.addEventListener('click', () => {
      if (geminiInput) {
        storageService.saveConfig({ geminiApiKey: geminiInput.value.trim() });
      }
      this.showGeminiKey = !this.showGeminiKey;
      this.render(storageService.getBrain());
    });

    this.container.querySelector('#btn-probe-models')?.addEventListener('click', () => {
      const key = geminiInput?.value.trim() || storageService.getConfig().geminiApiKey;
      if (!key) {
        this.onToast('请先输入 Gemini API Key');
        return;
      }
      void this.handleProbeModels(key);
    });

    const voiceSelect = this.container.querySelector<HTMLSelectElement>('#select-coach-voice');
    voiceSelect?.addEventListener('change', () => {
      storageService.saveConfig({ voiceName: voiceSelect.value as VoiceName });
      this.onToast(`已切换实时语音音色：${voiceSelect.value}`);
    });

    // GitHub Private Repo & Fallback Gist Sync
    const ghRepoInput = this.container.querySelector<HTMLInputElement>('#input-github-repo');
    const ghTokenInput = this.container.querySelector<HTMLInputElement>('#input-github-token');
    const gistIdInput = this.container.querySelector<HTMLInputElement>('#input-gist-id');

    const saveCloudInputs = () => {
      storageService.saveConfig({
        ...(geminiInput ? { geminiApiKey: geminiInput.value.trim() } : {}),
        ...(ghRepoInput ? { githubRepo: ghRepoInput.value.trim() } : {}),
        ...(ghTokenInput ? { githubToken: ghTokenInput.value.trim() } : {}),
        ...(gistIdInput ? { gistId: gistIdInput.value.trim() } : {}),
      });
    };

    const persistGhRepo = () => {
      if (!ghRepoInput) return;
      storageService.saveConfig({ githubRepo: ghRepoInput.value.trim() });
    };
    const persistGhToken = () => {
      if (!ghTokenInput) return;
      storageService.saveConfig({ githubToken: ghTokenInput.value.trim() });
    };

    ghRepoInput?.addEventListener('input', persistGhRepo);
    ghRepoInput?.addEventListener('change', persistGhRepo);
    ghTokenInput?.addEventListener('input', persistGhToken);
    ghTokenInput?.addEventListener('change', persistGhToken);
    gistIdInput?.addEventListener('change', () => {
      storageService.saveConfig({ gistId: gistIdInput.value.trim() });
    });

    this.container.querySelector('#btn-toggle-github-token')?.addEventListener('click', () => {
      saveCloudInputs();
      this.showGithubToken = !this.showGithubToken;
      this.render(storageService.getBrain());
    });

    this.container.querySelector('#btn-sync-repo')?.addEventListener('click', () => {
      saveCloudInputs();
      const cfg = storageService.getConfig();
      if (!cfg.githubToken.trim() || !(cfg.githubRepo || '').includes('/')) {
        this.onToast('请填写私有仓库 (owner/repo) 和 GitHub Fine-Grained Token');
        return;
      }
      void this.handleSyncNow(true);
    });

    this.container.querySelector('#btn-bind-gist')?.addEventListener('click', () => {
      saveCloudInputs();
      const token = ghTokenInput?.value.trim() || storageService.getConfig().githubToken;
      const existingGistId = gistIdInput?.value.trim() || storageService.getConfig().gistId;
      if (!token && !existingGistId) {
        this.onToast('请先输入 GitHub Token 或私有 Gist ID');
        return;
      }
      void this.handleBindGist(token, existingGistId || undefined);
    });

    this.container.querySelector('#btn-sync-now')?.addEventListener('click', () => {
      saveCloudInputs();
      void this.handleSyncNow(false);
    });

    // Pairing URL + QR Code
    this.container.querySelector('#btn-generate-pairing')?.addEventListener('click', () => {
      saveCloudInputs();
      void this.refreshPairingQr(true);
    });

    this.container.querySelector('#btn-bake-url-for-homescreen')?.addEventListener('click', () => {
      saveCloudInputs();
      window.history.replaceState(null, '', storageService.generatePairingUrl());
      this.onToast('✅ 配置已写入当前网址！现在点浏览器「分享 → 添加到主屏幕」即可带配置安装');
    });

    this.container.querySelector('#btn-copy-pairing')?.addEventListener('click', () => {
      if (!this.pairingUrl) return;
      void navigator.clipboard
        .writeText(this.pairingUrl)
        .then(() => this.onToast('配对链接已复制到剪贴板'))
        .catch(() => this.onToast('复制失败，请长按链接手动复制'));
    });

    const importInput = this.container.querySelector<HTMLInputElement>('#input-import-pairing');
    this.container.querySelector('#btn-import-pairing')?.addEventListener('click', () => {
      void (async () => {
        let val = importInput?.value.trim() || '';
        if (!val) {
          try {
            val = (await navigator.clipboard.readText()).trim();
          } catch {
            // Clipboard read may be blocked or unsupported
          }
        }
        if (storageService.importPairingPayload(val)) {
          this.onConfigUpdated();
          await storageService.syncNow();
          this.render(storageService.getBrain());
          this.onToast('✅ 配置已导入并同步私有库');
        } else {
          this.onToast('未检测到有效的配对链接，请先复制完整配对链接');
        }
      })();
    });
  }

  private async refreshPairingQr(showToast: boolean): Promise<void> {
    this.pairingUrl = storageService.generatePairingUrl();
    try {
      this.pairingQrSvg = await QRCode.toString(this.pairingUrl, {
        type: 'svg',
        margin: 1,
        width: 180,
      });
      if (showToast) {
        this.onToast('已生成手机一键配对二维码与链接');
      }
    } catch {
      this.pairingQrSvg = '';
      if (showToast) {
        this.onToast('已生成手机一键配对链接');
      }
    }
    this.render(storageService.getBrain());
  }

  private async handleProbeModels(key: string): Promise<void> {
    this.isProbing = true;
    this.probeMessage = '';
    this.render(storageService.getBrain());

    try {
      const res = await geminiTextService.probeModels(key);
      if (res.valid) {
        storageService.saveConfig({
          geminiApiKey: key,
          preferredTextModel: res.recommendedTextModel,
          preferredLiveModel: res.recommendedLiveModel,
        });
        this.probeMessage = `验证成功！已匹配 ${res.recommendedTextModel} + ${res.recommendedLiveModel}`;
        this.onToast('Gemini Key 验证成功，已开启 Live 模式');
        this.onConfigUpdated();
      } else {
        this.probeMessage = res.error || 'Key 无效或无法连接 Gemini API';
        this.onToast(this.probeMessage);
      }
    } catch (err) {
      this.probeMessage = err instanceof Error ? err.message : '探测失败';
      this.onToast(this.probeMessage);
    } finally {
      this.isProbing = false;
      this.render(storageService.getBrain());
    }
  }

  private async handleBindGist(token: string, existingGistId?: string): Promise<void> {
    this.isBindingGist = true;
    this.render(storageService.getBrain());

    try {
      storageService.saveConfig({ githubToken: token });
      const res = await storageService.createOrLinkGist(token, existingGistId);
      storageService.saveConfig({ githubToken: token, gistId: res.gistId });
      this.onToast(`私有云档案已绑定 Gist: ${res.gistId.slice(0, 8)}...`);
      this.onConfigUpdated();
    } catch (err) {
      this.onToast(err instanceof Error ? err.message : '绑定 Gist 失败');
    } finally {
      this.isBindingGist = false;
      this.render(storageService.getBrain());
    }
  }

  private async handleSyncNow(generateQrAfter = false): Promise<void> {
    this.isSyncing = true;
    this.render(storageService.getBrain());

    try {
      const status = await storageService.syncNow();
      if (generateQrAfter) {
        this.pairingUrl = storageService.generatePairingUrl();
        try {
          this.pairingQrSvg = await QRCode.toString(this.pairingUrl, {
            type: 'svg',
            margin: 1,
            width: 180,
          });
        } catch {
          this.pairingQrSvg = '';
        }
      }
      this.onToast(
        status.state === 'synced'
          ? generateQrAfter
            ? '私有库同步成功，已更新手机配对二维码'
            : '已与共享大脑完成双向同步'
          : status.message || '同步完成'
      );
      this.onConfigUpdated();
    } catch (err) {
      this.onToast(err instanceof Error ? err.message : '同步失败');
    } finally {
      this.isSyncing = false;
      this.render(storageService.getBrain());
    }
  }
}
