/**
 * ClickNote 95 フロントエンド エントリーポイント
 * DOM構築完了後にウィンドウシェル（タブ・タスクバー等）とメイン画面を初期化する。
 */

import { initShell } from './ui/shell.js';
import { initMainScreen } from './ui/main-screen.js';
import { initAuthDialog } from './ui/auth-dialog.js';
import { initPracticeTracker } from './practice/practice-tracker.js';

document.addEventListener('DOMContentLoaded', () => {
  initShell();
  const practiceTracker = initPracticeTracker();

  initMainScreen({
    onPlaybackStart: ({ sourceType } = {}) => {
      practiceTracker.startSession({ sourceType });
    },
    onPlaybackStop: ({ completed } = {}) => {
      practiceTracker.stopSession({ completed });
    },
  });

  initAuthDialog({
    onAuthenticated: () => {
      practiceTracker.syncOnAuthenticated();
    },
  });
});
