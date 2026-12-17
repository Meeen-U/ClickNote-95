import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_USER_SETTINGS,
  SettingsDialogController,
  normalizeUserSettings,
} from '../js/ui/settings-dialog.js';
import { MainScreen } from '../js/ui/main-screen.js';

function createFakeElement(tagName = 'div') {
  const listeners = new Map();
  const classSet = new Set();
  const attrs = new Map();

  return {
    tagName: tagName.toUpperCase(),
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    checked: false,
    src: '',
    dataset: {},
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classSet.has(name)) {
            classSet.delete(name);
            return false;
          }
          classSet.add(name);
          return true;
        }
        if (force) {
          classSet.add(name);
          return true;
        }
        classSet.delete(name);
        return false;
      },
      contains(name) {
        return classSet.has(name);
      },
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    focus() {},
    blur() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of Array.from(listeners.get(type) || [])) {
        fn({ target: this, ...event });
      }
    },
  };
}

function createFakeSettingsDocument() {
  const ids = [
    'settings-overlay',
    'btn-open-settings',
    'btn-start-settings',
    'btn-settings-close',
    'btn-settings-cancel',
    'btn-settings-apply',
    'btn-settings-ok',
    'btn-preview-click',
    'settings-click-sound',
    'settings-click-volume',
    'settings-click-volume-value',
    'settings-drum-volume',
    'settings-drum-volume-value',
    'settings-count-in',
    'settings-feedback',
  ];
  const elements = {};
  for (const id of ids) {
    elements[id] = createFakeElement(id.startsWith('btn-') ? 'button' : 'div');
  }
  elements['settings-overlay'].hidden = true;
  elements['settings-feedback'].hidden = true;

  const docListeners = new Map();
  return {
    elements,
    activeElement: null,
    getElementById(id) {
      return elements[id] || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of Array.from(docListeners.get(type) || [])) {
        fn(event);
      }
    },
  };
}

function createFakeMainScreen(initial = {}) {
  let clickSound = initial.clickSound ?? 'electronic';
  let clickVolume = initial.clickVolume ?? 80;
  let drumVolume = initial.drumVolume ?? 80;
  let countInBars = initial.countInBars ?? 0;
  const previews = [];

  return {
    previews,
    getClickSound: () => clickSound,
    setClickSound: (s) => {
      clickSound = s;
      return clickSound;
    },
    getClickVolumePercent: () => clickVolume,
    setClickVolumePercent: (v) => {
      clickVolume = v;
      return clickVolume;
    },
    getDrumVolumePercent: () => drumVolume,
    setDrumVolumePercent: (v) => {
      drumVolume = v;
      return drumVolume;
    },
    getCountInBars: () => countInBars,
    setCountInBars: (b) => {
      countInBars = b;
      return countInBars;
    },
    previewClickSound: async (s) => {
      previews.push({ sound: s, volume: clickVolume });
    },
  };
}

describe('settings-dialog 純粋ロジック', () => {
  test('normalizeUserSettings: camelCase / snake_case・境界値クランプ・不正値フォールバックを正確に処理する', () => {
    assert.deepEqual(normalizeUserSettings(null), DEFAULT_USER_SETTINGS);
    assert.deepEqual(
      normalizeUserSettings({
        click_sound: 'woodblock',
        click_volume: 65,
        drum_volume: 55,
        count_in_bars: 2,
      }),
      {
        clickSound: 'woodblock',
        clickVolume: 65,
        drumVolume: 55,
        countInBars: 2,
      }
    );

    // 範囲外クランプ・小数丸め・不正値フォールバック
    assert.deepEqual(
      normalizeUserSettings({
        clickSound: 'invalid',
        clickVolume: 140,
        drumVolume: -20,
        countInBars: 3,
      }),
      {
        clickSound: 'electronic',
        clickVolume: 100,
        drumVolume: 0,
        countInBars: 0,
      }
    );
    assert.deepEqual(
      normalizeUserSettings({
        clickSound: 'hihat',
        clickVolume: '',
        drumVolume: true,
        countInBars: 4,
      }),
      {
        clickSound: 'hihat',
        clickVolume: 80,
        drumVolume: 80,
        countInBars: 4,
      }
    );
  });
});

describe('SettingsDialogController 動作', () => {
  test('オープン時スナップショット・ライブ変更・適用後のキャンセル巻き戻し・OK保存・双方向音量同期が仕様通り動作する', async () => {
    const doc = createFakeSettingsDocument();
    const mainScreen = createFakeMainScreen({ clickVolume: 72 });
    const putCalls = [];
    let startMenuClosedCount = 0;

    const controller = new SettingsDialogController({
      mainScreen,
      documentObj: doc,
      onBeforeOpen: () => {
        startMenuClosedCount += 1;
      },
      api: {
        getUserSettings: async () => ({
          ok: true,
          status: 200,
          settings: {
            click_sound: 'electronic',
            click_volume: 80,
            drum_volume: 65,
            count_in_bars: 0,
          },
        }),
        updateUserSettings: async (payload) => {
          putCalls.push({ ...payload });
          return {
            ok: true,
            status: 200,
            settings: {
              click_sound: payload.clickSound,
              click_volume: payload.clickVolume,
              drum_volume: payload.drumVolume,
              count_in_bars: payload.countInBars,
            },
          };
        },
      },
    });

    controller.init();

    // サーバー初期読み込み（drumVolume=65 を保持）
    await controller.loadFromServer();
    assert.equal(mainScreen.getClickVolumePercent(), 80);

    // ダイアログを開く前にメイン画面下段スライダーで 72% へ変更された状態を想定
    mainScreen.setClickVolumePercent(72);
    controller.syncClickVolumeFromMain(72);

    // スタートメニューから設定を開く → スタートメニュー閉じフック発火＆72%をベースライン取得
    doc.elements['btn-start-settings'].dispatch('click');
    assert.equal(startMenuClosedCount, 1);
    assert.equal(controller.isOpen(), true);
    assert.equal(doc.elements['settings-overlay'].hidden, false);
    assert.equal(doc.elements['settings-click-volume'].value, '72');
    assert.equal(doc.elements['settings-click-volume-value'].textContent, '72%');

    // ダイアログ内で音色を woodblock、音量を 90%、カウントインを 2小節へ変更 → ライブ反映
    doc.elements['settings-click-sound'].value = 'woodblock';
    doc.elements['settings-click-sound'].dispatch('change');
    doc.elements['settings-click-volume'].value = '90';
    doc.elements['settings-click-volume'].dispatch('input');
    doc.elements['settings-count-in'].value = '2';
    doc.elements['settings-count-in'].dispatch('change');

    assert.equal(mainScreen.getClickSound(), 'woodblock');
    assert.equal(mainScreen.getClickVolumePercent(), 90);
    assert.equal(mainScreen.getCountInBars(), 2);

    // 試し鳴らし
    await controller.previewCurrentSound();
    assert.deepEqual(mainScreen.previews, [{ sound: 'woodblock', volume: 90 }]);

    // 「適用」→ PUT 保存され、開いたまま完了メッセージ表示、drumVolume=65 も維持送信
    const applyRes = await controller.apply();
    assert.equal(applyRes.ok, true);
    assert.equal(controller.isOpen(), true);
    assert.equal(putCalls.length, 1);
    assert.deepEqual(putCalls[0], {
      clickSound: 'woodblock',
      clickVolume: 90,
      drumVolume: 65,
      countInBars: 2,
    });
    assert.equal(doc.elements['settings-feedback'].classList.contains('is-success'), true);

    // さらに hihat / 40% / 4小節へ変更した後、Esc でキャンセル → 直前の「適用」時点へ巻き戻る
    doc.elements['settings-click-sound'].value = 'hihat';
    doc.elements['settings-click-sound'].dispatch('change');
    doc.elements['settings-click-volume'].value = '40';
    doc.elements['settings-click-volume'].dispatch('input');
    doc.elements['settings-count-in'].value = '4';
    doc.elements['settings-count-in'].dispatch('change');

    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isOpen(), false);
    assert.equal(doc.elements['settings-overlay'].hidden, true);
    assert.equal(putCalls.length, 1); // キャンセルでは API 送信しない
    assert.equal(mainScreen.getClickSound(), 'woodblock');
    assert.equal(mainScreen.getClickVolumePercent(), 90);
    assert.equal(mainScreen.getCountInBars(), 2);

    // 再度開いて hihat に変更し OK → 保存して閉じる
    controller.open();
    doc.elements['settings-click-sound'].value = 'hihat';
    doc.elements['settings-click-sound'].dispatch('change');
    const okRes = await controller.saveAndClose();
    assert.equal(okRes.ok, true);
    assert.equal(controller.isOpen(), false);
    assert.equal(putCalls.length, 2);
    assert.equal(putCalls[1].clickSound, 'hihat');

    controller.destroy();
  });

  test('API 保存失敗（401 / 通信断）時はダイアログを閉じずエラーメッセージを表示する', async () => {
    const doc = createFakeSettingsDocument();
    const mainScreen = createFakeMainScreen();

    const controller = new SettingsDialogController({
      mainScreen,
      documentObj: doc,
      api: {
        getUserSettings: async () => ({ ok: false, status: 401 }),
        updateUserSettings: async () => ({ ok: false, status: 401, message: '認証が必要です' }),
      },
    });

    controller.init();
    controller.open();

    const res = await controller.saveAndClose();
    assert.equal(res.ok, false);
    assert.equal(controller.isOpen(), true);
    assert.equal(doc.elements['settings-overlay'].hidden, false);
    assert.equal(doc.elements['settings-feedback'].hidden, false);
    assert.equal(doc.elements['settings-feedback'].classList.contains('is-error'), true);
    assert.match(doc.elements['settings-feedback'].textContent, /ログオン/);

    controller.destroy();
  });

  test('ドラム音量の双方向同期・キャンセル復元・適用/OKでのDB保存・loadFromServer反映が仕様通り動作する', async () => {
    const doc = createFakeSettingsDocument();
    const mainScreen = createFakeMainScreen({ drumVolume: 80 });
    const putCalls = [];

    const controller = new SettingsDialogController({
      mainScreen,
      documentObj: doc,
      api: {
        getUserSettings: async () => ({
          ok: true,
          status: 200,
          settings: {
            click_sound: 'electronic',
            click_volume: 80,
            drum_volume: 65,
            count_in_bars: 0,
          },
        }),
        updateUserSettings: async (payload) => {
          putCalls.push({ ...payload });
          return {
            ok: true,
            status: 200,
            settings: {
              click_sound: payload.clickSound,
              click_volume: payload.clickVolume,
              drum_volume: payload.drumVolume,
              count_in_bars: payload.countInBars,
            },
          };
        },
      },
    });

    controller.init();

    // 1. loadFromServer() でサーバー保存済みの drum_volume=65 がメイン画面とダイアログへ反映される
    await controller.loadFromServer();
    assert.equal(mainScreen.getDrumVolumePercent(), 65);
    assert.equal(doc.elements['settings-drum-volume'].value, '65');
    assert.equal(doc.elements['settings-drum-volume-value'].textContent, '65%');

    // 2. ダイアログを開く → 開いた時点のドラム音量(65%)がベースラインになる
    controller.open();
    assert.equal(controller.isOpen(), true);
    assert.equal(doc.elements['settings-drum-volume'].value, '65');
    assert.equal(doc.elements['settings-drum-volume-value'].textContent, '65%');

    // 3. メイン画面のドラム音量変更（syncDrumVolumeFromMain）が開いているダイアログへ同期される
    mainScreen.setDrumVolumePercent(45);
    controller.syncDrumVolumeFromMain(45);
    assert.equal(doc.elements['settings-drum-volume'].value, '45');
    assert.equal(doc.elements['settings-drum-volume-value'].textContent, '45%');

    // 4. ダイアログの #settings-drum-volume 操作がメイン画面へ即時反映される一方、API送信はされない
    doc.elements['settings-drum-volume'].value = '92';
    doc.elements['settings-drum-volume'].dispatch('input');
    assert.equal(mainScreen.getDrumVolumePercent(), 92);
    assert.equal(doc.elements['settings-drum-volume-value'].textContent, '92%');
    assert.equal(putCalls.length, 0);

    // 5. キャンセル押下で開いた時点のベースライン(65%)へメイン画面ごと復元され、API送信されない
    doc.elements['btn-settings-cancel'].dispatch('click');
    assert.equal(controller.isOpen(), false);
    assert.equal(mainScreen.getDrumVolumePercent(), 65);
    assert.equal(doc.elements['settings-drum-volume'].value, '65');
    assert.equal(doc.elements['settings-drum-volume-value'].textContent, '65%');
    assert.equal(putCalls.length, 0);

    // 6. 再度開いて 55% へ変更し「適用」→ PUT 送信され、開いたままベースラインが 55% に更新される
    controller.open();
    doc.elements['settings-drum-volume'].value = '55';
    doc.elements['settings-drum-volume'].dispatch('input');
    const applyRes = await controller.apply();
    assert.equal(applyRes.ok, true);
    assert.equal(controller.isOpen(), true);
    assert.equal(putCalls.length, 1);
    assert.equal(putCalls[0].drumVolume, 55);
    assert.equal(mainScreen.getDrumVolumePercent(), 55);

    // 7. 適用後に 20% へ変更してからキャンセル → 直前の適用ベースライン(55%)へ復元される
    doc.elements['settings-drum-volume'].value = '20';
    doc.elements['settings-drum-volume'].dispatch('input');
    assert.equal(mainScreen.getDrumVolumePercent(), 20);
    doc.elements['btn-settings-cancel'].dispatch('click');
    assert.equal(controller.isOpen(), false);
    assert.equal(mainScreen.getDrumVolumePercent(), 55);
    assert.equal(putCalls.length, 1);

    // 8. 再度開いて 85% へ変更し「OK」→ PUT 送信されてダイアログが閉じる
    controller.open();
    doc.elements['settings-drum-volume'].value = '85';
    doc.elements['settings-drum-volume'].dispatch('input');
    const okRes = await controller.saveAndClose();
    assert.equal(okRes.ok, true);
    assert.equal(controller.isOpen(), false);
    assert.equal(putCalls.length, 2);
    assert.equal(putCalls[1].drumVolume, 85);
    assert.equal(mainScreen.getDrumVolumePercent(), 85);

    controller.destroy();
  });
});

describe('MainScreen × カウントイン × 練習時間計測・モーダルショートカット抑止', () => {
  function setupMinimalMainScreenEnv() {
    const originalDoc = globalThis.document;
    const originalWin = globalThis.window;

    const elements = {
      'panel-main': createFakeElement('div'),
      'bar-counter': createFakeElement('div'),
      'status-playback': createFakeElement('span'),
      'status-bpm': createFakeElement('span'),
      'click-volume': Object.assign(createFakeElement('input'), { value: '80' }),
      'click-volume-value': createFakeElement('span'),
    };
    let modalOpen = false;
    let rafCallback = null;

    globalThis.document = {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
      querySelector: (selector) => {
        if (selector === '.cn95-modal-overlay:not([hidden])') {
          return modalOpen ? { id: 'settings-overlay' } : null;
        }
        return null;
      },
      addEventListener: () => {},
      createElement: (tag) => createFakeElement(tag),
      createTextNode: (text) => ({ text }),
    };

    globalThis.window = {
      requestAnimationFrame: (cb) => {
        rafCallback = cb;
        return 1;
      },
      cancelAnimationFrame: () => {
        rafCallback = null;
      },
      setInterval: () => 1,
      clearInterval: () => {},
    };

    return {
      elements,
      setModalOpen: (flag) => {
        modalOpen = flag;
      },
      runNextFrame: () => {
        const cb = rafCallback;
        rafCallback = null;
        if (cb) cb();
      },
      restore: () => {
        globalThis.document = originalDoc;
        globalThis.window = originalWin;
      },
    };
  }

  test('カウントイン中停止は練習記録されず、カウントイン完了→本演奏開始後にのみ計測されること', async () => {
    const env = setupMinimalMainScreenEnv();
    try {
      let startCalls = 0;
      let stopCalls = 0;
      const screen = new MainScreen({
        onPlaybackStart: () => {
          startCalls += 1;
        },
        onPlaybackStop: () => {
          stopCalls += 1;
        },
      });

      // AudioContext を使わずにエンジン状態を決定論的に制御
      screen.setCountInBars(2);
      screen.engine.start = async function mockStart() {
        this.isPlaying = true;
        this.isInCountIn = true;
        this.currentCountInBar = 1;
      };
      screen.engine.stop = function mockStop() {
        this.isPlaying = false;
        this.isInCountIn = false;
        this.currentCountInBar = null;
      };

      let queuedDueBeats = [];
      screen.engine.consumeDueBeats = () => {
        const out = queuedDueBeats;
        queuedDueBeats = [];
        return out;
      };

      // 1. カウントインありで再生開始 → まだ onPlaybackStart は呼ばれない
      await screen.onPlayToggle();
      assert.equal(startCalls, 0);
      assert.equal(env.elements['bar-counter'].textContent, 'カウントイン (1/2)');
      assert.equal(env.elements['status-playback'].textContent, 'カウントイン中');

      // 2. カウントイン途中で停止 → onPlaybackStop も呼ばれない（0秒扱い）
      await screen.onPlayToggle();
      assert.equal(startCalls, 0);
      assert.equal(stopCalls, 0);
      assert.equal(env.elements['bar-counter'].textContent, '小節: 1');
      assert.equal(env.elements['status-playback'].textContent, '停止中');

      // 3. 再度再生し、カウントイン完了 → 本演奏 1小節目 1拍目（isMainStartBeat: true）に到達
      await screen.onPlayToggle();
      screen.engine.isInCountIn = false;
      screen.engine.currentCountInBar = null;
      queuedDueBeats = [
        {
          bar: 1,
          beat: 1,
          isAccent: true,
          time: 4.0,
          isCountIn: false,
          countInBar: null,
          countInTotalBars: 2,
          isMainStartBeat: true,
        },
      ];
      env.runNextFrame();

      assert.equal(startCalls, 1);
      assert.equal(stopCalls, 0);
      assert.equal(env.elements['bar-counter'].textContent, '小節: 1');
      assert.equal(env.elements['status-playback'].textContent, '再生中');

      // 4. 本演奏開始後に停止 → onPlaybackStop が 1 回呼ばれる
      await screen.onPlayToggle();
      assert.equal(stopCalls, 1);

      // 5. モーダル表示中は Space ショートカットが無効化されること
      env.setModalOpen(true);
      let prevented = false;
      screen._handleKeyDown({
        code: 'Space',
        key: ' ',
        repeat: false,
        target: null,
        preventDefault: () => {
          prevented = true;
        },
      });
      assert.equal(prevented, false);
      assert.equal(screen.engine.isPlaying, false);
    } finally {
      env.restore();
    }
  });
});
