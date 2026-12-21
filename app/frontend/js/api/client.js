/**
 * ClickNote 95 バックエンド API クライアント
 * 同一オリジン（FastAPI 静的配信＋API）を前提に、Cookie 認証・ウォームアップ・
 * 練習記録・設定・練習メニュー・曲リスト API を 1 モジュールへ集約する。
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

/**
 * FastAPI 等のエラーレスポンス（文字列 detail / 422 配列 detail）を安全な文字列メッセージへ変換する。
 * @param {unknown} data
 * @param {string} fallback
 * @returns {string}
 */
export function extractErrorMessage(data, fallback) {
  if (!data || typeof data !== 'object') {
    return fallback;
  }
  const detail = data.detail;
  if (typeof detail === 'string' && detail.trim().length > 0) {
    return detail.trim();
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const messages = detail
      .map((item) => {
        if (typeof item === 'string') {
          return item.trim();
        }
        if (!item || typeof item !== 'object') {
          return '';
        }
        const msg = typeof item.msg === 'string' ? item.msg.trim() : '';
        const locParts = Array.isArray(item.loc)
          ? item.loc.filter((part) => part !== 'body').map((part) => String(part))
          : [];
        const field = locParts.length > 0 ? `${locParts.join('.')}: ` : '';
        return msg ? `${field}${msg}` : '';
      })
      .filter(Boolean);
    if (messages.length > 0) {
      return `入力内容を確認してください（${messages.join(' / ')}）`;
    }
  }
  if (typeof data.message === 'string' && data.message.trim().length > 0) {
    return data.message.trim();
  }
  return fallback;
}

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

/**
 * 練習記録を1セッション分送信する（POST /api/practice/records）。
 * client_session_id によりバックエンド側で冪等に登録される。
 *
 * @param {object} params
 * @param {string} params.clientSessionId
 * @param {number} params.durationSec
 * @param {string} params.recordedAt ISO8601 文字列
 * @param {string} [params.sourceType='FREE']
 * @param {boolean} [params.completed=true]
 * @param {boolean} [params.hasSkip=false]
 */
export async function createPracticeRecord({
  clientSessionId,
  durationSec,
  recordedAt,
  sourceType = 'FREE',
  completed = true,
  hasSkip = false,
}) {
  try {
    const response = await fetch('/api/practice/records', {
      method: 'POST',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        client_session_id: clientSessionId,
        duration_sec: durationSec,
        recorded_at: recordedAt,
        source_type: sourceType,
        completed: Boolean(completed),
        has_skip: Boolean(hasSkip),
      }),
    });
    const data = await safeParseJson(response);

    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        record: data?.record ?? null,
        duplicate: Boolean(data?.duplicate),
        summary: data?.summary ?? null,
      };
    }

    return {
      ok: false,
      status: response.status,
      message: data?.detail || '練習記録の保存に失敗しました。',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 今日の練習時間・連続日数などの練習サマリーを取得する（GET /api/practice/summary）。
 */
export async function getPracticeSummary() {
  try {
    const response = await fetch('/api/practice/summary', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        summary: data.summary ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      message: data?.detail || '練習サマリーの取得に失敗しました。',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 指定年月の日別練習時間一覧（月単位ヒートマップ用）を取得する（GET /api/practice/daily）。
 *
 * @param {object} params
 * @param {number} params.year 西暦年（例: 2026）
 * @param {number} params.month 月（1〜12）
 */
export async function getMonthlyPracticeDaily({ year, month }) {
  try {
    const url = `/api/practice/daily?year=${encodeURIComponent(year)}&month=${encodeURIComponent(month)}`;
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        daily: data,
      };
    }

    return {
      ok: false,
      status: response.status,
      message: data?.detail || '月別練習記録の取得に失敗しました。',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * ログインユーザーの保存済み設定を取得する（GET /api/settings）。
 */
export async function getUserSettings() {
  try {
    const response = await fetch('/api/settings', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        settings: data,
      };
    }

    return {
      ok: false,
      status: response.status,
      message: data?.detail || 'ユーザー設定の取得に失敗しました。',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * ログインユーザーの設定を更新保存する（PUT /api/settings）。
 *
 * @param {object} params
 * @param {string} params.clickSound クリック音種別（'electronic' | 'woodblock' | 'hihat'）
 * @param {number} params.clickVolume クリック音量（0〜100）
 * @param {number} params.drumVolume ドラム音量（0〜100）
 * @param {number} params.countInBars カウントイン小節数（0 | 1 | 2 | 4）
 */
export async function updateUserSettings({
  clickSound,
  clickVolume,
  drumVolume,
  countInBars,
}) {
  try {
    const response = await fetch('/api/settings', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        click_sound: clickSound,
        click_volume: clickVolume,
        drum_volume: drumVolume,
        count_in_bars: countInBars,
      }),
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        settings: data,
      };
    }

    return {
      ok: false,
      status: response.status,
      message: data?.detail || 'ユーザー設定の保存に失敗しました。',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

// ---------------------------------------------------------------------------
// 曲リスト API（Sprint 7: /api/songs）
// ---------------------------------------------------------------------------

/**
 * 登録済み曲一覧を取得する（GET /api/songs）。
 */
export async function listSongs() {
  try {
    const response = await fetch('/api/songs', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        songs: Array.isArray(data?.songs) ? data.songs : [],
      };
    }

    return {
      ok: false,
      status: response.status,
      songs: [],
      message: extractErrorMessage(data, '曲一覧の取得に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      songs: [],
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 曲を新規登録する（POST /api/songs）。
 * @param {object} payload
 */
export async function createSong(payload) {
  try {
    const response = await fetch('/api/songs', {
      method: 'POST',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        song: data.song ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      song: null,
      message: extractErrorMessage(data, '曲の登録に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      song: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 既存の曲を更新する（PUT /api/songs/{song_id}）。
 * @param {string} songId
 * @param {object} payload
 */
export async function updateSong(songId, payload) {
  try {
    const response = await fetch(`/api/songs/${encodeURIComponent(songId)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        song: data.song ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      song: null,
      message: extractErrorMessage(data, '曲の更新に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      song: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 曲を削除する（DELETE /api/songs/{song_id}）。
 * @param {string} songId
 */
export async function deleteSong(songId) {
  try {
    const response = await fetch(`/api/songs/${encodeURIComponent(songId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });

    if (response.status === 204 || response.ok) {
      return {
        ok: true,
        status: response.status,
      };
    }

    const data = await safeParseJson(response);
    return {
      ok: false,
      status: response.status,
      message: extractErrorMessage(data, '曲の削除に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

// ---------------------------------------------------------------------------
// 練習メニュー API（Sprint 7: /api/menus）
// ---------------------------------------------------------------------------

/**
 * 練習メニュー一覧サマリーを取得する（GET /api/menus）。
 */
export async function listMenus() {
  try {
    const response = await fetch('/api/menus', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        menus: Array.isArray(data?.menus) ? data.menus : [],
      };
    }

    return {
      ok: false,
      status: response.status,
      menus: [],
      message: extractErrorMessage(data, '練習メニュー一覧の取得に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      menus: [],
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 練習メニュー詳細を取得する（GET /api/menus/{menu_id}）。
 * @param {string} menuId
 */
export async function getMenu(menuId) {
  try {
    const response = await fetch(`/api/menus/${encodeURIComponent(menuId)}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        menu: data.menu ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      menu: null,
      message: extractErrorMessage(data, '練習メニュー詳細の取得に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      menu: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 練習メニューを新規作成する（POST /api/menus）。
 * @param {object} payload
 */
export async function createMenu(payload) {
  try {
    const response = await fetch('/api/menus', {
      method: 'POST',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        menu: data.menu ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      menu: null,
      message: extractErrorMessage(data, '練習メニューの作成に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      menu: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 練習メニューおよびステップを一括更新する（PUT /api/menus/{menu_id}）。
 * @param {string} menuId
 * @param {object} payload
 */
export async function updateMenu(menuId, payload) {
  try {
    const response = await fetch(`/api/menus/${encodeURIComponent(menuId)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        menu: data.menu ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      menu: null,
      message: extractErrorMessage(data, '練習メニューの更新に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      menu: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 練習メニューを複製する（POST /api/menus/{menu_id}/duplicate）。
 * @param {string} menuId
 */
export async function duplicateMenu(menuId) {
  try {
    const response = await fetch(`/api/menus/${encodeURIComponent(menuId)}/duplicate`, {
      method: 'POST',
      credentials: 'same-origin',
    });
    const data = await safeParseJson(response);

    if (response.ok && data) {
      return {
        ok: true,
        status: response.status,
        menu: data.menu ?? data,
      };
    }

    return {
      ok: false,
      status: response.status,
      menu: null,
      message: extractErrorMessage(data, '練習メニューの複製に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      menu: null,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}

/**
 * 練習メニューを削除する（DELETE /api/menus/{menu_id}）。
 * @param {string} menuId
 */
export async function deleteMenu(menuId) {
  try {
    const response = await fetch(`/api/menus/${encodeURIComponent(menuId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });

    if (response.status === 204 || response.ok) {
      return {
        ok: true,
        status: response.status,
      };
    }

    const data = await safeParseJson(response);
    return {
      ok: false,
      status: response.status,
      message: extractErrorMessage(data, '練習メニューの削除に失敗しました。'),
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: 'サーバーへ接続できませんでした。通信状態を確認してください。',
    };
  }
}
