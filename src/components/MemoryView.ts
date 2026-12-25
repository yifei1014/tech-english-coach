import { unlockMobileAudio } from '../services/audioUnlock';
import { geminiTextService } from '../services/geminiTextService';
import { storageService } from '../services/storageService';
import type { BrainState, MasteryStatus, MistakeItem, PracticeScenario, ProgressionStage, SessionRecord } from '../types';

type MistakeFilter = 'all' | MasteryStatus;

const STAGES: Array<{ stage: ProgressionStage; shortTitle: string; fullTitle: string }> = [
  { stage: 1, shortTitle: '去中式化骨架', fullTitle: 'Stage 1 · 去中式化与流利骨架' },
  { stage: 2, shortTitle: '结构化 STAR', fullTitle: 'Stage 2 · 结构化 STAR' },
  { stage: 3, shortTitle: 'Senior 深度', fullTitle: 'Stage 3 · Senior 技术深度' },
  { stage: 4, shortTitle: '高压博弈', fullTitle: 'Stage 4 · 高压博弈' },
];

const STATUS_BADGE: Record<MasteryStatus, { label: string; cls: string }> = {
  red: { label: '🔴 未攻克', cls: 'badge--sync-error' },
  yellow: { label: '🟡 改善中', cls: 'badge--sync-busy' },
  green: { label: '🟢 已内化', cls: 'badge--sync-ok' },
};

const MODE_LABELS: Record<SessionRecord['mode'], string> = {
  text: '💬 文字对练',
  voice_note: '🎙️ 语音条',
  live_call: '📞 实时通话',
  polish: '✍️ 文案润色',
};

const SCENARIO_LABELS: Record<PracticeScenario, string> = {
  smart: '智能开练',
  interview: '面试实战',
  daily: '日常职场',
  drill: '3分钟微练',
  polish: '文案润色',
};

function formatSessionDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class MemoryView {
  private container: HTMLElement;
  private onToast: (message: string) => void;

  private filter: MistakeFilter = 'all';
  private cardIndex = 0;
  private isFlipped = false;
  private phraseQuery = '';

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
          <section id="memory-stage-section" class="card"></section>
          <section id="memory-flashcard-section" class="card"></section>
          <section id="memory-phrasebook-section" class="card"></section>
          <section id="memory-sessions-section" class="card"></section>
        </div>
      </div>
    `;

    this.update(brain);
  }

  update(brain: BrainState): void {
    const active = document.activeElement;
    const isSearchingPhrases = active instanceof HTMLElement && active.id === 'input-phrasebook-search';

    this.renderStageSection(brain);
    this.renderFlashcardSection(brain);
    if (!isSearchingPhrases) {
      this.renderPhrasebookSection(brain);
    }
    this.renderSessionsSection(brain);
  }

  private renderStageSection(brain: BrainState): void {
    const el = this.container.querySelector<HTMLElement>('#memory-stage-section');
    if (!el) return;

    const current = brain.profile.currentStage;
    const redCount = brain.mistakes.filter((m) => m.status === 'red').length;
    const greenCount = brain.mistakes.filter((m) => m.status === 'green').length;

    el.innerHTML = `
      <div class="card__header">
        <div>
          <div class="card__title">4 阶段成长阶梯</div>
          <div class="card__subtitle">已完成 ${brain.profile.completedSessions} 次训练 · 连续 ${brain.profile.streakDays} 天 · 已内化 ${greenCount} 项（待攻克 ${redCount}）</div>
        </div>
      </div>

      <div class="stage-ladder" role="group" aria-label="成长阶段切换">
        ${STAGES.map((s) => {
          const isCurrent = s.stage === current;
          const isDone = s.stage < current;
          return `
            <button
              id="btn-stage-${s.stage}"
              class="stage-step ${isCurrent ? 'is-current' : ''} ${isDone ? 'is-done' : ''}"
              data-stage="${s.stage}"
              type="button"
            >
              <span class="stage-step__num">S${s.stage}${isCurrent ? ' · 当前' : isDone ? ' ✓' : ''}</span>
              <span class="stage-step__name">${s.shortTitle}</span>
            </button>
          `;
        }).join('')}
      </div>

      <div style="margin-top: 10px; padding: 9px 11px; border-radius: var(--radius-sm); background: var(--bg-canvas); border: 1px solid var(--border-hairline); font-size: 0.78rem; color: var(--ink-secondary);">
        <strong style="color: var(--ink-primary);">下一步建议：</strong>
        ${escapeHtml(brain.profile.nextRecommendedStep || '完成 1 轮面试 STAR 语音对练，消除高频中式表达。')}
      </div>
    `;

    el.querySelectorAll<HTMLButtonElement>('[data-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextStage = Number(btn.dataset.stage) as ProgressionStage;
        void storageService
          .updateBrain((draft) => {
            draft.profile.currentStage = nextStage;
          })
          .then(() => {
            this.onToast(`已切换至 Stage ${nextStage}`);
          });
      });
    });
  }

  private renderFlashcardSection(brain: BrainState): void {
    const el = this.container.querySelector<HTMLElement>('#memory-flashcard-section');
    if (!el) return;

    const counts = {
      all: brain.mistakes.length,
      red: brain.mistakes.filter((m) => m.status === 'red').length,
      yellow: brain.mistakes.filter((m) => m.status === 'yellow').length,
      green: brain.mistakes.filter((m) => m.status === 'green').length,
    };

    const filtered: MistakeItem[] =
      this.filter === 'all'
        ? brain.mistakes
        : brain.mistakes.filter((m) => m.status === this.filter);

    if (this.cardIndex >= filtered.length) {
      this.cardIndex = Math.max(0, filtered.length - 1);
    }
    const card = filtered[this.cardIndex];

    el.innerHTML = `
      <div class="card__header">
        <div>
          <div class="card__title">错题闪卡抽查</div>
          <div class="card__subtitle">点击卡片翻面查看地道表达，连续记住即可升级内化</div>
        </div>
        ${
          filtered.length > 0
            ? `<span class="badge badge--mono">${this.cardIndex + 1} / ${filtered.length}</span>`
            : ''
        }
      </div>

      <div class="filter-pills" style="margin-bottom: 12px;">
        <button id="btn-filter-all" class="pill-btn ${this.filter === 'all' ? 'is-active' : ''}" data-filter="all" type="button">全部 (${counts.all})</button>
        <button id="btn-filter-red" class="pill-btn ${this.filter === 'red' ? 'is-active' : ''}" data-filter="red" type="button">🔴 未攻克 (${counts.red})</button>
        <button id="btn-filter-yellow" class="pill-btn ${this.filter === 'yellow' ? 'is-active' : ''}" data-filter="yellow" type="button">🟡 改善中 (${counts.yellow})</button>
        <button id="btn-filter-green" class="pill-btn ${this.filter === 'green' ? 'is-active' : ''}" data-filter="green" type="button">🟢 已内化 (${counts.green})</button>
      </div>

      ${
        card
          ? this.renderFlashcardBody(card, filtered.length)
          : `<div style="text-align: center; padding: 24px 12px; color: var(--ink-muted); font-size: 0.8125rem;">
              当前筛选下暂无错题记录。多去对练舱或语音通话实战吧！
            </div>`
      }
    `;

    el.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = btn.dataset.filter as MistakeFilter;
        this.cardIndex = 0;
        this.isFlipped = false;
        this.renderFlashcardSection(storageService.getBrain());
      });
    });

    if (card) {
      const cardEl = el.querySelector<HTMLElement>('#flashcard-interactive');
      const flipCard = () => {
        this.isFlipped = !this.isFlipped;
        this.renderFlashcardSection(storageService.getBrain());
      };

      cardEl?.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        flipCard();
      });

      cardEl?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if ((e.target as HTMLElement).closest('button')) return;
          e.preventDefault();
          flipCard();
        }
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-delete')?.addEventListener('click', () => {
        void this.handleDeleteMistake(card.id);
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-speak')?.addEventListener('click', () => {
        unlockMobileAudio('playback');
        void geminiTextService.speakText(card.upgrade).catch((err) => {
          this.onToast(err instanceof Error ? err.message : '发音失败');
        });
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-forgot')?.addEventListener('click', () => {
        if (!this.isFlipped) return;
        void this.handleReview(card.id, false);
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-remembered')?.addEventListener('click', () => {
        if (!this.isFlipped) return;
        void this.handleReview(card.id, true);
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-prev')?.addEventListener('click', () => {
        this.cardIndex = (this.cardIndex - 1 + filtered.length) % filtered.length;
        this.isFlipped = false;
        this.renderFlashcardSection(storageService.getBrain());
      });

      el.querySelector<HTMLButtonElement>('#btn-flashcard-next')?.addEventListener('click', () => {
        this.cardIndex = (this.cardIndex + 1) % filtered.length;
        this.isFlipped = false;
        this.renderFlashcardSection(storageService.getBrain());
      });
    }
  }

  private renderFlashcardBody(card: MistakeItem, total: number): string {
    const statusInfo = STATUS_BADGE[card.status];

    return `
      <div class="flashcard-scene">
        <div
          id="flashcard-interactive"
          class="flashcard ${this.isFlipped ? 'is-flipped' : ''}"
          role="button"
          tabindex="0"
          aria-label="点击翻看地道表达"
        >
          <div class="flashcard__meta">
            <div class="flashcard__meta-left">
              <span class="badge ${statusInfo.cls}">${statusInfo.label}</span>
              <span class="badge badge--mono">${escapeHtml(card.scenario)} · ${escapeHtml(card.pattern)} · 出现 ${card.seenCount} 次</span>
            </div>
            <button
              id="btn-flashcard-delete"
              class="mini-action-btn mini-action-btn--danger"
              type="button"
              aria-label="删除该错题"
              title="删除该错题"
            >🗑️</button>
          </div>

          ${
            !this.isFlipped
              ? `
                <div>
                  <div style="font-size: 0.72rem; color: var(--ink-muted); margin-bottom: 6px;">你的常见中式表达</div>
                  <div class="flashcard__prompt">${escapeHtml(card.original)}</div>
                </div>
                <div class="flashcard__hint">👆 点击卡片翻面查看地道技术表达</div>
              `
              : `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span style="font-size: 0.72rem; color: var(--accent-primary); font-weight: 700;">地道技术表达</span>
                    <button id="btn-flashcard-speak" class="msg-speak-btn" type="button">🔊 发音</button>
                  </div>
                  <div class="flashcard__answer">${escapeHtml(card.upgrade)}</div>
                  <div class="flashcard__explain">${escapeHtml(card.explanation)}</div>
                </div>
                <div class="flashcard__hint">原表达：${escapeHtml(card.original)}</div>
              `
          }
        </div>
      </div>

      ${
        !this.isFlipped
          ? `<div class="flashcard-grade-hint">👆 先点击卡片查看升级表达，再自评掌握程度</div>`
          : ''
      }

      <div class="flashcard-actions" style="margin-top: 10px;">
        <button id="btn-flashcard-forgot" class="btn btn--secondary" type="button" ${!this.isFlipped ? 'disabled' : ''}>😅 还有点生疏</button>
        <button id="btn-flashcard-remembered" class="btn btn--primary" type="button" ${!this.isFlipped ? 'disabled' : ''}>✅ 已脱口而出</button>
      </div>

      ${
        total > 1
          ? `
        <div style="display: flex; justify-content: space-between; margin-top: 8px;">
          <button id="btn-flashcard-prev" class="btn btn--ghost btn--compact" type="button">← 上一张</button>
          <button id="btn-flashcard-next" class="btn btn--ghost btn--compact" type="button">下一张 →</button>
        </div>
      `
          : ''
      }
    `;
  }

  private async handleDeleteMistake(id: string): Promise<void> {
    await storageService.deleteMistake(id);
    this.isFlipped = false;
    this.onToast('已删除该错题');
    const brain = storageService.getBrain();
    const newList =
      this.filter === 'all'
        ? brain.mistakes
        : brain.mistakes.filter((m) => m.status === this.filter);
    this.cardIndex = newList.length > 0 ? Math.min(this.cardIndex, newList.length - 1) : 0;
    this.renderFlashcardSection(brain);
  }

  private async handleReview(id: string, remembered: boolean): Promise<void> {
    const updated = await storageService.reviewMistake(id, remembered);
    this.isFlipped = false;
    if (updated) {
      const msg = remembered
        ? updated.status === 'green'
          ? '太棒了！已升级为 🟢 已内化'
          : updated.status === 'yellow'
            ? '进步明显！已升级为 🟡 改善中'
            : '已记录复习进度'
        : '已标记为需继续巩固';
      this.onToast(msg);
    }
    const brain = storageService.getBrain();
    const newList =
      this.filter === 'all'
        ? brain.mistakes
        : brain.mistakes.filter((m) => m.status === this.filter);

    const stillInFiltered =
      this.filter === 'all' || (updated !== null && updated.status === this.filter);

    if (newList.length === 0) {
      this.cardIndex = 0;
    } else if (!stillInFiltered) {
      // Card left the current filtered list; clamp index to keep next shifted card
      this.cardIndex = Math.min(this.cardIndex, newList.length - 1);
    } else {
      this.cardIndex = (this.cardIndex + 1) % newList.length;
    }
    this.renderFlashcardSection(brain);
  }

  private renderPhrasebookSection(brain: BrainState): void {
    const el = this.container.querySelector<HTMLElement>('#memory-phrasebook-section');
    if (!el) return;

    el.innerHTML = `
      <div class="card__header">
        <div>
          <div class="card__title">专属高光句库 (${brain.phrasebook.length})</div>
          <div class="card__subtitle">可随时搜索与跟读的高频职场/架构短语</div>
        </div>
      </div>

      <div class="field-group" style="margin-bottom: 10px;">
        <input
          id="input-phrasebook-search"
          class="field-input"
          type="search"
          value="${escapeHtml(this.phraseQuery)}"
          placeholder="搜索短语、中文释义或例句..."
          aria-label="搜索高光句库"
        />
      </div>

      <div id="phrasebook-list" style="display: flex; flex-direction: column; gap: 8px;"></div>
    `;

    const searchInput = el.querySelector<HTMLInputElement>('#input-phrasebook-search');
    searchInput?.addEventListener('input', () => {
      this.phraseQuery = searchInput.value;
      this.renderPhrasebookItems(storageService.getBrain());
    });

    this.renderPhrasebookItems(brain);
  }

  private renderPhrasebookItems(brain: BrainState): void {
    const listEl = this.container.querySelector<HTMLElement>('#phrasebook-list');
    if (!listEl) return;

    const q = this.phraseQuery.trim().toLowerCase();
    const items = q
      ? brain.phrasebook.filter(
          (p) =>
            p.phrase.toLowerCase().includes(q) ||
            p.meaning.toLowerCase().includes(q) ||
            p.example.toLowerCase().includes(q)
        )
      : brain.phrasebook;

    if (items.length === 0) {
      listEl.innerHTML = `<div style="text-align: center; padding: 16px; font-size: 0.8125rem; color: var(--ink-muted);">暂无匹配的句库条目</div>`;
      return;
    }

    listEl.innerHTML = items
      .map(
        (p, idx) => `
      <div class="phrase-row">
        <div class="phrase-row__head">
          <span class="phrase-row__phrase">${escapeHtml(p.phrase)}</span>
          <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
            <button
              id="btn-phrase-speak-${idx}"
              class="msg-speak-btn"
              data-speak-phrase="${escapeHtml(p.example || p.phrase)}"
              type="button"
              aria-label="朗读短语例句"
            >🔊</button>
            <button
              id="btn-phrase-delete-${idx}"
              class="mini-action-btn mini-action-btn--danger"
              data-delete-phrase="${escapeHtml(p.id)}"
              type="button"
              aria-label="删除短语"
              title="删除短语"
            >🗑️</button>
          </div>
        </div>
        <div class="phrase-row__meaning">${escapeHtml(p.meaning)}</div>
        <div class="phrase-row__example">${escapeHtml(p.example)}</div>
      </div>
    `
      )
      .join('');

    listEl.querySelectorAll<HTMLButtonElement>('[data-speak-phrase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const text = btn.dataset.speakPhrase || '';
        if (!text) return;
        unlockMobileAudio('playback');
        void geminiTextService.speakText(text).catch((err) => {
          this.onToast(err instanceof Error ? err.message : '播放失败');
        });
      });
    });

    listEl.querySelectorAll<HTMLButtonElement>('[data-delete-phrase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deletePhrase;
        if (!id) return;
        void Promise.resolve(storageService.deletePhrase(id)).then(() => {
          this.onToast('已从句库移除');
          this.renderPhrasebookItems(storageService.getBrain());
        });
      });
    });
  }

  private renderSessionsSection(brain: BrainState): void {
    const el = this.container.querySelector<HTMLElement>('#memory-sessions-section');
    if (!el) return;

    const recentSessions = [...(brain.sessions || [])]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 5);

    el.innerHTML = `
      <div class="card__header">
        <div>
          <div class="card__title">近期训练轨迹 (${brain.sessions.length})</div>
          <div class="card__subtitle">最近 5 次真实对练与通话复盘记录</div>
        </div>
      </div>

      ${
        recentSessions.length === 0
          ? `<div style="text-align: center; padding: 14px 10px; font-size: 0.8125rem; color: var(--ink-muted);">
              完成首次对练或实时通话后，这里会记录你的成长轨迹。
            </div>`
          : `<div style="display: flex; flex-direction: column; gap: 8px;">
              ${recentSessions
                .map(
                  (s) => `
                <div class="session-row">
                  <div class="session-row__head">
                    <div class="session-row__tags">
                      <span class="badge badge--stage">${MODE_LABELS[s.mode] || s.mode}</span>
                      <span class="badge">${SCENARIO_LABELS[s.scenario] || s.scenario}</span>
                    </div>
                    <span class="session-row__date">${escapeHtml(formatSessionDate(s.date))}</span>
                  </div>
                  <div class="session-row__summary">${escapeHtml(s.summary || '完成一次训练')}</div>
                </div>
              `
                )
                .join('')}
            </div>`
      }
    `;
  }
}
