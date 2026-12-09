import test from 'node:test';
import assert from 'node:assert/strict';
import { TapTempoEstimator } from '../js/audio/tap-tempo.js';

test('1回目のタップでは null を返すこと', () => {
  const estimator = new TapTempoEstimator();
  assert.equal(estimator.tap(1000), null);
});

test('500ms 間隔の連続タップで 120 BPM を返すこと', () => {
  const estimator = new TapTempoEstimator();
  assert.equal(estimator.tap(0), null);
  assert.equal(estimator.tap(500), 120);
  assert.equal(estimator.tap(1000), 120);
  assert.equal(estimator.tap(1500), 120);
});

test('400ms 間隔の連続タップで 150 BPM を返すこと', () => {
  const estimator = new TapTempoEstimator();
  assert.equal(estimator.tap(1000), null);
  assert.equal(estimator.tap(1400), 150);
  assert.equal(estimator.tap(1800), 150);
});

test('直近 maxIntervals 個の平均で BPM が計算されること', () => {
  const estimator = new TapTempoEstimator({ maxIntervals: 2 });
  assert.equal(estimator.tap(0), null);
  assert.equal(estimator.tap(600), 100); // [600] -> avg 600 -> 100 BPM
  assert.equal(estimator.tap(1000), 120); // [600, 400] -> avg 500 -> 120 BPM
  assert.equal(estimator.tap(1400), 150); // [400, 400] -> avg 400 -> 150 BPM
});

test('2000ms 以上空けたタップで履歴がリセットされ null を返すこと', () => {
  const estimator = new TapTempoEstimator();
  assert.equal(estimator.tap(0), null);
  assert.equal(estimator.tap(500), 120);

  // 2000ms ちょうど経過したタップでリセット
  assert.equal(estimator.tap(2500), null);
  // リセット後の次のタップは新しいテンポで計算される
  assert.equal(estimator.tap(2900), 150);
});

test('20〜300 BPM の範囲外になる極端な間隔が 20 または 300 にクランプされること', () => {
  // 上限 300 BPM へのクランプ（100ms 間隔 = 600 BPM 相当 -> 300）
  const fastEstimator = new TapTempoEstimator();
  assert.equal(fastEstimator.tap(0), null);
  assert.equal(fastEstimator.tap(100), 300);

  // 下限 20 BPM へのクランプ（4000ms 間隔 = 15 BPM 相当 -> 20）
  const slowEstimator = new TapTempoEstimator({ resetTimeoutMs: 5000 });
  assert.equal(slowEstimator.tap(0), null);
  assert.equal(slowEstimator.tap(4000), 20);
});

test('minIntervalMs 未満のチャタリングは無視されること', () => {
  const estimator = new TapTempoEstimator({ minIntervalMs: 150 });
  assert.equal(estimator.tap(0), null);
  // 50ms 後のチャタリングは無視され、まだ間隔履歴がないため null
  assert.equal(estimator.tap(50), null);
  // 初回タップ(0ms)から 500ms 後のタップで 120 BPM になる
  assert.equal(estimator.tap(500), 120);
});

test('reset() 呼び出し後に履歴がクリアされること', () => {
  const estimator = new TapTempoEstimator();
  assert.equal(estimator.tap(0), null);
  assert.equal(estimator.tap(500), 120);

  estimator.reset();

  // リセット直後のタップは1回目扱いになり null を返す
  assert.equal(estimator.tap(700), null);
  assert.equal(estimator.tap(1100), 150);
});
