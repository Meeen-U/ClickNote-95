import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DRUM_PATTERN_ID,
  DRUM_INSTRUMENTS,
  DRUM_PATTERNS,
  getDefaultPatternForTimeSignature,
  getDrumPattern,
  getPatternBeatHits,
  hasDrumPattern,
  isPatternCompatibleWithTimeSignature,
  normalizeDrumPatternId,
} from '../js/audio/drum-patterns.js';
import {
  DEFAULT_DRUM_VOLUME,
  DEFAULT_FILL_INTERVAL,
  DEFAULT_HUMANIZE,
  DEFAULT_SAMPLE_BASE_URL,
  DRUM_SAMPLE_KEYS,
  DrumEngine,
  MAX_HUMANIZE,
  MAX_HUMANIZE_TIMING_SEC,
  MIN_HUMANIZE,
  VALID_FILL_INTERVALS,
  applyHumanize,
  clampDrumVolume,
  clampHumanize,
  isFillBarFor,
  isPostFillDownbeatFor,
  normalizeFillInterval,
  parseFillInterval,
  selectSampleSpec,
} from '../js/audio/drum-engine.js';
import { MetronomeEngine } from '../js/audio/metronome-engine.js';

// docs/sprint-6-decisions.md 確定の全40パターン一覧（番号・原文ID・拍子）
const EXPECTED_40_PATTERNS = [
  [1, '8beat_1', '4/4'],
  [2, '8beat_2', '4/4'],
  [3, '8beat_3', '4/4'],
  [4, '8shufle', '4/4'],
  [5, '16beat_1', '4/4'],
  [6, '16beat_2', '4/4'],
  [7, '16shufle', '4/4'],
  [8, 'ROCK', '4/4'],
  [9, 'HARD', '4/4'],
  [10, 'METAL_1', '4/4'],
  [11, 'METAL_2', '4/4'],
  [12, 'THRASH', '4/4'],
  [13, 'PUNK', '4/4'],
  [14, 'DnB', '4/4'],
  [15, 'FUNK_1', '4/4'],
  [16, 'FUNK_2', '4/4'],
  [17, 'HIPHOP', '4/4'],
  [18, "R'nR", '4/4'],
  [19, 'POP_1', '4/4'],
  [20, 'POP_2', '4/4'],
  [21, 'POP_3', '4/4'],
  [22, 'DANCE_1', '4/4'],
  [23, 'DANCE_2', '4/4'],
  [24, 'DANCE_3', '4/4'],
  [25, 'DANCE_4', '4/4'],
  [26, '3per4', '3/4'],
  [27, '6per8', '3/4'],
  [28, '5per4_1', '5/4'],
  [29, '5per4_2', '5/4'],
  [30, 'LATIN', '4/4'],
  [31, 'BALLAD_1', '4/4'],
  [32, 'BALLAD_2', '3/4'],
  [33, 'BLUES_1', '4/4'],
  [34, 'BLUES_2', '3/4'],
  [35, 'JAZZ_1', '4/4'],
  [36, 'JAZZ_2', '3/4'],
  [37, 'METRO_3', '3/4'],
  [38, 'METRO_4', '4/4'],
  [39, 'METRO_5', '5/4'],
  [40, 'METRO', null],
];

function createMockParam(initial = 0) {
  return {
    value: initial,
    events: [],
    cancelled: false,
    setValueAtTime(val, time) {
      this.value = val;
      this.events.push({ type: 'set', val, time });
    },
    linearRampToValueAtTime(val, time) {
      this.events.push({ type: 'linearRamp', val, time });
    },
    exponentialRampToValueAtTime(val, time) {
      this.events.push({ type: 'expRamp', val, time });
    },
    cancelScheduledValues(time) {
      this.cancelled = true;
      this.events.push({ type: 'cancel', time });
    },
  };
}

/**
 * フル機能のモック AudioContext（createBuffer / createBufferSource / createBiquadFilter あり）
 */
function createFullMockAudioContext(initialTime = 0) {
  const stats = {
    buffers: 0,
    oscs: 0,
    bufferSources: 0,
    filters: 0,
    gains: 0,
    started: 0,
    stopped: 0,
    disconnected: 0,
  };
  const gains = [];
  const sources = [];

  return {
    currentTime: initialTime,
    state: 'running',
    sampleRate: 44100,
    destination: { id: 'destination' },
    stats,
    gains,
    sources,
    async resume() {
      this.state = 'running';
    },
    createGain() {
      stats.gains += 1;
      const g = {
        gain: createMockParam(1),
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
      };
      gains.push(g);
      return g;
    },
    createOscillator() {
      stats.oscs += 1;
      const osc = {
        type: 'sine',
        frequency: createMockParam(440),
        onended: null,
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
        start(time) {
          stats.started += 1;
          osc.startTime = time;
        },
        stop(time) {
          stats.stopped += 1;
          osc.stopTime = time;
        },
      };
      sources.push(osc);
      return osc;
    },
    createBuffer(_channels, length) {
      stats.buffers += 1;
      const channelData = new Float32Array(length);
      return {
        length,
        getChannelData: () => channelData,
      };
    },
    createBufferSource() {
      stats.bufferSources += 1;
      const src = {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
        start(time) {
          stats.started += 1;
          src.startTime = time;
        },
        stop(time) {
          stats.stopped += 1;
          src.stopTime = time;
        },
      };
      sources.push(src);
      return src;
    },
    createBiquadFilter() {
      stats.filters += 1;
      return {
        type: 'highpass',
        frequency: createMockParam(1000),
        Q: createMockParam(1),
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
      };
    },
  };
}

/**
 * 最小モック AudioContext（createOscillator / createGain のみ）
 */
function createMinimalMockAudioContext(initialTime = 0) {
  const stats = {
    oscs: 0,
    gains: 0,
    started: 0,
    stopped: 0,
    disconnected: 0,
  };
  return {
    currentTime: initialTime,
    state: 'running',
    destination: { id: 'destination' },
    stats,
    async resume() {
      this.state = 'running';
    },
    createGain() {
      stats.gains += 1;
      return {
        gain: createMockParam(1),
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
      };
    },
    createOscillator() {
      stats.oscs += 1;
      return {
        type: 'sine',
        frequency: createMockParam(440),
        onended: null,
        connect() {},
        disconnect() {
          stats.disconnected += 1;
        },
        start() {
          stats.started += 1;
        },
        stop() {
          stats.stopped += 1;
        },
      };
    },
  };
}

/**
 * MetronomeEngine のスケジューラをタイマーなしで手動進行させるヘルパー。
 */
function prepareEngineForManualScheduling(engine, audioContext) {
  engine.audioContext = audioContext;
  engine.masterGain = audioContext.createGain();
  engine.masterGain.gain.setValueAtTime(engine.volume, audioContext.currentTime);
  engine.masterGain.connect(audioContext.destination);
  engine.drumEngine.attachAudioContext(audioContext);

  engine.isPlaying = true;
  engine.currentBar = 1;
  engine.currentBeat = 1;
  engine._nextBar = 1;
  engine._nextBeat = 1;
  engine._activeCountInTotalBars = engine.countInBars;
  if (engine._activeCountInTotalBars > 0) {
    engine.isInCountIn = true;
    engine.currentCountInBar = 1;
    engine._nextIsCountIn = true;
    engine._nextCountInBar = 1;
  } else {
    engine.isInCountIn = false;
    engine.currentCountInBar = null;
    engine._nextIsCountIn = false;
    engine._nextCountInBar = 0;
  }
  engine._scheduledBeats = [];
  engine._scheduledBarEvents = [];
  engine._pendingAutoStopTime = null;
  engine._nextNoteTime = audioContext.currentTime + 0.03;
  engine.muteBars.startSession(1);

  if (engine.tempoTrainer.isEnabled()) {
    if (engine._activeCountInTotalBars > 0) {
      engine.tempoTrainer.reset();
      const startBpm = engine.tempoTrainer.getStartBpm();
      engine.currentBpm = startBpm;
      engine._scheduledBpm = startBpm;
      engine._trainerSessionStarted = false;
    } else {
      const initialBpm = engine.tempoTrainer.startSession(engine._nextNoteTime);
      engine.currentBpm = initialBpm;
      engine._scheduledBpm = initialBpm;
      engine._trainerSessionStarted = true;
      engine._activeTrainerStage = engine.tempoTrainer.getStageSnapshot();
    }
  } else {
    engine._scheduledBpm = engine.currentBpm;
    engine._trainerSessionStarted = false;
  }
}

// ===========================================================================
// 1. drum-patterns.js 全40パターン検証
// ===========================================================================

describe('drum-patterns.js 全40パターン定義とヘルパー関数', () => {
  test('全40件の番号・原文表記・TimSig・ラベル・supportsFill が確定仕様と完全一致すること', () => {
    assert.equal(DEFAULT_DRUM_PATTERN_ID, '8beat_1');
    assert.equal(DRUM_PATTERNS.length, 40);
    assert.equal(Object.isFrozen(DRUM_PATTERNS), true);
    assert.equal(DRUM_INSTRUMENTS.length, 14);
    assert.equal(Object.isFrozen(DRUM_INSTRUMENTS), true);

    EXPECTED_40_PATTERNS.forEach(([num, id, expectedTs], idx) => {
      const p = DRUM_PATTERNS[idx];
      const expectedTsLabel = expectedTs ?? '-';
      const expectedLabel = `${String(num).padStart(2, '0')}: ${id} (${expectedTsLabel})`;
      const expectedSupportsFill = num <= 36;

      assert.equal(Object.isFrozen(p), true, `pattern #${num} should be frozen`);
      assert.equal(p.number, num);
      assert.equal(p.id, id);
      assert.equal(p.name, id);
      assert.equal(p.timeSignature, expectedTs);
      assert.equal(p.timeSigLabel, expectedTsLabel);
      assert.equal(p.label, expectedLabel);
      assert.equal(p.supportsFill, expectedSupportsFill);
    });
  });

  test('全40パターン全拍のヒットが有効な楽器名・offset(0..1未満)・velocity(0..1)・アンカー判定を満たすこと', () => {
    const validInstruments = new Set(DRUM_INSTRUMENTS);

    for (const pattern of DRUM_PATTERNS) {
      const beatsPerBar =
        pattern.timeSignature === '3/4' ? 3 :
        pattern.timeSignature === '5/4' ? 5 : 4;

      for (let beat = 1; beat <= beatsPerBar; beat += 1) {
        for (const options of [
          { beatsPerBar },
          { beatsPerBar, isFillBar: true },
          { beatsPerBar, isPostFillDownbeat: true },
        ]) {
          const hits = getPatternBeatHits(pattern.id, beat, options);
          assert.ok(hits.length > 0, `${pattern.id} beat ${beat} should have hits`);

          let prevOffset = -1;
          for (const h of hits) {
            assert.equal(validInstruments.has(h.instrument), true, `invalid instrument ${h.instrument}`);
            assert.ok(h.offset >= 0 && h.offset < 1, `offset out of range: ${h.offset}`);
            assert.ok(h.velocity > 0 && h.velocity <= 1, `velocity out of range: ${h.velocity}`);
            assert.ok(h.offset >= prevOffset, 'hits must be sorted by offset');
            prevOffset = h.offset;

            const expectedAnchor = beat === 1 && h.offset === 0;
            assert.equal(h.isDownbeatAnchor, expectedAnchor);
          }
        }
      }
    }
  });

  test('フィルイン生成（4/4後半2拍・3/4最終1拍・5/4後半2拍）と次小節1拍目クラッシュ、METRO除外が正しく動作すること', () => {
    // 4/4 (8beat_1): 1〜2拍は通常、3〜4拍がフィルイン
    const normalBeat2 = getPatternBeatHits('8beat_1', 2, { beatsPerBar: 4, isFillBar: false });
    const fillBeat2 = getPatternBeatHits('8beat_1', 2, { beatsPerBar: 4, isFillBar: true });
    assert.deepEqual(fillBeat2, normalBeat2);

    const fillBeat3 = getPatternBeatHits('8beat_1', 3, { beatsPerBar: 4, isFillBar: true });
    const fillBeat4 = getPatternBeatHits('8beat_1', 4, { beatsPerBar: 4, isFillBar: true });
    assert.ok(fillBeat3.some((h) => h.instrument === 'snare' || h.instrument === 'tomHigh'));
    assert.ok(fillBeat4.some((h) => h.instrument === 'tomMid' || h.instrument === 'tomLow'));

    // 3/4 (3per4): 2拍は通常、3拍目がフィルイン
    const fill3per4Beat2 = getPatternBeatHits('3per4', 2, { beatsPerBar: 3, isFillBar: true });
    const normal3per4Beat2 = getPatternBeatHits('3per4', 2, { beatsPerBar: 3, isFillBar: false });
    assert.deepEqual(fill3per4Beat2, normal3per4Beat2);
    const fill3per4Beat3 = getPatternBeatHits('3per4', 3, { beatsPerBar: 3, isFillBar: true });
    assert.ok(fill3per4Beat3.some((h) => h.instrument === 'tomHigh' || h.instrument === 'tomLow'));

    // 5/4 (5per4_1): 3拍は通常、4〜5拍目がフィルイン
    const fill5per4Beat3 = getPatternBeatHits('5per4_1', 3, { beatsPerBar: 5, isFillBar: true });
    const normal5per4Beat3 = getPatternBeatHits('5per4_1', 3, { beatsPerBar: 5, isFillBar: false });
    assert.deepEqual(fill5per4Beat3, normal5per4Beat3);
    const fill5per4Beat5 = getPatternBeatHits('5per4_1', 5, { beatsPerBar: 5, isFillBar: true });
    assert.ok(fill5per4Beat5.some((h) => h.instrument === 'tomLow'));

    // フィル直後1拍目の crash 付与（velocity 0.85, offset 0, isDownbeatAnchor: true）
    const postFillDownbeat = getPatternBeatHits('8beat_1', 1, { isPostFillDownbeat: true });
    const crashHit = postFillDownbeat.find((h) => h.instrument === 'crash');
    assert.ok(crashHit);
    assert.equal(crashHit.offset, 0);
    assert.equal(crashHit.velocity, 0.85);
    assert.equal(crashHit.isDownbeatAnchor, true);

    // #37〜#40 METRO* はフィルインおよびクラッシュの対象外
    for (const metroId of ['METRO_3', 'METRO_4', 'METRO_5', 'METRO']) {
      const mBeat1 = getPatternBeatHits(metroId, 1, { isFillBar: true, isPostFillDownbeat: true, beatsPerBar: 4 });
      assert.equal(mBeat1.length, 1);
      assert.equal(mBeat1[0].instrument, 'metroHigh');
    }

    // #40 METRO は 2〜7 拍子すべてで 1拍目 metroHigh・他拍 metroLow を返す
    for (const beatsPerBar of [2, 3, 4, 5, 6, 7]) {
      for (let b = 1; b <= beatsPerBar; b += 1) {
        const hits = getPatternBeatHits('METRO', b, { beatsPerBar });
        assert.equal(hits.length, 1);
        assert.equal(hits[0].instrument, b === 1 ? 'metroHigh' : 'metroLow');
      }
    }
  });

  test('拍子互換・正規化ヘルパーが仕様通り動作すること', () => {
    assert.equal(hasDrumPattern('8shufle'), true);
    assert.equal(hasDrumPattern("R'nR"), true);
    assert.equal(hasDrumPattern('UNKNOWN'), false);
    assert.equal(normalizeDrumPatternId('UNKNOWN'), '8beat_1');
    assert.equal(getDrumPattern('UNKNOWN').id, '8beat_1');

    assert.equal(getDefaultPatternForTimeSignature('4/4'), '8beat_1');
    assert.equal(getDefaultPatternForTimeSignature('3/4'), '3per4');
    assert.equal(getDefaultPatternForTimeSignature('5/4'), '5per4_1');
    assert.equal(getDefaultPatternForTimeSignature('2/4'), 'METRO');
    assert.equal(getDefaultPatternForTimeSignature('6/8'), 'METRO');
    assert.equal(getDefaultPatternForTimeSignature('7/8'), 'METRO');

    assert.equal(isPatternCompatibleWithTimeSignature('METRO', '2/4'), true);
    assert.equal(isPatternCompatibleWithTimeSignature('METRO', '7/8'), true);
    assert.equal(isPatternCompatibleWithTimeSignature('6per8', '3/4'), true);
    assert.equal(isPatternCompatibleWithTimeSignature('6per8', '6/8'), false);
    assert.equal(isPatternCompatibleWithTimeSignature('8beat_1', '4/4'), true);
    assert.equal(isPatternCompatibleWithTimeSignature('8beat_1', '3/4'), false);
  });
});

// ===========================================================================
// 2. drum-engine.js 単体テスト
// ===========================================================================

describe('drum-engine.js 定数・純粋関数と DrumEngine 単体動作', () => {
  test('定数・検証関数・フィル判定関数が仕様通り動作すること', () => {
    assert.equal(DEFAULT_DRUM_VOLUME, 0.8);
    assert.deepEqual([...VALID_FILL_INTERVALS], [0, 4, 8, 16]);
    assert.equal(DEFAULT_FILL_INTERVAL, 4);
    assert.equal(MIN_HUMANIZE, 0);
    assert.equal(MAX_HUMANIZE, 100);
    assert.equal(DEFAULT_HUMANIZE, 0);
    assert.equal(MAX_HUMANIZE_TIMING_SEC, 0.010);

    assert.equal(parseFillInterval(0), 0);
    assert.equal(parseFillInterval(4), 4);
    assert.equal(parseFillInterval('8'), 8);
    assert.equal(parseFillInterval(16), 16);
    assert.equal(parseFillInterval(2), null);
    assert.equal(parseFillInterval('abc'), null);
    assert.equal(normalizeFillInterval(12), 4);
    assert.equal(normalizeFillInterval(16), 16);

    assert.equal(clampHumanize(-10), 0);
    assert.equal(clampHumanize(42.6), 43);
    assert.equal(clampHumanize(150), 100);
    assert.equal(clampHumanize('bad'), null);

    assert.equal(clampDrumVolume(-0.5), 0);
    assert.equal(clampDrumVolume(0.65), 0.65);
    assert.equal(clampDrumVolume(1.5), 1);
    assert.equal(clampDrumVolume('bad'), 0.8);

    // フィルイン小節・直後1拍目判定
    assert.equal(isFillBarFor(4, 4, true), true);
    assert.equal(isFillBarFor(8, 4, true), true);
    assert.equal(isFillBarFor(3, 4, true), false);
    assert.equal(isFillBarFor(4, 0, true), false);
    assert.equal(isFillBarFor(4, 4, false), false);

    assert.equal(isPostFillDownbeatFor(5, 1, 4, true), true);
    assert.equal(isPostFillDownbeatFor(9, 1, 4, true), true);
    assert.equal(isPostFillDownbeatFor(5, 2, 4, true), false);
    assert.equal(isPostFillDownbeatFor(1, 1, 4, true), false);
    assert.equal(isPostFillDownbeatFor(5, 1, 4, false), false);
  });

  test('applyHumanize が 0% 厳密一致・1拍目アンカー固定・±10ms/minTime/ベロシティクランプを保証すること', () => {
    // 0% は rng 値に関わらず完全一致
    const exact = applyHumanize(2.5, 0.75, {
      humanize: 0,
      isDownbeatAnchor: false,
      minTime: 0,
      rng: () => 1,
    });
    assert.equal(exact.time, 2.5);
    assert.equal(exact.velocity, 0.75);

    // 100% + isDownbeatAnchor=true: タイミング揺らぎ 0、ベロシティのみ ±4% 以内
    const anchorHigh = applyHumanize(2.5, 0.8, {
      humanize: 100,
      isDownbeatAnchor: true,
      minTime: 0,
      rng: () => 1,
    });
    assert.equal(anchorHigh.time, 2.5);
    assert.ok(Math.abs(anchorHigh.velocity - 0.8 * 1.04) < 1e-9);

    const anchorLow = applyHumanize(2.5, 0.8, {
      humanize: 100,
      isDownbeatAnchor: true,
      minTime: 0,
      rng: () => 0,
    });
    assert.equal(anchorLow.time, 2.5);
    assert.ok(Math.abs(anchorLow.velocity - 0.8 * 0.96) < 1e-9);

    // 100% + 非アンカー: 最大 +10ms / -10ms およびベロシティ ±20%
    const maxPlus = applyHumanize(2.5, 0.8, {
      humanize: 100,
      isDownbeatAnchor: false,
      minTime: 0,
      rng: () => 1,
    });
    assert.ok(Math.abs(maxPlus.time - 2.510) < 1e-9);
    assert.ok(Math.abs(maxPlus.velocity - 0.96) < 1e-9);

    const maxMinus = applyHumanize(2.5, 0.8, {
      humanize: 100,
      isDownbeatAnchor: false,
      minTime: 0,
      rng: () => 0,
    });
    assert.ok(Math.abs(maxMinus.time - 2.490) < 1e-9);
    assert.ok(Math.abs(maxMinus.velocity - 0.64) < 1e-9);

    // minTime 未満に過去クランプされないこと・ベロシティ下限 0.15 / 上限 1.0
    const clampedLow = applyHumanize(1.003, 0.16, {
      humanize: 100,
      isDownbeatAnchor: false,
      minTime: 1.0,
      rng: () => 0,
    });
    assert.equal(clampedLow.time, 1.0);
    assert.equal(clampedLow.velocity, 0.15);

    const clampedHigh = applyHumanize(2.0, 0.95, {
      humanize: 100,
      isDownbeatAnchor: false,
      minTime: 0,
      rng: () => 1,
    });
    assert.equal(clampedHigh.velocity, 1.0);
  });

  test('DrumEngine がフルモックで全14楽器を合成し、ノイズバッファ再利用・音量即時反映・stop()解放を行うこと', () => {
    const ctx = createFullMockAudioContext(1.0);
    const engine = new DrumEngine({ enabled: true, rng: () => 0.5 });
    engine.attachAudioContext(ctx);

    assert.equal(ctx.gains[0].gain.value, 0.8);
    engine.setVolume(0.55);
    assert.equal(ctx.gains[0].gain.value, 0.55);

    for (const inst of DRUM_INSTRUMENTS) {
      engine.scheduleInstrument(1.2, inst, 0.85);
    }

    // ホワイトノイズバッファは1回のみ生成してキャッシュ再利用されること
    assert.equal(ctx.stats.buffers, 1);
    assert.ok(ctx.stats.oscs > 0);
    assert.ok(ctx.stats.bufferSources > 0);
    assert.ok(ctx.stats.filters > 0);

    const activeBeforeStop = engine._activeNodes.size;
    assert.ok(activeBeforeStop >= 14);

    engine.stop();
    assert.equal(engine._activeNodes.size, 0);
    assert.ok(ctx.stats.stopped >= activeBeforeStop);

    // 予約済みゲインノードが cancelScheduledValues & 0 にリセットされていること
    const drumNoteGains = ctx.gains.slice(1);
    assert.ok(drumNoteGains.length >= activeBeforeStop);
    for (const g of drumNoteGains) {
      assert.equal(g.gain.cancelled, true);
      assert.equal(g.gain.value, 0);
    }
  });

  test('DrumEngine が最小モック AudioContext でも全14楽器をフォールバック発音し stop() で完全解放すること', () => {
    const minCtx = createMinimalMockAudioContext(0.5);
    const engine = new DrumEngine({ enabled: true, rng: () => 0.5 });
    engine.attachAudioContext(minCtx);

    for (const inst of DRUM_INSTRUMENTS) {
      engine.scheduleInstrument(0.8, inst, 0.85);
    }

    assert.ok(minCtx.stats.oscs >= 14);
    assert.ok(engine._activeNodes.size >= 14);

    engine.stop();
    assert.equal(engine._activeNodes.size, 0);
  });
});

// ===========================================================================
// 3. MetronomeEngine × DrumEngine 結合テスト
// ===========================================================================

describe('MetronomeEngine × DrumEngine 結合動作', () => {
  test('ドラム ON 時はクリック音が自動消音され、clickOverlay=true でクリックも同時発音されること', () => {
    const ctx = createMinimalMockAudioContext(0);
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      drum: { enabled: true, patternId: '8beat_1', clickOverlay: false },
    });

    let clickCalls = 0;
    let drumBeatCalls = 0;
    const origClick = engine.scheduleClick.bind(engine);
    engine.scheduleClick = (...args) => {
      clickCalls += 1;
      return origClick(...args);
    };
    const origDrum = engine.drumEngine.scheduleBeat.bind(engine.drumEngine);
    engine.drumEngine.scheduleBeat = (...args) => {
      drumBeatCalls += 1;
      return origDrum(...args);
    };

    prepareEngineForManualScheduling(engine, ctx);

    // 1小節（4拍: 0.03, 0.53, 1.03, 1.53）を進行
    for (let t = 0; t <= 1.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(drumBeatCalls, 4);
    assert.equal(clickCalls, 0);

    // クリック重ね鳴らしを ON にして2小節目を進行
    engine.setDrumClickOverlay(true);
    clickCalls = 0;
    drumBeatCalls = 0;
    for (let t = 1.95; t <= 3.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(drumBeatCalls, 4);
    assert.equal(clickCalls, 4);

    engine.stop();
    assert.equal(engine.drumEngine._activeNodes.size, 0);
  });

  test('パターン選択による拍子自動追従と、本体 setTimeSignature 手動変更時の互換／自動切替が仕様通り動作すること', () => {
    const engine = new MetronomeEngine({ timeSignature: '4/4' });

    // パターン選択で固有拍子へ自動追従
    engine.setDrumPattern('3per4');
    assert.equal(engine.getTimeSignature(), '3/4');

    engine.setDrumPattern('6per8');
    assert.equal(engine.getTimeSignature(), '3/4');

    engine.setDrumPattern('5per4_1');
    assert.equal(engine.getTimeSignature(), '5/4');

    engine.setDrumPattern('8beat_1');
    assert.equal(engine.getTimeSignature(), '4/4');

    // METRO 選択時は現在の本体拍子（例: 7/8）を維持
    engine.setTimeSignature('7/8');
    engine.setDrumPattern('METRO');
    assert.equal(engine.getTimeSignature(), '7/8');

    // ドラム ON 中に本体拍子を手動変更
    engine.setDrumEnabled(true);
    engine.setTimeSignature('6/8');
    assert.equal(engine.getDrumPatternId(), 'METRO'); // METRO は全拍子互換なので維持

    engine.setDrumPattern('ROCK'); // 4/4 に追従
    assert.equal(engine.getTimeSignature(), '4/4');

    // 互換のない拍子へ手動変更 → 拍子先頭パターンへ自動切替
    engine.setTimeSignature('3/4');
    assert.equal(engine.getDrumPatternId(), '3per4');

    engine.setTimeSignature('5/4');
    assert.equal(engine.getDrumPatternId(), '5per4_1');

    engine.setTimeSignature('4/4');
    assert.equal(engine.getDrumPatternId(), '8beat_1');

    engine.setTimeSignature('2/4');
    assert.equal(engine.getDrumPatternId(), 'METRO');

    // ドラム OFF 状態の 3/4 パターンから ON にすると拍子が自動追従すること
    engine.setDrumEnabled(false);
    engine.setTimeSignature('4/4');
    engine.drumEngine.setPattern('3per4');
    engine.setDrumEnabled(true);
    assert.equal(engine.getTimeSignature(), '3/4');
  });

  test('カウントイン中はクリックのみ鳴り、本演奏1小節目1拍目からドラムが開始すること', () => {
    const ctx = createMinimalMockAudioContext(0);
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      countInBars: 1,
      drum: { enabled: true, patternId: '8beat_1', clickOverlay: false },
    });

    const events = [];
    const origClick = engine.scheduleClick.bind(engine);
    engine.scheduleClick = (time, type) => {
      events.push({ kind: 'click', time, type });
      return origClick(time, type);
    };
    const origDrum = engine.drumEngine.scheduleBeat.bind(engine.drumEngine);
    engine.drumEngine.scheduleBeat = (params) => {
      events.push({ kind: 'drum', bar: params.bar, beat: params.beat, time: params.beatStartTime });
      return origDrum(params);
    };

    prepareEngineForManualScheduling(engine, ctx);

    // カウントイン1小節（0.03..1.53）
    for (let t = 0; t <= 1.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(events.filter((e) => e.kind === 'click').length, 4);
    assert.equal(events.filter((e) => e.kind === 'drum').length, 0);

    // 本演奏1小節目（2.03..3.53）
    events.length = 0;
    for (let t = 1.95; t <= 3.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(events.filter((e) => e.kind === 'click').length, 0);
    const drumEvents = events.filter((e) => e.kind === 'drum');
    assert.equal(drumEvents.length, 4);
    assert.equal(drumEvents[0].bar, 1);
    assert.equal(drumEvents[0].beat, 1);
    assert.ok(Math.abs(drumEvents[0].time - 2.03) < 1e-6);

    engine.stop();
  });

  test('消音小節の無音期間中はドラム音および重ねクリック音が一切予約されないこと', () => {
    const ctx = createMinimalMockAudioContext(0);
    const engine = new MetronomeEngine({
      bpm: 120,
      timeSignature: '4/4',
      muteBars: { enabled: true, soundBars: 1, silentBars: 1 },
      drum: { enabled: true, patternId: '8beat_1', clickOverlay: true },
    });

    let clickCalls = 0;
    let drumCalls = 0;
    const origClick = engine.scheduleClick.bind(engine);
    engine.scheduleClick = (...args) => {
      clickCalls += 1;
      return origClick(...args);
    };
    const origDrum = engine.drumEngine.scheduleBeat.bind(engine.drumEngine);
    engine.drumEngine.scheduleBeat = (...args) => {
      drumCalls += 1;
      return origDrum(...args);
    };

    prepareEngineForManualScheduling(engine, ctx);

    // Bar 1（鳴らす小節）: ドラム・重ねクリック両方 4 拍
    for (let t = 0; t <= 1.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(drumCalls, 4);
    assert.equal(clickCalls, 4);

    // Bar 2（無音小節）: 両方 0
    clickCalls = 0;
    drumCalls = 0;
    for (let t = 1.95; t <= 3.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(drumCalls, 0);
    assert.equal(clickCalls, 0);

    // Bar 3（復帰小節）: 両方 4 拍
    clickCalls = 0;
    drumCalls = 0;
    for (let t = 3.95; t <= 5.85; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
    }
    assert.equal(drumCalls, 4);
    assert.equal(clickCalls, 4);

    engine.stop();
  });

  test('テンポトレーナー昇速・完走自動停止にドラム発音が完全追従し、完走時に drumEngine.stop() で解放されること', () => {
    const ctx = createMinimalMockAudioContext(0);
    const engine = new MetronomeEngine({
      bpm: 60,
      timeSignature: '4/4',
      tempoTrainer: {
        enabled: true,
        mode: 'bars',
        startBpm: 60,
        endBpm: 120,
        stepBpm: 60,
        intervalBars: 1,
      },
      drum: { enabled: true, patternId: '8beat_1', clickOverlay: false, fillInterval: 0 },
    });

    const drumScheduled = [];
    const origDrum = engine.drumEngine.scheduleBeat.bind(engine.drumEngine);
    engine.drumEngine.scheduleBeat = (params) => {
      drumScheduled.push({ ...params });
      return origDrum(params);
    };

    let drumStopCalled = 0;
    const origDrumStop = engine.drumEngine.stop.bind(engine.drumEngine);
    engine.drumEngine.stop = () => {
      drumStopCalled += 1;
      return origDrumStop();
    };

    prepareEngineForManualScheduling(engine, ctx);

    // 60 BPM で 1小節（4秒） + 120 BPM で 1小節（2秒）= 合計 6秒で完走自動停止
    for (let t = 0; t <= 6.2; t += 0.05) {
      ctx.currentTime = t;
      engine._schedulerTick();
      engine.consumeDueBeats();
    }

    // 合計8拍のみ予約され、前半4拍は secondsPerBeat=1.0、後半4拍は secondsPerBeat=0.5 であること
    assert.equal(drumScheduled.length, 8);
    for (let i = 0; i < 4; i += 1) {
      assert.ok(Math.abs(drumScheduled[i].secondsPerBeat - 1.0) < 1e-6);
    }
    for (let i = 4; i < 8; i += 1) {
      assert.ok(Math.abs(drumScheduled[i].secondsPerBeat - 0.5) < 1e-6);
    }

    assert.equal(engine.isPlaying, false);
    assert.equal(engine.isTempoTrainerCompleted(), true);
    assert.ok(drumStopCalled >= 1);
    assert.equal(engine.drumEngine._activeNodes.size, 0);
  });
});

// ===========================================================================
// 4. Salamander Drumkit サンプル再生・ハイハットチョーク・先読みキャッシュ
// ===========================================================================

function createSampleMockAudioContext(initialTime = 1.0) {
  const stats = {
    oscs: 0,
    bufferSources: 0,
    decodes: 0,
    compressors: 0,
  };
  const bufferSources = [];
  const gains = [];
  let compressor = null;

  return {
    currentTime: initialTime,
    state: 'running',
    sampleRate: 44100,
    destination: { id: 'destination' },
    stats,
    bufferSources,
    gains,
    getCompressor: () => compressor,
    async resume() {
      this.state = 'running';
    },
    createGain() {
      const g = {
        gain: createMockParam(1),
        connectedTo: [],
        connect(target) {
          this.connectedTo.push(target);
        },
        disconnect() {},
      };
      gains.push(g);
      return g;
    },
    createDynamicsCompressor() {
      stats.compressors += 1;
      compressor = {
        threshold: createMockParam(0),
        knee: createMockParam(0),
        ratio: createMockParam(1),
        attack: createMockParam(0),
        release: createMockParam(0),
        connectedTo: [],
        connect(target) {
          this.connectedTo.push(target);
        },
        disconnect() {},
      };
      return compressor;
    },
    createOscillator() {
      stats.oscs += 1;
      return {
        type: 'sine',
        frequency: createMockParam(440),
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
    },
    createBufferSource() {
      stats.bufferSources += 1;
      const src = {
        buffer: null,
        playbackRate: createMockParam(1),
        onended: null,
        connectedGain: null,
        connect(target) {
          this.connectedGain = target;
        },
        disconnect() {},
        start(time) {
          src.startTime = time;
        },
        stop(time) {
          src.stopTime = time;
        },
      };
      bufferSources.push(src);
      return src;
    },
    async decodeAudioData(arrayBuf) {
      stats.decodes += 1;
      return { decodedKey: arrayBuf.key };
    },
  };
}

describe('Salamander Drumkit マルチベロシティサンプル再生とハイハットチョーク', () => {
  test('DRUM_SAMPLE_KEYS が全22キーを含み、実ファイル audio/drums/<key>.mp3 と LICENSE.txt がすべて存在すること', () => {
    assert.equal(DRUM_SAMPLE_KEYS.length, 22);
    assert.equal(Object.isFrozen(DRUM_SAMPLE_KEYS), true);
    assert.equal(DEFAULT_SAMPLE_BASE_URL, './audio/drums');

    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const drumsDir = path.resolve(testDir, '../audio/drums');

    assert.equal(fs.existsSync(path.join(drumsDir, 'LICENSE.txt')), true, 'LICENSE.txt must exist');
    for (const key of DRUM_SAMPLE_KEYS) {
      const mp3Path = path.join(drumsDir, `${key}.mp3`);
      assert.equal(fs.existsSync(mp3Path), true, `Missing drum sample file: ${key}.mp3`);
      const stat = fs.statSync(mp3Path);
      assert.ok(stat.size > 0, `Drum sample file must not be empty: ${key}.mp3`);
    }
  });

  test('selectSampleSpec が各楽器のマルチベロシティ・ラウンドロビン・ピッチマッチ・METRO除外を正しく返すこと', () => {
    // kick / snare の 3 段階ベロシティ切替
    assert.deepEqual(selectSampleSpec('kick', 0.40), { sampleKey: 'kick-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('kick', 0.70), { sampleKey: 'kick-med', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('kick', 0.90), { sampleKey: 'kick-hard', playbackRate: 1 });

    assert.deepEqual(selectSampleSpec('snare', 0.50), { sampleKey: 'snare-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('snare', 0.80), { sampleKey: 'snare-med', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('snare', 0.85), { sampleKey: 'snare-hard', playbackRate: 1 });

    // ghostSnare の ghost-1 / ghost-2 交互切替
    assert.deepEqual(selectSampleSpec('ghostSnare', 0.35, { ghostToggle: 0 }), { sampleKey: 'ghost-1', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('ghostSnare', 0.35, { ghostToggle: 1 }), { sampleKey: 'ghost-2', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('ghostSnare', 0.35, { ghostToggle: 2 }), { sampleKey: 'ghost-1', playbackRate: 1 });

    // rim / closedHat / openHat / pedalHat / ride / crash / tomHigh / tomLow
    assert.deepEqual(selectSampleSpec('rim', 0.75), { sampleKey: 'rim', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('closedHat', 0.50), { sampleKey: 'hihat-closed-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('closedHat', 0.70), { sampleKey: 'hihat-closed-hard', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('openHat', 0.60), { sampleKey: 'hihat-open-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('openHat', 0.75), { sampleKey: 'hihat-open-hard', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('pedalHat', 0.60), { sampleKey: 'hihat-pedal', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('ride', 0.65), { sampleKey: 'ride-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('ride', 0.75), { sampleKey: 'ride-hard', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('crash', 0.65), { sampleKey: 'crash-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('crash', 0.85), { sampleKey: 'crash-hard', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('tomHigh', 0.65), { sampleKey: 'tom-high-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('tomHigh', 0.80), { sampleKey: 'tom-high-hard', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('tomLow', 0.65), { sampleKey: 'tom-low-soft', playbackRate: 1 });
    assert.deepEqual(selectSampleSpec('tomLow', 0.85), { sampleKey: 'tom-low-hard', playbackRate: 1 });

    // tomMid は tom-high-* + playbackRate 0.82
    assert.deepEqual(selectSampleSpec('tomMid', 0.65), { sampleKey: 'tom-high-soft', playbackRate: 0.82 });
    assert.deepEqual(selectSampleSpec('tomMid', 0.85), { sampleKey: 'tom-high-hard', playbackRate: 0.82 });

    // metroHigh / metroLow は null（合成クリックを維持）
    assert.equal(selectSampleSpec('metroHigh', 0.96), null);
    assert.equal(selectSampleSpec('metroLow', 0.70), null);
  });

  test('preloadSamples() の並列先読み・キャッシュ再利用・同時呼び出しPromise共有、および失敗時の合成フォールバックが動作すること', async () => {
    const ctx = createSampleMockAudioContext(1.0);
    let fetchCount = 0;
    const fetchFn = async (url) => {
      fetchCount += 1;
      const key = url.split('/').pop().replace('.mp3', '');
      return {
        ok: true,
        async arrayBuffer() {
          return { key };
        },
      };
    };

    const engine = new DrumEngine({ enabled: true, fetchFn });
    engine.attachAudioContext(ctx);

    // 同時呼び出しで同一 Promise を共有し、22回のみ fetch されること
    const p1 = engine.preloadSamples();
    const p2 = engine.preloadSamples();
    assert.equal(p1, p2);
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.deepEqual(res1, { loaded: 22, total: 22, skipped: false });
    assert.deepEqual(res2, { loaded: 22, total: 22, skipped: false });
    assert.equal(fetchCount, 22);
    assert.equal(ctx.stats.decodes, 22);

    // 2回目呼び出しはキャッシュ再利用で再 fetch しないこと
    const res3 = await engine.preloadSamples();
    assert.deepEqual(res3, { loaded: 22, total: 22, skipped: false });
    assert.equal(fetchCount, 22);

    // 通信失敗時は例外を投げず安全に既存 Web Audio 合成へフォールバックすること
    const failCtx = createSampleMockAudioContext(1.0);
    const failEngine = new DrumEngine({
      enabled: true,
      fetchFn: async () => {
        throw new Error('network error');
      },
    });
    failEngine.attachAudioContext(failCtx);
    const failRes = await failEngine.preloadSamples();
    assert.deepEqual(failRes, { loaded: 0, total: 22, skipped: false });

    failEngine.scheduleInstrument(1.2, 'kick', 0.9);
    assert.equal(failCtx.stats.bufferSources, 0);
    assert.ok(failCtx.stats.oscs >= 1);
    failEngine.stop();

    // decodeAudioData が無い最小モック環境でも安全にスキップ・フォールバックすること
    const minCtx = createMinimalMockAudioContext(0.5);
    const minEngine = new DrumEngine({ enabled: true, fetchFn });
    minEngine.attachAudioContext(minCtx);
    const skipRes = await minEngine.preloadSamples();
    assert.deepEqual(skipRes, { loaded: 0, total: 22, skipped: true });
    minEngine.scheduleInstrument(0.8, 'snare', 0.85);
    assert.ok(minCtx.stats.oscs >= 1);
    minEngine.stop();
  });

  test('サンプルロード済み環境での再生（DynamicsCompressor接続・playbackRate適用・ラウンドロビン）とハイハットチョークが動作すること', async () => {
    const ctx = createSampleMockAudioContext(1.0);
    const fetchFn = async (url) => {
      const key = url.split('/').pop().replace('.mp3', '');
      return {
        ok: true,
        async arrayBuffer() {
          return { key };
        },
      };
    };

    const engine = new DrumEngine({ enabled: true, fetchFn });
    engine.attachAudioContext(ctx);

    // DynamicsCompressor が drumMasterGain → compressor → destination で接続・設定されること
    const comp = ctx.getCompressor();
    assert.ok(comp);
    assert.equal(comp.threshold.value, -10);
    assert.equal(comp.knee.value, 12);
    assert.equal(comp.ratio.value, 3);
    assert.equal(comp.attack.value, 0.003);
    assert.equal(comp.release.value, 0.12);
    assert.equal(ctx.gains[0].connectedTo[0], comp);
    assert.equal(comp.connectedTo[0], ctx.destination);

    await engine.preloadSamples();

    // tomMid が tom-high-hard + playbackRate 0.82 で再生されること
    engine.scheduleInstrument(1.5, 'tomMid', 0.85);
    const tomMidSrc = ctx.bufferSources[ctx.bufferSources.length - 1];
    assert.equal(tomMidSrc.buffer.decodedKey, 'tom-high-hard');
    assert.equal(tomMidSrc.playbackRate.value, 0.82);

    // ghostSnare が ghost-1 → ghost-2 と交互再生されること
    engine.scheduleInstrument(1.6, 'ghostSnare', 0.35);
    const ghost1Src = ctx.bufferSources[ctx.bufferSources.length - 1];
    engine.scheduleInstrument(1.7, 'ghostSnare', 0.35);
    const ghost2Src = ctx.bufferSources[ctx.bufferSources.length - 1];
    assert.equal(ghost1Src.buffer.decodedKey, 'ghost-1');
    assert.equal(ghost2Src.buffer.decodedKey, 'ghost-2');

    // metroHigh はサンプルを使わず既存のオシレーター合成を使うこと
    const oscBeforeMetro = ctx.stats.oscs;
    const bufSrcBeforeMetro = ctx.stats.bufferSources;
    engine.scheduleInstrument(1.8, 'metroHigh', 0.96);
    assert.equal(ctx.stats.bufferSources, bufSrcBeforeMetro);
    assert.equal(ctx.stats.oscs, oscBeforeMetro + 1);

    // ハイハットチョーク（openHat 後に closedHat → 25ms フェードアウト + stop(time + 0.03)）
    engine.scheduleInstrument(2.0, 'openHat', 0.8);
    const openSrc1 = ctx.bufferSources[ctx.bufferSources.length - 1];
    assert.equal(engine._activeOpenHatEntries.size, 1);

    engine.scheduleInstrument(2.25, 'closedHat', 0.7);
    assert.equal(engine._activeOpenHatEntries.size, 0);
    assert.ok(Math.abs(openSrc1.stopTime - 2.28) < 1e-6);
    const chokeExpEvent = openSrc1.connectedGain.gain.events.find((e) => e.type === 'expRamp');
    assert.ok(chokeExpEvent);
    assert.equal(chokeExpEvent.val, 0.0001);
    assert.ok(Math.abs(chokeExpEvent.time - 2.275) < 1e-6);

    // openHat 後に pedalHat でも同様にチョークされること
    engine.scheduleInstrument(2.5, 'openHat', 0.6);
    const openSrc2 = ctx.bufferSources[ctx.bufferSources.length - 1];
    engine.scheduleInstrument(2.75, 'pedalHat', 0.65);
    assert.equal(engine._activeOpenHatEntries.size, 0);
    assert.ok(Math.abs(openSrc2.stopTime - 2.78) < 1e-6);

    engine.stop();
    assert.equal(engine._activeNodes.size, 0);
    assert.equal(engine._activeOpenHatEntries.size, 0);
  });
});
