# ClickNote 95 Sprint 0 実施記録（2026-12-04）

本資料は、Sprint 0（準備フェーズ）で実施した作業・確定した設計判断・技術的知見・次スプリントへの引き継ぎ事項を記録したものです。

---

## 1. Sprint 0 概要

- **フェーズ**: Sprint 0（準備：開発の土台作りと `tabCapture` 実現性確認）
- **実施日**: 2026-12-04
- **目標**: 開発の土台（リポジトリ・バックログ・CSS案Aの取り込み・ファイル構成確定）を整え、`tabCapture` で YouTube タブの音が取れるか確認する
- **結果**: **目標達成**（計画していた Issue #1〜#3 をすべて完了）

---

## 2. 完了した作業項目（Issue / PR）

| Issue | PR / ブランチ | 内容 | 結果 |
|---|---|---|---|
| **#1** | PR #20 (`docs/1-repo-setup` → `main` マージ済) | リポジトリ初期骨格の作成、`app/frontend`・`app/backend`・`extension` 分離構成、`.gitignore`（Python対応含む）、`README.md`、Issue/PRテンプレート整備、ラベル・マイルストーン・バックログ Issue（#1〜#19）登録 | 完了 |
| **#2** | PR #21 (`feature/2-win95-ui-shell` → `main` マージ済) | CSS抜き出し案A（`w95.css`［MIT著作権表示明記］＋Bootstrap v4.6.2 CSS）の取り込み、Windows 95風土台画面（デスクトップ青緑背景・PC向け2カラムメイン画面骨格・下部タスクバー・スタートメニュー・時計・狭い画面幅向け1カラム縦積み対応）、自作UIアイコン31種配置および組み込み | 完了 |
| **#3** | `spike/3-tab-capture-check`（検証結果記録のうえ Issue #3 クローズ） | Manifest V3 最小Chrome拡張で YouTube タブの音声を `tabCapture`＋`offscreen document` により取得し、スピーカー出力を維持しつつリアルタイム音量レベルを取得できるか実機確認 | 完了（実現可能を確認） |

---

## 3. Sprint 0 で新たに「決定」になった事項（2026-12-04）

仕様書（`docs/metronome-app-specification.md`）および開発スケジュール（`docs/development-schedule.md`）へ反映済みです。

1. **フォルダ・システム分離構成**
   - `app/frontend/`：Webアプリ画面（Windows 95風UI、Vanilla JS / ES Modules `type="module"`、ローカル簡易サーバー前提）
   - `app/backend/`：バックエンドAPI（Python / FastAPI 等）
   - `extension/`：YouTube BPM取得用 Chrome拡張（優先順位3、PC版Chrome用）
2. **データ保存・マルチデバイス運用（完全無料）**
   - PostgreSQL（Supabase / Neon 等のクラウド無料枠）＋ Python（FastAPI）＋ 個人用ログイン保護により、クラウド無料枠上でインターネット経由でどの端末からでも同じデータへアクセスできるようにする。
3. **対応端末とレスポンシブ基本方針**
   - PC（決定済みの2カラムレイアウト＋Chrome拡張連携）に加え、スマートフォン・タブレットからも利用できるようにする。
   - 狭い画面幅（899px以下）ではウィンドウ枠を画面幅いっぱいにフィットさせ、メイン画面の2カラムを **1カラム縦積み（上に演奏用、下に設定グループ）** とする。
4. **画面全体の土台（仕様書 第5.1〜5.3節）**
   - 青緑のデスクトップ背景、左側の取得済みバッジ縦並び領域、メインウィンドウ（ウィンドウ内タブ切替）、下部固定のタスクバー風バー（スタート風ボタン・画面切替ボタン・今日の練習時間＆連続日数・時計）を採用。
5. **バックログ・リポジトリ運用**
   - GitHub プライベートリポジトリ（`Meeen-U/ClickNote-95`）の Issue＋ラベル（`priority-1`〜`3`, `feature`/`bug`/`spike`/`docs`, `sprint-0`〜`13`）＋マイルストーン（`Sprint 0`, `v0.1`, `v0.2`, `v0.3`, `v1.0`）で管理。
   - `main` へ直接コミットせず、作業ブランチ → PR（Squash and merge）で取り込む。

---

## 4. 技術的知見・引き継ぎ事項（今後のスプリント向け）

### 4.1 Chrome拡張 `tabCapture` 検証の知見（優先順位3 / Sprint 10 向け）
- `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` を使ってサイドパネルを開いただけでは、`tabCapture` 用の `activeTab` 権限が対象タブへ付与されず、`Extension has not been invoked for the current page` エラーが発生することを確認した。
- **`openPanelOnActionClick: false`** に設定し、**`chrome.action.onClicked` ハンドラ内で同期的に `chrome.sidePanel.open()` を呼び出しつつ `chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })` を実行する**ことで、確実に `activeTab` が付与されて動作する（仕様書 D2 のフローとも一致）。
- `offscreen document` 内で `MediaStreamAudioSourceNode -> AnalyserNode -> audioContext.destination` を接続することで、タブ音声を取得しながらスピーカーから YouTube の音がそのまま聞こえることを実機確認済み。
- `chrome://` 等のブラウザ内部ページはキャプチャ不可のため、YouTube タブを表示した状態で拡張アイコンをクリックする案内・エラー表示を設けること。

### 4.2 フロントエンド CSS 抜き出し案A（優先順位1〜2 向け）
- `themesberg/windows-95-ui-kit` の元 `w95.css` 先頭には MIT 著作権表示が入っていなかったため、リポジトリの `LICENSE` 全文（`Copyright (c) 2019 Themesberg`）を `app/frontend/css/w95.css` 先頭に明記済み。
- 存在しないキット用フォント参照（`../fonts/w-95-sans-serif.*`）を除去し、端末標準フォント（Tahoma / MS UI Gothic 系）で表示している。
- 自作ドット絵UIアイコン一式（31種：`.svg` / `.png` / `-256.png`）が `app/frontend/img/` に揃っているため、今後の画面実装でも統一して活用する。

### 4.3 開発環境・Git 運用メモ
- エージェントの実行環境から `git push` を実行すると `github.com:443` 接続がタイムアウトする事象が発生したため、**コミットまではローカルで実施し、`git push` は手元のターミナルから実行 → `gh` コマンドで PR 作成** の流れが最も確実。

---

## 5. 残っている未決定事項と確認タイミング

以下の未決定事項は勝手に決めず、該当スプリントの着手前に確認して確定します。

| 確認タイミング | 未決定事項 |
|---|---|
| Sprint 1〜2 着手前 | クリック正確さの許容誤差目標、キーボードショートカット案（スペース／上下キー／Tキー）の採否 |
| Sprint 4 着手前 | クラウド無料ホスティング先（フロントエンド／FastAPI／PostgreSQL）の具体選定、個人用ログイン保護の具体方式、一時的なローカルキャッシュ併用の有無 |
| Sprint 5 着手前 | 記録画面・設定ダイアログの詳細レイアウト（PC・スマホ表示含む） |
| Sprint 6 着手前 | ドラムのジャンル（後で決めることが決定済み） |
| Sprint 7 着手前 | 練習メニュー一覧・ステップ編集画面のレイアウト、サンプルプリセット案1「今夜の15分」の採否 |
| Sprint 8〜9 着手前 | 練習実行画面・記録ダイアログ・結果ウィンドウ・バッジ詳細／取得時通知ダイアログの細部 |
| Sprint 10〜11 着手前 | Chrome拡張と本体の具体的な接続方式（`externally_connectable` 等）、YouTube連携ウィンドウのレイアウト |

---

## 6. 振り返り（Sprint 0）

- **続けること（Keep）**: 未決定事項を着手前に確認してから実装する進め方、小さな検証（`tabCapture` の Spike）を本実装前に行うこと、1項目＝1PR の丁寧な履歴管理。
- **やめること／見直すこと（Problem）**: 初期時点で `localStorage` 単独前提のまま進めた後にバックエンド構成へ変更したため、今後も構成に影響する前提は早めにすり合わせる。
- **試すこと（Try）**: Sprint 1 からは実装したメトロノームを実際のベース練習で毎日使って確認（ドッグフーディング）し、気づいた操作感を次の Issue にフィードバックする。

---

## 7. 次スプリント（Sprint 1：優先順位1）の予定

- **目標**: クリックが正確に鳴り、拍インジケーターを見ながらベース練習できる状態にする
- **対象 Issue**: **Issue #4**「BPMを指定して正確なクリック音を再生・停止し拍を目視確認できるようにする」（`feature`, `priority-1`, `sprint-1`, Milestone: `v0.1`）
- **着手前の確認項目**: クリック音の基本仕様（音色・許容誤差の目安・カウントインの初期挙動）
