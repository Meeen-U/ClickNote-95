/**
 * ClickNote 95 Windows 95 風ログオンダイアログ制御
 * - 起動時にバックエンドウォームアップ（/health）と認証確認（/api/auth/me）を実行
 * - 未ログイン時は Win95 風ログオンダイアログを表示
 * - ログオン成功時・ログオフ時のコールバック通知とスタートメニューのログオフ制御を提供
 */

import { getAuthStatus, login, logout, warmupBackend } from '../api/client.js';

export function initAuthDialog({ onAuthenticated } = {}) {
  const overlay = document.getElementById('auth-overlay');
  const form = document.getElementById('auth-login-form');
  const passwordInput = document.getElementById('auth-password');
  const submitBtn = document.getElementById('btn-auth-submit');
  const errorEl = document.getElementById('auth-error');
  const offlineBtn = document.getElementById('btn-auth-offline');
  const logoutBtn = document.getElementById('btn-start-logout');
  const userStatusEl = document.getElementById('auth-user-status');

  if (!overlay || !form || !passwordInput || !submitBtn) {
    return {
      show: () => {},
      hide: () => {},
    };
  }

  let isAuthenticated = false;

  const setError = (message) => {
    if (!errorEl) return;
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  };

  const setLoading = (loading) => {
    submitBtn.disabled = loading;
    passwordInput.disabled = loading;
    submitBtn.textContent = loading ? '確認中...' : 'OK';
  };

  const updateAuthUiState = (authenticated, userId = null) => {
    isAuthenticated = authenticated;
    if (logoutBtn) {
      logoutBtn.disabled = !authenticated;
      logoutBtn.hidden = !authenticated;
    }
    if (userStatusEl) {
      userStatusEl.textContent = authenticated
        ? `ログオン中 (${userId || 'owner'})`
        : '未ログオン';
    }
  };

  const showDialog = ({ allowOffline = false, message = '' } = {}) => {
    overlay.hidden = false;
    if (offlineBtn) {
      offlineBtn.hidden = !allowOffline;
    }
    setError(message);
    passwordInput.value = '';
    window.setTimeout(() => {
      passwordInput.focus();
    }, 0);
  };

  const hideDialog = () => {
    overlay.hidden = true;
    setError('');
    passwordInput.value = '';
  };

  // ダイアログ表示中は背後のメトロノームキーボードショートカットを誤爆させない
  overlay.addEventListener('keydown', (event) => {
    if (!overlay.hidden) {
      event.stopPropagation();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = passwordInput.value;
    if (!password) {
      setError('パスフレーズを入力してください。');
      passwordInput.focus();
      return;
    }

    setError('');
    setLoading(true);
    const result = await login(password);
    setLoading(false);

    if (result.ok) {
      updateAuthUiState(true, result.userId);
      hideDialog();
      if (typeof onAuthenticated === 'function') {
        onAuthenticated({ userId: result.userId });
      }
      return;
    }

    setError(result.message);
    passwordInput.select();
    passwordInput.focus();
  });

  if (offlineBtn) {
    offlineBtn.addEventListener('click', () => {
      hideDialog();
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await logout();
      updateAuthUiState(false, null);
      showDialog({ allowOffline: false, message: 'ログオフしました。' });
    });
  }

  // 起動シーケンス: ウォームアップを裏で開始しつつ認証状態を確認
  const bootstrapAuth = async () => {
    warmupBackend();
    const status = await getAuthStatus();
    if (status.authenticated) {
      updateAuthUiState(true, status.userId);
      hideDialog();
      if (typeof onAuthenticated === 'function') {
        onAuthenticated({ userId: status.userId });
      }
      return;
    }

    updateAuthUiState(false, null);
    if (status.offline) {
      // バックエンド未接続時はオフライン継続も選べる状態で通知
      showDialog({
        allowOffline: true,
        message: 'サーバーへ接続できません。オフラインでメトロノームのみ利用することもできます。',
      });
    } else {
      showDialog({ allowOffline: false });
    }
  };

  bootstrapAuth();

  return {
    show: showDialog,
    hide: hideDialog,
    isAuthenticated: () => isAuthenticated,
  };
}
