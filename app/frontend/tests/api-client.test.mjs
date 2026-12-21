import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createMenu,
  createPracticeRecord,
  createSong,
  deleteMenu,
  deleteSong,
  duplicateMenu,
  extractErrorMessage,
  getAuthStatus,
  getMenu,
  getMonthlyPracticeDaily,
  getPracticeSummary,
  getUserSettings,
  listMenus,
  listSongs,
  login,
  logout,
  updateMenu,
  updateSong,
  updateUserSettings,
  warmupBackend,
} from '../js/api/client.js';

function mockFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = original;
  };
}

function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

test('warmupBackend: /health が 200 ok のとき ok=true を返す', async () => {
  const restore = mockFetch(async (url, init) => {
    assert.equal(url, '/health');
    assert.equal(init.credentials, 'same-origin');
    return jsonResponse(200, { status: 'ok', database: 'ok' });
  });
  try {
    const res = await warmupBackend();
    assert.deepEqual(res, { ok: true, status: 200, database: 'ok' });
  } finally {
    restore();
  }
});

test('warmupBackend: 通信失敗時でも例外を投げず unreachable を返す', async () => {
  const restore = mockFetch(async () => {
    throw new TypeError('network down');
  });
  try {
    const res = await warmupBackend();
    assert.deepEqual(res, { ok: false, status: 0, database: 'unreachable' });
  } finally {
    restore();
  }
});

test('getAuthStatus: 200 で認証済み、401 で未認証（オンライン）を判別する', async () => {
  let restore = mockFetch(async () =>
    jsonResponse(200, { authenticated: true, user_id: 'owner' })
  );
  try {
    const authed = await getAuthStatus();
    assert.deepEqual(authed, {
      authenticated: true,
      userId: 'owner',
      offline: false,
    });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(401, { detail: '認証が必要です' })
  );
  try {
    const unauthed = await getAuthStatus();
    assert.deepEqual(unauthed, {
      authenticated: false,
      userId: null,
      offline: false,
    });
  } finally {
    restore();
  }
});

test('getAuthStatus: 404 や通信エラー時は offline=true を返す', async () => {
  const restore = mockFetch(async () => new Response('Not Found', { status: 404 }));
  try {
    const res = await getAuthStatus();
    assert.equal(res.authenticated, false);
    assert.equal(res.offline, true);
  } finally {
    restore();
  }
});

test('login: 成功時と 429 レート制限時を正しく処理する', async () => {
  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/auth/login');
    assert.equal(init.method, 'POST');
    assert.equal(JSON.parse(init.body).password, 'secret');
    return jsonResponse(200, { authenticated: true, user_id: 'owner' });
  });
  try {
    const okRes = await login('secret');
    assert.deepEqual(okRes, { ok: true, userId: 'owner', status: 200 });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(
      429,
      { detail: '試行回数が上限を超えました。120秒後に再試行してください。' },
      { 'Retry-After': '120' }
    )
  );
  try {
    const limited = await login('wrong');
    assert.equal(limited.ok, false);
    assert.equal(limited.status, 429);
    assert.equal(limited.retryAfter, 120);
  } finally {
    restore();
  }
});

test('logout: POST /api/auth/logout を送信する', async () => {
  const restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/auth/logout');
    assert.equal(init.method, 'POST');
    return jsonResponse(200, { authenticated: false, user_id: null });
  });
  try {
    const res = await logout();
    assert.deepEqual(res, { ok: true, status: 200 });
  } finally {
    restore();
  }
});

test('createPracticeRecord: snake_case ボディで POST し成功時に record/duplicate/summary を返す', async () => {
  const summary = {
    today_date: '2026-12-13',
    today_duration_sec: 120,
    current_streak_days: 1,
    longest_streak_days: 3,
    total_duration_sec: 600,
    streak_threshold_sec: 300,
  };
  const restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/practice/records');
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    const body = JSON.parse(init.body);
    assert.deepEqual(body, {
      client_session_id: 'sess-001',
      duration_sec: 45,
      recorded_at: '2026-12-13T10:00:00.000Z',
      source_type: 'FREE',
      completed: true,
      has_skip: false,
    });
    return jsonResponse(201, {
      record: { id: 1, client_session_id: 'sess-001', duration_sec: 45 },
      duplicate: false,
      summary,
    });
  });

  try {
    const res = await createPracticeRecord({
      clientSessionId: 'sess-001',
      durationSec: 45,
      recordedAt: '2026-12-13T10:00:00.000Z',
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 201);
    assert.equal(res.duplicate, false);
    assert.equal(res.record.client_session_id, 'sess-001');
    assert.deepEqual(res.summary, summary);
  } finally {
    restore();
  }
});

test('createPracticeRecord: 401 や通信失敗時に ok=false を返す', async () => {
  let restore = mockFetch(async () =>
    jsonResponse(401, { detail: '認証が必要です' })
  );
  try {
    const unauthed = await createPracticeRecord({
      clientSessionId: 'sess-401',
      durationSec: 30,
      recordedAt: '2026-12-13T10:00:00.000Z',
    });
    assert.equal(unauthed.ok, false);
    assert.equal(unauthed.status, 401);
    assert.equal(unauthed.message, '認証が必要です');
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('offline');
  });
  try {
    const offline = await createPracticeRecord({
      clientSessionId: 'sess-offline',
      durationSec: 30,
      recordedAt: '2026-12-13T10:00:00.000Z',
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.status, 0);
  } finally {
    restore();
  }
});

test('getPracticeSummary: GET /api/practice/summary の成功・失敗を処理する', async () => {
  const summary = {
    today_date: '2026-12-13',
    today_duration_sec: 300,
    current_streak_days: 5,
    longest_streak_days: 10,
    total_duration_sec: 3600,
    streak_threshold_sec: 300,
  };
  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/practice/summary');
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    return jsonResponse(200, summary);
  });
  try {
    const res = await getPracticeSummary();
    assert.deepEqual(res, { ok: true, status: 200, summary });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(401, { detail: '未ログオン' })
  );
  try {
    const failed = await getPracticeSummary();
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 401);
    assert.equal(failed.message, '未ログオン');
  } finally {
    restore();
  }
});

test('getMonthlyPracticeDaily: GET /api/practice/daily の成功・失敗・通信断を処理する', async () => {
  const daily = {
    year: 2026,
    month: 12,
    today_date: '2026-12-15',
    streak_threshold_sec: 300,
    days: [
      { date: '2026-12-01', duration_sec: 0, streak_qualified: false },
      { date: '2026-12-15', duration_sec: 930, streak_qualified: true },
    ],
  };

  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/practice/daily?year=2026&month=12');
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    return jsonResponse(200, daily);
  });
  try {
    const res = await getMonthlyPracticeDaily({ year: 2026, month: 12 });
    assert.deepEqual(res, { ok: true, status: 200, daily });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(422, { detail: 'month は 1〜12 を指定してください。' })
  );
  try {
    const failed = await getMonthlyPracticeDaily({ year: 2026, month: 13 });
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 422);
    assert.equal(failed.message, 'month は 1〜12 を指定してください。');
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('offline');
  });
  try {
    const offline = await getMonthlyPracticeDaily({ year: 2026, month: 12 });
    assert.equal(offline.ok, false);
    assert.equal(offline.status, 0);
  } finally {
    restore();
  }
});

test('getUserSettings: GET /api/settings の成功・失敗・通信断を処理する', async () => {
  const settings = {
    click_sound: 'woodblock',
    click_volume: 75,
    drum_volume: 80,
    count_in_bars: 2,
  };

  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/settings');
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    return jsonResponse(200, settings);
  });
  try {
    const res = await getUserSettings();
    assert.deepEqual(res, { ok: true, status: 200, settings });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(401, { detail: '認証が必要です' })
  );
  try {
    const unauthed = await getUserSettings();
    assert.equal(unauthed.ok, false);
    assert.equal(unauthed.status, 401);
    assert.equal(unauthed.message, '認証が必要です');
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('network down');
  });
  try {
    const offline = await getUserSettings();
    assert.equal(offline.ok, false);
    assert.equal(offline.status, 0);
  } finally {
    restore();
  }
});

test('updateUserSettings: PUT /api/settings へ snake_case ボディを送信し成功・失敗を処理する', async () => {
  const savedSettings = {
    click_sound: 'hihat',
    click_volume: 65,
    drum_volume: 80,
    count_in_bars: 4,
  };

  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/settings');
    assert.equal(init.method, 'PUT');
    assert.equal(init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(init.body), savedSettings);
    return jsonResponse(200, savedSettings);
  });
  try {
    const res = await updateUserSettings({
      clickSound: 'hihat',
      clickVolume: 65,
      drumVolume: 80,
      countInBars: 4,
    });
    assert.deepEqual(res, { ok: true, status: 200, settings: savedSettings });
  } finally {
    restore();
  }

  restore = mockFetch(async () =>
    jsonResponse(422, { detail: 'count_in_bars は 0, 1, 2, 4 のいずれかを指定してください。' })
  );
  try {
    const failed = await updateUserSettings({
      clickSound: 'hihat',
      clickVolume: 65,
      drumVolume: 80,
      countInBars: 3,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 422);
    assert.equal(failed.message, 'count_in_bars は 0, 1, 2, 4 のいずれかを指定してください。');
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('offline');
  });
  try {
    const offline = await updateUserSettings({
      clickSound: 'electronic',
      clickVolume: 80,
      drumVolume: 80,
      countInBars: 0,
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.status, 0);
  } finally {
    restore();
  }
});


test('extractErrorMessage: 文字列 detail と FastAPI 422 配列 detail を安全に変換する', () => {
  assert.equal(extractErrorMessage({ detail: '見つかりません' }, 'fallback'), '見つかりません');
  assert.equal(
    extractErrorMessage(
      { detail: [{ loc: ['body', 'steps', 0, 'bpm_fixed'], msg: 'Input should be <= 300' }] },
      'fallback'
    ),
    '入力内容を確認してください（steps.0.bpm_fixed: Input should be <= 300）'
  );
  assert.equal(extractErrorMessage(null, 'fallback'), 'fallback');
});

test('songs API: listSongs / createSong / updateSong / deleteSong の正常系・204・422・通信断', async () => {
  const sampleSong = {
    song_id: 'song-1',
    title: 'Autumn Leaves',
    confirmed_bpm: 140,
    musical_key: 'Ebm',
  };

  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/songs');
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    return jsonResponse(200, { songs: [sampleSong] });
  });
  try {
    const res = await listSongs();
    assert.deepEqual(res, { ok: true, status: 200, songs: [sampleSong] });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/songs');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), {
      title: 'Autumn Leaves',
      confirmed_bpm: 140,
      musical_key: 'Ebm',
    });
    return jsonResponse(201, sampleSong);
  });
  try {
    const res = await createSong({
      title: 'Autumn Leaves',
      confirmed_bpm: 140,
      musical_key: 'Ebm',
    });
    assert.deepEqual(res, { ok: true, status: 201, song: sampleSong });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/songs/song-1');
    assert.equal(init.method, 'PUT');
    return jsonResponse(422, {
      detail: [{ loc: ['body', 'confirmed_bpm'], msg: 'must be between 20 and 300' }],
    });
  });
  try {
    const res = await updateSong('song-1', { title: 'Autumn Leaves', confirmed_bpm: 999 });
    assert.equal(res.ok, false);
    assert.equal(res.status, 422);
    assert.ok(res.message.includes('confirmed_bpm'));
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/songs/song-1');
    assert.equal(init.method, 'DELETE');
    return new Response(null, { status: 204 });
  });
  try {
    const res = await deleteSong('song-1');
    assert.deepEqual(res, { ok: true, status: 204 });
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('offline');
  });
  try {
    const res = await listSongs();
    assert.equal(res.ok, false);
    assert.equal(res.status, 0);
    assert.deepEqual(res.songs, []);
  } finally {
    restore();
  }
});

test('menus API: listMenus / getMenu / createMenu / updateMenu / duplicateMenu / deleteMenu', async () => {
  const summary = {
    menu_id: 'menu-1',
    name: '基礎練習',
    step_count: 2,
    total_duration_sec: 120,
  };
  const detail = {
    ...summary,
    steps: [{ step_id: 's1', name: 'ウォーミングアップ' }],
  };

  let restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus');
    assert.equal(init.method, 'GET');
    return jsonResponse(200, { menus: [summary] });
  });
  try {
    const res = await listMenus();
    assert.deepEqual(res, { ok: true, status: 200, menus: [summary] });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus/menu-1');
    assert.equal(init.method, 'GET');
    return jsonResponse(200, detail);
  });
  try {
    const res = await getMenu('menu-1');
    assert.deepEqual(res, { ok: true, status: 200, menu: detail });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus');
    assert.equal(init.method, 'POST');
    return jsonResponse(201, detail);
  });
  try {
    const res = await createMenu({ name: '基礎練習', steps: [] });
    assert.deepEqual(res, { ok: true, status: 201, menu: detail });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus/menu-1');
    assert.equal(init.method, 'PUT');
    return jsonResponse(200, detail);
  });
  try {
    const res = await updateMenu('menu-1', { name: '基礎練習改', steps: [] });
    assert.deepEqual(res, { ok: true, status: 200, menu: detail });
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus/menu-1/duplicate');
    assert.equal(init.method, 'POST');
    return jsonResponse(201, { ...detail, menu_id: 'menu-2', name: '基礎練習 (コピー)' });
  });
  try {
    const res = await duplicateMenu('menu-1');
    assert.equal(res.ok, true);
    assert.equal(res.status, 201);
    assert.equal(res.menu.menu_id, 'menu-2');
  } finally {
    restore();
  }

  restore = mockFetch(async (url, init) => {
    assert.equal(url, '/api/menus/menu-1');
    assert.equal(init.method, 'DELETE');
    return new Response(null, { status: 204 });
  });
  try {
    const res = await deleteMenu('menu-1');
    assert.deepEqual(res, { ok: true, status: 204 });
  } finally {
    restore();
  }

  restore = mockFetch(async () => {
    throw new TypeError('offline');
  });
  try {
    const res = await deleteMenu('menu-1');
    assert.equal(res.ok, false);
    assert.equal(res.status, 0);
  } finally {
    restore();
  }
});
