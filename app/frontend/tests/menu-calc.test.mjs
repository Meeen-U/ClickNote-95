import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  COMMON_MUSICAL_KEYS,
  MAX_MENU_STEPS,
  computeMenuTotalDurationSec,
  computeStepSingleDurationSec,
  computeStepTotalDurationSec,
  createDefaultStep,
  formatPracticeDuration,
  formatStepDurationSummary,
  getDrumPatternOptions,
  normalizeAccentBeats,
  normalizeStepFromApi,
  quarterBeatsPerBar,
  resolveDrumTimeSignatureSync,
  serializeStepForApi,
  validateMenuPayload,
  validateSongPayload,
} from '../js/practice/menu-calc.js';

describe('menu-calc.js 拍子換算・デフォルトステップ・定数', () => {
  test('quarterBeatsPerBar が全6拍子を設計書どおりに換算する', () => {
    assert.equal(quarterBeatsPerBar('2/4'), 2);
    assert.equal(quarterBeatsPerBar('3/4'), 3);
    assert.equal(quarterBeatsPerBar('4/4'), 4);
    assert.equal(quarterBeatsPerBar('5/4'), 5);
    assert.equal(quarterBeatsPerBar('6/8'), 3);
    assert.equal(quarterBeatsPerBar('7/8'), 3.5);
    assert.equal(quarterBeatsPerBar('invalid'), 4);
  });

  test('createDefaultStep が M1〜M10 全フィールドと song_id: null を含む', () => {
    const step = createDefaultStep();
    assert.equal(step.song_id, null);
    assert.equal(step.duration_type, 'BARS');
    assert.equal(step.bpm_mode, 'FIXED');
    assert.equal(step.bpm_fixed, 120);
    assert.equal(step.bpm_interval_unit, 'bars');
    assert.equal(step.bpm_interval_value, 4);
    assert.equal(step.time_signature, '4/4');
    assert.deepEqual(step.accent_beats, [1]);
    assert.equal(step.subdivision, 'quarter');
    assert.equal(step.swing_percent, 0);
    assert.equal(step.mute_enabled, false);
    assert.equal(step.drum_enabled, false);
    assert.equal(step.drum_pattern, '8beat_1');
    assert.equal(step.drum_volume, 80);
    assert.equal(step.drum_fill_interval, 4);
    assert.equal(step.drum_humanize, 0);
    assert.equal(step.drum_click_overlay, false);
    assert.equal(step.repeat_count, 1);
    assert.equal(step.record_max_bpm, false);
    assert.equal(step.record_success_count, false);
    assert.equal(step.is_rest, false);
  });

  test('6/8・7/8 指定時は quarter が eighth へ自動正規化される', () => {
    const step68 = createDefaultStep({ time_signature: '6/8', subdivision: 'quarter' });
    assert.equal(step68.subdivision, 'eighth');

    const step78 = createDefaultStep({ time_signature: '7/8', subdivision: 'quarter' });
    assert.equal(step78.subdivision, 'eighth');
  });

  test('COMMON_MUSICAL_KEYS と全40種ドラムパターン一覧が取得できる', () => {
    assert.ok(COMMON_MUSICAL_KEYS.includes('C'));
    assert.ok(COMMON_MUSICAL_KEYS.includes('Ebm'));
    assert.ok(COMMON_MUSICAL_KEYS.includes('Bm'));
    const patterns = getDrumPatternOptions();
    assert.equal(patterns.length, 40);
    assert.equal(patterns[0].id, '8beat_1');
    assert.equal(patterns[39].id, 'METRO');
  });

  test('normalizeAccentBeats が JSON 文字列・重複・範囲外を正規化し空配列を許容する', () => {
    assert.deepEqual(normalizeAccentBeats('[3, 1, 1, 5]', '4/4'), [1, 3]);
    assert.deepEqual(normalizeAccentBeats([], '4/4'), []);
    assert.deepEqual(normalizeAccentBeats('[1, 4, 7]', '6/8'), [1, 4]);
    assert.deepEqual(normalizeAccentBeats('broken-json', '4/4'), []);
  });
});

describe('menu-calc.js 合計時間計算（設計書 第5章完全準拠）', () => {
  test('TIME モード: duration_value と repeat_count で計算する', () => {
    const step = createDefaultStep({
      duration_type: 'TIME',
      duration_value: 45,
      repeat_count: 3,
    });
    assert.equal(computeStepSingleDurationSec(step), 45);
    assert.equal(computeStepTotalDurationSec(step), 135);
    assert.equal(computeMenuTotalDurationSec([step]), 135);
  });

  test('BARS + FIXED モード: 全6拍子の所要秒数を正確に算出する', () => {
    // 4/4, 120 BPM → 1小節 = 2秒
    assert.equal(
      computeStepSingleDurationSec(
        createDefaultStep({ time_signature: '4/4', duration_value: 8, bpm_fixed: 120 })
      ),
      16
    );
    // 6/8, 120 BPM → 3 * 60 / 120 = 1.5秒/小節
    assert.equal(
      computeStepSingleDurationSec(
        createDefaultStep({ time_signature: '6/8', duration_value: 4, bpm_fixed: 120 })
      ),
      6
    );
    // 7/8, 120 BPM → 3.5 * 60 / 120 = 1.75秒/小節
    assert.equal(
      computeStepSingleDurationSec(
        createDefaultStep({ time_signature: '7/8', duration_value: 4, bpm_fixed: 120 })
      ),
      7
    );
  });

  test('BARS + is_rest=true は bpm_mode=TRAINER でも bpm_fixed 基準で計算する', () => {
    const restStep = createDefaultStep({
      is_rest: true,
      bpm_mode: 'TRAINER',
      bpm_fixed: 120,
      bpm_start: 60,
      bpm_end: 180,
      time_signature: '4/4',
      duration_value: 4,
    });
    assert.equal(computeStepSingleDurationSec(restStep), 8);
  });

  test('BARS + TRAINER (bars 単位): 各小節の昇速と end 頭打ちを累積計算する', () => {
    // 4/4, 60→120 BPM, step 40, interval 1 bar, 4 bars:
    // bar1: 60 BPM -> 4.0s
    // bar2: 100 BPM -> 2.4s
    // bar3: 120 BPM (頭打ち) -> 2.0s
    // bar4: 120 BPM -> 2.0s
    // 合計 10.4s
    const step = createDefaultStep({
      bpm_mode: 'TRAINER',
      bpm_start: 60,
      bpm_end: 120,
      bpm_step: 40,
      bpm_interval_unit: 'bars',
      bpm_interval_value: 1,
      time_signature: '4/4',
      duration_value: 4,
    });
    const single = computeStepSingleDurationSec(step);
    assert.ok(Math.abs(single - 10.4) < 1e-9, `expected ~10.4, got ${single}`);
    assert.equal(computeMenuTotalDurationSec([step]), 10);
  });

  test('BARS + TRAINER (seconds 単位): 秒経過後の次の小節頭で昇速し浮動小数点誤差を吸収する', () => {
    // 4/4, 120 BPM (= 2.0s/bar), 開始 120→160 BPM, step 40, interval 5s, 5 bars:
    // bar1: 2.0s (elapsed 2.0 < 5)
    // bar2: 2.0s (elapsed 4.0 < 5)
    // bar3: 2.0s (elapsed 6.0 >= 5 → next BPM 160)
    // bar4: 1.5s (160 BPM)
    // bar5: 1.5s (160 BPM)
    // 合計 9.0s
    const step = createDefaultStep({
      bpm_mode: 'TRAINER',
      bpm_start: 120,
      bpm_end: 160,
      bpm_step: 40,
      bpm_interval_unit: 'seconds',
      bpm_interval_value: 5,
      time_signature: '4/4',
      duration_value: 5,
    });
    const single = computeStepSingleDurationSec(step);
    assert.ok(Math.abs(single - 9.0) < 1e-9, `expected ~9.0, got ${single}`);
  });

  test('BARS + TRAINER (seconds 単位): 1e-6 イプシロンで境界ちょうど（0.6 * 10 等）でも昇速する', () => {
    // 4/4, 100 BPM = 2.4s/bar → 5 bars = 12.0s
    // interval 12s で 5小節目が 12.0s ちょうどになり 6小節目から 120 BPM (2.0s/bar)
    const step = createDefaultStep({
      bpm_mode: 'TRAINER',
      bpm_start: 100,
      bpm_end: 120,
      bpm_step: 20,
      bpm_interval_unit: 'seconds',
      bpm_interval_value: 12,
      time_signature: '4/4',
      duration_value: 6,
    });
    const single = computeStepSingleDurationSec(step);
    assert.ok(Math.abs(single - 14.0) < 1e-9, `expected ~14.0, got ${single}`);
  });

  test('複数ステップは浮動小数点合算の最後で四捨五入する', () => {
    // 各 0.4s × 2 = 0.8s → 個別roundなら 0+0=0 だが 合算roundなら 1
    const s1 = createDefaultStep({ duration_type: 'TIME', duration_value: 0.4, repeat_count: 1 });
    const s2 = createDefaultStep({ duration_type: 'TIME', duration_value: 0.4, repeat_count: 1 });
    assert.equal(computeMenuTotalDurationSec([s1, s2]), 1);
  });

  test('formatPracticeDuration が常に秒まで表示し、formatStepDurationSummary が概要を返す', () => {
    assert.equal(formatPracticeDuration(0), '0秒');
    assert.equal(formatPracticeDuration(330), '5分30秒');
    assert.equal(formatPracticeDuration(3600), '1時間0分0秒');
    const step = createDefaultStep({
      duration_type: 'TIME',
      duration_value: 30,
      repeat_count: 2,
    });
    assert.equal(formatStepDurationSummary(step), '30秒 ×2（1分0秒）');
  });
});

describe('menu-calc.js ドラム×拍子連動・正規化・バリデーション', () => {
  test('resolveDrumTimeSignatureSync: ドラムON中のパターン変更で拍子を自動連動する', () => {
    const step = createDefaultStep({
      drum_enabled: true,
      time_signature: '4/4',
      drum_pattern: '3per4',
    });
    const sync = resolveDrumTimeSignatureSync(step, 'drum_pattern');
    assert.equal(sync.changedTimeSignature, true);
    assert.equal(sync.time_signature, '3/4');
    assert.deepEqual(sync.accent_beats, [1]);
  });

  test('resolveDrumTimeSignatureSync: 拍子変更で非互換パターンをデフォルト互換パターンへ切替える', () => {
    const step = createDefaultStep({
      drum_enabled: true,
      time_signature: '6/8',
      drum_pattern: '8beat_1',
      subdivision: 'quarter',
    });
    const sync = resolveDrumTimeSignatureSync(step, 'time_signature', '4/4');
    assert.equal(sync.changedDrumPattern, true);
    assert.equal(sync.drum_pattern, 'METRO');
    assert.equal(sync.subdivision, 'eighth');
    assert.deepEqual(sync.accent_beats, [1, 4]);
  });

  test('normalizeStepFromApi → serializeStepForApi が snake_case 契約を保つ', () => {
    const normalized = normalizeStepFromApi({
      step_id: 's1',
      name: '基礎練習',
      memo: '脱力',
      song_id: 'song-1',
      duration_type: 'BARS',
      duration_value: 16,
      bpm_mode: 'TRAINER',
      bpm_start: 90,
      bpm_end: 130,
      bpm_step: 5,
      bpm_interval_unit: 'seconds',
      bpm_interval_value: 30,
      time_signature: '4/4',
      accent_beats: '[1, 3]',
      subdivision: 'sixteenth',
      swing_percent: 25,
      mute_enabled: true,
      mute_sound_bars: 3,
      mute_silent_bars: 1,
      drum_enabled: true,
      drum_pattern: '16beat_1',
      drum_volume: 70,
      drum_fill_interval: 8,
      drum_humanize: 15,
      drum_click_overlay: true,
      repeat_count: 2,
      record_max_bpm: true,
      record_success_count: false,
      is_rest: false,
    });
    const payload = serializeStepForApi(normalized);
    assert.equal(payload.song_id, 'song-1');
    assert.deepEqual(payload.accent_beats, [1, 3]);
    assert.equal(payload.bpm_interval_unit, 'seconds');
    assert.equal(payload.bpm_interval_value, 30);
    assert.equal(payload.drum_pattern, '16beat_1');
    assert.equal(payload.repeat_count, 2);
  });

  test('validateMenuPayload が名前・ステップ上限・トレーナー制約を検証する', () => {
    assert.ok(validateMenuPayload('', [])?.message);
    assert.equal(validateMenuPayload('テスト', []), null);

    const tooMany = Array.from({ length: MAX_MENU_STEPS + 1 }, (_, i) =>
      createDefaultStep({ name: `S${i + 1}` })
    );
    assert.ok(validateMenuPayload('上限超過', tooMany)?.message);

    const badTrainer = createDefaultStep({
      bpm_mode: 'TRAINER',
      bpm_start: 140,
      bpm_end: 120,
    });
    assert.equal(validateMenuPayload('逆転', [badTrainer])?.stepIndex, 0);

    // is_rest=true のときは M3/M6 の無効項目でエラーにしない
    const restWithReversedTrainer = createDefaultStep({
      is_rest: true,
      bpm_mode: 'TRAINER',
      bpm_start: 140,
      bpm_end: 120,
      bpm_fixed: '',
      mute_sound_bars: '',
    });
    assert.equal(validateMenuPayload('休憩逆転OK', [restWithReversedTrainer]), null);
    const serializedRest = serializeStepForApi(restWithReversedTrainer);
    assert.equal(serializedRest.bpm_fixed, 120);
    assert.equal(serializedRest.mute_sound_bars, 2);

    // bpm_mode='FIXED' のときは非表示のトレーナー項目でエラーにしない
    const fixedWithReversedTrainer = createDefaultStep({
      bpm_mode: 'FIXED',
      bpm_fixed: 110,
      bpm_start: 150,
      bpm_end: 100,
    });
    assert.equal(validateMenuPayload('固定逆転OK', [fixedWithReversedTrainer]), null);
  });

  test('validateSongPayload が曲名・BPM・キー上限を検証する', () => {
    assert.ok(validateSongPayload({ title: '', confirmed_bpm: 120, musical_key: '' }));
    assert.ok(validateSongPayload({ title: '曲', confirmed_bpm: 19, musical_key: '' }));
    assert.ok(validateSongPayload({ title: '曲', confirmed_bpm: 120, musical_key: 'a'.repeat(65) }));
    assert.equal(
      validateSongPayload({ title: 'Autumn Leaves', confirmed_bpm: 140, musical_key: 'Ebm' }),
      null
    );
  });
});
