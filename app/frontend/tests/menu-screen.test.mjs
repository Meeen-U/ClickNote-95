import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { MenuScreen } from '../js/ui/menu-screen.js';

class MockClassList {
  constructor() {
    this._set = new Set();
  }
  add(...names) {
    names.forEach((n) => this._set.add(n));
  }
  remove(...names) {
    names.forEach((n) => this._set.delete(n));
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) {
      this._set.add(name);
    } else {
      this._set.delete(name);
    }
    return Boolean(force);
  }
  contains(name) {
    return this._set.has(name);
  }
}

class MockElement {
  constructor(tagName = 'div', id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.textContent = '';
    this.title = '';
    this.name = '';
    this.type = '';
    this.min = '';
    this.max = '';
    this.dataset = {};
    this.className = '';
    this.classList = new MockClassList();
    this.children = [];
    this.parentElement = null;
    this._listeners = new Map();
    this._attributes = new Map();
  }
  get innerHTML() {
    return this.children.map((c) => c.textContent || '').join('');
  }
  set innerHTML(_val) {
    this.children = [];
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(fn);
  }
  dispatch(type, event = {}) {
    const list = this._listeners.get(type) || [];
    const ev = { target: this, preventDefault: () => {}, ...event };
    for (const fn of list) {
      fn(ev);
    }
  }
  setAttribute(name, val) {
    this._attributes.set(name, String(val));
  }
  getAttribute(name) {
    return this._attributes.get(name) ?? null;
  }
}

function createMockDocument() {
  const byId = new Map();
  const bySelector = new Map();
  const register = (id, tag = 'div') => {
    const el = new MockElement(tag, id);
    byId.set(id, el);
    return el;
  };

  [
    'panel-menu', 'menu-subnav', 'btn-menu-subtab-list', 'btn-menu-subtab-songs',
    'menu-view-list', 'menu-view-editor', 'menu-view-songs',
    'btn-menu-new', 'btn-menu-reload', 'menu-list-feedback', 'menu-list-container', 'menu-list-empty',
    'menu-editor-name', 'menu-editor-total-duration', 'btn-menu-save', 'btn-menu-cancel', 'menu-editor-feedback',
    'menu-step-count', 'btn-step-add', 'btn-step-duplicate', 'btn-step-delete', 'btn-step-up', 'btn-step-down', 'menu-step-list',
    'menu-step-empty', 'menu-step-form', 'step-name', 'step-memo', 'step-song-select', 'btn-apply-song-bpm', 'step-song-ref', 'step-is-rest',
    'step-duration-type', 'step-duration-value-label', 'step-duration-value', 'step-repeat-count', 'step-duration-preview',
    'fieldset-step-bpm', 'step-bpm-fixed-row', 'step-bpm-fixed', 'step-bpm-trainer-rows', 'step-bpm-start', 'step-bpm-end', 'step-bpm-step', 'step-bpm-interval-label', 'step-bpm-interval-value',
    'fieldset-step-rhythm', 'step-time-sig', 'step-accent-checkboxes', 'step-subdivision-radios', 'step-swing', 'step-swing-value',
    'fieldset-step-mute', 'step-mute-enabled', 'step-mute-sound-bars', 'step-mute-silent-bars',
    'fieldset-step-drum', 'step-drum-enabled', 'step-drum-click-overlay', 'step-drum-pattern', 'step-drum-fill-interval', 'step-drum-humanize', 'step-drum-humanize-value', 'step-drum-volume', 'step-drum-volume-value', 'step-drum-sync-note',
    'fieldset-step-record', 'step-record-max-bpm', 'step-record-success-count',
    'song-form-legend', 'song-form', 'song-title-input', 'song-bpm-input', 'song-key-input', 'cn95-musical-key-list', 'btn-song-save', 'btn-song-save-label', 'btn-song-cancel', 'song-feedback', 'song-count', 'song-list-container', 'song-list-empty',
  ].forEach((id) => register(id));

  const makeRadioGroup = (name, values) => {
    const radios = values.map((val) => {
      const r = new MockElement('input');
      r.type = 'radio';
      r.name = name;
      r.value = val;
      const lbl = new MockElement('label');
      lbl.appendChild(r);
      return r;
    });
    bySelector.set(`input[name="${name}"]`, radios);
    return radios;
  };

  makeRadioGroup('step-bpm-mode', ['FIXED', 'TRAINER']);
  makeRadioGroup('step-bpm-interval-unit', ['bars', 'seconds']);
  makeRadioGroup('step-subdivision', ['quarter', 'eighth', 'sixteenth', 'triplet']);

  return {
    byId,
    bySelector,
    getElementById: (id) => byId.get(id) ?? null,
    querySelectorAll: (sel) => bySelector.get(sel) ?? [],
    createElement: (tag) => new MockElement(tag),
    createTextNode: (text) => ({ textContent: text }),
  };
}

function createStubApi(overrides = {}) {
  return {
    listMenus: async () => ({ ok: true, status: 200, menus: [] }),
    getMenu: async () => ({ ok: false, status: 404, menu: null, message: 'not found' }),
    createMenu: async (payload) => ({
      ok: true,
      status: 201,
      menu: { menu_id: 'm-new', ...payload, total_duration_sec: 16 },
    }),
    updateMenu: async (id, payload) => ({
      ok: true,
      status: 200,
      menu: { menu_id: id, ...payload, total_duration_sec: 16 },
    }),
    duplicateMenu: async () => ({ ok: true, status: 201, menu: { menu_id: 'm-dup' } }),
    deleteMenu: async () => ({ ok: true, status: 204 }),
    listSongs: async () => ({ ok: true, status: 200, songs: [] }),
    createSong: async (payload) => ({ ok: true, status: 201, song: { song_id: 's-new', ...payload } }),
    updateSong: async (id, payload) => ({ ok: true, status: 200, song: { song_id: id, ...payload } }),
    deleteSong: async () => ({ ok: true, status: 204 }),
    ...overrides,
  };
}

describe('MenuScreen UI コントローラ', () => {
  test('初期0件時は空状態が表示され、サンプルプリセットが入らないこと', async () => {
    const doc = createMockDocument();
    const screen = new MenuScreen({ api: createStubApi(), documentObj: doc });
    screen.init();
    await screen.loadData();

    assert.equal(doc.getElementById('menu-list-empty').hidden, false);
    assert.equal(doc.getElementById('menu-list-container').children.length, 0);
  });

  test('メニュー一覧の各カードに「実行」ボタン（disabled + Sprint 8 案内）が表示される', async () => {
    const doc = createMockDocument();
    const api = createStubApi({
      listMenus: async () => ({
        ok: true,
        status: 200,
        menus: [{ menu_id: 'm1', name: '基礎練習', step_count: 2, total_duration_sec: 330 }],
      }),
    });
    const screen = new MenuScreen({ api, documentObj: doc });
    screen.init();
    await screen.loadData();

    assert.equal(doc.getElementById('menu-list-empty').hidden, true);
    const card = doc.getElementById('menu-list-container').children[0];
    const metaText = card.children[0].children[1].textContent;
    assert.equal(metaText, 'ステップ数: 2件 | 合計時間: 5分30秒');

    const buttons = card.children[1].children;
    const runBtn = buttons.find((b) => b.textContent === '実行');
    assert.ok(runBtn);
    assert.equal(runBtn.disabled, true);
    assert.equal(runBtn.title, 'Sprint 8 で実装予定');
  });

  test('休憩ステップ ON で M3〜M7 / M9 が disabled になり、OFF で復帰する', async () => {
    const doc = createMockDocument();
    const screen = new MenuScreen({ api: createStubApi(), documentObj: doc });
    screen.init();
    screen.openNewMenuEditor();

    const restCheckbox = doc.getElementById('step-is-rest');
    restCheckbox.checked = true;
    restCheckbox.dispatch('change');

    assert.equal(doc.getElementById('fieldset-step-bpm').disabled, true);
    assert.equal(doc.getElementById('fieldset-step-rhythm').disabled, true);
    assert.equal(doc.getElementById('fieldset-step-mute').disabled, true);
    assert.equal(doc.getElementById('fieldset-step-drum').disabled, true);
    assert.equal(doc.getElementById('fieldset-step-record').disabled, true);
    assert.equal(doc.getElementById('fieldset-step-bpm').classList.contains('is-disabled'), true);

    restCheckbox.checked = false;
    restCheckbox.dispatch('change');
    assert.equal(doc.getElementById('fieldset-step-bpm').disabled, false);
    assert.equal(doc.getElementById('fieldset-step-record').disabled, false);
  });

  test('曲紐づけは選択時にBPMを自動上書きせず、「曲のBPMを反映」押下時だけ反映する', async () => {
    const doc = createMockDocument();
    const api = createStubApi({
      listSongs: async () => ({
        ok: true,
        status: 200,
        songs: [{ song_id: 'song-1', title: 'Test Song', confirmed_bpm: 148, musical_key: 'Am' }],
      }),
    });
    const screen = new MenuScreen({ api, documentObj: doc });
    screen.init();
    await screen.loadData();
    screen.openNewMenuEditor();

    const songSelect = doc.getElementById('step-song-select');
    songSelect.value = 'song-1';
    songSelect.dispatch('change');

    // 自動上書きされない
    assert.equal(doc.getElementById('step-bpm-fixed').value, '120');
    assert.equal(doc.getElementById('step-name').value, 'ステップ 1');
    assert.equal(doc.getElementById('step-song-ref').hidden, false);
    assert.ok(doc.getElementById('step-song-ref').textContent.includes('148'));

    // 明示ボタン押下時のみ反映
    doc.getElementById('btn-apply-song-bpm').dispatch('click');
    assert.equal(doc.getElementById('step-bpm-fixed').value, '148');
  });

  test('テンポトレーナー単位切替で seconds→30 / bars→4 を初期補完する', () => {
    const doc = createMockDocument();
    const screen = new MenuScreen({ api: createStubApi(), documentObj: doc });
    screen.init();
    screen.openNewMenuEditor();

    const [fixedRadio, trainerRadio] = doc.querySelectorAll('input[name="step-bpm-mode"]');
    fixedRadio.checked = false;
    trainerRadio.checked = true;
    trainerRadio.dispatch('change');
    assert.equal(doc.getElementById('step-bpm-interval-value').value, '4');

    const [barsRadio, secondsRadio] = doc.querySelectorAll('input[name="step-bpm-interval-unit"]');
    barsRadio.checked = false;
    secondsRadio.checked = true;
    secondsRadio.dispatch('change');
    assert.equal(doc.getElementById('step-bpm-interval-value').value, '30');

    secondsRadio.checked = false;
    barsRadio.checked = true;
    barsRadio.dispatch('change');
    assert.equal(doc.getElementById('step-bpm-interval-value').value, '4');
  });

  test('ドラム ON 中のパターン選択で拍子連動・拍子変更で非互換パターン自動切替', () => {
    const doc = createMockDocument();
    const screen = new MenuScreen({ api: createStubApi(), documentObj: doc });
    screen.init();
    screen.openNewMenuEditor();

    const drumOn = doc.getElementById('step-drum-enabled');
    drumOn.checked = true;
    drumOn.dispatch('change');

    const pattern = doc.getElementById('step-drum-pattern');
    pattern.value = '3per4';
    pattern.dispatch('change');
    assert.equal(doc.getElementById('step-time-sig').value, '3/4');

    const timeSig = doc.getElementById('step-time-sig');
    timeSig.value = '6/8';
    timeSig.dispatch('change');
    assert.equal(doc.getElementById('step-drum-pattern').value, 'METRO');
    const quarterRadio = doc.querySelectorAll('input[name="step-subdivision"]')[0];
    const eighthRadio = doc.querySelectorAll('input[name="step-subdivision"]')[1];
    assert.equal(quarterRadio.disabled, true);
    assert.equal(eighthRadio.checked, true);
  });

  test('saveCurrentMenu が snake_case ペイロードを POST して一覧へ戻る', async () => {
    const doc = createMockDocument();
    let capturedPayload = null;
    const api = createStubApi({
      createMenu: async (payload) => {
        capturedPayload = payload;
        return { ok: true, status: 201, menu: { menu_id: 'created-1', ...payload } };
      },
    });
    const screen = new MenuScreen({ api, documentObj: doc });
    screen.init();
    screen.openNewMenuEditor();

    doc.getElementById('menu-editor-name').value = '夜練メニュー';
    doc.getElementById('menu-editor-name').dispatch('input');

    await screen.saveCurrentMenu();
    assert.ok(capturedPayload);
    assert.equal(capturedPayload.name, '夜練メニュー');
    assert.equal(capturedPayload.steps.length, 1);
    assert.ok(Array.isArray(capturedPayload.steps[0].accent_beats));
    assert.equal(capturedPayload.steps[0].bpm_interval_unit, 'bars');
    assert.equal(capturedPayload.steps[0].bpm_interval_value, 4);
    assert.equal(doc.getElementById('menu-view-list').hidden, false);
    assert.equal(doc.getElementById('menu-view-editor').hidden, true);
  });

  test('曲更新時は非表示の将来項目（youtube_video_id / beat_offset_ms）を保持して送信する', async () => {
    const doc = createMockDocument();
    let capturedUpdate = null;
    const api = createStubApi({
      listSongs: async () => ({
        ok: true,
        status: 200,
        songs: [
          {
            song_id: 's1',
            title: 'Old Title',
            confirmed_bpm: 110,
            musical_key: 'C',
            youtube_video_id: 'abc123',
            beat_offset_ms: 250,
          },
        ],
      }),
      updateSong: async (id, payload) => {
        capturedUpdate = { id, payload };
        return { ok: true, status: 200, song: { song_id: id, ...payload } };
      },
    });
    const screen = new MenuScreen({ api, documentObj: doc });
    screen.init();
    await screen.loadData();

    screen.startEditSong({
      song_id: 's1',
      title: 'Old Title',
      confirmed_bpm: 110,
      musical_key: 'C',
      youtube_video_id: 'abc123',
      beat_offset_ms: 250,
    });
    doc.getElementById('song-title-input').value = 'New Title';
    await screen.saveSongForm();

    assert.deepEqual(capturedUpdate, {
      id: 's1',
      payload: {
        title: 'New Title',
        confirmed_bpm: 110,
        musical_key: 'C',
        youtube_video_id: 'abc123',
        beat_offset_ms: 250,
      },
    });
  });

  test('duplicateSelectedStep が100文字超過時に元ステップ名を切り詰めて (コピー) を末尾に残す', () => {
    const doc = createMockDocument();
    const screen = new MenuScreen({ api: createStubApi(), documentObj: doc });
    screen.init();
    screen.openNewMenuEditor();

    const longName = 'あ'.repeat(100);
    doc.getElementById('step-name').value = longName;
    doc.getElementById('step-name').dispatch('input');

    screen.duplicateSelectedStep();
    assert.equal(screen._editingSteps.length, 2);
    assert.equal(screen._editingSteps[1].name.length, 100);
    assert.equal(screen._editingSteps[1].name, `${'あ'.repeat(94)} (コピー)`);
  });

  test('曲一覧ロード完了後に存在しない song_id を安全に null へ解除する（ロード前は消さない）', async () => {
    const doc = createMockDocument();
    let shouldFailSongs = true;
    const api = createStubApi({
      getMenu: async () => ({
        ok: true,
        status: 200,
        menu: {
          menu_id: 'm1',
          name: '曲紐づけ',
          steps: [{ name: 'S1', song_id: 'deleted-song' }],
        },
      }),
      listSongs: async () => {
        if (shouldFailSongs) {
          return { ok: false, status: 500, songs: [], message: 'err' };
        }
        return {
          ok: true,
          status: 200,
          songs: [{ song_id: 'existing-song', title: 'Alive', confirmed_bpm: 120 }],
        };
      },
    });
    const screen = new MenuScreen({ api, documentObj: doc });
    screen.init();

    // 曲一覧ロード失敗時は song_id を消さない
    await screen.loadData();
    await screen.openEditMenu('m1');
    assert.equal(screen._editingSteps[0].song_id, 'deleted-song');

    // 曲一覧ロード成功後に存在しない song_id を null へ解除
    shouldFailSongs = false;
    await screen.loadData();
    assert.equal(screen._editingSteps[0].song_id, null);
  });
});
