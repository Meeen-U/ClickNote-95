/**
 * ClickNote 95 メイン画面コントローラ
 *
 * メイン画面上のUI要素（再生／停止ボタン、クリック音量スライダー等）のイベントを受け取り、
 * MetronomeEngine の操作と画面表示の更新を仲介する。
 */

import { MetronomeEngine } from '../audio/metronome-engine.js';

export class MainScreen {
  constructor() {
    // 操作対象のDOM要素を取得して保持する
    this.playBtn = document.getElementById('btn-play-toggle');
    this.playIconEl = document.getElementById('play-toggle-icon');
    this.playLabelEl = document.getElementById('play-toggle-label');
    this.clickVolumeInput = document.getElementById('click-volume');
    this.clickVolumeValueEl = document.getElementById('click-volume-value');

    // スライダーの初期値（%）を読み取り、0.0〜1.0 に変換して音声エンジンを生成する
    const initialVolumePercent = this._readVolumePercent();
    this.engine = new MetronomeEngine({
      volume: initialVolumePercent / 100,
    });

    // AudioContext.resume() の非同期処理中にボタン連打で状態が競合するのを防ぐフラグ
    this._isTransitioning = false;
  }

  /**
   * 初期表示の同期とイベント登録を行う
   */
  init() {
    this.render();
    this.bindEvents();
  }

  /**
   * エンジンの現在状態を画面の各表示要素へ反映する
   */
  render() {
    this._renderPlayButton();
    this._renderVolume(Math.round(this.engine.getVolume() * 100));
  }

  /**
   * 画面上のボタン・スライダー等のDOMイベントを登録する
   */
  bindEvents() {
    // 再生／停止ボタンのクリック
    if (this.playBtn) {
      this.playBtn.addEventListener('click', () => {
        this.onPlayToggle();
      });
    }

    // クリック音量スライダーのドラッグ・変更（input イベントでリアルタイム反映）
    if (this.clickVolumeInput) {
      this.clickVolumeInput.addEventListener('input', () => {
        const percent = this._readVolumePercent();
        this.engine.setVolume(percent / 100);
        this._renderVolume(percent);
      });
    }
  }

  /**
   * 再生中なら停止、停止中なら再生へ切り替える
   */
  async onPlayToggle() {
    if (this._isTransitioning) {
      return;
    }

    // 再生中の場合は即座に停止してボタン表示を「再生」へ戻す
    if (this.engine.isPlaying) {
      this.engine.stop();
      this._renderPlayButton();
      return;
    }

    // 停止中の場合は AudioContext の起動を待ってからボタン表示を「停止」へ更新する
    this._isTransitioning = true;
    try {
      await this.engine.start();
    } finally {
      this._isTransitioning = false;
      this._renderPlayButton();
    }
  }

  /**
   * 再生状態に応じてボタンのアイコン（▶／■）・ラベル・ARIA属性を切り替える
   */
  _renderPlayButton() {
    const playing = this.engine.isPlaying;
    if (this.playBtn) {
      this.playBtn.setAttribute('aria-pressed', String(playing));
    }
    if (this.playIconEl) {
      this.playIconEl.src = playing ? './img/ui-stop.svg' : './img/ui-play.svg';
    }
    if (this.playLabelEl) {
      this.playLabelEl.textContent = playing ? '停止' : '再生';
    }
  }

  /**
   * クリック音量スライダー横のパーセント表示（例: "80%"）を更新する
   * @param {number} percent 0〜100 の整数値
   */
  _renderVolume(percent) {
    if (this.clickVolumeValueEl) {
      this.clickVolumeValueEl.textContent = `${percent}%`;
    }
  }

  /**
   * 音量スライダーの現在値を読み取り、0〜100 の整数として返す
   * @returns {number}
   */
  _readVolumePercent() {
    if (!this.clickVolumeInput) {
      return 80;
    }
    const raw = Number(this.clickVolumeInput.value);
    if (!Number.isFinite(raw)) {
      return 80;
    }
    return Math.min(100, Math.max(0, Math.round(raw)));
  }
}

/**
 * メイン画面コントローラを生成・初期化するエントリー関数
 * @returns {MainScreen}
 */
export function initMainScreen() {
  const mainScreen = new MainScreen();
  mainScreen.init();
  return mainScreen;
}
