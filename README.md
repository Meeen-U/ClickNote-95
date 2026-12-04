# ClickNote 95

エレキベース練習者向けの Windows 95 風メトロノームアプリです。  
コンセプトは **「曲に合わせて練習して、続くアプリ」** です。

> 現時点では個人利用専用であり、外部公開の予定はありません。

## 特徴・作る優先順位

開発は以下の優先順位 1 → 2 → 3 の順に進めます。

1. **優先順位1（土台）**
   - 正確なメトロノーム（Web Audio API 先読みスケジューリング）、テンポトレーナー、消音小節、拍子・アクセント・細分・スウィング、練習時間管理、ストリーク／ヒートマップ
2. **優先順位2（メニュー・報酬）**
   - ドラムのグルーヴ、自由組み立て式の練習メニュー／セットリスト（ステップ変数 M1〜M10、曲ごとのBPM・キー保存）、自作SVGバッジ（1〜12）
3. **優先順位3（YouTube連携）**
   - Chrome拡張（`tabCapture`）でYouTubeタブからBPM・頭拍を推定して本体へ連携（音声自体は本体へ送らない・保存しない）

※チューナー機能および録音タイミング可視化は対象外です。

## 技術スタック・制約

- **UI / CSS**: Windows 95 風（`themesberg/windows-95-ui-kit` から CSS のみ抜き出す案A：`w95.css` + Bootstrap 4 CSS。MIT 著作権表示を CSS 内に保持）
- **JavaScript**: 自前の Vanilla JS（ES Modules / `type="module"`、jQuery やキット付属 JS は不使用）
- **画像・アイコン**: すべて自作（SVG / CSS / ピクセルアート。キットの画像や商標ロゴは不使用）
- **データ保存**: `localStorage`（サーバーなし・完全無料）
- **コスト**: 有料の素材・フォント・外部サービスは一切使用しない

## ディレクトリ構成

```text
ClickNote-95/
├── css/            # スタイルシート（bootstrap.min.css, w95.css, app.css）
├── js/             # Vanilla JS モジュール（ES Modules）
├── img/            # 自作アイコン・バッジ画像（clicknote95-icon-256.png 等）
├── extension/      # YouTube BPM取得用 Chrome拡張（優先順位3）
├── docs/           # 仕様書・設計図・開発スケジュール・GitHub運用マニュアル
│   └── diagrams/   # Mermaid図（.mmd）および画像（.png）
└── index.html      # Webアプリ本体エントリーポイント（Sprint 0で追加予定）
```

## ローカルでの動かし方

ES Modules（`<script type="module">`）を使用するため、`file://` の直接オープンではなくローカルの簡易 HTTP サーバー経由で開きます。

```powershell
# Python が入っている場合の例（リポジトリ直下で実行）
python -m http.server 8000
```

起動後、ブラウザで `http://localhost:8000/` を開きます（VS Code の Live Server 拡張などでも同様に動作します）。

## ドキュメント

- [仕様パッケージ案内 (`docs/README.md`)](docs/README.md)
- [仕様書本体 (`docs/metronome-app-specification.md`)](docs/metronome-app-specification.md)
- [開発スケジュール (`docs/development-schedule.md`)](docs/development-schedule.md)
- [GitHub運用マニュアル (`docs/github-operation-manual.md`)](docs/github-operation-manual.md)
