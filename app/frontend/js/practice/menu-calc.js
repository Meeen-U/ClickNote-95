/**
 * ClickNote 95 練習メニュー計算・定数・正規化モジュール（DOM 非依存）
 *
 * docs/sprint-7-decisions.md 第4章・第5章の確定仕様に完全一致させる。
 * - 時間フォーマットは practice-tracker.js の formatPracticeDuration を再利用する。
 * - 拍子・細分・スウィング判定は metronome-engine.js を再利用する。
 * - ドラムパターン全40種および拍子互換判定は drum-patterns.js を再利用する。
 */

import {
  DEFAULT_DRUM_PATTERN_ID,
  DRUM_PATTERNS,
  getDefaultPatternForTimeSignature,
  getDrumPattern,
  hasDrumPattern,
  isPatternCompatibleWithTimeSignature,
} from '../audio/drum-patterns.js';
import {
  DEFAULT_SUBDIVISION,
  DEFAULT_TIME_SIGNATURE,
  getTimeSignatureConfig,
  isSubdivisionAllowed,
  isSwingApplicable,
  normalizeSubdivisionForTimeSignature,
} from '../audio/metronome-engine.js';
import { formatPracticeDuration } from './practice-tracker.js';

// ---------------------------------------------------------------------------
// 定数定義（docs/sprint-7-decisions.md 準拠）
// ---------------------------------------------------------------------------

export const MAX_MENU_STEPS = 50;

export const MENU_NAME_MIN_LEN = 1;
export const MENU_NAME_MAX_LEN = 100;

export const STEP_NAME_MIN_LEN = 1;
export const STEP_NAME_MAX_LEN = 100;
export const STEP_MEMO_MAX_LEN = 500;

export const SONG_TITLE_MIN_LEN = 1;
export const SONG_TITLE_MAX_LEN = 200;
export const MUSICAL_KEY_MAX_LEN = 64;

export const DURATION_TIME_MIN = 1;
export const DURATION_TIME_MAX = 3600;
export const DURATION_BARS_MIN = 1;
export const DURATION_BARS_MAX = 512;

export const BPM_MIN = 20;
export const BPM_MAX = 300;
export const TRAINER_START_MAX = 299;
export const TRAINER_END_MIN = 21;
export const TRAINER_STEP_MIN = 1;
export const TRAINER_STEP_MAX = 100;

export const TRAINER_INTERVAL_BARS_MIN = 1;
export const TRAINER_INTERVAL_BARS_MAX = 64;
export const TRAINER_INTERVAL_BARS_DEFAULT = 4;

export const TRAINER_INTERVAL_SECONDS_MIN = 5;
export const TRAINER_INTERVAL_SECONDS_MAX = 600;
export const TRAINER_INTERVAL_SECONDS_DEFAULT = 30;

export const MUTE_BARS_MIN = 1;
export const MUTE_BARS_MAX = 64;

export const REPEAT_COUNT_MIN = 1;
export const REPEAT_COUNT_MAX = 99;

export const PERCENT_MIN = 0;
export const PERCENT_MAX = 100;

export const VALID_TIME_SIGNATURES = Object.freeze([
  '2/4',
  '3/4',
  '4/4',
  '5/4',
  '6/8',
  '7/8',
]);

export const VALID_DURATION_TYPES = Object.freeze(['TIME', 'BARS']);
export const VALID_BPM_MODES = Object.freeze(['FIXED', 'TRAINER']);
export const VALID_INTERVAL_UNITS = Object.freeze(['bars', 'seconds']);
export const VALID_SUBDIVISIONS = Object.freeze(['quarter', 'eighth', 'sixteenth', 'triplet']);
export const VALID_FILL_INTERVALS = Object.freeze([0, 4, 8, 16]);

export const QUARTER_BEATS_BY_TIME_SIGNATURE = Object.freeze({
  '2/4': 2,
  '3/4': 3,
  '4/4': 4,
  '5/4': 5,
  '6/8': 3,
  '7/8': 3.5,
});

export const COMMON_MUSICAL_KEYS = Object.freeze([
  'C',
  'Cm',
  'C#',
  'C#m',
  'Db',
  'D',
  'Dm',
  'Eb',
  'Ebm',
  'E',
  'Em',
  'F',
  'Fm',
  'F#',
  'F#m',
  'G',
  'Gm',
  'Ab',
  'Abm',
  'A',
  'Am',
  'Bb',
  'Bbm',
  'B',
  'Bm',
]);

// 浮動小数点加算誤差吸収用イプシロン（tempo-trainer.js / バックエンド共通）
const SECONDS_EPSILON = 1e-6;

// 既存の秒フォーマット・ドラム/拍子ユーティリティを再エクスポートして参照を一元化
export {
  DEFAULT_DRUM_PATTERN_ID,
  DRUM_PATTERNS,
  formatPracticeDuration,
  getDefaultPatternForTimeSignature,
  getDrumPattern,
  getTimeSignatureConfig,
  hasDrumPattern,
  isPatternCompatibleWithTimeSignature,
  isSubdivisionAllowed,
  isSwingApplicable,
  normalizeSubdivisionForTimeSignature,
};

// ---------------------------------------------------------------------------
// 純粋計算・正規化ヘルパー
// ---------------------------------------------------------------------------

/**
 * 拍子から 1 小節あたりの 4 分音符換算拍数を返す。
 * 2/4→2, 3/4→3, 4/4→4, 5/4→5, 6/8→3, 7/8→3.5
 *
 * @param {string} timeSignature
 * @returns {number}
 */
export function quarterBeatsPerBar(timeSignature) {
  if (
    typeof timeSignature === 'string' &&
    Object.hasOwn(QUARTER_BEATS_BY_TIME_SIGNATURE, timeSignature)
  ) {
    return QUARTER_BEATS_BY_TIME_SIGNATURE[timeSignature];
  }
  return QUARTER_BEATS_BY_TIME_SIGNATURE[DEFAULT_TIME_SIGNATURE];
}

/**
 * 数値を指定範囲へ丸めてクランプする内部ヘルパー。
 */
function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const rounded = Math.round(num);
  return Math.min(max, Math.max(min, rounded));
}

/**
 * accent_beats（配列またはJSON文字列）を重複なし昇順の整数配列へ正規化する。
 * ノーアクセント（空配列）を許容する。
 *
 * @param {unknown} raw
 * @param {string} timeSignature
 * @returns {number[]}
 */
export function normalizeAccentBeats(raw, timeSignature = DEFAULT_TIME_SIGNATURE) {
  const { beatsPerBar } = getTimeSignatureConfig(timeSignature);
  let source = raw;
  if (typeof raw === 'string') {
    try {
      source = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) {
    return [];
  }
  const unique = new Set();
  for (const item of source) {
    const num = Number(item);
    if (Number.isInteger(num) && num >= 1 && num <= beatsPerBar) {
      unique.add(num);
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

/**
 * デフォルト値入りのステップオブジェクトを生成する（M1〜M10＋song_id）。
 *
 * @param {object} [overrides]
 * @returns {object}
 */
export function createDefaultStep(overrides = {}) {
  const base = {
    name: '新しいステップ',
    memo: '',
    song_id: null,
    duration_type: 'BARS',
    duration_value: 8,
    bpm_mode: 'FIXED',
    bpm_fixed: 120,
    bpm_start: 80,
    bpm_end: 120,
    bpm_step: 4,
    bpm_interval_unit: 'bars',
    bpm_interval_value: TRAINER_INTERVAL_BARS_DEFAULT,
    time_signature: DEFAULT_TIME_SIGNATURE,
    accent_beats: [1],
    subdivision: DEFAULT_SUBDIVISION,
    swing_percent: 0,
    mute_enabled: false,
    mute_sound_bars: 2,
    mute_silent_bars: 2,
    drum_enabled: false,
    drum_pattern: DEFAULT_DRUM_PATTERN_ID,
    drum_volume: 80,
    drum_fill_interval: 4,
    drum_humanize: 0,
    drum_click_overlay: false,
    repeat_count: 1,
    record_max_bpm: false,
    record_success_count: false,
    is_rest: false,
  };

  const merged = { ...base, ...overrides };
  merged.accent_beats = Array.isArray(overrides.accent_beats)
    ? normalizeAccentBeats(overrides.accent_beats, merged.time_signature)
    : normalizeAccentBeats(merged.accent_beats, merged.time_signature);
  merged.subdivision = normalizeSubdivisionForTimeSignature(
    merged.time_signature,
    merged.subdivision
  );
  return merged;
}

/**
 * API レスポンスのステップ 1 件を UI 編集用に正規化する。
 * @param {object} raw
 * @returns {object}
 */
export function normalizeStepFromApi(raw) {
  if (!raw || typeof raw !== 'object') {
    return createDefaultStep();
  }
  const timeSig = VALID_TIME_SIGNATURES.includes(raw.time_signature)
    ? raw.time_signature
    : DEFAULT_TIME_SIGNATURE;
  const intervalUnit = VALID_INTERVAL_UNITS.includes(raw.bpm_interval_unit)
    ? raw.bpm_interval_unit
    : 'bars';
  const durationType = VALID_DURATION_TYPES.includes(raw.duration_type)
    ? raw.duration_type
    : 'BARS';
  const bpmMode = VALID_BPM_MODES.includes(raw.bpm_mode) ? raw.bpm_mode : 'FIXED';
  const fillInterval = VALID_FILL_INTERVALS.includes(Number(raw.drum_fill_interval))
    ? Number(raw.drum_fill_interval)
    : 4;

  return createDefaultStep({
    step_id: raw.step_id ?? undefined,
    name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : 'ステップ',
    memo: typeof raw.memo === 'string' ? raw.memo : '',
    song_id: typeof raw.song_id === 'string' && raw.song_id.length > 0 ? raw.song_id : null,
    duration_type: durationType,
    duration_value:
      durationType === 'TIME'
        ? clampInt(raw.duration_value, DURATION_TIME_MIN, DURATION_TIME_MAX, 30)
        : clampInt(raw.duration_value, DURATION_BARS_MIN, DURATION_BARS_MAX, 8),
    bpm_mode: bpmMode,
    bpm_fixed: clampInt(raw.bpm_fixed, BPM_MIN, BPM_MAX, 120),
    bpm_start: clampInt(raw.bpm_start, BPM_MIN, TRAINER_START_MAX, 80),
    bpm_end: clampInt(raw.bpm_end, TRAINER_END_MIN, BPM_MAX, 120),
    bpm_step: clampInt(raw.bpm_step, TRAINER_STEP_MIN, TRAINER_STEP_MAX, 4),
    bpm_interval_unit: intervalUnit,
    bpm_interval_value:
      intervalUnit === 'seconds'
        ? clampInt(
            raw.bpm_interval_value,
            TRAINER_INTERVAL_SECONDS_MIN,
            TRAINER_INTERVAL_SECONDS_MAX,
            TRAINER_INTERVAL_SECONDS_DEFAULT
          )
        : clampInt(
            raw.bpm_interval_value,
            TRAINER_INTERVAL_BARS_MIN,
            TRAINER_INTERVAL_BARS_MAX,
            TRAINER_INTERVAL_BARS_DEFAULT
          ),
    time_signature: timeSig,
    accent_beats: normalizeAccentBeats(raw.accent_beats, timeSig),
    subdivision: normalizeSubdivisionForTimeSignature(timeSig, raw.subdivision),
    swing_percent: clampInt(raw.swing_percent, PERCENT_MIN, PERCENT_MAX, 0),
    mute_enabled: Boolean(raw.mute_enabled),
    mute_sound_bars: clampInt(raw.mute_sound_bars, MUTE_BARS_MIN, MUTE_BARS_MAX, 2),
    mute_silent_bars: clampInt(raw.mute_silent_bars, MUTE_BARS_MIN, MUTE_BARS_MAX, 2),
    drum_enabled: Boolean(raw.drum_enabled),
    drum_pattern: hasDrumPattern(raw.drum_pattern)
      ? raw.drum_pattern
      : DEFAULT_DRUM_PATTERN_ID,
    drum_volume: clampInt(raw.drum_volume, PERCENT_MIN, PERCENT_MAX, 80),
    drum_fill_interval: fillInterval,
    drum_humanize: clampInt(raw.drum_humanize, PERCENT_MIN, PERCENT_MAX, 0),
    drum_click_overlay: Boolean(raw.drum_click_overlay),
    repeat_count: clampInt(raw.repeat_count, REPEAT_COUNT_MIN, REPEAT_COUNT_MAX, 1),
    record_max_bpm: Boolean(raw.record_max_bpm),
    record_success_count: Boolean(raw.record_success_count),
    is_rest: Boolean(raw.is_rest),
  });
}

/**
 * 編集用ステップを API 送信用（snake_case 完全準拠）へ整形する。
 * @param {object} step
 * @returns {object}
 */
export function serializeStepForApi(step) {
  const timeSig = VALID_TIME_SIGNATURES.includes(step.time_signature)
    ? step.time_signature
    : DEFAULT_TIME_SIGNATURE;
  const durationType = VALID_DURATION_TYPES.includes(step.duration_type)
    ? step.duration_type
    : 'BARS';
  const bpmMode = VALID_BPM_MODES.includes(step.bpm_mode) ? step.bpm_mode : 'FIXED';
  const intervalUnit = VALID_INTERVAL_UNITS.includes(step.bpm_interval_unit)
    ? step.bpm_interval_unit
    : 'bars';
  const fillInterval = VALID_FILL_INTERVALS.includes(Number(step.drum_fill_interval))
    ? Number(step.drum_fill_interval)
    : 4;

  const safeInt = (val, min, max, fallback) => {
    if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
      return fallback;
    }
    const num = Number(val);
    if (!Number.isFinite(num)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(num)));
  };

  const isRest = Boolean(step.is_rest);
  const rawBpmStart = safeInt(step.bpm_start, BPM_MIN, TRAINER_START_MAX, 80);
  const rawBpmEnd = safeInt(step.bpm_end, TRAINER_END_MIN, BPM_MAX, 120);
  const intervalMin =
    intervalUnit === 'seconds' ? TRAINER_INTERVAL_SECONDS_MIN : TRAINER_INTERVAL_BARS_MIN;
  const intervalMax =
    intervalUnit === 'seconds' ? TRAINER_INTERVAL_SECONDS_MAX : TRAINER_INTERVAL_BARS_MAX;
  const intervalDefault =
    intervalUnit === 'seconds'
      ? TRAINER_INTERVAL_SECONDS_DEFAULT
      : TRAINER_INTERVAL_BARS_DEFAULT;

  return {
    song_id:
      typeof step.song_id === 'string' && step.song_id.trim().length > 0
        ? step.song_id.trim()
        : null,
    name: String(step.name ?? '').trim(),
    memo: String(step.memo ?? ''),
    duration_type: durationType,
    duration_value: Math.round(Number(step.duration_value)),
    bpm_mode: bpmMode,
    bpm_fixed: isRest
      ? safeInt(step.bpm_fixed, BPM_MIN, BPM_MAX, 120)
      : Math.round(Number(step.bpm_fixed)),
    bpm_start:
      isRest || bpmMode !== 'TRAINER' ? rawBpmStart : Math.round(Number(step.bpm_start)),
    bpm_end:
      isRest || bpmMode !== 'TRAINER' ? rawBpmEnd : Math.round(Number(step.bpm_end)),
    bpm_step:
      isRest || bpmMode !== 'TRAINER'
        ? safeInt(step.bpm_step, TRAINER_STEP_MIN, TRAINER_STEP_MAX, 4)
        : Math.round(Number(step.bpm_step)),
    bpm_interval_unit: intervalUnit,
    bpm_interval_value:
      isRest || bpmMode !== 'TRAINER'
        ? safeInt(step.bpm_interval_value, intervalMin, intervalMax, intervalDefault)
        : Math.round(Number(step.bpm_interval_value)),
    time_signature: timeSig,
    accent_beats: normalizeAccentBeats(step.accent_beats, timeSig),
    subdivision: normalizeSubdivisionForTimeSignature(timeSig, step.subdivision),
    swing_percent: isRest
      ? safeInt(step.swing_percent, PERCENT_MIN, PERCENT_MAX, 0)
      : Math.round(Number(step.swing_percent)),
    mute_enabled: Boolean(step.mute_enabled),
    mute_sound_bars: isRest
      ? safeInt(step.mute_sound_bars, MUTE_BARS_MIN, MUTE_BARS_MAX, 2)
      : Math.round(Number(step.mute_sound_bars)),
    mute_silent_bars: isRest
      ? safeInt(step.mute_silent_bars, MUTE_BARS_MIN, MUTE_BARS_MAX, 2)
      : Math.round(Number(step.mute_silent_bars)),
    drum_enabled: Boolean(step.drum_enabled),
    drum_pattern: hasDrumPattern(step.drum_pattern)
      ? step.drum_pattern
      : DEFAULT_DRUM_PATTERN_ID,
    drum_volume: isRest
      ? safeInt(step.drum_volume, PERCENT_MIN, PERCENT_MAX, 80)
      : Math.round(Number(step.drum_volume)),
    drum_fill_interval: fillInterval,
    drum_humanize: isRest
      ? safeInt(step.drum_humanize, PERCENT_MIN, PERCENT_MAX, 0)
      : Math.round(Number(step.drum_humanize)),
    drum_click_overlay: Boolean(step.drum_click_overlay),
    repeat_count: Math.round(Number(step.repeat_count)),
    record_max_bpm: Boolean(step.record_max_bpm),
    record_success_count: Boolean(step.record_success_count),
    is_rest: isRest,
  };
}

/**
 * 1 ステップの 1 周分所要秒数（浮動小数点）を算出する（設計書 第5章準拠）。
 *
 * @param {object} step
 * @returns {number}
 */
export function computeStepSingleDurationSec(step) {
  if (!step || typeof step !== 'object') {
    return 0;
  }

  const durationType = step.duration_type === 'TIME' ? 'TIME' : 'BARS';
  const rawValue = Number(step.duration_value);
  if (!Number.isFinite(rawValue) || rawValue <= 0) {
    return 0;
  }

  if (durationType === 'TIME') {
    return rawValue;
  }

  // BARS モード
  const bars = Math.floor(rawValue);
  if (bars <= 0) {
    return 0;
  }

  const qBeats = quarterBeatsPerBar(step.time_signature);

  if (Boolean(step.is_rest) || step.bpm_mode !== 'TRAINER') {
    const fixedBpm = Number(step.bpm_fixed);
    const safeBpm = Number.isFinite(fixedBpm) && fixedBpm > 0 ? fixedBpm : 120;
    return (bars * qBeats * 60) / safeBpm;
  }

  // TRAINER + BARS: 小節ごとに昇速しながら累積秒数を算出
  const startRaw = Number(step.bpm_start);
  const endRaw = Number(step.bpm_end);
  const stepRaw = Number(step.bpm_step);
  const intervalRaw = Number(step.bpm_interval_value);

  const startBpm = Number.isFinite(startRaw) && startRaw > 0 ? startRaw : 80;
  const endBpm = Number.isFinite(endRaw) && endRaw >= startBpm ? endRaw : startBpm;
  const bpmStep = Number.isFinite(stepRaw) && stepRaw > 0 ? stepRaw : 4;
  const unit = step.bpm_interval_unit === 'seconds' ? 'seconds' : 'bars';
  const defaultInterval =
    unit === 'seconds' ? TRAINER_INTERVAL_SECONDS_DEFAULT : TRAINER_INTERVAL_BARS_DEFAULT;
  const intervalVal = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : defaultInterval;

  let currentBpm = startBpm;
  let barsInStage = 0;
  let secInStage = 0;
  let totalSec = 0;

  for (let i = 0; i < bars; i += 1) {
    const barSec = (qBeats * 60) / currentBpm;
    totalSec += barSec;
    barsInStage += 1;
    secInStage += barSec;

    if (currentBpm < endBpm) {
      const shouldStep =
        unit === 'seconds'
          ? secInStage + SECONDS_EPSILON >= intervalVal
          : barsInStage >= intervalVal;

      if (shouldStep) {
        currentBpm = Math.min(endBpm, currentBpm + bpmStep);
        barsInStage = 0;
        secInStage = 0;
      }
    }
  }

  return totalSec;
}

/**
 * 1 ステップの合計所要秒数（repeat_count 込み・浮動小数点）を算出する。
 *
 * @param {object} step
 * @returns {number}
 */
export function computeStepTotalDurationSec(step) {
  if (!step || typeof step !== 'object') {
    return 0;
  }
  const single = computeStepSingleDurationSec(step);
  const repeatRaw = Number(step.repeat_count);
  const repeatCount = Number.isFinite(repeatRaw) && repeatRaw >= 1 ? Math.floor(repeatRaw) : 1;
  return single * repeatCount;
}

/**
 * メニュー全体の合計秒数（全ステップを浮動小数点合算し、最後に四捨五入した整数秒）を算出する。
 *
 * @param {Array<object>} steps
 * @returns {number}
 */
export function computeMenuTotalDurationSec(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return 0;
  }
  let total = 0;
  for (const step of steps) {
    total += computeStepTotalDurationSec(step);
  }
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.round(total);
}

/**
 * M4 拍子と M7 ドラムパターンの連動ルールを適用して更新後の値を返す（Sprint 6 メイン画面同規約）。
 *
 * @param {object} step
 * @param {'time_signature'|'drum_pattern'|'drum_enabled'} changedField
 * @param {string} [previousTimeSignature] 拍子変更前の値（省略時は step.time_signature）
 * @returns {{
 *   time_signature: string,
 *   drum_pattern: string,
 *   accent_beats: number[],
 *   subdivision: string,
 *   changedTimeSignature: boolean,
 *   changedDrumPattern: boolean,
 * }}
 */
export function resolveDrumTimeSignatureSync(step, changedField, previousTimeSignature) {
  let timeSignature = VALID_TIME_SIGNATURES.includes(step.time_signature)
    ? step.time_signature
    : DEFAULT_TIME_SIGNATURE;
  let drumPattern = hasDrumPattern(step.drum_pattern)
    ? step.drum_pattern
    : DEFAULT_DRUM_PATTERN_ID;
  const originalTimeSig =
    typeof previousTimeSignature === 'string' && VALID_TIME_SIGNATURES.includes(previousTimeSignature)
      ? previousTimeSignature
      : timeSignature;
  const originalPattern = drumPattern;

  if (changedField === 'drum_pattern' && step.drum_enabled) {
    const pattern = getDrumPattern(drumPattern);
    if (pattern.timeSignature && VALID_TIME_SIGNATURES.includes(pattern.timeSignature)) {
      timeSignature = pattern.timeSignature;
    }
  } else if (
    (changedField === 'time_signature' || changedField === 'drum_enabled') &&
    step.drum_enabled
  ) {
    if (!isPatternCompatibleWithTimeSignature(drumPattern, timeSignature)) {
      drumPattern = getDefaultPatternForTimeSignature(timeSignature);
    }
  }

  const changedTimeSignature = timeSignature !== originalTimeSig;
  const changedDrumPattern = drumPattern !== originalPattern;

  let accentBeats = normalizeAccentBeats(step.accent_beats, timeSignature);
  if (changedTimeSignature) {
    accentBeats = [...getTimeSignatureConfig(timeSignature).defaultAccents];
  }
  const subdivision = normalizeSubdivisionForTimeSignature(timeSignature, step.subdivision);

  return {
    time_signature: timeSignature,
    drum_pattern: drumPattern,
    accent_beats: accentBeats,
    subdivision,
    changedTimeSignature,
    changedDrumPattern,
  };
}

/**
 * ステップ一覧の左カラム向け短い長さ概要テキストを返す。
 * @param {object} step
 * @returns {string}
 */
export function formatStepDurationSummary(step) {
  const totalSecRounded = Math.round(computeStepTotalDurationSec(step));
  const durationLabel = formatPracticeDuration(totalSecRounded);
  const unitText =
    step.duration_type === 'TIME'
      ? `${step.duration_value}秒`
      : `${step.duration_value}小節`;
  const repeat = Number(step.repeat_count) || 1;
  const repeatText = repeat > 1 ? ` ×${repeat}` : '';
  return `${unitText}${repeatText}（${durationLabel}）`;
}

/**
 * 拍子に応じたドラムパターン選択肢（互換性メモ付きラベル等）の一覧を返す。
 * @returns {Array<{id: string, label: string, timeSignature: string|null}>}
 */
export function getDrumPatternOptions() {
  return DRUM_PATTERNS.map((pattern) => ({
    id: pattern.id,
    label: pattern.label,
    timeSignature: pattern.timeSignature,
  }));
}

/**
 * 整数範囲チェック用ヘルパー。
 */
function isValidIntegerInRange(value, min, max) {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') {
    return false;
  }
  const num = Number(value);
  return Number.isInteger(num) && num >= min && num <= max;
}

/**
 * 保存前のメニュー名・ステップ一覧を検証し、エラーメッセージ（問題なければ null）を返す。
 * @param {string} name
 * @param {Array<object>} steps
 * @returns {{ message: string, stepIndex?: number } | null}
 */
export function validateMenuPayload(name, steps) {
  const trimmedName = String(name ?? '').trim();
  if (trimmedName.length < MENU_NAME_MIN_LEN || trimmedName.length > MENU_NAME_MAX_LEN) {
    return {
      message: `メニュー名は ${MENU_NAME_MIN_LEN}〜${MENU_NAME_MAX_LEN} 文字で入力してください。`,
    };
  }

  if (!Array.isArray(steps)) {
    return { message: 'ステップ一覧が不正です。' };
  }

  if (steps.length > MAX_MENU_STEPS) {
    return { message: `ステップは最大 ${MAX_MENU_STEPS} 件まで登録できます。` };
  }

  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    const label = `ステップ ${i + 1}`;
    const stepName = String(s.name ?? '').trim();
    if (stepName.length < STEP_NAME_MIN_LEN || stepName.length > STEP_NAME_MAX_LEN) {
      return {
        stepIndex: i,
        message: `${label}: ステップ名は ${STEP_NAME_MIN_LEN}〜${STEP_NAME_MAX_LEN} 文字で入力してください。`,
      };
    }
    if (String(s.memo ?? '').length > STEP_MEMO_MAX_LEN) {
      return {
        stepIndex: i,
        message: `${label}: メモは ${STEP_MEMO_MAX_LEN} 文字以内で入力してください。`,
      };
    }

    if (s.duration_type === 'TIME') {
      if (!isValidIntegerInRange(s.duration_value, DURATION_TIME_MIN, DURATION_TIME_MAX)) {
        return {
          stepIndex: i,
          message: `${label}: 秒数は ${DURATION_TIME_MIN}〜${DURATION_TIME_MAX} の整数で入力してください。`,
        };
      }
    } else if (!isValidIntegerInRange(s.duration_value, DURATION_BARS_MIN, DURATION_BARS_MAX)) {
      return {
        stepIndex: i,
        message: `${label}: 小節数は ${DURATION_BARS_MIN}〜${DURATION_BARS_MAX} の整数で入力してください。`,
      };
    }

    if (!isValidIntegerInRange(s.repeat_count, REPEAT_COUNT_MIN, REPEAT_COUNT_MAX)) {
      return {
        stepIndex: i,
        message: `${label}: 繰り返し回数は ${REPEAT_COUNT_MIN}〜${REPEAT_COUNT_MAX} の整数で入力してください。`,
      };
    }

    if (!s.is_rest) {
      if (s.bpm_mode === 'TRAINER') {
        if (!isValidIntegerInRange(s.bpm_start, BPM_MIN, TRAINER_START_MAX)) {
          return {
            stepIndex: i,
            message: `${label}: トレーナー開始BPMは ${BPM_MIN}〜${TRAINER_START_MAX} の整数で入力してください。`,
          };
        }
        if (!isValidIntegerInRange(s.bpm_end, TRAINER_END_MIN, BPM_MAX)) {
          return {
            stepIndex: i,
            message: `${label}: トレーナー終了BPMは ${TRAINER_END_MIN}〜${BPM_MAX} の整数で入力してください。`,
          };
        }
        if (Number(s.bpm_start) >= Number(s.bpm_end)) {
          return {
            stepIndex: i,
            message: `${label}: トレーナーの開始BPMは終了BPMより小さくしてください。`,
          };
        }
        if (!isValidIntegerInRange(s.bpm_step, TRAINER_STEP_MIN, TRAINER_STEP_MAX)) {
          return {
            stepIndex: i,
            message: `${label}: 上げ幅は ${TRAINER_STEP_MIN}〜${TRAINER_STEP_MAX} の整数で入力してください。`,
          };
        }

        const intMin =
          s.bpm_interval_unit === 'seconds'
            ? TRAINER_INTERVAL_SECONDS_MIN
            : TRAINER_INTERVAL_BARS_MIN;
        const intMax =
          s.bpm_interval_unit === 'seconds'
            ? TRAINER_INTERVAL_SECONDS_MAX
            : TRAINER_INTERVAL_BARS_MAX;
        if (!isValidIntegerInRange(s.bpm_interval_value, intMin, intMax)) {
          const unitLabel = s.bpm_interval_unit === 'seconds' ? '秒' : '小節';
          return {
            stepIndex: i,
            message: `${label}: 昇速間隔（${unitLabel}）は ${intMin}〜${intMax} の整数で入力してください。`,
          };
        }
      } else if (!isValidIntegerInRange(s.bpm_fixed, BPM_MIN, BPM_MAX)) {
        return {
          stepIndex: i,
          message: `${label}: 固定BPMは ${BPM_MIN}〜${BPM_MAX} の整数で入力してください。`,
        };
      }

      if (s.mute_enabled) {
        if (!isValidIntegerInRange(s.mute_sound_bars, MUTE_BARS_MIN, MUTE_BARS_MAX)) {
          return {
            stepIndex: i,
            message: `${label}: 鳴らす小節数は ${MUTE_BARS_MIN}〜${MUTE_BARS_MAX} の整数で入力してください。`,
          };
        }
        if (!isValidIntegerInRange(s.mute_silent_bars, MUTE_BARS_MIN, MUTE_BARS_MAX)) {
          return {
            stepIndex: i,
            message: `${label}: 無音の小節数は ${MUTE_BARS_MIN}〜${MUTE_BARS_MAX} の整数で入力してください。`,
          };
        }
      }
    }
  }

  return null;
}

/**
 * 曲登録・更新入力を検証し、エラーメッセージ（問題なければ null）を返す。
 * @param {object} payload
 * @returns {string|null}
 */
export function validateSongPayload({ title, confirmed_bpm, musical_key } = {}) {
  const trimmedTitle = String(title ?? '').trim();
  if (trimmedTitle.length < SONG_TITLE_MIN_LEN || trimmedTitle.length > SONG_TITLE_MAX_LEN) {
    return `曲名は ${SONG_TITLE_MIN_LEN}〜${SONG_TITLE_MAX_LEN} 文字で入力してください。`;
  }
  if (!isValidIntegerInRange(confirmed_bpm, BPM_MIN, BPM_MAX)) {
    return `原曲BPMは ${BPM_MIN}〜${BPM_MAX} の整数で入力してください。`;
  }
  const keyText = String(musical_key ?? '').trim();
  if (keyText.length > MUSICAL_KEY_MAX_LEN) {
    return `キーは ${MUSICAL_KEY_MAX_LEN} 文字以内で入力してください。`;
  }
  return null;
}
