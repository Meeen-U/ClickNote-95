/**
 * ClickNote 95 テンポトレーナー（段階的昇速ロジック）
 *
 * 【仕組み（段階的テンポアップと小節境界同期）】
 * 1. 小節境界での安全なテンポ遷移:
 *    演奏の途中で拍の真っ最中に突然テンポが変わるとリズムが崩れて練習にならないため、
 *    昇速間隔の単位が「小節（bars）」であっても「秒（seconds）」であっても、
 *    実際の BPM 切り替えは必ず「次の小節の1拍目（barNumber の頭）」で行う。
 *    秒指定時は「現在の BPM 段階が始まった時刻（stageStartTime）から指定秒数以上経過した後に迎える
 *    最初の小節頭」で次の段階へ昇速する。
 *
 * 2. 最終 BPM 段階の1間隔維持と完走自動停止:
 *    目標の終了 BPM（endBpm）に到達した瞬間に止まってしまうと、目標テンポでの練習ができない。
 *    そのため、endBpm に到達した段階も指定された1間隔（N小節またはN秒後の小節末）をしっかり鳴らし切り、
 *    その次の小節頭を迎えたタイミングで「完走（completed: true）」を通知して自動停止させる。
 *
 * 3. 昇速専用設計と将来の拡張を見据えた mode 構造:
 *    現バージョンでは基礎練習で最も需要が高い昇速専用（mode: 'ramp-up'、常に startBpm < endBpm）として
 *    直感的で破綻のない設定制約を保証しつつ、将来的な減速モード（'ramp-down'）やランダム／階段状などの
 *    不規則トレーニング拡張を見据えて設定オブジェクトに `mode` フィールドを持たせている。
 */

// 開始 BPM の設定可能範囲と初期値（常に endBpm より少なくとも 1 小さい値を取れるよう上限は 299）
export const MIN_TRAINER_START_BPM = 20;
export const MAX_TRAINER_START_BPM = 299;
export const DEFAULT_TRAINER_START_BPM = 80;

// 終了 BPM の設定可能範囲と初期値（常に startBpm より少なくとも 1 大きい値を取れるよう下限は 21）
export const MIN_TRAINER_END_BPM = 21;
export const MAX_TRAINER_END_BPM = 300;
export const DEFAULT_TRAINER_END_BPM = 120;

// 1段階あたりの昇速ステップ幅（BPM）の設定可能範囲と初期値
export const MIN_TRAINER_STEP_BPM = 1;
export const MAX_TRAINER_STEP_BPM = 100;
export const DEFAULT_TRAINER_STEP_BPM = 4;

// 昇速間隔の単位定義（小節単位 / 秒単位）と初期値
export const TRAINER_INTERVAL_UNITS = Object.freeze({
  BARS: 'bars',
  SECONDS: 'seconds',
});
export const DEFAULT_TRAINER_INTERVAL_UNIT = TRAINER_INTERVAL_UNITS.BARS;

// 小節単位の間隔の設定可能範囲と初期値
export const MIN_TRAINER_INTERVAL_BARS = 1;
export const MAX_TRAINER_INTERVAL_BARS = 64;
export const DEFAULT_TRAINER_INTERVAL_BARS = 4;

// 秒単位の間隔の設定可能範囲と初期値
export const MIN_TRAINER_INTERVAL_SECONDS = 5;
export const MAX_TRAINER_INTERVAL_SECONDS = 600;
export const DEFAULT_TRAINER_INTERVAL_SECONDS = 30;

// トレーナー動作モード定義（現在は昇速専用、将来の減速・不規則モード拡張用の識別子）
export const TRAINER_MODES = Object.freeze({
  RAMP_UP: 'ramp-up',
});
export const DEFAULT_TRAINER_MODE = TRAINER_MODES.RAMP_UP;

// 秒単位の経過判定における浮動小数点演算誤差の吸収マージン（例: 0.5s * 60 = 29.999999999999996s 対策）
const TIME_EPSILON_SEC = 1e-6;

/**
 * 入力値を検証し、有効な数値であれば四捨五入した整数で [min, max] にクランプする。
 * null / 空文字 / undefined / boolean / NaN / Infinity などの不正値は fallback をクランプして返す。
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
 * テンポトレーナーの設定値を検証・正規化し、常に安全な整数範囲および昇速制約（startBpm < endBpm）を満たす設定オブジェクトを返す。
 *
 * @param {object} [rawConfig={}] 入力された設定（部分指定や文字列・不正値を含む可能性あり）
 * @param {object} [options={}] 正規化オプション
 * @param {object} [options.fallbackConfig] 不正値入力時に参照するフォールバック設定（省略時はデフォルト定数）
 * @param {'startBpm'|'endBpm'} [options.priorityField='startBpm'] startBpm >= endBpm となった際にどちらの入力値を優先して他方を補正するか
 * @returns {{
 *   enabled: boolean,
 *   mode: string,
 *   startBpm: number,
 *   endBpm: number,
 *   stepBpm: number,
 *   intervalUnit: 'bars'|'seconds',
 *   intervalBars: number,
 *   intervalSeconds: number
 * }}
 */
export function normalizeTrainerConfig(rawConfig = {}, options = {}) {
  const safeRaw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const fb = options?.fallbackConfig && typeof options.fallbackConfig === 'object'
    ? options.fallbackConfig
    : null;
  const priorityField = options?.priorityField === 'endBpm' ? 'endBpm' : 'startBpm';

  // 各数値パラメータのフォールバック値を先に安全な整数として確定させる
  const fbStartBpm = sanitizeClampedInt(
    fb?.startBpm,
    MIN_TRAINER_START_BPM,
    MAX_TRAINER_START_BPM,
    DEFAULT_TRAINER_START_BPM
  );
  const fbEndBpm = sanitizeClampedInt(
    fb?.endBpm,
    MIN_TRAINER_END_BPM,
    MAX_TRAINER_END_BPM,
    DEFAULT_TRAINER_END_BPM
  );
  const fbStepBpm = sanitizeClampedInt(
    fb?.stepBpm,
    MIN_TRAINER_STEP_BPM,
    MAX_TRAINER_STEP_BPM,
    DEFAULT_TRAINER_STEP_BPM
  );
  const fbIntervalBars = sanitizeClampedInt(
    fb?.intervalBars,
    MIN_TRAINER_INTERVAL_BARS,
    MAX_TRAINER_INTERVAL_BARS,
    DEFAULT_TRAINER_INTERVAL_BARS
  );
  const fbIntervalSeconds = sanitizeClampedInt(
    fb?.intervalSeconds,
    MIN_TRAINER_INTERVAL_SECONDS,
    MAX_TRAINER_INTERVAL_SECONDS,
    DEFAULT_TRAINER_INTERVAL_SECONDS
  );

  let startBpm = sanitizeClampedInt(
    safeRaw.startBpm,
    MIN_TRAINER_START_BPM,
    MAX_TRAINER_START_BPM,
    fbStartBpm
  );
  let endBpm = sanitizeClampedInt(
    safeRaw.endBpm,
    MIN_TRAINER_END_BPM,
    MAX_TRAINER_END_BPM,
    fbEndBpm
  );
  const stepBpm = sanitizeClampedInt(
    safeRaw.stepBpm,
    MIN_TRAINER_STEP_BPM,
    MAX_TRAINER_STEP_BPM,
    fbStepBpm
  );
  const intervalBars = sanitizeClampedInt(
    safeRaw.intervalBars,
    MIN_TRAINER_INTERVAL_BARS,
    MAX_TRAINER_INTERVAL_BARS,
    fbIntervalBars
  );
  const intervalSeconds = sanitizeClampedInt(
    safeRaw.intervalSeconds,
    MIN_TRAINER_INTERVAL_SECONDS,
    MAX_TRAINER_INTERVAL_SECONDS,
    fbIntervalSeconds
  );

  // 昇速制約（startBpm < endBpm）の保証: ユーザーが操作した側のフィールドを優先し、もう一方を ±1 へ押し出す
  if (priorityField === 'endBpm') {
    if (startBpm >= endBpm) {
      startBpm = Math.max(MIN_TRAINER_START_BPM, endBpm - 1);
    }
  } else if (endBpm <= startBpm) {
    endBpm = Math.min(MAX_TRAINER_END_BPM, startBpm + 1);
  }

  // 間隔単位は 'bars' または 'seconds' のみ許可する
  const fbUnit = (
    fb?.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS
    || fb?.intervalUnit === TRAINER_INTERVAL_UNITS.BARS
  )
    ? fb.intervalUnit
    : DEFAULT_TRAINER_INTERVAL_UNIT;

  const intervalUnit = (
    safeRaw.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS
    || safeRaw.intervalUnit === TRAINER_INTERVAL_UNITS.BARS
  )
    ? safeRaw.intervalUnit
    : fbUnit;

  // enabled は明示的な boolean 指定がある場合のみ採用し、それ以外はフォールバックの真偽値とする
  const enabled = typeof safeRaw.enabled === 'boolean'
    ? safeRaw.enabled
    : Boolean(fb?.enabled);

  return {
    enabled,
    mode: DEFAULT_TRAINER_MODE,
    startBpm,
    endBpm,
    stepBpm,
    intervalUnit,
    intervalBars,
    intervalSeconds,
  };
}

/**
 * 現在の段階 BPM とトレーナー設定から、次の段階の BPM を算出する。
 * ステップ幅を加算した結果が endBpm を超える端数ケースでも、必ず endBpm で頭打ちにする。
 *
 * @param {number} currentBpm 現在の段階 BPM
 * @param {{ mode?: string, endBpm: number, stepBpm: number }} config 正規化済みトレーナー設定
 * @returns {number} 次段階の BPM
 */
export function computeNextTrainerBpm(currentBpm, config) {
  // 現時点は昇速モード（ramp-up）専用。将来別モードが追加された場合はここで分岐する
  if (!config || config.mode === TRAINER_MODES.RAMP_UP || config.mode === undefined) {
    return Math.min(config.endBpm, currentBpm + config.stepBpm);
  }
  return Math.min(config.endBpm, currentBpm + config.stepBpm);
}

/**
 * テンポトレーナーのセッション進行状態（現在の段階 BPM・開始小節・開始時刻・完走フラグ）を管理するクラス。
 */
export class TempoTrainer {
  /**
   * @param {object} [config={}] 初期設定
   */
  constructor(config = {}) {
    this._config = normalizeTrainerConfig(config);
    this._active = false;
    this._completed = false;
    this._stageBpm = this._config.startBpm;
    this._stageStartBar = 1;
    this._stageStartTime = 0;
    this.reset();
  }

  /**
   * 現在の設定オブジェクトの浅いコピーを返す。
   * @returns { ReturnType<typeof normalizeTrainerConfig> }
   */
  getConfig() {
    return { ...this._config };
  }

  /**
   * 設定を部分更新して正規化する。設定変更時は完走表示フラグをクリアし、非稼働中は段階 BPM も開始 BPM に合わせる。
   *
   * @param {object} [partialConfig={}] 更新したい設定項目
   * @param {object} [options={}] 正規化オプション（priorityField など）
   * @returns { ReturnType<typeof normalizeTrainerConfig> } 更新後の設定コピー
   */
  configure(partialConfig = {}, options = {}) {
    const safePartial = partialConfig && typeof partialConfig === 'object' ? partialConfig : {};
    this._config = normalizeTrainerConfig(
      { ...this._config, ...safePartial },
      { fallbackConfig: this._config, priorityField: options?.priorityField }
    );
    this._completed = false;
    if (!this._active) {
      this._stageBpm = this._config.startBpm;
    }
    return this.getConfig();
  }

  /**
   * テンポトレーナーの有効／無効を切り替える。無効化時は稼働・完走状態もリセットする。
   *
   * @param {boolean} enabled
   * @returns {boolean} 反映後の有効状態
   */
  setEnabled(enabled) {
    this._config.enabled = Boolean(enabled);
    if (!this._config.enabled) {
      this._active = false;
      this._completed = false;
    }
    return this._config.enabled;
  }

  /**
   * テンポトレーナーが有効かどうかを返す。
   * @returns {boolean}
   */
  isEnabled() {
    return this._config.enabled;
  }

  /**
   * 設定されている開始 BPM を返す。
   * @returns {number}
   */
  getStartBpm() {
    return this._config.startBpm;
  }

  /**
   * 設定されている終了 BPM を返す。
   * @returns {number}
   */
  getEndBpm() {
    return this._config.endBpm;
  }

  /**
   * 直前のセッションが終了 BPM まで完走して自動停止した状態かどうかを返す。
   * @returns {boolean}
   */
  isCompleted() {
    return this._completed;
  }

  /**
   * 現在スケジューラ上で進行している BPM 段階のスナップショットを返す。
   * @returns {{ stageBpm: number, stageStartBar: number, stageStartTime: number }}
   */
  getStageSnapshot() {
    return {
      stageBpm: this._stageBpm,
      stageStartBar: this._stageStartBar,
      stageStartTime: this._stageStartTime,
    };
  }

  /**
   * セッションの進行状態を初期状態（非稼働・未完走・1小節目・開始BPM）に戻す。
   */
  reset() {
    this._active = false;
    this._completed = false;
    this._stageBpm = this._config.startBpm;
    this._stageStartBar = 1;
    this._stageStartTime = 0;
  }

  /**
   * 新しい再生セッションを開始し、初回段階（開始 BPM・1小節目）として初期化する。
   *
   * @param {number} [startTimeSec=0] 1小節目1拍目の開始予定時刻（AudioContext秒）
   * @returns {number} セッション開始時の BPM（startBpm）
   */
  startSession(startTimeSec = 0) {
    this._active = true;
    this._completed = false;
    this._stageBpm = this._config.startBpm;
    this._stageStartBar = 1;
    this._stageStartTime = startTimeSec;
    return this._stageBpm;
  }

  /**
   * 再生セッションを終了する。完走終了時は段階 BPM を終了 BPM に確定させる。
   *
   * @param {object} [options={}]
   * @param {boolean} [options.completed=false] 終了 BPM まで鳴らし切って完走したかどうか
   */
  stopSession({ completed = false } = {}) {
    this._active = false;
    this._completed = Boolean(completed);
    if (this._completed) {
      this._stageBpm = this._config.endBpm;
    }
  }

  /**
   * 各小節の1拍目を予約するタイミングで呼び出し、その小節の適用 BPM・昇速有無・完走到達を判定する。
   *
   * @param {number} barNumber これから予約する小節番号（1始まり）
   * @param {number} [barStartTimeSec=0] その小節の1拍目の発音予定時刻（AudioContext秒）
   * @returns {{
   *   enabled: boolean,
   *   bpm: number|null,
   *   steppedUp: boolean,
   *   isFinalStage: boolean,
   *   completed: boolean
   * }}
   */
  evaluateBarStart(barNumber, barStartTimeSec = 0) {
    if (!this._config.enabled) {
      return {
        enabled: false,
        bpm: null,
        steppedUp: false,
        isFinalStage: false,
        completed: false,
      };
    }

    // セッション未開始または1小節目の場合は開始 BPM 段階として初期化する
    if (!this._active || barNumber <= 1) {
      this._active = true;
      this._completed = false;
      this._stageBpm = this._config.startBpm;
      this._stageStartBar = 1;
      this._stageStartTime = barStartTimeSec;
      return {
        enabled: true,
        bpm: this._stageBpm,
        steppedUp: false,
        isFinalStage: this._stageBpm >= this._config.endBpm,
        completed: false,
      };
    }

    // 現在の段階を開始してから指定間隔（N小節 または N秒）が経過したかを判定する
    const isIntervalReached = this._config.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS
      ? (barStartTimeSec - this._stageStartTime + TIME_EPSILON_SEC) >= this._config.intervalSeconds
      : (barNumber - this._stageStartBar) >= this._config.intervalBars;

    // まだ現在の段階の間隔を満たしていない場合は同じ BPM を継続する
    if (!isIntervalReached) {
      return {
        enabled: true,
        bpm: this._stageBpm,
        steppedUp: false,
        isFinalStage: this._stageBpm >= this._config.endBpm,
        completed: false,
      };
    }

    // 既に最終 BPM（endBpm）段階にあり、その1間隔を鳴らし切った場合は完走を通知する
    if (this._stageBpm >= this._config.endBpm) {
      return {
        enabled: true,
        bpm: this._config.endBpm,
        steppedUp: false,
        isFinalStage: true,
        completed: true,
      };
    }

    // 次の段階へ昇速し、新しい段階の起点小節・起点時刻を記録する
    this._stageBpm = computeNextTrainerBpm(this._stageBpm, this._config);
    this._stageStartBar = barNumber;
    this._stageStartTime = barStartTimeSec;

    return {
      enabled: true,
      bpm: this._stageBpm,
      steppedUp: true,
      isFinalStage: this._stageBpm >= this._config.endBpm,
      completed: false,
    };
  }

  /**
   * UI 表示用の現在ステータス情報（状態識別子・日本語ラベル・残り小節／残り秒）を生成する。
   * 先読みスケジューラと実際の発音時刻のズレを吸収するため、外部（エンジン側）から現在発音中の段階情報を渡せるようにしている。
   *
   * @param {object} [context={}]
   * @param {boolean} [context.isPlaying=false] エンジンが再生中かどうか
   * @param {number} [context.currentBar=1] 現在発音中の小節番号
   * @param {number} [context.currentTimeSec=0] 現在の AudioContext 時刻（秒）
   * @param {number} [context.stageBpm] 現在発音中の段階 BPM
   * @param {number} [context.stageStartBar] 現在発音中の段階が始まった小節番号
   * @param {number} [context.stageStartTime] 現在発音中の段階が始まった時刻（秒）
   * @returns {{
   *   state: 'off'|'standby'|'running'|'final'|'completed',
   *   label: string,
   *   currentBpm: number,
   *   remainingBars: number|null,
   *   remainingSeconds: number|null
   * }}
   */
  getStatus(context = {}) {
    const {
      isPlaying = false,
      currentBar = 1,
      currentTimeSec = 0,
      stageBpm = this._stageBpm,
      stageStartBar = this._stageStartBar,
      stageStartTime = this._stageStartTime,
    } = context;

    if (!this._config.enabled) {
      return {
        state: 'off',
        label: '状態: OFF',
        currentBpm: stageBpm,
        remainingBars: null,
        remainingSeconds: null,
      };
    }

    if (!isPlaying && this._completed) {
      return {
        state: 'completed',
        label: `完走 (${this._config.endBpm} BPM)`,
        currentBpm: this._config.endBpm,
        remainingBars: null,
        remainingSeconds: null,
      };
    }

    if (!isPlaying && !this._completed) {
      return {
        state: 'standby',
        label: `待機 (${this._config.startBpm}→${this._config.endBpm})`,
        currentBpm: this._config.startBpm,
        remainingBars: null,
        remainingSeconds: null,
      };
    }

    // 再生中のステータス算出（通常昇速中 vs 最終 BPM 維持中）
    const isFinal = stageBpm >= this._config.endBpm;
    const state = isFinal ? 'final' : 'running';
    const prefix = isFinal ? '最終維持' : '進行中';

    if (this._config.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS) {
      const elapsedSec = Math.max(0, currentTimeSec - stageStartTime);
      const rawRemain = this._config.intervalSeconds - elapsedSec;
      const remainingSeconds = rawRemain > TIME_EPSILON_SEC ? Math.ceil(rawRemain) : 0;
      const label = remainingSeconds > 0
        ? `${prefix} (あと${remainingSeconds}秒)`
        : (isFinal ? '最終維持 (小節末で完走)' : '進行中 (次小節で昇速)');

      return {
        state,
        label,
        currentBpm: stageBpm,
        remainingBars: null,
        remainingSeconds,
      };
    }

    // 小節単位の残り小節数（その小節を演奏し終えるまで最低 1 小節と表示する）
    const elapsedBars = Math.max(0, currentBar - stageStartBar);
    const remainingBars = Math.max(1, this._config.intervalBars - elapsedBars);

    return {
      state,
      label: `${prefix} (あと${remainingBars}小節)`,
      currentBpm: stageBpm,
      remainingBars,
      remainingSeconds: null,
    };
  }
}
