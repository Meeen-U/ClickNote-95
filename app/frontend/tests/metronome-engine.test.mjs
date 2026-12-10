import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_BPM,
  MAX_BPM,
  DEFAULT_BPM,
  TIME_SIGNATURES,
  DEFAULT_TIME_SIGNATURE,
  DEFAULT_SUBDIVISION,
  MIN_SWING,
  MAX_SWING,
  DEFAULT_SWING,
  clampBpm,
  clampSwing,
  getTimeSignatureConfig,
  isSubdivisionAllowed,
  normalizeSubdivisionForTimeSignature,
  isSwingApplicable,
  computeSubdivisionOffsets,
  MetronomeEngine,
} from '../js/audio/metronome-engine.js';

/**
 * Web Audio API を Node.js 上で検証するための最小限のモック AudioContext を生成する。
 * 予約されたオシレーターの周波数・ピークゲイン・開始時刻を記録する。
 */
function createMockAudioContext(initialTime = 0) {
  const scheduledClicks = [];

  const createParam = () => {
    const events = [];
    return {
      value: 0,
      events,
      setValueAtTime(val, time) {
        this.value = val;
        events.push({ type: 'set', val, time });
      },
      linearRampToValueAtTime(val, time) {
        events.push({ type: 'linearRamp', val, time });
      },
      exponentialRampToValueAtTime(val, time) {
        events.push({ type: 'expRamp', val, time });
      },
      cancelScheduledValues() {},
    };
  };

  const audioContext = {
    currentTime: initialTime,
    state: 'running',
    destination: {},
    scheduledClicks,
    async resume() {
      this.state = 'running';
    },
    createGain() {
      return {
        gain: createParam(),
        connect() {},
        disconnect() {},
      };
    },
    createOscillator() {
      const freq = createParam();
      let connectedGain = null;
      const osc = {
        type: 'sine',
        frequency: freq,
        onended: null,
        connect(node) {
          connectedGain = node;
        },
        disconnect() {},
        start(time) {
          const peakEvent = connectedGain?.gain.events.find((e) => e.type === 'linearRamp');
          scheduledClicks.push({
            time,
            freqHz: freq.value,
            peakGain: peakEvent ? peakEvent.val : null,
          });
        },
        stop() {},
      };
      return osc;
    },
  };

  return audioContext;
}

/**
 * 浮動小数点の誤差を許容して配列の各要素を比較するヘルパー
 */
function assertArrayAlmostEqual(actual, expected, epsilon = 1e-6) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= epsilon,
      `index ${i}: expected ${expected[i]}, got ${actual[i]}`
    );
  }
}

describe('MetronomeEngine 定数・純粋関数', () => {
  describe('拍子設定と初期アクセント', () => {
    test('対応する全拍子の設定が仕様通り定義されていること', () => {
      assert.equal(DEFAULT_TIME_SIGNATURE, '4/4');
      assert.deepEqual(Object.keys(TIME_SIGNATURES), ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8']);

      assert.deepEqual(getTimeSignatureConfig('2/4'), { beatsPerBar: 2, beatUnit: 4, defaultAccents: [1] });
      assert.deepEqual(getTimeSignatureConfig('3/4'), { beatsPerBar: 3, beatUnit: 4, defaultAccents: [1] });
      assert.deepEqual(getTimeSignatureConfig('4/4'), { beatsPerBar: 4, beatUnit: 4, defaultAccents: [1] });
      assert.deepEqual(getTimeSignatureConfig('5/4'), { beatsPerBar: 5, beatUnit: 4, defaultAccents: [1] });
      assert.deepEqual(getTimeSignatureConfig('6/8'), { beatsPerBar: 6, beatUnit: 8, defaultAccents: [1, 4] });
      assert.deepEqual(getTimeSignatureConfig('7/8'), { beatsPerBar: 7, beatUnit: 8, defaultAccents: [1] });
      // 未定義拍子は 4/4 にフォールバック
      assert.deepEqual(getTimeSignatureConfig('9/8'), TIME_SIGNATURES['4/4']);
    });

    test('clampBpm / clampSwing が範囲外と不正値を適切に処理すること', () => {
      assert.equal(clampBpm(10), MIN_BPM);
      assert.equal(clampBpm(400), MAX_BPM);
      assert.equal(clampBpm(120.6), 121);
      assert.equal(clampBpm('abc'), null);

      assert.equal(MIN_SWING, 0);
      assert.equal(MAX_SWING, 100);
      assert.equal(DEFAULT_SWING, 0);
      assert.equal(clampSwing(-10), 0);
      assert.equal(clampSwing(150), 100);
      assert.equal(clampSwing(33.6), 34);
      assert.equal(clampSwing(null), null);
      assert.equal(clampSwing(''), null);
      assert.equal(clampSwing('invalid'), null);
    });
  });

  describe('細分の許可判定と自動正規化', () => {
    test('4分拍子では全4種の細分が許可され、8分拍子（6/8, 7/8）では quarter が eighth に正規化されること', () => {
      assert.equal(DEFAULT_SUBDIVISION, 'quarter');
      assert.equal(isSubdivisionAllowed('4/4', 'quarter'), true);
      assert.equal(isSubdivisionAllowed('4/4', 'eighth'), true);
      assert.equal(isSubdivisionAllowed('4/4', 'sixteenth'), true);
      assert.equal(isSubdivisionAllowed('4/4', 'triplet'), true);
      assert.equal(isSubdivisionAllowed('4/4', 'unknown'), false);

      assert.equal(isSubdivisionAllowed('6/8', 'quarter'), false);
      assert.equal(isSubdivisionAllowed('7/8', 'quarter'), false);
      assert.equal(isSubdivisionAllowed('6/8', 'eighth'), true);
      assert.equal(isSubdivisionAllowed('6/8', 'sixteenth'), true);
      assert.equal(isSubdivisionAllowed('7/8', 'triplet'), true);

      assert.equal(normalizeSubdivisionForTimeSignature('6/8', 'quarter'), 'eighth');
      assert.equal(normalizeSubdivisionForTimeSignature('7/8', 'quarter'), 'eighth');
      assert.equal(normalizeSubdivisionForTimeSignature('4/4', 'unknown'), 'quarter');
    });

    test('スウィング適用可否が拍子と細分の組み合わせに応じて判定されること', () => {
      assert.equal(isSwingApplicable('4/4', 'quarter'), false);
      assert.equal(isSwingApplicable('4/4', 'eighth'), true);
      assert.equal(isSwingApplicable('4/4', 'sixteenth'), true);
      assert.equal(isSwingApplicable('4/4', 'triplet'), false);

      assert.equal(isSwingApplicable('6/8', 'quarter'), false); // eighth に正規化されるため対象外
      assert.equal(isSwingApplicable('6/8', 'eighth'), false);
      assert.equal(isSwingApplicable('6/8', 'sixteenth'), true);
      assert.equal(isSwingApplicable('6/8', 'triplet'), false);
    });
  });

  describe('細分オフセットとスウィング比率（0% / 50% / 100%）', () => {
    test('4/4 の各細分モードで正しいオフセット配列が算出されること', () => {
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'quarter', 100), [0]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'triplet', 100), [0, 1 / 3, 2 / 3]);

      // 8分音符: 0% -> 0.5, 50% -> 7/12 (≒0.5833), 100% -> 2/3 (≒0.6667)
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'eighth', 0), [0, 0.5]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'eighth', 50), [0, 7 / 12]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'eighth', 100), [0, 2 / 3]);

      // 16分音符: 8分ペアごとの裏拍にスウィング比率が適用される
      assertArrayAlmostEqual(computeSubdivisionOffsets('4/4', 'sixteenth', 0), [0, 0.25, 0.5, 0.75]);
      assertArrayAlmostEqual(
        computeSubdivisionOffsets('4/4', 'sixteenth', 100),
        [0, 1 / 3, 0.5, 5 / 6]
      );
    });

    test('6/8・7/8 の各細分モードで音価基準のオフセットが算出されること', () => {
      // quarter 指定時は eighth へ正規化されて [0]
      assertArrayAlmostEqual(computeSubdivisionOffsets('6/8', 'quarter', 100), [0]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('6/8', 'eighth', 100), [0]);

      // 8分拍子の 16分音符は 1カウントを2分割し、スウィング対象となる
      assertArrayAlmostEqual(computeSubdivisionOffsets('6/8', 'sixteenth', 0), [0, 0.5]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('7/8', 'sixteenth', 50), [0, 7 / 12]);
      assertArrayAlmostEqual(computeSubdivisionOffsets('7/8', 'sixteenth', 100), [0, 2 / 3]);

      // 3連符は均等3分割
      assertArrayAlmostEqual(computeSubdivisionOffsets('6/8', 'triplet', 100), [0, 1 / 3, 2 / 3]);
    });
  });
});

describe('MetronomeEngine クラス動作', () => {
  describe('拍子・アクセント・細分・スウィングの状態管理', () => {
    test('コンストラクタ初期値と後方互換オプション（beatsPerBar）が正しく機能すること', () => {
      const engine = new MetronomeEngine();
      assert.equal(engine.getBpm(), DEFAULT_BPM);
      assert.equal(engine.getTimeSignature(), '4/4');
      assert.equal(engine.getBeatsPerBar(), 4);
      assert.equal(engine.getBeatUnit(), 4);
      assert.deepEqual(engine.getAccentBeats(), [1]);
      assert.equal(engine.getSubdivision(), 'quarter');
      assert.equal(engine.getSwing(), 0);

      // 後方互換: beatsPerBar のみ指定
      const legacy = new MetronomeEngine({ beatsPerBar: 3, accentBeats: [1, 3] });
      assert.equal(legacy.getTimeSignature(), '3/4');
      assert.equal(legacy.getBeatsPerBar(), 3);
      assert.deepEqual(legacy.getAccentBeats(), [1, 3]);
    });

    test('拍子変更で初期アクセント・拍数・細分正規化が連動すること', () => {
      const engine = new MetronomeEngine({ timeSignature: '4/4', subdivision: 'quarter' });
      engine.setTimeSignature('6/8');

      assert.equal(engine.getTimeSignature(), '6/8');
      assert.equal(engine.getBeatsPerBar(), 6);
      assert.equal(engine.getBeatUnit(), 8);
      assert.deepEqual(engine.getAccentBeats(), [1, 4]);
      // 4/4 の 'quarter' は 6/8 への変更に伴い 'eighth' に正規化される
      assert.equal(engine.getSubdivision(), 'eighth');
    });

    test('任意アクセント設定・全拍OFF・個別トグルが昇順で管理されること', () => {
      const engine = new MetronomeEngine({ timeSignature: '5/4' });

      // 全拍OFF（空配列）を許可
      assert.deepEqual(engine.setAccentBeats([]), []);
      assert.equal(engine.isAccentBeat(1), false);

      // 個別トグルと昇順ソート、範囲外拍の無視
      engine.setBeatAccent(4, true);
      engine.setBeatAccent(2, true);
      engine.setBeatAccent(99, true); // 範囲外は無視
      assert.deepEqual(engine.getAccentBeats(), [2, 4]);

      engine.setBeatAccent(2, false);
      assert.deepEqual(engine.getAccentBeats(), [4]);
    });
  });

  describe('クリック合成（3段階音色）とスケジューラ動作', () => {
    test('scheduleClick が 3段階の音色と後方互換 boolean を正しく使い分けること', () => {
      const engine = new MetronomeEngine();
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();

      engine.scheduleClick(1.0, 'accent');
      engine.scheduleClick(1.5, 'normal');
      engine.scheduleClick(1.75, 'subdivision');
      engine.scheduleClick(2.0, true);  // 後方互換 boolean
      engine.scheduleClick(2.5, false); // 後方互換 boolean

      assert.deepEqual(mockCtx.scheduledClicks, [
        { time: 1.0, freqHz: 1200, peakGain: 1.0 },
        { time: 1.5, freqHz: 800, peakGain: 0.68 },
        { time: 1.75, freqHz: 600, peakGain: 0.34 },
        { time: 2.0, freqHz: 1200, peakGain: 1.0 },
        { time: 2.5, freqHz: 800, peakGain: 0.68 },
      ]);
    });

    test('4/4（120 BPM）と 6/8（120 BPM）で4分音符基準のテンポ間隔（6/8は倍速）になること', () => {
      // 4/4, 120 BPM -> 1拍 = 0.5秒
      const engine44 = new MetronomeEngine({ bpm: 120, timeSignature: '4/4', subdivision: 'quarter' });
      const ctx44 = createMockAudioContext(0);
      engine44.audioContext = ctx44;
      engine44.masterGain = ctx44.createGain();
      engine44.isPlaying = true;
      engine44._nextNoteTime = 0;
      engine44.lookaheadSec = 0.6; // 0.0 と 0.5 の2拍分を先読み範囲に含める

      engine44._schedulerTick();
      assert.deepEqual(
        ctx44.scheduledClicks.map((c) => c.time),
        [0, 0.5]
      );

      // 6/8, 120 BPM -> 1カウント（8分音符）= 0.25秒（倍速）
      const engine68 = new MetronomeEngine({ bpm: 120, timeSignature: '6/8', subdivision: 'eighth' });
      const ctx68 = createMockAudioContext(0);
      engine68.audioContext = ctx68;
      engine68.masterGain = ctx68.createGain();
      engine68.isPlaying = true;
      engine68._nextNoteTime = 0;
      engine68.lookaheadSec = 0.6; // 0.0, 0.25, 0.5 の3カウント分を先読み

      engine68._schedulerTick();
      assert.deepEqual(
        ctx68.scheduledClicks.map((c) => c.time),
        [0, 0.25, 0.5]
      );
      // 1拍目はアクセント、2・3拍目は通常
      assert.deepEqual(
        ctx68.scheduledClicks.map((c) => c.freqHz),
        [1200, 800, 800]
      );
    });

    test('細分有効時はウラ音も音声予約しつつ、拍インジケーター同期キューには拍頭のみ積むこと', () => {
      const engine = new MetronomeEngine({
        bpm: 120,
        timeSignature: '4/4',
        subdivision: 'eighth',
        swing: 100, // ウラ音は 2/3 位置（0.5s * 2/3 = 1/3s）
      });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();
      engine.isPlaying = true;
      engine._nextNoteTime = 0;
      engine.lookaheadSec = 0.4; // 1拍目（0s と 1/3s）を予約

      engine._schedulerTick();

      assert.equal(mockCtx.scheduledClicks.length, 2);
      assert.equal(mockCtx.scheduledClicks[0].freqHz, 1200); // 1拍目頭（アクセント）
      assert.equal(mockCtx.scheduledClicks[1].freqHz, 600);  // ウラ音（細分）
      assert.ok(Math.abs(mockCtx.scheduledClicks[1].time - 1 / 3) < 1e-6);

      // 拍インジケーター同期キューには拍頭のみ1件だけ入る
      assert.equal(engine._scheduledBeats.length, 1);
      assert.deepEqual(engine._scheduledBeats[0], {
        bar: 1,
        beat: 1,
        isAccent: true,
        time: 0,
      });

      // 時刻が 0.35s に進んでも consumeDueBeats は拍頭イベント1件のみ返す
      mockCtx.currentTime = 0.35;
      const due = engine.consumeDueBeats();
      assert.equal(due.length, 1);
      assert.equal(due[0].beat, 1);
    });

    test('再生中に拍数が減る拍子変更を行っても _nextBeat が安全に次小節の1拍目へ折り返すこと', () => {
      const engine = new MetronomeEngine({ timeSignature: '5/4' });
      engine.isPlaying = true;
      engine._nextBar = 2;
      engine._nextBeat = 5; // 5拍目を予約予定の状態

      // 3/4 に変更すると beatsPerBar=3 になり、5 > 3 なので 3小節目1拍目へ折り返す
      engine.setTimeSignature('3/4');
      assert.equal(engine._nextBar, 3);
      assert.equal(engine._nextBeat, 1);
    });
  });
});
