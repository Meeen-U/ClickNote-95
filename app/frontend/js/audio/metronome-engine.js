/**
 * ClickNote 95 メトロノーム音声エンジン
 *
 * 【仕組み（Lookahead Scheduling）】
 * JavaScript の setInterval 単体では画面描画などの負荷で数ms〜数十msの揺らぎが生じる。
 * そのため、短い周期（25ms）のタイマーで「少し先（100ms先まで）」の拍を調べ、
 * 実際の音出し時刻は高精度なハードウェア時計（AudioContext.currentTime）へ予約する。
 *
 * 【拍子・テンポ基準・細分・スウィングの設計】
 * 1. テンポ基準（4分音符＝BPM基準）:
 *    メトロノームの BPM は常に「1分間の4分音符の数」を表す。
 *    - 4分音符基準の拍子（2/4, 3/4, 4/4, 5/4）: 1カウント = 60 / BPM 秒
 *    - 8分音符基準の拍子（6/8, 7/8）: 1カウント（8分音符）= (60 / BPM) * 0.5 秒（倍速）
 *
 * 2. 音価基準の細分（Subdivision）とスウィング（Swing 0〜100%）:
 *    スウィング比率 r = 0.5 + (swing / 100) * (2/3 - 0.5) を用いて、
 *    0% で 50:50（イーブン）、100% で 66.7:33.3（3連シャッフル）に裏拍を後ろへずらす。
 *    6/8 や 7/8 は基本カウント自体が8分音符のため、4分音符細分は選択不可とし8分に正規化する。
 *
 * 3. 3段階のクリック音色とUI同期の分離:
 *    アクセント拍頭（1200Hz / 1.0）、通常拍頭（800Hz / 0.68）、細分ウラ音（600Hz / 0.34）
 *    を明確に聴き分けられるようにし、拍インジケーター同期キューには拍頭のみを記録する。
 *
 * 4. テンポトレーナー（段階的昇速・完走自動停止）との連動:
 *    先読みスケジューラが小節頭（beat === 1）を予約するタイミングで TempoTrainer を評価し、
 *    音声予約用の先読み BPM（_scheduledBpm）を更新するとともに、UI 表示用の currentBpm や
 *    進行ステージ情報は実際の発音時刻に達した時点（_scheduledBarEvents）で同期させる。
 *
 * 5. 消音小節（鳴らす小節と無音小節の周期切り替え）との連動:
 *    先読みスケジューラで各拍のクリックを予約する直前に MuteBarsController.evaluateBar(bar) を評価し、
 *    無音小節（isMuted === true）では拍頭・細分ウラ音ともクリック音声を予約しない一方、
 *    _scheduledBeats への拍頭登録と拍・小節進行は維持して復帰拍までのタイム軸と画面同期を保つ。
 */

import { DrumEngine } from './drum-engine.js';
import {
  getDefaultPatternForTimeSignature,
  isPatternCompatibleWithTimeSignature,
} from './drum-patterns.js';
import { MuteBarsController } from './mute-bars.js';
import { TempoTrainer } from './tempo-trainer.js';

// BPM の設定可能範囲と初期値
export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const DEFAULT_BPM = 120;

// 対応拍子の定義（beatsPerBar: 1小節のカウント数, beatUnit: 分母の音価, defaultAccents: 初期アクセント拍）
export const TIME_SIGNATURES = Object.freeze({
  '2/4': Object.freeze({ beatsPerBar: 2, beatUnit: 4, defaultAccents: Object.freeze([1]) }),
  '3/4': Object.freeze({ beatsPerBar: 3, beatUnit: 4, defaultAccents: Object.freeze([1]) }),
  '4/4': Object.freeze({ beatsPerBar: 4, beatUnit: 4, defaultAccents: Object.freeze([1]) }),
  '5/4': Object.freeze({ beatsPerBar: 5, beatUnit: 4, defaultAccents: Object.freeze([1]) }),
  '6/8': Object.freeze({ beatsPerBar: 6, beatUnit: 8, defaultAccents: Object.freeze([1, 4]) }),
  '7/8': Object.freeze({ beatsPerBar: 7, beatUnit: 8, defaultAccents: Object.freeze([1]) }),
});

export const DEFAULT_TIME_SIGNATURE = '4/4';
export const DEFAULT_SUBDIVISION = 'quarter';

// スウィング率（%）の設定可能範囲と初期値
export const MIN_SWING = 0;
export const MAX_SWING = 100;
export const DEFAULT_SWING = 0;

// クリック音種別の定義と初期値（Sprint 5 確定仕様）
export const CLICK_SOUNDS = Object.freeze(['electronic', 'woodblock', 'hihat']);
export const DEFAULT_CLICK_SOUND = 'electronic';

// カウントイン小節数の許可値と初期値（Sprint 5 確定仕様）
export const VALID_COUNT_IN_BARS = Object.freeze([0, 1, 2, 4]);
export const DEFAULT_COUNT_IN_BARS = 0;

// 有効な細分モード一覧
const VALID_SUBDIVISIONS = new Set(['quarter', 'eighth', 'sixteenth', 'triplet']);

// 先読みスケジューラーの動作定数
const SCHEDULE_INTERVAL_MS = 25; // スケジューラーを回す間隔（ミリ秒）
const LOOKAHEAD_SEC = 0.1;       // 何秒先までのクリックを予約するか（0.1秒＝100ms）
const START_OFFSET_SEC = 0.03;   // 再生開始直後の1拍目が過去時刻にならないための安全マージン（秒）

// クリック合成音の音色定数（electronic: ベースの低音帯域と被らない中高域）
const ACCENT_FREQ_HZ = 1200;       // アクセント拍頭の周波数
const NORMAL_FREQ_HZ = 800;        // 通常拍頭の周波数
const SUBDIVISION_FREQ_HZ = 600;   // 細分ウラ音の周波数（拍頭より低く控えめにする）
const ACCENT_PEAK_GAIN = 1.0;      // アクセント拍頭のピーク音量
const NORMAL_PEAK_GAIN = 0.68;     // 通常拍頭のピーク音量
const SUBDIVISION_PEAK_GAIN = 0.34; // 細分ウラ音のピーク音量
const CLICK_ATTACK_SEC = 0.002;    // 立ち上がり時間（プチッというノイズを防ぐ2msのアタック）
const CLICK_RELEASE_SEC = 0.038;   // 減衰時間（歯切れよく消える38msのリリース）

// ウッドブロック風クリック音のパラメータ（短いピッチ減衰を持つ共鳴打音）
const WOODBLOCK_PARAMS = Object.freeze({
  accent: Object.freeze({ startFreqHz: 1050, endFreqHz: 780, peakGain: 1.0, releaseSec: 0.052 }),
  normal: Object.freeze({ startFreqHz: 760, endFreqHz: 560, peakGain: 0.72, releaseSec: 0.045 }),
  subdivision: Object.freeze({ startFreqHz: 580, endFreqHz: 440, peakGain: 0.38, releaseSec: 0.035 }),
});
const WOODBLOCK_ATTACK_SEC = 0.0015;
const WOODBLOCK_PITCH_DECAY_SEC = 0.024;

// ハイハット風クリック音のパラメータ（ホワイトノイズ＋ハイパスフィルタによる短い打音）
const HIHAT_PARAMS = Object.freeze({
  accent: Object.freeze({ cutoffHz: 7500, peakGain: 0.95, releaseSec: 0.055, fallbackFreqHz: 4200 }),
  normal: Object.freeze({ cutoffHz: 8500, peakGain: 0.62, releaseSec: 0.035, fallbackFreqHz: 3600 }),
  subdivision: Object.freeze({ cutoffHz: 9500, peakGain: 0.32, releaseSec: 0.022, fallbackFreqHz: 3000 }),
});
const HIHAT_ATTACK_SEC = 0.0015;
const HIHAT_NOISE_BUFFER_SEC = 0.08;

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

/**
 * 入力されたスウィング率（%）を検証し、整数に丸めたうえで許容範囲（0〜100）に収める。
 * 数値として解釈できない場合は null を返す。
 *
 * @param {number|string} value
 * @returns {number|null}
 */
export function clampSwing(value) {
  if (value === null || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return null;
  }
  const rounded = Math.round(num);
  return Math.min(MAX_SWING, Math.max(MIN_SWING, rounded));
}

/**
 * クリック音種別を検証し、未対応の値であればデフォルト（'electronic'）へ正規化する。
 *
 * @param {unknown} value
 * @returns {'electronic'|'woodblock'|'hihat'}
 */
export function normalizeClickSound(value) {
  if (typeof value === 'string' && CLICK_SOUNDS.includes(value)) {
    return value;
  }
  return DEFAULT_CLICK_SOUND;
}

/**
 * カウントイン小節数を検証し、許可値（0 | 1 | 2 | 4）以外であればデフォルト（0）へ正規化する。
 *
 * @param {unknown} value
 * @returns {0|1|2|4}
 */
export function normalizeCountInBars(value) {
  if (value === null || value === '' || typeof value === 'boolean') {
    return DEFAULT_COUNT_IN_BARS;
  }
  const num = Number(value);
  if (Number.isInteger(num) && VALID_COUNT_IN_BARS.includes(num)) {
    return num;
  }
  return DEFAULT_COUNT_IN_BARS;
}

/**
 * 指定された拍子文字列に対応する設定オブジェクトを返す。
 * 未定義の拍子が渡された場合はデフォルト（4/4）の設定を返す。
 *
 * @param {string} timeSig
 * @returns {{beatsPerBar: number, beatUnit: number, defaultAccents: readonly number[]}}
 */
export function getTimeSignatureConfig(timeSig) {
  if (typeof timeSig === 'string' && Object.hasOwn(TIME_SIGNATURES, timeSig)) {
    return TIME_SIGNATURES[timeSig];
  }
  return TIME_SIGNATURES[DEFAULT_TIME_SIGNATURE];
}

/**
 * 指定された拍子において、その細分モードが選択可能かどうかを判定する。
 * 8分音符基準（6/8, 7/8）では1カウントが8分音符のため、4分音符（'quarter'）は選択不可とする。
 *
 * @param {string} timeSig
 * @param {string} subdivision
 * @returns {boolean}
 */
export function isSubdivisionAllowed(timeSig, subdivision) {
  if (!VALID_SUBDIVISIONS.has(subdivision)) {
    return false;
  }
  const config = getTimeSignatureConfig(timeSig);
  if (config.beatUnit === 8 && subdivision === 'quarter') {
    return false;
  }
  return true;
}

/**
 * 指定された拍子で有効な細分モードに正規化する。
 * 6/8 や 7/8 に 'quarter' が指定された場合は 'eighth' へフォールバックする。
 *
 * @param {string} timeSig
 * @param {string} subdivision
 * @returns {string}
 */
export function normalizeSubdivisionForTimeSignature(timeSig, subdivision) {
  if (isSubdivisionAllowed(timeSig, subdivision)) {
    return subdivision;
  }
  const config = getTimeSignatureConfig(timeSig);
  return config.beatUnit === 8 ? 'eighth' : DEFAULT_SUBDIVISION;
}

/**
 * 指定された拍子・細分の組み合わせでスウィングが適用されるかを判定する。
 * 均等2分割（4分拍子の8分・16分、8分拍子の16分）のみスウィング対象とする。
 *
 * @param {string} timeSig
 * @param {string} subdivision
 * @returns {boolean}
 */
export function isSwingApplicable(timeSig, subdivision) {
  const config = getTimeSignatureConfig(timeSig);
  const normalized = normalizeSubdivisionForTimeSignature(timeSig, subdivision);

  if (config.beatUnit === 4) {
    return normalized === 'eighth' || normalized === 'sixteenth';
  }
  // beatUnit === 8 の場合は8分カウントを2分割する 'sixteenth' のみスウィング対象
  return normalized === 'sixteenth';
}

/**
 * 1カウント（1拍）内における細分クリックの相対オフセット配列（0.0〜1.0未満）を算出する。
 *
 * @param {string} timeSig
 * @param {string} subdivision
 * @param {number} [swingPercent=0]
 * @returns {number[]}
 */
export function computeSubdivisionOffsets(timeSig, subdivision, swingPercent = DEFAULT_SWING) {
  const config = getTimeSignatureConfig(timeSig);
  const normalized = normalizeSubdivisionForTimeSignature(timeSig, subdivision);
  const swing = clampSwing(swingPercent) ?? DEFAULT_SWING;

  // スウィング比率: 0% で 0.5（50:50 イーブン）、100% で 2/3（≒66.7:33.3 3連シャッフル）
  const r = 0.5 + (swing / 100) * (2 / 3 - 0.5);

  if (config.beatUnit === 8) {
    switch (normalized) {
      case 'sixteenth':
        return [0, r];
      case 'triplet':
        return [0, 1 / 3, 2 / 3];
      case 'eighth':
      default:
        return [0];
    }
  }

  // beatUnit === 4 の場合
  switch (normalized) {
    case 'eighth':
      return [0, r];
    case 'sixteenth':
      // 8分音符ペアごとの裏拍（2発目・4発目）に同じスウィング比率を適用する
      return [0, 0.5 * r, 0.5, 0.5 + 0.5 * r];
    case 'triplet':
      return [0, 1 / 3, 2 / 3];
    case 'quarter':
    default:
      return [0];
  }
}

export class MetronomeEngine {
  /**
   * @param {object} [options]
   * @param {number} [options.bpm=120] 初期BPM（20〜300）
   * @param {number} [options.volume=0.8] 初期クリック音量（0.0〜1.0）
   * @param {string} [options.clickSound='electronic'] クリック音種別（'electronic' | 'woodblock' | 'hihat'）
   * @param {number} [options.countInBars=0] カウントイン小節数（0 | 1 | 2 | 4）
   * @param {string} [options.timeSignature='4/4'] 初期拍子（'2/4' | '3/4' | '4/4' | '5/4' | '6/8' | '7/8'）
   * @param {number} [options.beatsPerBar] 後方互換用（timeSignature 未指定時のみ参照）
   * @param {number[]} [options.accentBeats] アクセントを付ける拍番号（1始まり、空配列で全拍OFF）
   * @param {string} [options.subdivision='quarter'] 細分モード（'quarter' | 'eighth' | 'sixteenth' | 'triplet'）
   * @param {number} [options.swing=0] スウィング率（0〜100）
   * @param {object} [options.tempoTrainer] テンポトレーナー初期設定
   * @param {object} [options.muteBars] 消音小節初期設定
   */
  constructor(options = {}) {
    // Web Audio API のコンテキストと全体音量ノード（初回再生時に生成）
    this.audioContext = null;
    this.masterGain = null;
    this._noiseBuffer = null;
    this._noiseBufferContext = null;

    // 拍子設定の初期化（後方互換のため timeSignature 未指定かつ beatsPerBar 指定時も維持する）
    const hasValidTimeSig = typeof options.timeSignature === 'string'
      && Object.hasOwn(TIME_SIGNATURES, options.timeSignature);

    if (hasValidTimeSig) {
      this.timeSignature = options.timeSignature;
      const config = getTimeSignatureConfig(this.timeSignature);
      this.beatsPerBar = config.beatsPerBar;
      this.beatUnit = config.beatUnit;
    } else if (Number.isInteger(options.beatsPerBar) && options.beatsPerBar >= 1) {
      const matchedEntry = Object.entries(TIME_SIGNATURES)
        .find(([, cfg]) => cfg.beatUnit === 4 && cfg.beatsPerBar === options.beatsPerBar);
      this.timeSignature = matchedEntry ? matchedEntry[0] : DEFAULT_TIME_SIGNATURE;
      this.beatsPerBar = options.beatsPerBar;
      this.beatUnit = 4;
    } else {
      this.timeSignature = DEFAULT_TIME_SIGNATURE;
      const config = getTimeSignatureConfig(this.timeSignature);
      this.beatsPerBar = config.beatsPerBar;
      this.beatUnit = config.beatUnit;
    }

    // 演奏設定パラメータ
    this.currentBpm = clampBpm(options.bpm) ?? DEFAULT_BPM;
    this.volume = this._clampVolume(options.volume ?? 0.8);
    this.clickSound = normalizeClickSound(options.clickSound);
    this.countInBars = normalizeCountInBars(options.countInBars);
    this.accentBeats = new Set();
    if (Array.isArray(options.accentBeats)) {
      this.setAccentBeats(options.accentBeats);
    } else {
      const defaultConfig = getTimeSignatureConfig(this.timeSignature);
      this.setAccentBeats(defaultConfig.defaultAccents);
    }

    this.subdivision = normalizeSubdivisionForTimeSignature(
      this.timeSignature,
      options.subdivision ?? DEFAULT_SUBDIVISION
    );
    this.swing = clampSwing(options.swing) ?? DEFAULT_SWING;

    // テンポトレーナー（段階的昇速）状態管理インスタンスと同期用キュー
    this.tempoTrainer = new TempoTrainer(options.tempoTrainer);

    // 消音小節（鳴らす小節と無音小節の周期切り替え）状態管理インスタンス
    this.muteBars = new MuteBarsController(options.muteBars);

    // Web Audio API 合成ドラムエンジンインスタンス
    this.drumEngine = new DrumEngine(options.drum);
    this._isSyncingDrumTimeSignature = false;

    // スケジューリング設定
    this.lookaheadSec = LOOKAHEAD_SEC;
    this.scheduleIntervalMs = SCHEDULE_INTERVAL_MS;

    // 外部から参照される現在の再生状態・位置（発音時刻に達した時点で更新）
    this.isPlaying = false;
    this.currentBar = 1;
    this.currentBeat = 1;
    this.isInCountIn = false;
    this.currentCountInBar = null;

    // スケジューラー内部の次回予約用ポインタと管理キュー
    this._nextNoteTime = 0;      // 次に予約する拍の発音予定時刻（AudioContext秒）
    this._nextBar = 1;           // 次に予約する本演奏の小節番号
    this._nextBeat = 1;          // 次に予約する拍番号
    this._activeCountInTotalBars = 0; // 今回の再生セッションで適用するカウントイン小節数
    this._nextIsCountIn = false; // 次に予約する拍がカウントイン区間かどうか
    this._nextCountInBar = 0;    // 次に予約するカウントイン小節番号（1始まり）
    this._trainerSessionStarted = false; // テンポトレーナーが本演奏開始時刻で起動済みか
    this._timerId = null;        // setInterval のタイマーID
    this._activeNodes = new Set(); // 停止時に即キャンセルできるよう保持する発音中／予約済みノード
    this._scheduledBeats = [];   // 画面の拍インジケーター同期用の予約済み拍キュー（拍頭のみ）
    this._scheduledBpm = this.currentBpm; // 先読み予約計算で使用するBPM（トレーナー昇速時に先行更新）
    this._scheduledBarEvents = []; // 小節頭でのBPM変更・トレーナー段階情報の画面同期キュー
    this._activeTrainerStage = {
      stageBpm: this.currentBpm,
      stageStartBar: 1,
      stageStartTime: 0,
    };
    this._pendingAutoStopTime = null; // トレーナー完走時に予約された自動停止予定時刻（AudioContext秒）
  }

  /**
   * クリック再生を開始する。
   * countInBars > 0 の場合は指定小節数のカウントインを鳴らした直後に本演奏 1小節目 1拍目へ移行する。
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

    // ドラム ON 時は再生開始前に生ドラムサンプルを先読みしておく
    if (this.drumEngine.isEnabled()) {
      await this.drumEngine.preloadSamples();
      if (!this.isPlaying) {
        return;
      }
    }

    // 小節・拍・カウントインカウンタを初期化し、初回クリック時刻を設定する
    this.currentBar = 1;
    this.currentBeat = 1;
    this._nextBar = 1;
    this._nextBeat = 1;
    this._activeCountInTotalBars = this.countInBars;
    if (this._activeCountInTotalBars > 0) {
      this.isInCountIn = true;
      this.currentCountInBar = 1;
      this._nextIsCountIn = true;
      this._nextCountInBar = 1;
    } else {
      this.isInCountIn = false;
      this.currentCountInBar = null;
      this._nextIsCountIn = false;
      this._nextCountInBar = 0;
    }
    this._scheduledBeats = [];
    this._scheduledBarEvents = [];
    this._pendingAutoStopTime = null;

    const startTime = this.audioContext.currentTime + START_OFFSET_SEC;
    this._nextNoteTime = startTime;

    // 消音小節セッションを本演奏 1小節目起点で準備する（カウントイン中は評価・ミュートしない）
    this.muteBars.startSession(1);

    // テンポトレーナー有効時は開始BPMを準備する。
    // カウントインありの場合は本演奏 1小節目 1拍目の発音時刻まで昇速カウント・経過秒を進めない。
    if (this.tempoTrainer.isEnabled()) {
      if (this._activeCountInTotalBars > 0) {
        this.tempoTrainer.reset();
        const startBpm = this.tempoTrainer.getStartBpm();
        this.currentBpm = startBpm;
        this._scheduledBpm = startBpm;
        this._trainerSessionStarted = false;
        this._activeTrainerStage = {
          stageBpm: startBpm,
          stageStartBar: 1,
          stageStartTime: startTime,
        };
      } else {
        const initialBpm = this.tempoTrainer.startSession(startTime);
        this.currentBpm = initialBpm;
        this._scheduledBpm = initialBpm;
        this._trainerSessionStarted = true;
        this._activeTrainerStage = this.tempoTrainer.getStageSnapshot();
      }
    } else {
      this._scheduledBpm = this.currentBpm;
      this._trainerSessionStarted = false;
    }

    // 最初の先読み予約を即実行し、以降は一定間隔で先読みを続ける
    this._schedulerTick();
    if (!this.isPlaying) {
      return;
    }
    const timerScope = typeof window !== 'undefined' ? window : globalThis;
    this._timerId = timerScope.setInterval(() => {
      this._schedulerTick();
    }, this.scheduleIntervalMs);
  }

  /**
   * クリック再生を停止し、先読み予約済みの未発音クリックも即座にキャンセルする
   */
  stop() {
    this.isPlaying = false;
    this.isInCountIn = false;
    this.currentCountInBar = null;
    this._activeCountInTotalBars = 0;
    this._nextIsCountIn = false;
    this._nextCountInBar = 0;
    this._trainerSessionStarted = false;
    this._pendingAutoStopTime = null;
    this._scheduledBarEvents = [];

    if (this._timerId !== null) {
      const timerScope = typeof window !== 'undefined' ? window : globalThis;
      timerScope.clearInterval(this._timerId);
      this._timerId = null;
    }

    // 100ms先までに予約済みの音が停止後に遅れて鳴らないよう、全ノードを無音化・停止する
    for (const entry of this._activeNodes) {
      try {
        entry.gainNode.gain.cancelScheduledValues(0);
        entry.gainNode.gain.value = 0;
        const sourceNode = entry.source || entry.osc;
        sourceNode?.stop();
      } catch {
        // 既に発音終了しているノードの例外は無視する
      }
    }
    this._activeNodes.clear();
    this._scheduledBeats = [];

    // 予約済み・発音中のドラムノードも漏れなく即時停止・解放する
    this.drumEngine.stop();

    // 手動停止時は未完走としてトレーナーセッションを終了する（currentBpm は停止時点の値を維持）
    if (this.tempoTrainer.isEnabled()) {
      this.tempoTrainer.stopSession({ completed: false });
    }
    this.muteBars.stopSession();
    this._scheduledBpm = this.currentBpm;

    // 表示・次回再生向けに1小節目1拍目へ戻す
    this.currentBar = 1;
    this.currentBeat = 1;
  }

  /**
   * BPMを設定する（再生中の場合は次の予約拍から新しいテンポ間隔が反映される）。
   * ただしテンポトレーナー有効での再生中は進行破綻を防ぐため手動変更をロックする。
   * @param {number} bpm
   * @returns {number} 反映後のBPM
   */
  setBpm(bpm) {
    if (this.isPlaying && this.tempoTrainer.isEnabled()) {
      return this.currentBpm;
    }
    const validBpm = clampBpm(bpm);
    if (validBpm !== null) {
      this.currentBpm = validBpm;
      this._scheduledBpm = validBpm;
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
   * クリック音種別を設定する（'electronic' | 'woodblock' | 'hihat'）。
   * 不正値が渡された場合は現在値を維持する。
   *
   * @param {string} type
   * @returns {'electronic'|'woodblock'|'hihat'} 反映後のクリック音種別
   */
  setClickSound(type) {
    if (typeof type === 'string' && CLICK_SOUNDS.includes(type)) {
      this.clickSound = type;
    }
    return this.clickSound;
  }

  /**
   * 現在のクリック音種別を返す
   * @returns {'electronic'|'woodblock'|'hihat'}
   */
  getClickSound() {
    return this.clickSound;
  }

  /**
   * カウントイン小節数を設定する（0 | 1 | 2 | 4）。
   * 不正値が渡された場合は現在値を維持する。
   *
   * @param {number} bars
   * @returns {0|1|2|4} 反映後のカウントイン小節数
   */
  setCountInBars(bars) {
    if (bars !== null && bars !== '' && typeof bars !== 'boolean') {
      const num = Number(bars);
      if (Number.isInteger(num) && VALID_COUNT_IN_BARS.includes(num)) {
        this.countInBars = num;
      }
    }
    return this.countInBars;
  }

  /**
   * 現在のカウントイン小節数（0 | 1 | 2 | 4）を返す
   * @returns {0|1|2|4}
   */
  getCountInBars() {
    return this.countInBars;
  }

  /**
   * 設定ダイアログの「試し鳴らし」用に、指定クリック音（省略時は現在の設定）をアクセント拍相当で1発だけ鳴らす。
   *
   * @param {string} [soundType=this.clickSound]
   * @returns {Promise<void>}
   */
  async playPreviewClick(soundType = this.clickSound) {
    this._ensureAudioContext();
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
    const targetSound = normalizeClickSound(soundType);
    const playTime = this.audioContext.currentTime + 0.005;
    this.scheduleClick(playTime, 'accent', targetSound);
  }

  /**
   * 拍子を変更する。再生中であっても安全に次の予約拍から新拍子を適用する。
   *
   * @param {string} timeSig 拍子文字列（'2/4' | '3/4' | '4/4' | '5/4' | '6/8' | '7/8'）
   * @param {number[]|null} [accentBeats=null] 変更後のアクセント拍（省略・null時は拍子の初期アクセントを適用）
   * @returns {string} 反映後の拍子
   */
  setTimeSignature(timeSig, accentBeats = null) {
    if (typeof timeSig !== 'string' || !Object.hasOwn(TIME_SIGNATURES, timeSig)) {
      return this.timeSignature;
    }

    const config = getTimeSignatureConfig(timeSig);
    this.timeSignature = timeSig;
    this.beatsPerBar = config.beatsPerBar;
    this.beatUnit = config.beatUnit;

    // 拍子変更に伴いアクセントと細分モードを新しい拍子に適合させる
    this.setAccentBeats(Array.isArray(accentBeats) ? accentBeats : config.defaultAccents);
    this.subdivision = normalizeSubdivisionForTimeSignature(this.timeSignature, this.subdivision);

    // 再生中に拍数が減った場合（例: 5拍目予約予定で 3/4 に変更）、次の小節の1拍目へ安全に折り返す
    if (this._nextBeat > this.beatsPerBar) {
      this._nextBeat = 1;
      if (this._nextIsCountIn) {
        this._nextCountInBar += 1;
        if (this._nextCountInBar > this._activeCountInTotalBars) {
          this._nextIsCountIn = false;
          this._nextCountInBar = 0;
          this._nextBar = 1;
        }
      } else {
        this._nextBar += 1;
      }
    }
    if (this.currentBeat > this.beatsPerBar) {
      this.currentBeat = 1;
    }

    // ドラム ON 中に本体拍子が変更された場合、現在パターンが新拍子と非互換なら既定パターンへ自動切替する
    if (
      !this._isSyncingDrumTimeSignature &&
      this.drumEngine.isEnabled() &&
      !isPatternCompatibleWithTimeSignature(this.drumEngine.getPatternId(), this.timeSignature)
    ) {
      this.drumEngine.setPattern(getDefaultPatternForTimeSignature(this.timeSignature));
    }

    return this.timeSignature;
  }

  /**
   * 現在の拍子文字列を返す
   * @returns {string}
   */
  getTimeSignature() {
    return this.timeSignature;
  }

  /**
   * 現在の1小節あたりの拍数（カウント数）を返す
   * @returns {number}
   */
  getBeatsPerBar() {
    return this.beatsPerBar;
  }

  /**
   * 現在の拍子の分母の音価（4 または 8）を返す
   * @returns {number}
   */
  getBeatUnit() {
    return this.beatUnit;
  }

  /**
   * アクセント拍の一覧を設定する（1〜beatsPerBar の範囲外の値は除外、空配列で全拍OFF）。
   *
   * @param {number[]|readonly number[]} accentBeats
   * @returns {number[]} 反映後の昇順アクセント拍配列
   */
  setAccentBeats(accentBeats) {
    if (!Array.isArray(accentBeats)) {
      return this.getAccentBeats();
    }

    const nextAccents = new Set();
    for (const beat of accentBeats) {
      const num = Number(beat);
      if (Number.isInteger(num) && num >= 1 && num <= this.beatsPerBar) {
        nextAccents.add(num);
      }
    }
    this.accentBeats = nextAccents;
    return this.getAccentBeats();
  }

  /**
   * 指定した1つの拍のアクセントON/OFFを切り替える。
   *
   * @param {number} beat 拍番号（1始まり）
   * @param {boolean} enabled
   * @returns {number[]} 反映後の昇順アクセント拍配列
   */
  setBeatAccent(beat, enabled) {
    const num = Number(beat);
    if (Number.isInteger(num) && num >= 1 && num <= this.beatsPerBar) {
      if (enabled) {
        this.accentBeats.add(num);
      } else {
        this.accentBeats.delete(num);
      }
    }
    return this.getAccentBeats();
  }

  /**
   * 現在アクセントが設定されている拍番号の昇順配列を返す
   * @returns {number[]}
   */
  getAccentBeats() {
    return Array.from(this.accentBeats).sort((a, b) => a - b);
  }

  /**
   * 細分モードを設定する（現在の拍子で許可されない場合は自動正規化される）
   *
   * @param {string} subdivision
   * @returns {string} 反映後の細分モード
   */
  setSubdivision(subdivision) {
    if (VALID_SUBDIVISIONS.has(subdivision)) {
      this.subdivision = normalizeSubdivisionForTimeSignature(this.timeSignature, subdivision);
    }
    return this.subdivision;
  }

  /**
   * 現在の細分モードを返す
   * @returns {string}
   */
  getSubdivision() {
    return this.subdivision;
  }

  /**
   * スウィング率（0〜100%）を設定する
   *
   * @param {number} swingPercent
   * @returns {number} 反映後のスウィング率
   */
  setSwing(swingPercent) {
    const validSwing = clampSwing(swingPercent);
    if (validSwing !== null) {
      this.swing = validSwing;
    }
    return this.swing;
  }

  /**
   * 現在のスウィング率（0〜100%）を返す
   * @returns {number}
   */
  getSwing() {
    return this.swing;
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
   * テンポトレーナーの設定を部分更新する（再生中は設定変更をロックして現在設定を返す）
   *
   * @param {object} [partialConfig={}]
   * @param {object} [options={}]
   * @returns {object}
   */
  configureTempoTrainer(partialConfig = {}, options = {}) {
    if (this.isPlaying) {
      return this.tempoTrainer.getConfig();
    }
    return this.tempoTrainer.configure(partialConfig, options);
  }

  /**
   * テンポトレーナーの有効／無効を切り替える（再生中は変更をロックして現在の状態を返す）
   *
   * @param {boolean} enabled
   * @returns {boolean}
   */
  setTempoTrainerEnabled(enabled) {
    if (this.isPlaying) {
      return this.tempoTrainer.isEnabled();
    }
    return this.tempoTrainer.setEnabled(enabled);
  }

  /**
   * テンポトレーナーが有効かどうかを返す
   * @returns {boolean}
   */
  isTempoTrainerEnabled() {
    return this.tempoTrainer.isEnabled();
  }

  /**
   * 直前のテンポトレーナー再生が終了BPMまで完走して自動停止した状態かどうかを返す
   * @returns {boolean}
   */
  isTempoTrainerCompleted() {
    return this.tempoTrainer.isCompleted();
  }

  /**
   * 現在のテンポトレーナー設定オブジェクトのコピーを返す
   * @returns {object}
   */
  getTempoTrainerConfig() {
    return this.tempoTrainer.getConfig();
  }

  /**
   * UI 表示用のテンポトレーナー進行ステータス（状態・ラベル・残り小節／残り秒）を返す
   * @returns {{
   *   state: 'off'|'standby'|'running'|'final'|'completed',
   *   label: string,
   *   currentBpm: number,
   *   remainingBars: number|null,
   *   remainingSeconds: number|null
   * }}
   */
  getTempoTrainerStatus() {
    return this.tempoTrainer.getStatus({
      isPlaying: this.isPlaying && !this.isInCountIn,
      currentBar: this.currentBar,
      currentTimeSec: this.audioContext ? this.audioContext.currentTime : 0,
      stageBpm: this._activeTrainerStage.stageBpm,
      stageStartBar: this._activeTrainerStage.stageStartBar,
      stageStartTime: this._activeTrainerStage.stageStartTime,
    });
  }

  /**
   * 消音小節の設定を部分更新する（再生中は数値設定の変更をロックして現在設定を返す）
   *
   * @param {object} [partialConfig={}]
   * @returns {{ enabled: boolean, soundBars: number, silentBars: number }}
   */
  configureMuteBars(partialConfig = {}) {
    if (this.isPlaying) {
      return this.muteBars.getConfig();
    }
    return this.muteBars.configure(partialConfig);
  }

  /**
   * 消音小節の有効／無効を切り替える（停止中・再生中とも切り替え可能）。
   * 再生中に OFF → ON へ切り替えた場合は、次に迎える小節頭からサイクルを開始する。
   *
   * @param {boolean} enabled
   * @returns {boolean}
   */
  setMuteBarsEnabled(enabled) {
    if (!this.isPlaying) {
      return this.muteBars.setEnabled(enabled, {
        isPlaying: false,
        nextCycleStartBar: 1,
      });
    }

    // カウントイン中に消音小節をONにした場合は、本演奏 1小節目からサイクルを開始する
    if (this._nextIsCountIn || this.isInCountIn) {
      return this.muteBars.setEnabled(enabled, {
        isPlaying: true,
        nextCycleStartBar: 1,
      });
    }

    const now = this.audioContext ? this.audioContext.currentTime : 0;
    let nextCycleStartBar;
    if (this._nextBeat === 1) {
      nextCycleStartBar = this._nextBar;
    } else {
      const hasPendingBarHead = this._scheduledBeats.some(
        (b) => b.bar === this._nextBar && b.beat === 1 && b.time > now
      );
      nextCycleStartBar = hasPendingBarHead ? this._nextBar : this._nextBar + 1;
    }

    return this.muteBars.setEnabled(enabled, {
      isPlaying: true,
      nextCycleStartBar,
    });
  }

  /**
   * 消音小節が有効かどうかを返す
   * @returns {boolean}
   */
  isMuteBarsEnabled() {
    return this.muteBars.isEnabled();
  }

  /**
   * 現在の消音小節設定オブジェクトのコピーを返す
   * @returns {{ enabled: boolean, soundBars: number, silentBars: number }}
   */
  getMuteBarsConfig() {
    return this.muteBars.getConfig();
  }

  /**
   * 現在発音時刻に到達している小節（currentBar）が無音小節かどうかを返す
   * カウントイン中は必ずクリックを鳴らすため false を返す。
   * @returns {boolean}
   */
  isCurrentBarMuted() {
    if (!this.isPlaying || this.isInCountIn || !this.muteBars.isEnabled()) {
      return false;
    }
    return this.muteBars.getStatus({
      isPlaying: true,
      currentBar: this.currentBar,
    }).isMuted;
  }

  /**
   * UI 表示用の消音小節進行ステータス（状態・ラベル・フェーズ内小節数・完了サイクル数）を返す
   * カウントイン中は本演奏前のため待機表示とする。
   * @returns {{
   *   state: 'off'|'standby'|'pending'|'sound'|'silent',
   *   isMuted: boolean,
   *   groupLabel: string,
   *   statusBarLabel: string,
   *   stepInPhase: number|null,
   *   phaseTotalBars: number|null,
   *   completedCycles: number
   * }}
   */
  getMuteBarsStatus() {
    return this.muteBars.getStatus({
      isPlaying: this.isPlaying && !this.isInCountIn,
      currentBar: this.currentBar,
    });
  }

  /**
   * ドラム再生の有効／無効を切り替える。
   * ON に切り替えた際、現在選択中のパターンが固有拍子を持ち本体拍子と異なる場合は本体拍子を自動切替する。
   *
   * @param {boolean} enabled
   * @returns {boolean}
   */
  setDrumEnabled(enabled) {
    const nextEnabled = this.drumEngine.setEnabled(enabled);
    if (nextEnabled) {
      const pattern = this.drumEngine.getPattern();
      if (pattern.timeSignature !== null && pattern.timeSignature !== this.timeSignature) {
        this._syncTimeSignatureFromDrum(pattern.timeSignature);
      }
      // 既に AudioContext が準備済みなら裏で生ドラムサンプルを先読みしておく
      if (this.audioContext) {
        this.drumEngine.preloadSamples();
      }
    }
    return nextEnabled;
  }

  /**
   * ドラム再生が有効かどうかを返す
   * @returns {boolean}
   */
  isDrumEnabled() {
    return this.drumEngine.isEnabled();
  }

  /**
   * ドラム再生中にクリック音も重ねて鳴らすかを設定する
   * @param {boolean} enabled
   * @returns {boolean}
   */
  setDrumClickOverlay(enabled) {
    return this.drumEngine.setClickOverlay(enabled);
  }

  /**
   * ドラム再生中のクリック重ね鳴らしが有効かどうかを返す
   * @returns {boolean}
   */
  isDrumClickOverlayEnabled() {
    return this.drumEngine.isClickOverlayEnabled();
  }

  /**
   * ドラムのリズムパターンを設定する。
   * 固有拍子を持つパターンの場合は本体の拍子を自動切替する（#40 METRO は本体拍子を維持）。
   *
   * @param {string} patternId
   * @returns {string} 反映後のパターンID
   */
  setDrumPattern(patternId) {
    const nextId = this.drumEngine.setPattern(patternId);
    const pattern = this.drumEngine.getPattern();
    if (pattern.timeSignature !== null && pattern.timeSignature !== this.timeSignature) {
      this._syncTimeSignatureFromDrum(pattern.timeSignature);
    }
    return nextId;
  }

  /**
   * 現在選択中のドラムパターンIDを返す
   * @returns {string}
   */
  getDrumPatternId() {
    return this.drumEngine.getPatternId();
  }

  /**
   * 現在選択中のドラムパターン定義オブジェクトを返す
   */
  getDrumPattern() {
    return this.drumEngine.getPattern();
  }

  /**
   * ドラム音量（0.0〜1.0）を設定する
   * @param {number} volume
   * @returns {number} 反映後のドラム音量
   */
  setDrumVolume(volume) {
    return this.drumEngine.setVolume(volume);
  }

  /**
   * 現在のドラム音量（0.0〜1.0）を返す
   * @returns {number}
   */
  getDrumVolume() {
    return this.drumEngine.getVolume();
  }

  /**
   * ドラムのフィルイン間隔（0 | 4 | 8 | 16 小節）を設定する
   * @param {number} bars
   * @returns {number} 反映後のフィルイン間隔
   */
  setDrumFillInterval(bars) {
    this.drumEngine.setFillInterval(bars);
    return this.drumEngine.getFillInterval();
  }

  /**
   * 現在のドラムフィルイン間隔を返す
   * @returns {number}
   */
  getDrumFillInterval() {
    return this.drumEngine.getFillInterval();
  }

  /**
   * ドラムの人間っぽい揺らぎ率（0〜100%）を設定する
   * @param {number} percent
   * @returns {number} 反映後の揺らぎ率
   */
  setDrumHumanize(percent) {
    this.drumEngine.setHumanize(percent);
    return this.drumEngine.getHumanize();
  }

  /**
   * 現在のドラム揺らぎ率（0〜100%）を返す
   * @returns {number}
   */
  getDrumHumanize() {
    return this.drumEngine.getHumanize();
  }

  /**
   * 現在のドラム設定スナップショットを返す
   */
  getDrumConfig() {
    return this.drumEngine.getConfig();
  }

  /**
   * ドラム側のパターン拍子に合わせて本体拍子を更新する内部ヘルパー（再帰ループ防止付き）
   * @param {string} timeSig
   */
  _syncTimeSignatureFromDrum(timeSig) {
    if (this._isSyncingDrumTimeSignature) {
      return;
    }
    this._isSyncingDrumTimeSignature = true;
    try {
      this.setTimeSignature(timeSig);
    } finally {
      this._isSyncingDrumTimeSignature = false;
    }
  }

  /**
   * 指定した AudioContext 時刻に1発のクリック音を合成・予約する。
   * 後方互換のため boolean（true: 'accent', false: 'normal'）も受け付ける。
   *
   * @param {number} time 発音時刻（AudioContext.currentTime 基準・秒）
   * @param {'accent'|'normal'|'subdivision'|boolean} [clickTypeOrIsAccent='normal'] クリック種別
   * @param {string|null} [soundTypeOverride=null] 試し鳴らし用の音色オーバーライド
   */
  scheduleClick(time, clickTypeOrIsAccent = 'normal', soundTypeOverride = null) {
    if (!this.audioContext || !this.masterGain) {
      return;
    }

    let clickType = 'normal';
    if (clickTypeOrIsAccent === true || clickTypeOrIsAccent === 'accent') {
      clickType = 'accent';
    } else if (clickTypeOrIsAccent === 'subdivision') {
      clickType = 'subdivision';
    }

    const soundType = soundTypeOverride
      ? normalizeClickSound(soundTypeOverride)
      : this.clickSound;

    if (soundType === 'woodblock') {
      this._scheduleWoodblockClick(time, clickType);
      return;
    }
    if (soundType === 'hihat') {
      this._scheduleHihatClick(time, clickType);
      return;
    }

    this._scheduleElectronicClick(time, clickType);
  }

  /**
   * 電子クリック音（electronic: 現行の三角波 1200/800/600 Hz）を合成・予約する。
   * @param {number} time
   * @param {'accent'|'normal'|'subdivision'} clickType
   */
  _scheduleElectronicClick(time, clickType) {
    let freqHz = NORMAL_FREQ_HZ;
    let peakGain = NORMAL_PEAK_GAIN;
    if (clickType === 'accent') {
      freqHz = ACCENT_FREQ_HZ;
      peakGain = ACCENT_PEAK_GAIN;
    } else if (clickType === 'subdivision') {
      freqHz = SUBDIVISION_FREQ_HZ;
      peakGain = SUBDIVISION_PEAK_GAIN;
    }

    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    // 三角波（triangle）で倍音を少し持たせ、ベース音の中でも聴き取りやすいクリック音にする
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freqHz, time);

    const attackEnd = time + CLICK_ATTACK_SEC;
    const stopTime = attackEnd + CLICK_RELEASE_SEC;

    // exponentialRampToValueAtTime は 0 を扱えないため、極小値（0.0001）を起点・終点にする
    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.linearRampToValueAtTime(peakGain, attackEnd);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.masterGain);

    // 発音完了後にノード接続を解放してメモリリークを防ぐ
    const entry = { osc, source: osc, gainNode };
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
   * ウッドブロック風クリック音（woodblock: 短いピッチ減衰を持つ共鳴打音）を合成・予約する。
   * @param {number} time
   * @param {'accent'|'normal'|'subdivision'} clickType
   */
  _scheduleWoodblockClick(time, clickType) {
    const params = WOODBLOCK_PARAMS[clickType] || WOODBLOCK_PARAMS.normal;
    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(params.startFreqHz, time);
    if (typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
      osc.frequency.exponentialRampToValueAtTime(params.endFreqHz, time + WOODBLOCK_PITCH_DECAY_SEC);
    }

    const attackEnd = time + WOODBLOCK_ATTACK_SEC;
    const stopTime = attackEnd + params.releaseSec;

    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.linearRampToValueAtTime(params.peakGain, attackEnd);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.masterGain);

    const entry = { osc, source: osc, gainNode };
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
   * ハイハット風クリック音（hihat: ホワイトノイズ＋ハイパスフィルタによる短い打音）を合成・予約する。
   * createBuffer / createBufferSource 等を持たない最小モック環境では高域オシレーターへ安全にフォールバックする。
   * @param {number} time
   * @param {'accent'|'normal'|'subdivision'} clickType
   */
  _scheduleHihatClick(time, clickType) {
    const params = HIHAT_PARAMS[clickType] || HIHAT_PARAMS.normal;
    const noiseBuffer = this._getOrCreateNoiseBuffer();

    if (noiseBuffer && typeof this.audioContext.createBufferSource === 'function') {
      const source = this.audioContext.createBufferSource();
      source.buffer = noiseBuffer;

      const gainNode = this.audioContext.createGain();
      const attackEnd = time + HIHAT_ATTACK_SEC;
      const stopTime = attackEnd + params.releaseSec;

      gainNode.gain.setValueAtTime(0.0001, time);
      gainNode.gain.linearRampToValueAtTime(params.peakGain, attackEnd);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

      let filterNode = null;
      if (typeof this.audioContext.createBiquadFilter === 'function') {
        filterNode = this.audioContext.createBiquadFilter();
        filterNode.type = 'highpass';
        if (filterNode.frequency && typeof filterNode.frequency.setValueAtTime === 'function') {
          filterNode.frequency.setValueAtTime(params.cutoffHz, time);
        } else if (filterNode.frequency) {
          filterNode.frequency.value = params.cutoffHz;
        }
        if (filterNode.Q && typeof filterNode.Q.setValueAtTime === 'function') {
          filterNode.Q.setValueAtTime(1.2, time);
        }
        source.connect(filterNode);
        filterNode.connect(gainNode);
      } else {
        source.connect(gainNode);
      }
      gainNode.connect(this.masterGain);

      const entry = { source, gainNode, filterNode };
      this._activeNodes.add(entry);
      source.onended = () => {
        source.disconnect();
        filterNode?.disconnect();
        gainNode.disconnect();
        this._activeNodes.delete(entry);
      };

      source.start(time);
      source.stop(stopTime + 0.002);
      return;
    }

    // 最小モック環境向けフォールバック（高域の短い矩形波クリック）
    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(params.fallbackFreqHz, time);

    const attackEnd = time + HIHAT_ATTACK_SEC;
    const stopTime = attackEnd + params.releaseSec;

    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.linearRampToValueAtTime(params.peakGain, attackEnd);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.masterGain);

    const entry = { osc, source: osc, gainNode };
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
   * ハイハット合成用のホワイトノイズ AudioBuffer を AudioContext ごとに1回だけ生成してキャッシュ再利用する。
   * @returns {AudioBuffer|null}
   */
  _getOrCreateNoiseBuffer() {
    if (!this.audioContext || typeof this.audioContext.createBuffer !== 'function') {
      return null;
    }
    if (this._noiseBuffer && this._noiseBufferContext === this.audioContext) {
      return this._noiseBuffer;
    }

    const sampleRate = Number(this.audioContext.sampleRate) || 44100;
    const length = Math.max(1, Math.floor(sampleRate * HIHAT_NOISE_BUFFER_SEC));
    const buffer = this.audioContext.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this._noiseBuffer = buffer;
    this._noiseBufferContext = this.audioContext;
    return buffer;
  }

  /**
   * 現在時刻（AudioContext.currentTime）に到達した予約済み拍イベントを取り出す。
   * UI側が requestAnimationFrame 等で呼び出し、音とズレない拍表示・カウントイン表示・トレーナー昇速表示を行うために使う。
   *
   * @returns {Array<{
   *   bar: number,
   *   beat: number,
   *   isAccent: boolean,
   *   time: number,
   *   isCountIn: boolean,
   *   countInBar: number|null,
   *   countInTotalBars: number,
   *   isMainStartBeat: boolean
   * }>}
   */
  consumeDueBeats() {
    if (!this.isPlaying || !this.audioContext) {
      return [];
    }

    const now = this.audioContext.currentTime;

    // 発音時刻に達した小節頭BPM変更・トレーナー段階スナップショットを画面参照用の状態へ反映する
    while (this._scheduledBarEvents.length > 0 && this._scheduledBarEvents[0].time <= now) {
      const ev = this._scheduledBarEvents.shift();
      this.currentBpm = ev.bpm;
      this._activeTrainerStage = {
        stageBpm: ev.bpm,
        stageStartBar: ev.stageStartBar,
        stageStartTime: ev.stageStartTime,
      };
    }

    const due = [];

    while (this._scheduledBeats.length > 0 && this._scheduledBeats[0].time <= now) {
      const ev = this._scheduledBeats.shift();
      this.isInCountIn = Boolean(ev.isCountIn);
      this.currentCountInBar = ev.isCountIn ? ev.countInBar : null;
      if (!ev.isCountIn) {
        this.currentBar = ev.bar;
      }
      this.currentBeat = ev.beat;
      due.push(ev);
    }

    // テンポトレーナーの完走予定時刻に達していたら最終拍を鳴らし切ったうえで自動停止を完了する
    if (this._pendingAutoStopTime !== null && now >= this._pendingAutoStopTime) {
      this._completeAutoStop();
    }

    return due;
  }

  /**
   * 先読み範囲（現在時刻＋100ms）に入る拍と細分音を Web Audio へ予約し、次の拍へポインタを進める
   */
  _schedulerTick() {
    if (!this.isPlaying || !this.audioContext) {
      return;
    }

    // テスト等で外部注入された AudioContext にもドラムエンジンを確実に接続する
    if (this.drumEngine.audioContext !== this.audioContext) {
      this.drumEngine.attachAudioContext(this.audioContext);
    }

    // すでに完走自動停止が予約されている場合は新規の拍を一切予約せず、到達時刻になったら停止を確定する
    if (this._pendingAutoStopTime !== null) {
      if (this.audioContext.currentTime >= this._pendingAutoStopTime) {
        this._completeAutoStop();
      }
      return;
    }

    const horizon = this.audioContext.currentTime + this.lookaheadSec;

    // バックグラウンド遷移などでタイマーが大きく遅延した際、過去の拍が一気に連打されるのを防ぐ
    if (this._nextNoteTime < this.audioContext.currentTime - this.lookaheadSec) {
      this._nextNoteTime = this.audioContext.currentTime + 0.005;
    }

    while (this._nextNoteTime < horizon) {
      const isCountIn = this._nextIsCountIn;
      const countInBar = isCountIn ? this._nextCountInBar : null;
      const countInTotalBars = this._activeCountInTotalBars;
      const bar = isCountIn ? 0 : this._nextBar;
      const beat = this._nextBeat;
      const isAccent = this.isAccentBeat(beat);
      const beatStartTime = this._nextNoteTime;
      const isMainStartBeat = !isCountIn && bar === 1 && beat === 1;

      // テンポトレーナー有効時は本演奏の各小節1拍目でのみ昇速・完走判定を行う（カウントイン中は進行させない）
      if (!isCountIn && beat === 1 && this.tempoTrainer.isEnabled()) {
        if (!this._trainerSessionStarted) {
          this.tempoTrainer.startSession(beatStartTime);
          this._trainerSessionStarted = true;
        }

        const evalResult = this.tempoTrainer.evaluateBarStart(bar, beatStartTime);
        if (evalResult.completed === true) {
          this._pendingAutoStopTime = beatStartTime;
          if (this.audioContext.currentTime >= beatStartTime) {
            this._completeAutoStop();
          }
          break;
        }

        this._scheduledBpm = evalResult.bpm;
        const snap = this.tempoTrainer.getStageSnapshot();
        this._scheduledBarEvents.push({
          bar,
          time: beatStartTime,
          bpm: evalResult.bpm,
          stageStartBar: snap.stageStartBar,
          stageStartTime: snap.stageStartTime,
        });

        if (beatStartTime <= this.audioContext.currentTime) {
          this.currentBpm = evalResult.bpm;
          this._activeTrainerStage = snap;
        }
      }

      // 4分音符基準のBPMから1カウントあたりの秒数を算出（トレーナーOFF時は currentBpm を直接参照して後方互換を維持）
      const activeBpm = this.tempoTrainer.isEnabled() ? this._scheduledBpm : this.currentBpm;
      const quarterSeconds = 60.0 / activeBpm;
      const secondsPerBeat = this.beatUnit === 8 ? quarterSeconds * 0.5 : quarterSeconds;

      // カウントイン中は消音小節・ドラムを評価せず必ずクリック音を鳴らし、本演奏から適用する
      const shouldMute = isCountIn ? false : this.muteBars.evaluateBar(bar).isMuted;
      if (!shouldMute) {
        const isDrumActiveForBeat = !isCountIn && this.drumEngine.isEnabled();
        if (isDrumActiveForBeat) {
          this.drumEngine.scheduleBeat({
            bar,
            beat,
            beatStartTime,
            secondsPerBeat,
            beatsPerBar: this.beatsPerBar,
          });
        }

        // ドラム ON 時は「クリックも重ねる」が有効な場合のみクリック音を同時予約する
        const shouldScheduleClick = !isDrumActiveForBeat || this.drumEngine.isClickOverlayEnabled();
        if (shouldScheduleClick) {
          // 1カウント内の細分オフセット（拍頭およびウラ音）をすべて予約する
          const offsets = computeSubdivisionOffsets(this.timeSignature, this.subdivision, this.swing);
          for (let subIndex = 0; subIndex < offsets.length; subIndex += 1) {
            const clickTime = beatStartTime + offsets[subIndex] * secondsPerBeat;
            const clickType = subIndex === 0
              ? (isAccent ? 'accent' : 'normal')
              : 'subdivision';
            this.scheduleClick(clickTime, clickType);
          }
        }
      }

      // 拍インジケーターが細分ウラ音で誤更新されないよう、拍頭（subIndex === 0）のみを記録する
      this._scheduledBeats.push({
        bar,
        beat,
        isAccent,
        time: beatStartTime,
        isCountIn,
        countInBar,
        countInTotalBars,
        isMainStartBeat,
      });

      // 次の拍の予定時刻を進める
      this._nextNoteTime += secondsPerBeat;

      // 拍番号を進め、小節末に達したら次の小節（またはカウントイン完了後の本演奏1小節目）の1拍目へ折り返す
      this._nextBeat += 1;
      if (this._nextBeat > this.beatsPerBar) {
        this._nextBeat = 1;
        if (this._nextIsCountIn) {
          this._nextCountInBar += 1;
          if (this._nextCountInBar > this._activeCountInTotalBars) {
            this._nextIsCountIn = false;
            this._nextCountInBar = 0;
            this._nextBar = 1;
          }
        } else {
          this._nextBar += 1;
        }
      }
    }
  }

  /**
   * テンポトレーナーが終了BPMの最終間隔を鳴らし切った際の完走自動停止処理を行う
   */
  _completeAutoStop() {
    if (this._timerId !== null) {
      const timerScope = typeof window !== 'undefined' ? window : globalThis;
      timerScope.clearInterval(this._timerId);
      this._timerId = null;
    }

    this.isPlaying = false;
    this.isInCountIn = false;
    this.currentCountInBar = null;
    this._activeCountInTotalBars = 0;
    this._nextIsCountIn = false;
    this._nextCountInBar = 0;
    this._trainerSessionStarted = false;
    this._pendingAutoStopTime = null;
    this._scheduledBeats = [];
    this._scheduledBarEvents = [];

    this.tempoTrainer.stopSession({ completed: true });
    this.muteBars.stopSession();
    this.drumEngine.stop();
    this.currentBpm = this.tempoTrainer.getEndBpm();
    this._scheduledBpm = this.currentBpm;
    this._activeTrainerStage = this.tempoTrainer.getStageSnapshot();

    this.currentBar = 1;
    this.currentBeat = 1;
  }

  /**
   * AudioContext とマスター音量ノードが未作成であれば生成・接続する
   */
  _ensureAudioContext() {
    if (!this.audioContext) {
      const scope = typeof window !== 'undefined' ? window : globalThis;
      const AudioCtx = scope.AudioContext || scope.webkitAudioContext;
      this.audioContext = new AudioCtx();
      this.masterGain = this.audioContext.createGain();
      this.masterGain.gain.setValueAtTime(this.volume, this.audioContext.currentTime);
      this.masterGain.connect(this.audioContext.destination);
    }
    this.drumEngine.attachAudioContext(this.audioContext);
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
