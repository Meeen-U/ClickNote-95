/**
 * ClickNote 95 タップテンポ推定ロジック
 *
 * 【仕組み（移動平均によるタップテンポ推定）】
 * 1. 移動平均による手ブレ吸収と追従性の両立:
 *    人間のタップには1回ごとに数ms〜数十msの揺らぎ（手ブレ）が生じるため、
 *    直近1回だけの間隔で計算すると BPM が大きく上下に暴れてしまう。
 *    そこで直近 N 回（デフォルト8回）のタップ間隔の移動平均を用いることで、
 *    揺らぎをならしつつ、途中でタップする速さを変えた場合も新しいテンポへ自然に追従させる。
 *
 * 2. タイムアウトによる自動リセット:
 *    演奏の合間や別曲のテンポを取り直す際に、前回の古いタップ履歴が残っていると
 *    平均値が引っ張られてしまう。一定時間（デフォルト3500ms）以上間隔が空いた場合は
 *    「新しい計測の開始」とみなして履歴を自動でリセットする。
 *
 * 3. チャタリング防止と範囲クランプの役割分担:
 *    マウスやキーボードの物理スイッチによる意図しない二重入力（チャタリング）は
 *    minIntervalMs 未満の極端に短い間隔として無視し、直前の有効なタップ時刻を保持する。
 *    一方、有効なタップとして計測されたテンポがメトロノームの許容範囲（20〜300 BPM）を
 *    超える場合は、clampBpm() で境界値に丸めて安全な値に収める。
 */

import { clampBpm, MIN_BPM, MAX_BPM } from './metronome-engine.js';

// 最小テンポ（MIN_BPM = 20）の1拍間隔は 60000 / 20 = 3000ms。
// 20 BPM のゆっくりしたタップでも途中でタイムアウトしないよう、3000ms に余裕（500ms）を加えた 3500ms とする。
const DEFAULT_RESET_TIMEOUT_MS = Math.round(60000 / MIN_BPM) + 500; // 3500ms

// 揺らぎの抑制とテンポ変更への追従性のバランスを取るため、2小節分（4/4拍子×2）に相当する8区間を保持する。
const DEFAULT_MAX_INTERVALS = 8;

// 最大テンポ（MAX_BPM = 300）の1拍間隔は 60000 / 300 = 200ms。
// 100ms 未満は物理スイッチのチャタリングや誤連打とみなして無視し、
// 100〜199ms（301〜600 BPM 相当）の高速タップは有効な入力として受け入れたうえで 300 BPM にクランプする。
const DEFAULT_MIN_INTERVAL_MS = 100;

export class TapTempoEstimator {
  /**
   * @param {object} [options]
   * @param {number} [options.resetTimeoutMs=3500] 前回タップからの経過時間がこの値以上なら履歴をリセットする（ミリ秒）
   * @param {number} [options.maxIntervals=8] 移動平均の算出に保持する直近のタップ間隔数
   * @param {number} [options.minIntervalMs=100] チャタリング防止のため無視する最小タップ間隔（ミリ秒）
   */
  constructor(options = {}) {
    this.resetTimeoutMs = options.resetTimeoutMs ?? DEFAULT_RESET_TIMEOUT_MS;
    // 平均計算の分母が 0 にならないよう最低 1 区間は保持する
    this.maxIntervals = Math.max(1, Math.floor(options.maxIntervals ?? DEFAULT_MAX_INTERVALS));
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);

    /** @type {number|null} 最後に有効とみなされたタップの発生時刻（ミリ秒） */
    this._lastTapTime = null;
    /** @type {number[]} 直近の有効なタップ間隔（ミリ秒）の履歴キュー */
    this._intervals = [];
  }

  /**
   * タップを記録し、移動平均から推定された BPM（MIN_BPM〜MAX_BPM の整数）を返す。
   * 初回タップやタイムアウトによるリセット直後は間隔を算出できないため null を返す。
   *
   * @param {number} [timestampMs=performance.now()] タップ発生時刻（ミリ秒）
   * @returns {number|null}
   */
  tap(timestampMs = performance.now()) {
    // NaN や Infinity などの不正値で内部状態が壊れないよう早期リターンする
    if (!Number.isFinite(timestampMs)) {
      return null;
    }

    // 初回タップ、またはタイムアウト以上の時間が経過した場合は新しいテンポ計測の1回目として記録する
    if (this._lastTapTime === null || timestampMs - this._lastTapTime >= this.resetTimeoutMs) {
      this.reset();
      this._lastTapTime = timestampMs;
      return null;
    }

    const intervalMs = timestampMs - this._lastTapTime;

    // 時刻の逆行（負または0の間隔）やチャタリング（minIntervalMs 未満）は履歴を汚さないよう無視する。
    // 直前の有効な _lastTapTime は維持したまま、現在の推定 BPM（未算出なら null）を返す。
    if (intervalMs <= 0 || intervalMs < this.minIntervalMs) {
      return this._estimateBpm();
    }

    this._lastTapTime = timestampMs;
    this._intervals.push(intervalMs);

    // 上限を超えた古い間隔を先頭から破棄し、最新のテンポへの追従性を保つ
    if (this._intervals.length > this.maxIntervals) {
      this._intervals.shift();
    }

    return this._estimateBpm();
  }

  /**
   * 記録しているタップ時刻および間隔履歴をすべて初期状態に戻す。
   */
  reset() {
    this._lastTapTime = null;
    this._intervals = [];
  }

  /**
   * 現在の間隔履歴の算術平均から BPM を算出し、許容範囲（MIN_BPM〜MAX_BPM）に丸めて返す。
   * 間隔履歴がまだ1件もない場合は null を返す。
   *
   * @returns {number|null}
   */
  _estimateBpm() {
    if (this._intervals.length === 0) {
      return null;
    }

    let totalMs = 0;
    for (const interval of this._intervals) {
      totalMs += interval;
    }

    const avgIntervalMs = totalMs / this._intervals.length;
    const rawBpm = 60000 / avgIntervalMs;

    // 算出値を MIN_BPM〜MAX_BPM の整数に丸める（万一 null が返る場合は範囲内にフォールバック）
    return clampBpm(rawBpm) ?? Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(rawBpm)));
  }
}
