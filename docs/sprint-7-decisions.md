# ClickNote 95 Sprint 7 設計決定事項（2026-12-21確定）

Sprint 7（優先順位2・Issue #12：練習メニュー［M1〜M10］・曲ごとのBPM／キー保存）の着手前に確定した設計方針・DBスキーマ・合計時間計算ルール・API契約をまとめたドキュメントです。

---

## 1. 画面レイアウト・レスポンシブ方針（決定）

練習メニュータブ（`#panel-menu`）内で以下のサブビューを切り替える構成とする（初回実装は本案で進める）。

- **練習メニュー一覧ビュー**:
  - 上部に **「新規メニュー作成」** ボタン、および **曲管理（曲リスト）** への導線（Win95風サブタブ／切り替えバー、または一覧内セクションで整理）を配置する。
  - 各メニューカード／行に **「メニュー名・ステップ数・合計時間」** を表示する。
  - 各メニューの操作ボタンは **`編集` / `複製` / `削除` / `実行`** とする（`実行` は Sprint 8 実装予定のため `disabled` とし、案内ツールチップ／注記を表示する）。
- **ステップ編集ビュー**:
  - 上部に **メニュー名入力欄**・**合計時間の自動計算表示（常に秒まで表示、例: `5分30秒`）**・**`保存` / `キャンセル`** ボタンを配置する。
  - 本文レイアウト:
    - **PC**: 2 カラム構成（左カラム＝ステップ一覧＋`追加` / `複製` / `削除` / `上へ` / `下へ`、右カラム＝選択中ステップの M1〜M10 編集フォーム）。
    - **スマートフォン・タブレット（狭幅、`max-width: 768px` 等）**: 1 カラム縦積み。
- **曲リスト（BPM・キー管理）ビュー／モーダル**:
  - 曲の **追加・編集・削除** ができる（曲名、原曲BPM、キー［自由入力＋`<datalist>` 候補サジェスト］）。
  - 任意の YouTube 動画ID（`youtube_video_id`）・頭拍オフセット（`beat_offset_ms`）は Sprint 11 用の将来項目として DB に先行保持し、UI では非表示または折りたたみ任意とする。
- **レスポンシブ・UI規約**:
  - 320px〜480px の狭幅画面でも横スクロール不要で操作できるようにする。
  - Windows 95 風 UI で統一し、`w95.css` との詳細度干渉に注意して `app.css` 側で調整する。
  - 練習時間の表示は Sprint 5 規約に統一し、1分以上も常に秒まで表示する（例: `0秒`、`45秒`、`5分30秒`、`1時間0分0秒`）。

---

## 2. サンプルプリセット案1「今夜の15分」（不採用確定）

- サンプルプリセット案1「今夜の15分」は **入れない（不採用）** で確定する。
- 初回起動時の練習メニュー一覧は空状態（0件）から始まり、ユーザーが「新規メニュー作成」から自分で組み立てる。

---

## 3. 曲ごとの BPM・キー保存（案B で確定）

- **`song` テーブルを Sprint 7 で先行新設**し、独立主キー `song_id`（UUID文字列）を採用する（YouTube 動画ID未登録の曲も登録でき、Sprint 11 で YouTube 連携と接続できる設計）。
- **キーの入力形式**:
  - **自由入力**（最大 64 文字、例: `C`, `Ebm`, `ドロップD` など）とし、`<datalist>` によるよく使うキー候補サジェストを提供する。
- **ステップとの紐づけ**:
  - `practice_step` に任意の `song_id`（FK `song.song_id`, `ON DELETE SET NULL`, nullable）を持たせ、ステップ編集画面で登録済みの曲を任意選択できる。
  - 曲を選択してもステップの BPM やステップ名は **自動で上書きしない**（ユーザーの明示操作による反映または任意参照とする。「曲のBPMを反映」等の補助ボタンや参照表示は可）。

---

## 4. DB スキーマ・ステップ変数 M1〜M10 完全仕様（決定）

全テーブルに `user_id` カラムを保持し、将来のマルチユーザー化に備える（既存 `practice_record`・`user_settings` と同方針）。

### 4.1 `song` テーブル（新設）

| カラム | 型 | 制約・デフォルト | 備考 |
| :--- | :--- | :--- | :--- |
| `song_id` | String(36) | PK (UUID) | 独立主キー |
| `user_id` | String(64) | NOT NULL, INDEX | 所有ユーザーID |
| `title` | String | NOT NULL | 曲名 |
| `confirmed_bpm` | Integer | NOT NULL, `20〜300` | 原曲／確定BPM |
| `musical_key` | String(64) | NULLABLE | キー（自由入力、最大64文字） |
| `youtube_video_id` | String | NULLABLE, INDEX | Sprint 11 用（将来項目） |
| `beat_offset_ms` | Integer | NOT NULL, default `0` | Sprint 11 用（頭拍オフセット ms） |
| `created_at` | DateTime(tz) | NOT NULL | 作成日時（UTC） |
| `updated_at` | DateTime(tz) | NOT NULL | 更新日時（UTC） |

### 4.2 `practice_menu` テーブル（新設）

| カラム | 型 | 制約・デフォルト | 備考 |
| :--- | :--- | :--- | :--- |
| `menu_id` | String(36) | PK (UUID) | メニューID |
| `user_id` | String(64) | NOT NULL, INDEX | 所有ユーザーID |
| `name` | String(100) | NOT NULL, `1〜100文字` | メニュー名 |
| `total_duration_sec` | Integer | NOT NULL | 合計秒数（サーバー側でも再計算して保存） |
| `created_at` | DateTime(tz) | NOT NULL | 作成日時（UTC） |
| `updated_at` | DateTime(tz) | NOT NULL | 更新日時（UTC） |

### 4.3 `practice_step` テーブル（新設：M1〜M10＋曲紐づけ）

共通カラム:

| カラム | 型 | 制約・デフォルト | 備考 |
| :--- | :--- | :--- | :--- |
| `step_id` | String(36) | PK (UUID) | ステップID |
| `menu_id` | String(36) | FK `practice_menu.menu_id`, `ON DELETE CASCADE`, NOT NULL, INDEX | 所属メニューID |
| `user_id` | String(64) | NOT NULL, INDEX | 所有ユーザーID |
| `sort_order` | Integer | NOT NULL | 並び順（0始まり連番） |
| `song_id` | String(36) | FK `song.song_id`, `ON DELETE SET NULL`, NULLABLE | 曲紐づけ（案B・任意） |

ステップ変数 M1〜M10 カラム（Sprint 3・Sprint 6 拡張含む）:

| 変数 | カラム | 型 | 許容値・制約・デフォルト |
| :--- | :--- | :--- | :--- |
| **M1** | `name` | String(100) | NOT NULL、`1〜100文字` |
| **M1** | `memo` | String(500) | NOT NULL、default `""`、最大 `500文字` |
| **M2** | `duration_type` | String | `"TIME"` \| `"BARS"` |
| **M2** | `duration_value` | Integer | `TIME`: 秒 `1〜3600` ／ `BARS`: 小節数 `1〜512` |
| **M3** | `bpm_mode` | String | `"FIXED"` \| `"TRAINER"` |
| **M3** | `bpm_fixed` | Integer | `20〜300`、default `120` |
| **M3** | `bpm_start` | Integer | `20〜299`、default `80`（`bpm_start < bpm_end`） |
| **M3** | `bpm_end` | Integer | `21〜300`、default `120`（`bpm_start < bpm_end`） |
| **M3** | `bpm_step` | Integer | `1〜100`、default `4` |
| **M3** | `bpm_interval_unit` | String | `"bars"` \| `"seconds"`、default `"bars"` |
| **M3** | `bpm_interval_value` | Integer | `bars`: `1〜64` ／ `seconds`: `5〜600`、default `4` |
| **M4** | `time_signature` | String | `"2/4"` \| `"3/4"` \| `"4/4"` \| `"5/4"` \| `"6/8"` \| `"7/8"`、default `"4/4"` |
| **M4** | `accent_beats` | JSON文字列 or 配列 | 各要素 `1..拍数` の重複なし昇順（例: `[1]`）。空配列＝ノーアクセント可 |
| **M5** | `subdivision` | String | `"quarter"` \| `"eighth"` \| `"sixteenth"` \| `"triplet"`、default `"quarter"`（`6/8`・`7/8` では `quarter` 不可→`eighth`） |
| **M5** | `swing_percent` | Integer | `0〜100`、default `0` |
| **M6** | `mute_enabled` | Boolean | NOT NULL、default `false` |
| **M6** | `mute_sound_bars` | Integer | `1〜64`、default `2` |
| **M6** | `mute_silent_bars` | Integer | `1〜64`、default `2` |
| **M7** | `drum_enabled` | Boolean | NOT NULL、default `false` |
| **M7** | `drum_pattern` | String | 既存40パターンID（`docs/sprint-6-decisions.md` 参照）、default `"8beat_1"` |
| **M7** | `drum_volume` | Integer | `0〜100`、default `80` |
| **M7** | `drum_fill_interval` | Integer | `0` \| `4` \| `8` \| `16`、default `4` |
| **M7** | `drum_humanize` | Integer | `0〜100`、default `0` |
| **M7** | `drum_click_overlay` | Boolean | NOT NULL、default `false` |
| **M8** | `repeat_count` | Integer | `1〜99`、default `1` |
| **M9** | `record_max_bpm` | Boolean | NOT NULL、default `false` |
| **M9** | `record_success_count` | Boolean | NOT NULL、default `false` |
| **M10** | `is_rest` | Boolean | NOT NULL、default `false`（休憩ステップ時は M3〜M7 等の音声項目をフォーム上で無効化・グレーアウト可。長さ・繰り返し・メモのみ有効） |

### 4.4 既存テーブルとの互換

- 既存 `practice_record` の `menu_id` / `step_id` は Sprint 8 連携を妨げないよう、現時点では互換維持（nullable、外部キー制約なし）とする。

---

## 5. 合計時間の自動計算ルール（フロント・バックエンド共通純粋計算・決定）

バックエンドを正（Single Source of Truth）として保存時に再計算・上書きし、フロントエンドも編集中のリアルタイム表示に同一の計算式を使用する。

1. **1 ステップの 1 周分所要秒数 `single_duration_sec`**:
   - **`duration_type == "TIME"`**:
     - `single_duration_sec = duration_value`（秒）
   - **`duration_type == "BARS"`**:
     - 拍子から 1 小節あたりの 4 分音符換算拍数 `quarter_beats_per_bar` を算出する（4 分音符＝BPM 基準のため）:
       - `2/4` → `2`、`3/4` → `3`、`4/4` → `4`、`5/4` → `5`、`6/8` → `3`、`7/8` → `3.5`
     - `is_rest == true` または `bpm_mode == "FIXED"`:
       - `single_duration_sec = bars * quarter_beats_per_bar * 60 / bpm_fixed`
     - `bpm_mode == "TRAINER"`:
       - ステップ開始時から `bpm_start` → `bpm_end` へ `bpm_step` 刻み（最終値 `bpm_end` で頭打ち）で昇速する際の各小節の所要秒数を累積計算し、`BARS` モードでは指定小節数分ちょうどを合算する。
       - **`bpm_interval_unit == "bars"`**: 指定小節（`bpm_interval_value`）ごとに昇速する。
       - **`bpm_interval_unit == "seconds"`**: 現在の BPM 段階での経過秒数が `bpm_interval_value` 秒以上に達した次の小節頭で昇速する。
2. **ステップ合計秒数**:
   - `step_duration_sec = single_duration_sec * repeat_count`
3. **メニュー合計秒数 `total_duration_sec`**:
   - 全ステップの `step_duration_sec` を浮動小数点で合算し、最後に四捨五入した整数秒とする。
   - **丸め規則（2026-12-21 実装確定）**: Python 標準 `round()` の偶数丸めではなく、JavaScript `Math.round()` と同一の四捨五入（`math.floor(total + 0.5 + 1e-9)`、`2.5 → 3`）を採用し、フロントエンド・バックエンドで計算結果を完全一致させている。
4. **表示形式**:
   - Sprint 5 規約に統一し、常に秒まで表示する（例: `5分30秒`、`0秒`、`5分0秒`）。

---

## 6. バックエンド API 契約（Sprint 7 追加分・決定）

全エンドポイントは既存の `Depends(get_current_user)` で保護し、`user_id` 単位でデータを分離する。保存操作は Sprint 4 の軽量ハイブリッド方針に従い、シンプルな API 直結（ローディング／エラー表示）とする。

### 6.1 練習メニュー API（`/api/menus`）

| メソッド | パス | 内容 | ステータス |
| :--- | :--- | :--- | :---: |
| `GET` | `/api/menus` | ログインユーザーのメニュー一覧サマリー（`menu_id`, `name`, `step_count`, `total_duration_sec`, `created_at`, `updated_at`、更新日時降順） | `200` |
| `GET` | `/api/menus/{menu_id}` | メニュー詳細（`steps` を `sort_order` 昇順で含む。存在しない・他ユーザーなら `404`） | `200` / `404` |
| `POST` | `/api/menus` | メニュー作成（`name` + `steps` 配列［`0〜50件`］、合計時間自動計算） | `201` |
| `PUT` | `/api/menus/{menu_id}` | メニュー名および `steps` 一括更新（トランザクション内で既存ステップを差し替え、`sort_order` を `0..n-1` で正規化、合計時間再計算） | `200` / `404` |
| `POST` | `/api/menus/{menu_id}/duplicate` | メニューと全ステップを複製（名前末尾に「 `(コピー)`」を付与、重複可・100文字以内へ切り詰め） | `201` / `404` |
| `DELETE` | `/api/menus/{menu_id}` | メニュー削除（カスケードでステップ削除） | `204` / `404` |

### 6.2 曲リスト API（`/api/songs`）

| メソッド | パス | 内容 | ステータス |
| :--- | :--- | :--- | :---: |
| `GET` | `/api/songs` | ログインユーザーの曲一覧（更新日時降順） | `200` |
| `POST` | `/api/songs` | 曲登録（`title`, `confirmed_bpm`, `musical_key?`, `youtube_video_id?`, `beat_offset_ms?`） | `201` |
| `PUT` | `/api/songs/{song_id}` | 曲更新 | `200` / `404` |
| `DELETE` | `/api/songs/{song_id}` | 曲削除（紐づくステップの `song_id` は `NULL` になる） | `204` / `404` |

---

## 7. 実装・クロスレビューで確定した細部事項（決定・2026-12-21実装済）

実装および Dev A ⇄ Dev B の相互クロスレビュー＆修正（`pytest` 49件＋`node:test` 153件＝計 202件全パス）を通じて確定・反映した細部仕様は以下の通りである。

1. **丸め規則の統一**: 第5章の通り、Python 側も `math.floor(total + 0.5 + 1e-9)` を用い、JavaScript `Math.round()` と同一の四捨五入（`2.5 → 3`）へ統一。
2. **曲管理（曲リスト）UI の配置**: `#panel-menu` 上部の Win95 風サブタブ（`メニュー一覧` / `曲リスト`）で切り替える構成とする。
3. **`youtube_video_id` / `beat_offset_ms` の UI 表示と API 更新保護**:
   - 曲リスト UI では非表示とする。
   - `PUT /api/songs/{song_id}` では `model_fields_set` を用いてリクエストに含まれる項目のみ更新し、省略時は既存値を維持・明示的な `null` 送信時はクリアする。フロントエンドも既存値を引き継いで送信する。
4. **ステップ編集時の M7（ドラムパターン）と M4（拍子）の連動**:
   - Sprint 6 のメイン画面と同様に、ドラム ON 中のパターン選択で拍子を自動連動し、拍子変更で非互換パターンとなった場合は自動切替する。
5. **文字数上限・範囲・エラーコード・物理格納形式**:
   - `song.title`: `1〜200文字`（前後の空白 strip 後に空文字列は拒否）。
   - `song.youtube_video_id`: 最大 `64文字`（任意、空は `None`）。
   - `song.beat_offset_ms`: 整数 `-60000〜60000`（デフォルト `0`）。
   - `POST /api/menus`・`PUT /api/menus/{menu_id}` で不正または他ユーザーの `song_id` が指定された場合: `400 Bad Request`（`PUT` は旧ステップ削除前に検証して元データを保全する）。
   - `accent_beats`: SQLite / PostgreSQL 互換の `Text`（JSON 文字列）で格納し、API 入出力は `list[int]` とする。
   - SQLite 接続時に `PRAGMA foreign_keys=ON` を有効化し、`ON DELETE CASCADE` / `ON DELETE SET NULL` を保証する。
6. **テンポトレーナーの単位切替時 UI 初期値**: `bpm_interval_unit` を `seconds` に切り替えた際は `30`、`bars` に切り替えた際は `4` を初期補完する。
7. **無効項目バリデーション整合**: `is_rest: true` 時（M3・M6）、`bpm_mode: "FIXED"` 時（トレーナー専用項目）、`mute_enabled: false` 時（M6 数値）は、フロントエンドの保存バリデーションをスキップして無効項目による保存ブロックを防ぎ、シリアライズ時に安全値へ補正する。
8. **複製時の名称切り詰め統一**: メニュー複製・ステップ複製ともに、元名前側を切り詰めて末尾に ` (コピー)` を残す（最大 `100文字`）。
9. **狭幅 iOS Safari 配慮**: `@media (max-width: 480px)` 内で Sprint 7 入力要素の `font-size` を `16px` とし、フォーカス時の自動ズームを防止する。
