/**
 * ClickNote 95 フロントエンド エントリーポイント
 * DOM構築完了後にウィンドウシェル（タブ・タスクバー等）とメイン画面を初期化する。
 */

import { initShell } from './ui/shell.js';
import { initMainScreen } from './ui/main-screen.js';
import { initAuthDialog } from './ui/auth-dialog.js';

document.addEventListener('DOMContentLoaded', () => {
  initShell();
  initMainScreen();
  initAuthDialog();
});
