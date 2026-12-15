/**
 * ClickNote 95 記録画面（ストリーク統計・月単位ヒートマップ・日別詳細）
 *
 * 【仕様（Sprint 5 確定事項）】
 * - PC: 2カラム（左＝統計カード、右＝月単位ヒートマップ）、狭幅: 1カラム縦積み。
 * - ヒートマップ濃淡 5 段階（5分＝300秒の連続記録ラインを明確化）:
 *   - Level 0: 0秒（未練習・無色）
 *   - Level 1: 1〜299秒（5分未満・薄いグレー系）
 *   - Level 2: 300〜899秒（5分〜14分59秒・薄緑）
 *   - Level 3: 900〜1799秒（15分〜29分59秒・中緑）
 *   - Level 4: 1800秒〜（30分以上・濃緑）
 * - 日付境界は JST 朝 4:00 基準。未送信キューの記録も該当月のセル・累計時間へ楽観合算する。
 */

import { getMonthlyPracticeDaily } from '../api/client.js';
import {
  formatPracticeDuration,
  getPracticeBusinessDateKey,
} from '../practice/practice-tracker.js';

export const HEATMAP_STREAK_THRESHOLD_SEC = 300;
export const MIN_CALENDAR_YEAR = 2000;
export const MAX_CALENDAR_YEAR = 2100;

const LEVEL_LABELS = Object.freeze({
  0: '未練習',
  1: '5分未満（連続未達）',
  2: '5分〜14分59秒（連続達成）',
  3: '15分〜29分59秒（連続達成）',
  4: '30分以上（連続達成）',
});

/**
 * 1日の練習時間（秒）からヒートマップ濃淡レベル（0〜4）を算出する純粋関数。
 *
 * @param {number} durationSec
 * @returns {0|1|2|3|4}
 */
export function getHeatmapLevel(durationSec) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return 0;
  }
  const safeSec = Math.floor(durationSec);
  if (safeSec <= 0) {
    return 0;
  }
  if (safeSec < HEATMAP_STREAK_THRESHOLD_SEC) {
    return 1;
  }
  if (safeSec < 900) {
    return 2;
  }
  if (safeSec < 1800) {
    return 3;
  }
  return 4;
}

/**
 * 年月を指定月数だけ前後へ移動し、許容範囲（2000年1月〜2100年12月）にクランプして返す。
 *
 * @param {number} year
 * @param {number} month 1〜12
 * @param {number} deltaMonths 例: -1（前月）, +1（次月）
 * @returns {{ year: number, month: number }}
 */
export function shiftCalendarMonth(year, month, deltaMonths) {
  const safeYear = Number.isInteger(year) ? year : MIN_CALENDAR_YEAR;
  const safeMonth = Number.isInteger(month) ? month : 1;
  const delta = Number.isInteger(deltaMonths) ? deltaMonths : 0;

  const totalMonths = safeYear * 12 + (safeMonth - 1) + delta;
  const minTotal = MIN_CALENDAR_YEAR * 12;
  const maxTotal = MAX_CALENDAR_YEAR * 12 + 11;
  const clamped = Math.min(maxTotal, Math.max(minTotal, totalMonths));

  return {
    year: Math.floor(clamped / 12),
    month: (clamped % 12) + 1,
  };
}

/**
 * YYYY-MM-DD 形式の日付キーから { year, month } を抽出する。
 *
 * @param {string|null|undefined} dateKey
 * @returns {{ year: number, month: number }|null}
 */
export function parseYearMonthFromDateKey(dateKey) {
  if (typeof dateKey !== 'string') {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    return null;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  if (month < 1 || month > 12) {
    return null;
  }
  return { year, month };
}

/**
 * API から取得した日別集計配列と、localStorage 未送信キューの該当月記録を合算した Map を生成する。
 *
 * @param {Array<{date: string, duration_sec: number}>} dailyDays
 * @param {Array<{durationSec: number, recordedAt: string}>} pendingRecords
 * @param {number} year
 * @param {number} month 1〜12
 * @returns {Map<string, number>} dateKey -> durationSec
 */
export function mergeDailyWithPendingRecords(dailyDays, pendingRecords, year, month) {
  const dailyMap = new Map();
  const monthPrefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;

  if (Array.isArray(dailyDays)) {
    for (const item of dailyDays) {
      if (!item || typeof item.date !== 'string') {
        continue;
      }
      const sec = Math.max(0, Math.floor(Number(item.duration_sec) || 0));
      dailyMap.set(item.date, sec);
    }
  }

  if (Array.isArray(pendingRecords)) {
    for (const rec of pendingRecords) {
      if (!rec || typeof rec !== 'object') {
        continue;
      }
      const sec = Math.max(0, Math.floor(Number(rec.durationSec) || 0));
      if (sec <= 0 || !rec.recordedAt) {
        continue;
      }
      const dateKey = getPracticeBusinessDateKey(rec.recordedAt);
      if (!dateKey || !dateKey.startsWith(monthPrefix)) {
        continue;
      }
      dailyMap.set(dateKey, (dailyMap.get(dateKey) || 0) + sec);
    }
  }

  return dailyMap;
}

/**
 * 指定年月の月単位カレンダーグリッド用セル配列（日曜始まり〜土曜終わり、7列×5〜6行）を生成する純粋関数。
 *
 * @param {number} year
 * @param {number} month 1〜12
 * @param {Map<string, number>|Record<string, number>} dailyMap
 * @param {string|null} [todayDateKey=null]
 * @param {number} [streakThresholdSec=300]
 * @returns {Array<object>}
 */
export function buildMonthlyCalendarCells(
  year,
  month,
  dailyMap,
  todayDateKey = null,
  streakThresholdSec = HEATMAP_STREAK_THRESHOLD_SEC
) {
  const firstDayOfWeek = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0(日)〜6(土)
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const yearStr = String(year).padStart(4, '0');
  const monthStr = String(month).padStart(2, '0');

  const getDuration = (dateKey) => {
    if (dailyMap instanceof Map) {
      return Math.max(0, Math.floor(Number(dailyMap.get(dateKey)) || 0));
    }
    if (dailyMap && typeof dailyMap === 'object') {
      return Math.max(0, Math.floor(Number(dailyMap[dateKey]) || 0));
    }
    return 0;
  };

  const cells = [];

  // 前月の余白セル
  for (let i = 0; i < firstDayOfWeek; i += 1) {
    cells.push({ isEmpty: true });
  }

  // 当月の日付セル
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dayStr = String(day).padStart(2, '0');
    const dateKey = `${yearStr}-${monthStr}-${dayStr}`;
    const durationSec = getDuration(dateKey);
    const level = getHeatmapLevel(durationSec);
    cells.push({
      isEmpty: false,
      dateKey,
      dayOfMonth: day,
      durationSec,
      level,
      streakQualified: durationSec >= streakThresholdSec,
      isToday: Boolean(todayDateKey && dateKey === todayDateKey),
    });
  }

  // 最終週を土曜まで埋める翌月の余白セル
  const remainder = cells.length % 7;
  if (remainder !== 0) {
    for (let i = remainder; i < 7; i += 1) {
      cells.push({ isEmpty: true });
    }
  }

  return cells;
}

/**
 * 選択日の連続記録達成状況テキストを生成する純粋関数。
 *
 * @param {number} durationSec
 * @param {number} [streakThresholdSec=300]
 * @returns {string}
 */
export function formatDayStreakStatus(durationSec, streakThresholdSec = HEATMAP_STREAK_THRESHOLD_SEC) {
  const safeSec = Math.max(0, Math.floor(Number(durationSec) || 0));
  if (safeSec <= 0) {
    return `練習記録なし（連続記録は ${formatPracticeDuration(streakThresholdSec)} 以上で達成）`;
  }
  if (safeSec >= streakThresholdSec) {
    return '連続記録 達成（5分以上）';
  }
  const remaining = streakThresholdSec - safeSec;
  return `連続記録 未達（達成まであと ${formatPracticeDuration(remaining)}）`;
}

/**
 * PracticeTracker のスナップショットから記録画面左カラムの統計表示値を組み立てる純粋関数。
 *
 * @param {{ summary?: object|null, pendingRecords?: Array<object>, displayStats?: object }|null} snapshot
 */
export function buildRecordsStatsView(snapshot) {
  const summary = snapshot?.summary && typeof snapshot.summary === 'object' ? snapshot.summary : null;
  const pendingRecords = Array.isArray(snapshot?.pendingRecords) ? snapshot.pendingRecords : [];
  const displayStats = snapshot?.displayStats && typeof snapshot.displayStats === 'object'
    ? snapshot.displayStats
    : null;

  const currentStreakDays = Math.max(
    0,
    Math.floor(Number(displayStats?.currentStreakDays ?? summary?.current_streak_days) || 0)
  );
  const longestStreakDays = Math.max(
    currentStreakDays,
    Math.floor(Number(summary?.longest_streak_days) || 0)
  );

  let pendingTotalSec = 0;
  for (const rec of pendingRecords) {
    const sec = Math.max(0, Math.floor(Number(rec?.durationSec) || 0));
    if (sec > 0) {
      pendingTotalSec += sec;
    }
  }
  const baseTotalSec = Math.max(0, Math.floor(Number(summary?.total_duration_sec) || 0));
  const totalDurationSec = baseTotalSec + pendingTotalSec;

  const formattedToday = displayStats?.formattedToday ?? formatPracticeDuration(0);

  return {
    currentStreakDays,
    currentStreakText: `${currentStreakDays}日`,
    longestStreakDays,
    longestStreakText: `${longestStreakDays}日`,
    totalDurationSec,
    totalDurationText: formatPracticeDuration(totalDurationSec),
    todayDurationText: formattedToday,
  };
}

export class RecordsScreenController {
  /**
   * @param {object} [options]
   * @param {object|null} [options.practiceTracker=null]
   * @param {{ getMonthlyPracticeDaily: Function }} [options.api]
   * @param {Document|null} [options.documentObj]
   * @param {() => number} [options.now]
   */
  constructor({
    practiceTracker = null,
    api = { getMonthlyPracticeDaily },
    documentObj = typeof document !== 'undefined' ? document : null,
    now = () => Date.now(),
  } = {}) {
    this._practiceTracker = practiceTracker;
    this._api = api;
    this._documentObj = documentObj;
    this._now = now;

    const initialTodayKey = getPracticeBusinessDateKey(this._now()) || '2026-01-01';
    const initialYm = parseYearMonthFromDateKey(initialTodayKey) || { year: 2026, month: 1 };

    this._todayDateKey = initialTodayKey;
    this._year = initialYm.year;
    this._month = initialYm.month;
    this._selectedDateKey = initialTodayKey;
    this._dailyDays = [];
    this._streakThresholdSec = HEATMAP_STREAK_THRESHOLD_SEC;
    this._requestSeq = 0;
    this._statusMessage = '';
    this._lastSummarySignature = null;
    this._unsubscribeTracker = null;
    this._boundHandlers = null;
  }

  /**
   * イベント登録・PracticeTracker 購読・初回描画を行う。
   */
  init() {
    this._bindEvents();

    if (this._practiceTracker && typeof this._practiceTracker.subscribe === 'function') {
      const initialSnap = this._practiceTracker.getSnapshot?.() ?? null;
      this._lastSummarySignature = this._buildSummarySignature(initialSnap?.summary);
      this._unsubscribeTracker = this._practiceTracker.subscribe((snapshot) => {
        this._handleTrackerUpdate(snapshot);
      });
    }

    this.renderStats();
    this.renderCalendar();
  }

  /**
   * イベントリスナーと購読を解除する。
   */
  destroy() {
    if (this._unsubscribeTracker) {
      this._unsubscribeTracker();
      this._unsubscribeTracker = null;
    }

    if (this._documentObj && this._boundHandlers) {
      const prevBtn = this._documentObj.getElementById('btn-heatmap-prev');
      const nextBtn = this._documentObj.getElementById('btn-heatmap-next');
      const todayBtn = this._documentObj.getElementById('btn-heatmap-today');
      const gridEl = this._documentObj.getElementById('heatmap-grid');

      prevBtn?.removeEventListener('click', this._boundHandlers.onPrev);
      nextBtn?.removeEventListener('click', this._boundHandlers.onNext);
      todayBtn?.removeEventListener('click', this._boundHandlers.onToday);
      gridEl?.removeEventListener('click', this._boundHandlers.onGridClick);
      this._boundHandlers = null;
    }
  }

  /**
   * 指定年月の日別練習記録を API から取得し、カレンダーと詳細欄を描画する。
   * 前月／次月連打時の古いレスポンス上書きを世代 ID で抑止する。
   *
   * @param {number} [year=this._year]
   * @param {number} [month=this._month]
   * @param {{ preserveSelection?: boolean }} [options]
   */
  async loadMonth(year = this._year, month = this._month, { preserveSelection = false } = {}) {
    const target = shiftCalendarMonth(year, month, 0);
    this._year = target.year;
    this._month = target.month;

    const monthPrefix = `${String(this._year).padStart(4, '0')}-${String(this._month).padStart(2, '0')}-`;
    if (!preserveSelection || !this._selectedDateKey || !this._selectedDateKey.startsWith(monthPrefix)) {
      this._selectedDateKey = this._todayDateKey.startsWith(monthPrefix)
        ? this._todayDateKey
        : `${monthPrefix}01`;
    }

    const seq = ++this._requestSeq;
    this._statusMessage = '月別記録を読み込み中...';
    this.renderCalendar();

    const res = await this._api.getMonthlyPracticeDaily({
      year: this._year,
      month: this._month,
    });

    // より新しい月切替リクエストが既に発行されている場合は古い応答を破棄する
    if (seq !== this._requestSeq) {
      return { stale: true, ok: false };
    }

    if (res && res.ok && res.daily) {
      this._dailyDays = Array.isArray(res.daily.days) ? res.daily.days : [];
      if (typeof res.daily.today_date === 'string' && res.daily.today_date.length > 0) {
        this._todayDateKey = res.daily.today_date;
        if (!preserveSelection && this._todayDateKey.startsWith(monthPrefix)) {
          this._selectedDateKey = this._todayDateKey;
        }
      }
      if (Number.isFinite(res.daily.streak_threshold_sec) && res.daily.streak_threshold_sec > 0) {
        this._streakThresholdSec = Math.floor(res.daily.streak_threshold_sec);
      }
      this._statusMessage = '';
    } else {
      this._dailyDays = [];
      this._statusMessage = res?.status === 401
        ? 'ログオンすると保存済みの月別履歴を表示できます。'
        : 'オフラインまたは通信エラーのため未送信分のみ表示しています。';
    }

    this.renderStats();
    this.renderCalendar();
    return { stale: false, ok: Boolean(res?.ok) };
  }

  /**
   * 現在表示中の月を再取得して最新化する（記録タブ表示時・認証完了時用）。
   */
  async refresh() {
    this.renderStats();
    return this.loadMonth(this._year, this._month, { preserveSelection: true });
  }

  /**
   * 前月へ移動する。
   */
  async goToPrevMonth() {
    const prev = shiftCalendarMonth(this._year, this._month, -1);
    return this.loadMonth(prev.year, prev.month);
  }

  /**
   * 次月へ移動する。
   */
  async goToNextMonth() {
    const next = shiftCalendarMonth(this._year, this._month, 1);
    return this.loadMonth(next.year, next.month);
  }

  /**
   * 当月（JST 朝 4:00 基準の今日）へ戻る。
   */
  async goToCurrentMonth() {
    const todayKey = getPracticeBusinessDateKey(this._now()) || this._todayDateKey;
    this._todayDateKey = todayKey;
    const ym = parseYearMonthFromDateKey(todayKey) || { year: this._year, month: this._month };
    this._selectedDateKey = todayKey;
    return this.loadMonth(ym.year, ym.month, { preserveSelection: true });
  }

  /**
   * 指定日付セルを選択状態にして日別詳細欄を更新する。
   *
   * @param {string} dateKey YYYY-MM-DD
   */
  selectDate(dateKey) {
    if (typeof dateKey !== 'string' || !dateKey) {
      return;
    }
    this._selectedDateKey = dateKey;
    this.renderCalendar();
  }

  /**
   * 現在の表示年月と選択日を返す（テスト・連携確認用）。
   */
  getViewState() {
    return {
      year: this._year,
      month: this._month,
      todayDateKey: this._todayDateKey,
      selectedDateKey: this._selectedDateKey,
      statusMessage: this._statusMessage,
    };
  }

  /**
   * 左カラムの統計カード（連続日数・過去最長・累計・今日）を描画する。
   */
  renderStats() {
    if (!this._documentObj) {
      return;
    }

    const snapshot = this._practiceTracker?.getSnapshot?.() ?? null;
    const stats = buildRecordsStatsView(snapshot);

    const currentStreakEl = this._documentObj.getElementById('records-current-streak');
    if (currentStreakEl) {
      currentStreakEl.textContent = stats.currentStreakText;
    }

    const longestStreakEl = this._documentObj.getElementById('records-longest-streak');
    if (longestStreakEl) {
      longestStreakEl.textContent = stats.longestStreakText;
    }

    const totalTimeEl = this._documentObj.getElementById('records-total-time');
    if (totalTimeEl) {
      totalTimeEl.textContent = stats.totalDurationText;
    }

    const todayTimeEl = this._documentObj.getElementById('records-today-time');
    if (todayTimeEl) {
      todayTimeEl.textContent = stats.todayDurationText;
    }
  }

  /**
   * 右カラムの月ヘッダー・7列カレンダーグリッド・状態メッセージ・日別詳細欄を描画する。
   */
  renderCalendar() {
    if (!this._documentObj) {
      return;
    }

    const monthLabelEl = this._documentObj.getElementById('heatmap-month-label');
    if (monthLabelEl) {
      monthLabelEl.textContent = `${this._year}年${this._month}月`;
    }

    const prevBtn = this._documentObj.getElementById('btn-heatmap-prev');
    if (prevBtn) {
      prevBtn.disabled = this._year === MIN_CALENDAR_YEAR && this._month === 1;
    }

    const nextBtn = this._documentObj.getElementById('btn-heatmap-next');
    if (nextBtn) {
      nextBtn.disabled = this._year === MAX_CALENDAR_YEAR && this._month === 12;
    }

    const statusEl = this._documentObj.getElementById('heatmap-status');
    if (statusEl) {
      statusEl.textContent = this._statusMessage;
      statusEl.hidden = !this._statusMessage;
    }

    const pendingRecords = this._practiceTracker?.getPendingRecords?.() ?? [];
    const dailyMap = mergeDailyWithPendingRecords(
      this._dailyDays,
      pendingRecords,
      this._year,
      this._month
    );
    const cells = buildMonthlyCalendarCells(
      this._year,
      this._month,
      dailyMap,
      this._todayDateKey,
      this._streakThresholdSec
    );

    const gridEl = this._documentObj.getElementById('heatmap-grid');
    if (gridEl) {
      gridEl.innerHTML = '';
      for (const cell of cells) {
        if (cell.isEmpty) {
          const emptyEl = this._documentObj.createElement('span');
          emptyEl.className = 'cn95-heatmap-cell is-empty';
          emptyEl.setAttribute('aria-hidden', 'true');
          gridEl.appendChild(emptyEl);
          continue;
        }

        const btn = this._documentObj.createElement('button');
        btn.type = 'button';
        const isSelected = cell.dateKey === this._selectedDateKey;
        const classes = ['cn95-heatmap-cell', `is-level-${cell.level}`];
        if (cell.isToday) {
          classes.push('is-today');
        }
        if (isSelected) {
          classes.push('is-selected');
        }
        btn.className = classes.join(' ');
        btn.dataset.dateKey = cell.dateKey;
        btn.textContent = String(cell.dayOfMonth);
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.setAttribute(
          'aria-label',
          `${cell.dateKey} 練習時間 ${formatPracticeDuration(cell.durationSec)} ${LEVEL_LABELS[cell.level]}`
        );
        btn.title = `${cell.dateKey}: ${formatPracticeDuration(cell.durationSec)}`;
        gridEl.appendChild(btn);
      }
    }

    // 選択日の詳細表示欄を更新
    const selectedCell = cells.find((c) => !c.isEmpty && c.dateKey === this._selectedDateKey)
      || cells.find((c) => !c.isEmpty)
      || null;
    this._renderDayDetail(selectedCell);
  }

  _renderDayDetail(cell) {
    if (!this._documentObj) {
      return;
    }
    const dateEl = this._documentObj.getElementById('heatmap-detail-date');
    const durationEl = this._documentObj.getElementById('heatmap-detail-duration');
    const streakEl = this._documentObj.getElementById('heatmap-detail-streak');

    if (!cell) {
      if (dateEl) dateEl.textContent = '----/--/--';
      if (durationEl) durationEl.textContent = '0秒';
      if (streakEl) streakEl.textContent = '日付を選択してください。';
      return;
    }

    if (dateEl) {
      dateEl.textContent = cell.isToday ? `${cell.dateKey}（今日）` : cell.dateKey;
    }
    if (durationEl) {
      durationEl.textContent = formatPracticeDuration(cell.durationSec);
    }
    if (streakEl) {
      streakEl.textContent = formatDayStreakStatus(cell.durationSec, this._streakThresholdSec);
      streakEl.classList?.toggle('is-qualified', cell.streakQualified);
    }
  }

  _handleTrackerUpdate(snapshot) {
    this.renderStats();
    this.renderCalendar();

    // サーバーサマリーが更新された（未送信キューの送信完了等）場合は、二重計上防止のため表示月 API を再取得する
    const nextSig = this._buildSummarySignature(snapshot?.summary);
    if (nextSig && nextSig !== this._lastSummarySignature) {
      this._lastSummarySignature = nextSig;
      this.loadMonth(this._year, this._month, { preserveSelection: true });
    }
  }

  _buildSummarySignature(summary) {
    if (!summary || typeof summary !== 'object') {
      return null;
    }
    return [
      summary.today_date ?? '',
      summary.today_duration_sec ?? 0,
      summary.total_duration_sec ?? 0,
      summary.current_streak_days ?? 0,
      summary.longest_streak_days ?? 0,
    ].join('|');
  }

  _bindEvents() {
    if (!this._documentObj || this._boundHandlers) {
      return;
    }

    const onPrev = () => {
      this.goToPrevMonth();
    };
    const onNext = () => {
      this.goToNextMonth();
    };
    const onToday = () => {
      this.goToCurrentMonth();
    };
    const onGridClick = (event) => {
      const target = event.target?.closest
        ? event.target.closest('button[data-date-key]')
        : (event.target?.dataset?.dateKey ? event.target : null);
      if (target && target.dataset?.dateKey) {
        this.selectDate(target.dataset.dateKey);
      }
    };

    this._documentObj.getElementById('btn-heatmap-prev')?.addEventListener('click', onPrev);
    this._documentObj.getElementById('btn-heatmap-next')?.addEventListener('click', onNext);
    this._documentObj.getElementById('btn-heatmap-today')?.addEventListener('click', onToday);
    this._documentObj.getElementById('heatmap-grid')?.addEventListener('click', onGridClick);

    this._boundHandlers = { onPrev, onNext, onToday, onGridClick };
  }
}

/**
 * 記録画面コントローラーを生成・初期化するエントリー関数。
 *
 * @param {object} [options]
 * @returns {RecordsScreenController}
 */
export function initRecordsScreen(options = {}) {
  const controller = new RecordsScreenController(options);
  controller.init();
  return controller;
}
