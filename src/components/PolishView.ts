import { geminiTextService } from '../services/geminiTextService';
import { storageService } from '../services/storageService';
import type { BrainState, PolishCategory, PolishResult } from '../types';

const CATEGORIES: Array<{ id: PolishCategory; label: string }> = [
  { id: 'resume', label: '简历 Bullet' },
  { id: 'slack', label: 'Slack / IM' },
  { id: 'email', label: '英文邮件' },
  { id: 'linkedin', label: 'LinkedIn' },
];

const SAMPLE_PROMPTS: Array<{ category: PolishCategory; label: string; draft: string; context: string }> = [
  {
    category: 'slack',
    label: '填入示例：跨团队推进延迟排期',
    draft: 'Hi team, because backend API is not ready yet, our dashboard launch may delay 3 days. Please let me know if any question.',
    context: '发给 PM 和前端主管的同步消息，语气专业不甩锅',
  },
  {
    category: 'resume',
    label: '填入示例：数据管道性能优化',
    draft: '我重构了公司的 ETL pipeline，把每天跑数据的时间从 4 小时缩短到 45 分钟，省了很多钱。',
    context: 'Senior Data Engineer 简历项目要点',
  },
  {
    category: 'email',
    label: '填入示例：面试后跟进 Follow-up',
    draft: '感谢昨天和我聊系统设计，我对你们的数据平台架构很感兴趣，期待后续结果。',
    context: '给 Hiring Manager 的礼貌简短 Follow-up',
  },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class PolishView {
  private container: HTMLElement;
  private onToast: (message: string) => void;

  private category: PolishCategory = 'resume';
  private draft = '';
  private contextNote = '';
  private isPolishing = false;
  private result: PolishResult | null = null;
  private savedPhrases = new Set<string>();

  constructor(options: {
    container: HTMLElement;
    onToast: (message: string) => void;
  }) {
    this.container = options.container;
    this.onToast = options.onToast;
  }

  render(brain: BrainState): void {
    this.container.innerHTML = `
      <div class="view-root">
        <div class="view-scroll">
          <div class="segmented" role="tablist" aria-label="文案场景分类">
            ${CATEGORIES.map(
              (c) => `
              <button
                id="btn-polish-cat-${c.id}"
                class="segmented__btn ${this.category === c.id ? 'is-active' : ''}"
                data-category="${c.id}"
                type="button"
                role="tab"
                aria-selected="${this.category === c.id ? 'true' : 'false'}"
              >${c.label}</button>
            `
            ).join('')}
          </div>

          <div class="chip-row" aria-label="快速示例">
            ${SAMPLE_PROMPTS.map(
              (s, idx) => `
              <button
                id="btn-polish-sample-${idx}"
                class="chip-btn"
                data-sample-idx="${idx}"
                type="button"
              >${escapeHtml(s.label)}</button>
            `
            ).join('')}
          </div>

          <section class="card" style="display: flex; flex-direction: column; gap: 12px;">
            <div class="field-group">
              <label class="field-label" for="input-polish-draft">原文 / 想法（支持纯中文、中式英语或英文草稿）</label>
              <textarea
                id="input-polish-draft"
                class="field-textarea"
                placeholder="例如：我负责了推荐系统实时特征迁移，QPS 翻倍且 P99 延迟降了 35%..."
              >${escapeHtml(this.draft)}</textarea>
            </div>

            <div class="field-group">
              <label class="field-label" for="input-polish-context">补充语境（可选，如收件人/目标语气）</label>
              <input
                id="input-polish-context"
                class="field-input"
                type="text"
                value="${escapeHtml(this.contextNote)}"
                placeholder="例如：发给 Staff Engineer，需要简洁且有说服力"
              />
            </div>

            <button
              id="btn-polish-submit"
              class="btn btn--primary btn--full"
              type="button"
              ${this.isPolishing ? 'disabled' : ''}
            >${this.isPolishing ? '正在深度润色...' : '✨ 地道润色'}</button>
          </section>

          <div id="polish-results-area" style="display: flex; flex-direction: column; gap: 12px;"></div>
        </div>
      </div>
    `;

    this.bindEvents(brain);
    this.renderResults();
  }

  update(_brain: BrainState): void {
    // Preserve active draft/results when background sync updates brain
  }

  private bindEvents(_brain: BrainState): void {
    this.container.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.category as PolishCategory;
        this.category = cat;
        this.container.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((b) => {
          const active = b.dataset.category === cat;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
      });
    });

    const draftEl = this.container.querySelector<HTMLTextAreaElement>('#input-polish-draft');
    const contextEl = this.container.querySelector<HTMLInputElement>('#input-polish-context');

    draftEl?.addEventListener('input', () => {
      this.draft = draftEl.value;
    });
    contextEl?.addEventListener('input', () => {
      this.contextNote = contextEl.value;
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-sample-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.sampleIdx);
        const sample = SAMPLE_PROMPTS[idx];
        if (!sample) return;
        this.category = sample.category;
        this.draft = sample.draft;
        this.contextNote = sample.context;

        if (draftEl) draftEl.value = sample.draft;
        if (contextEl) contextEl.value = sample.context;
        this.container.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((b) => {
          const active = b.dataset.category === sample.category;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
      });
    });

    const submitBtn = this.container.querySelector<HTMLButtonElement>('#btn-polish-submit');
    submitBtn?.addEventListener('click', () => void this.handlePolish());
  }

  private async handlePolish(): Promise<void> {
    const draft = this.draft.trim();
    if (!draft) {
      this.onToast('请先输入需要润色的内容或中文想法');
      return;
    }
    if (this.isPolishing) return;

    this.isPolishing = true;
    const submitBtn = this.container.querySelector<HTMLButtonElement>('#btn-polish-submit');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '正在深度润色...';
    }

    try {
      this.result = await geminiTextService.polishWriting({
        category: this.category,
        draft,
        contextNote: this.contextNote.trim() || undefined,
        brain: storageService.getBrain(),
      });
      this.renderResults();
    } catch (err) {
      this.onToast(err instanceof Error ? err.message : '润色失败，请重试');
    } finally {
      this.isPolishing = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '✨ 地道润色';
      }
    }
  }

  private renderResults(): void {
    const area = this.container.querySelector<HTMLElement>('#polish-results-area');
    if (!area) return;

    if (!this.result) {
      area.innerHTML = '';
      return;
    }

    const r = this.result;

    area.innerHTML = `
      <section class="card">
        <div class="card__header">
          <div>
            <div class="card__title">可直接发送版</div>
            <div class="card__subtitle">地道职场 / 技术母语级表达</div>
          </div>
          <div style="display: flex; gap: 6px;">
            <button id="btn-polish-speak-primary" class="btn btn--ghost btn--compact" type="button">🔊 试听</button>
            <button id="btn-polish-copy-primary" class="btn btn--secondary btn--compact" type="button">复制</button>
          </div>
        </div>
        <div class="polish-output-text">${escapeHtml(r.primary)}</div>
      </section>

      <section class="card">
        <div class="card__header">
          <div>
            <div class="card__title">备选语气 · ${escapeHtml(r.alternativeLabel || '替代版本')}</div>
          </div>
          <button id="btn-polish-copy-alt" class="btn btn--secondary btn--compact" type="button">复制</button>
        </div>
        <div class="polish-output-text">${escapeHtml(r.alternative)}</div>
      </section>

      ${
        r.notes && r.notes.length > 0
          ? `
        <section class="card" style="display: flex; flex-direction: column; gap: 8px;">
          <div class="card__title">提分拆解</div>
          ${r.notes
            .map(
              (n) => `
            <div class="polish-note-row">
              <div class="polish-note-row__diff">
                <span class="polish-note-row__before">${escapeHtml(n.before)}</span>
                <span class="polish-note-row__after">→ ${escapeHtml(n.after)}</span>
              </div>
              <div class="polish-note-row__reason">${escapeHtml(n.reason)}</div>
            </div>
          `
            )
            .join('')}
        </section>
      `
          : ''
      }

      ${
        r.suggestedPhrases && r.suggestedPhrases.length > 0
          ? `
        <section class="card" style="display: flex; flex-direction: column; gap: 8px;">
          <div class="card__title">可复用高频短语</div>
          ${r.suggestedPhrases
            .map((p, idx) => {
              const saved = this.savedPhrases.has(p.phrase.toLowerCase());
              return `
                <div class="phrase-row">
                  <div class="phrase-row__head">
                    <span class="phrase-row__phrase">${escapeHtml(p.phrase)}</span>
                    <button
                      id="btn-polish-save-phrase-${idx}"
                      class="mini-action-btn ${saved ? 'is-saved' : ''}"
                      data-phrase-idx="${idx}"
                      type="button"
                    >${saved ? '✓ 已存' : '+ 存入句库'}</button>
                  </div>
                  <div class="phrase-row__meaning">${escapeHtml(p.meaning)}</div>
                  <div class="phrase-row__example">${escapeHtml(p.example)}</div>
                </div>
              `;
            })
            .join('')}
        </section>
      `
          : ''
      }
    `;

    area.querySelector('#btn-polish-copy-primary')?.addEventListener('click', () => {
      void this.copyText(r.primary, '已复制可直接发送版');
    });
    area.querySelector('#btn-polish-copy-alt')?.addEventListener('click', () => {
      void this.copyText(r.alternative, '已复制备选版本');
    });
    area.querySelector('#btn-polish-speak-primary')?.addEventListener('click', () => {
      void geminiTextService.speakText(r.primary).catch((err) => {
        this.onToast(err instanceof Error ? err.message : '播放失败');
      });
    });

    area.querySelectorAll<HTMLButtonElement>('[data-phrase-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.phraseIdx);
        const item = r.suggestedPhrases[idx];
        if (!item) return;
        const key = item.phrase.toLowerCase();
        if (this.savedPhrases.has(key)) return;
        this.savedPhrases.add(key);
        btn.classList.add('is-saved');
        btn.textContent = '✓ 已存';
        void storageService
          .savePhrase({
            phrase: item.phrase,
            meaning: item.meaning,
            example: item.example,
            scenario: 'polish',
          })
          .then(() => this.onToast(`已存入句库：${item.phrase}`));
      });
    });
  }

  private async copyText(text: string, msg: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.onToast(msg);
    } catch {
      this.onToast('复制失败，请手动长按选择文本');
    }
  }
}
