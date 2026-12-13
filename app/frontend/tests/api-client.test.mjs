import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAuthStatus,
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
