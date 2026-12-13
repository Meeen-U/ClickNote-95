import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPracticeRecord,
  getAuthStatus,
  getPracticeSummary,
  login,
  logout,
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
