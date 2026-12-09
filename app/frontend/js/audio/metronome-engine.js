/**
 * ClickNote 95 メトロノーム音声エンジン
 *
 * 【仕組み（Lookahead Scheduling）】
 * JavaScript の setInterval 単体では画面描画などの負荷で数ms〜数十msの揺らぎが生じる。
 * そのため、短い周期（25ms）のタイマーで「少し先（100ms先まで）」の拍を調べ、
 * 実際の音出し時刻は高精度なハードウェア時計（AudioContext.currentTime）へ予約する。
 */

// BPM の設定可能範囲と初期値
export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const DEFAULT_BPM = 120;

// 先読みスケジューラーの動作定数
const SCHEDULE_INTERVAL_MS = 25; // スケジューラーを回す間隔（ミリ秒）
const LOOKAHEAD_SEC = 0.1;       // 何秒先までのクリックを予約するか（0.1秒＝100ms）
const START_OFFSET_SEC = 0.03;   // 再生開始直後の1拍目が過去時刻にならないための安全マージン（秒）

// クリック合成音の音色定数（ベースの低音帯域と被らない中高域に設定）
const ACCENT_FREQ_HZ = 1200;     // アクセント拍（1拍目など）の周波数
const NORMAL_FREQ_HZ = 800;      // 通常拍の周波数
const CLICK_ATTACK_SEC = 0.002;  // 立ち上がり時間（プチッというノイズを防ぐ2msのアタック）
const CLICK_RELEASE_SEC = 0.038; // 減衰時間（歯切れよく消える38msのリリース）

/**
 * 入力されたBPM値を検証し、整数に丸めたうえで許容範囲（20〜300）に収める。
 * 数値として解釈できない場合は null を返す。
 *
 * @param {number|string} value
 * @returns {number|null}
 */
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
    // Web Audio API のコンテキストと全体音量ノード（初回再生時に生成）
    this.audioContext = null;
    this.masterGain = null;

    // 演奏設定パラメータ
    this.currentBpm = clampBpm(options.bpm) ?? DEFAULT_BPM;
    this.volume = this._clampVolume(options.volume ?? 0.8);
    this.beatsPerBar = options.beatsPerBar ?? 4;
    this.accentBeats = new Set(options.accentBeats ?? [1]);

    // スケジューリング設定
    this.lookaheadSec = LOOKAHEAD_SEC;
    this.scheduleIntervalMs = SCHEDULE_INTERVAL_MS;

    // 外部から参照される現在の再生状態・位置（発音時刻に達した時点で更新）
    this.isPlaying = false;
    this.currentBar = 1;
    this.currentBeat = 1;

    // スケジューラー内部の次回予約用ポインタと管理キュー
    this._nextNoteTime = 0;      // 次に予約する拍の発音予定時刻（AudioContext秒）
    this._nextBar = 1;           // 次に予約する小節番号
    this._nextBeat = 1;          // 次に予約する拍番号
    this._timerId = null;        // setInterval のタイマーID
    this._activeNodes = new Set(); // 停止時に即キャンセルできるよう保持する発音中／予約済みノード
    this._scheduledBeats = [];   // 画面の拍インジケーター同期用の予約済み拍キュー
  }

  /**
   * クリック再生を開始する（カウントインなし・即1小節目1拍目から開始）
   * @returns {Promise<void>}
   */
  async start() {
    if (this.isPlaying) {
      return;
    }

    // ブラウザの自動再生ポリシー対策として、ユーザー操作を起点に AudioContext を準備・再開する
    this._ensureAudioContext();
    this.isPlaying = true;

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    // resume() の完了待ち中に stop() が呼ばれていた場合は再生を開始しない
    if (!this.isPlaying) {
      return;
    }

    // 小節・拍カウンタを1小節目1拍目に初期化し、初回クリック時刻を設定する
    this.currentBar = 1;
    this.currentBeat = 1;
    this._nextBar = 1;
    this._nextBeat = 1;
    this._scheduledBeats = [];
    this._nextNoteTime = this.audioContext.currentTime + START_OFFSET_SEC;

    // 最初の先読み予約を即実行し、以降は一定間隔で先読みを続ける
    this._schedulerTick();
    this._timerId = window.setInterval(() => {
      this._schedulerTick();
    }, this.scheduleIntervalMs);
  }

  /**
   * クリック再生を停止し、先読み予約済みの未発音クリックも即座にキャンセルする
   */
  stop() {
    this.isPlaying = false;

    if (this._timerId !== null) {
      window.clearInterval(this._timerId);
      this._timerId = null;
    }

    // 100ms先までに予約済みの音が停止後に遅れて鳴らないよう、全ノードを無音化・停止する
    for (const entry of this._activeNodes) {
      try {
        entry.gainNode.gain.cancelScheduledValues(0);
        entry.gainNode.gain.value = 0;
        entry.osc.stop();
      } catch {
        // 既に発音終了しているノードの例外は無視する
      }
    }
    this._activeNodes.clear();
    this._scheduledBeats = [];

    // 表示・次回再生向けに1小節目1拍目へ戻す
    this.currentBar = 1;
    this.currentBeat = 1;
  }

  /**
   * BPMを設定する（再生中の場合は次の予約拍から新しいテンポ間隔が反映される）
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

  /**
   * 現在設定されているBPMを返す
   * @returns {number}
   */
  getBpm() {
    return this.currentBpm;
  }

  /**
   * クリック音量を設定する（0.0〜1.0）。再生中でもマスターゲインに即時反映される。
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

  /**
   * 現在のクリック音量（0.0〜1.0）を返す
   * @returns {number}
   */
  getVolume() {
    return this.volume;
  }

  /**
   * 指定拍番号（1始まり）がアクセント拍かどうかを判定する
   * @param {number} beat
   * @returns {boolean}
   */
  isAccentBeat(beat) {
    return this.accentBeats.has(beat);
  }

  /**
   * 指定した AudioContext 時刻に1発のクリック音を合成・予約する
   * @param {number} time 発音時刻（AudioContext.currentTime 基準・秒）
   * @param {boolean} isAccent アクセント拍かどうか
   */
  scheduleClick(time, isAccent) {
    if (!this.audioContext || !this.masterGain) {
      return;
    }

    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    // 三角波（triangle）で倍音を少し持たせ、ベース音の中でも聴き取りやすいクリック音にする
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? ACCENT_FREQ_HZ : NORMAL_FREQ_HZ, time);

    // アクセント拍は音量を大きく、通常拍はやや抑えて拍の頭を分かりやすくする
    const peakGain = isAccent ? 1.0 : 0.68;
    const attackEnd = time + CLICK_ATTACK_SEC;
    const stopTime = attackEnd + CLICK_RELEASE_SEC;

    // exponentialRampToValueAtTime は 0 を扱えないため、極小値（0.0001）を起点・終点にする
    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.linearRampToValueAtTime(peakGain, attackEnd);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.masterGain);

    // 発音完了後にノード接続を解放してメモリリークを防ぐ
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
   * 現在時刻（AudioContext.currentTime）に到達した予約済み拍イベントを取り出す。
   * UI側が requestAnimationFrame 等で呼び出し、音とズレない拍表示を行うために使う。
   *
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

  /**
   * 先読み範囲（現在時刻＋100ms）に入る拍をすべて Web Audio へ予約し、次の拍へポインタを進める
   */
  _schedulerTick() {
    if (!this.isPlaying || !this.audioContext) {
      return;
    }

    const horizon = this.audioContext.currentTime + this.lookaheadSec;

    // バックグラウンド遷移などでタイマーが大きく遅延した際、過去の拍が一気に連打されるのを防ぐ
    if (this._nextNoteTime < this.audioContext.currentTime - this.lookaheadSec) {
      this._nextNoteTime = this.audioContext.currentTime + 0.005;
    }

    while (this._nextNoteTime < horizon) {
      const bar = this._nextBar;
      const beat = this._nextBeat;
      const isAccent = this.isAccentBeat(beat);
      const time = this._nextNoteTime;

      // 音声の予約と、画面同期用キューへの記録を行う
      this.scheduleClick(time, isAccent);
      this._scheduledBeats.push({ bar, beat, isAccent, time });

      // 現在のBPMから1拍あたりの秒数（60 / BPM）を計算し、次の拍の予定時刻を進める
      const secondsPerBeat = 60.0 / this.currentBpm;
      this._nextNoteTime += secondsPerBeat;

      // 拍番号を進め、小節末に達したら次の小節の1拍目へ折り返す
      this._nextBeat += 1;
      if (this._nextBeat > this.beatsPerBar) {
        this._nextBeat = 1;
        this._nextBar += 1;
      }
    }
  }

  /**
   * AudioContext とマスター音量ノードが未作成であれば生成・接続する
   */
  _ensureAudioContext() {
    if (!this.audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioContext = new AudioCtx();
      this.masterGain = this.audioContext.createGain();
      this.masterGain.gain.setValueAtTime(this.volume, this.audioContext.currentTime);
      this.masterGain.connect(this.audioContext.destination);
    }
  }

  /**
   * 音量値を 0.0〜1.0 の範囲に収める（不正値の場合は初期値 0.8 とする）
   * @param {number} value
   * @returns {number}
   */
  _clampVolume(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return 0.8;
    }
    return Math.min(1, Math.max(0, num));
  }
}
