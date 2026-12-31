#!/usr/bin/env bash
# 极速增量自检脚本（日常 ~10s，发版前可加 full 跑全量）
#
# 用法：
#   ./scripts/fast-check.sh       # 只测本次改动的 Go 包 + 前端 ESLint & tsc
#   ./scripts/fast-check.sh full  # 正式发版前全量测试（后端 + Agent + 前端 + CI脚本）
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="/usr/local/go/bin:$PATH"
MODE="${1:-fast}"

if [ "$MODE" = "full" ]; then
  echo "🔍 [Full] 运行完整发版前校验..."
  (cd "$ROOT_DIR/go-backend" && go vet ./... && go test -count=1 ./internal/... ./tests/contract/...)
  (cd "$ROOT_DIR/go-gost" && go build ./... && cd x && go test -count=1 ./gateway/... ./scanner/... ./service/... ./kernel/... ./socket/...)
  (cd "$ROOT_DIR/vite-frontend" && npm run build && npm run build:status-theme)
  (cd "$ROOT_DIR" && bash test-install-scripts-proxy.sh && bash test-project-identity.sh)
  echo "✅ [Full] 全部测试与构建 100% 通过！"
  exit 0
fi

cd "$ROOT_DIR"
CHANGED="$(git status --porcelain | awk '{print $NF}')"

if [ -z "$CHANGED" ]; then
  echo "ℹ️ 工作区暂无改动文件。"
  exit 0
fi

# 1. Go backend 增量包单测
BACKEND_PKGS="$(printf '%s\n' "$CHANGED" | grep '^go-backend/.*\.go$' | xargs -r -n1 dirname | sed 's|^go-backend/|./|' | sort -u || true)"
if [ -n "$BACKEND_PKGS" ]; then
  echo "🧪 [Go Backend] 测试改动包: $BACKEND_PKGS"
  # shellcheck disable=SC2086
  (cd "$ROOT_DIR/go-backend" && go vet $BACKEND_PKGS && go test -count=1 $BACKEND_PKGS)
fi

# 2. Go agent 增量包单测
AGENT_PKGS="$(printf '%s\n' "$CHANGED" | grep '^go-gost/x/.*\.go$' | xargs -r -n1 dirname | sed 's|^go-gost/x/|./|' | sort -u || true)"
if [ -n "$AGENT_PKGS" ]; then
  echo "🧪 [Go Agent] 测试改动包: $AGENT_PKGS"
  # shellcheck disable=SC2086
  (cd "$ROOT_DIR/go-gost/x" && go test -count=1 $AGENT_PKGS)
fi

# 3. Frontend 增量 ESLint + TS 类型检查
FRONT_FILES="$(printf '%s\n' "$CHANGED" | grep '^vite-frontend/src/.*\.\(ts\|tsx\)$' | sed 's|^vite-frontend/||' | sort -u || true)"
if [ -n "$FRONT_FILES" ]; then
  echo "🧪 [Frontend] ESLint (0警告) + tsc 检查..."
  # shellcheck disable=SC2086
  (cd "$ROOT_DIR/vite-frontend" && npx eslint --max-warnings 0 $FRONT_FILES && npx tsc --noEmit)
fi

echo "✅ [Fast Check] 全部增量检查通过！"
