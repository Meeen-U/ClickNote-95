/**
 * ClickNote 95 タップテンポ推定ロジック
 *
 * ユーザーのタップ間隔（ミリ秒）から平均テンポ（BPM）を算出し、
 * メトロノームの許容範囲（20〜300 BPM）に丸めて返す。
 */

import { clampBpm } from './metronome-engine.js';

const DEFAULT_RESET_TIMEOUT_MS = 2000;
const DEFAULT_MAX_INTERVALS = 8;
const DEFAULT_MIN_INTERVAL_MS = 0;

export class TapTempoEstimator {
  /**
   * @param {object} [options]
   * @param {number} [options.resetTimeoutMs=2000] 前回タップからの経過時間がこの値以上なら履歴をリセットする（ミリ秒）
   * @param {number} [options.maxIntervals=8] 平均計算に保持する直近のタップ間隔数
   * @param {number} [options.minIntervalMs=0] チャタリング防止のため無視する最小タップ間隔（ミリ秒）
   */
  constructor(options = {}) {
    this.resetTimeoutMs = options.resetTimeoutMs ?? DEFAULT_RESET_TIMEOUT_MS;
    this.maxIntervals = Math.max(1, Math.floor(options.maxIntervals ?? DEFAULT_MAX_INTERVALS));
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);

    /** @type {number|null} */
    this._lastTapTime = null;
    /** @type {number[]} */
    this._intervals = [];
  }

  /**
   * タップを記録し、推定された BPM（20〜300 の整数）を返す。
   * 初回タップやタイムアウトによるリセット直後は null を返す。
   *
   * @param {number} [timestampMs=performance.now()] タップ発生時刻（ミリ秒）
   * @returns {number|null}
   */
  tap(timestampMs = performance.now()) {
    if (!Number.isFinite(timestampMs)) {
      return null;
    }

    // 初回タップ、または一定時間以上空いた場合は履歴をリセットして1回目として記録
    if (this._lastTapTime === null || timestampMs - this._lastTapTime >= this.resetTimeoutMs) {
      this.reset();
      this._lastTapTime = timestampMs;
      return null;
    }

    const intervalMs = timestampMs - this._lastTapTime;

    // 時刻の逆行や、指定された最小間隔未満の極端な連打（チャタリング）は無視する
    if (intervalMs <= 0 || intervalMs < this.minIntervalMs) {
      return this._estimateBpm();
    }

    this._lastTapTime = timestampMs;
    this._intervals.push(intervalMs);

    // 直近 maxIntervals 個のみ保持して追従性を保つ
    if (this._intervals.length > this.maxIntervals) {
      this._intervals.shift();
    }

    return this._estimateBpm();
  }

  /**
   * 記録しているタップ時刻および間隔履歴をリセットする。
   */
  reset() {
    this._lastTapTime = null;
    this._intervals = [];
  }

  /**
   * 現在の間隔履歴の平均から BPM を算出する。
   * 履歴が空の場合は null を返す。
   *
   * @returns {number|null}
   */
  _estimateBpm() {
    if (this._intervals.length === 0) {
      return null;
    }

    const sum = this._intervals.reduce((acc, interval) => acc + interval, 0);
    const avgIntervalMs = sum / this._intervals.length;
    return clampBpm(60000 / avgIntervalMs);
  }
}
