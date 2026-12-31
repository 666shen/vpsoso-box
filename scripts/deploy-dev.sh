#!/usr/bin/env bash
# 12 秒热推前后端到 Ashburn 测试机（完全跳过 GitHub Actions 与 GHCR 镜像构建）
#
# 用法：
#   ./scripts/deploy-dev.sh all       # 默认：前后端 + 探针页一起热推（~12s）
#   ./scripts/deploy-dev.sh front     # 只推前端静态文件（~5s，零停机）
#   ./scripts/deploy-dev.sh back      # 只推 Go 后端 + 内置探针主题（~8s）
#   ./scripts/deploy-dev.sh status    # 查看测试机容器状态与最新日志
#   ./scripts/deploy-dev.sh rollback  # 一键还原回原始 Docker 镜像
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="/usr/local/go/bin:$PATH"

if [ -f "$ROOT_DIR/.env.dev.local" ]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env.dev.local"
fi

MODE="${1:-all}"
SSH_HOST="${DEV_SSH_HOST:-}"
SSH_PORT="${DEV_SSH_PORT:-22}"
BACKEND_CONTAINER="${DEV_BACKEND_CONTAINER:-vpsoso-box-backend}"
FRONTEND_CONTAINER="${DEV_FRONTEND_CONTAINER:-vpsoso-box-frontend}"
DEPLOY_DIR="${DEV_DEPLOY_DIR:-/opt/vpsoso-box}"
GITHUB_REPO="${GITHUB_REPO:-666shen/vpsoso-box}"

if [ -z "$SSH_HOST" ]; then
  echo "❌ 尚未配置测试机 SSH 地址。"
  echo "请先执行："
  echo "  cp $ROOT_DIR/.env.dev.example $ROOT_DIR/.env.dev.local"
  echo "然后编辑 .env.dev.local，填入 DEV_SSH_HOST（例如 root@你的AshburnIP 或 ~/.ssh/config 别名）。"
  exit 1
fi

SSH_OPTS=(-p "$SSH_PORT" -o BatchMode=yes -o ConnectTimeout=8)
rssh() {
  ssh "${SSH_OPTS[@]}" "$SSH_HOST" "$@"
}

cleanup_builtin_dist() {
  rm -rf "$ROOT_DIR/go-backend/internal/statustheme/builtin/dist"
  rm -f "$ROOT_DIR/.tmp-paneld-dev"
}
trap cleanup_builtin_dist EXIT

deploy_front() {
  echo "🔨 [Frontend] 编译主前端 dist ..."
  (cd "$ROOT_DIR/vite-frontend" && npm run build >/dev/null)

  echo "🚀 [Frontend] 热推送到 ${SSH_HOST}:${FRONTEND_CONTAINER} ..."
  tar -C "$ROOT_DIR/vite-frontend/dist" -czf - . | rssh "
    set -eu
    rm -rf /tmp/vpsoso-dev-dist && mkdir -p /tmp/vpsoso-dev-dist
    tar -xzf - -C /tmp/vpsoso-dev-dist
    docker exec '${FRONTEND_CONTAINER}' sh -c 'rm -rf /usr/share/nginx/html/*'
    docker cp /tmp/vpsoso-dev-dist/. '${FRONTEND_CONTAINER}:/usr/share/nginx/html/'
    rm -rf /tmp/vpsoso-dev-dist
  "
  echo "✅ [Frontend] 热更新完成！（刷新浏览器即可，无需重启容器）"
}

deploy_back() {
  echo "🔎 [Backend] 探测测试机 CPU 架构 ..."
  remote_arch="$(rssh 'uname -m')"
  case "$remote_arch" in
    x86_64|amd64) goarch="amd64" ;;
    aarch64|arm64) goarch="arm64" ;;
    *) echo "❌ 不支持的远端架构: $remote_arch"; exit 1 ;;
  esac
  echo "   目标架构: linux/${goarch}"

  echo "🔨 [Backend] 编译内置探针主题 dist-status-theme ..."
  (cd "$ROOT_DIR/vite-frontend" && npm run build:status-theme >/dev/null)
  rm -rf "$ROOT_DIR/go-backend/internal/statustheme/builtin/dist"
  mkdir -p "$ROOT_DIR/go-backend/internal/statustheme/builtin/dist"
  cp -r "$ROOT_DIR/vite-frontend/dist-status-theme/." "$ROOT_DIR/go-backend/internal/statustheme/builtin/dist/"

  echo "🔨 [Backend] 交叉编译 Go 后端二进制 paneld (linux/${goarch}) ..."
  (
    cd "$ROOT_DIR/go-backend"
    CGO_ENABLED=0 GOOS=linux GOARCH="$goarch" \
      go build -ldflags="-s -w -X 'go-backend/internal/http/handler.githubRepo=${GITHUB_REPO}'" \
      -o "$ROOT_DIR/.tmp-paneld-dev" ./cmd/paneld
  )

  echo "🚀 [Backend] 热替换 ${SSH_HOST}:${BACKEND_CONTAINER}:/app/paneld ..."
  gzip -c "$ROOT_DIR/.tmp-paneld-dev" | rssh "
    set -eu
    gzip -dc > /tmp/paneld-dev
    chmod +x /tmp/paneld-dev
    docker stop -t 10 '${BACKEND_CONTAINER}' >/dev/null
    docker cp /tmp/paneld-dev '${BACKEND_CONTAINER}:/app/paneld'
    docker start '${BACKEND_CONTAINER}' >/dev/null
    rm -f /tmp/paneld-dev
  "
  echo "✅ [Backend] 热更新完成！（已同步最新后端接口与公开探针页）"
}

case "$MODE" in
  front)
    deploy_front
    ;;
  back)
    deploy_back
    ;;
  all)
    deploy_front
    deploy_back
    ;;
  status)
    rssh "
      docker ps --filter 'name=${BACKEND_CONTAINER}' --filter 'name=${FRONTEND_CONTAINER}' --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
      echo '--- Backend recent logs ---'
      docker logs --tail 25 '${BACKEND_CONTAINER}' 2>&1 || true
    "
    ;;
  rollback)
    echo "↩️ 正在还原 ${SSH_HOST} 到原始 Docker Compose 镜像 ..."
    rssh "cd '${DEPLOY_DIR}' && docker compose up -d --force-recreate backend frontend"
    echo "✅ 已还原为纯净镜像状态。"
    ;;
  *)
    echo "用法: $0 {all|front|back|status|rollback}"
    exit 1
    ;;
esac
