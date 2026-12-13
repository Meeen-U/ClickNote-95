"""環境変数 AUTH_PASSWORD_HASH 用の Argon2 パスワードハッシュを生成する補助スクリプト。"""

import getpass
import sys
from pathlib import Path

# app/backend を sys.path へ追加して直接実行できるようにする
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.auth import hash_password  # noqa: E402


def main() -> int:
    password = getpass.getpass("ClickNote 95 ログオン用パスフレーズを入力: ")
    if not password:
        print("エラー: 空のパスフレーズは設定できません。", file=sys.stderr)
        return 1
    confirm = getpass.getpass("確認のためもう一度入力: ")
    if password != confirm:
        print("エラー: パスフレーズが一致しません。", file=sys.stderr)
        return 1

    hashed = hash_password(password)
    print("\n以下を .env の AUTH_PASSWORD_HASH に設定してください:")
    print(f"AUTH_PASSWORD_HASH='{hashed}'")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
