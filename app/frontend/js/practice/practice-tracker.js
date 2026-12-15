/**
 * ClickNote 95 練習時間トラッカー（計測・未送信キュー・自動再送・表示更新）
 *
 * 【設計方針（Sprint 4 決定事項・案B: 軽量ハイブリッド方式）】
 * 1. メトロノーム再生開始〜停止の経過時間を計測し、1秒未満は切り捨てて整数秒で記録する
 *    （0秒は記録・送信しない）。
 * 2. 送信前に client_session_id（UUID）と recorded_at（ISO8601）を採番し、
 *    localStorage の未送信キュー（cn95_pending_practice_records）へ保存する。
 * 3. API 送信成功時にキューから削除し、最新サマリーを localStorage（cn95_practice_summary_cache）
 *    へキャッシュして画面表示を更新する。
 * 4. 通信断・バックエンドスリープ・未ログオン（401）等で送信失敗した場合はキューに残し、
 *    次回起動・ログオン成功・ブラウザの online 復帰時に自動再送（フラッシュ）する。
 * 5. 再生中にページを閉じる（pagehide / beforeunload）場合も、1秒以上経過していれば
 *    未送信キューへ退避し、次回起動時に自動送信する。
 */

import { createPracticeRecord, getPracticeSummary } from '../api/client.js';

export const PENDING_RECORDS_STORAGE_KEY = 'cn95_pending_practice_records';
export const SUMMARY_CACHE_STORAGE_KEY = 'cn95_practice_summary_cache';

// 日付リセット基準（JST 朝 4:00 = UTC+9 の 4時間遅れ → UTC+5 時間シフトで日付一致）
const BUSINESS_DATE_OFFSET_MS = 5 * 60 * 60 * 1000;

export const DEFAULT_PRACTICE_SUMMARY = Object.freeze({
  today_date: null,
  today_duration_sec: 0,
  current_streak_days: 0,
  longest_streak_days: 0,
  total_duration_sec: 0,
  streak_threshold_sec: 300,
});

/**
 * 開始時刻と終了時刻（ミリ秒）から練習時間（整数秒・1秒未満切り捨て）を算出する。
 *
 * @param {number} startedAtMs
 * @param {number} endedAtMs
 * @returns {number} 0以上の整数秒
 */
export function computeElapsedDurationSec(startedAtMs, endedAtMs) {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    return 0;
  }
  const elapsedMs = endedAtMs - startedAtMs;
  if (elapsedMs < 1000) {
    return 0;
  }
  return Math.floor(elapsedMs / 1000);
}

/**
 * 練習秒数を画面表示用の分かりやすい日本語フォーマットへ変換する（Sprint 5 確定仕様）。
 * メイン画面・タスクバー・記録画面のすべてで 1 分以上も常に秒まで表示する。
 * - 0秒以下・非有限値 → "0秒"
 * - 1〜59秒 → "{s}秒"（例: "45秒"）
 * - 60〜3599秒 → "{m}分{s}秒"（例: "5分0秒", "5分30秒"）
 * - 3600秒以上 → "{h}時間{m}分{s}秒"（例: "1時間0分0秒", "1時間20分15秒"）
 *
 * @param {number} totalSec
 * @returns {string}
 */
export function formatPracticeDuration(totalSec) {
  if (!Number.isFinite(totalSec) || totalSec <= 0) {
    return '0秒';
  }
  const safeSec = Math.floor(totalSec);
  if (safeSec <= 0) {
    return '0秒';
  }
  if (safeSec < 60) {
    return `${safeSec}秒`;
  }

  const seconds = safeSec % 60;
  const totalMinutes = Math.floor(safeSec / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}分${seconds}秒`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}時間${minutes}分${seconds}秒`;
}

/**
 * タイムスタンプ（ミリ秒または ISO8601 文字列）から、
 * 朝4:00（JST）リセット基準の練習日キー（YYYY-MM-DD）を返す。
 *
 * @param {number|string|Date} dateInput
 * @returns {string|null}
 */
export function getPracticeBusinessDateKey(dateInput) {
  const ms =
    typeof dateInput === 'number'
      ? dateInput
      : dateInput instanceof Date
        ? dateInput.getTime()
        : Date.parse(String(dateInput));

  if (!Number.isFinite(ms)) {
    return null;
  }

  const shifted = new Date(ms + BUSINESS_DATE_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * サマリーと未送信キューからメイン画面・タスクバー表示用の統計値を組み立てる純粋関数。
 * 未送信キューに当日分の練習記録が残っている場合は楽観的に今日の練習時間へ加算する。
 *
 * @param {object|null} summary
 * @param {Array<object>} pendingRecords
 * @param {number} [nowMs=Date.now()]
 */
export function buildDisplayPracticeStats(summary, pendingRecords = [], nowMs = Date.now()) {
  const currentDateKey = getPracticeBusinessDateKey(nowMs);
  const safeSummary = summary && typeof summary === 'object' ? summary : null;

  // キャッシュ済みサマリーが別日（前日以前）の場合は当日分を 0 扱いにして誤表示を防ぐ
  const isSummaryForToday =
    Boolean(safeSummary) &&
    (!safeSummary.today_date || !currentDateKey || safeSummary.today_date === currentDateKey);

  const baseTodaySec = isSummaryForToday
    ? Math.max(0, Math.floor(Number(safeSummary.today_duration_sec) || 0))
    : 0;

  const pendingList = Array.isArray(pendingRecords) ? pendingRecords : [];
  let pendingTodaySec = 0;
  for (const record of pendingList) {
    if (!record || typeof record !== 'object') {
      continue;
    }
    const durationSec = Math.max(0, Math.floor(Number(record.durationSec) || 0));
    if (durationSec <= 0) {
      continue;
    }
    const recordDateKey = record.recordedAt ? getPracticeBusinessDateKey(record.recordedAt) : null;
    if (!currentDateKey || !recordDateKey || recordDateKey === currentDateKey) {
      pendingTodaySec += durationSec;
    }
  }

  const todayDurationSec = baseTodaySec + pendingTodaySec;
  const currentStreakDays = Math.max(0, Math.floor(Number(safeSummary?.current_streak_days) || 0));
  const formattedToday = formatPracticeDuration(todayDurationSec);
  const streakText = `${currentStreakDays}日`;

  return {
    todayDurationSec,
    pendingTodaySec,
    pendingCount: pendingList.length,
    formattedToday,
    currentStreakDays,
    streakText,
    taskbarText: `今日: ${formattedToday} | 連続: ${streakText}`,
  };
}

/**
 * 冪等送信用の client_session_id を採番する。
 *
 * @param {Crypto|undefined} [cryptoObj]
 * @returns {string}
 */
export function generateClientSessionId(
  cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
) {
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  const randomPart = Math.random().toString(16).slice(2, 14).padEnd(12, '0');
  return `cn95-${Date.now().toString(16)}-${randomPart}`;
}

/**
 * ストレージから未送信キューを安全に読み込む。
 *
 * @param {Storage|null} storage
 * @returns {Array<object>}
 */
export function loadPendingRecords(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return [];
  }
  try {
    const raw = storage.getItem(PENDING_RECORDS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.clientSessionId === 'string' &&
          item.clientSessionId.length > 0 &&
          Number.isFinite(Number(item.durationSec)) &&
          Math.floor(Number(item.durationSec)) >= 1
      )
      .map((item) => ({
        clientSessionId: item.clientSessionId,
        durationSec: Math.floor(Number(item.durationSec)),
        recordedAt:
          typeof item.recordedAt === 'string' && item.recordedAt.length > 0
            ? item.recordedAt
            : new Date().toISOString(),
        sourceType: typeof item.sourceType === 'string' ? item.sourceType : 'FREE',
        completed: item.completed !== undefined ? Boolean(item.completed) : true,
        hasSkip: Boolean(item.hasSkip),
      }));
  } catch {
    return [];
  }
}

/**
 * 未送信キューをストレージへ安全に保存する。
 *
 * @param {Storage|null} storage
 * @param {Array<object>} records
 */
export function savePendingRecords(storage, records) {
  if (!storage || typeof storage.setItem !== 'function') {
    return;
  }
  try {
    storage.setItem(PENDING_RECORDS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // 容量制限やプライベートブラウジング制限時はメモリ上のキューで継続する
  }
}

/**
 * ストレージからサマリーキャッシュを安全に読み込む。
 *
 * @param {Storage|null} storage
 * @returns {object|null}
 */
export function loadCachedSummary(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(SUMMARY_CACHE_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return {
      ...DEFAULT_PRACTICE_SUMMARY,
      ...parsed,
    };
  } catch {
    return null;
  }
}

/**
 * サマリーキャッシュをストレージへ安全に保存する。
 *
 * @param {Storage|null} storage
 * @param {object|null} summary
 */
export function saveCachedSummary(storage, summary) {
  if (!storage || typeof storage.setItem !== 'function' || !summary) {
    return;
  }
  try {
    storage.setItem(SUMMARY_CACHE_STORAGE_KEY, JSON.stringify(summary));
  } catch {
    // ストレージ書き込み失敗時は無視
  }
}

function getDefaultStorage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export class PracticeTracker {
  constructor({
    storage = getDefaultStorage(),
    api = { createPracticeRecord, getPracticeSummary },
    now = () => Date.now(),
    generateId = () => generateClientSessionId(),
    windowObj = typeof window !== 'undefined' ? window : null,
    documentObj = typeof document !== 'undefined' ? document : null,
  } = {}) {
    this._storage = storage;
    this._api = api;
    this._now = now;
    this._generateId = generateId;
    this._windowObj = windowObj;
    this._documentObj = documentObj;

    this._activeSessionStartedAtMs = null;
    this._activeSessionMeta = null;
    this._pendingRecords = loadPendingRecords(this._storage);
    this._summary = loadCachedSummary(this._storage);
    this._flushPromise = null;
    this._needsReflush = false;
    this._boundHandlers = null;
    this._listeners = new Set();
  }

  /**
   * 初期表示（キャッシュ＋未送信キュー反映）とブラウザイベント登録を行う。
   */
  init() {
    this.render();
    this._bindLifecycleEvents();
  }

  /**
   * 登録済みイベントリスナーを解除する。
   */
  destroy() {
    if (this._windowObj && this._boundHandlers) {
      this._windowObj.removeEventListener('online', this._boundHandlers.onOnline);
      this._windowObj.removeEventListener('pagehide', this._boundHandlers.onPageUnload);
      this._windowObj.removeEventListener('beforeunload', this._boundHandlers.onPageUnload);
      this._boundHandlers = null;
    }
  }

  /**
   * 練習セッションの計測を開始する（メトロノーム再生開始時）。
   *
   * @param {object} [options]
   * @param {string} [options.sourceType='FREE']
   */
  startSession({ sourceType = 'FREE' } = {}) {
    this._activeSessionStartedAtMs = this._now();
    this._activeSessionMeta = { sourceType };
  }

  /**
   * 練習セッションの計測を停止し、1秒以上なら未送信キューへ追加して送信を試みる。
   *
   * @param {object} [options]
   * @param {boolean} [options.completed=true]
   * @param {boolean} [options.hasSkip=false]
   * @param {boolean} [options.autoFlush=true]
   */
  async stopSession({ completed = true, hasSkip = false, autoFlush = true } = {}) {
    const startedAtMs = this._activeSessionStartedAtMs;
    const meta = this._activeSessionMeta || { sourceType: 'FREE' };
    this._activeSessionStartedAtMs = null;
    this._activeSessionMeta = null;

    if (startedAtMs === null) {
      return { recorded: false, record: null, flushResult: null };
    }

    const endedAtMs = this._now();
    const durationSec = computeElapsedDurationSec(startedAtMs, endedAtMs);
    if (durationSec < 1) {
      return { recorded: false, record: null, flushResult: null };
    }

    const record = {
      clientSessionId: this._generateId(),
      durationSec,
      recordedAt: new Date(endedAtMs).toISOString(),
      sourceType: meta.sourceType || 'FREE',
      completed: Boolean(completed),
      hasSkip: Boolean(hasSkip),
    };

    this._pendingRecords.push(record);
    savePendingRecords(this._storage, this._pendingRecords);
    this.render();

    if (!autoFlush) {
      return { recorded: true, record, flushResult: null };
    }

    const flushResult = await this.flushPendingRecords();
    return { recorded: true, record, flushResult };
  }

  /**
   * ページ離脱時（pagehide / beforeunload）に再生中セッションがあれば未送信キューへ退避する。
   */
  handlePageUnload() {
    if (this._activeSessionStartedAtMs === null) {
      return { recorded: false, record: null };
    }
    const startedAtMs = this._activeSessionStartedAtMs;
    const meta = this._activeSessionMeta || { sourceType: 'FREE' };
    this._activeSessionStartedAtMs = null;
    this._activeSessionMeta = null;

    const endedAtMs = this._now();
    const durationSec = computeElapsedDurationSec(startedAtMs, endedAtMs);
    if (durationSec < 1) {
      return { recorded: false, record: null };
    }

    const record = {
      clientSessionId: this._generateId(),
      durationSec,
      recordedAt: new Date(endedAtMs).toISOString(),
      sourceType: meta.sourceType || 'FREE',
      completed: false,
      hasSkip: false,
    };

    this._pendingRecords.push(record);
    savePendingRecords(this._storage, this._pendingRecords);
    return { recorded: true, record };
  }

  /**
   * 未送信キューの記録を先頭から順にバックエンドへ再送（フラッシュ）する。
   * - 送信成功（200/201）した記録はキューから削除し、サマリーを更新する。
   * - 400 / 409 / 422 のような恒久クライアントエラーは再送しても成功しないため、
   *   該当レコードのみキューから破棄して後続レコードの送信を継続する（キュー詰まり防止）。
   * - 通信断（0）・未認証（401/403）・レート制限（429）・サーバーエラー（5xx）等の
   *   一時エラー時はキューに残して中断する。
   * - 同時二重呼び出し時は進行中のフラッシュ Promise を共有して競合と二重送信を防ぐ。
   */
  async flushPendingRecords() {
    if (this._flushPromise) {
      this._needsReflush = true;
      return this._flushPromise;
    }

    if (this._pendingRecords.length === 0) {
      return {
        sentCount: 0,
        droppedCount: 0,
        remainingCount: 0,
        stoppedByError: false,
        updatedSummary: false,
      };
    }

    const runPromise = this._runFlushLoop();
    this._flushPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      if (this._flushPromise === runPromise) {
        this._flushPromise = null;
      }
    }
  }

  async _runFlushLoop() {
    let sentCount = 0;
    let droppedCount = 0;
    let stoppedByError = false;
    let updatedSummary = false;

    do {
      this._needsReflush = false;
      while (this._pendingRecords.length > 0) {
        const record = this._pendingRecords[0];
        const res = await this._api.createPracticeRecord(record);

        if (!res || !res.ok) {
          const status = res?.status ?? 0;
          if (status === 400 || status === 409 || status === 422) {
            // 不正データや衝突など再送不能なクライアントエラーは破棄して後続を詰まらせない
            this._pendingRecords = this._pendingRecords.filter(
              (item) => item.clientSessionId !== record.clientSessionId
            );
            savePendingRecords(this._storage, this._pendingRecords);
            droppedCount += 1;
            this.render();
            continue;
          }

          stoppedByError = true;
          break;
        }

        // 送信成功した記録をキューから削除して永続化する
        this._pendingRecords = this._pendingRecords.filter(
          (item) => item.clientSessionId !== record.clientSessionId
        );
        savePendingRecords(this._storage, this._pendingRecords);
        sentCount += 1;

        if (res.summary) {
          this._summary = {
            ...DEFAULT_PRACTICE_SUMMARY,
            ...res.summary,
          };
          saveCachedSummary(this._storage, this._summary);
          updatedSummary = true;
        }

        this.render();
      }
    } while (this._needsReflush && !stoppedByError && this._pendingRecords.length > 0);

    return {
      sentCount,
      droppedCount,
      remainingCount: this._pendingRecords.length,
      stoppedByError,
      updatedSummary,
    };
  }

  /**
   * サーバーから最新の練習サマリーを取得してキャッシュ・画面表示を更新する。
   */
  async refreshSummary() {
    const res = await this._api.getPracticeSummary();
    if (res && res.ok && res.summary) {
      this._summary = {
        ...DEFAULT_PRACTICE_SUMMARY,
        ...res.summary,
      };
      saveCachedSummary(this._storage, this._summary);
      this.render();
      return { ok: true, summary: this._summary };
    }
    return { ok: false, summary: this._summary };
  }

  /**
   * ログオン成功時・起動認証確認完了時の同期処理。
   * まず未送信キューをフラッシュし、必要に応じて最新サマリーを取得して画面を最新化する。
   */
  async syncOnAuthenticated() {
    const flushResult = await this.flushPendingRecords();
    if (!flushResult.stoppedByError && !flushResult.updatedSummary) {
      await this.refreshSummary();
    }
    return flushResult;
  }

  /**
   * 現在の表示用統計値を返す。
   */
  getDisplayStats() {
    return buildDisplayPracticeStats(this._summary, this._pendingRecords, this._now());
  }

  /**
   * 未送信キューのコピーを返す。
   */
  getPendingRecords() {
    return this._pendingRecords.map((item) => ({ ...item }));
  }

  /**
   * 現在のキャッシュ済みサマリーのコピーを返す。
   */
  getSummary() {
    return this._summary ? { ...this._summary } : null;
  }

  /**
   * 現在の状態スナップショット（サマリー・未送信キュー・表示用統計値）を返す。
   */
  getSnapshot() {
    return {
      summary: this.getSummary(),
      pendingRecords: this.getPendingRecords(),
      displayStats: this.getDisplayStats(),
    };
  }

  /**
   * 練習状態の変更通知を購読する（記録画面などの外部 UI 同期用）。
   * 戻り値の関数を呼ぶと購読を解除できる。
   *
   * @param {(snapshot: {summary: object|null, pendingRecords: Array<object>, displayStats: object}) => void} listener
   * @returns {() => void} unsubscribe 関数
   */
  subscribe(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  /**
   * 計測中かどうかを返す。
   */
  isTracking() {
    return this._activeSessionStartedAtMs !== null;
  }

  /**
   * メイン画面とタスクバーの練習統計表示を更新し、購読リスナーへ最新スナップショットを通知する。
   */
  render() {
    const stats = this.getDisplayStats();

    if (this._documentObj) {
      const todayEl = this._documentObj.getElementById('today-practice-time');
      if (todayEl) {
        todayEl.textContent = stats.formattedToday;
        if (stats.pendingCount > 0) {
          todayEl.title = `未送信の練習記録が ${stats.pendingCount} 件あります（オンライン復帰時に自動送信）`;
        } else {
          todayEl.removeAttribute?.('title');
        }
      }

      const streakEl = this._documentObj.getElementById('current-streak-days');
      if (streakEl) {
        streakEl.textContent = stats.streakText;
      }

      const taskbarStatsEl = this._documentObj.getElementById('taskbar-practice-stats');
      if (taskbarStatsEl) {
        taskbarStatsEl.textContent = stats.taskbarText;
      }
    }

    this._notifyListeners(stats);
  }

  /**
   * 登録済みリスナーへ現在のスナップショットを安全に通知する。
   * @param {object} [precomputedStats]
   */
  _notifyListeners(precomputedStats) {
    if (this._listeners.size === 0) {
      return;
    }
    const snapshot = {
      summary: this.getSummary(),
      pendingRecords: this.getPendingRecords(),
      displayStats: precomputedStats ?? this.getDisplayStats(),
    };
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(snapshot);
      } catch {
        // 個別リスナーの例外で他リスナーやトラッカー本体の更新を止めない
      }
    }
  }

  _bindLifecycleEvents() {
    if (!this._windowObj || this._boundHandlers) {
      return;
    }

    const onOnline = async () => {
      const result = await this.flushPendingRecords();
      if (!result.stoppedByError && !result.updatedSummary && !this._summary) {
        await this.refreshSummary();
      }
    };

    const onPageUnload = () => {
      this.handlePageUnload();
    };

    this._windowObj.addEventListener('online', onOnline);
    this._windowObj.addEventListener('pagehide', onPageUnload);
    this._windowObj.addEventListener('beforeunload', onPageUnload);

    this._boundHandlers = { onOnline, onPageUnload };
  }
}

/**
 * PracticeTracker を生成・初期化するエントリー関数。
 *
 * @param {object} [options]
 * @returns {PracticeTracker}
 */
export function initPracticeTracker(options = {}) {
  const tracker = new PracticeTracker(options);
  tracker.init();
  return tracker;
}
