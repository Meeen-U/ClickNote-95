/**
 * ClickNote 95 練習メニュー・ステップ編集（M1〜M10）・曲リスト画面コントローラ
 *
 * docs/sprint-7-decisions.md の確定仕様準拠:
 * - 上部サブタブ: メニュー一覧 / 曲リスト（編集ビュー中は編集ヘッダーを表示）
 * - サンプルプリセット「今夜の15分」は入れない（初回 0 件時は空状態案内）
 * - メニュー実行ボタンは Sprint 8 実装予定のため disabled + 案内ツールチップ
 * - 曲紐づけは選択時に自動上書きせず、明示ボタン「曲のBPMを反映」でのみ bpm_fixed へ反映
 * - 休憩ステップ（is_rest）ON 時は M3〜M7 および M9 を disabled・グレーアウト
 * - M4 拍子 ↔ M7 ドラムパターン連動は Sprint 6 メイン画面と同ルール
 * - テンポトレーナー間隔単位切替時: seconds→30 / bars→4 を初期補完
 */

import {
  createMenu,
  createSong,
  deleteMenu,
  deleteSong,
  duplicateMenu,
  getMenu,
  listMenus,
  listSongs,
  updateMenu,
  updateSong,
} from '../api/client.js';
import {
  COMMON_MUSICAL_KEYS,
  DURATION_BARS_MAX,
  DURATION_BARS_MIN,
  DURATION_TIME_MAX,
  DURATION_TIME_MIN,
  MAX_MENU_STEPS,
  STEP_NAME_MAX_LEN,
  TRAINER_INTERVAL_BARS_DEFAULT,
  TRAINER_INTERVAL_BARS_MAX,
  TRAINER_INTERVAL_BARS_MIN,
  TRAINER_INTERVAL_SECONDS_DEFAULT,
  TRAINER_INTERVAL_SECONDS_MAX,
  TRAINER_INTERVAL_SECONDS_MIN,
  computeMenuTotalDurationSec,
  computeStepTotalDurationSec,
  createDefaultStep,
  formatPracticeDuration,
  formatStepDurationSummary,
  getDrumPatternOptions,
  getTimeSignatureConfig,
  isSubdivisionAllowed,
  isSwingApplicable,
  normalizeAccentBeats,
  normalizeStepFromApi,
  normalizeSubdivisionForTimeSignature,
  resolveDrumTimeSignatureSync,
  serializeStepForApi,
  validateMenuPayload,
  validateSongPayload,
} from '../practice/menu-calc.js';

const DEFAULT_API = Object.freeze({
  listMenus,
  getMenu,
  createMenu,
  updateMenu,
  duplicateMenu,
  deleteMenu,
  listSongs,
  createSong,
  updateSong,
  deleteSong,
});

function defaultConfirm(message) {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(message);
  }
  return true;
}

/**
 * 数値入力のテキストを保持または数値変換する。
 * 入力途中の空文字はそのまま保持し、保存時バリデーションで検出する。
 */
function parseRawNumericInput(rawValue) {
  const text = String(rawValue ?? '').trim();
  if (text === '') {
    return '';
  }
  const num = Number(text);
  return Number.isFinite(num) ? num : '';
}

export class MenuScreen {
  constructor({
    api = DEFAULT_API,
    documentObj = typeof document !== 'undefined' ? document : null,
    confirmFn = defaultConfirm,
  } = {}) {
    this._api = api;
    this._doc = documentObj;
    this._confirm = confirmFn;

    // 画面状態
    this._view = 'list'; // 'list' | 'editor' | 'songs'
    this._menus = [];
    this._songs = [];
    this._isLoading = false;
    this._isSaving = false;
    this._hasLoaded = false;
    this._songsLoaded = false;

    // メニュー編集状態
    this._editingMenuId = null;
    this._editingMenuName = '';
    this._editingSteps = [];
    this._selectedStepIndex = -1;

    // 曲フォーム編集状態
    this._editingSongId = null;

    // DOM キャッシュ
    this._els = {};
  }

  init() {
    if (!this._doc) {
      return;
    }
    this._cacheElements();
    if (!this._els.panelMenu) {
      return;
    }
    this._populateStaticOptions();
    this._bindEvents();
    this._switchView('list');
    this.renderMenuList();
    this.renderSongList();
  }

  _el(id) {
    return this._doc?.getElementById(id) ?? null;
  }

  _cacheElements() {
    this._els = {
      panelMenu: this._el('panel-menu'),
      subnav: this._el('menu-subnav'),
      subtabList: this._el('btn-menu-subtab-list'),
      subtabSongs: this._el('btn-menu-subtab-songs'),

      // ビューコンテナ
      viewList: this._el('menu-view-list'),
      viewEditor: this._el('menu-view-editor'),
      viewSongs: this._el('menu-view-songs'),

      // メニュー一覧
      btnMenuNew: this._el('btn-menu-new'),
      btnMenuReload: this._el('btn-menu-reload'),
      menuListFeedback: this._el('menu-list-feedback'),
      menuListContainer: this._el('menu-list-container'),
      menuListEmpty: this._el('menu-list-empty'),

      // ステップ編集ヘッダー
      editorName: this._el('menu-editor-name'),
      editorTotalDuration: this._el('menu-editor-total-duration'),
      btnMenuSave: this._el('btn-menu-save'),
      btnMenuCancel: this._el('btn-menu-cancel'),
      editorFeedback: this._el('menu-editor-feedback'),

      // ステップ一覧（左カラム）
      stepCount: this._el('menu-step-count'),
      btnStepAdd: this._el('btn-step-add'),
      btnStepDuplicate: this._el('btn-step-duplicate'),
      btnStepDelete: this._el('btn-step-delete'),
      btnStepUp: this._el('btn-step-up'),
      btnStepDown: this._el('btn-step-down'),
      stepList: this._el('menu-step-list'),

      // ステップ編集フォーム（右カラム）
      stepEmpty: this._el('menu-step-empty'),
      stepForm: this._el('menu-step-form'),
      stepName: this._el('step-name'),
      stepMemo: this._el('step-memo'),
      stepSongSelect: this._el('step-song-select'),
      btnApplySongBpm: this._el('btn-apply-song-bpm'),
      stepSongRef: this._el('step-song-ref'),
      stepIsRest: this._el('step-is-rest'),

      stepDurationType: this._el('step-duration-type'),
      stepDurationValueLabel: this._el('step-duration-value-label'),
      stepDurationValue: this._el('step-duration-value'),
      stepRepeatCount: this._el('step-repeat-count'),
      stepDurationPreview: this._el('step-duration-preview'),

      fieldsetBpm: this._el('fieldset-step-bpm'),
      bpmFixedRow: this._el('step-bpm-fixed-row'),
      bpmFixed: this._el('step-bpm-fixed'),
      bpmTrainerRows: this._el('step-bpm-trainer-rows'),
      bpmStart: this._el('step-bpm-start'),
      bpmEnd: this._el('step-bpm-end'),
      bpmStep: this._el('step-bpm-step'),
      bpmIntervalLabel: this._el('step-bpm-interval-label'),
      bpmIntervalValue: this._el('step-bpm-interval-value'),

      fieldsetRhythm: this._el('fieldset-step-rhythm'),
      stepTimeSig: this._el('step-time-sig'),
      stepAccentCheckboxes: this._el('step-accent-checkboxes'),
      stepSubdivisionRadios: this._el('step-subdivision-radios'),
      stepSwing: this._el('step-swing'),
      stepSwingValue: this._el('step-swing-value'),

      fieldsetMute: this._el('fieldset-step-mute'),
      stepMuteEnabled: this._el('step-mute-enabled'),
      stepMuteSoundBars: this._el('step-mute-sound-bars'),
      stepMuteSilentBars: this._el('step-mute-silent-bars'),

      fieldsetDrum: this._el('fieldset-step-drum'),
      stepDrumEnabled: this._el('step-drum-enabled'),
      stepDrumClickOverlay: this._el('step-drum-click-overlay'),
      stepDrumPattern: this._el('step-drum-pattern'),
      stepDrumFillInterval: this._el('step-drum-fill-interval'),
      stepDrumHumanize: this._el('step-drum-humanize'),
      stepDrumHumanizeValue: this._el('step-drum-humanize-value'),
      stepDrumVolume: this._el('step-drum-volume'),
      stepDrumVolumeValue: this._el('step-drum-volume-value'),
      stepDrumSyncNote: this._el('step-drum-sync-note'),

      fieldsetRecord: this._el('fieldset-step-record'),
      stepRecordMaxBpm: this._el('step-record-max-bpm'),
      stepRecordSuccessCount: this._el('step-record-success-count'),

      // 曲リストビュー
      songFormLegend: this._el('song-form-legend'),
      songForm: this._el('song-form'),
      songTitleInput: this._el('song-title-input'),
      songBpmInput: this._el('song-bpm-input'),
      songKeyInput: this._el('song-key-input'),
      songKeyDatalist: this._el('cn95-musical-key-list'),
      btnSongSave: this._el('btn-song-save'),
      btnSongSaveLabel: this._el('btn-song-save-label'),
      btnSongCancel: this._el('btn-song-cancel'),
      songFeedback: this._el('song-feedback'),
      songCount: this._el('song-count'),
      songListContainer: this._el('song-list-container'),
      songListEmpty: this._el('song-list-empty'),
    };
  }

  _populateStaticOptions() {
    // ドラムパターン全40種
    const patternSelect = this._els.stepDrumPattern;
    if (patternSelect) {
      patternSelect.innerHTML = '';
      for (const option of getDrumPatternOptions()) {
        const el = this._doc.createElement('option');
        el.value = option.id;
        el.textContent = option.label;
        patternSelect.appendChild(el);
      }
    }

    // キー候補 datalist
    const datalist = this._els.songKeyDatalist;
    if (datalist) {
      datalist.innerHTML = '';
      for (const keyName of COMMON_MUSICAL_KEYS) {
        const opt = this._doc.createElement('option');
        opt.value = keyName;
        datalist.appendChild(opt);
      }
    }
  }

  _bindEvents() {
    const e = this._els;

    // サブタブ切替
    e.subtabList?.addEventListener('click', () => {
      this._switchView('list');
    });
    e.subtabSongs?.addEventListener('click', () => {
      this._switchView('songs');
    });

    // メニュー一覧操作
    e.btnMenuNew?.addEventListener('click', () => this.openNewMenuEditor());
    e.btnMenuReload?.addEventListener('click', () => this.loadData());

    // 編集ヘッダー
    e.editorName?.addEventListener('input', () => {
      this._editingMenuName = e.editorName.value;
    });
    e.btnMenuSave?.addEventListener('click', () => this.saveCurrentMenu());
    e.btnMenuCancel?.addEventListener('click', () => this.cancelEditor());

    // ステップ操作ボタン
    e.btnStepAdd?.addEventListener('click', () => this.addStep());
    e.btnStepDuplicate?.addEventListener('click', () => this.duplicateSelectedStep());
    e.btnStepDelete?.addEventListener('click', () => this.deleteSelectedStep());
    e.btnStepUp?.addEventListener('click', () => this.moveSelectedStep(-1));
    e.btnStepDown?.addEventListener('click', () => this.moveSelectedStep(1));

    // M1・曲紐づけ・M10
    e.stepName?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.name = e.stepName.value;
      this.renderStepList();
    });
    e.stepMemo?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.memo = e.stepMemo.value;
    });
    e.stepSongSelect?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      const val = e.stepSongSelect.value;
      step.song_id = val ? val : null;
      // 仕様: 曲を選択してもステップ名やBPMは自動上書きしない
      this._renderSongLinkRef(step);
    });
    e.btnApplySongBpm?.addEventListener('click', () => this.applySelectedSongBpm());
    e.stepIsRest?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.is_rest = Boolean(e.stepIsRest.checked);
      this._syncRestDisabledState(step);
      this.renderStepList();
      this._updateDurationDisplays();
    });

    // M2・M8
    e.stepDurationType?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      const nextType = e.stepDurationType.value === 'TIME' ? 'TIME' : 'BARS';
      step.duration_type = nextType;
      // 種別切替時に現在値が範囲外なら扱いやすいデフォルト値へ補正
      const currentVal = Number(step.duration_value);
      if (nextType === 'TIME') {
        if (!Number.isFinite(currentVal) || currentVal < DURATION_TIME_MIN || currentVal > DURATION_TIME_MAX) {
          step.duration_value = 30;
        }
      } else if (!Number.isFinite(currentVal) || currentVal < DURATION_BARS_MIN || currentVal > DURATION_BARS_MAX) {
        step.duration_value = 8;
      }
      this._syncDurationControls(step);
      this.renderStepList();
      this._updateDurationDisplays();
    });
    e.stepDurationValue?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.duration_value = parseRawNumericInput(e.stepDurationValue.value);
      this.renderStepList();
      this._updateDurationDisplays();
    });
    e.stepRepeatCount?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.repeat_count = parseRawNumericInput(e.stepRepeatCount.value);
      this.renderStepList();
      this._updateDurationDisplays();
    });

    // M3 BPMモード・固定・トレーナー
    this._queryAll('input[name="step-bpm-mode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const step = this._getSelectedStep();
        if (!step || !radio.checked) return;
        step.bpm_mode = radio.value === 'TRAINER' ? 'TRAINER' : 'FIXED';
        this._syncBpmControls(step);
        this.renderStepList();
        this._updateDurationDisplays();
      });
    });
    e.bpmFixed?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.bpm_fixed = parseRawNumericInput(e.bpmFixed.value);
      this.renderStepList();
      this._updateDurationDisplays();
    });
    this._queryAll('input[name="step-bpm-interval-unit"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const step = this._getSelectedStep();
        if (!step || !radio.checked) return;
        const nextUnit = radio.value === 'seconds' ? 'seconds' : 'bars';
        if (step.bpm_interval_unit !== nextUnit) {
          step.bpm_interval_unit = nextUnit;
          // リーダー確定仕様: seconds 切替時は 30、bars 切替時は 4 を初期補完
          step.bpm_interval_value =
            nextUnit === 'seconds'
              ? TRAINER_INTERVAL_SECONDS_DEFAULT
              : TRAINER_INTERVAL_BARS_DEFAULT;
        }
        this._syncBpmControls(step);
        this.renderStepList();
        this._updateDurationDisplays();
      });
    });
    const bindTrainerNum = (el, key) => {
      el?.addEventListener('input', () => {
        const step = this._getSelectedStep();
        if (!step) return;
        step[key] = parseRawNumericInput(el.value);
        this.renderStepList();
        this._updateDurationDisplays();
      });
    };
    bindTrainerNum(e.bpmStart, 'bpm_start');
    bindTrainerNum(e.bpmEnd, 'bpm_end');
    bindTrainerNum(e.bpmStep, 'bpm_step');
    bindTrainerNum(e.bpmIntervalValue, 'bpm_interval_value');

    // M4 拍子・アクセント
    e.stepTimeSig?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      const previousTimeSig = step.time_signature;
      step.time_signature = e.stepTimeSig.value;
      const sync = resolveDrumTimeSignatureSync(step, 'time_signature', previousTimeSig);
      step.time_signature = sync.time_signature;
      step.accent_beats = sync.accent_beats;
      step.subdivision = sync.subdivision;
      if (sync.changedDrumPattern) {
        step.drum_pattern = sync.drum_pattern;
        this._setDrumSyncNote(
          `拍子 ${step.time_signature} に合わせてドラムパターンを「${sync.drum_pattern}」へ切り替えました。`
        );
      } else {
        this._setDrumSyncNote('');
      }
      this._syncRhythmControls(step);
      this._syncDrumControls(step);
      this.renderStepList();
      this._updateDurationDisplays();
    });

    // M5 細分・スウィング
    this._queryAll('input[name="step-subdivision"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const step = this._getSelectedStep();
        if (!step || !radio.checked) return;
        step.subdivision = normalizeSubdivisionForTimeSignature(
          step.time_signature,
          radio.value
        );
        this._syncSwingControl(step);
      });
    });
    e.stepSwing?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.swing_percent = Number(e.stepSwing.value);
      if (e.stepSwingValue) {
        e.stepSwingValue.textContent = `${step.swing_percent}%`;
      }
    });

    // M6 消音小節
    e.stepMuteEnabled?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.mute_enabled = Boolean(e.stepMuteEnabled.checked);
    });
    e.stepMuteSoundBars?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.mute_sound_bars = parseRawNumericInput(e.stepMuteSoundBars.value);
    });
    e.stepMuteSilentBars?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.mute_silent_bars = parseRawNumericInput(e.stepMuteSilentBars.value);
    });

    // M7 ドラム
    e.stepDrumEnabled?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_enabled = Boolean(e.stepDrumEnabled.checked);
      if (step.drum_enabled) {
        const sync = resolveDrumTimeSignatureSync(step, 'drum_enabled');
        if (sync.changedDrumPattern) {
          step.drum_pattern = sync.drum_pattern;
          this._setDrumSyncNote(
            `拍子 ${step.time_signature} に合わせてドラムパターンを「${sync.drum_pattern}」へ切り替えました。`
          );
        } else {
          this._setDrumSyncNote('');
        }
      } else {
        this._setDrumSyncNote('');
      }
      this._syncDrumControls(step);
    });
    e.stepDrumClickOverlay?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_click_overlay = Boolean(e.stepDrumClickOverlay.checked);
    });
    e.stepDrumPattern?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_pattern = e.stepDrumPattern.value;
      const sync = resolveDrumTimeSignatureSync(step, 'drum_pattern');
      if (sync.changedTimeSignature) {
        step.time_signature = sync.time_signature;
        step.accent_beats = sync.accent_beats;
        step.subdivision = sync.subdivision;
        this._syncRhythmControls(step);
        this.renderStepList();
        this._updateDurationDisplays();
        this._setDrumSyncNote(
          `パターン「${step.drum_pattern}」に合わせて拍子を ${step.time_signature} へ切り替えました。`
        );
      } else {
        this._setDrumSyncNote('');
      }
    });
    e.stepDrumFillInterval?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_fill_interval = Number(e.stepDrumFillInterval.value);
    });
    e.stepDrumHumanize?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_humanize = Number(e.stepDrumHumanize.value);
      if (e.stepDrumHumanizeValue) {
        e.stepDrumHumanizeValue.textContent = `${step.drum_humanize}%`;
      }
    });
    e.stepDrumVolume?.addEventListener('input', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.drum_volume = Number(e.stepDrumVolume.value);
      if (e.stepDrumVolumeValue) {
        e.stepDrumVolumeValue.textContent = `${step.drum_volume}%`;
      }
    });

    // M9 記録
    e.stepRecordMaxBpm?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.record_max_bpm = Boolean(e.stepRecordMaxBpm.checked);
    });
    e.stepRecordSuccessCount?.addEventListener('change', () => {
      const step = this._getSelectedStep();
      if (!step) return;
      step.record_success_count = Boolean(e.stepRecordSuccessCount.checked);
    });

    // 曲フォーム
    e.songForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      this.saveSongForm();
    });
    e.btnSongCancel?.addEventListener('click', () => {
      this._resetSongForm();
    });
  }

  _queryAll(selector) {
    if (!this._doc || typeof this._doc.querySelectorAll !== 'function') {
      return [];
    }
    return Array.from(this._doc.querySelectorAll(selector));
  }

  _setFeedback(el, message, kind = 'info') {
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
    el.classList?.remove('is-error', 'is-success');
    if (message && kind === 'error') {
      el.classList?.add('is-error');
    } else if (message && kind === 'success') {
      el.classList?.add('is-success');
    }
  }

  _setDrumSyncNote(message) {
    const el = this._els.stepDrumSyncNote;
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  }

  _switchView(viewName) {
    this._view = viewName;
    const e = this._els;
    if (e.subnav) {
      e.subnav.hidden = viewName === 'editor';
    }
    if (e.viewList) e.viewList.hidden = viewName !== 'list';
    if (e.viewEditor) e.viewEditor.hidden = viewName !== 'editor';
    if (e.viewSongs) e.viewSongs.hidden = viewName !== 'songs';

    const listActive = viewName === 'list';
    const songsActive = viewName === 'songs';
    if (e.subtabList) {
      e.subtabList.classList?.toggle('is-active', listActive);
      e.subtabList.setAttribute?.('aria-selected', String(listActive));
    }
    if (e.subtabSongs) {
      e.subtabSongs.classList?.toggle('is-active', songsActive);
      e.subtabSongs.setAttribute?.('aria-selected', String(songsActive));
    }
  }

  // -------------------------------------------------------------------------
  // データ取得
  // -------------------------------------------------------------------------

  async loadData() {
    if (this._isLoading) {
      return;
    }
    this._isLoading = true;
    this._setFeedback(this._els.menuListFeedback, '読み込み中...');
    try {
      const [menusRes, songsRes] = await Promise.all([
        this._api.listMenus(),
        this._api.listSongs(),
      ]);

      if (menusRes.ok) {
        this._menus = menusRes.menus;
        this._setFeedback(this._els.menuListFeedback, '');
      } else {
        this._setFeedback(
          this._els.menuListFeedback,
          menusRes.message || 'メニュー一覧の取得に失敗しました。',
          'error'
        );
      }

      if (songsRes.ok) {
        this._songs = songsRes.songs;
        this._songsLoaded = true;
        this._sanitizeMissingSongReferences();
        this._setFeedback(this._els.songFeedback, '');
      } else if (this._view === 'songs') {
        this._setFeedback(
          this._els.songFeedback,
          songsRes.message || '曲一覧の取得に失敗しました。',
          'error'
        );
      }

      this._hasLoaded = true;
      this.renderMenuList();
      this.renderSongList();
      this._populateSongSelectOptions();
      if (this._view === 'editor') {
        this._renderSongLinkRef(this._getSelectedStep());
      }
    } finally {
      this._isLoading = false;
    }
  }

  async refresh({ onlyIfNotLoaded = false } = {}) {
    if (onlyIfNotLoaded && this._hasLoaded) {
      return;
    }
    await this.loadData();
  }

  // -------------------------------------------------------------------------
  // ① メニュー一覧ビュー
  // -------------------------------------------------------------------------

  renderMenuList() {
    const container = this._els.menuListContainer;
    const emptyEl = this._els.menuListEmpty;
    if (!container) return;

    container.innerHTML = '';
    if (!Array.isArray(this._menus) || this._menus.length === 0) {
      if (emptyEl) emptyEl.hidden = false;
      return;
    }
    if (emptyEl) emptyEl.hidden = true;

    for (const menu of this._menus) {
      const card = this._doc.createElement('article');
      card.className = 'cn95-menu-item cn95-sunken';

      const info = this._doc.createElement('div');
      info.className = 'cn95-menu-item-info';

      const title = this._doc.createElement('h3');
      title.className = 'cn95-menu-item-name';
      title.textContent = menu.name;
      info.appendChild(title);

      const meta = this._doc.createElement('div');
      meta.className = 'cn95-menu-item-meta';
      const stepCount = Number(menu.step_count ?? (Array.isArray(menu.steps) ? menu.steps.length : 0));
      const totalSec = Number(menu.total_duration_sec ?? 0);
      meta.textContent = `ステップ数: ${stepCount}件 | 合計時間: ${formatPracticeDuration(totalSec)}`;
      info.appendChild(meta);

      const actions = this._doc.createElement('div');
      actions.className = 'cn95-menu-item-actions';

      const runBtn = this._doc.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'btn btn-primary cn95-menu-small-btn cn95-menu-run-btn';
      runBtn.textContent = '実行';
      runBtn.disabled = true;
      runBtn.title = 'Sprint 8 で実装予定';
      runBtn.setAttribute('aria-label', `${menu.name} を実行（Sprint 8 で実装予定）`);

      const editBtn = this._doc.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-primary cn95-menu-small-btn';
      editBtn.textContent = '編集';
      editBtn.addEventListener('click', () => this.openEditMenu(menu.menu_id));

      const dupBtn = this._doc.createElement('button');
      dupBtn.type = 'button';
      dupBtn.className = 'btn btn-primary cn95-menu-small-btn';
      dupBtn.textContent = '複製';
      dupBtn.addEventListener('click', () => this.handleDuplicateMenu(menu.menu_id));

      const delBtn = this._doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-primary cn95-menu-small-btn cn95-danger-btn';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => this.handleDeleteMenu(menu));

      actions.appendChild(editBtn);
      actions.appendChild(dupBtn);
      actions.appendChild(delBtn);
      actions.appendChild(runBtn);

      card.appendChild(info);
      card.appendChild(actions);
      container.appendChild(card);
    }
  }

  openNewMenuEditor() {
    this._editingMenuId = null;
    this._editingMenuName = '';
    this._editingSteps = [createDefaultStep({ name: 'ステップ 1' })];
    this._selectedStepIndex = 0;
    this._setFeedback(this._els.editorFeedback, '');
    this._setDrumSyncNote('');
    this._switchView('editor');
    this._populateSongSelectOptions();
    this._syncEditorHeader();
    this.renderStepList();
    this.renderStepForm();
  }

  async openEditMenu(menuId) {
    this._setFeedback(this._els.menuListFeedback, 'メニュー詳細を読み込み中...');
    const res = await this._api.getMenu(menuId);
    if (!res.ok || !res.menu) {
      this._setFeedback(
        this._els.menuListFeedback,
        res.message || 'メニュー詳細の取得に失敗しました。',
        'error'
      );
      return;
    }

    this._setFeedback(this._els.menuListFeedback, '');
    this._editingMenuId = res.menu.menu_id;
    this._editingMenuName = res.menu.name || '';
    const rawSteps = Array.isArray(res.menu.steps) ? res.menu.steps : [];
    this._editingSteps = rawSteps.map((raw) => normalizeStepFromApi(raw));
    if (this._songsLoaded) {
      this._sanitizeMissingSongReferences();
    }
    this._selectedStepIndex = this._editingSteps.length > 0 ? 0 : -1;
    this._setFeedback(this._els.editorFeedback, '');
    this._setDrumSyncNote('');
    this._switchView('editor');
    this._populateSongSelectOptions();
    this._syncEditorHeader();
    this.renderStepList();
    this.renderStepForm();
  }

  async handleDuplicateMenu(menuId) {
    this._setFeedback(this._els.menuListFeedback, '複製中...');
    const res = await this._api.duplicateMenu(menuId);
    if (!res.ok) {
      this._setFeedback(
        this._els.menuListFeedback,
        res.message || 'メニューの複製に失敗しました。',
        'error'
      );
      return;
    }
    this._setFeedback(this._els.menuListFeedback, 'メニューを複製しました。', 'success');
    await this.loadData();
  }

  async handleDeleteMenu(menu) {
    const ok = this._confirm(`練習メニュー「${menu.name}」を削除しますか？`);
    if (!ok) return;

    this._setFeedback(this._els.menuListFeedback, '削除中...');
    const res = await this._api.deleteMenu(menu.menu_id);
    if (!res.ok) {
      this._setFeedback(
        this._els.menuListFeedback,
        res.message || 'メニューの削除に失敗しました。',
        'error'
      );
      return;
    }
    this._setFeedback(this._els.menuListFeedback, 'メニューを削除しました。', 'success');
    await this.loadData();
  }

  cancelEditor() {
    this._setFeedback(this._els.editorFeedback, '');
    this._setDrumSyncNote('');
    this._switchView('list');
  }

  async saveCurrentMenu() {
    if (this._isSaving) return;

    const validationError = validateMenuPayload(this._editingMenuName, this._editingSteps);
    if (validationError) {
      if (Number.isInteger(validationError.stepIndex)) {
        this._selectedStepIndex = validationError.stepIndex;
        this.renderStepList();
        this.renderStepForm();
      }
      this._setFeedback(this._els.editorFeedback, validationError.message, 'error');
      return;
    }

    const payload = {
      name: this._editingMenuName.trim(),
      steps: this._editingSteps.map((step) => serializeStepForApi(step)),
    };

    this._isSaving = true;
    if (this._els.btnMenuSave) {
      this._els.btnMenuSave.disabled = true;
    }
    this._setFeedback(this._els.editorFeedback, '保存中...');

    try {
      const res = this._editingMenuId
        ? await this._api.updateMenu(this._editingMenuId, payload)
        : await this._api.createMenu(payload);

      if (!res.ok) {
        this._setFeedback(
          this._els.editorFeedback,
          res.message || 'メニューの保存に失敗しました。',
          'error'
        );
        return;
      }

      this._setFeedback(this._els.editorFeedback, '');
      this._switchView('list');
      await this.loadData();
      this._setFeedback(this._els.menuListFeedback, 'メニューを保存しました。', 'success');
    } finally {
      this._isSaving = false;
      if (this._els.btnMenuSave) {
        this._els.btnMenuSave.disabled = false;
      }
    }
  }

  // -------------------------------------------------------------------------
  // ② ステップ編集ビュー
  // -------------------------------------------------------------------------

  _getSelectedStep() {
    if (
      this._selectedStepIndex < 0 ||
      this._selectedStepIndex >= this._editingSteps.length
    ) {
      return null;
    }
    return this._editingSteps[this._selectedStepIndex];
  }

  _syncEditorHeader() {
    if (this._els.editorName) {
      this._els.editorName.value = this._editingMenuName;
    }
    this._updateDurationDisplays();
  }

  _updateDurationDisplays() {
    const totalSec = computeMenuTotalDurationSec(this._editingSteps);
    if (this._els.editorTotalDuration) {
      this._els.editorTotalDuration.textContent = formatPracticeDuration(totalSec);
    }
    const step = this._getSelectedStep();
    if (this._els.stepDurationPreview) {
      const stepSec = step ? Math.round(computeStepTotalDurationSec(step)) : 0;
      this._els.stepDurationPreview.textContent = formatPracticeDuration(stepSec);
    }
  }

  addStep() {
    if (this._editingSteps.length >= MAX_MENU_STEPS) {
      return;
    }
    const newStep = createDefaultStep({
      name: `ステップ ${this._editingSteps.length + 1}`,
    });
    this._editingSteps.push(newStep);
    this._selectedStepIndex = this._editingSteps.length - 1;
    this._setDrumSyncNote('');
    this.renderStepList();
    this.renderStepForm();
    this._updateDurationDisplays();
  }

  duplicateSelectedStep() {
    const step = this._getSelectedStep();
    if (!step || this._editingSteps.length >= MAX_MENU_STEPS) {
      return;
    }
    const suffix = ' (コピー)';
    const base = step.name || 'ステップ';
    const copy = createDefaultStep({
      ...step,
      step_id: undefined,
      accent_beats: [...(step.accent_beats || [])],
      name: `${base.slice(0, STEP_NAME_MAX_LEN - suffix.length)}${suffix}`,
    });
    this._editingSteps.splice(this._selectedStepIndex + 1, 0, copy);
    this._selectedStepIndex += 1;
    this.renderStepList();
    this.renderStepForm();
    this._updateDurationDisplays();
  }

  deleteSelectedStep() {
    if (this._selectedStepIndex < 0 || this._selectedStepIndex >= this._editingSteps.length) {
      return;
    }
    this._editingSteps.splice(this._selectedStepIndex, 1);
    if (this._editingSteps.length === 0) {
      this._selectedStepIndex = -1;
    } else if (this._selectedStepIndex >= this._editingSteps.length) {
      this._selectedStepIndex = this._editingSteps.length - 1;
    }
    this._setDrumSyncNote('');
    this.renderStepList();
    this.renderStepForm();
    this._updateDurationDisplays();
  }

  moveSelectedStep(delta) {
    const from = this._selectedStepIndex;
    const to = from + delta;
    if (from < 0 || to < 0 || to >= this._editingSteps.length) {
      return;
    }
    const [moved] = this._editingSteps.splice(from, 1);
    this._editingSteps.splice(to, 0, moved);
    this._selectedStepIndex = to;
    this.renderStepList();
  }

  renderStepList() {
    const listEl = this._els.stepList;
    const count = this._editingSteps.length;
    if (this._els.stepCount) {
      this._els.stepCount.textContent = String(count);
    }

    const hasSelection = this._selectedStepIndex >= 0 && this._selectedStepIndex < count;
    if (this._els.btnStepAdd) this._els.btnStepAdd.disabled = count >= MAX_MENU_STEPS;
    if (this._els.btnStepDuplicate) {
      this._els.btnStepDuplicate.disabled = !hasSelection || count >= MAX_MENU_STEPS;
    }
    if (this._els.btnStepDelete) this._els.btnStepDelete.disabled = !hasSelection;
    if (this._els.btnStepUp) this._els.btnStepUp.disabled = !hasSelection || this._selectedStepIndex <= 0;
    if (this._els.btnStepDown) {
      this._els.btnStepDown.disabled = !hasSelection || this._selectedStepIndex >= count - 1;
    }

    if (!listEl) return;
    listEl.innerHTML = '';

    this._editingSteps.forEach((step, idx) => {
      const btn = this._doc.createElement('button');
      btn.type = 'button';
      btn.className = 'cn95-step-row';
      btn.setAttribute('role', 'option');
      const selected = idx === this._selectedStepIndex;
      if (selected) {
        btn.classList.add('is-selected');
      }
      btn.setAttribute('aria-selected', String(selected));

      const topLine = this._doc.createElement('div');
      topLine.className = 'cn95-step-row-top';

      const nameSpan = this._doc.createElement('span');
      nameSpan.className = 'cn95-step-row-name';
      nameSpan.textContent = `${idx + 1}. ${step.name || '（無題）'}`;
      topLine.appendChild(nameSpan);

      if (step.is_rest) {
        const badge = this._doc.createElement('span');
        badge.className = 'cn95-rest-badge';
        badge.textContent = '休憩';
        topLine.appendChild(badge);
      }

      const subLine = this._doc.createElement('div');
      subLine.className = 'cn95-step-row-sub';
      subLine.textContent = formatStepDurationSummary(step);

      btn.appendChild(topLine);
      btn.appendChild(subLine);
      btn.addEventListener('click', () => {
        this._selectedStepIndex = idx;
        this._setDrumSyncNote('');
        this.renderStepList();
        this.renderStepForm();
      });

      listEl.appendChild(btn);
    });
  }

  renderStepForm() {
    const step = this._getSelectedStep();
    const e = this._els;
    if (!step) {
      if (e.stepEmpty) e.stepEmpty.hidden = false;
      if (e.stepForm) e.stepForm.hidden = true;
      return;
    }
    if (e.stepEmpty) e.stepEmpty.hidden = true;
    if (e.stepForm) e.stepForm.hidden = false;

    if (e.stepName) e.stepName.value = step.name ?? '';
    if (e.stepMemo) e.stepMemo.value = step.memo ?? '';
    if (e.stepSongSelect) e.stepSongSelect.value = step.song_id ?? '';
    this._renderSongLinkRef(step);
    if (e.stepIsRest) e.stepIsRest.checked = Boolean(step.is_rest);

    this._syncDurationControls(step);
    this._syncBpmControls(step);
    this._syncRhythmControls(step);
    this._syncMuteControls(step);
    this._syncDrumControls(step);
    this._syncRecordControls(step);
    this._syncRestDisabledState(step);
    this._updateDurationDisplays();
  }

  _sanitizeMissingSongReferences() {
    if (!this._songsLoaded) {
      return;
    }
    const validIds = new Set(this._songs.map((s) => s.song_id));
    for (const step of this._editingSteps) {
      if (step.song_id && !validIds.has(step.song_id)) {
        step.song_id = null;
      }
    }
  }

  _populateSongSelectOptions() {
    const select = this._els.stepSongSelect;
    if (!select) return;
    const currentValue = this._getSelectedStep()?.song_id ?? '';
    select.innerHTML = '';

    const emptyOpt = this._doc.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = '（未選択）';
    select.appendChild(emptyOpt);

    for (const song of this._songs) {
      const opt = this._doc.createElement('option');
      opt.value = song.song_id;
      const keyPart = song.musical_key ? ` / Key: ${song.musical_key}` : '';
      opt.textContent = `${song.title} (${song.confirmed_bpm} BPM${keyPart})`;
      select.appendChild(opt);
    }

    select.value = currentValue && this._songs.some((s) => s.song_id === currentValue)
      ? currentValue
      : '';
  }

  _renderSongLinkRef(step) {
    const refEl = this._els.stepSongRef;
    const applyBtn = this._els.btnApplySongBpm;
    const song = step?.song_id
      ? this._songs.find((item) => item.song_id === step.song_id)
      : null;

    if (!song) {
      if (refEl) {
        refEl.textContent = '';
        refEl.hidden = true;
      }
      if (applyBtn) {
        applyBtn.disabled = true;
      }
      return;
    }

    if (refEl) {
      const keyText = song.musical_key ? ` / キー: ${song.musical_key}` : '';
      refEl.textContent = `参照曲: ${song.title}（原曲BPM: ${song.confirmed_bpm}${keyText}）`;
      refEl.hidden = false;
    }
    if (applyBtn) {
      applyBtn.disabled = Boolean(step?.is_rest);
    }
  }

  applySelectedSongBpm() {
    const step = this._getSelectedStep();
    if (!step || !step.song_id || step.is_rest) {
      return;
    }
    const song = this._songs.find((item) => item.song_id === step.song_id);
    if (!song) {
      return;
    }
    step.bpm_mode = 'FIXED';
    step.bpm_fixed = Number(song.confirmed_bpm);
    this._syncBpmControls(step);
    this.renderStepList();
    this._updateDurationDisplays();
  }

  _syncDurationControls(step) {
    const e = this._els;
    if (e.stepDurationType) e.stepDurationType.value = step.duration_type;
    const isTime = step.duration_type === 'TIME';
    if (e.stepDurationValueLabel) {
      e.stepDurationValueLabel.textContent = isTime
        ? `秒数（${DURATION_TIME_MIN}〜${DURATION_TIME_MAX}）`
        : `小節数（${DURATION_BARS_MIN}〜${DURATION_BARS_MAX}）`;
    }
    if (e.stepDurationValue) {
      e.stepDurationValue.min = String(isTime ? DURATION_TIME_MIN : DURATION_BARS_MIN);
      e.stepDurationValue.max = String(isTime ? DURATION_TIME_MAX : DURATION_BARS_MAX);
      e.stepDurationValue.value = String(step.duration_value ?? '');
    }
    if (e.stepRepeatCount) {
      e.stepRepeatCount.value = String(step.repeat_count ?? 1);
    }
  }

  _syncBpmControls(step) {
    const e = this._els;
    const isTrainer = step.bpm_mode === 'TRAINER';
    this._queryAll('input[name="step-bpm-mode"]').forEach((radio) => {
      radio.checked = radio.value === step.bpm_mode;
    });
    if (e.bpmFixedRow) e.bpmFixedRow.hidden = isTrainer;
    if (e.bpmTrainerRows) e.bpmTrainerRows.hidden = !isTrainer;
    if (e.bpmFixed) e.bpmFixed.value = String(step.bpm_fixed ?? '');

    const isSeconds = step.bpm_interval_unit === 'seconds';
    this._queryAll('input[name="step-bpm-interval-unit"]').forEach((radio) => {
      radio.checked = radio.value === step.bpm_interval_unit;
    });
    if (e.bpmStart) e.bpmStart.value = String(step.bpm_start ?? '');
    if (e.bpmEnd) e.bpmEnd.value = String(step.bpm_end ?? '');
    if (e.bpmStep) e.bpmStep.value = String(step.bpm_step ?? '');
    if (e.bpmIntervalLabel) {
      e.bpmIntervalLabel.textContent = isSeconds
        ? `間隔(秒 ${TRAINER_INTERVAL_SECONDS_MIN}〜${TRAINER_INTERVAL_SECONDS_MAX})`
        : `間隔(小節 ${TRAINER_INTERVAL_BARS_MIN}〜${TRAINER_INTERVAL_BARS_MAX})`;
    }
    if (e.bpmIntervalValue) {
      e.bpmIntervalValue.min = String(
        isSeconds ? TRAINER_INTERVAL_SECONDS_MIN : TRAINER_INTERVAL_BARS_MIN
      );
      e.bpmIntervalValue.max = String(
        isSeconds ? TRAINER_INTERVAL_SECONDS_MAX : TRAINER_INTERVAL_BARS_MAX
      );
      e.bpmIntervalValue.value = String(step.bpm_interval_value ?? '');
    }
  }

  _syncRhythmControls(step) {
    const e = this._els;
    if (e.stepTimeSig) e.stepTimeSig.value = step.time_signature;

    // 拍数に合わせてアクセントチェックボックスを動的生成
    if (e.stepAccentCheckboxes) {
      e.stepAccentCheckboxes.innerHTML = '';
      const { beatsPerBar } = getTimeSignatureConfig(step.time_signature);
      const accents = new Set(normalizeAccentBeats(step.accent_beats, step.time_signature));
      for (let beat = 1; beat <= beatsPerBar; beat += 1) {
        const label = this._doc.createElement('label');
        const input = this._doc.createElement('input');
        input.type = 'checkbox';
        input.dataset.beat = String(beat);
        input.checked = accents.has(beat);
        input.disabled = Boolean(step.is_rest);
        input.addEventListener('change', () => {
          const current = this._getSelectedStep();
          if (!current) return;
          const set = new Set(normalizeAccentBeats(current.accent_beats, current.time_signature));
          if (input.checked) {
            set.add(beat);
          } else {
            set.delete(beat);
          }
          current.accent_beats = Array.from(set).sort((a, b) => a - b);
        });
        label.appendChild(input);
        label.appendChild(this._doc.createTextNode(` ${beat}`));
        e.stepAccentCheckboxes.appendChild(label);
      }
    }

    // 細分ラジオ（6/8・7/8 では quarter を無効化）
    const normalizedSub = normalizeSubdivisionForTimeSignature(
      step.time_signature,
      step.subdivision
    );
    step.subdivision = normalizedSub;
    this._queryAll('input[name="step-subdivision"]').forEach((radio) => {
      const allowed = isSubdivisionAllowed(step.time_signature, radio.value);
      radio.disabled = Boolean(step.is_rest) || !allowed;
      radio.checked = radio.value === normalizedSub;
      radio.parentElement?.classList?.toggle('is-disabled', !allowed || Boolean(step.is_rest));
    });

    this._syncSwingControl(step);
  }

  _syncSwingControl(step) {
    const e = this._els;
    const applicable = isSwingApplicable(step.time_signature, step.subdivision);
    const disabled = Boolean(step.is_rest) || !applicable;
    if (e.stepSwing) {
      e.stepSwing.value = String(step.swing_percent ?? 0);
      e.stepSwing.disabled = disabled;
    }
    if (e.stepSwingValue) {
      e.stepSwingValue.textContent = `${step.swing_percent ?? 0}%`;
      e.stepSwingValue.classList?.toggle('is-disabled', disabled);
    }
  }

  _syncMuteControls(step) {
    const e = this._els;
    if (e.stepMuteEnabled) e.stepMuteEnabled.checked = Boolean(step.mute_enabled);
    if (e.stepMuteSoundBars) e.stepMuteSoundBars.value = String(step.mute_sound_bars ?? 2);
    if (e.stepMuteSilentBars) e.stepMuteSilentBars.value = String(step.mute_silent_bars ?? 2);
  }

  _syncDrumControls(step) {
    const e = this._els;
    if (e.stepDrumEnabled) e.stepDrumEnabled.checked = Boolean(step.drum_enabled);
    if (e.stepDrumClickOverlay) e.stepDrumClickOverlay.checked = Boolean(step.drum_click_overlay);
    if (e.stepDrumPattern) e.stepDrumPattern.value = step.drum_pattern;
    if (e.stepDrumFillInterval) e.stepDrumFillInterval.value = String(step.drum_fill_interval ?? 4);
    if (e.stepDrumHumanize) e.stepDrumHumanize.value = String(step.drum_humanize ?? 0);
    if (e.stepDrumHumanizeValue) {
      e.stepDrumHumanizeValue.textContent = `${step.drum_humanize ?? 0}%`;
    }
    if (e.stepDrumVolume) e.stepDrumVolume.value = String(step.drum_volume ?? 80);
    if (e.stepDrumVolumeValue) {
      e.stepDrumVolumeValue.textContent = `${step.drum_volume ?? 80}%`;
    }
  }

  _syncRecordControls(step) {
    const e = this._els;
    if (e.stepRecordMaxBpm) e.stepRecordMaxBpm.checked = Boolean(step.record_max_bpm);
    if (e.stepRecordSuccessCount) {
      e.stepRecordSuccessCount.checked = Boolean(step.record_success_count);
    }
  }

  _syncRestDisabledState(step) {
    const isRest = Boolean(step.is_rest);
    const e = this._els;
    const targetFieldsets = [
      e.fieldsetBpm,
      e.fieldsetRhythm,
      e.fieldsetMute,
      e.fieldsetDrum,
      e.fieldsetRecord,
    ];
    for (const fs of targetFieldsets) {
      if (!fs) continue;
      fs.disabled = isRest;
      fs.classList?.toggle('is-disabled', isRest);
    }
    if (!isRest) {
      // 休憩解除時は拍子・細分・スウィングの個別 disabled 状態を再計算
      this._syncRhythmControls(step);
    }
    this._renderSongLinkRef(step);
  }

  // -------------------------------------------------------------------------
  // ③ 曲リストビュー（案B）
  // -------------------------------------------------------------------------

  renderSongList() {
    const container = this._els.songListContainer;
    const emptyEl = this._els.songListEmpty;
    if (this._els.songCount) {
      this._els.songCount.textContent = String(this._songs.length);
    }
    if (!container) return;

    container.innerHTML = '';
    if (!Array.isArray(this._songs) || this._songs.length === 0) {
      if (emptyEl) emptyEl.hidden = false;
      return;
    }
    if (emptyEl) emptyEl.hidden = true;

    for (const song of this._songs) {
      const row = this._doc.createElement('article');
      row.className = 'cn95-song-item cn95-sunken';

      const info = this._doc.createElement('div');
      info.className = 'cn95-song-item-info';

      const title = this._doc.createElement('div');
      title.className = 'cn95-song-item-title';
      title.textContent = song.title;
      info.appendChild(title);

      const meta = this._doc.createElement('div');
      meta.className = 'cn95-song-item-meta';
      const keyPart = song.musical_key ? ` | キー: ${song.musical_key}` : '';
      meta.textContent = `原曲BPM: ${song.confirmed_bpm}${keyPart}`;
      info.appendChild(meta);

      const actions = this._doc.createElement('div');
      actions.className = 'cn95-song-item-actions';

      const editBtn = this._doc.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-primary cn95-menu-small-btn';
      editBtn.textContent = '編集';
      editBtn.addEventListener('click', () => this.startEditSong(song));

      const delBtn = this._doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-primary cn95-menu-small-btn cn95-danger-btn';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => this.handleDeleteSong(song));

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(actions);
      container.appendChild(row);
    }
  }

  startEditSong(song) {
    this._editingSongId = song.song_id;
    const e = this._els;
    if (e.songFormLegend) e.songFormLegend.textContent = '曲の編集';
    if (e.songTitleInput) e.songTitleInput.value = song.title ?? '';
    if (e.songBpmInput) e.songBpmInput.value = String(song.confirmed_bpm ?? 120);
    if (e.songKeyInput) e.songKeyInput.value = song.musical_key ?? '';
    if (e.btnSongSaveLabel) e.btnSongSaveLabel.textContent = '更新';
    if (e.btnSongCancel) e.btnSongCancel.hidden = false;
    this._setFeedback(e.songFeedback, '');
  }

  _resetSongForm() {
    this._editingSongId = null;
    const e = this._els;
    if (e.songFormLegend) e.songFormLegend.textContent = '曲の登録';
    if (e.songTitleInput) e.songTitleInput.value = '';
    if (e.songBpmInput) e.songBpmInput.value = '120';
    if (e.songKeyInput) e.songKeyInput.value = '';
    if (e.btnSongSaveLabel) e.btnSongSaveLabel.textContent = '登録';
    if (e.btnSongCancel) e.btnSongCancel.hidden = true;
  }

  async saveSongForm() {
    const e = this._els;
    const rawTitle = e.songTitleInput?.value ?? '';
    const rawBpm = parseRawNumericInput(e.songBpmInput?.value);
    const rawKey = e.songKeyInput?.value ?? '';

    const errorMsg = validateSongPayload({
      title: rawTitle,
      confirmed_bpm: rawBpm,
      musical_key: rawKey,
    });
    if (errorMsg) {
      this._setFeedback(e.songFeedback, errorMsg, 'error');
      return;
    }

    const payload = {
      title: rawTitle.trim(),
      confirmed_bpm: Math.round(Number(rawBpm)),
      musical_key: rawKey.trim() || null,
    };

    // 将来項目（youtube_video_id / beat_offset_ms）は既存値を維持する
    if (this._editingSongId) {
      const existing = this._songs.find((s) => s.song_id === this._editingSongId);
      if (existing) {
        if (existing.youtube_video_id !== undefined) {
          payload.youtube_video_id = existing.youtube_video_id;
        }
        if (existing.beat_offset_ms !== undefined) {
          payload.beat_offset_ms = existing.beat_offset_ms;
        }
      }
    }

    if (e.btnSongSave) e.btnSongSave.disabled = true;
    this._setFeedback(e.songFeedback, '保存中...');
    try {
      const res = this._editingSongId
        ? await this._api.updateSong(this._editingSongId, payload)
        : await this._api.createSong(payload);

      if (!res.ok) {
        this._setFeedback(
          e.songFeedback,
          res.message || '曲の保存に失敗しました。',
          'error'
        );
        return;
      }

      const message = this._editingSongId ? '曲を更新しました。' : '曲を登録しました。';
      this._resetSongForm();
      await this.loadData();
      this._setFeedback(e.songFeedback, message, 'success');
    } finally {
      if (e.btnSongSave) e.btnSongSave.disabled = false;
    }
  }

  async handleDeleteSong(song) {
    const ok = this._confirm(`曲「${song.title}」を削除しますか？\n（紐づくステップの曲指定は解除されます）`);
    if (!ok) return;

    this._setFeedback(this._els.songFeedback, '削除中...');
    const res = await this._api.deleteSong(song.song_id);
    if (!res.ok) {
      this._setFeedback(
        this._els.songFeedback,
        res.message || '曲の削除に失敗しました。',
        'error'
      );
      return;
    }

    if (this._editingSongId === song.song_id) {
      this._resetSongForm();
    }
    // 編集中ステップに紐づいていた場合は解除
    for (const step of this._editingSteps) {
      if (step.song_id === song.song_id) {
        step.song_id = null;
      }
    }
    await this.loadData();
    this._setFeedback(this._els.songFeedback, '曲を削除しました。', 'success');
  }
}

export function initMenuScreen(options = {}) {
  const screen = new MenuScreen(options);
  screen.init();
  return screen;
}
