/**
 * ClickNote 95 メイン画面コントローラ
 * メトロノームの再生／停止・音量調整などのUI操作と音声エンジンを接続する。
 */

import { MetronomeEngine } from '../audio/metronome-engine.js';

export class MainScreen {
  constructor() {
    this.playBtn = document.getElementById('btn-play-toggle');
    this.playIconEl = document.getElementById('play-toggle-icon');
    this.playLabelEl = document.getElementById('play-toggle-label');
    this.clickVolumeInput = document.getElementById('click-volume');
    this.clickVolumeValueEl = document.getElementById('click-volume-value');

    const initialVolumePercent = this._readVolumePercent();
    this.engine = new MetronomeEngine({
      volume: initialVolumePercent / 100,
    });

    this._isTransitioning = false;
  }

  init() {
    this.render();
    this.bindEvents();
  }

  render() {
    this._renderPlayButton();
    this._renderVolume(Math.round(this.engine.getVolume() * 100));
  }

  bindEvents() {
    if (this.playBtn) {
      this.playBtn.addEventListener('click', () => {
        this.onPlayToggle();
      });
    }

    if (this.clickVolumeInput) {
      this.clickVolumeInput.addEventListener('input', () => {
        const percent = this._readVolumePercent();
        this.engine.setVolume(percent / 100);
        this._renderVolume(percent);
      });
    }
  }

  async onPlayToggle() {
    if (this._isTransitioning) {
      return;
    }

    if (this.engine.isPlaying) {
      this.engine.stop();
      this._renderPlayButton();
      return;
    }

    this._isTransitioning = true;
    try {
      await this.engine.start();
    } finally {
      this._isTransitioning = false;
      this._renderPlayButton();
    }
  }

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

  _renderVolume(percent) {
    if (this.clickVolumeValueEl) {
      this.clickVolumeValueEl.textContent = `${percent}%`;
    }
  }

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

export function initMainScreen() {
  const mainScreen = new MainScreen();
  mainScreen.init();
  return mainScreen;
}
