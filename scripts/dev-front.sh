#!/usr/bin/env bash
# 前端 0.1s 热更新直连远程测试面板（不打包、不重启容器、不暴露公网）
# 用法：
#   ./scripts/dev-front.sh
#   DEV_PANEL_URL=https://asb.tkdong.com ./scripts/dev-front.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f "$ROOT_DIR/.env.dev.local" ]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env.dev.local"
fi

TARGET_URL="${DEV_PANEL_URL:-https://asb.tkdong.com}"
PORT="${VITE_PORT:-5173}"
HOST="${VITE_HOST:-127.0.0.1}"

echo "============================================================"
echo "  Vpsoso Box 前端热更新模式（0.1s 实时生效）"
echo "  本机监听: http://${HOST}:${PORT}"
echo "  代理后端: ${TARGET_URL}（/api + /status + /system-info WS）"
echo "------------------------------------------------------------"
echo "  如果是在远程开发机运行，在你自己电脑终端执行一次隧道转发："
echo "    ssh -N -L ${PORT}:127.0.0.1:${PORT} <你的开发机SSH>"
echo "  然后浏览器直接打开: http://localhost:${PORT}"
echo "============================================================"

cd "$ROOT_DIR/vite-frontend"
export VITE_DEV_API="$TARGET_URL"
export VITE_PORT="$PORT"
export VITE_HOST="$HOST"
exec npm run dev
