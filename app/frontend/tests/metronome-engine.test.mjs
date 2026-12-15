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
  CLICK_SOUNDS,
  DEFAULT_CLICK_SOUND,
  VALID_COUNT_IN_BARS,
  DEFAULT_COUNT_IN_BARS,
  clampBpm,
  clampSwing,
  normalizeClickSound,
  normalizeCountInBars,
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
        isCountIn: false,
        countInBar: null,
        countInTotalBars: 0,
        isMainStartBeat: true,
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

  describe('クリック音種別（3種類）と試し鳴らし（Sprint 5）', () => {
    function createFullMockAudioContext(initialTime = 0) {
      const base = createMockAudioContext(initialTime);
      const bufferClicks = [];
      let createdBuffers = 0;
      let stoppedSources = 0;

      base.sampleRate = 44100;
      base.bufferClicks = bufferClicks;
      base.getCreatedBuffers = () => createdBuffers;
      base.getStoppedSources = () => stoppedSources;

      base.createBuffer = (channels, length) => {
        createdBuffers += 1;
        const data = new Float32Array(length);
        return {
          numberOfChannels: channels,
          length,
          getChannelData() {
            return data;
          },
        };
      };

      base.createBiquadFilter = () => {
        const freq = {
          value: 0,
          setValueAtTime(val) {
            this.value = val;
          },
        };
        const q = {
          value: 0,
          setValueAtTime(val) {
            this.value = val;
          },
        };
        let nextNode = null;
        return {
          type: 'lowpass',
          frequency: freq,
          Q: q,
          connect(node) {
            nextNode = node;
          },
          disconnect() {},
          _getNextNode: () => nextNode,
        };
      };

      base.createBufferSource = () => {
        let connectedNode = null;
        const source = {
          buffer: null,
          onended: null,
          connect(node) {
            connectedNode = node;
          },
          disconnect() {},
          start(time) {
            const filter = connectedNode && connectedNode.type === 'highpass' ? connectedNode : null;
            const gain = filter ? filter._getNextNode() : connectedNode;
            const peakEvent = gain?.gain?.events?.find((e) => e.type === 'linearRamp');
            bufferClicks.push({
              time,
              hasBuffer: Boolean(source.buffer),
              filterType: filter ? filter.type : null,
              cutoffHz: filter ? filter.frequency.value : null,
              peakGain: peakEvent ? peakEvent.val : null,
            });
          },
          stop() {
            stoppedSources += 1;
          },
        };
        return source;
      };

      return base;
    }

    test('CLICK_SOUNDS / normalizeClickSound / setClickSound が仕様通り動作すること', () => {
      assert.deepEqual(CLICK_SOUNDS, ['electronic', 'woodblock', 'hihat']);
      assert.equal(DEFAULT_CLICK_SOUND, 'electronic');
      assert.equal(normalizeClickSound('electronic'), 'electronic');
      assert.equal(normalizeClickSound('woodblock'), 'woodblock');
      assert.equal(normalizeClickSound('hihat'), 'hihat');
      assert.equal(normalizeClickSound('unknown'), 'electronic');
      assert.equal(normalizeClickSound(null), 'electronic');

      const engine = new MetronomeEngine({ clickSound: 'woodblock' });
      assert.equal(engine.getClickSound(), 'woodblock');
      assert.equal(engine.setClickSound('hihat'), 'hihat');
      assert.equal(engine.setClickSound('invalid'), 'hihat'); // 不正値は現在値維持
    });

    test('woodblock は短いピッチ減衰を持つオシレーター打音として予約されること', () => {
      const engine = new MetronomeEngine({ clickSound: 'woodblock' });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();

      engine.scheduleClick(1.0, 'accent');
      engine.scheduleClick(1.5, 'normal');
      engine.scheduleClick(1.75, 'subdivision');

      assert.equal(mockCtx.scheduledClicks.length, 3);
      assert.equal(mockCtx.scheduledClicks[0].freqHz, 1050);
      assert.equal(mockCtx.scheduledClicks[0].peakGain, 1.0);
      assert.equal(mockCtx.scheduledClicks[1].freqHz, 760);
      assert.equal(mockCtx.scheduledClicks[1].peakGain, 0.72);
      assert.equal(mockCtx.scheduledClicks[2].freqHz, 580);
      assert.equal(mockCtx.scheduledClicks[2].peakGain, 0.38);
    });

    test('hihat はホワイトノイズ AudioBuffer（キャッシュ再利用）＋ハイパスフィルタで予約され、stop() で解放されること', () => {
      const engine = new MetronomeEngine({ clickSound: 'hihat' });
      const mockCtx = createFullMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();

      engine.scheduleClick(1.0, 'accent');
      engine.scheduleClick(1.5, 'normal');
      engine.scheduleClick(1.75, 'subdivision');

      // ノイズバッファは AudioContext ごとに1回だけ生成されキャッシュ再利用される
      assert.equal(mockCtx.getCreatedBuffers(), 1);
      assert.deepEqual(mockCtx.bufferClicks, [
        { time: 1.0, hasBuffer: true, filterType: 'highpass', cutoffHz: 7500, peakGain: 0.95 },
        { time: 1.5, hasBuffer: true, filterType: 'highpass', cutoffHz: 8500, peakGain: 0.62 },
        { time: 1.75, hasBuffer: true, filterType: 'highpass', cutoffHz: 9500, peakGain: 0.32 },
      ]);

      // stop() で予約済みバッファソースもキャンセル停止・解放される
      engine.stop();
      assert.equal(engine._activeNodes.size, 0);
      assert.ok(mockCtx.getStoppedSources() >= 3);
    });

    test('hihat は createBuffer 等が無い最小モック環境でも安全にフォールバック発音すること', () => {
      const engine = new MetronomeEngine({ clickSound: 'hihat' });
      const minimalCtx = createMockAudioContext(0);
      engine.audioContext = minimalCtx;
      engine.masterGain = minimalCtx.createGain();

      engine.scheduleClick(1.0, 'accent');
      assert.equal(minimalCtx.scheduledClicks.length, 1);
      assert.equal(minimalCtx.scheduledClicks[0].freqHz, 4200);
      assert.equal(minimalCtx.scheduledClicks[0].peakGain, 0.95);
    });

    test('playPreviewClick は指定したクリック音（省略時は現在設定）をアクセント拍相当で1発鳴らすこと', async () => {
      const engine = new MetronomeEngine({ clickSound: 'electronic' });
      const mockCtx = createFullMockAudioContext(2.0);
      mockCtx.state = 'suspended';
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();

      await engine.playPreviewClick('hihat');
      assert.equal(mockCtx.state, 'running');
      assert.equal(mockCtx.bufferClicks.length, 1);
      assert.equal(mockCtx.bufferClicks[0].peakGain, 0.95);
      // プレビュー呼び出しで本体の clickSound 設定自体は変わらないこと
      assert.equal(engine.getClickSound(), 'electronic');
    });
  });

  describe('カウントイン小節数（0 | 1 | 2 | 4）と各機能連携（Sprint 5）', () => {
    test('VALID_COUNT_IN_BARS / normalizeCountInBars / setCountInBars が仕様通り動作すること', () => {
      assert.deepEqual(VALID_COUNT_IN_BARS, [0, 1, 2, 4]);
      assert.equal(DEFAULT_COUNT_IN_BARS, 0);
      assert.equal(normalizeCountInBars(0), 0);
      assert.equal(normalizeCountInBars(1), 1);
      assert.equal(normalizeCountInBars(2), 2);
      assert.equal(normalizeCountInBars(4), 4);
      assert.equal(normalizeCountInBars(3), 0);
      assert.equal(normalizeCountInBars('abc'), 0);
      assert.equal(normalizeCountInBars(null), 0);
      assert.equal(normalizeCountInBars(true), 0);

      const engine = new MetronomeEngine({ countInBars: 2 });
      assert.equal(engine.getCountInBars(), 2);
      assert.equal(engine.setCountInBars(4), 4);
      assert.equal(engine.setCountInBars(3), 4); // 不正値は現在値維持
    });

    test('countInBars=2（4/4）のとき最初の2小節がカウントインとなり、直後にシームレスに本演奏 bar=1, beat=1（isMainStartBeat=true）へ入ること', async () => {
      const engine = new MetronomeEngine({
        bpm: 120, // 1拍 = 0.5秒, 1小節 = 2.0秒
        timeSignature: '4/4',
        countInBars: 2,
      });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();
      engine.lookaheadSec = 0.05;

      await engine.start();
      // start() 直後のタイマーを止め、手動で時刻を進めて決定論的に検証する
      if (engine._timerId !== null) {
        clearInterval(engine._timerId);
        engine._timerId = null;
      }

      const events = [];
      // 0.0s 〜 5.5s まで 0.25s 刻みで進行（カウントイン8拍＝0.03..3.53s、本演奏1小節目4拍＝4.03..5.53s）
      for (let t = 0; t <= 5.6; t += 0.25) {
        mockCtx.currentTime = t;
        engine._schedulerTick();
        const due = engine.consumeDueBeats();
        for (const ev of due) {
          events.push({
            ...ev,
            engineIsInCountIn: engine.isInCountIn,
            engineCurrentCountInBar: engine.currentCountInBar,
            engineCurrentBar: engine.currentBar,
          });
        }
      }

      // 最初の8拍はカウントイン（countInBar: 1×4, 2×4）
      assert.ok(events.length >= 10);
      for (let i = 0; i < 8; i += 1) {
        assert.equal(events[i].isCountIn, true);
        assert.equal(events[i].countInBar, i < 4 ? 1 : 2);
        assert.equal(events[i].countInTotalBars, 2);
        assert.equal(events[i].isMainStartBeat, false);
        assert.equal(events[i].engineIsInCountIn, true);
      }

      // 9拍目（index 8）が本演奏 1小節目 1拍目（isMainStartBeat: true）
      assert.equal(events[8].isCountIn, false);
      assert.equal(events[8].countInBar, null);
      assert.equal(events[8].bar, 1);
      assert.equal(events[8].beat, 1);
      assert.equal(events[8].isMainStartBeat, true);
      assert.equal(events[8].engineIsInCountIn, false);
      assert.equal(events[8].engineCurrentCountInBar, null);
      assert.equal(events[8].engineCurrentBar, 1);

      // 10拍目（index 9）は本演奏 1小節目 2拍目（isMainStartBeat: false）
      assert.equal(events[9].isCountIn, false);
      assert.equal(events[9].bar, 1);
      assert.equal(events[9].beat, 2);
      assert.equal(events[9].isMainStartBeat, false);

      engine.stop();
    });

    test('カウントイン × 消音小節: カウントイン中は必ず鳴り、本演奏 bar=1 から鳴らす1小節目→無音小節が開始すること', async () => {
      const engine = new MetronomeEngine({
        bpm: 120, // 1拍 = 0.5秒, 1小節 = 2.0秒
        timeSignature: '4/4',
        countInBars: 1,
        muteBars: { enabled: true, soundBars: 1, silentBars: 1 },
      });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();
      engine.lookaheadSec = 0.05;

      await engine.start();
      if (engine._timerId !== null) {
        clearInterval(engine._timerId);
        engine._timerId = null;
      }

      // 3小節分（カウントイン1小節 + 本演奏1小節目[鳴] + 本演奏2小節目[無音]）＝ 6.0秒進行
      for (let t = 0; t <= 5.9; t += 0.25) {
        mockCtx.currentTime = t;
        engine._schedulerTick();
        engine.consumeDueBeats();
      }

      // カウントイン4拍（0.03〜1.53s）＋本演奏1小節目4拍（2.03〜3.53s）＝計8拍が鳴り、
      // 本演奏2小節目（4.03〜5.53s）は無音のため 0 拍追加
      assert.equal(mockCtx.scheduledClicks.length, 8);
      assert.ok(mockCtx.scheduledClicks[7].time < 3.6);
      assert.equal(engine.isCurrentBarMuted(), true);

      engine.stop();
    });

    test('カウントイン × テンポトレーナー: カウントイン中は開始BPMを維持し、本演奏 bar=1 から昇速間隔が開始すること', async () => {
      const engine = new MetronomeEngine({
        timeSignature: '4/4',
        countInBars: 1,
        tempoTrainer: {
          enabled: true,
          startBpm: 60,   // 1拍 = 1.0秒, 1小節 = 4.0秒
          endBpm: 120,    // 1拍 = 0.5秒, 1小節 = 2.0秒
          stepBpm: 60,
          intervalUnit: 'bars',
          intervalBars: 1,
        },
      });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();
      engine.lookaheadSec = 0.05;

      await engine.start();
      if (engine._timerId !== null) {
        clearInterval(engine._timerId);
        engine._timerId = null;
      }

      // カウントイン1小節(60BPM: 4拍=4s) + 本演奏1小節目(60BPM: 4拍=4s) + 本演奏2小節目(120BPM: 4拍=2s) = 計12拍で完走自動停止
      for (let t = 0; t <= 12.0; t += 0.25) {
        mockCtx.currentTime = t;
        engine._schedulerTick();
        engine.consumeDueBeats();
      }

      assert.equal(engine.isPlaying, false);
      assert.equal(engine.isTempoTrainerCompleted(), true);
      assert.equal(mockCtx.scheduledClicks.length, 12);
      // カウントイン4拍＋本演奏1小節目4拍＝最初の8拍は 60BPM（1.0秒間隔）
      assert.ok(Math.abs((mockCtx.scheduledClicks[4].time - mockCtx.scheduledClicks[3].time) - 1.0) < 1e-6);
      assert.ok(Math.abs((mockCtx.scheduledClicks[7].time - mockCtx.scheduledClicks[6].time) - 1.0) < 1e-6);
      // 本演奏2小節目（9〜12拍目＝index 8..11）は 120BPM（0.5秒間隔）
      assert.ok(Math.abs((mockCtx.scheduledClicks[9].time - mockCtx.scheduledClicks[8].time) - 0.5) < 1e-6);
    });

    test('カウントイン × テンポトレーナー（秒モード・完走後再再生）: カウントイン中は待機（standby）となり経過秒を消費せず前回完走フラグもクリアされること', async () => {
      const engine = new MetronomeEngine({
        timeSignature: '4/4',
        countInBars: 1,
        tempoTrainer: {
          enabled: true,
          startBpm: 100,
          endBpm: 120,
          stepBpm: 20,
          intervalUnit: 'seconds',
          intervalSeconds: 5,
        },
      });
      const mockCtx = createMockAudioContext(0);
      engine.audioContext = mockCtx;
      engine.masterGain = mockCtx.createGain();

      // 直前セッションが完走終了した状態を再現する
      engine.tempoTrainer.stopSession({ completed: true });
      assert.equal(engine.getTempoTrainerStatus().state, 'completed');

      await engine.start();
      if (engine._timerId !== null) {
        clearInterval(engine._timerId);
        engine._timerId = null;
      }

      // カウントイン中（t=1.0s）は前回完走表示が消えて standby となり、残り秒カウントダウンが始まらないこと
      for (let t = 0.05; t <= 1.0; t += 0.05) {
        mockCtx.currentTime = t;
        engine._schedulerTick();
        engine.consumeDueBeats();
      }
      assert.equal(engine.isInCountIn, true);
      const statusDuringCountIn = engine.getTempoTrainerStatus();
      assert.equal(statusDuringCountIn.state, 'standby');
      assert.equal(engine.isTempoTrainerCompleted(), false);

      // 本演奏 1小節目 1拍目到達後（4/4・100BPM の 1小節 = 2.4s → t=2.45s）に running となり 5秒カウントが始まること
      for (let t = 1.05; t <= 2.5; t += 0.05) {
        mockCtx.currentTime = t;
        engine._schedulerTick();
        engine.consumeDueBeats();
      }
      assert.equal(engine.isInCountIn, false);
      const statusAtMainStart = engine.getTempoTrainerStatus();
      assert.equal(statusAtMainStart.state, 'running');
      assert.equal(statusAtMainStart.remainingSeconds, 5);

      engine.stop();
    });
  });
});
