/**
 * ClickNote 95 バックエンド API クライアント
 * 同一オリジン（FastAPI 静的配信＋API）を前提に、Cookie 認証・ウォームアップ・
 * 今後の練習記録送信 API を 1 モジュールへ集約する。
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

/**
 * レスポンス JSON を安全にパースする。
 * @param {Response} response
 */
async function safeParseJson(response) {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * 起動時ウォームアップ（/health を裏で叩いてバックエンドと PostgreSQL を起こす）。
 * 通信失敗時でも例外を投げず結果を返す。
 */
export async function warmupBackend() {
  try {
    const response = await fetch('/health', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);
    return {
      ok: response.ok && data?.status === 'ok',
      status: response.status,
      database: data?.database ?? 'unknown',
    };
  } catch {
    return { ok: false, status: 0, database: 'unreachable' };
  }
}

/**
 * 現在のログイン状態を確認する（GET /api/auth/me）。
 */
export async function getAuthStatus() {
  try {
    const response = await fetch('/api/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok && data?.authenticated) {
      return {
        authenticated: true,
        userId: data.user_id ?? null,
        offline: false,
      };
    }

    if (response.status === 401) {
      return {
        authenticated: false,
        userId: null,
        offline: false,
      };
    }

    // 404 等（python -m http.server で静的配信のみしている場合など）
    return {
      authenticated: false,
      userId: null,
      offline: true,
      status: response.status,
    };
  } catch {
    return {
      authenticated: false,
      userId: null,
      offline: true,
      status: 0,
    };
  }
}

/**
 * 単一ユーザー固定パスフレーズでログオンする（POST /api/auth/login）。
 * @param {string} password
 */
export async function login(password) {
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify({ password }),
    });
    const data = await safeParseJson(response);

    if (response.ok && data?.authenticated) {
      return {
        ok: true,
        userId: data.user_id ?? null,
        status: response.status,
      };
    }

    const retryAfterHeader = response.headers.get('retry-after');
    const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : 0;

    return {
      ok: false,
      status: response.status,
      message: data?.detail || 'ログオンに失敗しました。',
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
      retryAfter: 0,
    };
  }
}

/**
 * ログオフする（POST /api/auth/logout）。
 */
export async function logout() {
  try {
    const response = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
