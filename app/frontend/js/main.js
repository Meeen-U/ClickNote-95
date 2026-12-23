/**
 * ClickNote 95 フロントエンド エントリーポイント
 * DOM構築完了後にウィンドウシェル（タブ・タスクバー等）とメイン画面を初期化する。
 */

import { initShell } from './ui/shell.js';
import { initMainScreen } from './ui/main-screen.js';
import { initMenuScreen } from './ui/menu-screen.js';
import { initRecordsScreen } from './ui/records-screen.js';
import { initSettingsDialog } from './ui/settings-dialog.js';
import { initAuthDialog } from './ui/auth-dialog.js';
import { initPracticeTracker } from './practice/practice-tracker.js';

document.addEventListener('DOMContentLoaded', () => {
  const practiceTracker = initPracticeTracker();
  const recordsScreen = initRecordsScreen({ practiceTracker });
  const menuScreen = initMenuScreen();
  let settingsDialog = null;
  let authDialog = null;

  const shell = initShell({
    onScreenChange: (screenKey) => {
      if (screenKey === 'records') {
        recordsScreen.refresh();
      } else if (screenKey === 'menu' && authDialog?.isAuthenticated()) {
        menuScreen.refresh();
      }
    },
  });

  const mainScreen = initMainScreen({
    onPlaybackStart: ({ sourceType } = {}) => {
      practiceTracker.startSession({ sourceType });
    },
    onPlaybackStop: ({ completed } = {}) => {
      practiceTracker.stopSession({ completed });
    },
    onVolumeChange: (volumePercent) => {
      settingsDialog?.syncClickVolumeFromMain(volumePercent);
    },
    onDrumVolumeChange: (volumePercent) => {
      settingsDialog?.syncDrumVolumeFromMain(volumePercent);
    },
  });

  settingsDialog = initSettingsDialog({
    mainScreen,
    onBeforeOpen: () => {
      shell.closeStartMenu();
    },
  });

  authDialog = initAuthDialog({
    onAuthenticated: async () => {
      await Promise.all([
        practiceTracker.syncOnAuthenticated().then(() => recordsScreen.refresh()),
        settingsDialog.loadFromServer(),
        menuScreen.loadData(),
      ]);
    },
  });
});
