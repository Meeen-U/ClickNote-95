import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_SOUND_BARS,
  MAX_SOUND_BARS,
  DEFAULT_SOUND_BARS,
  MIN_SILENT_BARS,
  MAX_SILENT_BARS,
  DEFAULT_SILENT_BARS,
  normalizeMuteBarsConfig,
  evaluateMuteCycleBar,
  MuteBarsController,
} from '../js/audio/mute-bars.js';
import { MetronomeEngine } from '../js/audio/metronome-engine.js';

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
function assertArrayAlmostEqual(actual, expected, epsilon = 1e-5) {
  assert.equal(
    actual.length,
    expected.length,
    `配列長が一致しません: actual=${actual.length}, expected=${expected.length}`
  );
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= epsilon,
      `index ${i}: expected ${expected[i]}, got ${actual[i]}`
    );
  }
}

/**
 * モック AudioContext の時計を一定刻みで進めながら、先読みスケジューラと拍消費（UI同期）を駆動するヘルパー。
 * 各ステップで消費された拍イベント一覧も返す。
 */
function advanceEngineClock(engine, mockCtx, targetTimeSec, stepSec = 0.05) {
  const consumedBeats = [];
  const target = Number(targetTimeSec.toFixed(6));
  while (mockCtx.currentTime < target) {
    const nextTime = Math.min(target, Number((mockCtx.currentTime + stepSec).toFixed(6)));
    mockCtx.currentTime = nextTime;
    engine._schedulerTick();
    const due = engine.consumeDueBeats();
    consumedBeats.push(...due);
    if (!engine.isPlaying) {
      break;
    }
  }
  return consumedBeats;
}

describe('MuteBars 定数・純粋関数（A. 設定バリデーションと周期判定）', () => {
  describe('定数定義とデフォルト設定', () => {
    test('鳴らす小節数・無音の小節数の許容範囲と初期値が仕様通り定義されていること', () => {
      assert.equal(MIN_SOUND_BARS, 1);
      assert.equal(MAX_SOUND_BARS, 64);
      assert.equal(DEFAULT_SOUND_BARS, 2);

      assert.equal(MIN_SILENT_BARS, 1);
      assert.equal(MAX_SILENT_BARS, 64);
      assert.equal(DEFAULT_SILENT_BARS, 2);
    });

    test('normalizeMuteBarsConfig が引数省略時にデフォルト設定（OFF, 鳴2, 無2）を返すこと', () => {
      assert.deepEqual(normalizeMuteBarsConfig(), {
        enabled: false,
        soundBars: 2,
        silentBars: 2,
      });
    });
  });

  describe('normalizeMuteBarsConfig の境界値クランプ・小数丸め・不正値フォールバック', () => {
    test('上下限（1〜64）を超える数値および小数が四捨五入のうえクランプされること', () => {
      assert.deepEqual(
        normalizeMuteBarsConfig({ enabled: true, soundBars: 0, silentBars: -5 }),
        { enabled: true, soundBars: 1, silentBars: 1 }
      );
      assert.deepEqual(
        normalizeMuteBarsConfig({ enabled: true, soundBars: 65, silentBars: 999 }),
        { enabled: true, soundBars: 64, silentBars: 64 }
      );
      assert.deepEqual(
        normalizeMuteBarsConfig({ enabled: false, soundBars: 3.4, silentBars: 1.6 }),
        { enabled: false, soundBars: 3, silentBars: 2 }
      );
    });

    test('null・空文字・NaN・boolean などの不正値が fallbackConfig またはデフォルト値へフォールバックすること', () => {
      const fallbackConfig = {
        enabled: true,
        soundBars: 6,
        silentBars: 2,
      };

      assert.deepEqual(
        normalizeMuteBarsConfig(
          {
            enabled: 'yes',
            soundBars: '',
            silentBars: null,
          },
          { fallbackConfig }
        ),
        {
          enabled: true,
          soundBars: 6,
          silentBars: 2,
        }
      );

      assert.deepEqual(
        normalizeMuteBarsConfig(
          {
            enabled: 1,
            soundBars: Number.NaN,
            silentBars: true,
          },
          { fallbackConfig }
        ),
        {
          enabled: true,
          soundBars: 6,
          silentBars: 2,
        }
      );

      assert.deepEqual(normalizeMuteBarsConfig(null), {
        enabled: false,
        soundBars: DEFAULT_SOUND_BARS,
        silentBars: DEFAULT_SILENT_BARS,
      });
    });
  });

  describe('evaluateMuteCycleBar の周期判定と完了サイクル数', () => {
    test('負のオフセット（再生途中ONでの次小節頭待機中）では pending かつ非ミュートを返すこと', () => {
      const config = normalizeMuteBarsConfig({ enabled: true, soundBars: 3, silentBars: 1 });
      assert.deepEqual(evaluateMuteCycleBar(-1, config), {
        phase: 'pending',
        isMuted: false,
        stepInPhase: 0,
        phaseTotalBars: 3,
        completedCycles: 0,
      });
    });

    test('2+2・3+1・1+3 の各周期で sound / silent・stepInPhase・completedCycles が正確に算出されること', () => {
      // 1. デフォルト周期（鳴2 + 無2 = 4小節周期）
      const cfg22 = normalizeMuteBarsConfig({ enabled: true, soundBars: 2, silentBars: 2 });
      assert.deepEqual(evaluateMuteCycleBar(0, cfg22), {
        phase: 'sound',
        isMuted: false,
        stepInPhase: 1,
        phaseTotalBars: 2,
        completedCycles: 0,
      });
      assert.deepEqual(evaluateMuteCycleBar(1, cfg22), {
        phase: 'sound',
        isMuted: false,
        stepInPhase: 2,
        phaseTotalBars: 2,
        completedCycles: 0,
      });
      assert.deepEqual(evaluateMuteCycleBar(2, cfg22), {
        phase: 'silent',
        isMuted: true,
        stepInPhase: 1,
        phaseTotalBars: 2,
        completedCycles: 0,
      });
      assert.deepEqual(evaluateMuteCycleBar(3, cfg22), {
        phase: 'silent',
        isMuted: true,
        stepInPhase: 2,
        phaseTotalBars: 2,
        completedCycles: 0,
      });
      // 2周目突入（offset=4）で completedCycles が 1 にカウントアップされる
      assert.deepEqual(evaluateMuteCycleBar(4, cfg22), {
        phase: 'sound',
        isMuted: false,
        stepInPhase: 1,
        phaseTotalBars: 2,
        completedCycles: 1,
      });

      // 2. 3小節鳴 + 1小節無音（4小節周期）
      const cfg31 = normalizeMuteBarsConfig({ enabled: true, soundBars: 3, silentBars: 1 });
      assert.equal(evaluateMuteCycleBar(0, cfg31).isMuted, false);
      assert.equal(evaluateMuteCycleBar(2, cfg31).stepInPhase, 3);
      assert.deepEqual(evaluateMuteCycleBar(3, cfg31), {
        phase: 'silent',
        isMuted: true,
        stepInPhase: 1,
        phaseTotalBars: 1,
        completedCycles: 0,
      });
      assert.equal(evaluateMuteCycleBar(8, cfg31).completedCycles, 2);

      // 3. 1小節鳴 + 3小節無音（4小節周期）
      const cfg13 = normalizeMuteBarsConfig({ enabled: true, soundBars: 1, silentBars: 3 });
      assert.deepEqual(evaluateMuteCycleBar(0, cfg13), {
        phase: 'sound',
        isMuted: false,
        stepInPhase: 1,
        phaseTotalBars: 1,
        completedCycles: 0,
      });
      assert.deepEqual(evaluateMuteCycleBar(1, cfg13), {
        phase: 'silent',
        isMuted: true,
        stepInPhase: 1,
        phaseTotalBars: 3,
        completedCycles: 0,
      });
      assert.deepEqual(evaluateMuteCycleBar(3, cfg13), {
        phase: 'silent',
        isMuted: true,
        stepInPhase: 3,
        phaseTotalBars: 3,
        completedCycles: 0,
      });
    });
  });
});

describe('MuteBarsController クラス単体動作', () => {
  test('状態管理メソッドと getStatus() の2箇所ラベル（groupLabel / statusBarLabel）が仕様通り遷移すること', () => {
    const controller = new MuteBarsController();
    assert.equal(controller.isEnabled(), false);
    assert.equal(controller.getSoundBars(), 2);
    assert.equal(controller.getSilentBars(), 2);

    // 1. OFF時
    assert.deepEqual(controller.getStatus({ isPlaying: false, currentBar: 1 }), {
      state: 'off',
      isMuted: false,
      groupLabel: '状態: OFF',
      statusBarLabel: '消音小節: OFF',
      stepInPhase: null,
      phaseTotalBars: null,
      completedCycles: 0,
    });

    // 2. ON停止中（デフォルト 2/2 および設定変更後 3/1）
    controller.setEnabled(true);
    assert.deepEqual(controller.getStatus({ isPlaying: false, currentBar: 1 }), {
      state: 'standby',
      isMuted: false,
      groupLabel: '待機 (鳴2 / 無2)',
      statusBarLabel: '消音小節: ON (2/2)',
      stepInPhase: null,
      phaseTotalBars: null,
      completedCycles: 0,
    });

    controller.configure({ soundBars: 2, silentBars: 2 });
    controller.startSession(1);
    assert.equal(controller.getCycleOriginBar(), 1);

    // 3. 再生中・鳴らす小節（1〜2小節目）
    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 1 }), {
      state: 'sound',
      isMuted: false,
      groupLabel: '鳴 (1/2小節)',
      statusBarLabel: '消音小節: 鳴 (1/2)',
      stepInPhase: 1,
      phaseTotalBars: 2,
      completedCycles: 0,
    });
    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 2 }), {
      state: 'sound',
      isMuted: false,
      groupLabel: '鳴 (2/2小節)',
      statusBarLabel: '消音小節: 鳴 (2/2)',
      stepInPhase: 2,
      phaseTotalBars: 2,
      completedCycles: 0,
    });

    // 4. 再生中・無音の小節（3〜4小節目）
    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 3 }), {
      state: 'silent',
      isMuted: true,
      groupLabel: '無音 (1/2小節)',
      statusBarLabel: '消音小節: 無音 (1/2)',
      stepInPhase: 1,
      phaseTotalBars: 2,
      completedCycles: 0,
    });
    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 4 }), {
      state: 'silent',
      isMuted: true,
      groupLabel: '無音 (2/2小節)',
      statusBarLabel: '消音小節: 無音 (2/2)',
      stepInPhase: 2,
      phaseTotalBars: 2,
      completedCycles: 0,
    });

    // 5. 再生中の途中ON（2小節目演奏中に次小節＝3小節目開始として有効化）
    controller.stopSession();
    controller.setEnabled(false);
    controller.setEnabled(true, { isPlaying: true, nextCycleStartBar: 3 });
    assert.equal(controller.getCycleOriginBar(), 3);
    assert.equal(controller.evaluateBar(2).isMuted, false);
    assert.equal(controller.evaluateBar(2).phase, 'pending');

    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 2 }), {
      state: 'pending',
      isMuted: false,
      groupLabel: '次小節から開始',
      statusBarLabel: '消音小節: 次小節から',
      stepInPhase: 0,
      phaseTotalBars: 2,
      completedCycles: 0,
    });

    // 3小節目に到達すると鳴 1/2 小節として開始される
    assert.deepEqual(controller.getStatus({ isPlaying: true, currentBar: 3 }), {
      state: 'sound',
      isMuted: false,
      groupLabel: '鳴 (1/2小節)',
      statusBarLabel: '消音小節: 鳴 (1/2)',
      stepInPhase: 1,
      phaseTotalBars: 2,
      completedCycles: 0,
    });

    // reset() で起点小節が初期状態（1小節目）に戻ること
    controller.reset();
    assert.equal(controller.getCycleOriginBar(), 1);
  });
});

describe('MetronomeEngine × MuteBars 音声スケジューリングとUI同期（B・C）', () => {
  test('B-1: 2小節鳴＋2小節無音（4/4, 120 BPM）で3〜4小節目が完全無音となり、5小節目1拍目（+8.0s）でアクセント拍が復帰すること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      subdivision: 'quarter',
      muteBars: {
        enabled: true,
        soundBars: 2,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time; // 初回クリック時刻（START_OFFSET_SEC = 0.03s）

    // 5小節目1拍目（t0 + 8.0s）が発音・消費される直後まで時計を進める（5小節目2拍目 t0 + 8.5s は先読み範囲外）
    advanceEngineClock(engine, mockCtx, t0 + 8.1);

    // 1〜2小節目（8拍）＋ 5小節目1拍目（1拍）＝ 合計9発のみ予約され、3〜4小節目（t0 + 4.0s 〜 t0 + 7.5s）は予約0件
    assert.equal(mockCtx.scheduledClicks.length, 9);

    const expectedOffsets = [
      // 1小節目（鳴 1/2）
      0.0, 0.5, 1.0, 1.5,
      // 2小節目（鳴 2/2）
      2.0, 2.5, 3.0, 3.5,
      // 3〜4小節目（無音 1/2, 2/2: 4.0s〜7.5s はオシレーター予約なし）
      // 5小節目1拍目（2周目の鳴 1/2: ちょうど +8.0s で着地確認クリック復帰）
      8.0,
    ];
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      expectedOffsets
    );

    // 5小節目1拍目がアクセント音色（1200Hz / 1.0）で復帰していること
    const resumeClick = mockCtx.scheduledClicks[8];
    assert.equal(resumeClick.freqHz, 1200);
    assert.equal(resumeClick.peakGain, 1.0);
    assert.equal(engine.getMuteBarsStatus().completedCycles, 1);
  });

  test('B-2: 細分（sixteenth / triplet）＋スウィング（100%）有効時も、無音小節中は拍頭・細分ウラ音（600Hz）ともに完全無音になること', async (t) => {
    // 1. 16分音符 ＋ スウィング 100%（1拍あたり拍頭1発＋ウラ音3発＝4発、1小節16発）
    const engine16 = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      subdivision: 'sixteenth',
      swing: 100,
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine16.stop());

    const ctx16 = createMockAudioContext(0);
    engine16.audioContext = ctx16;
    engine16.masterGain = ctx16.createGain();

    await engine16.start();
    const t0 = ctx16.scheduledClicks[0].time;

    // 2小節目（無音小節: t0 + 2.0s 〜 t0 + 4.0s）の終わり手前（t0 + 3.85s、3小節目頭 t0 + 4.0s の先読み前）まで進める
    advanceEngineClock(engine16, ctx16, t0 + 3.85);

    // 1小節目の16発のみ予約され、2小節目は拍頭も細分ウラ音（600Hz）も一切予約されていないこと
    assert.equal(ctx16.scheduledClicks.length, 16);
    assert.ok(ctx16.scheduledClicks.every((c) => c.time < t0 + 2.0));
    assert.equal(ctx16.scheduledClicks.filter((c) => c.freqHz === 600).length, 12);

    engine16.stop();

    // 2. 3連符（triplet: 1拍あたり3発、1小節12発）でも同様に無音小節中は予約0件になること
    const engineTriplet = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      subdivision: 'triplet',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engineTriplet.stop());

    const ctxTriplet = createMockAudioContext(0);
    engineTriplet.audioContext = ctxTriplet;
    engineTriplet.masterGain = ctxTriplet.createGain();

    await engineTriplet.start();
    const t0Tri = ctxTriplet.scheduledClicks[0].time;

    advanceEngineClock(engineTriplet, ctxTriplet, t0Tri + 3.85);
    assert.equal(ctxTriplet.scheduledClicks.length, 12);
    assert.ok(ctxTriplet.scheduledClicks.every((c) => c.time < t0Tri + 2.0));
  });

  test('C-1/C-2/C-3: 無音小節中も拍イベントが進行し、100ms先読み境界で早期消灯・早期点灯せず発音時刻ちょうどに isCurrentBarMuted とラベルが切り替わること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120, // 1拍 = 0.5s, 1小節 = 2.0s
      timeSignature: '4/4',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine.stop());

    // 停止中（ON待機）のステータス確認
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.deepEqual(engine.getMuteBarsStatus(), {
      state: 'standby',
      isMuted: false,
      groupLabel: '待機 (鳴1 / 無1)',
      statusBarLabel: '消音小節: ON (1/1)',
      stepInPhase: null,
      phaseTotalBars: null,
      completedCycles: 0,
    });

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time; // 0.03s

    // 1小節目4拍目発音後、かつ2小節目1拍目（t0 + 2.0s = 2.03s）の50ms手前（1.98s）まで進める
    // ※ 1.98s 時点では lookahead(0.1s) により2小節目1拍目（無音小節）は既に先読み処理済み
    const beatsBar1 = advanceEngineClock(engine, mockCtx, t0 + 1.95, 0.05);
    mockCtx.currentTime = Number((t0 + 1.95).toFixed(6)); // 1.98s（先読み範囲 2.08s > 2.03s）
    engine._schedulerTick();
    const extraBeforeBoundary = engine.consumeDueBeats();
    assert.equal(extraBeforeBoundary.length, 0);
    assert.equal(beatsBar1.length, 4);

    // 先読み済みでも発音時刻（2.03s）に達するまでは 1小節目4拍目（鳴）のまま維持され、早期消灯しない
    assert.equal(engine.currentBar, 1);
    assert.equal(engine.currentBeat, 4);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(engine.getMuteBarsStatus().state, 'sound');
    assert.equal(engine.getMuteBarsStatus().groupLabel, '鳴 (1/1小節)');
    assert.equal(engine.getMuteBarsStatus().statusBarLabel, '消音小節: 鳴 (1/1)');

    // 2小節目1拍目の発音時刻ちょうど（t0 + 2.0s = 2.03s）に到達した瞬間に無音状態へ切り替わる
    assert.ok(Math.abs(engine._scheduledBeats[0].time - (t0 + 2.0)) < 1e-9);
    mockCtx.currentTime = engine._scheduledBeats[0].time;
    engine._schedulerTick();
    const dueBar2Beat1 = engine.consumeDueBeats();
    assert.equal(dueBar2Beat1.length, 1);
    assert.equal(dueBar2Beat1[0].bar, 2);
    assert.equal(dueBar2Beat1[0].beat, 1);
    assert.equal(engine.currentBar, 2);
    assert.equal(engine.currentBeat, 1);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.deepEqual(engine.getMuteBarsStatus(), {
      state: 'silent',
      isMuted: true,
      groupLabel: '無音 (1/1小節)',
      statusBarLabel: '消音小節: 無音 (1/1)',
      stepInPhase: 1,
      phaseTotalBars: 1,
      completedCycles: 0,
    });

    // 無音小節中（2小節目2〜4拍目）も consumeDueBeats() から拍頭イベントが発音時刻通りに返り小節・拍が進む
    // 3小節目1拍目（t0 + 4.0s = 4.03s）の50ms手前（t0 + 3.95s = 3.98s）まで進める
    // ※ 3.98s 時点では3小節目1拍目のクリック音は先読み予約済みだが、まだ無音表示を維持する（早期点灯しない）
    const silentRemainingBeats = advanceEngineClock(engine, mockCtx, t0 + 3.95, 0.05);
    assert.deepEqual(
      silentRemainingBeats.map((b) => ({ bar: b.bar, beat: b.beat })),
      [
        { bar: 2, beat: 2 },
        { bar: 2, beat: 3 },
        { bar: 2, beat: 4 },
      ]
    );
    assert.equal(engine.currentBar, 2);
    assert.equal(engine.currentBeat, 4);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getMuteBarsStatus().state, 'silent');

    // 3小節目1拍目の発音時刻ちょうど（t0 + 4.0s = 4.03s）で鳴状態・インジケーター点灯可能状態へ復帰する
    assert.ok(Math.abs(engine._scheduledBeats[0].time - (t0 + 4.0)) < 1e-9);
    mockCtx.currentTime = engine._scheduledBeats[0].time;
    engine._schedulerTick();
    const dueBar3Beat1 = engine.consumeDueBeats();
    assert.equal(dueBar3Beat1.length, 1);
    assert.equal(dueBar3Beat1[0].bar, 3);
    assert.equal(dueBar3Beat1[0].beat, 1);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.deepEqual(engine.getMuteBarsStatus(), {
      state: 'sound',
      isMuted: false,
      groupLabel: '鳴 (1/1小節)',
      statusBarLabel: '消音小節: 鳴 (1/1)',
      stepInPhase: 1,
      phaseTotalBars: 1,
      completedCycles: 1,
    });
  });
});

describe('再生中の動的切り替え・設定ロック・停止／再スタート（D）', () => {
  test('D-1: 再生中は configureMuteBars() による小節数変更がロック（無視）され、停止後に変更可能になること', async (t) => {
    const engine = new MetronomeEngine({
      muteBars: {
        enabled: true,
        soundBars: 2,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();

    const locked = engine.configureMuteBars({ soundBars: 8, silentBars: 4, enabled: false });
    assert.deepEqual(locked, { enabled: true, soundBars: 2, silentBars: 2 });
    assert.deepEqual(engine.getMuteBarsConfig(), { enabled: true, soundBars: 2, silentBars: 2 });

    engine.stop();
    const updated = engine.configureMuteBars({ soundBars: 3, silentBars: 1 });
    assert.deepEqual(updated, { enabled: true, soundBars: 3, silentBars: 1 });
    assert.deepEqual(engine.getMuteBarsConfig(), { enabled: true, soundBars: 3, silentBars: 1 });
  });

  test('D-2: 再生途中の小節半ば（2小節目2拍目経過後）に OFF→ON にした際、2小節目は鳴り続け（pending）、3小節目頭から鳴1小節目を開始して5〜6小節目が無音になること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120, // 1拍 = 0.5s, 1小節 = 2.0s
      timeSignature: '4/4',
      muteBars: {
        enabled: false,
        soundBars: 2,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time; // 0.03s

    // 2小節目2拍目（t0 + 2.5s）が鳴った直後の t0 + 2.6s まで進める（3拍目 t0 + 3.0s は未予約）
    advanceEngineClock(engine, mockCtx, t0 + 2.6);
    assert.equal(engine.currentBar, 2);
    assert.equal(engine.currentBeat, 2);
    assert.equal(engine.isMuteBarsEnabled(), false);

    // 再生途中に OFF → ON へ切り替え
    assert.equal(engine.setMuteBarsEnabled(true), true);
    assert.equal(engine.isMuteBarsEnabled(), true);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.deepEqual(engine.getMuteBarsStatus(), {
      state: 'pending',
      isMuted: false,
      groupLabel: '次小節から開始',
      statusBarLabel: '消音小節: 次小節から',
      stepInPhase: 0,
      phaseTotalBars: 2,
      completedCycles: 0,
    });

    // 2小節目の残り（3・4拍目）はそのまま鳴り切る（合計8拍）
    advanceEngineClock(engine, mockCtx, t0 + 3.6);
    assert.equal(mockCtx.scheduledClicks.length, 8);
    assert.equal(engine.getMuteBarsStatus().state, 'pending');

    // 3小節目頭（t0 + 4.0s）から「鳴 1/2 小節」、4小節目（t0 + 6.0s）が「鳴 2/2 小節」になる
    advanceEngineClock(engine, mockCtx, t0 + 4.1);
    assert.equal(engine.currentBar, 3);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(engine.getMuteBarsStatus().groupLabel, '鳴 (1/2小節)');

    advanceEngineClock(engine, mockCtx, t0 + 6.1);
    assert.equal(engine.currentBar, 4);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(engine.getMuteBarsStatus().groupLabel, '鳴 (2/2小節)');

    // 5〜6小節目（t0 + 8.0s 〜 t0 + 12.0s）が無音小節となり、クリック予約数は1〜4小節目の16拍のまま増えない
    advanceEngineClock(engine, mockCtx, t0 + 8.1);
    assert.equal(engine.currentBar, 5);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getMuteBarsStatus().groupLabel, '無音 (1/2小節)');

    advanceEngineClock(engine, mockCtx, t0 + 11.85);
    assert.equal(engine.currentBar, 6);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getMuteBarsStatus().groupLabel, '無音 (2/2小節)');
    assert.equal(mockCtx.scheduledClicks.length, 16);

    // 7小節目1拍目（t0 + 12.0s）で再びクリックが復帰する
    advanceEngineClock(engine, mockCtx, t0 + 12.1);
    assert.equal(engine.currentBar, 7);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(mockCtx.scheduledClicks.length, 17);
    assert.ok(Math.abs(mockCtx.scheduledClicks[16].time - (t0 + 12.0)) < 1e-5);
  });

  test('D-3: 無音小節の途中で ON→OFF にした際、次の小節を待たず直後の未予約拍から即座にクリック音が復帰し isCurrentBarMuted() === false になること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120, // 1拍 = 0.5s, 1小節 = 2.0s
      timeSignature: '4/4',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time; // 0.03s

    // 2小節目（無音1小節目）の2拍目（t0 + 2.5s）経過直後の t0 + 2.6s まで進める（3拍目 t0 + 3.0s は未予約）
    advanceEngineClock(engine, mockCtx, t0 + 2.6);
    assert.equal(engine.currentBar, 2);
    assert.equal(engine.currentBeat, 2);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(mockCtx.scheduledClicks.length, 4); // 1小節目の4拍のみ

    // 無音小節の真っ最中に ON → OFF へ切り替え
    assert.equal(engine.setMuteBarsEnabled(false), false);
    assert.equal(engine.isMuteBarsEnabled(), false);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.deepEqual(engine.getMuteBarsStatus(), {
      state: 'off',
      isMuted: false,
      groupLabel: '状態: OFF',
      statusBarLabel: '消音小節: OFF',
      stepInPhase: null,
      phaseTotalBars: null,
      completedCycles: 0,
    });

    // 3小節目を待たず、2小節目の3拍目（t0 + 3.0s）・4拍目（t0 + 3.5s）から即座にクリックが発音予約されること
    advanceEngineClock(engine, mockCtx, t0 + 3.6);
    assert.equal(mockCtx.scheduledClicks.length, 6);
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.slice(4).map((c) => c.time - t0),
      [3.0, 3.5]
    );
    assert.deepEqual(
      mockCtx.scheduledClicks.slice(4).map((c) => c.freqHz),
      [800, 800]
    );
  });

  test('D-4: 無音小節の途中で stop() して再度 start() した際、周期がリセットされて必ず1小節目（鳴1小節目）から始まること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 2小節目（無音小節）の途中まで進めて停止する
    advanceEngineClock(engine, mockCtx, t0 + 2.6);
    assert.equal(engine.isCurrentBarMuted(), true);

    engine.stop();
    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(engine.getMuteBarsStatus().state, 'standby');

    // 再スタートすると無音状態の残りからではなく、必ず1小節目（鳴 1/1 小節）から開始される
    const clicksBeforeRestart = mockCtx.scheduledClicks.length;
    await engine.start();
    mockCtx.currentTime = Number((mockCtx.currentTime + 0.05).toFixed(6));
    engine.consumeDueBeats();

    assert.equal(engine.currentBar, 1);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(engine.getMuteBarsStatus().state, 'sound');
    assert.equal(engine.getMuteBarsStatus().groupLabel, '鳴 (1/1小節)');
    assert.ok(mockCtx.scheduledClicks.length > clicksBeforeRestart);
    assert.equal(mockCtx.scheduledClicks[clicksBeforeRestart].freqHz, 1200);
  });
});

describe('テンポトレーナー同時ON・6/8倍速拍子・拍子変更との複合結合（E）', () => {
  test('E-1a: テンポトレーナー（小節モード）と同時ON時、無音小節の頭でもBPM昇速が行われて無音小節長が新BPMになり、無音明けに新BPMで鳴ること', async (t) => {
    // 1小節ごとに 60 → 90 → 120 BPM へ昇速 ＆ 鳴1 + 無1
    // 1小節目（鳴）: 60 BPM（1拍1.0s, 小節長4.0s -> t0 + 0.0, 1.0, 2.0, 3.0）
    // 2小節目（無）: 90 BPM へ昇速！（1拍2/3s, 小節長 8/3s ≒ 2.66667s -> 予約0件）
    // 3小節目（鳴・最終段階）: 120 BPM へ昇速！（1拍0.5s, 小節長2.0s -> t0 + 6.66667, 7.16667, 7.66667, 8.16667）
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      subdivision: 'quarter',
      tempoTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 30,
        intervalUnit: 'bars',
        intervalBars: 1,
      },
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 2小節目（無音小節）の途中（t0 + 4.5s）で BPM が 90 に昇速し、かつ消音状態であること
    advanceEngineClock(engine, mockCtx, t0 + 4.5);
    assert.equal(engine.currentBar, 2);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getBpm(), 90);

    // 完走（t0 + 4.0 + 8/3 + 2.0 ≒ t0 + 8.66667s）まで進める
    advanceEngineClock(engine, mockCtx, t0 + 9.2);

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 120);
    assert.equal(mockCtx.scheduledClicks.length, 8);

    const bar3Offset = 4.0 + 8 / 3; // 6.666666...s（無音小節が 90 BPM で進行した証拠）
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      [
        0.0, 1.0, 2.0, 3.0,
        bar3Offset, bar3Offset + 0.5, bar3Offset + 1.0, bar3Offset + 1.5,
      ]
    );
  });

  test('E-1b: テンポトレーナー（秒モード）と同時ON時、無音小節突入時の小節頭で秒経過昇速が適用され無音明けに新BPMで鳴ること', async (t) => {
    // 4/4, 60 → 120 BPM（5秒間隔）＆ 鳴2 + 無2
    // 1〜2小節目（鳴, 60 BPM, 各4.0s = 計8.0s）: 5秒経過後に迎える3小節目頭（t0 + 8.0s）で 120 BPM へ昇速
    // 3〜4小節目（無, 120 BPM, 各2.0s = 計4.0s）: 無音のまま 120 BPM で4秒進行（予約0件）
    // 5小節目（鳴, 120 BPM, 2.0s）: t0 + 12.0s から 0.5s 間隔で4拍発音し、t0 + 14.0s（最終段階開始から6.0s >= 5s）で完走停止
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      subdivision: 'quarter',
      tempoTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 60,
        intervalUnit: 'seconds',
        intervalSeconds: 5,
      },
      muteBars: {
        enabled: true,
        soundBars: 2,
        silentBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 3小節目（無音1小節目: t0 + 8.1s）に入った時点で 120 BPM に昇速していること
    advanceEngineClock(engine, mockCtx, t0 + 8.1);
    assert.equal(engine.currentBar, 3);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getBpm(), 120);

    // 完走（t0 + 14.0s）後まで進める
    advanceEngineClock(engine, mockCtx, t0 + 14.5);
    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(mockCtx.scheduledClicks.length, 12);

    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      [
        // 1〜2小節目（60 BPM・鳴）
        0.0, 1.0, 2.0, 3.0,
        4.0, 5.0, 6.0, 7.0,
        // 3〜4小節目（120 BPM・無音: t0 + 8.0s 〜 t0 + 12.0s）
        // 5小節目（120 BPM・鳴）
        12.0, 12.5, 13.0, 13.5,
      ]
    );
  });

  test('E-2: テンポトレーナー最終維持段階の最後の小節が「無音小節」に当たる場合でも、無音小節を最後まで経過した次小節頭時刻で正確に完走自動停止すること', async (t) => {
    // startBpm: 80, endBpm: 100, stepBpm: 20, intervalBars: 2 ＆ soundBars: 1, silentBars: 1（4/4）
    // 1小節目（80 BPM, 3.0s）: 鳴（4拍: 0.0, 0.75, 1.5, 2.25）
    // 2小節目（80 BPM, 3.0s）: 無音（3.0〜6.0s）
    // 3小節目（100 BPM, 2.4s）: 鳴（4拍: 6.0, 6.6, 7.2, 7.8）
    // 4小節目（100 BPM, 2.4s）: 無音（8.4〜10.8s） ← 最終維持段階の最終小節が無音！
    // 5小節目頭予定時刻（t0 + 10.8s）で完走自動停止する
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      subdivision: 'quarter',
      tempoTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 100,
        stepBpm: 20,
        intervalUnit: 'bars',
        intervalBars: 2,
      },
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 4小節目（最終無音小節）の途中（t0 + 9.5s）ではまだ早期停止せず、無音小節として再生継続中であること
    advanceEngineClock(engine, mockCtx, t0 + 9.5);
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.currentBar, 4);
    assert.equal(engine.isCurrentBarMuted(), true);
    assert.equal(engine.getBpm(), 100);
    assert.equal(engine.isTempoTrainerCompleted(), false);

    // 4小節目の終端＝5小節目頭予定時刻（t0 + 10.8s）を通過すると、余分な9拍目を鳴らさず完走自動停止すること
    advanceEngineClock(engine, mockCtx, t0 + 11.0);
    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 100);
    assert.equal(engine.isCurrentBarMuted(), false);
    assert.equal(mockCtx.scheduledClicks.length, 8);
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      [
        0.0, 0.75, 1.5, 2.25,
        6.0, 6.6, 7.2, 7.8,
      ]
    );
  });

  test('E-3: 6/8 拍子（8分音符カウント＝倍速）との組み合わせで6カウント＝1小節単位で鳴／無音が切り替わり、無音明けに1・4拍目アクセントで復帰すること', async (t) => {
    // 6/8, 120 BPM -> 1カウント = 0.25s, 1小節（6カウント）= 1.5s
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '6/8',
      subdivision: 'eighth',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 3小節目（t0 + 3.0s 〜 t0 + 4.5s）の6カウント目を予約し終え、4小節目（無音）に入る直後（t0 + 4.6s）まで進める
    advanceEngineClock(engine, mockCtx, t0 + 4.6);

    // 1小節目（6発）＋ 2小節目（無音・0発）＋ 3小節目（6発）＝ 12発
    assert.equal(mockCtx.scheduledClicks.length, 12);
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      [
        // 1小節目（鳴）
        0.0, 0.25, 0.5, 0.75, 1.0, 1.25,
        // 2小節目（無音: 1.5s〜2.75s は予約0件）
        // 3小節目（鳴復帰）
        3.0, 3.25, 3.5, 3.75, 4.0, 4.25,
      ]
    );

    // 無音明けの3小節目でも 6/8 の1・4拍目アクセント（1200Hz）が正確に復帰していること
    assert.deepEqual(
      mockCtx.scheduledClicks.slice(6).map((c) => c.freqHz),
      [1200, 800, 800, 1200, 800, 800]
    );
  });

  test('E-4: 再生中に拍数が減る拍子変更（5/4 → 3/4）を行って次小節へ折り返しても消音小節の周期判定が破綻しないこと', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 120, // 1拍 = 0.5s
      timeSignature: '5/4',
      subdivision: 'quarter',
      muteBars: {
        enabled: true,
        soundBars: 1,
        silentBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    const t0 = mockCtx.scheduledClicks[0].time;

    // 1小節目の4拍目（t0 + 1.5s）まで予約・発音された時点（t0 + 1.6s, _nextBeat === 5）で 3/4 へ変更する
    advanceEngineClock(engine, mockCtx, t0 + 1.6);
    assert.equal(mockCtx.scheduledClicks.length, 4);

    // 5/4 → 3/4 への変更で _nextBeat(5) > 3 となり、即座に 2小節目（無音1小節目）の1拍目へ安全に折り返す
    engine.setTimeSignature('3/4');

    // 2小節目（3/4 の3拍分: t0 + 2.0, 2.5, 3.0）は無音小節となり、3小節目（t0 + 3.5, 4.0, 4.5）で3拍クリック復帰する
    advanceEngineClock(engine, mockCtx, t0 + 4.6);

    assert.equal(mockCtx.scheduledClicks.length, 7);
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time - t0),
      [
        // 1小節目（5/4 で4拍鳴った時点で折り返し）
        0.0, 0.5, 1.0, 1.5,
        // 2小節目（3/4 の3拍分 2.0, 2.5, 3.0 は無音）
        // 3小節目（3/4 で鳴復帰）
        3.5, 4.0, 4.5,
      ]
    );
    assert.deepEqual(
      mockCtx.scheduledClicks.slice(4).map((c) => c.freqHz),
      [1200, 800, 800]
    );
  });
});
