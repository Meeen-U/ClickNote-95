# ClickNote 95 仕様パッケージ（メトロノームアプリ、2026-12-04時点）

他の開発用エージェントに共有するための仕様一式です。アプリ自体の開発はまだ開始していません。

## 読み方

1. まず `metronome-app-specification.md`（仕様書、14章＋付録）を読む
2. 図は `diagrams/` 配下。各図にMermaidテキスト（.mmd）とPNG画像がある
3. 仕様書と図の「決定」と「提案・未決定」を混同しない

## ファイル一覧

- `metronome-app-specification.md` — 仕様書本体
- `diagrams/use-case.mmd` / `.png` — ユースケース図
- `diagrams/screen-transition.mmd` / `.png` — 画面遷移図
- `diagrams/architecture.mmd` / `.png` — アーキテクチャ図
- `diagrams/state-metronome.mmd` / `.png` — 状態遷移図（メトロノーム）
- `diagrams/state-practice-execution.mmd` / `.png` — 状態遷移図（練習実行）
- `diagrams/state-bpm-detection.mmd` / `.png` — 状態遷移図（BPM判定）
- `diagrams/sequence-youtube-bpm.mmd` / `.png` — シーケンス図（YouTube BPM取得）
- `diagrams/activity-practice.mmd` / `.png` — アクティビティ図（練習セッション）
- `diagrams/er-diagram.mmd` / `.png` — E-R図
- `diagrams/class-diagram.mmd` / `.png` — クラス図

## 作る優先順位

1. メトロノーム＋テンポトレーナー＋消音小節＋拍子／アクセント＋練習時間管理＋ストリーク／ヒートマップ
2. ドラムのグルーヴ＋練習メニュー／セットリスト＋バッジ
3. YouTube連携（Chrome拡張、tabCapture）

## 守ってほしい制約

- ベース特化。チューナー機能は完全に不要
- 報酬はバッジ形式（候補1〜12、判定ルールは仕様書4.10）
- 練習メニューはユーザーが自由に組み立てる形。ステップ変数M1〜M10を全部入れる（仕様書4.8）
- YouTubeのBPM取得はChrome拡張でYouTubeタブの音を内部取得する。細部D1〜D10（仕様書8.1）。音声自体は本体へ送らない・保存しない
- フロントエンドはWindows 95風。themesberg/windows-95-ui-kit からCSSだけ抜き出す案A（w95.css＋Bootstrap 4のCSS、JSは自前のVanilla JS）。MITの著作権表示はCSSファイル内に残す
- ロゴや画像はキットのものを使わず、雰囲気だけ模倣して自作する
- 今のところ公開する予定はない。有料の素材・フォント・サービスは使わず、お金はかけない
- 最小限の版を指す英字3文字の用語は使わず、「優先順位」で書く
- デスクトップ背景には取得済みバッジだけを左側に縦並びで表示する。メイン画面はPC前提の2カラム（左が演奏用、右が設定グループ）

## 未決定（勝手に決めないでください）

- 開発を始める時期
- ドラムのジャンル（後で決めることが決定済み）
- Chrome拡張と本体の接続の具体方式（開発時に確定）
- 画面構成・遷移の全体案、ファイル構成案、サンプルプリセット案1「今夜の15分」、バッジ詳細ダイアログなどの細部、メイン以外の画面のレイアウト（いずれも提案のまま）

## 共有時に貼る依頼文（コピペ用）

```text
添付の仕様パッケージ（仕様書 metronome-app-specification.md と diagrams/ の図10種）を読んでください。
ソフト名は「ClickNote 95」です。ベース特化のメトロノームアプリの仕様です。まず仕様書を通読し、「決定」と「提案・未決定」を区別してください。
未決定事項（開発時期、ドラムのジャンル、拡張と本体の接続方式、メイン以外の画面レイアウトなど）は勝手に決めず、確認してから進めてください。
作る優先順位は1→2→3の順です。フロントエンドはWindows 95風で、CSSだけ抜き出す案A、JSはVanilla JS、画像は自作、お金はかけない、が制約です。
最小限の版を指す英字3文字の用語は使わず、「優先順位」で書いてください。
```
