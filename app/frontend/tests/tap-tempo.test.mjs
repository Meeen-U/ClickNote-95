import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TapTempoEstimator } from '../js/audio/tap-tempo.js';

describe('TapTempoEstimator', () => {
  describe('基本のBPM算出', () => {
    test('1回目のタップでは間隔が不明なため null を返すこと', () => {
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

    test('デフォルト設定のまま最小テンポ 20 BPM（3000ms間隔）がタイムアウトせず算出されること', () => {
      const estimator = new TapTempoEstimator();
      assert.equal(estimator.tap(0), null);
      assert.equal(estimator.tap(3000), 20);
      assert.equal(estimator.tap(6000), 20);
    });
  });

  describe('移動平均とテンポ追従性', () => {
    test('直近 maxIntervals 個の平均で BPM が計算され、新しいテンポへ追従すること', () => {
      const estimator = new TapTempoEstimator({ maxIntervals: 2 });
      assert.equal(estimator.tap(0), null);
      assert.equal(estimator.tap(600), 100);  // [600] -> 平均 600ms -> 100 BPM
      assert.equal(estimator.tap(1000), 120); // [600, 400] -> 平均 500ms -> 120 BPM
      assert.equal(estimator.tap(1400), 150); // [400, 400] -> 平均 400ms -> 150 BPM（古い600msが押し出される）
    });
  });

  describe('自動リセットと手動リセット', () => {
    test('デフォルトのタイムアウト（3500ms）以上空けたタップで履歴がリセットされ null を返すこと', () => {
      const estimator = new TapTempoEstimator();
      assert.equal(estimator.tap(0), null);
      assert.equal(estimator.tap(500), 120);

      // 3500ms ちょうど経過したタップで自動リセット（1回目扱い）
      assert.equal(estimator.tap(4000), null);
      // リセット後の次のタップは新しいテンポで計算される
      assert.equal(estimator.tap(4400), 150);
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
  });

  describe('境界値クランプ・チャタリング防止・不正値ガード', () => {
    test('20〜300 BPM の範囲外になる極端な間隔が 20 または 300 にクランプされること', () => {
      // 上限 300 BPM へのクランプ（デフォルト設定で 150ms 間隔 = 400 BPM 相当 -> 300）
      const fastEstimator = new TapTempoEstimator();
      assert.equal(fastEstimator.tap(0), null);
      assert.equal(fastEstimator.tap(150), 300);

      // 下限 20 BPM へのクランプ（タイムアウトを広げて 4000ms 間隔 = 15 BPM 相当 -> 20）
      const slowEstimator = new TapTempoEstimator({ resetTimeoutMs: 5000 });
      assert.equal(slowEstimator.tap(0), null);
      assert.equal(slowEstimator.tap(4000), 20);
    });

    test('デフォルト設定のチャタリング防止（100ms未満）で二重入力が無視されること', () => {
      const estimator = new TapTempoEstimator();
      assert.equal(estimator.tap(0), null);
      // 50ms 後のチャタリングは無視され、まだ間隔履歴がないため null
      assert.equal(estimator.tap(50), null);
      // チャタリングは無視されているため、初回タップ（0ms）から 500ms 後のタップで 120 BPM になる
      assert.equal(estimator.tap(500), 120);
      // 既存の履歴がある状態でチャタリングが起きても直近の推定値を維持し、履歴を汚さない
      assert.equal(estimator.tap(540), 120);
      assert.equal(estimator.tap(1000), 120);
    });

    test('NaN や負の間隔（時刻逆行）に対して安全に動作すること', () => {
      const estimator = new TapTempoEstimator();
      assert.equal(estimator.tap(Number.NaN), null);
      assert.equal(estimator.tap(Number.POSITIVE_INFINITY), null);

      assert.equal(estimator.tap(1000), null);
      assert.equal(estimator.tap(1500), 120);
      // 時刻が逆行してもクラッシュせず履歴を汚さない
      assert.equal(estimator.tap(1200), 120);
      assert.equal(estimator.tap(2000), 120);
    });
  });
});
