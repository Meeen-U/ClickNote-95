import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_TRAINER_START_BPM,
  MAX_TRAINER_START_BPM,
  DEFAULT_TRAINER_START_BPM,
  MIN_TRAINER_END_BPM,
  MAX_TRAINER_END_BPM,
  DEFAULT_TRAINER_END_BPM,
  MIN_TRAINER_STEP_BPM,
  MAX_TRAINER_STEP_BPM,
  DEFAULT_TRAINER_STEP_BPM,
  TRAINER_INTERVAL_UNITS,
  DEFAULT_TRAINER_INTERVAL_UNIT,
  MIN_TRAINER_INTERVAL_BARS,
  MAX_TRAINER_INTERVAL_BARS,
  DEFAULT_TRAINER_INTERVAL_BARS,
  MIN_TRAINER_INTERVAL_SECONDS,
  MAX_TRAINER_INTERVAL_SECONDS,
  DEFAULT_TRAINER_INTERVAL_SECONDS,
  TRAINER_MODES,
  DEFAULT_TRAINER_MODE,
  normalizeTrainerConfig,
  computeNextTrainerBpm,
  TempoTrainer,
} from '../js/audio/tempo-trainer.js';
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
function assertArrayAlmostEqual(actual, expected, epsilon = 1e-6) {
  assert.equal(actual.length, expected.length, `配列長が一致しません: actual=${actual.length}, expected=${expected.length}`);
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= epsilon,
      `index ${i}: expected ${expected[i]}, got ${actual[i]}`
    );
  }
}

/**
 * モック AudioContext の時計を一定刻みで進めながら、先読みスケジューラと拍消費（UI同期）を駆動するヘルパー
 */
function advanceEngineClock(engine, mockCtx, targetTimeSec, stepSec = 0.05) {
  while (mockCtx.currentTime < targetTimeSec) {
    const nextTime = Math.min(targetTimeSec, mockCtx.currentTime + stepSec);
    mockCtx.currentTime = Number(nextTime.toFixed(6));
    engine._schedulerTick();
    engine.consumeDueBeats();
    if (!engine.isPlaying) {
      break;
    }
  }
}

describe('TempoTrainer 定数・純粋関数', () => {
  describe('定数定義とデフォルト設定', () => {
    test('各パラメータの許容範囲と初期値が仕様通り定義されていること', () => {
      assert.equal(MIN_TRAINER_START_BPM, 20);
      assert.equal(MAX_TRAINER_START_BPM, 299);
      assert.equal(DEFAULT_TRAINER_START_BPM, 80);

      assert.equal(MIN_TRAINER_END_BPM, 21);
      assert.equal(MAX_TRAINER_END_BPM, 300);
      assert.equal(DEFAULT_TRAINER_END_BPM, 120);

      assert.equal(MIN_TRAINER_STEP_BPM, 1);
      assert.equal(MAX_TRAINER_STEP_BPM, 100);
      assert.equal(DEFAULT_TRAINER_STEP_BPM, 4);

      assert.deepEqual(TRAINER_INTERVAL_UNITS, { BARS: 'bars', SECONDS: 'seconds' });
      assert.equal(DEFAULT_TRAINER_INTERVAL_UNIT, 'bars');

      assert.equal(MIN_TRAINER_INTERVAL_BARS, 1);
      assert.equal(MAX_TRAINER_INTERVAL_BARS, 64);
      assert.equal(DEFAULT_TRAINER_INTERVAL_BARS, 4);

      assert.equal(MIN_TRAINER_INTERVAL_SECONDS, 5);
      assert.equal(MAX_TRAINER_INTERVAL_SECONDS, 600);
      assert.equal(DEFAULT_TRAINER_INTERVAL_SECONDS, 30);

      assert.deepEqual(TRAINER_MODES, { RAMP_UP: 'ramp-up' });
      assert.equal(DEFAULT_TRAINER_MODE, 'ramp-up');
    });

    test('normalizeTrainerConfig が引数省略時にデフォルト設定を返すこと', () => {
      const cfg = normalizeTrainerConfig();
      assert.deepEqual(cfg, {
        enabled: false,
        mode: 'ramp-up',
        startBpm: 80,
        endBpm: 120,
        stepBpm: 4,
        intervalUnit: 'bars',
        intervalBars: 4,
        intervalSeconds: 30,
      });
    });
  });

  describe('normalizeTrainerConfig のクランプ・不正値フォールバック・昇速制約', () => {
    test('上下限を超える数値と小数が整数丸めのうえ許容範囲にクランプされること', () => {
      const lowCfg = normalizeTrainerConfig({
        enabled: true,
        startBpm: 5,
        endBpm: 25.4,
        stepBpm: 0,
        intervalUnit: 'seconds',
        intervalBars: -3,
        intervalSeconds: 1,
      });
      assert.deepEqual(lowCfg, {
        enabled: true,
        mode: 'ramp-up',
        startBpm: 20,
        endBpm: 25,
        stepBpm: 1,
        intervalUnit: 'seconds',
        intervalBars: 1,
        intervalSeconds: 5,
      });

      const highCfg = normalizeTrainerConfig({
        enabled: true,
        startBpm: 298.6,
        endBpm: 500,
        stepBpm: 250,
        intervalUnit: 'bars',
        intervalBars: 999,
        intervalSeconds: 1200,
      });
      assert.deepEqual(highCfg, {
        enabled: true,
        mode: 'ramp-up',
        startBpm: 299,
        endBpm: 300,
        stepBpm: 100,
        intervalUnit: 'bars',
        intervalBars: 64,
        intervalSeconds: 600,
      });
    });

    test('空文字・null・NaN・boolean などの不正値が fallbackConfig またはデフォルト値へフォールバックすること', () => {
      const fallbackConfig = {
        enabled: true,
        startBpm: 90,
        endBpm: 140,
        stepBpm: 8,
        intervalUnit: 'seconds',
        intervalBars: 6,
        intervalSeconds: 45,
      };

      const cfg = normalizeTrainerConfig(
        {
          enabled: 'yes',
          startBpm: '',
          endBpm: null,
          stepBpm: Number.NaN,
          intervalUnit: 'minutes',
          intervalBars: true,
          intervalSeconds: '   ',
        },
        { fallbackConfig }
      );

      assert.deepEqual(cfg, {
        enabled: true,
        mode: 'ramp-up',
        startBpm: 90,
        endBpm: 140,
        stepBpm: 8,
        intervalUnit: 'seconds',
        intervalBars: 6,
        intervalSeconds: 45,
      });

      // 非オブジェクトが渡された場合も安全にデフォルトへフォールバックする
      const fromNull = normalizeTrainerConfig(null);
      assert.equal(fromNull.startBpm, DEFAULT_TRAINER_START_BPM);
      assert.equal(fromNull.endBpm, DEFAULT_TRAINER_END_BPM);
      assert.equal(fromNull.enabled, false);
    });

    test('startBpm < endBpm の昇速制約が priorityField に応じて双方向および境界値（299 / 21）で維持されること', () => {
      // priorityField: 'startBpm'（または省略時）に startBpm >= endBpm を渡すと endBpm が押し上げられる
      const pushEndUp = normalizeTrainerConfig(
        { startBpm: 130, endBpm: 120 },
        { priorityField: 'startBpm' }
      );
      assert.equal(pushEndUp.startBpm, 130);
      assert.equal(pushEndUp.endBpm, 131);

      // 上限境界: startBpm が 299（または 300 以上の入力で 299 にクランプ）のとき endBpm は 300 に補正される
      const maxStartBoundary = normalizeTrainerConfig(
        { startBpm: 300, endBpm: 120 },
        { priorityField: 'startBpm' }
      );
      assert.equal(maxStartBoundary.startBpm, 299);
      assert.equal(maxStartBoundary.endBpm, 300);

      // priorityField: 'endBpm' に endBpm <= startBpm を渡すと startBpm が押し下げられる
      const pushStartDown = normalizeTrainerConfig(
        { startBpm: 100, endBpm: 90 },
        { priorityField: 'endBpm' }
      );
      assert.equal(pushStartDown.startBpm, 89);
      assert.equal(pushStartDown.endBpm, 90);

      // 下限境界: endBpm が 21（または 20 以下の入力で 21 にクランプ）のとき startBpm は 20 に補正される
      const minEndBoundary = normalizeTrainerConfig(
        { startBpm: 80, endBpm: 20 },
        { priorityField: 'endBpm' }
      );
      assert.equal(minEndBoundary.startBpm, 20);
      assert.equal(minEndBoundary.endBpm, 21);
    });
  });

  describe('computeNextTrainerBpm の次段階算出', () => {
    test('端数がある場合でも終了BPM（endBpm）を超えず頭打ちクランプされること', () => {
      const config = normalizeTrainerConfig({
        startBpm: 80,
        endBpm: 90,
        stepBpm: 6,
      });

      const secondStage = computeNextTrainerBpm(80, config);
      assert.equal(secondStage, 86);

      const finalStage = computeNextTrainerBpm(secondStage, config);
      assert.equal(finalStage, 90);

      // 終了BPM到達後も 90 を超えない
      assert.equal(computeNextTrainerBpm(finalStage, config), 90);
    });
  });
});

describe('TempoTrainer クラス単体動作', () => {
  describe('小節モードの段階昇速と完走判定', () => {
    test('指定小節ごとに小節頭でBPMが上がり、終了BPMを1間隔維持した直後の小節頭で completed: true になること', () => {
      const trainer = new TempoTrainer({
        enabled: true,
        startBpm: 80,
        endBpm: 90,
        stepBpm: 6,
        intervalUnit: 'bars',
        intervalBars: 2,
      });

      assert.equal(trainer.isEnabled(), true);
      assert.equal(trainer.getStartBpm(), 80);
      assert.equal(trainer.getEndBpm(), 90);
      assert.equal(trainer.startSession(0), 80);

      // 1〜2小節目: 80 BPM
      assert.deepEqual(trainer.evaluateBarStart(1, 0), {
        enabled: true,
        bpm: 80,
        steppedUp: false,
        isFinalStage: false,
        completed: false,
      });
      assert.deepEqual(trainer.evaluateBarStart(2, 3), {
        enabled: true,
        bpm: 80,
        steppedUp: false,
        isFinalStage: false,
        completed: false,
      });

      // 3〜4小節目: 86 BPM へ昇速
      assert.deepEqual(trainer.evaluateBarStart(3, 6), {
        enabled: true,
        bpm: 86,
        steppedUp: true,
        isFinalStage: false,
        completed: false,
      });
      assert.deepEqual(trainer.getStageSnapshot(), {
        stageBpm: 86,
        stageStartBar: 3,
        stageStartTime: 6,
      });
      assert.deepEqual(trainer.evaluateBarStart(4, 8.79), {
        enabled: true,
        bpm: 86,
        steppedUp: false,
        isFinalStage: false,
        completed: false,
      });

      // 5〜6小節目: 90 BPM（終了BPM・端数頭打ち）へ昇速し2小節維持
      assert.deepEqual(trainer.evaluateBarStart(5, 11.58), {
        enabled: true,
        bpm: 90,
        steppedUp: true,
        isFinalStage: true,
        completed: false,
      });
      assert.deepEqual(trainer.evaluateBarStart(6, 14.25), {
        enabled: true,
        bpm: 90,
        steppedUp: false,
        isFinalStage: true,
        completed: false,
      });

      // 7小節目頭: 最終BPMの2小節分を鳴らし切ったため completed: true を返す
      assert.deepEqual(trainer.evaluateBarStart(7, 16.92), {
        enabled: true,
        bpm: 90,
        steppedUp: false,
        isFinalStage: true,
        completed: true,
      });

      trainer.stopSession({ completed: true });
      assert.equal(trainer.isCompleted(), true);
    });
  });

  describe('秒モードの段階昇速・小節境界待機・浮動小数点誤差境界', () => {
    test('指定秒数経過後の次の小節頭でBPMが上がり、終了BPMでも指定秒数経過後の次の小節頭で completed: true になること', () => {
      const trainer = new TempoTrainer({
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 60,
        intervalUnit: 'seconds',
        intervalSeconds: 5,
      });

      // 4/4・60 BPM（1小節 = 4.0秒）で開始
      trainer.startSession(0);
      assert.equal(trainer.evaluateBarStart(1, 0).bpm, 60);

      // 2小節目頭（4.0秒経過 < 5秒）ではまだ昇速しない
      const bar2 = trainer.evaluateBarStart(2, 4.0);
      assert.equal(bar2.bpm, 60);
      assert.equal(bar2.steppedUp, false);
      assert.equal(bar2.completed, false);

      // 5.0秒経過時点（2小節目の途中）では段階BPMはまだ 60 のまま維持される
      assert.equal(trainer.getStageSnapshot().stageBpm, 60);

      // 3小節目頭（8.0秒経過 >= 5秒）で 120 BPM（最終段階）へ昇速し、段階起点時刻が 8.0s に更新される
      const bar3 = trainer.evaluateBarStart(3, 8.0);
      assert.equal(bar3.bpm, 120);
      assert.equal(bar3.steppedUp, true);
      assert.equal(bar3.isFinalStage, true);
      assert.equal(bar3.completed, false);
      assert.equal(trainer.getStageSnapshot().stageStartTime, 8.0);

      // 120 BPM（1小節 = 2.0秒）: 4小節目頭（+2.0s）、5小節目頭（+4.0s）では最終BPMを維持
      assert.equal(trainer.evaluateBarStart(4, 10.0).completed, false);
      assert.equal(trainer.evaluateBarStart(5, 12.0).completed, false);

      // 6小節目頭（+6.0s >= 5秒）で完走判定
      const bar6 = trainer.evaluateBarStart(6, 14.0);
      assert.equal(bar6.bpm, 120);
      assert.equal(bar6.completed, true);
    });

    test('拍加算の浮動小数点誤差（例: 30秒ちょうどが 29.999999999999996 秒になるケース）でも境界小節頭で昇速・完走すること', () => {
      const trainer = new TempoTrainer({
        enabled: true,
        startBpm: 96,
        endBpm: 120,
        stepBpm: 24,
        intervalUnit: 'seconds',
        intervalSeconds: 30,
      });

      const startTime = 0.03;
      trainer.startSession(startTime);
      trainer.evaluateBarStart(1, startTime);

      // 微小な浮動小数点誤差（-5e-7 秒）を含む 30秒経過時点の小節頭で取りこぼさず昇速できること
      const noisyThirtySec = startTime + 30 - 5e-7;
      const stepRes = trainer.evaluateBarStart(13, noisyThirtySec);
      assert.equal(stepRes.steppedUp, true);
      assert.equal(stepRes.bpm, 120);
      assert.equal(stepRes.completed, false);

      // 最終段階の完走判定でも同様に微小誤差を吸収して completed: true となること
      const noisySixtySec = noisyThirtySec + 30 - 5e-7;
      const completeRes = trainer.evaluateBarStart(28, noisySixtySec);
      assert.equal(completeRes.completed, true);
    });
  });

  describe('getStatus() の状態・ラベル遷移', () => {
    test('小節モードで OFF → 待機 → 進行中 → 最終維持 → 完走 の各ラベルが仕様通り返ること', () => {
      const trainer = new TempoTrainer({
        enabled: false,
        startBpm: 80,
        endBpm: 100,
        stepBpm: 20,
        intervalUnit: 'bars',
        intervalBars: 2,
      });

      // 1. OFF時
      assert.deepEqual(trainer.getStatus({ isPlaying: false }), {
        state: 'off',
        label: '状態: OFF',
        currentBpm: 80,
        remainingBars: null,
        remainingSeconds: null,
      });

      // 2. ON停止中（未完走）
      trainer.setEnabled(true);
      assert.deepEqual(trainer.getStatus({ isPlaying: false }), {
        state: 'standby',
        label: '待機 (80→100)',
        currentBpm: 80,
        remainingBars: null,
        remainingSeconds: null,
      });

      // 3. 再生中（昇速中・小節モード）
      trainer.startSession(0);
      trainer.evaluateBarStart(1, 0);
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 1 }).state, 'running');
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 1 }).label, '進行中 (あと2小節)');
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 2 }).label, '進行中 (あと1小節)');

      // 4. 再生中（最終BPM維持中・小節モード）
      trainer.evaluateBarStart(3, 6);
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 3 }).state, 'final');
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 3 }).label, '最終維持 (あと2小節)');
      assert.equal(trainer.getStatus({ isPlaying: true, currentBar: 4 }).label, '最終維持 (あと1小節)');

      // 5. ON停止中（完走後）
      trainer.stopSession({ completed: true });
      assert.deepEqual(trainer.getStatus({ isPlaying: false }), {
        state: 'completed',
        label: '完走 (100 BPM)',
        currentBpm: 100,
        remainingBars: null,
        remainingSeconds: null,
      });

      // 設定を変更または reset() すると完走表示が解除されて待機に戻る
      trainer.configure({ endBpm: 110 });
      assert.equal(trainer.isCompleted(), false);
      assert.equal(trainer.getStatus({ isPlaying: false }).label, '待機 (80→110)');

      trainer.stopSession({ completed: true });
      assert.equal(trainer.isCompleted(), true);
      trainer.reset();
      assert.equal(trainer.isCompleted(), false);
      assert.equal(trainer.getStatus({ isPlaying: false }).state, 'standby');
    });

    test('秒モードで残り秒カウントダウンと小節境界待ちラベル（次小節で昇速 / 小節末で完走）が正しく切り替わること', () => {
      const trainer = new TempoTrainer({
        enabled: true,
        startBpm: 80,
        endBpm: 100,
        stepBpm: 20,
        intervalUnit: 'seconds',
        intervalSeconds: 5,
      });

      trainer.startSession(0);
      trainer.evaluateBarStart(1, 0);

      // 昇速段階: 残り5秒 → 1.2秒経過で残り4秒（切り上げ） → 5.3秒経過（小節途中）で「次小節で昇速」
      assert.equal(
        trainer.getStatus({ isPlaying: true, currentBar: 1, currentTimeSec: 0 }).label,
        '進行中 (あと5秒)'
      );
      assert.equal(
        trainer.getStatus({ isPlaying: true, currentBar: 1, currentTimeSec: 1.2 }).label,
        '進行中 (あと4秒)'
      );
      assert.equal(
        trainer.getStatus({ isPlaying: true, currentBar: 2, currentTimeSec: 5.3 }).label,
        '進行中 (次小節で昇速)'
      );

      // 最終段階（6.0s から開始）: 残り5秒 → 11.2s（経過5.2秒・小節途中）で「小節末で完走」
      trainer.evaluateBarStart(3, 6.0);
      assert.equal(
        trainer.getStatus({ isPlaying: true, currentBar: 3, currentTimeSec: 6.0 }).label,
        '最終維持 (あと5秒)'
      );
      assert.equal(
        trainer.getStatus({ isPlaying: true, currentBar: 5, currentTimeSec: 11.2 }).label,
        '最終維持 (小節末で完走)'
      );
    });
  });
});

describe('MetronomeEngine × TempoTrainer 結合動作', () => {
  test('小節モード（4/4, 60→120 BPM, 1小節間隔）でクリック間隔が変化し、合計8拍のみ予約して自動停止すること', async (t) => {
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      subdivision: 'quarter',
      tempoTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 60,
        intervalUnit: 'bars',
        intervalBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.getBpm(), 60);
    assert.equal(engine.getTempoTrainerStatus().state, 'running');

    // START_OFFSET_SEC = 0.03s 起点:
    // 1小節目（60 BPM, 1拍1.0s）: 0.03, 1.03, 2.03, 3.03
    // 2小節目（120 BPM, 1拍0.5s）: 4.03, 4.53, 5.03, 5.53
    // 完走自動停止境界（3小節目頭）: 6.03s
    advanceEngineClock(engine, mockCtx, 4.1);
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.getBpm(), 120);
    assert.equal(engine.getTempoTrainerStatus().state, 'final');

    advanceEngineClock(engine, mockCtx, 6.5);

    // 余分な9拍目が予約されず、ちょうど8拍で自動停止していること
    assert.equal(mockCtx.scheduledClicks.length, 8);
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time),
      [0.03, 1.03, 2.03, 3.03, 4.03, 4.53, 5.03, 5.53]
    );

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 120);
    assert.equal(engine.getTempoTrainerStatus().state, 'completed');
    assert.equal(engine.getTempoTrainerStatus().label, '完走 (120 BPM)');
  });

  test('秒モード（4/4, 60→120 BPM, 5秒間隔）で小節途中の秒経過では昇速せず次の小節境界で昇速・完走停止すること', async (t) => {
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
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();

    // 5.2秒時点（2小節目の途中: 5秒経過済みだがまだ2小節目が終わっていない）では 60 BPM のまま
    advanceEngineClock(engine, mockCtx, 5.2);
    assert.equal(engine.getBpm(), 60);
    assert.equal(engine.getTempoTrainerStatus().label, '進行中 (次小節で昇速)');

    // 3小節目頭（8.03s）に到達すると 120 BPM（1拍0.5s, 1小節2.0s）へ昇速する
    advanceEngineClock(engine, mockCtx, 8.1);
    assert.equal(engine.getBpm(), 120);
    assert.equal(engine.getTempoTrainerStatus().state, 'final');

    // 120 BPM で5秒経過するのは 13.03s（5小節目の途中）なので、5小節末＝6小節目頭（14.03s）で完走自動停止する
    advanceEngineClock(engine, mockCtx, 14.5);

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 120);

    // 60 BPM × 2小節（8拍）＋ 120 BPM × 3小節（12拍）＝ 合計20拍のみ予約され、21拍目は予約されない
    assert.equal(mockCtx.scheduledClicks.length, 20);
    const expectedTimes = [
      // 1〜2小節目（60 BPM: 1.0s間隔）
      0.03, 1.03, 2.03, 3.03,
      4.03, 5.03, 6.03, 7.03,
      // 3〜5小節目（120 BPM: 0.5s間隔）
      8.03, 8.53, 9.03, 9.53,
      10.03, 10.53, 11.03, 11.53,
      12.03, 12.53, 13.03, 13.53,
    ];
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time),
      expectedTimes
    );
  });

  test('完走自動停止後に endBpm が維持され、そのまま再スタートすると startBpm から再開すること', async (t) => {
    const engine = new MetronomeEngine({
      bpm: 100,
      timeSignature: '2/4',
      tempoTrainer: {
        enabled: true,
        startBpm: 75,
        endBpm: 95,
        stepBpm: 20,
        intervalUnit: 'bars',
        intervalBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    assert.equal(engine.getBpm(), 75);

    // 2/4: 1小節目 75 BPM（0.8s × 2 = 1.6s）+ 2小節目 95 BPM（≒0.6316s × 2 = 1.263s）≒ 2.863s で完走
    advanceEngineClock(engine, mockCtx, 3.5);
    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 95);

    // トレーナーONのまま再度 start() すると完走フラグがクリアされ、再び startBpm（75）から始まる
    const clicksFirstRun = mockCtx.scheduledClicks.length;
    assert.equal(clicksFirstRun, 4);

    await engine.start();
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.isTempoTrainerCompleted(), false);
    assert.equal(engine.getBpm(), 75);
    assert.equal(engine.getTempoTrainerStatus().state, 'running');

    engine.stop();
  });

  test('手動途中停止（engine.stop()）では isTempoTrainerCompleted() が false になり待機状態へ戻ること', async (t) => {
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      tempoTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 120,
        stepBpm: 10,
        intervalUnit: 'bars',
        intervalBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    advanceEngineClock(engine, mockCtx, 2.0);
    assert.equal(engine.isPlaying, true);

    engine.stop();

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), false);
    assert.equal(engine.getTempoTrainerStatus().state, 'standby');
    assert.equal(engine.getTempoTrainerStatus().label, '待機 (80→120)');
  });

  test('再生中のロック仕様（方式B）: トレーナーON再生中は setBpm / configureTempoTrainer / setTempoTrainerEnabled が無視されること', async (t) => {
    const engine = new MetronomeEngine({
      timeSignature: '4/4',
      tempoTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 100,
        stepBpm: 10,
        intervalUnit: 'bars',
        intervalBars: 2,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();
    assert.equal(engine.getBpm(), 80);

    // 再生中に手動BPM変更・設定変更・OFF切り替えを試みてもすべてロックされて元の状態を維持する
    assert.equal(engine.setBpm(180), 80);
    assert.equal(engine.getBpm(), 80);

    const lockedCfg = engine.configureTempoTrainer({
      startBpm: 120,
      endBpm: 200,
      stepBpm: 50,
      intervalUnit: 'seconds',
    });
    assert.equal(lockedCfg.startBpm, 80);
    assert.equal(lockedCfg.endBpm, 100);
    assert.equal(lockedCfg.stepBpm, 10);
    assert.equal(lockedCfg.intervalUnit, 'bars');
    assert.deepEqual(engine.getTempoTrainerConfig(), lockedCfg);

    assert.equal(engine.setTempoTrainerEnabled(false), true);
    assert.equal(engine.isTempoTrainerEnabled(), true);

    // 停止後はロックが解除され、設定変更・OFF切替・手動BPM変更が反映される
    engine.stop();
    const updatedCfg = engine.configureTempoTrainer({ startBpm: 90, endBpm: 130 });
    assert.equal(updatedCfg.startBpm, 90);
    assert.equal(updatedCfg.endBpm, 130);
    assert.equal(engine.setTempoTrainerEnabled(false), false);
    assert.equal(engine.isTempoTrainerEnabled(), false);
    assert.equal(engine.setBpm(145), 145);

    // トレーナーOFFでの再生中もトレーナーのON切替・設定変更はロックされる一方、通常の setBpm は許可される
    await engine.start();
    assert.equal(engine.setTempoTrainerEnabled(true), false);
    assert.equal(engine.configureTempoTrainer({ startBpm: 60 }).startBpm, 90);
    assert.equal(engine.setBpm(150), 150);
    engine.stop();
  });

  test('6/8 拍子（8分音符カウント＝倍速）との組み合わせでも6カウント＝1小節単位で正しく昇速・完走すること', async (t) => {
    const engine = new MetronomeEngine({
      timeSignature: '6/8',
      subdivision: 'eighth',
      tempoTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 60,
        intervalUnit: 'bars',
        intervalBars: 1,
      },
    });
    t.after(() => engine.stop());

    const mockCtx = createMockAudioContext(0);
    engine.audioContext = mockCtx;
    engine.masterGain = mockCtx.createGain();

    await engine.start();

    // 6/8・60 BPM -> 1カウント（8分音符）= 0.5s、1小節（6カウント）= 3.0s
    // 6/8・120 BPM -> 1カウント（8分音符）= 0.25s、1小節（6カウント）= 1.5s
    // 合計 4.5s（t = 4.53s）で12カウントを鳴らし切って自動停止する
    advanceEngineClock(engine, mockCtx, 5.0);

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.equal(engine.getBpm(), 120);
    assert.equal(mockCtx.scheduledClicks.length, 12);

    const expectedTimes = [
      // 1小節目（60 BPM: 0.5s間隔 × 6カウント）
      0.03, 0.53, 1.03, 1.53, 2.03, 2.53,
      // 2小節目（120 BPM: 0.25s間隔 × 6カウント）
      3.03, 3.28, 3.53, 3.78, 4.03, 4.28,
    ];
    assertArrayAlmostEqual(
      mockCtx.scheduledClicks.map((c) => c.time),
      expectedTimes
    );

    // 6/8 の初期アクセント（1・4拍目 = 1200Hz、その他 = 800Hz）が両小節とも維持されていること
    assert.deepEqual(
      mockCtx.scheduledClicks.map((c) => c.freqHz),
      [
        1200, 800, 800, 1200, 800, 800,
        1200, 800, 800, 1200, 800, 800,
      ]
    );
  });
});
