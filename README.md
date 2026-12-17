# ClickNote 95

エレキベース練習者向けの Windows 95 風メトロノームアプリです。  
コンセプトは **「曲に合わせて練習して、続くアプリ」** です。

クラウドの無料枠（フロントエンド＋Pythonバックエンド＋PostgreSQL）に配置し、個人用ログイン保護のもとで **PC・スマートフォン・タブレットのどの端末からでも同じ練習記録・メニューにアクセス** できるようにします。

> 現時点では個人利用専用であり、一般公開の予定はありません。

## 特徴・作る優先順位

開発は以下の優先順位 1 → 2 → 3 の順に進めます。

1. **優先順位1（土台）**
   - 正確なメトロノーム（Web Audio API 先読みスケジューリング）、テンポトレーナー、消音小節、拍子・アクセント・細分・スウィング、バックエンドAPI＋DBによる練習時間管理、ストリーク／ヒートマップ
2. **優先順位2（メニュー・報酬）**
   - ドラムのグルーヴ、自由組み立て式の練習メニュー／セットリスト（ステップ変数 M1〜M10、曲ごとのBPM・キー保存）、自作SVGバッジ（1〜12）
3. **優先順位3（YouTube連携）**
   - Chrome拡張（`tabCapture`、PC版Chrome用）でYouTubeタブからBPM・頭拍を推定して本体へ連携（音声自体は本体へ送らない・保存しない）

※チューナー機能および録音タイミング可視化は対象外です。

## 技術スタック・制約

- **フロントエンド (`app/frontend`)**
  - UI / CSS: Windows 95 風（`themesberg/windows-95-ui-kit` から CSS のみ抜き出す案A：`w95.css` + Bootstrap 4 CSS。MIT 著作権表示を CSS 内に保持）
  - JavaScript: 自前の Vanilla JS（ES Modules / `type="module"`、jQuery やキット付属 JS は不使用）
  - 対応端末: PC（2カラム画面）に加え、スマートフォン・タブレットからの利用にも対応（レスポンシブ配慮）
  - 画像・アイコン: すべて自作（SVG / CSS / ピクセルアート。キットの画像や商標ロゴは不使用）
- **バックエンド (`app/backend`)**
  - Python（FastAPI 等）による REST API ＋ 個人用ログイン保護
- **データベース・インフラ**
  - PostgreSQL（Supabase / Neon 等のクラウド無料枠）
  - ホスティングも含めすべて無料枠の範囲内で運用し、**お金は一切かけない**

## ディレクトリ構成

```text
ClickNote-95/
├── app/
│   ├── frontend/       # フロントエンド（Windows 95風UI、Vanilla JS / ES Modules）
│   │   ├── css/        # スタイルシート（bootstrap.min.css, w95.css, app.css）
│   │   ├── js/         # フロントエンド JS モジュール
│   │   ├── audio/      # ドラム音源サンプル（Salamander Drumkit / CC-BY-SA-3.0、LICENSE.txt 同梱）
│   │   ├── img/        # 自作アイコン・バッジ画像（clicknote95-icon-256.png 等）
│   │   └── index.html  # エントリーポイント（Windows 95風土台画面）
│   └── backend/        # バックエンドAPI（Python / FastAPI、PostgreSQL接続・認証）
├── extension/          # YouTube BPM取得用 Chrome拡張（優先順位3、PC用）
├── docs/               # 仕様書・設計図・開発スケジュール・GitHub運用マニュアル
│   └── diagrams/       # Mermaid図（.mmd）および画像（.png）
└── .github/            # Issue / PR テンプレート
```

## ローカルでの動かし方（開発時）

### フロントエンド (`app/frontend`)
ES Modules（`<script type="module">`）を使用するため、ローカル簡易 HTTP サーバー経由で開きます。

```powershell
python -m http.server 8000 --directory app/frontend
```

起動後、ブラウザで `http://localhost:8000/` を開きます。

### バックエンド (`app/backend`)（同一オリジン起動・推奨）
FastAPI から `app/frontend/` の静的ファイルと API を同一オリジンで配信します。

```powershell
cd app/backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
Copy-Item .env.example .env
# .env の DATABASE_URL / SESSION_SECRET / AUTH_PASSWORD_HASH を設定する
# パスワードハッシュ生成:
.\.venv\Scripts\python scripts/hash_password.py
# 起動:
.\.venv\Scripts\uvicorn app.main:app --reload --port 8000
```

起動後、ブラウザで `http://localhost:8000/` を開きます。

テスト実行:

```powershell
# バックエンド（app/backend 配下）
.\.venv\Scripts\pytest -v

# フロントエンド（リポジトリルート）
node --test app/frontend/tests/*.test.mjs
```

## ドキュメント

- [仕様パッケージ案内 (`docs/README.md`)](docs/README.md)
- [仕様書本体 (`docs/metronome-app-specification.md`)](docs/metronome-app-specification.md)
- [開発スケジュール (`docs/development-schedule.md`)](docs/development-schedule.md)
- [GitHub運用マニュアル (`docs/github-operation-manual.md`)](docs/github-operation-manual.md)
