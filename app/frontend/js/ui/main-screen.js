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
 *
 * 5. テンポトレーナー（段階的昇速・完走自動停止）と再生中ロック（方式B）:
 *    - トレーナー設定の数値入力欄（開始BPM・終了BPM・上げ幅・間隔）も入力途中は書き換えず、
 *      確定時（change / blur / Enter / 単位切替時 / 再生開始時）に正規化して昇速制約（開始 < 終了）を保つ。
 *    - 再生中はトレーナー設定変更をロックし、さらにトレーナーONで再生中は手動BPM操作・ショートカットも
 *      ロックして段階昇速との競合を防ぐ。
 *    - 毎アニメーションフレームで小節頭昇速によるBPM変化・残り小節／残り秒カウントダウン・
 *      完走自動停止（終了BPM維持＆ロック解除）をリアルタイムに画面へ同期する。
 *
 * 6. 消音小節（鳴らす小節→無音小節サイクル）と2箇所の状態同期・無音中インジケーター消灯:
 *    - 方式Bに従い、再生中は小節数の数値入力欄（#mute-sound-bars / #mute-silent-bars）のみロックし、
 *      ON/OFF チェックボックス（#mute-bars-enabled）は再生中も動的切り替え可能とする（次小節頭から開始）。
 *    - 無音小節中（isCurrentBarMuted() === true）は視覚ガイドによるカンニングを防ぎ体内リズム練習になるよう
 *      拍インジケーターを全拍消灯しつつ、小節カウンターは進行させ続ける。
 *    - グループ内状態バッジ（#mute-bars-state）と最下部ステータスバー（#status-mute）の2箇所を常に同期更新する。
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
import { DRUM_PATTERNS } from '../audio/drum-patterns.js';
import { TapTempoEstimator } from '../audio/tap-tempo.js';
import {
  DEFAULT_SILENT_BARS,
  DEFAULT_SOUND_BARS,
  MAX_SILENT_BARS,
  MAX_SOUND_BARS,
  MIN_SILENT_BARS,
  MIN_SOUND_BARS,
} from '../audio/mute-bars.js';
import {
  DEFAULT_TRAINER_END_BPM,
  DEFAULT_TRAINER_INTERVAL_BARS,
  DEFAULT_TRAINER_INTERVAL_SECONDS,
  DEFAULT_TRAINER_INTERVAL_UNIT,
  DEFAULT_TRAINER_START_BPM,
  DEFAULT_TRAINER_STEP_BPM,
  MAX_TRAINER_INTERVAL_BARS,
  MAX_TRAINER_INTERVAL_SECONDS,
  MIN_TRAINER_INTERVAL_BARS,
  MIN_TRAINER_INTERVAL_SECONDS,
  TRAINER_INTERVAL_UNITS,
} from '../audio/tempo-trainer.js';

// BPM −／＋ ボタンおよび上下キー（ArrowUp / ArrowDown）1回あたりの増減幅
const BPM_STEP = 1;

// クリック音量（%）の初期値と許容範囲
const DEFAULT_VOLUME_PERCENT = 80;
const MIN_VOLUME_PERCENT = 0;
const MAX_VOLUME_PERCENT = 100;

// テンポトレーナーON再生中に手動BPM操作をロックする際のツールチップ説明文
const TRAINER_BPM_LOCK_REASON = 'テンポトレーナー再生中は手動BPM変更できません';

export class MainScreen {
  constructor({
    onPlaybackStart = null,
    onPlaybackStop = null,
    onVolumeChange = null,
    onDrumVolumeChange = null,
  } = {}) {
    // --- 外部連携コールバック（練習時間トラッカー・設定ダイアログ等） ---
    this.onPlaybackStart = typeof onPlaybackStart === 'function' ? onPlaybackStart : null;
    this.onPlaybackStop = typeof onPlaybackStop === 'function' ? onPlaybackStop : null;
    this.onVolumeChange = typeof onVolumeChange === 'function' ? onVolumeChange : null;
    this.onDrumVolumeChange = typeof onDrumVolumeChange === 'function' ? onDrumVolumeChange : null;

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
    this.statusMuteEl = document.getElementById('status-mute');

    // --- リズム設定要素（拍子・アクセント・細分・スウィング） ---
    this.timeSigSelect = document.getElementById('select-time-sig');
    this.accentCheckboxesEl = document.getElementById('accent-checkboxes');
    this.subdivisionRadios = Array.from(document.querySelectorAll('input[name="subdivision"]'));
    this.swingSlider = document.getElementById('swing-slider');
    this.swingValueEl = document.getElementById('swing-value');

    // --- テンポトレーナー要素 ---
    this.trainerEnabledCheckbox = document.getElementById('trainer-enabled');
    this.trainerStateEl = document.getElementById('trainer-state');
    this.trainerIntervalUnitRadios = Array.from(
      document.querySelectorAll('input[name="trainer-interval-unit"]')
    );
    this.trainerStartBpmInput = document.getElementById('trainer-start-bpm');
    this.trainerEndBpmInput = document.getElementById('trainer-end-bpm');
    this.trainerStepBpmInput = document.getElementById('trainer-step-bpm');
    this.trainerIntervalLabelEl = document.getElementById('trainer-interval-label');
    this.trainerIntervalInput = document.getElementById('trainer-interval');

    // --- 消音小節要素 ---
    this.muteBarsEnabledCheckbox = document.getElementById('mute-bars-enabled');
    this.muteBarsStateEl = document.getElementById('mute-bars-state');
    this.muteSoundBarsInput = document.getElementById('mute-sound-bars');
    this.muteSilentBarsInput = document.getElementById('mute-silent-bars');

    // --- ドラム要素 ---
    this.drumEnabledCheckbox = document.getElementById('drum-enabled');
    this.drumClickOverlayCheckbox = document.getElementById('drum-click-overlay');
    this.drumPatternSelect = document.getElementById('drum-pattern');
    this.drumFillIntervalSelect = document.getElementById('drum-fill-interval');
    this.drumHumanizeSlider = document.getElementById('drum-humanize');
    this.drumHumanizeValueEl = document.getElementById('drum-humanize-value');
    this.drumVolumeInput = document.getElementById('drum-volume');
    this.drumVolumeValueEl = document.getElementById('drum-volume-value');

    // --- エンジン・推定器インスタンス ---
    // HTML側の初期BPM・初期拍子・初期音量（%）・トレーナー初期設定・消音小節初期設定・ドラム初期設定を読み取り、音声エンジンを初期化する
    const initialBpm = this._readInitialBpm();
    const initialTimeSig = this._readInitialTimeSignature();
    const initialVolumePercent = this._readVolumePercent();
    const initialTrainerConfig = this._readInitialTrainerConfig();
    const initialMuteBarsConfig = this._readInitialMuteBarsConfig();
    const initialDrumConfig = this._readInitialDrumConfig();
    this.engine = new MetronomeEngine({
      bpm: initialTrainerConfig.enabled ? initialTrainerConfig.startBpm : initialBpm,
      timeSignature: initialTimeSig,
      volume: initialVolumePercent / 100,
      tempoTrainer: initialTrainerConfig,
      muteBars: initialMuteBarsConfig,
      drum: initialDrumConfig,
    });
    // タップテンポ推定器（直近間隔の移動平均からBPMを算出・3.5秒以上空くと自動リセット）
    this.tapTempo = new TapTempoEstimator();

    // --- 内部制御フラグ・描画同期状態 ---
    // AudioContext.resume() の非同期処理中にボタン連打で状態が競合するのを防ぐフラグ
    this._isTransitioning = false;
    // 拍インジケーターを音声時刻と同期描画するための requestAnimationFrame ID
    this._rafId = null;
    // アニメーションフレームでの不要なDOM書き換えを抑止するための前回値キャッシュ
    this._lastRenderedBpm = null;
    this._lastPlaybackStatusText = '';
    this._lastTrainerStatusKey = '';
    this._lastMuteStatusKey = '';
    // カウントイン完了後に本演奏（1小節目1拍目）へ到達したかどうか（練習時間計測の起点判定用）
    this._hasMainPlaybackStarted = false;
  }

  // --- 初期化・イベント登録 ---

  /**
   * 初期表示の同期とイベント登録を行う
   */
  init() {
    this._populateDrumPatternOptions();
    this.render();
    this.bindEvents();
  }

  /**
   * エンジンの現在状態を画面の各表示要素へ反映する
   */
  render() {
    this._syncBpmDisplays();
    this._syncRhythmControls();
    this._syncTrainerControls();
    this._syncMuteBarsControls();
    this._syncDrumControls();
    this._syncPlaybackLocks();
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
    this._bindTrainerEvents();
    this._bindMuteBarsEvents();
    this._bindDrumEvents();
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
   * テンポトレーナー設定UI（ON/OFF・単位ラジオ・4つの数値入力欄）のイベントを登録する
   */
  _bindTrainerEvents() {
    // ON/OFF チェックボックスの切り替え（停止中のみ有効）
    if (this.trainerEnabledCheckbox) {
      this.trainerEnabledCheckbox.addEventListener('change', () => {
        if (this.engine.isPlaying) {
          this.trainerEnabledCheckbox.checked = this.engine.isTempoTrainerEnabled();
          return;
        }

        const nextEnabled = this.trainerEnabledCheckbox.checked;
        this.engine.setTempoTrainerEnabled(nextEnabled);

        // OFF → ON 切り替え時はメインBPM表示も開始BPMに揃え、開始テンポが一目で分かるようにする
        if (nextEnabled) {
          const trainerCfg = this.engine.getTempoTrainerConfig();
          this.setBpm(trainerCfg.startBpm);
        }

        this._syncTrainerControls();
        this._syncPlaybackLocks();
      });
    }

    // 昇速間隔の単位ラジオボタン（小節 ⇄ 秒）の切り替え
    for (const radio of this.trainerIntervalUnitRadios) {
      radio.addEventListener('change', () => {
        if (!radio.checked) {
          return;
        }
        if (this.engine.isPlaying) {
          this._syncTrainerControls();
          return;
        }

        // 単位を切り替える前に、現在の間隔入力欄に未確定の値があれば切替前の単位側へ確定保存しておく
        this._commitTrainerIntervalInput();
        this.engine.configureTempoTrainer({ intervalUnit: radio.value });
        this._syncTrainerControls();
      });
    }

    // 4つの数値入力欄：入力途中は書き換えず、確定時（change / blur / Enter）に正規化して反映する
    this._bindDeferredNumberCommit(this.trainerStartBpmInput, () => {
      this._commitTrainerStartEndBpm('startBpm');
    });
    this._bindDeferredNumberCommit(this.trainerEndBpmInput, () => {
      this._commitTrainerStartEndBpm('endBpm');
    });
    this._bindDeferredNumberCommit(this.trainerStepBpmInput, () => {
      this._commitTrainerStepBpm();
    });
    this._bindDeferredNumberCommit(this.trainerIntervalInput, () => {
      this._commitTrainerIntervalInput();
    });
  }

  /**
   * 消音小節設定UI（ON/OFF チェックボックス・鳴らす小節数・無音小節数）のイベントを登録する
   */
  _bindMuteBarsEvents() {
    // ON/OFF チェックボックス（方式Bに従い停止中・再生中とも動的切り替えを受け付ける）
    if (this.muteBarsEnabledCheckbox) {
      this.muteBarsEnabledCheckbox.addEventListener('change', () => {
        this.engine.setMuteBarsEnabled(this.muteBarsEnabledCheckbox.checked);
        this._renderMuteBarsStatus();

        // 再生中（特に無音小節の途中で ON → OFF に戻した際など）に次の拍を待たず即座に拍インジケーターを復帰させる
        if (this.engine.isPlaying) {
          this.updateBeatIndicator(this.engine.currentBeat, this.engine.currentBar);
        }
      });
    }

    // 鳴らす小節数・無音小節数の数値入力欄：入力途中は書き換えず確定時に正規化して反映する
    this._bindDeferredNumberCommit(this.muteSoundBarsInput, () => {
      this._commitMuteBarsInputs();
    });
    this._bindDeferredNumberCommit(this.muteSilentBarsInput, () => {
      this._commitMuteBarsInputs();
    });
  }

  /**
   * 数値入力欄に対して確定イベント（change / blur / Enterキー）を一括登録するヘルパー
   *
   * @param {HTMLInputElement|null} inputEl
   * @param {() => void} commitFn
   */
  _bindDeferredNumberCommit(inputEl, commitFn) {
    if (!inputEl) {
      return;
    }
    inputEl.addEventListener('change', () => {
      commitFn();
    });
    inputEl.addEventListener('blur', () => {
      commitFn();
    });
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        commitFn();
        inputEl.blur();
      }
    });
  }

  /**
   * クリック音量スライダーのイベントを登録する
   */
  _bindVolumeEvents() {
    if (this.clickVolumeInput) {
      this.clickVolumeInput.addEventListener('input', () => {
        this.setClickVolumePercent(this._readVolumePercent(), { notify: true });
      });
    }
  }

  /**
   * ドラム設定UI（ON/OFF・クリック重ね鳴らし・パターン・フィルイン・揺らぎ・音量）のイベントを登録する
   */
  _bindDrumEvents() {
    if (this.drumEnabledCheckbox) {
      this.drumEnabledCheckbox.addEventListener('change', () => {
        const prevTimeSig = this.engine.getTimeSignature();
        this.engine.setDrumEnabled(this.drumEnabledCheckbox.checked);
        if (this.engine.getTimeSignature() !== prevTimeSig) {
          this._syncRhythmControls();
          this.updateBeatIndicator(
            this.engine.isPlaying ? this.engine.currentBeat : null,
            this.engine.currentBar,
          );
        }
        this._syncDrumControls();
      });
    }

    if (this.drumClickOverlayCheckbox) {
      this.drumClickOverlayCheckbox.addEventListener('change', () => {
        this.engine.setDrumClickOverlay(this.drumClickOverlayCheckbox.checked);
        this._syncDrumControls();
      });
    }

    if (this.drumPatternSelect) {
      this.drumPatternSelect.addEventListener('change', () => {
        const prevTimeSig = this.engine.getTimeSignature();
        this.engine.setDrumPattern(this.drumPatternSelect.value);
        if (this.engine.getTimeSignature() !== prevTimeSig) {
          this._syncRhythmControls();
          this.updateBeatIndicator(
            this.engine.isPlaying ? this.engine.currentBeat : null,
            this.engine.currentBar,
          );
        }
        this._syncDrumControls();
      });
    }

    if (this.drumFillIntervalSelect) {
      this.drumFillIntervalSelect.addEventListener('change', () => {
        this.engine.setDrumFillInterval(Number(this.drumFillIntervalSelect.value));
        this._syncDrumControls();
      });
    }

    if (this.drumHumanizeSlider) {
      this.drumHumanizeSlider.addEventListener('input', () => {
        const nextHumanize = this.engine.setDrumHumanize(Number(this.drumHumanizeSlider.value));
        if (this.drumHumanizeValueEl) {
          this.drumHumanizeValueEl.textContent = `${nextHumanize}%`;
        }
      });
    }

    if (this.drumVolumeInput) {
      this.drumVolumeInput.addEventListener('input', () => {
        this.setDrumVolumePercent(this._readDrumVolumePercent(), { notify: true });
      });
    }
  }

  // --- 設定ダイアログ等との外部連携メソッド ---

  /**
   * 現在のクリック音量（0〜100 の整数％）を返す
   * @returns {number}
   */
  getClickVolumePercent() {
    return Math.round(this.engine.getVolume() * 100);
  }

  /**
   * クリック音量（0〜100 の整数％）を設定し、エンジンおよびメイン画面スライダー・表示を同期する。
   *
   * @param {number|string} percent
   * @param {{ notify?: boolean }} [options]
   * @returns {number} 反映後の音量（0〜100）
   */
  setClickVolumePercent(percent, { notify = false } = {}) {
    const num = Number(percent);
    if (!Number.isFinite(num)) {
      return this.getClickVolumePercent();
    }
    const clamped = Math.min(MAX_VOLUME_PERCENT, Math.max(MIN_VOLUME_PERCENT, Math.round(num)));
    this.engine.setVolume(clamped / 100);
    if (this.clickVolumeInput) {
      this.clickVolumeInput.value = String(clamped);
    }
    this._renderVolume(clamped);
    if (notify && this.onVolumeChange) {
      this.onVolumeChange(clamped);
    }
    return clamped;
  }

  /**
   * 現在のドラム音量（0〜100 の整数％）を返す
   * @returns {number}
   */
  getDrumVolumePercent() {
    return Math.round(this.engine.getDrumVolume() * 100);
  }

  /**
   * ドラム音量（0〜100 の整数％）を設定し、エンジンおよびメイン画面スライダー・表示を同期する。
   *
   * @param {number|string} percent
   * @param {{ notify?: boolean }} [options]
   * @returns {number} 反映後のドラム音量（0〜100）
   */
  setDrumVolumePercent(percent, { notify = false } = {}) {
    const num = Number(percent);
    if (!Number.isFinite(num)) {
      return this.getDrumVolumePercent();
    }
    const clamped = Math.min(MAX_VOLUME_PERCENT, Math.max(MIN_VOLUME_PERCENT, Math.round(num)));
    this.engine.setDrumVolume(clamped / 100);
    if (this.drumVolumeInput) {
      this.drumVolumeInput.value = String(clamped);
    }
    if (this.drumVolumeValueEl) {
      this.drumVolumeValueEl.textContent = `${clamped}%`;
    }
    if (notify && this.onDrumVolumeChange) {
      this.onDrumVolumeChange(clamped);
    }
    return clamped;
  }

  /**
   * 現在のクリック音種別（'electronic' | 'woodblock' | 'hihat'）を返す
   * @returns {string}
   */
  getClickSound() {
    return this.engine.getClickSound();
  }

  /**
   * クリック音種別を設定する
   * @param {string} type
   * @returns {string}
   */
  setClickSound(type) {
    return this.engine.setClickSound(type);
  }

  /**
   * 現在のカウントイン小節数（0 | 1 | 2 | 4）を返す
   * @returns {number}
   */
  getCountInBars() {
    return this.engine.getCountInBars();
  }

  /**
   * カウントイン小節数（0 | 1 | 2 | 4）を設定する
   * @param {number} bars
   * @returns {number}
   */
  setCountInBars(bars) {
    return this.engine.setCountInBars(bars);
  }

  /**
   * 設定ダイアログの「試し鳴らし」用に指定音色を1発鳴らす
   * @param {string} [type]
   * @returns {Promise<void>}
   */
  previewClickSound(type) {
    return this.engine.playPreviewClick(type);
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

    // 再生中の場合は音声と描画ループを止め、拍インジケーター・小節数・トレーナー／消音小節待機表示・操作ロックを戻す
    if (this.engine.isPlaying) {
      const shouldNotifyStop = this._hasMainPlaybackStarted;
      this._hasMainPlaybackStarted = false;

      this.engine.stop();
      this._stopVisualSyncLoop();
      this.updateBeatIndicator(null, 1);
      this._renderPlayButton();
      this._syncBpmDisplays();
      this._syncTrainerControls();
      this._syncMuteBarsControls();
      this._syncPlaybackLocks();
      if (shouldNotifyStop && this.onPlaybackStop) {
        this.onPlaybackStop({ reason: 'manual', completed: true });
      }
      return;
    }

    // 再生開始前に未確定のBPM入力・テンポトレーナー設定入力・消音小節設定入力があればすべて確定させてから開始する
    this._commitBpmInput();
    this._commitAllTrainerInputs();
    this._commitMuteBarsInputs();

    // 停止中の場合は AudioContext の起動を待ってから描画同期ループとUI表示を開始する
    this._hasMainPlaybackStarted = false;
    this._isTransitioning = true;
    try {
      await this.engine.start();
    } finally {
      this._isTransitioning = false;
      this._renderPlayButton();
      this._syncBpmDisplays();
      this._syncTrainerControls();
      this._syncMuteBarsControls();
      this._syncPlaybackLocks();

      if (this.engine.isPlaying) {
        if (this.engine.isInCountIn) {
          this.updateBeatIndicator(null, 0, {
            isCountIn: true,
            countInBar: this.engine.currentCountInBar ?? 1,
            countInTotalBars: this.engine.getCountInBars(),
          });
        }
        this._startVisualSyncLoop();
        // カウントインなしの場合は再生開始直後に本演奏計測を開始する。
        // カウントインありの場合は本演奏 1小節目 1拍目（isMainStartBeat）到達時に計測を開始する。
        if (this.engine.getCountInBars() === 0) {
          this._hasMainPlaybackStarted = true;
          if (this.onPlaybackStart) {
            this.onPlaybackStart({ sourceType: 'FREE' });
          }
        }
      } else {
        this._stopVisualSyncLoop();
        this.updateBeatIndicator(null, 1);
      }
    }
  }

  /**
   * 拍インジケーターの点灯状態と小節カウンターの表示を更新する。
   * activeBeat に null を渡した場合、または消音小節の無音期間中（isCurrentBarMuted() === true）は
   * 全拍を消灯状態にする（無音期間中も小節カウンターは進行表示し続ける）。
   *
   * @param {number|null} activeBeat 現在点灯させる拍番号（1始まり）、消灯時は null
   * @param {number} bar 表示する小節番号（1始まり）
   * @param {{ isCountIn?: boolean, countInBar?: number|null, countInTotalBars?: number }} [countInInfo]
   */
  updateBeatIndicator(activeBeat, bar, countInInfo = {}) {
    const inCountIn = Boolean(countInInfo.isCountIn)
      || (this.engine.isPlaying && this.engine.isInCountIn);
    const effectiveBeat = (activeBeat !== null && (inCountIn || !this.engine.isCurrentBarMuted()))
      ? activeBeat
      : null;

    for (const box of this.beatBoxEls) {
      const beatNumber = Number(box.dataset.beat);
      // アクセント拍には is-accent を付与し、点灯時に赤色（--cn95-accent-beat）で区別する
      const isAccent = this.engine.isAccentBeat(beatNumber);
      const isActive = effectiveBeat !== null && beatNumber === effectiveBeat;

      box.classList.toggle('is-accent', isAccent);
      box.classList.toggle('is-active', isActive);
    }

    if (this.barCounterEl) {
      if (inCountIn) {
        const cBar = countInInfo.countInBar ?? this.engine.currentCountInBar ?? 1;
        const cTotal = countInInfo.countInTotalBars || this.engine.getCountInBars() || 1;
        this.barCounterEl.textContent = `カウントイン (${cBar}/${cTotal})`;
      } else {
        this.barCounterEl.textContent = `小節: ${bar}`;
      }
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
   * 毎描画フレームで呼ばれ、発音時刻（AudioContext.currentTime）に達した拍・小節頭昇速・
   * トレーナーのカウントダウン表示・完走自動停止を画面へリアルタイム反映する
   */
  _onAnimationFrame() {
    // 発音時刻に到達した拍イベントおよび小節頭BPM変更を取り出す。
    // （setInterval 側が先に完走自動停止を完了していた場合も安全に [] が返り、直下の終了同期処理へ進む）
    const dueBeats = this.engine.consumeDueBeats();

    // 1. テンポトレーナーが最終段階を鳴らし切って完走自動停止した場合の終了同期処理
    if (!this.engine.isPlaying) {
      const shouldNotifyStop = this._hasMainPlaybackStarted;
      this._hasMainPlaybackStarted = false;
      this._rafId = null;
      this.updateBeatIndicator(null, 1);
      this._renderPlayButton();
      this._syncBpmDisplays();
      this._syncTrainerControls();
      this._syncMuteBarsControls();
      this._syncPlaybackLocks();
      if (shouldNotifyStop && this.onPlaybackStop) {
        this.onPlaybackStop({ reason: 'trainer_completed', completed: true });
      }
      return;
    }

    // 1.5 カウントイン完了後の本演奏 1小節目 1拍目に到達した瞬間に練習時間計測を開始する
    if (!this._hasMainPlaybackStarted && dueBeats.some((ev) => ev.isMainStartBeat === true)) {
      this._hasMainPlaybackStarted = true;
      if (this.onPlaybackStart) {
        this.onPlaybackStart({ sourceType: 'FREE' });
      }
    }

    // 2. 小節頭での自動昇速やカウントイン→本演奏切替をBPM表示・ステータスバーへ即時同期する
    if (this.engine.getBpm() !== this._lastRenderedBpm) {
      this._syncBpmDisplays();
    } else if (this._getPlaybackStatusText() !== this._lastPlaybackStatusText) {
      this._renderStatusBar();
    }

    // 3. 残り小節・残り秒カウントダウンを含むトレーナー状態バッジ、および消音小節の2箇所の状態表示を最新化する
    this._renderTrainerStatus();
    this._renderMuteBarsStatus();

    // 4. 到達した最新の拍・小節番号（またはカウントイン進捗）を拍インジケーターへ反映する
    if (dueBeats.length > 0) {
      const latest = dueBeats[dueBeats.length - 1];
      this.updateBeatIndicator(latest.beat, latest.bar, {
        isCountIn: latest.isCountIn,
        countInBar: latest.countInBar,
        countInTotalBars: latest.countInTotalBars,
      });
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
    // ログオンダイアログ・設定ダイアログ等のモーダル表示中はメイン画面ショートカットを無効化する
    if (this._isAnyModalOpen()) {
      return;
    }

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

    // テンポトレーナーONで再生中は段階昇速と競合しないよう手動BPM増減・タップテンポのショートカットをロックする
    const isTrainerPlaybackLocked = this.engine.isPlaying && this.engine.isTempoTrainerEnabled();

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      // クリック音量スライダー（#click-volume）など BPM 以外の range スライダー操作時は、
      // 上下キーをブラウザ標準のスライダー増減に譲り、BPM変更で横取りしない
      if (this._isOtherRangeSlider(event.target)) {
        return;
      }
      if (isTrainerPlaybackLocked) {
        return;
      }

      // #bpm-slider フォーカス時は標準の range 増減と二重適用されないよう preventDefault する
      event.preventDefault();
      const delta = event.key === 'ArrowUp' ? BPM_STEP : -BPM_STEP;
      this.setBpm(this.engine.getBpm() + delta);
      return;
    }

    if (event.key === 't' || event.key === 'T') {
      if (isTrainerPlaybackLocked) {
        return;
      }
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
   * いずれかのモーダルダイアログ（ログオン／設定など）が現在表示中かどうかを判定する。
   * @returns {boolean}
   */
  _isAnyModalOpen() {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
      return false;
    }
    return Boolean(document.querySelector('.cn95-modal-overlay:not([hidden])'));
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
    this._lastRenderedBpm = this.engine.getBpm();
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
   * ステータスバー用の再生状態テキストを返す（「停止中」／「カウントイン中」／「再生中」）
   * @returns {string}
   */
  _getPlaybackStatusText() {
    if (!this.engine.isPlaying) {
      return '停止中';
    }
    return this.engine.isInCountIn ? 'カウントイン中' : '再生中';
  }

  /**
   * ウィンドウ最下部ステータスバーの再生状態（「再生中」／「カウントイン中」／「停止中」）とBPM表示を更新する
   */
  _renderStatusBar() {
    const playbackText = this._getPlaybackStatusText();
    this._lastPlaybackStatusText = playbackText;
    if (this.statusPlaybackEl) {
      this.statusPlaybackEl.textContent = playbackText;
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
    this._syncDrumControls();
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

  // --- テンポトレーナー設定同期・入力確定・再生中ロック制御 ---

  /**
   * 開始BPMまたは終了BPMの入力値を確定し、昇速制約（startBpm < endBpm）の押し出し補正を含めてUIへ書き戻す。
   * トレーナーがON（停止中）で開始BPMが変化した場合は、メインBPM表示も新しい開始BPMへ同期する。
   *
   * @param {'startBpm'|'endBpm'} priorityField ユーザーが編集を確定した側のフィールド名
   */
  _commitTrainerStartEndBpm(priorityField) {
    if (this.engine.isPlaying) {
      this._syncTrainerControls();
      return;
    }

    const prevConfig = this.engine.getTempoTrainerConfig();
    const partial = {};
    if (priorityField === 'startBpm' && this.trainerStartBpmInput) {
      partial.startBpm = this.trainerStartBpmInput.value.trim();
    } else if (priorityField === 'endBpm' && this.trainerEndBpmInput) {
      partial.endBpm = this.trainerEndBpmInput.value.trim();
    }

    const nextConfig = this.engine.configureTempoTrainer(partial, { priorityField });

    if (nextConfig.enabled && nextConfig.startBpm !== prevConfig.startBpm) {
      this.setBpm(nextConfig.startBpm);
    }

    this._syncTrainerControls();
  }

  /**
   * 上げ幅（stepBpm）の入力値を確定して正規化し、UIへ書き戻す
   */
  _commitTrainerStepBpm() {
    if (this.engine.isPlaying || !this.trainerStepBpmInput) {
      this._syncTrainerControls();
      return;
    }

    this.engine.configureTempoTrainer({
      stepBpm: this.trainerStepBpmInput.value.trim(),
    });
    this._syncTrainerControls();
  }

  /**
   * 間隔（小節または秒）の入力値を現在選択されている単位側へ確定して正規化し、UIへ書き戻す
   */
  _commitTrainerIntervalInput() {
    if (this.engine.isPlaying || !this.trainerIntervalInput) {
      this._syncTrainerControls();
      return;
    }

    const currentConfig = this.engine.getTempoTrainerConfig();
    const rawValue = this.trainerIntervalInput.value.trim();
    const partial = currentConfig.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS
      ? { intervalSeconds: rawValue }
      : { intervalBars: rawValue };

    this.engine.configureTempoTrainer(partial);
    this._syncTrainerControls();
  }

  /**
   * 再生開始前などにテンポトレーナーの4つの数値入力欄の未確定値をすべて正規化・確定させる
   */
  _commitAllTrainerInputs() {
    if (this.engine.isPlaying) {
      return;
    }

    const prevConfig = this.engine.getTempoTrainerConfig();
    const partial = {};

    if (this.trainerStartBpmInput) {
      partial.startBpm = this.trainerStartBpmInput.value.trim();
    }
    if (this.trainerEndBpmInput) {
      partial.endBpm = this.trainerEndBpmInput.value.trim();
    }
    if (this.trainerStepBpmInput) {
      partial.stepBpm = this.trainerStepBpmInput.value.trim();
    }
    if (this.trainerIntervalInput) {
      const rawInterval = this.trainerIntervalInput.value.trim();
      if (prevConfig.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS) {
        partial.intervalSeconds = rawInterval;
      } else {
        partial.intervalBars = rawInterval;
      }
    }

    // 終了BPMのみが変更されていた場合は終了BPM側を優先して昇速制約を補正する
    const endChanged = this.trainerEndBpmInput
      && String(prevConfig.endBpm) !== this.trainerEndBpmInput.value.trim();
    const startChanged = this.trainerStartBpmInput
      && String(prevConfig.startBpm) !== this.trainerStartBpmInput.value.trim();
    const priorityField = (endChanged && !startChanged) ? 'endBpm' : 'startBpm';

    const nextConfig = this.engine.configureTempoTrainer(partial, { priorityField });
    if (nextConfig.enabled && nextConfig.startBpm !== prevConfig.startBpm) {
      this.setBpm(nextConfig.startBpm);
    }

    this._syncTrainerControls();
  }

  /**
   * テンポトレーナーの全設定入力欄・単位ラベル・状態表示バッジをエンジンの最新設定に同期する
   */
  _syncTrainerControls() {
    const config = this.engine.getTempoTrainerConfig();
    const isSeconds = config.intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS;

    if (this.trainerEnabledCheckbox) {
      this.trainerEnabledCheckbox.checked = config.enabled;
    }

    for (const radio of this.trainerIntervalUnitRadios) {
      radio.checked = radio.value === config.intervalUnit;
    }

    if (this.trainerStartBpmInput) {
      this.trainerStartBpmInput.value = String(config.startBpm);
    }
    if (this.trainerEndBpmInput) {
      this.trainerEndBpmInput.value = String(config.endBpm);
    }
    if (this.trainerStepBpmInput) {
      this.trainerStepBpmInput.value = String(config.stepBpm);
    }

    if (this.trainerIntervalLabelEl) {
      this.trainerIntervalLabelEl.textContent = isSeconds ? '間隔(秒)' : '間隔(小節)';
    }
    if (this.trainerIntervalInput) {
      this.trainerIntervalInput.min = String(
        isSeconds ? MIN_TRAINER_INTERVAL_SECONDS : MIN_TRAINER_INTERVAL_BARS
      );
      this.trainerIntervalInput.max = String(
        isSeconds ? MAX_TRAINER_INTERVAL_SECONDS : MAX_TRAINER_INTERVAL_BARS
      );
      this.trainerIntervalInput.value = String(
        isSeconds ? config.intervalSeconds : config.intervalBars
      );
    }

    this._renderTrainerStatus();
  }

  /**
   * テンポトレーナーの状態バッジ（#trainer-state）の文言と状態別スタイルクラスを更新する。
   * 毎フレーム呼び出し時のDOM書き換え負荷を抑えるため、状態または表示文字列が変化したときのみ更新する。
   */
  _renderTrainerStatus() {
    if (!this.trainerStateEl) {
      return;
    }

    const status = this.engine.getTempoTrainerStatus();
    const statusKey = `${status.state}|${status.label}`;
    if (statusKey === this._lastTrainerStatusKey) {
      return;
    }
    this._lastTrainerStatusKey = statusKey;

    this.trainerStateEl.textContent = status.label;
    this.trainerStateEl.classList.toggle('is-standby', status.state === 'standby');
    this.trainerStateEl.classList.toggle('is-running', status.state === 'running');
    this.trainerStateEl.classList.toggle('is-final', status.state === 'final');
    this.trainerStateEl.classList.toggle('is-completed', status.state === 'completed');
  }

  /**
   * 再生状態およびトレーナー有効状態に応じた操作ロック（方式B）を一括反映する。
   * - 再生中は常にテンポトレーナー設定変更をロックする。
   * - トレーナーONで再生中は手動BPM操作（入力欄・−／＋・スライダー・タップテンポ）もロックする。
   */
  _syncPlaybackLocks() {
    const isPlaying = this.engine.isPlaying;
    const isTrainerPlaying = isPlaying && this.engine.isTempoTrainerEnabled();

    // 1. テンポトレーナー設定コントロール群（再生中はすべて変更不可）
    if (this.trainerEnabledCheckbox) {
      this.trainerEnabledCheckbox.disabled = isPlaying;
      const checkLabel = this.trainerEnabledCheckbox.closest('label');
      if (checkLabel) {
        checkLabel.classList.toggle('is-disabled', isPlaying);
      }
    }

    for (const radio of this.trainerIntervalUnitRadios) {
      radio.disabled = isPlaying;
      const radioLabel = radio.closest('label');
      if (radioLabel) {
        radioLabel.classList.toggle('is-disabled', isPlaying);
      }
    }

    const trainerInputs = [
      this.trainerStartBpmInput,
      this.trainerEndBpmInput,
      this.trainerStepBpmInput,
      this.trainerIntervalInput,
    ];
    for (const inputEl of trainerInputs) {
      if (inputEl) {
        inputEl.disabled = isPlaying;
        const parentLabel = inputEl.closest('label');
        if (parentLabel) {
          parentLabel.classList.toggle('is-disabled', isPlaying);
        }
      }
    }

    // 2. 消音小節の数値設定コントロール群（再生中は小節数入力のみロックし、#mute-bars-enabled は再生中も切替可とする）
    if (this.muteBarsEnabledCheckbox) {
      this.muteBarsEnabledCheckbox.disabled = false;
      const muteCheckLabel = this.muteBarsEnabledCheckbox.closest('label');
      if (muteCheckLabel) {
        muteCheckLabel.classList.remove('is-disabled');
      }
    }

    const muteNumberInputs = [
      this.muteSoundBarsInput,
      this.muteSilentBarsInput,
    ];
    for (const inputEl of muteNumberInputs) {
      if (inputEl) {
        inputEl.disabled = isPlaying;
        const parentLabel = inputEl.closest('label');
        if (parentLabel) {
          parentLabel.classList.toggle('is-disabled', isPlaying);
        }
      }
    }

    // 3. 手動BPM操作コントロール群（トレーナーONで再生中のみロック）
    const manualBpmControls = [
      this.bpmInput,
      this.bpmMinusBtn,
      this.bpmPlusBtn,
      this.bpmSlider,
      this.tapTempoBtn,
    ];
    for (const ctrl of manualBpmControls) {
      if (ctrl) {
        ctrl.disabled = isTrainerPlaying;
        if (isTrainerPlaying) {
          ctrl.dataset.prevTitle = ctrl.dataset.prevTitle ?? (ctrl.title || '');
          ctrl.title = TRAINER_BPM_LOCK_REASON;
        } else if (ctrl.dataset.prevTitle !== undefined) {
          ctrl.title = ctrl.dataset.prevTitle;
          delete ctrl.dataset.prevTitle;
        }
      }
    }
  }

  /**
   * 初期化時にHTML上のテンポトレーナー設定要素から初期設定オブジェクトを読み取る。
   * 要素が存在しないテスト環境等でもデフォルト値へ安全にフォールバックする。
   *
   * @returns {object}
   */
  _readInitialTrainerConfig() {
    const enabled = Boolean(this.trainerEnabledCheckbox?.checked);
    const checkedUnitRadio = this.trainerIntervalUnitRadios.find((r) => r.checked);
    const intervalUnit = checkedUnitRadio?.value === TRAINER_INTERVAL_UNITS.SECONDS
      ? TRAINER_INTERVAL_UNITS.SECONDS
      : DEFAULT_TRAINER_INTERVAL_UNIT;

    const startBpm = this.trainerStartBpmInput?.value !== undefined && this.trainerStartBpmInput.value !== ''
      ? this.trainerStartBpmInput.value
      : DEFAULT_TRAINER_START_BPM;
    const endBpm = this.trainerEndBpmInput?.value !== undefined && this.trainerEndBpmInput.value !== ''
      ? this.trainerEndBpmInput.value
      : DEFAULT_TRAINER_END_BPM;
    const stepBpm = this.trainerStepBpmInput?.value !== undefined && this.trainerStepBpmInput.value !== ''
      ? this.trainerStepBpmInput.value
      : DEFAULT_TRAINER_STEP_BPM;

    const rawInterval = this.trainerIntervalInput?.value;
    const intervalBars = intervalUnit === TRAINER_INTERVAL_UNITS.BARS && rawInterval !== undefined && rawInterval !== ''
      ? rawInterval
      : DEFAULT_TRAINER_INTERVAL_BARS;
    const intervalSeconds = intervalUnit === TRAINER_INTERVAL_UNITS.SECONDS && rawInterval !== undefined && rawInterval !== ''
      ? rawInterval
      : DEFAULT_TRAINER_INTERVAL_SECONDS;

    return {
      enabled,
      startBpm,
      endBpm,
      stepBpm,
      intervalUnit,
      intervalBars,
      intervalSeconds,
    };
  }

  // --- 消音小節（Mute Bars）設定同期・入力確定・2箇所ステータス描画 ---

  /**
   * 消音小節の小節数入力欄（鳴らす小節数・無音小節数）の入力値を確定して正規化し、UIと待機表示へ書き戻す
   */
  _commitMuteBarsInputs() {
    if (this.engine.isPlaying) {
      this._syncMuteBarsControls();
      return;
    }

    const partial = {};
    if (this.muteSoundBarsInput) {
      partial.soundBars = this.muteSoundBarsInput.value.trim();
    }
    if (this.muteSilentBarsInput) {
      partial.silentBars = this.muteSilentBarsInput.value.trim();
    }

    this.engine.configureMuteBars(partial);
    this._syncMuteBarsControls();
  }

  /**
   * 消音小節のチェックボックス・数値入力欄・2箇所の状態表示（グループ内バッジ＆下部ステータスバー）を同期する
   */
  _syncMuteBarsControls() {
    const config = this.engine.getMuteBarsConfig();

    if (this.muteBarsEnabledCheckbox) {
      this.muteBarsEnabledCheckbox.checked = config.enabled;
    }
    if (this.muteSoundBarsInput) {
      this.muteSoundBarsInput.min = String(MIN_SOUND_BARS);
      this.muteSoundBarsInput.max = String(MAX_SOUND_BARS);
      this.muteSoundBarsInput.value = String(config.soundBars);
    }
    if (this.muteSilentBarsInput) {
      this.muteSilentBarsInput.min = String(MIN_SILENT_BARS);
      this.muteSilentBarsInput.max = String(MAX_SILENT_BARS);
      this.muteSilentBarsInput.value = String(config.silentBars);
    }

    this._renderMuteBarsStatus();
  }

  /**
   * 消音小節のグループ内状態バッジ（#mute-bars-state）と最下部ステータスバー（#status-mute）の2箇所を更新する。
   * 毎フレーム呼び出し時のDOM書き換え負荷を抑えるため、状態または表示文字列が変化したときのみ更新する。
   */
  _renderMuteBarsStatus() {
    const status = this.engine.getMuteBarsStatus();
    const statusKey = `${status.state}|${status.groupLabel}|${status.statusBarLabel}`;
    if (statusKey === this._lastMuteStatusKey) {
      return;
    }
    this._lastMuteStatusKey = statusKey;

    if (this.muteBarsStateEl) {
      this.muteBarsStateEl.textContent = status.groupLabel;
      this.muteBarsStateEl.classList.toggle('is-standby', status.state === 'standby');
      this.muteBarsStateEl.classList.toggle('is-pending', status.state === 'pending');
      this.muteBarsStateEl.classList.toggle('is-sound', status.state === 'sound');
      this.muteBarsStateEl.classList.toggle('is-silent', status.state === 'silent');
    }

    if (this.statusMuteEl) {
      this.statusMuteEl.textContent = status.statusBarLabel;
      this.statusMuteEl.classList.toggle('is-pending', status.state === 'pending');
      this.statusMuteEl.classList.toggle('is-sound', status.state === 'sound');
      this.statusMuteEl.classList.toggle('is-silent', status.state === 'silent');
    }
  }

  /**
   * 初期化時にHTML上の消音小節設定要素から初期設定オブジェクトを読み取る。
   * 要素が存在しないテスト環境等でもデフォルト値へ安全にフォールバックする。
   *
   * @returns {{ enabled: boolean, soundBars: number|string, silentBars: number|string }}
   */
  _readInitialMuteBarsConfig() {
    const enabled = Boolean(this.muteBarsEnabledCheckbox?.checked);
    const soundBars = this.muteSoundBarsInput?.value !== undefined && this.muteSoundBarsInput.value !== ''
      ? this.muteSoundBarsInput.value
      : DEFAULT_SOUND_BARS;
    const silentBars = this.muteSilentBarsInput?.value !== undefined && this.muteSilentBarsInput.value !== ''
      ? this.muteSilentBarsInput.value
      : DEFAULT_SILENT_BARS;

    return {
      enabled,
      soundBars,
      silentBars,
    };
  }

  // --- ドラム設定UI同期・パターン動的構築 ---

  /**
   * ドラムパターン選択セレクト（#drum-pattern）へ全40件のパターン定義を動的構築する
   */
  _populateDrumPatternOptions() {
    if (
      !this.drumPatternSelect ||
      typeof document.createElement !== 'function' ||
      typeof this.drumPatternSelect.appendChild !== 'function'
    ) {
      return;
    }

    this.drumPatternSelect.innerHTML = '';
    for (const pattern of DRUM_PATTERNS) {
      const option = document.createElement('option');
      option.value = pattern.id;
      option.textContent = pattern.label;
      this.drumPatternSelect.appendChild(option);
    }
  }

  /**
   * ドラム設定UI全体（ON/OFF・クリック重ね鳴らし・パターン・フィルイン・揺らぎ・音量）をエンジン状態に同期する
   */
  _syncDrumControls() {
    const config = this.engine.getDrumConfig();

    if (this.drumEnabledCheckbox) {
      this.drumEnabledCheckbox.checked = config.enabled;
    }
    if (this.drumClickOverlayCheckbox) {
      this.drumClickOverlayCheckbox.checked = config.clickOverlay;
    }
    if (this.drumPatternSelect) {
      this.drumPatternSelect.value = config.patternId;
    }
    if (this.drumFillIntervalSelect) {
      this.drumFillIntervalSelect.value = String(config.fillInterval);
    }
    if (this.drumHumanizeSlider) {
      this.drumHumanizeSlider.value = String(config.humanize);
    }
    if (this.drumHumanizeValueEl) {
      this.drumHumanizeValueEl.textContent = `${config.humanize}%`;
    }
    const drumVolumePercent = Math.round(config.volume * 100);
    if (this.drumVolumeInput) {
      this.drumVolumeInput.value = String(drumVolumePercent);
    }
    if (this.drumVolumeValueEl) {
      this.drumVolumeValueEl.textContent = `${drumVolumePercent}%`;
    }
  }

  /**
   * 初期化時にHTML上のドラム設定要素から初期設定オブジェクトを読み取る。
   * 要素が存在しないテスト環境等でもデフォルト値へ安全にフォールバックする。
   *
   * @returns {{ enabled: boolean, clickOverlay: boolean, patternId?: string, fillInterval?: number, humanize?: number, volume: number }}
   */
  _readInitialDrumConfig() {
    const config = {
      enabled: Boolean(this.drumEnabledCheckbox?.checked),
      clickOverlay: Boolean(this.drumClickOverlayCheckbox?.checked),
      volume: this._readDrumVolumePercent() / 100,
    };
    if (this.drumPatternSelect?.value) {
      config.patternId = this.drumPatternSelect.value;
    }
    if (this.drumFillIntervalSelect?.value !== undefined && this.drumFillIntervalSelect.value !== '') {
      config.fillInterval = Number(this.drumFillIntervalSelect.value);
    }
    if (this.drumHumanizeSlider?.value !== undefined && this.drumHumanizeSlider.value !== '') {
      config.humanize = Number(this.drumHumanizeSlider.value);
    }
    return config;
  }

  /**
   * ドラム音量スライダーの現在値を読み取り、0〜100 の整数として返す
   * @returns {number}
   */
  _readDrumVolumePercent() {
    if (!this.drumVolumeInput) {
      return DEFAULT_VOLUME_PERCENT;
    }
    const raw = Number(this.drumVolumeInput.value);
    if (!Number.isFinite(raw)) {
      return DEFAULT_VOLUME_PERCENT;
    }
    return Math.min(MAX_VOLUME_PERCENT, Math.max(MIN_VOLUME_PERCENT, Math.round(raw)));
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
 * @param {object} [options]
 * @param {(info: { sourceType: string }) => void} [options.onPlaybackStart]
 * @param {(info: { reason: string, completed: boolean }) => void} [options.onPlaybackStop]
 * @returns {MainScreen}
 */
export function initMainScreen(options = {}) {
  const mainScreen = new MainScreen(options);
  mainScreen.init();
  return mainScreen;
}
