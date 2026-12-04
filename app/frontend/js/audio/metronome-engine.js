/**
 * ClickNote 95 メトロノーム音声エンジン
 * Web Audio API の先読みスケジューリング（Lookahead Scheduling）により、
 * メインスレッドのタイマー揺らぎに左右されない正確なクリック再生を行う。
 */

export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const DEFAULT_BPM = 120;

const SCHEDULE_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;
const START_OFFSET_SEC = 0.03;

const ACCENT_FREQ_HZ = 1200;
const NORMAL_FREQ_HZ = 800;
const CLICK_ATTACK_SEC = 0.002;
const CLICK_RELEASE_SEC = 0.038;

export function clampBpm(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return null;
  }
  const rounded = Math.round(num);
  return Math.min(MAX_BPM, Math.max(MIN_BPM, rounded));
}

export class MetronomeEngine {
  /**
   * @param {object} [options]
   * @param {number} [options.bpm=120] 初期BPM（20〜300）
   * @param {number} [options.volume=0.8] 初期クリック音量（0.0〜1.0）
   * @param {number} [options.beatsPerBar=4] 1小節あたりの拍数
   * @param {number[]} [options.accentBeats=[1]] アクセントを付ける拍番号（1始まり）
   */
  constructor(options = {}) {
    this.audioContext = null;
    this.masterGain = null;

    this.currentBpm = clampBpm(options.bpm) ?? DEFAULT_BPM;
    this.volume = this._clampVolume(options.volume ?? 0.8);
    this.beatsPerBar = options.beatsPerBar ?? 4;
    this.accentBeats = new Set(options.accentBeats ?? [1]);

    this.lookaheadSec = LOOKAHEAD_SEC;
    this.scheduleIntervalMs = SCHEDULE_INTERVAL_MS;

    this.isPlaying = false;
    this.currentBar = 1;
    this.currentBeat = 1;

    this._nextNoteTime = 0;
    this._nextBar = 1;
    this._nextBeat = 1;
    this._timerId = null;
    this._activeNodes = new Set();
    this._scheduledBeats = [];
  }

  /**
   * クリック再生を開始する（カウントインなし・即1小節目1拍目から開始）
   * @returns {Promise<void>}
   */
  async start() {
    if (this.isPlaying) {
      return;
    }

    this._ensureAudioContext();
    this.isPlaying = true;

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    // resume 待ちの間に stop() された場合は中断する
    if (!this.isPlaying) {
      return;
    }

    this.currentBar = 1;
    this.currentBeat = 1;
    this._nextBar = 1;
    this._nextBeat = 1;
    this._scheduledBeats = [];
    this._nextNoteTime = this.audioContext.currentTime + START_OFFSET_SEC;

    this._schedulerTick();
    this._timerId = window.setInterval(() => {
      this._schedulerTick();
    }, this.scheduleIntervalMs);
  }

  /**
   * クリック再生を停止し、予約済みの未発音クリックも即座にキャンセルする
   */
  stop() {
    this.isPlaying = false;

    if (this._timerId !== null) {
      window.clearInterval(this._timerId);
      this._timerId = null;
    }

    for (const entry of this._activeNodes) {
      try {
        entry.gainNode.gain.cancelScheduledValues(0);
        entry.gainNode.gain.value = 0;
        entry.osc.stop();
      } catch {
        // 既に停止済みのノードは無視する
      }
    }
    this._activeNodes.clear();
    this._scheduledBeats = [];

    this.currentBar = 1;
    this.currentBeat = 1;
  }

  /**
   * BPMを設定する（再生中の場合は次の予約拍から反映）
   * @param {number} bpm
   * @returns {number} 反映後のBPM
   */
  setBpm(bpm) {
    const validBpm = clampBpm(bpm);
    if (validBpm !== null) {
      this.currentBpm = validBpm;
    }
    return this.currentBpm;
  }

  getBpm() {
    return this.currentBpm;
  }

  /**
   * クリック音量を設定する（0.0〜1.0）
   * @param {number} volume
   * @returns {number} 反映後の音量
   */
  setVolume(volume) {
    this.volume = this._clampVolume(volume);
    if (this.masterGain && this.audioContext) {
      this.masterGain.gain.setValueAtTime(this.volume, this.audioContext.currentTime);
    }
    return this.volume;
  }

  getVolume() {
    return this.volume;
  }

  /**
   * 指定拍番号（1始まり）がアクセント拍かどうかを返す
   * @param {number} beat
   * @returns {boolean}
   */
  isAccentBeat(beat) {
    return this.accentBeats.has(beat);
  }

  /**
   * 指定した AudioContext 時刻に1発のクリック音を予約する
   * @param {number} time 発音時刻（AudioContext.currentTime 基準・秒）
   * @param {boolean} isAccent アクセント拍かどうか
   */
  scheduleClick(time, isAccent) {
    if (!this.audioContext || !this.masterGain) {
      return;
    }

    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? ACCENT_FREQ_HZ : NORMAL_FREQ_HZ, time);

    const peakGain = isAccent ? 1.0 : 0.68;
    const attackEnd = time + CLICK_ATTACK_SEC;
    const stopTime = attackEnd + CLICK_RELEASE_SEC;

    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.linearRampToValueAtTime(peakGain, attackEnd);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.masterGain);

    const entry = { osc, gainNode };
    this._activeNodes.add(entry);
    osc.onended = () => {
      osc.disconnect();
      gainNode.disconnect();
      this._activeNodes.delete(entry);
    };

    osc.start(time);
    osc.stop(stopTime + 0.002);
  }

  /**
   * 現在時刻に達した予約済み拍イベントを取り出す（UI同期描画用）
   * @returns {Array<{bar: number, beat: number, isAccent: boolean, time: number}>}
   */
  consumeDueBeats() {
    if (!this.isPlaying || !this.audioContext || this._scheduledBeats.length === 0) {
      return [];
    }

    const now = this.audioContext.currentTime;
    const due = [];

    while (this._scheduledBeats.length > 0 && this._scheduledBeats[0].time <= now) {
      const ev = this._scheduledBeats.shift();
      this.currentBar = ev.bar;
      this.currentBeat = ev.beat;
      due.push(ev);
    }

    return due;
  }

  _schedulerTick() {
    if (!this.isPlaying || !this.audioContext) {
      return;
    }

    const horizon = this.audioContext.currentTime + this.lookaheadSec;

    // タブがバックグラウンド等で大きく遅延した場合、過去分の連打を防ぎ現在時刻へ追従させる
    if (this._nextNoteTime < this.audioContext.currentTime - this.lookaheadSec) {
      this._nextNoteTime = this.audioContext.currentTime + 0.005;
    }

    while (this._nextNoteTime < horizon) {
      const bar = this._nextBar;
      const beat = this._nextBeat;
      const isAccent = this.isAccentBeat(beat);
      const time = this._nextNoteTime;

      this.scheduleClick(time, isAccent);
      this._scheduledBeats.push({ bar, beat, isAccent, time });

      const secondsPerBeat = 60.0 / this.currentBpm;
      this._nextNoteTime += secondsPerBeat;

      this._nextBeat += 1;
      if (this._nextBeat > this.beatsPerBar) {
        this._nextBeat = 1;
        this._nextBar += 1;
      }
    }
  }

  _ensureAudioContext() {
    if (!this.audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioContext = new AudioCtx();
      this.masterGain = this.audioContext.createGain();
      this.masterGain.gain.setValueAtTime(this.volume, this.audioContext.currentTime);
      this.masterGain.connect(this.audioContext.destination);
    }
  }

  _clampVolume(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return 0.8;
    }
    return Math.min(1, Math.max(0, num));
  }
}
