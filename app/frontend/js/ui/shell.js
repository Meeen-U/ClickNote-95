/**
 * ClickNote 95 ウィンドウシェル（タブ・タスクバー・スタートメニュー・時計）の制御
 */

const SCREEN_LABELS = {
  main: 'メイン',
  menu: '練習メニュー',
  records: '記録',
};

/**
 * ウィンドウシェルを初期化する。
 *
 * @param {object} [options]
 * @param {(screenKey: string) => void} [options.onScreenChange] 画面切替時に呼ばれるコールバック
 * @returns {{ switchScreen: (screenKey: string) => void, getCurrentScreen: () => string }}
 */
export function initShell({ onScreenChange } = {}) {
  const titleScreenEl = document.getElementById('window-title-screen');
  const startBtn = document.getElementById('btn-start');
  const startMenu = document.getElementById('start-menu');
  const clockEl = document.getElementById('taskbar-clock');
  let currentScreen = 'main';

  const switchScreen = (screenKey) => {
    if (!SCREEN_LABELS[screenKey]) {
      return;
    }

    currentScreen = screenKey;

    // パネル表示切替
    for (const key of Object.keys(SCREEN_LABELS)) {
      const panel = document.getElementById(`panel-${key}`);
      if (panel) {
        panel.hidden = key !== screenKey;
        panel.classList.toggle('is-active', key === screenKey);
      }

      const tab = document.getElementById(`tab-${key}`);
      if (tab) {
        const active = key === screenKey;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', String(active));
      }
    }

    // タスクバーボタンのアクティブ状態同期
    document.querySelectorAll('.cn95-task-btn[data-screen-target]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.screenTarget === screenKey);
    });

    // タイトルバーの画面名更新
    if (titleScreenEl) {
      titleScreenEl.textContent = SCREEN_LABELS[screenKey];
    }

    closeStartMenu();
    onScreenChange?.(screenKey);
  };

  const closeStartMenu = () => {
    if (!startMenu || !startBtn) return;
    startMenu.hidden = true;
    startBtn.setAttribute('aria-expanded', 'false');
  };

  const toggleStartMenu = () => {
    if (!startMenu || !startBtn) return;
    const willOpen = startMenu.hidden;
    startMenu.hidden = !willOpen;
    startBtn.setAttribute('aria-expanded', String(willOpen));
  };

  // 画面切り替えトリガー（タブ・タスクバー・スタートメニュー・下段ボタン）
  document.querySelectorAll('[data-screen-target]').forEach((el) => {
    el.addEventListener('click', () => {
      switchScreen(el.dataset.screenTarget);
    });
  });

  // スタートメニュー開閉
  if (startBtn && startMenu) {
    startBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleStartMenu();
    });

    document.addEventListener('click', (event) => {
      if (!startMenu.hidden && !startMenu.contains(event.target) && event.target !== startBtn) {
        closeStartMenu();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !startMenu.hidden) {
        closeStartMenu();
        startBtn.focus();
      }
    });
  }

  // タスクバー時計（端末タイムゾーン基準）
  const updateClock = () => {
    if (!clockEl) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    clockEl.textContent = `${hh}:${mm}`;
  };

  updateClock();
  window.setInterval(updateClock, 15000);

  return {
    switchScreen,
    getCurrentScreen: () => currentScreen,
    closeStartMenu,
  };
}
