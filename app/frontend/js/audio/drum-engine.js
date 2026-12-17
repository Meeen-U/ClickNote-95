/**
 * ClickNote 95 Web Audio API 合成ドラムエンジン
 *
 * 外部音声ファイルを一切使わず、全14種のドラム／メトロノーム楽器を
 * Web Audio API のオシレーター＋ホワイトノイズ＋フィルタでリアルタイム合成する。
 *
 * - MetronomeEngine の先読みスケジューラ（25ms/100ms）から1拍単位で呼び出され、
 *   AudioContext.currentTime 基準で正確に発音予約する。
 * - 独自の drumMasterGain を持ち、クリック音量と独立したドラム音量（0〜100%）を制御する。
 * - createBuffer / createBiquadFilter 等を持たない最小モック AudioContext でも
 *   オシレーター合成へ安全にフォールバックし、stop() 時に予約済みノードを漏れなく無音化・解放する。
 */

import {
  DEFAULT_DRUM_PATTERN_ID,
  getDrumPattern,
  getPatternBeatHits,
  normalizeDrumPatternId,
} from './drum-patterns.js';

export const DEFAULT_DRUM_VOLUME = 0.8;
export const VALID_FILL_INTERVALS = Object.freeze([0, 4, 8, 16]);
export const DEFAULT_FILL_INTERVAL = 4;
export const MIN_HUMANIZE = 0;
export const MAX_HUMANIZE = 100;
export const DEFAULT_HUMANIZE = 0;
export const MAX_HUMANIZE_TIMING_SEC = 0.010;
export const DEFAULT_SAMPLE_BASE_URL = './audio/drums';

export const DRUM_SAMPLE_KEYS = Object.freeze([
  'kick-soft',
  'kick-med',
  'kick-hard',
  'snare-soft',
  'snare-med',
  'snare-hard',
  'ghost-1',
  'ghost-2',
  'rim',
  'hihat-closed-soft',
  'hihat-closed-hard',
  'hihat-open-soft',
  'hihat-open-hard',
  'hihat-pedal',
  'ride-soft',
  'ride-hard',
  'crash-soft',
  'crash-hard',
  'tom-high-soft',
  'tom-high-hard',
  'tom-low-soft',
  'tom-low-hard',
]);

const VALID_FILL_INTERVAL_SET = new Set(VALID_FILL_INTERVALS);
const NOISE_BUFFER_SEC = 0.6;
const MIN_GAIN_RAMP = 0.0001;
const MIN_HUMANIZED_VELOCITY = 0.15;
const DOWNBEAT_VELOCITY_SPREAD = 0.04;
const GENERAL_VELOCITY_SPREAD = 0.20;
const HIHAT_CHOKE_FADE_SEC = 0.025;
const HIHAT_CHOKE_STOP_SEC = 0.030;

// ---------------------------------------------------------------------------
// 純粋ヘルパー関数（検証・正規化・フィル判定・ヒューマナイズ）
// ---------------------------------------------------------------------------

/**
 * フィルイン間隔（小節数）を厳密に検証し、許可値（0, 4, 8, 16）なら整数を、不正値なら null を返す。
 * @param {number|string} value
 * @returns {number|null}
 */
export function parseFillInterval(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || !VALID_FILL_INTERVAL_SET.has(num)) {
    return null;
  }
  return num;
}

/**
 * フィルイン間隔を正規化し、不正値時は既定値（4）を返す。
 * @param {number|string} value
 * @returns {number}
 */
export function normalizeFillInterval(value) {
  const parsed = parseFillInterval(value);
  return parsed === null ? DEFAULT_FILL_INTERVAL : parsed;
}

/**
 * 人間っぽい揺らぎ率（0〜100%）を整数丸め・クランプする。数値として不正な場合は null を返す。
 * @param {number|string} value
 * @returns {number|null}
 */
export function clampHumanize(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return null;
  }
  const rounded = Math.round(num);
  return Math.min(MAX_HUMANIZE, Math.max(MIN_HUMANIZE, rounded));
}

/**
 * ドラム音量（0.0〜1.0）をクランプする。不正値時は既定値（0.8）を返す。
 * @param {number|string} value
 * @returns {number}
 */
export function clampDrumVolume(value) {
  if (value === null || value === undefined || value === '') {
    return DEFAULT_DRUM_VOLUME;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return DEFAULT_DRUM_VOLUME;
  }
  return Math.min(1, Math.max(0, num));
}

/**
 * 指定小節がフィルイン小節かどうかを判定する。
 * @param {number} bar 本演奏の1始まり小節番号
 * @param {number} fillInterval フィル間隔（0 なら OFF）
 * @param {boolean} supportsFill パターンがフィルイン対応か
 * @returns {boolean}
 */
export function isFillBarFor(bar, fillInterval, supportsFill) {
  return (
    Boolean(supportsFill) &&
    Number.isInteger(fillInterval) &&
    fillInterval > 0 &&
    Number.isInteger(bar) &&
    bar >= fillInterval &&
    bar % fillInterval === 0
  );
}

/**
 * 指定小節・拍がフィルイン直後の次小節 1 拍目（クラッシュ着地拍）かどうかを判定する。
 * @param {number} bar 本演奏の1始まり小節番号
 * @param {number} beat 1始まり拍番号
 * @param {number} fillInterval フィル間隔（0 なら OFF）
 * @param {boolean} supportsFill パターンがフィルイン対応か
 * @returns {boolean}
 */
export function isPostFillDownbeatFor(bar, beat, fillInterval, supportsFill) {
  return (
    Boolean(supportsFill) &&
    Number.isInteger(fillInterval) &&
    fillInterval > 0 &&
    beat === 1 &&
    Number.isInteger(bar) &&
    bar > 1 &&
    (bar - 1) % fillInterval === 0
  );
}

/**
 * ヒット時刻とベロシティに人間っぽい揺らぎ（ヒューマナイズ）を適用する純粋関数。
 *
 * - humanize <= 0 の場合は厳密な元の { time, velocity } を返す。
 * - isDownbeatAnchor === true（各小節 1 拍目表）は基準テンポ維持のため
 *   タイミング揺らぎ 0 ms を保証し、ベロシティのみ微小な抑揚（±4%以内）に留める。
 * - それ以外のヒットは最大 ±10ms のタイミング揺らぎ（minTime 未満にならない安全クランプ）
 *   および ±20% のベロシティ抑揚（0.15〜1.0 クランプ）を適用する。
 *
 * @param {number} baseTime
 * @param {number} velocity
 * @param {object} [options]
 * @param {number} [options.humanize=0]
 * @param {boolean} [options.isDownbeatAnchor=false]
 * @param {number} [options.minTime=0]
 * @param {() => number} [options.rng=Math.random]
 * @returns {{ time: number, velocity: number }}
 */
export function applyHumanize(baseTime, velocity, options = {}) {
  const {
    humanize = 0,
    isDownbeatAnchor = false,
    minTime = 0,
    rng = Math.random,
  } = options;

  const clampedHumanize = clampHumanize(humanize) ?? 0;
  const safeMinTime = Number.isFinite(minTime) ? Math.max(0, minTime) : 0;
  const safeBaseTime = Number.isFinite(baseTime) ? baseTime : safeMinTime;
  const safeVelocity = Number.isFinite(velocity) ? Math.min(1, Math.max(0.01, velocity)) : 0.8;

  if (clampedHumanize <= 0) {
    return { time: safeBaseTime, velocity: safeVelocity };
  }

  const ratio = clampedHumanize / 100;
  const randomFn = typeof rng === 'function' ? rng : Math.random;

  if (isDownbeatAnchor) {
    const velJitter = (randomFn() * 2 - 1) * DOWNBEAT_VELOCITY_SPREAD * ratio;
    const outVelocity = Math.min(1, Math.max(MIN_HUMANIZED_VELOCITY, safeVelocity * (1 + velJitter)));
    return {
      time: Math.max(safeMinTime, safeBaseTime),
      velocity: outVelocity,
    };
  }

  const timeJitter = (randomFn() * 2 - 1) * MAX_HUMANIZE_TIMING_SEC * ratio;
  const velJitter = (randomFn() * 2 - 1) * GENERAL_VELOCITY_SPREAD * ratio;
  const outTime = Math.max(safeMinTime, safeBaseTime + timeJitter);
  const outVelocity = Math.min(1, Math.max(MIN_HUMANIZED_VELOCITY, safeVelocity * (1 + velJitter)));

  return {
    time: outTime,
    velocity: outVelocity,
  };
}

/**
 * 楽器名とベロシティから生ドラムサンプルのキーと再生レートを選択する純粋関数。
 * メトロノーム系（metroHigh / metroLow）および未対応楽器は null を返す。
 *
 * @param {string} instrument
 * @param {number} velocity 0.0〜1.0
 * @param {object} [options]
 * @param {number} [options.ghostToggle=0] ゴーストスネアのラウンドロビン用カウンタ
 * @returns {{ sampleKey: string, playbackRate: number } | null}
 */
export function selectSampleSpec(instrument, velocity, { ghostToggle = 0 } = {}) {
  const safeVel = Number.isFinite(velocity) ? Math.min(1, Math.max(0, velocity)) : 0.8;

  switch (instrument) {
    case 'kick':
      return {
        sampleKey: safeVel < 0.55 ? 'kick-soft' : safeVel < 0.85 ? 'kick-med' : 'kick-hard',
        playbackRate: 1,
      };
    case 'snare':
      return {
        sampleKey: safeVel < 0.55 ? 'snare-soft' : safeVel < 0.85 ? 'snare-med' : 'snare-hard',
        playbackRate: 1,
      };
    case 'ghostSnare':
      return {
        sampleKey: Math.abs(Math.floor(ghostToggle)) % 2 === 0 ? 'ghost-1' : 'ghost-2',
        playbackRate: 1,
      };
    case 'rim':
      return { sampleKey: 'rim', playbackRate: 1 };
    case 'closedHat':
      return {
        sampleKey: safeVel < 0.65 ? 'hihat-closed-soft' : 'hihat-closed-hard',
        playbackRate: 1,
      };
    case 'openHat':
      return {
        sampleKey: safeVel < 0.65 ? 'hihat-open-soft' : 'hihat-open-hard',
        playbackRate: 1,
      };
    case 'pedalHat':
      return { sampleKey: 'hihat-pedal', playbackRate: 1 };
    case 'ride':
      return {
        sampleKey: safeVel < 0.70 ? 'ride-soft' : 'ride-hard',
        playbackRate: 1,
      };
    case 'crash':
      return {
        sampleKey: safeVel < 0.70 ? 'crash-soft' : 'crash-hard',
        playbackRate: 1,
      };
    case 'tomHigh':
      return {
        sampleKey: safeVel < 0.70 ? 'tom-high-soft' : 'tom-high-hard',
        playbackRate: 1,
      };
    case 'tomMid':
      return {
        sampleKey: safeVel < 0.70 ? 'tom-high-soft' : 'tom-high-hard',
        playbackRate: 0.82,
      };
    case 'tomLow':
      return {
        sampleKey: safeVel < 0.70 ? 'tom-low-soft' : 'tom-low-hard',
        playbackRate: 1,
      };
    case 'metroHigh':
    case 'metroLow':
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// AudioParam 安全操作ヘルパー（最小モック環境との互換性確保）
// ---------------------------------------------------------------------------

function setAudioParam(param, value, time) {
  if (!param) {
    return;
  }
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, time);
  } else {
    param.value = value;
  }
}

function rampAudioParamLinear(param, value, endTime) {
  if (!param) {
    return;
  }
  if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(value, endTime);
  } else if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, endTime);
  } else {
    param.value = value;
  }
}

function rampAudioParamExp(param, value, endTime) {
  if (!param) {
    return;
  }
  const safeVal = Math.max(MIN_GAIN_RAMP, value);
  if (typeof param.exponentialRampToValueAtTime === 'function') {
    param.exponentialRampToValueAtTime(safeVal, endTime);
  } else if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(safeVal, endTime);
  } else if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(safeVal, endTime);
  } else {
    param.value = safeVal;
  }
}

// ---------------------------------------------------------------------------
// DrumEngine クラス
// ---------------------------------------------------------------------------

export class DrumEngine {
  /**
   * @param {object} [options]
   * @param {boolean} [options.enabled=false]
   * @param {boolean} [options.clickOverlay=false]
   * @param {string} [options.patternId='8beat_1']
   * @param {number} [options.volume=0.8]
   * @param {number} [options.fillInterval=4]
   * @param {number} [options.humanize=0]
   * @param {() => number} [options.rng=Math.random]
   * @param {string} [options.sampleBaseUrl='./audio/drums']
   * @param {Function|null} [options.fetchFn]
   * @param {boolean} [options.useSamples=true]
   */
  constructor(options = {}) {
    this.enabled = Boolean(options.enabled);
    this.clickOverlay = Boolean(options.clickOverlay);
    this.patternId = normalizeDrumPatternId(options.patternId ?? DEFAULT_DRUM_PATTERN_ID);
    this.volume = clampDrumVolume(options.volume ?? DEFAULT_DRUM_VOLUME);
    this.fillInterval = normalizeFillInterval(options.fillInterval ?? DEFAULT_FILL_INTERVAL);
    this.humanize = clampHumanize(options.humanize ?? DEFAULT_HUMANIZE) ?? DEFAULT_HUMANIZE;
    this._rng = typeof options.rng === 'function' ? options.rng : Math.random;

    this.sampleBaseUrl = typeof options.sampleBaseUrl === 'string' && options.sampleBaseUrl.length > 0
      ? options.sampleBaseUrl.replace(/\/+$/, '')
      : DEFAULT_SAMPLE_BASE_URL;
    this._fetchFn = options.fetchFn !== undefined
      ? options.fetchFn
      : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.useSamples = options.useSamples !== undefined ? Boolean(options.useSamples) : true;

    this.audioContext = null;
    this.drumMasterGain = null;
    this._drumCompressor = null;
    this._noiseBuffer = null;
    this._noiseBufferContext = null;
    this._sampleBuffers = new Map();
    this._sampleBuffersContext = null;
    this._sampleLoadPromise = null;
    this._sampleLoadContext = null;
    this._activeNodes = new Set();
    this._activeOpenHatEntries = new Set();
    this._ghostToggle = 0;
  }

  /**
   * MetronomeEngine 等と共有する AudioContext へ接続し、独立した drumMasterGain
   * （および利用可能なら軽いコンプレッサー）を構築する。
   * @param {AudioContext|null} audioContext
   */
  attachAudioContext(audioContext) {
    if (!audioContext) {
      this.stop();
      if (this.drumMasterGain && typeof this.drumMasterGain.disconnect === 'function') {
        try {
          this.drumMasterGain.disconnect();
        } catch {
          // 既に切断済みの場合は無視
        }
      }
      if (this._drumCompressor && typeof this._drumCompressor.disconnect === 'function') {
        try {
          this._drumCompressor.disconnect();
        } catch {
          // 既に切断済みの場合は無視
        }
      }
      this.audioContext = null;
      this.drumMasterGain = null;
      this._drumCompressor = null;
      this._noiseBuffer = null;
      this._noiseBufferContext = null;
      this._sampleBuffers.clear();
      this._sampleBuffersContext = null;
      this._sampleLoadPromise = null;
      this._sampleLoadContext = null;
      return;
    }

    if (this.audioContext === audioContext && this.drumMasterGain) {
      const now = Number.isFinite(audioContext.currentTime) ? audioContext.currentTime : 0;
      setAudioParam(this.drumMasterGain.gain, this.volume, now);
      return;
    }

    // 別の AudioContext へ切り替える場合は旧ノードを完全解放する
    this.stop();
    if (this.drumMasterGain && typeof this.drumMasterGain.disconnect === 'function') {
      try {
        this.drumMasterGain.disconnect();
      } catch {
        // 既に切断済みの場合は無視
      }
    }
    if (this._drumCompressor && typeof this._drumCompressor.disconnect === 'function') {
      try {
        this._drumCompressor.disconnect();
      } catch {
        // 既に切断済みの場合は無視
      }
    }

    this.audioContext = audioContext;
    this._noiseBuffer = null;
    this._noiseBufferContext = null;
    this._sampleBuffers.clear();
    this._sampleBuffersContext = null;
    this._sampleLoadPromise = null;
    this._sampleLoadContext = null;

    this.drumMasterGain = audioContext.createGain();
    const now = Number.isFinite(audioContext.currentTime) ? audioContext.currentTime : 0;
    setAudioParam(this.drumMasterGain.gain, this.volume, now);

    if (typeof audioContext.createDynamicsCompressor === 'function') {
      const compressor = audioContext.createDynamicsCompressor();
      setAudioParam(compressor.threshold, -10, now);
      setAudioParam(compressor.knee, 12, now);
      setAudioParam(compressor.ratio, 3, now);
      setAudioParam(compressor.attack, 0.003, now);
      setAudioParam(compressor.release, 0.12, now);
      this.drumMasterGain.connect(compressor);
      compressor.connect(audioContext.destination);
      this._drumCompressor = compressor;
    } else {
      this.drumMasterGain.connect(audioContext.destination);
      this._drumCompressor = null;
    }
  }

  /**
   * 生ドラム MP3 サンプル（全22ファイル）を並列で先読み＆デコードして AudioContext 単位でキャッシュする。
   * fetchFn や decodeAudioData が無い環境、または通信失敗時は例外を投げず安全にスキップし、
   * 既存の Web Audio 合成へ自動フォールバックする。
   *
   * @returns {Promise<{ loaded: number, total: number, skipped: boolean }>}
   */
  preloadSamples() {
    const total = DRUM_SAMPLE_KEYS.length;
    if (
      !this.useSamples ||
      !this.audioContext ||
      typeof this.audioContext.decodeAudioData !== 'function' ||
      typeof this._fetchFn !== 'function'
    ) {
      return Promise.resolve({ loaded: 0, total, skipped: true });
    }

    const targetCtx = this.audioContext;
    if (this._sampleBuffersContext === targetCtx && this._sampleBuffers.size === total) {
      return Promise.resolve({ loaded: total, total, skipped: false });
    }

    if (this._sampleLoadPromise && this._sampleLoadContext === targetCtx) {
      return this._sampleLoadPromise;
    }

    this._sampleLoadContext = targetCtx;
    const loadPromise = Promise.all(
      DRUM_SAMPLE_KEYS.map(async (sampleKey) => {
        if (this._sampleBuffersContext === targetCtx && this._sampleBuffers.has(sampleKey)) {
          return true;
        }
        try {
          const url = `${this.sampleBaseUrl}/${sampleKey}.mp3`;
          const res = await this._fetchFn(url);
          if (!res || !res.ok || typeof res.arrayBuffer !== 'function') {
            return false;
          }
          const arrayBuffer = await res.arrayBuffer();
          if (this.audioContext !== targetCtx) {
            return false;
          }
          const decoded = await targetCtx.decodeAudioData(arrayBuffer);
          if (decoded && this.audioContext === targetCtx) {
            this._sampleBuffersContext = targetCtx;
            this._sampleBuffers.set(sampleKey, decoded);
            return true;
          }
          return false;
        } catch {
          return false;
        }
      })
    ).then(() => {
      if (this._sampleLoadPromise === loadPromise) {
        this._sampleLoadPromise = null;
      }
      const loaded = this._sampleBuffersContext === targetCtx ? this._sampleBuffers.size : 0;
      return { loaded, total, skipped: false };
    });

    this._sampleLoadPromise = loadPromise;
    return loadPromise;
  }

  // -------------------------------------------------------------------------
  // Getter / Setter
  // -------------------------------------------------------------------------

  setEnabled(bool) {
    this.enabled = Boolean(bool);
    return this.enabled;
  }

  isEnabled() {
    return this.enabled;
  }

  setClickOverlay(bool) {
    this.clickOverlay = Boolean(bool);
    return this.clickOverlay;
  }

  isClickOverlayEnabled() {
    return this.clickOverlay;
  }

  setPattern(patternId) {
    this.patternId = normalizeDrumPatternId(patternId);
    return this.patternId;
  }

  getPatternId() {
    return this.patternId;
  }

  getPattern() {
    return getDrumPattern(this.patternId);
  }

  setVolume(volume01) {
    this.volume = clampDrumVolume(volume01);
    if (this.audioContext && this.drumMasterGain) {
      const now = Number.isFinite(this.audioContext.currentTime) ? this.audioContext.currentTime : 0;
      setAudioParam(this.drumMasterGain.gain, this.volume, now);
    }
    return this.volume;
  }

  getVolume() {
    return this.volume;
  }

  setFillInterval(bars) {
    const parsed = parseFillInterval(bars);
    if (parsed === null) {
      return false;
    }
    this.fillInterval = parsed;
    return true;
  }

  getFillInterval() {
    return this.fillInterval;
  }

  setHumanize(percent) {
    const clamped = clampHumanize(percent);
    if (clamped === null) {
      return false;
    }
    this.humanize = clamped;
    return true;
  }

  getHumanize() {
    return this.humanize;
  }

  getConfig() {
    return {
      enabled: this.enabled,
      clickOverlay: this.clickOverlay,
      patternId: this.patternId,
      volume: this.volume,
      fillInterval: this.fillInterval,
      humanize: this.humanize,
    };
  }

  // -------------------------------------------------------------------------
  // 停止・ノード解放
  // -------------------------------------------------------------------------

  /**
   * 予約済み・発音中の全ドラムノードを即座に無音化して停止・解放する。
   */
  stop() {
    const now = this.audioContext && Number.isFinite(this.audioContext.currentTime)
      ? this.audioContext.currentTime
      : 0;

    for (const entry of this._activeNodes) {
      const { source, gainNode, filterNode } = entry;
      if (gainNode && gainNode.gain) {
        if (typeof gainNode.gain.cancelScheduledValues === 'function') {
          gainNode.gain.cancelScheduledValues(0);
        }
        setAudioParam(gainNode.gain, 0, now);
      }
      if (source) {
        source.onended = null;
        if (typeof source.stop === 'function') {
          try {
            source.stop(now);
          } catch {
            // 既に停止済み・未開始等の場合は無視
          }
        }
        if (typeof source.disconnect === 'function') {
          try {
            source.disconnect();
          } catch {
            // 無視
          }
        }
      }
      if (filterNode && typeof filterNode.disconnect === 'function') {
        try {
          filterNode.disconnect();
        } catch {
          // 無視
        }
      }
      if (gainNode && typeof gainNode.disconnect === 'function') {
        try {
          gainNode.disconnect();
        } catch {
          // 無視
        }
      }
    }

    this._activeNodes.clear();
    this._activeOpenHatEntries.clear();
  }

  // -------------------------------------------------------------------------
  // 拍単位スケジューリング
  // -------------------------------------------------------------------------

  /**
   * 指定小節・拍のドラムヒットをヒューマナイズ込みで予約し、予約結果配列を返す。
   *
   * @param {object} params
   * @param {number} params.bar 本演奏の1始まり小節番号
   * @param {number} params.beat 1始まり拍番号
   * @param {number} params.beatStartTime 拍頭の AudioContext 時刻（秒）
   * @param {number} params.secondsPerBeat 1拍の長さ（秒）
   * @param {number} [params.beatsPerBar] 1小節の拍数
   * @returns {Array<{ time: number, instrument: string, velocity: number, isFillBar: boolean, isPostFillDownbeat: boolean, isDownbeatAnchor: boolean }>}
   */
  scheduleBeat({ bar, beat, beatStartTime, secondsPerBeat, beatsPerBar }) {
    if (!this.enabled || !this.audioContext || !this.drumMasterGain) {
      return [];
    }

    const pattern = this.getPattern();
    const isFillBar = isFillBarFor(bar, this.fillInterval, pattern.supportsFill);
    const isPostFillDownbeat = isPostFillDownbeatFor(bar, beat, this.fillInterval, pattern.supportsFill);

    const hits = getPatternBeatHits(pattern.id, beat, {
      isFillBar,
      beatsPerBar,
      isPostFillDownbeat,
    });

    const minTime = Number.isFinite(this.audioContext.currentTime)
      ? Math.max(0, this.audioContext.currentTime)
      : 0;

    const scheduled = [];
    for (const hit of hits) {
      const baseTime = beatStartTime + hit.offset * secondsPerBeat;
      const humanized = applyHumanize(baseTime, hit.velocity, {
        humanize: this.humanize,
        isDownbeatAnchor: Boolean(hit.isDownbeatAnchor),
        minTime,
        rng: this._rng,
      });

      this.scheduleInstrument(humanized.time, hit.instrument, humanized.velocity);
      scheduled.push({
        time: humanized.time,
        instrument: hit.instrument,
        velocity: humanized.velocity,
        isFillBar,
        isPostFillDownbeat,
        isDownbeatAnchor: Boolean(hit.isDownbeatAnchor),
      });
    }

    return scheduled;
  }

  // -------------------------------------------------------------------------
  // 全14楽器リアルタイム Web Audio 合成
  // -------------------------------------------------------------------------

  /**
   * 指定時刻に指定楽器を合成・予約する。
   * @param {number} time 発音開始時刻（AudioContext.currentTime 基準）
   * @param {string} instrument DRUM_INSTRUMENTS のいずれか
   * @param {number} [velocity=0.8] 0.0〜1.0
   */
  scheduleInstrument(time, instrument, velocity = 0.8) {
    if (!this.audioContext || !this.drumMasterGain) {
      return;
    }

    const safeTime = Number.isFinite(time)
      ? Math.max(0, time)
      : Math.max(0, Number.isFinite(this.audioContext.currentTime) ? this.audioContext.currentTime : 0);
    const safeVel = Number.isFinite(velocity) ? Math.min(1, Math.max(0.01, velocity)) : 0.8;

    // クローズド／ペダルハイハット発音時は、鳴っているオープンハイハットを自然にチョーク（減衰カット）する
    if (instrument === 'closedHat' || instrument === 'pedalHat') {
      this._chokeOpenHats(safeTime);
    }

    // 生ドラムサンプルがロード済みであれば優先的に再生する（metroHigh / metroLow は合成音を使用）
    if (this.useSamples) {
      const spec = selectSampleSpec(instrument, safeVel, { ghostToggle: this._ghostToggle });
      if (instrument === 'ghostSnare') {
        this._ghostToggle = (this._ghostToggle + 1) % 2;
      }
      if (spec && this._scheduleSample(safeTime, spec, safeVel, instrument)) {
        return;
      }
    }

    switch (instrument) {
      case 'kick':
        // 低音ボディ（150Hz → 46Hz 急速ピッチドロップ）＋短いクリックアタック
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 150,
          endFreq: 46,
          pitchDecaySec: 0.055,
          attackSec: 0.002,
          releaseSec: 0.145,
          peakGain: 0.95 * safeVel,
        });
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 900,
          endFreq: 180,
          pitchDecaySec: 0.012,
          attackSec: 0.001,
          releaseSec: 0.018,
          peakGain: 0.24 * safeVel,
        });
        break;

      case 'snare':
        // 三角波ボディ（190Hz → 120Hz）＋バンドパスノイズのスナッピー
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 190,
          endFreq: 120,
          pitchDecaySec: 0.045,
          attackSec: 0.0015,
          releaseSec: 0.095,
          peakGain: 0.54 * safeVel,
        });
        this._scheduleNoise({
          time: safeTime,
          filterType: 'bandpass',
          cutoffHz: 2400,
          q: 0.9,
          attackSec: 0.0015,
          releaseSec: 0.145,
          peakGain: 0.72 * safeVel,
          fallbackFreqHz: 1800,
          fallbackType: 'square',
        });
        break;

      case 'ghostSnare':
        // 短く控えめなゴーストノート
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 185,
          endFreq: 130,
          pitchDecaySec: 0.03,
          attackSec: 0.0015,
          releaseSec: 0.055,
          peakGain: 0.28 * safeVel,
        });
        this._scheduleNoise({
          time: safeTime,
          filterType: 'highpass',
          cutoffHz: 2800,
          q: 0.8,
          attackSec: 0.0015,
          releaseSec: 0.075,
          peakGain: 0.42 * safeVel,
          fallbackFreqHz: 2200,
          fallbackType: 'square',
        });
        break;

      case 'rim':
        // 高めの共鳴サイン波（920Hz → 640Hz）＋極短ノイズ
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 920,
          endFreq: 640,
          pitchDecaySec: 0.018,
          attackSec: 0.001,
          releaseSec: 0.042,
          peakGain: 0.72 * safeVel,
        });
        this._scheduleNoise({
          time: safeTime,
          filterType: 'bandpass',
          cutoffHz: 3200,
          q: 2.0,
          attackSec: 0.001,
          releaseSec: 0.022,
          peakGain: 0.34 * safeVel,
          fallbackFreqHz: 2600,
          fallbackType: 'triangle',
        });
        break;

      case 'closedHat':
        this._scheduleNoise({
          time: safeTime,
          filterType: 'highpass',
          cutoffHz: 7800,
          q: 1.0,
          attackSec: 0.0015,
          releaseSec: 0.04,
          peakGain: 0.52 * safeVel,
          fallbackFreqHz: 5200,
          fallbackType: 'square',
        });
        break;

      case 'pedalHat':
        this._scheduleNoise({
          time: safeTime,
          filterType: 'highpass',
          cutoffHz: 6200,
          q: 1.2,
          attackSec: 0.002,
          releaseSec: 0.055,
          peakGain: 0.56 * safeVel,
          fallbackFreqHz: 4400,
          fallbackType: 'square',
        });
        break;

      case 'openHat':
        this._scheduleNoise({
          time: safeTime,
          filterType: 'highpass',
          cutoffHz: 6800,
          q: 0.9,
          attackSec: 0.002,
          releaseSec: 0.22,
          peakGain: 0.58 * safeVel,
          fallbackFreqHz: 4800,
          fallbackType: 'square',
          isOpenHat: true,
        });
        break;

      case 'ride':
        // クリアなシマーノイズ＋金属ベル倍音
        this._scheduleNoise({
          time: safeTime,
          filterType: 'bandpass',
          cutoffHz: 6200,
          q: 1.4,
          attackSec: 0.002,
          releaseSec: 0.26,
          peakGain: 0.42 * safeVel,
          fallbackFreqHz: 5400,
          fallbackType: 'square',
        });
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 3150,
          endFreq: 2980,
          pitchDecaySec: 0.08,
          attackSec: 0.002,
          releaseSec: 0.22,
          peakGain: 0.18 * safeVel,
        });
        break;

      case 'crash':
        // 長めハイパスノイズ（500ms減衰）＋金属アタック
        this._scheduleNoise({
          time: safeTime,
          filterType: 'highpass',
          cutoffHz: 4600,
          q: 0.7,
          attackSec: 0.003,
          releaseSec: 0.5,
          peakGain: 0.68 * safeVel,
          fallbackFreqHz: 3800,
          fallbackType: 'square',
        });
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 2400,
          endFreq: 1650,
          pitchDecaySec: 0.06,
          attackSec: 0.002,
          releaseSec: 0.14,
          peakGain: 0.22 * safeVel,
        });
        break;

      case 'tomHigh':
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 210,
          endFreq: 140,
          pitchDecaySec: 0.08,
          attackSec: 0.002,
          releaseSec: 0.16,
          peakGain: 0.82 * safeVel,
        });
        break;

      case 'tomMid':
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 155,
          endFreq: 105,
          pitchDecaySec: 0.09,
          attackSec: 0.002,
          releaseSec: 0.18,
          peakGain: 0.84 * safeVel,
        });
        break;

      case 'tomLow':
        this._scheduleTone({
          time: safeTime,
          type: 'sine',
          startFreq: 110,
          endFreq: 72,
          pitchDecaySec: 0.11,
          attackSec: 0.002,
          releaseSec: 0.22,
          peakGain: 0.88 * safeVel,
        });
        break;

      case 'metroHigh':
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 1300,
          endFreq: 1300,
          pitchDecaySec: 0,
          attackSec: 0.0015,
          releaseSec: 0.036,
          peakGain: 0.88 * safeVel,
        });
        break;

      case 'metroLow':
        this._scheduleTone({
          time: safeTime,
          type: 'triangle',
          startFreq: 880,
          endFreq: 880,
          pitchDecaySec: 0,
          attackSec: 0.0015,
          releaseSec: 0.034,
          peakGain: 0.68 * safeVel,
        });
        break;

      default:
        break;
    }
  }

  // -------------------------------------------------------------------------
  // 内部合成プリミティブ
  // -------------------------------------------------------------------------

  /**
   * 共有ホワイトノイズバッファ（0.6秒）を AudioContext 単位でキャッシュ生成する。
   * createBuffer を持たない最小モック環境では null を返す。
   */
  _getOrCreateNoiseBuffer() {
    if (!this.audioContext || typeof this.audioContext.createBuffer !== 'function') {
      return null;
    }
    if (this._noiseBuffer && this._noiseBufferContext === this.audioContext) {
      return this._noiseBuffer;
    }

    const sampleRate = this.audioContext.sampleRate || 44100;
    const frameCount = Math.max(1, Math.floor(sampleRate * NOISE_BUFFER_SEC));
    const buffer = this.audioContext.createBuffer(1, frameCount, sampleRate);
    if (typeof buffer.getChannelData === 'function') {
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < frameCount; i += 1) {
        channel[i] = this._rng() * 2 - 1;
      }
    }

    this._noiseBuffer = buffer;
    this._noiseBufferContext = this.audioContext;
    return buffer;
  }

  /**
   * ロード済み生ドラムサンプルを AudioBufferSourceNode で再生予約する。
   * 該当サンプルが未ロードの場合は false を返し、呼び出し側でシンセ合成へフォールバックさせる。
   *
   * @param {number} time
   * @param {{ sampleKey: string, playbackRate: number }} spec
   * @param {number} velocity
   * @param {string} instrument
   * @returns {boolean}
   */
  _scheduleSample(time, spec, velocity, instrument) {
    if (
      this._sampleBuffersContext !== this.audioContext ||
      typeof this.audioContext.createBufferSource !== 'function'
    ) {
      return false;
    }
    const buffer = this._sampleBuffers.get(spec.sampleKey);
    if (!buffer) {
      return false;
    }

    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;
    if (spec.playbackRate !== 1 && source.playbackRate) {
      setAudioParam(source.playbackRate, spec.playbackRate, time);
    }

    const gainNode = this.audioContext.createGain();
    const peakGain = 0.50 + velocity * 0.65;
    setAudioParam(gainNode.gain, peakGain, time);

    source.connect(gainNode);
    gainNode.connect(this.drumMasterGain);

    this._registerActiveNode(source, gainNode, null, {
      isOpenHat: instrument === 'openHat',
      startTime: time,
      peakGain,
    });
    source.start(time);
    return true;
  }

  /**
   * 進行中または chokeTime 以前開始の openHat ノードを 25ms フェードアウト＋stop でチョークする。
   * @param {number} chokeTime
   */
  _chokeOpenHats(chokeTime) {
    for (const entry of Array.from(this._activeOpenHatEntries)) {
      if (entry.startTime <= chokeTime + 0.0005) {
        const { source, gainNode } = entry;
        const fadeEnd = chokeTime + HIHAT_CHOKE_FADE_SEC;
        if (gainNode && gainNode.gain) {
          if (typeof gainNode.gain.cancelScheduledValues === 'function') {
            gainNode.gain.cancelScheduledValues(chokeTime);
          }
          setAudioParam(gainNode.gain, Math.max(MIN_GAIN_RAMP, entry.peakGain * 0.6), chokeTime);
          rampAudioParamExp(gainNode.gain, MIN_GAIN_RAMP, fadeEnd);
        }
        if (source && typeof source.stop === 'function') {
          try {
            source.stop(chokeTime + HIHAT_CHOKE_STOP_SEC);
          } catch {
            // 既に停止済みの場合は無視
          }
        }
        this._activeOpenHatEntries.delete(entry);
      }
    }
  }

  /**
   * アクティブノードを管理セットへ登録し、再生終了時に自動解放する。
   */
  _registerActiveNode(source, gainNode, filterNode = null, meta = {}) {
    const entry = {
      source,
      gainNode,
      filterNode,
      isOpenHat: Boolean(meta.isOpenHat),
      startTime: Number.isFinite(meta.startTime) ? meta.startTime : 0,
      peakGain: Number.isFinite(meta.peakGain) ? meta.peakGain : 0.8,
    };
    this._activeNodes.add(entry);
    if (entry.isOpenHat) {
      this._activeOpenHatEntries.add(entry);
    }
    source.onended = () => {
      if (typeof source.disconnect === 'function') {
        try {
          source.disconnect();
        } catch {
          // 無視
        }
      }
      if (filterNode && typeof filterNode.disconnect === 'function') {
        try {
          filterNode.disconnect();
        } catch {
          // 無視
        }
      }
      if (gainNode && typeof gainNode.disconnect === 'function') {
        try {
          gainNode.disconnect();
        } catch {
          // 無視
        }
      }
      this._activeNodes.delete(entry);
      this._activeOpenHatEntries.delete(entry);
    };
    return entry;
  }

  /**
   * オシレーターベースの打音（ピッチエンベロープ＋音量エンベロープ）を予約する。
   */
  _scheduleTone({
    time,
    type = 'sine',
    startFreq,
    endFreq,
    pitchDecaySec = 0,
    attackSec = 0.002,
    releaseSec = 0.08,
    peakGain = 0.8,
    isOpenHat = false,
  }) {
    if (typeof this.audioContext.createOscillator !== 'function') {
      return;
    }
    const osc = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    osc.type = type;
    setAudioParam(osc.frequency, startFreq, time);
    if (pitchDecaySec > 0 && endFreq !== startFreq) {
      rampAudioParamExp(osc.frequency, endFreq, time + pitchDecaySec);
    }

    const attackEnd = time + attackSec;
    const stopTime = attackEnd + releaseSec;

    setAudioParam(gainNode.gain, MIN_GAIN_RAMP, time);
    rampAudioParamLinear(gainNode.gain, Math.max(MIN_GAIN_RAMP, peakGain), attackEnd);
    rampAudioParamExp(gainNode.gain, MIN_GAIN_RAMP, stopTime);

    osc.connect(gainNode);
    gainNode.connect(this.drumMasterGain);

    this._registerActiveNode(osc, gainNode, null, { isOpenHat, startTime: time, peakGain });
    osc.start(time);
    osc.stop(stopTime + 0.004);
  }

  /**
   * ホワイトノイズ＋フィルタベースの打音（スネアスナッピー／ハイハット／シンバル等）を予約する。
   * createBuffer / createBufferSource を持たない最小モック環境ではオシレーターへフォールバックする。
   */
  _scheduleNoise({
    time,
    filterType = 'highpass',
    cutoffHz = 6000,
    q = 1.0,
    attackSec = 0.002,
    releaseSec = 0.05,
    peakGain = 0.5,
    fallbackFreqHz = 4000,
    fallbackType = 'square',
    isOpenHat = false,
  }) {
    const noiseBuffer = this._getOrCreateNoiseBuffer();
    if (noiseBuffer && typeof this.audioContext.createBufferSource === 'function') {
      const source = this.audioContext.createBufferSource();
      source.buffer = noiseBuffer;

      const gainNode = this.audioContext.createGain();
      const attackEnd = time + attackSec;
      const stopTime = attackEnd + releaseSec;

      setAudioParam(gainNode.gain, MIN_GAIN_RAMP, time);
      rampAudioParamLinear(gainNode.gain, Math.max(MIN_GAIN_RAMP, peakGain), attackEnd);
      rampAudioParamExp(gainNode.gain, MIN_GAIN_RAMP, stopTime);

      let filterNode = null;
      if (typeof this.audioContext.createBiquadFilter === 'function') {
        filterNode = this.audioContext.createBiquadFilter();
        filterNode.type = filterType;
        setAudioParam(filterNode.frequency, cutoffHz, time);
        setAudioParam(filterNode.Q, q, time);
        source.connect(filterNode);
        filterNode.connect(gainNode);
      } else {
        source.connect(gainNode);
      }
      gainNode.connect(this.drumMasterGain);

      this._registerActiveNode(source, gainNode, filterNode, { isOpenHat, startTime: time, peakGain });
      source.start(time);
      source.stop(stopTime + 0.004);
      return;
    }

    // 最小モック環境向けフォールバック（高域オシレーターで安全に発音）
    this._scheduleTone({
      time,
      type: fallbackType,
      startFreq: fallbackFreqHz,
      endFreq: fallbackFreqHz,
      pitchDecaySec: 0,
      attackSec,
      releaseSec,
      peakGain: peakGain * 0.65,
      isOpenHat,
    });
  }
}
