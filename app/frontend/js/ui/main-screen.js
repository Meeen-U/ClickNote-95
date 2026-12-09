/**
 * ClickNote 95 メイン画面コントローラ
 *
 * メイン画面上のUI要素（BPM直接入力、拍インジケーター、小節カウンター、
 * 再生／停止ボタン、クリック音量スライダー、ステータスバー等）のイベントを受け取り、
 * MetronomeEngine の操作と画面表示の更新を仲介する。
 */

import {
  DEFAULT_BPM,
  MAX_BPM,
  MIN_BPM,
  MetronomeEngine,
  clampBpm,
} from '../audio/metronome-engine.js';

export class MainScreen {
  constructor() {
    // 演奏操作・表示に関わるDOM要素を取得して保持する
    this.bpmInput = document.getElementById('bpm-input');
    this.beatIndicatorsEl = document.getElementById('beat-indicators');
    this.barCounterEl = document.getElementById('bar-counter');
    this.playBtn = document.getElementById('btn-play-toggle');
    this.playIconEl = document.getElementById('play-toggle-icon');
    this.playLabelEl = document.getElementById('play-toggle-label');
    this.clickVolumeInput = document.getElementById('click-volume');
    this.clickVolumeValueEl = document.getElementById('click-volume-value');

    // ウィンドウ最下部ステータスバーのDOM要素を取得して保持する
    this.statusPlaybackEl = document.getElementById('status-playback');
    this.statusBpmEl = document.getElementById('status-bpm');

    // 拍インジケーター内の各拍ボックス要素（1〜4拍）を配列として保持する
    this.beatBoxEls = this.beatIndicatorsEl
      ? Array.from(this.beatIndicatorsEl.querySelectorAll('.cn95-beat-box'))
      : [];

    // HTML側の初期BPMと初期音量（%）を読み取り、音声エンジンを初期化する
    const initialBpm = this._readInitialBpm();
    const initialVolumePercent = this._readVolumePercent();
    this.engine = new MetronomeEngine({
      bpm: initialBpm,
      volume: initialVolumePercent / 100,
    });

    // AudioContext.resume() の非同期処理中にボタン連打で状態が競合するのを防ぐフラグ
    this._isTransitioning = false;

    // 拍インジケーターを音声時刻と同期描画するための requestAnimationFrame ID
    this._rafId = null;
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
    this._renderBpmInput();
    this._renderPlayButton();
    this._renderVolume(Math.round(this.engine.getVolume() * 100));
    this._renderStatusBar();

    // 停止中は拍インジケーターを消灯状態（小節: 1）で表示する
    this.updateBeatIndicator(
      this.engine.isPlaying ? this.engine.currentBeat : null,
      this.engine.currentBar,
    );
  }

  /**
   * 画面上の入力欄・ボタン・スライダー等のDOMイベントを登録する
   */
  bindEvents() {
    // 再生／停止ボタンのクリック
    if (this.playBtn) {
      this.playBtn.addEventListener('click', () => {
        this.onPlayToggle();
      });
    }

    // BPM直接入力欄のイベント登録（入力中の即時反映・確定時の範囲補正・Enter確定）
    if (this.bpmInput) {
      // 入力中：許容範囲内（20〜300）の数値なら再生中でも即座にテンポを反映する
      // ※入力途中（例: "140" を打つ途中の "1" や空文字）では入力欄の文字列を書き換えない
      this.bpmInput.addEventListener('input', () => {
        this._handleBpmTyping();
      });

      // 値確定・フォーカス離脱時：空文字や範囲外（20未満／300超）を正しい値へ補正する
      this.bpmInput.addEventListener('change', () => {
        this._commitBpmInput();
      });
      this.bpmInput.addEventListener('blur', () => {
        this._commitBpmInput();
      });

      // Enterキー押下で入力を確定し、フォーカスを外す
      this.bpmInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          this._commitBpmInput();
          this.bpmInput.blur();
        }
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

    // 再生中の場合は音声と描画ループを止め、拍インジケーターと小節数を初期状態へ戻す
    if (this.engine.isPlaying) {
      this.engine.stop();
      this._stopVisualSyncLoop();
      this.updateBeatIndicator(null, 1);
      this._renderPlayButton();
      this._renderStatusBar();
      return;
    }

    // 再生開始前に未確定のBPM入力があれば確定させてから開始する
    this._commitBpmInput();

    // 停止中の場合は AudioContext の起動を待ってから描画同期ループとUI表示を開始する
    this._isTransitioning = true;
    try {
      await this.engine.start();
    } finally {
      this._isTransitioning = false;
      this._renderPlayButton();
      this._renderStatusBar();

      if (this.engine.isPlaying) {
        this._startVisualSyncLoop();
      } else {
        this._stopVisualSyncLoop();
        this.updateBeatIndicator(null, 1);
      }
    }
  }

  /**
   * 拍インジケーターの点灯状態と小節カウンターの表示を更新する。
   * activeBeat に null を渡すと全拍を消灯状態にする（停止時用）。
   *
   * @param {number|null} activeBeat 現在点灯させる拍番号（1始まり）、消灯時は null
   * @param {number} bar 表示する小節番号（1始まり）
   */
  updateBeatIndicator(activeBeat, bar) {
    for (const box of this.beatBoxEls) {
      const beatNumber = Number(box.dataset.beat);
      // アクセント拍には is-accent を付与し、点灯時に赤色（--cn95-accent-beat）で区別する
      const isAccent = this.engine.isAccentBeat(beatNumber);
      const isActive = activeBeat !== null && beatNumber === activeBeat;

      box.classList.toggle('is-accent', isAccent);
      box.classList.toggle('is-active', isActive);
    }

    if (this.barCounterEl) {
      this.barCounterEl.textContent = `小節: ${bar}`;
    }
  }

  /**
   * 音声の発音時刻に合わせて拍インジケーターを更新する描画ループを開始する
   */
  _startVisualSyncLoop() {
    this._stopVisualSyncLoop();
    this._rafId = window.requestAnimationFrame(() => {
      this._onAnimationFrame();
    });
  }

  /**
   * 拍インジケーター同期用の描画ループを停止する
   */
  _stopVisualSyncLoop() {
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /**
   * 毎描画フレームで呼ばれ、発音時刻（AudioContext.currentTime）に達した拍があれば
   * 最新の拍・小節番号を画面のインジケーターへ反映する
   */
  _onAnimationFrame() {
    if (!this.engine.isPlaying) {
      this._rafId = null;
      return;
    }

    // 発音時刻に到達した拍イベントを取り出し、複数溜まっていた場合は最新の拍を表示する
    const dueBeats = this.engine.consumeDueBeats();
    if (dueBeats.length > 0) {
      const latest = dueBeats[dueBeats.length - 1];
      this.updateBeatIndicator(latest.beat, latest.bar);
    }

    // 次の描画フレームを予約する
    this._rafId = window.requestAnimationFrame(() => {
      this._onAnimationFrame();
    });
  }

  /**
   * BPM入力中の処理。
   * 入力途中の文字を邪魔せず、許容範囲（20〜300）に収まる有効な数値のときだけ
   * エンジンとステータスバーへリアルタイムに反映する。
   */
  _handleBpmTyping() {
    if (!this.bpmInput) {
      return;
    }

    const rawText = this.bpmInput.value.trim();
    if (rawText === '') {
      return;
    }

    const num = Number(rawText);
    if (!Number.isFinite(num)) {
      return;
    }

    // 許容範囲内の数値であれば、再生中でも次の拍から新テンポで鳴るよう即時反映する
    if (num >= MIN_BPM && num <= MAX_BPM) {
      this.engine.setBpm(num);
      this._renderStatusBar();
    }
  }

  /**
   * BPM入力を確定する（change / blur / Enter / 再生開始時に呼ばれる）。
   * 空文字や不正値なら直前の有効BPMへ戻し、範囲外なら 20〜300 に丸めて表示を揃える。
   */
  _commitBpmInput() {
    if (!this.bpmInput) {
      return;
    }

    const rawText = this.bpmInput.value.trim();
    const clamped = rawText === '' ? null : clampBpm(rawText);

    if (clamped !== null) {
      // 有効な数値（または範囲外を丸めた数値）をエンジンへ反映する
      this.engine.setBpm(clamped);
    }

    // 確定後のBPMを入力欄とステータスバーの双方へ書き戻して表示を一致させる
    this._renderBpmInput();
    this._renderStatusBar();
  }

  /**
   * エンジンの現在BPMをBPM入力欄へ反映する
   */
  _renderBpmInput() {
    if (this.bpmInput) {
      this.bpmInput.value = String(this.engine.getBpm());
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
   * ウィンドウ最下部ステータスバーの再生状態（「再生中」／「停止中」）とBPM表示を更新する
   */
  _renderStatusBar() {
    if (this.statusPlaybackEl) {
      this.statusPlaybackEl.textContent = this.engine.isPlaying ? '再生中' : '停止中';
    }
    if (this.statusBpmEl) {
      this.statusBpmEl.textContent = `${this.engine.getBpm()} BPM`;
    }
  }

  /**
   * 初期化時にBPM入力欄の値を読み取る（未設定・不正値なら DEFAULT_BPM=120）
   * @returns {number}
   */
  _readInitialBpm() {
    if (!this.bpmInput) {
      return DEFAULT_BPM;
    }
    return clampBpm(this.bpmInput.value) ?? DEFAULT_BPM;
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
