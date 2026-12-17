/**
 * ClickNote 95 設定ダイアログ（Win95 風モーダル）
 *
 * 【仕様（Sprint 5 確定事項）】
 * - 起動導線: タブバー右側「設定」ボタン（#btn-open-settings）およびスタートメニュー「設定」（#btn-start-settings）。
 * - 設定項目:
 *   1. クリック音の種類（electronic / woodblock / hihat）＋ 試し鳴らしボタン
 *   2. クリック音量（0〜100%、メイン画面下段スライダーと双方向リアルタイム同期）
 *   3. ドラム音量（0〜100%、v0.1 では disabled・優先順位2で有効化予定、DB 値は保持）
 *   4. カウントイン小節数（0 / 1 / 2 / 4）
 * - ボタン挙動:
 *   - 適用: PUT /api/settings へ保存し、成功時はベースラインを更新して開いたまま完了通知。
 *   - OK: PUT /api/settings へ保存し、成功時はベースラインを更新して閉じる（失敗時は閉じない）。
 *   - キャンセル / 閉じる(×) / Esc: API 送信せず、開いた時点（または直前の適用成功時点）へ復元して閉じる。
 */

import { getUserSettings, updateUserSettings } from '../api/client.js';
import {
  DEFAULT_CLICK_SOUND,
  DEFAULT_COUNT_IN_BARS,
  normalizeClickSound,
  normalizeCountInBars,
} from '../audio/metronome-engine.js';

export const DEFAULT_USER_SETTINGS = Object.freeze({
  clickSound: DEFAULT_CLICK_SOUND,
  clickVolume: 80,
  drumVolume: 80,
  countInBars: DEFAULT_COUNT_IN_BARS,
});

const MIN_VOLUME = 0;
const MAX_VOLUME = 100;

/**
 * 音量（0〜100 の整数）を正規化する内部ヘルパー。
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function normalizeVolumePercent(value, fallback) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, Math.round(num)));
}

/**
 * ユーザー設定オブジェクト（camelCase / snake_case 両対応）を検証・正規化する純粋関数。
 *
 * @param {object|null|undefined} raw
 * @returns {{
 *   clickSound: 'electronic'|'woodblock'|'hihat',
 *   clickVolume: number,
 *   drumVolume: number,
 *   countInBars: 0|1|2|4
 * }}
 */
export function normalizeUserSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawSound = src.clickSound !== undefined ? src.clickSound : src.click_sound;
  const rawClickVol = src.clickVolume !== undefined ? src.clickVolume : src.click_volume;
  const rawDrumVol = src.drumVolume !== undefined ? src.drumVolume : src.drum_volume;
  const rawCountIn = src.countInBars !== undefined ? src.countInBars : src.count_in_bars;

  return {
    clickSound: normalizeClickSound(rawSound),
    clickVolume: normalizeVolumePercent(rawClickVol, DEFAULT_USER_SETTINGS.clickVolume),
    drumVolume: normalizeVolumePercent(rawDrumVol, DEFAULT_USER_SETTINGS.drumVolume),
    countInBars: normalizeCountInBars(rawCountIn),
  };
}

export class SettingsDialogController {
  /**
   * @param {object} [options]
   * @param {object|null} [options.mainScreen=null]
   * @param {{ getUserSettings: Function, updateUserSettings: Function }} [options.api]
   * @param {Document|null} [options.documentObj]
   * @param {() => void} [options.onBeforeOpen] スタートメニュー閉じなどのフック
   */
  constructor({
    mainScreen = null,
    api = { getUserSettings, updateUserSettings },
    documentObj = typeof document !== 'undefined' ? document : null,
    onBeforeOpen = null,
  } = {}) {
    this._mainScreen = mainScreen;
    this._api = api;
    this._documentObj = documentObj;
    this._onBeforeOpen = typeof onBeforeOpen === 'function' ? onBeforeOpen : null;

    this._savedSettings = { ...DEFAULT_USER_SETTINGS };
    this._baselineSettings = { ...DEFAULT_USER_SETTINGS };
    this._draftSettings = { ...DEFAULT_USER_SETTINGS };
    this._isOpen = false;
    this._isSaving = false;
    this._lastFocusedEl = null;
    this._boundHandlers = null;
  }

  /**
   * 起動導線ボタンとダイアログ内コントロールのイベントを登録する。
   */
  init() {
    this._bindEvents();
    this._renderForm();
  }

  /**
   * 登録済みイベントリスナーを解除する。
   */
  destroy() {
    if (!this._documentObj || !this._boundHandlers) {
      return;
    }
    const d = this._documentObj;
    const h = this._boundHandlers;

    d.getElementById('btn-open-settings')?.removeEventListener('click', h.onOpenClick);
    d.getElementById('btn-start-settings')?.removeEventListener('click', h.onStartOpenClick);
    d.getElementById('btn-settings-close')?.removeEventListener('click', h.onCancelClick);
    d.getElementById('btn-settings-cancel')?.removeEventListener('click', h.onCancelClick);
    d.getElementById('btn-settings-apply')?.removeEventListener('click', h.onApplyClick);
    d.getElementById('btn-settings-ok')?.removeEventListener('click', h.onOkClick);
    d.getElementById('btn-preview-click')?.removeEventListener('click', h.onPreviewClick);
    d.getElementById('settings-click-sound')?.removeEventListener('change', h.onClickSoundChange);
    d.getElementById('settings-click-volume')?.removeEventListener('input', h.onClickVolumeInput);
    d.getElementById('settings-drum-volume')?.removeEventListener('input', h.onDrumVolumeInput);
    d.getElementById('settings-count-in')?.removeEventListener('change', h.onCountInChange);
    d.removeEventListener?.('keydown', h.onKeyDown);

    this._boundHandlers = null;
  }

  /**
   * サーバーからログインユーザーの保存済み設定を取得し、メイン画面とダイアログへ反映する。
   */
  async loadFromServer() {
    const res = await this._api.getUserSettings();
    if (!res || !res.ok || !res.settings) {
      return { ok: false, status: res?.status ?? 0, settings: { ...this._savedSettings } };
    }

    const normalized = normalizeUserSettings(res.settings);
    this._savedSettings = { ...normalized };
    if (!this._isOpen) {
      this._baselineSettings = { ...normalized };
      this._draftSettings = { ...normalized };
      this._applyToMainScreen(normalized);
      this._renderForm();
    }

    return { ok: true, status: res.status, settings: { ...normalized } };
  }

  /**
   * メイン画面下段のクリック音量スライダー操作を受け取り、ダイアログ内スライダーへ双方向同期する。
   *
   * @param {number} volumePercent 0〜100
   */
  syncClickVolumeFromMain(volumePercent) {
    const clamped = normalizeVolumePercent(volumePercent, this._draftSettings.clickVolume);
    this._draftSettings.clickVolume = clamped;
    if (this._isOpen) {
      this._renderVolumeFields(clamped);
    }
  }

  /**
   * メイン画面のドラム音量スライダー操作を受け取り、ダイアログ内スライダーへ双方向同期する。
   *
   * @param {number} volumePercent 0〜100
   */
  syncDrumVolumeFromMain(volumePercent) {
    const clamped = normalizeVolumePercent(volumePercent, this._draftSettings.drumVolume);
    this._draftSettings.drumVolume = clamped;
    if (this._isOpen) {
      this._renderDrumVolumeFields(clamped);
    }
  }

  /**
   * 設定ダイアログを開く。
   * 開いた瞬間の実効設定（メイン画面下段スライダーで変更された最新音量を含む）をベースラインとして保存する。
   */
  open() {
    this._onBeforeOpen?.();

    const currentEffective = this._readCurrentEffectiveSettings();
    this._baselineSettings = { ...currentEffective };
    this._draftSettings = { ...currentEffective };
    this._isOpen = true;

    if (this._documentObj) {
      this._lastFocusedEl = this._documentObj.activeElement || null;
      const overlay = this._documentObj.getElementById('settings-overlay');
      if (overlay) {
        overlay.hidden = false;
      }
    }

    this._setFeedback('', 'none');
    this._renderForm();

    const focusTarget = this._documentObj?.getElementById('settings-click-sound');
    focusTarget?.focus?.();
  }

  /**
   * 現在の編集中設定をサーバーへ保存する（「適用」ボタン処理）。
   * 成功時はベースラインを更新し、ダイアログは開いたまま完了メッセージを表示する。
   */
  async apply() {
    if (this._isSaving) {
      return { ok: false, busy: true };
    }

    this._isSaving = true;
    this._setSavingDisabled(true);
    this._setFeedback('保存中...', 'info');

    const payload = normalizeUserSettings(this._draftSettings);

    try {
      const res = await this._api.updateUserSettings(payload);
      if (res && res.ok && res.settings) {
        const saved = normalizeUserSettings(res.settings);
        this._savedSettings = { ...saved };
        this._baselineSettings = { ...saved };
        this._draftSettings = { ...saved };
        this._applyToMainScreen(saved);
        this._renderForm();
        this._setFeedback('設定を保存しました。', 'success');
        return { ok: true, status: res.status, settings: { ...saved } };
      }

      const message = res?.status === 401
        ? '設定を保存するにはログオンが必要です。'
        : (res?.message || '設定の保存に失敗しました。通信状態を確認してください。');
      this._setFeedback(message, 'error');
      return { ok: false, status: res?.status ?? 0, message };
    } finally {
      this._isSaving = false;
      this._setSavingDisabled(false);
    }
  }

  /**
   * 現在の編集中設定をサーバーへ保存し、成功時のみダイアログを閉じる（「OK」ボタン処理）。
   */
  async saveAndClose() {
    const res = await this.apply();
    if (res.ok) {
      this._closeOverlay();
    }
    return res;
  }

  /**
   * 未保存の変更を破棄し、ベースライン（開いた時点または直前の適用成功時点）へ復元して閉じる。
   */
  cancel() {
    if (!this._isOpen || this._isSaving) {
      return;
    }

    this._draftSettings = { ...this._baselineSettings };
    this._applyToMainScreen(this._baselineSettings);
    this._renderForm();
    this._closeOverlay();
  }

  /**
   * 選択中のクリック音種別を現在の音量で1発試聴する（「試し鳴らし」ボタン処理）。
   */
  async previewCurrentSound() {
    if (!this._mainScreen || typeof this._mainScreen.previewClickSound !== 'function') {
      return;
    }
    await this._mainScreen.previewClickSound(this._draftSettings.clickSound);
  }

  /**
   * ダイアログが開いているかどうかを返す。
   */
  isOpen() {
    return this._isOpen;
  }

  /**
   * 現在の状態コピーを返す（テスト確認用）。
   */
  getState() {
    return {
      isOpen: this._isOpen,
      isSaving: this._isSaving,
      savedSettings: { ...this._savedSettings },
      baselineSettings: { ...this._baselineSettings },
      draftSettings: { ...this._draftSettings },
    };
  }

  _readCurrentEffectiveSettings() {
    return normalizeUserSettings({
      clickSound: this._mainScreen?.getClickSound?.() ?? this._savedSettings.clickSound,
      clickVolume: this._mainScreen?.getClickVolumePercent?.() ?? this._savedSettings.clickVolume,
      drumVolume: this._mainScreen?.getDrumVolumePercent?.() ?? this._savedSettings.drumVolume,
      countInBars: this._mainScreen?.getCountInBars?.() ?? this._savedSettings.countInBars,
    });
  }

  _applyToMainScreen(settings) {
    if (!this._mainScreen) {
      return;
    }
    this._mainScreen.setClickSound?.(settings.clickSound);
    this._mainScreen.setClickVolumePercent?.(settings.clickVolume, { notify: false });
    this._mainScreen.setDrumVolumePercent?.(settings.drumVolume, { notify: false });
    this._mainScreen.setCountInBars?.(settings.countInBars);
  }

  _closeOverlay() {
    this._isOpen = false;
    if (this._documentObj) {
      const overlay = this._documentObj.getElementById('settings-overlay');
      if (overlay) {
        overlay.hidden = true;
      }
    }
    this._setFeedback('', 'none');
    this._lastFocusedEl?.focus?.();
    this._lastFocusedEl = null;
  }

  _renderForm() {
    if (!this._documentObj) {
      return;
    }
    const d = this._documentObj;

    const soundSelect = d.getElementById('settings-click-sound');
    if (soundSelect) {
      soundSelect.value = this._draftSettings.clickSound;
    }

    this._renderVolumeFields(this._draftSettings.clickVolume);
    this._renderDrumVolumeFields(this._draftSettings.drumVolume);

    const countInSelect = d.getElementById('settings-count-in');
    if (countInSelect) {
      countInSelect.value = String(this._draftSettings.countInBars);
    }
  }

  _renderVolumeFields(volumePercent) {
    if (!this._documentObj) {
      return;
    }
    const slider = this._documentObj.getElementById('settings-click-volume');
    const valueEl = this._documentObj.getElementById('settings-click-volume-value');
    if (slider) {
      slider.value = String(volumePercent);
    }
    if (valueEl) {
      valueEl.textContent = `${volumePercent}%`;
    }
  }

  _renderDrumVolumeFields(volumePercent) {
    if (!this._documentObj) {
      return;
    }
    const slider = this._documentObj.getElementById('settings-drum-volume');
    const valueEl = this._documentObj.getElementById('settings-drum-volume-value');
    if (slider) {
      slider.value = String(volumePercent);
    }
    if (valueEl) {
      valueEl.textContent = `${volumePercent}%`;
    }
  }

  _setSavingDisabled(disabled) {
    if (!this._documentObj) {
      return;
    }
    const ids = [
      'btn-settings-ok',
      'btn-settings-apply',
      'btn-settings-cancel',
      'btn-settings-close',
    ];
    for (const id of ids) {
      const el = this._documentObj.getElementById(id);
      if (el) {
        el.disabled = disabled;
      }
    }
  }

  _setFeedback(message, type) {
    if (!this._documentObj) {
      return;
    }
    const feedbackEl = this._documentObj.getElementById('settings-feedback');
    if (!feedbackEl) {
      return;
    }
    feedbackEl.textContent = message;
    feedbackEl.hidden = !message;
    feedbackEl.classList?.toggle('is-error', type === 'error');
    feedbackEl.classList?.toggle('is-success', type === 'success');
  }

  _bindEvents() {
    if (!this._documentObj || this._boundHandlers) {
      return;
    }
    const d = this._documentObj;

    const onOpenClick = () => {
      this.open();
    };
    const onStartOpenClick = () => {
      this.open();
    };
    const onCancelClick = () => {
      this.cancel();
    };
    const onApplyClick = () => {
      this.apply();
    };
    const onOkClick = () => {
      this.saveAndClose();
    };
    const onPreviewClick = () => {
      this.previewCurrentSound();
    };
    const onClickSoundChange = (event) => {
      const nextSound = normalizeClickSound(event.target?.value);
      this._draftSettings.clickSound = nextSound;
      this._mainScreen?.setClickSound?.(nextSound);
      this._setFeedback('', 'none');
    };
    const onClickVolumeInput = (event) => {
      const nextVol = normalizeVolumePercent(event.target?.value, this._draftSettings.clickVolume);
      this._draftSettings.clickVolume = nextVol;
      this._renderVolumeFields(nextVol);
      // メイン画面下段スライダーとエンジンへ即時反映（API 送信は OK / 適用押下時のみ）
      this._mainScreen?.setClickVolumePercent?.(nextVol, { notify: false });
      this._setFeedback('', 'none');
    };
    const onDrumVolumeInput = (event) => {
      const nextVol = normalizeVolumePercent(event.target?.value, this._draftSettings.drumVolume);
      this._draftSettings.drumVolume = nextVol;
      this._renderDrumVolumeFields(nextVol);
      // メイン画面のドラム音量スライダーとエンジンへ即時反映（API 送信は OK / 適用押下時のみ）
      this._mainScreen?.setDrumVolumePercent?.(nextVol, { notify: false });
      this._setFeedback('', 'none');
    };
    const onCountInChange = (event) => {
      const nextCountIn = normalizeCountInBars(event.target?.value);
      this._draftSettings.countInBars = nextCountIn;
      this._mainScreen?.setCountInBars?.(nextCountIn);
      this._setFeedback('', 'none');
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && this._isOpen) {
        event.preventDefault?.();
        this.cancel();
      }
    };

    d.getElementById('btn-open-settings')?.addEventListener('click', onOpenClick);
    d.getElementById('btn-start-settings')?.addEventListener('click', onStartOpenClick);
    d.getElementById('btn-settings-close')?.addEventListener('click', onCancelClick);
    d.getElementById('btn-settings-cancel')?.addEventListener('click', onCancelClick);
    d.getElementById('btn-settings-apply')?.addEventListener('click', onApplyClick);
    d.getElementById('btn-settings-ok')?.addEventListener('click', onOkClick);
    d.getElementById('btn-preview-click')?.addEventListener('click', onPreviewClick);
    d.getElementById('settings-click-sound')?.addEventListener('change', onClickSoundChange);
    d.getElementById('settings-click-volume')?.addEventListener('input', onClickVolumeInput);
    d.getElementById('settings-drum-volume')?.addEventListener('input', onDrumVolumeInput);
    d.getElementById('settings-count-in')?.addEventListener('change', onCountInChange);
    d.addEventListener?.('keydown', onKeyDown);

    this._boundHandlers = {
      onOpenClick,
      onStartOpenClick,
      onCancelClick,
      onApplyClick,
      onOkClick,
      onPreviewClick,
      onClickSoundChange,
      onClickVolumeInput,
      onDrumVolumeInput,
      onCountInChange,
      onKeyDown,
    };
  }
}

/**
 * 設定ダイアログを生成・初期化するエントリー関数。
 *
 * @param {object} [options]
 * @returns {SettingsDialogController}
 */
export function initSettingsDialog(options = {}) {
  const controller = new SettingsDialogController(options);
  controller.init();
  return controller;
}
