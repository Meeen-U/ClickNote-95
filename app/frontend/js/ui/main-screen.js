/**
 * ClickNote 95 メイン画面コントローラ
 *
 * 【仕組み・責務】
 * メイン画面上の操作要素（BPM直接入力・スライダー・−／＋ボタン、タップテンポボタン、
 * 拍インジケーター、小節カウンター、再生／停止ボタン、クリック音量スライダー、
 * ステータスバー、キーボードショートカット）のイベントを受け取り、
 * MetronomeEngine / TapTempoEstimator の操作と画面表示の更新を仲介する。
 *
 * 1. BPM変更の一元管理:
 *    `setBpm(bpm)` を単一の更新口とし、音声エンジン（MetronomeEngine）・
 *    直接入力欄（#bpm-input）・スライダー（#bpm-slider）・ステータスバー（#status-bpm）
 *    の4箇所を常に一致させる。再生中に変更された場合も次の拍から新テンポが反映される。
 *
 * 2. 直接入力の「入力中」と「確定」の分離:
 *    数字入力欄（#bpm-input）では "140" を打つ途中の "1" や空文字を途中で書き換えると
 *    入力が妨害されるため、入力中（input）は有効範囲（20〜300）のときだけエンジン側へ
 *    即時反映し、範囲外補正や表示書き戻しは確定時（change / blur / Enter / 再生開始）に行う。
 *
 * 3. キーボードショートカットの誤発火防止ルール:
 *    - メイン画面パネル（#panel-main）が表示されているときのみ有効（他タブ表示中は無効）。
 *    - 修飾キー（Ctrl / Cmd / Alt）押下時はブラウザ標準ショートカットを優先して無視する。
 *    - テキスト入力欄・セレクトボックス等にフォーカスがあるときは無効化する。
 *    - クリック音量やスウィングなど BPM 以外の range スライダー操作時は、上下キーを
 *      ブラウザ標準のスライダー増減に譲る（BPM変更で横取りしない）。
 *    - 対象ショートカット発動時は `event.preventDefault()` を呼び、ボタンフォーカス時の
 *      二重発火やページスクロールを防止する。
 *
 * 4. 拍子・アクセント・細分・スウィングの連動:
 *    - 拍子変更時はエンジンの拍数・初期アクセント（6/8は1,4拍目、他は1拍目）と
 *      細分の正規化（6/8・7/8で4分不可→8分へ自動切替）を反映したうえで、
 *      拍インジケーターとアクセントチェックボックスを新しい拍数で動的に再生成する。
 *    - 細分変更時は `isSwingApplicable` に応じてスウィングスライダーの有効／無効を切り替える。
 */

import {
  DEFAULT_BPM,
  DEFAULT_TIME_SIGNATURE,
  MAX_BPM,
  MIN_BPM,
  MetronomeEngine,
  clampBpm,
  clampSwing,
  isSubdivisionAllowed,
  isSwingApplicable,
} from '../audio/metronome-engine.js';
import { TapTempoEstimator } from '../audio/tap-tempo.js';

// BPM −／＋ ボタンおよび上下キー（ArrowUp / ArrowDown）1回あたりの増減幅
const BPM_STEP = 1;

// クリック音量（%）の初期値と許容範囲
const DEFAULT_VOLUME_PERCENT = 80;
const MIN_VOLUME_PERCENT = 0;
const MAX_VOLUME_PERCENT = 100;

export class MainScreen {
  constructor() {
    // --- パネル要素（他タブ表示中のショートカット抑止判定にも使用） ---
    this.panelMainEl = document.getElementById('panel-main');

    // --- BPM・演奏操作要素 ---
    this.bpmInput = document.getElementById('bpm-input');
    this.bpmMinusBtn = document.getElementById('btn-bpm-minus');
    this.bpmPlusBtn = document.getElementById('btn-bpm-plus');
    this.bpmSlider = document.getElementById('bpm-slider');
    this.tapTempoBtn = document.getElementById('btn-tap-tempo');
    this.beatIndicatorsEl = document.getElementById('beat-indicators');
    this.beatBoxEls = this.beatIndicatorsEl
      ? Array.from(this.beatIndicatorsEl.querySelectorAll('.cn95-beat-box'))
      : [];
    this.barCounterEl = document.getElementById('bar-counter');
    this.playBtn = document.getElementById('btn-play-toggle');
    this.playIconEl = document.getElementById('play-toggle-icon');
    this.playLabelEl = document.getElementById('play-toggle-label');
    this.clickVolumeInput = document.getElementById('click-volume');
    this.clickVolumeValueEl = document.getElementById('click-volume-value');

    // --- ステータスバー要素 ---
    this.statusPlaybackEl = document.getElementById('status-playback');
    this.statusBpmEl = document.getElementById('status-bpm');

    // --- リズム設定要素（拍子・アクセント・細分・スウィング） ---
    this.timeSigSelect = document.getElementById('select-time-sig');
    this.accentCheckboxesEl = document.getElementById('accent-checkboxes');
    this.subdivisionRadios = Array.from(document.querySelectorAll('input[name="subdivision"]'));
    this.swingSlider = document.getElementById('swing-slider');
    this.swingValueEl = document.getElementById('swing-value');

    // --- エンジン・推定器インスタンス ---
    // HTML側の初期BPM・初期拍子・初期音量（%）を読み取り、音声エンジンを初期化する
    const initialBpm = this._readInitialBpm();
    const initialTimeSig = this._readInitialTimeSignature();
    const initialVolumePercent = this._readVolumePercent();
    this.engine = new MetronomeEngine({
      bpm: initialBpm,
      timeSignature: initialTimeSig,
      volume: initialVolumePercent / 100,
    });
    // タップテンポ推定器（直近間隔の移動平均からBPMを算出・3.5秒以上空くと自動リセット）
    this.tapTempo = new TapTempoEstimator();

    // --- 内部制御フラグ・描画同期状態 ---
    // AudioContext.resume() の非同期処理中にボタン連打で状態が競合するのを防ぐフラグ
    this._isTransitioning = false;
    // 拍インジケーターを音声時刻と同期描画するための requestAnimationFrame ID
    this._rafId = null;
  }

  // --- 初期化・イベント登録 ---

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
    this._syncBpmDisplays();
    this._syncRhythmControls();
    this._renderPlayButton();
    this._renderVolume(Math.round(this.engine.getVolume() * 100));

    // 停止中は拍インジケーターを消灯状態（小節: 1）で表示する
    this.updateBeatIndicator(
      this.engine.isPlaying ? this.engine.currentBeat : null,
      this.engine.currentBar,
    );
  }

  /**
   * 画面上の入力欄・ボタン・スライダー・ショートカット等のDOMイベントを登録する
   */
  bindEvents() {
    this._bindTransportEvents();
    this._bindBpmControlEvents();
    this._bindRhythmSettingEvents();
    this._bindVolumeEvents();
    this._bindShortcutEvents();
  }

  /**
   * 再生／停止・タップテンポボタンのクリックイベントを登録する
   */
  _bindTransportEvents() {
    if (this.playBtn) {
      this.playBtn.addEventListener('click', () => {
        this.onPlayToggle();
      });
    }

    if (this.tapTempoBtn) {
      this.tapTempoBtn.addEventListener('click', () => {
        this.onTapTempo();
      });
    }
  }

  /**
   * BPM調整UI（−／＋ボタン・スライダー・直接入力欄）のイベントを登録する
   */
  _bindBpmControlEvents() {
    // −／＋ボタン（BPM_STEP=1 単位で増減）
    if (this.bpmMinusBtn) {
      this.bpmMinusBtn.addEventListener('click', () => {
        this.setBpm(this.engine.getBpm() - BPM_STEP);
      });
    }
    if (this.bpmPlusBtn) {
      this.bpmPlusBtn.addEventListener('click', () => {
        this.setBpm(this.engine.getBpm() + BPM_STEP);
      });
    }

    // BPMスライダー（ドラッグ中の input イベントでリアルタイム反映）
    if (this.bpmSlider) {
      this.bpmSlider.addEventListener('input', () => {
        this.setBpm(this.bpmSlider.value);
      });
    }

    // BPM直接入力欄（入力中の即時反映・確定時の範囲補正・Enter確定）
    if (this.bpmInput) {
      // 入力途中の文字（"1" や空文字）は書き換えず、有効範囲内のときだけ即時反映する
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
  }

  /**
   * 拍子・アクセント・細分・スウィング設定UIのイベントを登録する
   */
  _bindRhythmSettingEvents() {
    // 拍子セレクトの変更
    if (this.timeSigSelect) {
      this.timeSigSelect.addEventListener('change', () => {
        this.onTimeSignatureChange(this.timeSigSelect.value);
      });
    }

    // アクセント位置チェックボックスの変更（動的再生成されるため親要素でイベント委譲する）
    if (this.accentCheckboxesEl) {
      this.accentCheckboxesEl.addEventListener('change', (event) => {
        const target = event.target;
        if (
          target &&
          target.tagName === 'INPUT' &&
          target.type === 'checkbox' &&
          target.dataset.beat
        ) {
          this.onAccentToggle(Number(target.dataset.beat), target.checked);
        }
      });
    }

    // 細分ラジオボタンの変更
    for (const radio of this.subdivisionRadios) {
      radio.addEventListener('change', () => {
        if (radio.checked) {
          this.onSubdivisionChange(radio.value);
        }
      });
    }

    // スウィングスライダーのドラッグ・変更（input イベントでリアルタイム反映）
    if (this.swingSlider) {
      this.swingSlider.addEventListener('input', () => {
        this.onSwingChange(this.swingSlider.value);
      });
    }
  }

  /**
   * クリック音量スライダーのイベントを登録する
   */
  _bindVolumeEvents() {
    if (this.clickVolumeInput) {
      this.clickVolumeInput.addEventListener('input', () => {
        const percent = this._readVolumePercent();
        this.engine.setVolume(percent / 100);
        this._renderVolume(percent);
      });
    }
  }

  /**
   * 画面全体のキーボードショートカットイベントを登録する
   */
  _bindShortcutEvents() {
    document.addEventListener('keydown', (event) => {
      this._handleKeyDown(event);
    });
  }

  // --- 再生制御・拍インジケーター同期 ---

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

  // --- BPM変更・タップテンポ ---

  /**
   * BPMを更新し、エンジンおよびBPM関連のすべてのUI（入力欄・スライダー・ステータスバー）を同期する。
   * 再生中でも次の拍から新しいテンポで発音される。
   *
   * @param {number|string} bpm 設定したいBPM値（20〜300にクランプされる）
   * @returns {number|null} 反映されたBPM値（不正値の場合は null）
   */
  setBpm(bpm) {
    const clamped = clampBpm(bpm);
    if (clamped === null) {
      return null;
    }

    this.engine.setBpm(clamped);
    this._syncBpmDisplays();
    return clamped;
  }

  /**
   * タップテンポ操作時のハンドラ。
   * 2回目以降のタップで推定された BPM（20〜300）をエンジンとUIへ反映する。
   */
  onTapTempo() {
    const estimatedBpm = this.tapTempo.tap();
    if (estimatedBpm !== null) {
      this.setBpm(estimatedBpm);
    }
  }

  /**
   * BPM入力中の処理。
   * 入力途中の文字を邪魔せず、許容範囲（20〜300）に収まる有効な数値のときだけ
   * エンジン・スライダー・ステータスバーへリアルタイムに反映する。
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
      this._renderBpmSlider();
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

    // 確定後のBPMを入力欄・スライダー・ステータスバーのすべてへ書き戻して表示を一致させる
    this._syncBpmDisplays();
  }

  // --- キーボードショートカット ---

  /**
   * 画面全体のキーボードショートカットを処理する。
   * - Space: 再生／停止
   * - ArrowUp: BPM +1
   * - ArrowDown: BPM -1
   * - t / T: タップテンポ
   *
   * @param {KeyboardEvent} event
   */
  _handleKeyDown(event) {
    // メイン画面以外のタブ（「練習メニュー」「記録」）表示中はメイン画面用の操作を発火させない
    if (!this._isMainPanelVisible()) {
      return;
    }

    // 修飾キー（Ctrl / Cmd / Alt）が押されているときはブラウザ等のショートカットを優先して無視する
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    // テキスト入力欄やセレクトボックス等にフォーカスがあるときはショートカットを無効にする
    if (this._isTextInputElement(event.target)) {
      return;
    }

    if (event.code === 'Space') {
      // ボタンフォーカス時の二重発火・ページスクロール・長押し連打を防止する
      event.preventDefault();
      if (!event.repeat) {
        this.onPlayToggle();
      }
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      // クリック音量スライダー（#click-volume）など BPM 以外の range スライダー操作時は、
      // 上下キーをブラウザ標準のスライダー増減に譲り、BPM変更で横取りしない
      if (this._isOtherRangeSlider(event.target)) {
        return;
      }

      // #bpm-slider フォーカス時は標準の range 増減と二重適用されないよう preventDefault する
      event.preventDefault();
      const delta = event.key === 'ArrowUp' ? BPM_STEP : -BPM_STEP;
      this.setBpm(this.engine.getBpm() + delta);
      return;
    }

    if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      if (!event.repeat) {
        this.onTapTempo();
      }
    }
  }

  /**
   * メイン画面パネル（#panel-main）が現在表示中かどうかを判定する。
   * shell.js のタブ切り替えにより非表示のパネルには `hidden` 属性が付与されるため、
   * 他タブでの作業中に意図せずメトロノームが再生・テンポ変更されるのを防ぐ。
   *
   * @returns {boolean}
   */
  _isMainPanelVisible() {
    // テスト環境等で #panel-main が存在しない場合は表示扱いとする
    return !this.panelMainEl || !this.panelMainEl.hidden;
  }

  /**
   * 対象要素がテキスト入力欄・セレクトボックス・編集可能要素かどうかを判定する。
   * （input[type="range" | "button" | "checkbox" | "radio"] はショートカット有効とする）
   *
   * @param {EventTarget|null} target
   * @returns {boolean}
   */
  _isTextInputElement(target) {
    if (!target || typeof target.tagName !== 'string') {
      return false;
    }
    if (target.isContentEditable) {
      return true;
    }

    const tagName = target.tagName.toUpperCase();
    if (tagName === 'TEXTAREA' || tagName === 'SELECT') {
      return true;
    }

    if (tagName === 'INPUT') {
      const inputType = String(target.type || 'text').toLowerCase();
      return (
        inputType !== 'range' &&
        inputType !== 'button' &&
        inputType !== 'checkbox' &&
        inputType !== 'radio'
      );
    }

    return false;
  }

  /**
   * 対象要素が #bpm-slider 以外の range スライダー（例: #click-volume）かどうかを判定する。
   * 音量スライダー等をキーボードの上下キーで調整しているときに、誤ってBPMが変わるのを防ぐ。
   *
   * @param {EventTarget|null} target
   * @returns {boolean}
   */
  _isOtherRangeSlider(target) {
    if (!target || typeof target.tagName !== 'string') {
      return false;
    }
    const isRangeInput =
      target.tagName.toUpperCase() === 'INPUT' &&
      String(target.type || '').toLowerCase() === 'range';
    return isRangeInput && target !== this.bpmSlider;
  }

  // --- 画面描画・値読み取りヘルパー ---

  /**
   * BPM関連のUI表示（直接入力欄・スライダー・ステータスバー）をエンジンの現在値に同期する
   */
  _syncBpmDisplays() {
    this._renderBpmInput();
    this._renderBpmSlider();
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
   * エンジンの現在BPMをBPMスライダーへ反映する
   */
  _renderBpmSlider() {
    if (this.bpmSlider) {
      this.bpmSlider.value = String(this.engine.getBpm());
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

  // --- 拍子・アクセント・細分・スウィング ---

  /**
   * 拍子変更時のハンドラ。
   * エンジンへ新しい拍子を反映（初期アクセント再設定・6/8や7/8の4分→8分自動正規化）し、
   * 拍インジケーター・アクセントチェックボックス・細分・スウィングUIをすべて連動更新する。
   *
   * @param {string} timeSig 拍子文字列（例: '4/4', '6/8'）
   */
  onTimeSignatureChange(timeSig) {
    this.engine.setTimeSignature(timeSig);
    this._syncRhythmControls();
    this.updateBeatIndicator(
      this.engine.isPlaying ? this.engine.currentBeat : null,
      this.engine.currentBar,
    );
  }

  /**
   * アクセント位置チェックボックスの ON/OFF 変更時のハンドラ。
   * エンジン側のアクセント設定を更新し、左カラムの拍インジケーター色分けも即座に反映する。
   *
   * @param {number} beat 拍番号（1始まり）
   * @param {boolean} enabled アクセント有効なら true
   */
  onAccentToggle(beat, enabled) {
    this.engine.setBeatAccent(beat, enabled);
    this.updateBeatIndicator(
      this.engine.isPlaying ? this.engine.currentBeat : null,
      this.engine.currentBar,
    );
  }

  /**
   * 細分ラジオボタン変更時のハンドラ。
   * エンジンへ細分を設定し、2分割系の細分（4分拍子の8分・16分、8分拍子の16分）かどうかに応じて
   * スウィングスライダーの有効状態を更新する。
   *
   * @param {string} subdivision 'quarter' | 'eighth' | 'sixteenth' | 'triplet'
   */
  onSubdivisionChange(subdivision) {
    this.engine.setSubdivision(subdivision);
    this._renderSubdivisionRadios();
    this._renderSwingControl();
  }

  /**
   * スウィングスライダー変更時のハンドラ。
   * 0〜100 にクランプしてエンジンへ反映し、横のパーセント表示をリアルタイム更新する。
   *
   * @param {number|string} swingPercent スウィング率（0〜100）
   */
  onSwingChange(swingPercent) {
    const clamped = clampSwing(swingPercent);
    if (clamped === null) {
      return;
    }
    this.engine.setSwing(clamped);
    this._renderSwingControl();
  }

  /**
   * リズム設定UI全体（拍子・拍インジケーター・アクセント・細分・スウィング）をエンジン状態に同期する
   */
  _syncRhythmControls() {
    this._renderTimeSignatureSelect();
    this._renderBeatIndicators();
    this._renderAccentCheckboxes();
    this._renderSubdivisionRadios();
    this._renderSwingControl();
  }

  /**
   * 拍子セレクトの選択状態をエンジンの現在値に同期する
   */
  _renderTimeSignatureSelect() {
    if (this.timeSigSelect) {
      this.timeSigSelect.value = this.engine.getTimeSignature();
    }
  }

  /**
   * 現在の拍数（2〜7拍）に合わせて左カラムの拍インジケーター（.cn95-beat-box）を再生成する
   */
  _renderBeatIndicators() {
    if (!this.beatIndicatorsEl) {
      return;
    }

    const beatsPerBar = this.engine.getBeatsPerBar();
    this.beatIndicatorsEl.innerHTML = '';

    const boxes = [];
    for (let beat = 1; beat <= beatsPerBar; beat += 1) {
      const box = document.createElement('span');
      box.className = 'cn95-beat-box';
      box.dataset.beat = String(beat);
      box.textContent = String(beat);
      this.beatIndicatorsEl.appendChild(box);
      boxes.push(box);
    }
    this.beatBoxEls = boxes;
  }

  /**
   * 現在の拍数（1〜N）とアクセント設定に合わせてアクセントチェックボックスを動的生成する
   */
  _renderAccentCheckboxes() {
    if (!this.accentCheckboxesEl) {
      return;
    }

    const beatsPerBar = this.engine.getBeatsPerBar();
    this.accentCheckboxesEl.innerHTML = '';

    for (let beat = 1; beat <= beatsPerBar; beat += 1) {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.beat = String(beat);
      checkbox.checked = this.engine.isAccentBeat(beat);

      label.appendChild(checkbox);
      label.appendChild(document.createTextNode(` ${beat}`));
      this.accentCheckboxesEl.appendChild(label);
    }
  }

  /**
   * 細分ラジオボタンの選択状態と、拍子に応じた選択可否（6/8・7/8での4分無効化）を同期する
   */
  _renderSubdivisionRadios() {
    const timeSig = this.engine.getTimeSignature();
    const currentSubdivision = this.engine.getSubdivision();

    for (const radio of this.subdivisionRadios) {
      const allowed = isSubdivisionAllowed(timeSig, radio.value);
      radio.disabled = !allowed;
      radio.checked = radio.value === currentSubdivision;

      const label = radio.closest('label');
      if (label) {
        label.classList.toggle('is-disabled', !allowed);
        label.title = allowed ? '' : '6/8・7/8拍子では4分音符は選択できません';
      }
    }
  }

  /**
   * スウィングスライダーの有効／無効・値・パーセント表示をエンジン状態に同期する
   */
  _renderSwingControl() {
    const timeSig = this.engine.getTimeSignature();
    const subdivision = this.engine.getSubdivision();
    const applicable = isSwingApplicable(timeSig, subdivision);
    const swingPercent = this.engine.getSwing();

    if (this.swingSlider) {
      this.swingSlider.disabled = !applicable;
      this.swingSlider.value = String(swingPercent);
      const disabledReason = this.engine.getBeatUnit() === 8
        ? '6/8・7/8拍子では16分選択時に有効'
        : '8分・16分選択時に有効';
      this.swingSlider.title = applicable
        ? `スウィング: ${swingPercent}%`
        : disabledReason;
    }
    if (this.swingValueEl) {
      this.swingValueEl.textContent = `${swingPercent}%`;
      this.swingValueEl.classList.toggle('is-disabled', !applicable);
    }
  }

  /**
   * 初期化時に拍子セレクトの値を読み取る（未設定なら DEFAULT_TIME_SIGNATURE='4/4'）
   * @returns {string}
   */
  _readInitialTimeSignature() {
    if (!this.timeSigSelect || !this.timeSigSelect.value) {
      return DEFAULT_TIME_SIGNATURE;
    }
    return this.timeSigSelect.value;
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
      return DEFAULT_VOLUME_PERCENT;
    }
    const raw = Number(this.clickVolumeInput.value);
    if (!Number.isFinite(raw)) {
      return DEFAULT_VOLUME_PERCENT;
    }
    return Math.min(MAX_VOLUME_PERCENT, Math.max(MIN_VOLUME_PERCENT, Math.round(raw)));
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
