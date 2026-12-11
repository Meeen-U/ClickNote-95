/**
 * ClickNote 95 消音小節（リズムキープ練習用ミュートサイクル制御）
 *
 * 【仕組み（鳴らす小節→無音小節の周期計算）】
 * 1. 周期（サイクル）構造:
 *    演奏者の体内タイム感（リズムキープ力）を鍛えるため、
 *    「クリック音を鳴らす小節（soundBars）」と「クリック音を完全に消す無音小節（silentBars）」を
 *    1周期 `cycleLength = soundBars + silentBars` として交互に繰り返す。
 *    周期の起点小節（`_cycleOriginBar`）からのオフセット `barOffset = barNumber - _cycleOriginBar` に対し、
 *    `posInCycle = barOffset % cycleLength` が `0 〜 soundBars - 1` なら「鳴らす期間（sound）」、
 *    `soundBars 〜 cycleLength - 1` なら「無音期間（silent）」と判定する。
 *    無音期間中は拍インジケーターも消灯しつつ、内部の拍・小節カウント進行は止めずに進めることで、
 *    次の「鳴らす小節」の1拍目（復帰拍）で自分の演奏がジャストで合っているかを答え合わせできる。
 *
 * 2. 再生中の OFF → ON 切り替え時の安全な小節頭開始（pending フェーズ）:
 *    小節の途中（例: 3小節目の3拍目）で消音小節を OFF から ON に切り替えた際、
 *    即座にその小節を1小節目としてカウントしたり突然無音にしたりすると拍感覚が崩れてしまう。
 *    そのため再生中に有効化された場合は「次の小節頭（例: 4小節目）」を `_cycleOriginBar` に設定し、
 *    現在の小節が終わるまでの残り拍（`barOffset < 0`）は `phase: 'pending'`（通常発音・次小節から開始）として扱う。
 *
 * 3. 将来の実績・バッジ連携を見据えた完了サイクル数（completedCycles）算出:
 *    `Math.floor(barOffset / cycleLength)` により「鳴らす小節＋無音小節の1セットを何回完走したか」を
 *    `completedCycles` として常に純粋関数で算出する。これにより将来の練習記録・実績システム（優先順位2の
 *    消音小節チャレンジ系バッジ10など）からも同じ評価結果を参照してサイクル達成数を正確に集計できる。
 */

// 「鳴らす小節数」の設定可能範囲と初期値
export const MIN_SOUND_BARS = 1;
export const MAX_SOUND_BARS = 64;
export const DEFAULT_SOUND_BARS = 2;

// 「無音小節数」の設定可能範囲と初期値
export const MIN_SILENT_BARS = 1;
export const MAX_SILENT_BARS = 64;
export const DEFAULT_SILENT_BARS = 2;

/**
 * 入力値を検証し、有効な数値であれば四捨五入した整数で [min, max] にクランプする。
 * null / undefined / 空文字・空白文字列 / boolean / NaN / Infinity などの不正値は fallback をクランプして返す。
 *
 * @param {unknown} value 検証対象の値
 * @param {number} min 許容最小値
 * @param {number} max 許容最大値
 * @param {number} fallback 不正値時のフォールバック値
 * @returns {number}
 */
function sanitizeClampedInt(value, min, max, fallback) {
  if (
    value === null
    || value === undefined
    || typeof value === 'boolean'
    || (typeof value === 'string' && value.trim() === '')
  ) {
    const fbNum = Number(fallback);
    const safeFb = Number.isFinite(fbNum) ? Math.round(fbNum) : min;
    return Math.min(max, Math.max(min, safeFb));
  }

  const num = Number(value);
  if (!Number.isFinite(num)) {
    const fbNum = Number(fallback);
    const safeFb = Number.isFinite(fbNum) ? Math.round(fbNum) : min;
    return Math.min(max, Math.max(min, safeFb));
  }

  const rounded = Math.round(num);
  return Math.min(max, Math.max(min, rounded));
}

/**
 * 消音小節の設定値を検証・正規化し、常に安全な整数範囲（1〜64）を満たす設定オブジェクトを返す。
 *
 * @param {object} [rawConfig={}] 入力された設定（部分指定や文字列・不正値を含む可能性あり）
 * @param {object} [options={}] 正規化オプション
 * @param {object} [options.fallbackConfig] 不正値入力時に参照するフォールバック設定（省略時はデフォルト定数）
 * @returns {{
 *   enabled: boolean,
 *   soundBars: number,
 *   silentBars: number
 * }}
 */
export function normalizeMuteBarsConfig(rawConfig = {}, options = {}) {
  const safeRaw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const fb = options?.fallbackConfig && typeof options.fallbackConfig === 'object'
    ? options.fallbackConfig
    : null;

  const fbSoundBars = sanitizeClampedInt(
    fb?.soundBars,
    MIN_SOUND_BARS,
    MAX_SOUND_BARS,
    DEFAULT_SOUND_BARS
  );
  const fbSilentBars = sanitizeClampedInt(
    fb?.silentBars,
    MIN_SILENT_BARS,
    MAX_SILENT_BARS,
    DEFAULT_SILENT_BARS
  );

  const soundBars = sanitizeClampedInt(
    safeRaw.soundBars,
    MIN_SOUND_BARS,
    MAX_SOUND_BARS,
    fbSoundBars
  );
  const silentBars = sanitizeClampedInt(
    safeRaw.silentBars,
    MIN_SILENT_BARS,
    MAX_SILENT_BARS,
    fbSilentBars
  );

  // enabled は明示的な boolean 指定がある場合のみ採用し、それ以外はフォールバックの真偽値とする
  const enabled = typeof safeRaw.enabled === 'boolean'
    ? safeRaw.enabled
    : Boolean(fb?.enabled);

  return {
    enabled,
    soundBars,
    silentBars,
  };
}

/**
 * 周期起点小節からの小節オフセットと設定（soundBars / silentBars）から、
 * その小節のフェーズ（pending / sound / silent）・消音有無・フェーズ内進行小節数・完了サイクル数を算出する純粋関数。
 *
 * @param {number} barOffsetFromCycleStart 周期起点小節からのオフセット（0 が周期の1小節目、負数は開始待ち）
 * @param {{ soundBars: number, silentBars: number }} config 正規化済みの鳴らす小節数・無音小節数
 * @returns {{
 *   phase: 'pending'|'sound'|'silent',
 *   isMuted: boolean,
 *   stepInPhase: number,
 *   phaseTotalBars: number,
 *   completedCycles: number
 * }}
 */
export function evaluateMuteCycleBar(barOffsetFromCycleStart, config) {
  const soundBars = config.soundBars;
  const silentBars = config.silentBars;

  // 再生途中に OFF→ON へ切り替え、次の小節頭（周期起点）を待っている現小節の残り拍は通常発音とする
  if (barOffsetFromCycleStart < 0) {
    return {
      phase: 'pending',
      isMuted: false,
      stepInPhase: 0,
      phaseTotalBars: soundBars,
      completedCycles: 0,
    };
  }

  const cycleLength = soundBars + silentBars;
  const completedCycles = Math.floor(barOffsetFromCycleStart / cycleLength);
  const posInCycle = barOffsetFromCycleStart % cycleLength;

  if (posInCycle < soundBars) {
    return {
      phase: 'sound',
      isMuted: false,
      stepInPhase: posInCycle + 1,
      phaseTotalBars: soundBars,
      completedCycles,
    };
  }

  return {
    phase: 'silent',
    isMuted: true,
    stepInPhase: (posInCycle - soundBars) + 1,
    phaseTotalBars: silentBars,
    completedCycles,
  };
}

/**
 * 消音小節の設定状態と再生セッション中の周期起点小節を管理するコントローラクラス。
 */
export class MuteBarsController {
  /**
   * @param {object} [config={}] 初期設定
   */
  constructor(config = {}) {
    this._config = normalizeMuteBarsConfig(config);
    this._cycleOriginBar = 1;
    this._active = false;
  }

  /**
   * 現在の設定オブジェクトの浅いコピーを返す。
   * @returns {{ enabled: boolean, soundBars: number, silentBars: number }}
   */
  getConfig() {
    return { ...this._config };
  }

  /**
   * 設定を部分更新して正規化する。
   *
   * @param {object} [partialConfig={}] 更新したい設定項目
   * @returns {{ enabled: boolean, soundBars: number, silentBars: number }} 更新後の設定コピー
   */
  configure(partialConfig = {}) {
    const safePartial = partialConfig && typeof partialConfig === 'object' ? partialConfig : {};
    this._config = normalizeMuteBarsConfig(
      { ...this._config, ...safePartial },
      { fallbackConfig: this._config }
    );
    return this.getConfig();
  }

  /**
   * 消音小節が有効かどうかを返す。
   * @returns {boolean}
   */
  isEnabled() {
    return this._config.enabled;
  }

  /**
   * 設定されている「鳴らす小節数」を返す。
   * @returns {number}
   */
  getSoundBars() {
    return this._config.soundBars;
  }

  /**
   * 設定されている「無音小節数」を返す。
   * @returns {number}
   */
  getSilentBars() {
    return this._config.silentBars;
  }

  /**
   * 現在のサイクルの起点小節番号（1始まり）を返す。
   * @returns {number}
   */
  getCycleOriginBar() {
    return this._cycleOriginBar;
  }

  /**
   * セッション状態と周期起点小節を初期状態（非稼働・1小節目）にリセットする。
   */
  reset() {
    this._active = false;
    this._cycleOriginBar = 1;
  }

  /**
   * 再生セッション開始時に呼び出し、周期起点小節を設定する。
   *
   * @param {number} [startBar=1] サイクルを開始する小節番号（1始まり）
   */
  startSession(startBar = 1) {
    this._active = true;
    this._cycleOriginBar = Math.max(1, Math.floor(startBar));
  }

  /**
   * 再生セッション停止時に呼び出し、稼働フラグを解除して周期起点小節を 1 に戻す。
   */
  stopSession() {
    this._active = false;
    this._cycleOriginBar = 1;
  }

  /**
   * 消音小節の ON / OFF を切り替える。
   * 再生中に OFF → ON へ切り替えた場合は、リズムが途切れないよう指定された次小節頭（nextCycleStartBar）を周期起点にする。
   *
   * @param {boolean} enabled 有効化するなら true
   * @param {object} [options={}]
   * @param {boolean} [options.isPlaying=false] 現在エンジンが再生中かどうか
   * @param {number} [options.nextCycleStartBar=1] 再生中に有効化した際の周期開始小節番号
   * @returns {boolean} 反映後の有効状態
   */
  setEnabled(enabled, options = {}) {
    const { isPlaying = false, nextCycleStartBar = 1 } = options;
    const nextEnabled = Boolean(enabled);
    const wasEnabled = this._config.enabled;
    this._config.enabled = nextEnabled;

    if (nextEnabled && !wasEnabled) {
      if (isPlaying) {
        this._active = true;
        this._cycleOriginBar = Math.max(1, Math.floor(nextCycleStartBar));
      } else {
        this._cycleOriginBar = 1;
      }
    }

    return this._config.enabled;
  }

  /**
   * 指定された小節番号における消音判定およびサイクル進行状態を評価する。
   *
   * @param {number} barNumber 評価対象の小節番号（1始まり）
   * @returns {{
   *   enabled: boolean,
   *   phase: 'off'|'pending'|'sound'|'silent',
   *   isMuted: boolean,
   *   stepInPhase: number,
   *   phaseTotalBars: number,
   *   completedCycles: number
   * }}
   */
  evaluateBar(barNumber) {
    if (!this._config.enabled) {
      return {
        enabled: false,
        phase: 'off',
        isMuted: false,
        stepInPhase: 0,
        phaseTotalBars: 0,
        completedCycles: 0,
      };
    }

    const ev = evaluateMuteCycleBar(barNumber - this._cycleOriginBar, this._config);
    return {
      enabled: true,
      ...ev,
    };
  }

  /**
   * UI（グループボックス内の状態バッジおよび下部ステータスバー）表示用の現在ステータスを生成する。
   *
   * @param {object} [context={}]
   * @param {boolean} [context.isPlaying=false] エンジンが現在再生中かどうか
   * @param {number} [context.currentBar=1] 現在発音位置の小節番号（1始まり）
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
  getStatus(context = {}) {
    const { isPlaying = false, currentBar = 1 } = context;
    const { enabled, soundBars, silentBars } = this._config;

    if (!enabled) {
      return {
        state: 'off',
        isMuted: false,
        groupLabel: '状態: OFF',
        statusBarLabel: '消音小節: OFF',
        stepInPhase: null,
        phaseTotalBars: null,
        completedCycles: 0,
      };
    }

    if (!isPlaying) {
      return {
        state: 'standby',
        isMuted: false,
        groupLabel: `待機 (鳴${soundBars} / 無${silentBars})`,
        statusBarLabel: `消音小節: ON (${soundBars}/${silentBars})`,
        stepInPhase: null,
        phaseTotalBars: null,
        completedCycles: 0,
      };
    }

    const ev = evaluateMuteCycleBar(currentBar - this._cycleOriginBar, this._config);

    if (ev.phase === 'pending') {
      return {
        state: 'pending',
        isMuted: false,
        groupLabel: '次小節から開始',
        statusBarLabel: '消音小節: 次小節から',
        stepInPhase: 0,
        phaseTotalBars: soundBars,
        completedCycles: 0,
      };
    }

    if (ev.phase === 'sound') {
      return {
        state: 'sound',
        isMuted: false,
        groupLabel: `鳴 (${ev.stepInPhase}/${ev.phaseTotalBars}小節)`,
        statusBarLabel: `消音小節: 鳴 (${ev.stepInPhase}/${ev.phaseTotalBars})`,
        stepInPhase: ev.stepInPhase,
        phaseTotalBars: ev.phaseTotalBars,
        completedCycles: ev.completedCycles,
      };
    }

    return {
      state: 'silent',
      isMuted: true,
      groupLabel: `無音 (${ev.stepInPhase}/${ev.phaseTotalBars}小節)`,
      statusBarLabel: `消音小節: 無音 (${ev.stepInPhase}/${ev.phaseTotalBars})`,
      stepInPhase: ev.stepInPhase,
      phaseTotalBars: ev.phaseTotalBars,
      completedCycles: ev.completedCycles,
    };
  }
}
