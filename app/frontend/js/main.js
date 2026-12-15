/**
 * ClickNote 95 フロントエンド エントリーポイント
 * DOM構築完了後にウィンドウシェル（タブ・タスクバー等）とメイン画面を初期化する。
 */

import { initShell } from './ui/shell.js';
import { initMainScreen } from './ui/main-screen.js';
import { initRecordsScreen } from './ui/records-screen.js';
import { initAuthDialog } from './ui/auth-dialog.js';
import { initPracticeTracker } from './practice/practice-tracker.js';

document.addEventListener('DOMContentLoaded', () => {
  const practiceTracker = initPracticeTracker();
  const recordsScreen = initRecordsScreen({ practiceTracker });

  initShell({
    onScreenChange: (screenKey) => {
      if (screenKey === 'records') {
        recordsScreen.refresh();
      }
    },
  });

  initMainScreen({
    onPlaybackStart: ({ sourceType } = {}) => {
      practiceTracker.startSession({ sourceType });
    },
    onPlaybackStop: ({ completed } = {}) => {
      practiceTracker.stopSession({ completed });
    },
  });

  initAuthDialog({
    onAuthenticated: async () => {
      await practiceTracker.syncOnAuthenticated();
      await recordsScreen.refresh();
    },
  });
});
