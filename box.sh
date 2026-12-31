#!/bin/bash
# ==============================================================================
# Vpsoso Box — 一键安装 / 升级 / 干净卸载管理脚本 (by 6神 · https://vpsoso.com)
# 官网与实时库存监控: https://vpsoso.com  |  TG 频道: https://telegram.me/vps_soso
#
# 支持交互式菜单（输入 vps），也支持直达子命令：
#   vps install      一键安装 / 平滑升级（自动检测端口冲突、IPv4/IPv6）
#   vps upgrade      升级到最新版（保留所有数据）
#   vps status       查看容器状态与后端日志
#   vps restart      重启面板服务
#   vps reset-entry  重置后台安全入口路径（防锁死）
#   vps reset-pwd    重新开启密码登录（防锁死）
#   vps uninstall    干净卸载（绝不触碰其他容器、SSH 与防火墙）
# ==============================================================================
set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
NC='\033[0m'

INSTALL_DIR="/opt/vpsoso-box"
SCRIPT_PATH="${INSTALL_DIR}/box.sh"
SHORTCUT_BIN="/usr/local/bin/vps"
SCRIPT_URL="https://raw.githubusercontent.com/666shen/vpsoso-box/main/box.sh"
COMPOSE_FILE="${INSTALL_DIR}/docker-compose.yml"
BACKEND_PORT="${VPSOSO_BACKEND_PORT:-6365}"
FRONTEND_PORT="${VPSOSO_FRONTEND_PORT:-6366}"

if [ "$(id -u)" -ne 0 ]; then
    echo -e "${RED}❌ 请使用 root 用户或 sudo 运行本脚本！${NC}"
    exit 1
fi

install_shortcut() {
    mkdir -p "${INSTALL_DIR}"
    local src="${BASH_SOURCE[0]:-$0}"
    if [ -f "$src" ] && [ "$(realpath "$src" 2>/dev/null || echo "$src")" != "${SCRIPT_PATH}" ]; then
        cp -f "$src" "${SCRIPT_PATH}"
    elif [ ! -f "${SCRIPT_PATH}" ]; then
        curl -fsSL --max-time 10 "${SCRIPT_URL}" -o "${SCRIPT_PATH}" 2>/dev/null || true
    fi
    if [ -f "${SCRIPT_PATH}" ]; then
        chmod +x "${SCRIPT_PATH}"
        ln -sf "${SCRIPT_PATH}" "${SHORTCUT_BIN}"
    fi
}

banner() {
    clear 2>/dev/null || true
    echo -e "${GREEN}============================================================${NC}"
    echo -e "${GREEN}          Vpsoso Box 一键部署与管理脚本 (by 6神)            ${NC}"
    echo -e "${CYAN}   443 全协议复用 · Xray/sing-box 多核 · 中转与订阅中控    ${NC}"
    echo -e "${CYAN}   官网: https://vpsoso.com  |  家宽: https://isp.vpsoso.com ${NC}"
    echo -e "${GREEN}============================================================${NC}"
}

ensure_docker() {
    if ! command -v docker >/dev/null 2>&1; then
        echo -e "${YELLOW}检测到未安装 Docker，正在自动安装...${NC}"
        curl -fsSL --connect-timeout 15 --max-time 300 --retry 3 https://get.docker.com | bash
        systemctl enable --now docker >/dev/null 2>&1 || true
    fi
}

port_in_use_by_other() {
    local port="$1"
    local own_container="$2"
    if docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -q "^${own_container} .*:${port}->"; then
        return 1
    fi
    if command -v ss >/dev/null 2>&1; then
        ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${port}$" && return 0
    fi
    return 1
}

detect_public_ip() {
    local ip4 ip6
    ip4=$(curl -4 -fsSL --max-time 4 https://api.ipify.org 2>/dev/null || curl -4 -fsSL --max-time 4 https://ifconfig.me 2>/dev/null || echo "")
    if [ -n "$ip4" ]; then
        echo "$ip4"
        return 0
    fi
    ip6=$(curl -6 -fsSL --max-time 4 https://api64.ipify.org 2>/dev/null || curl -6 -fsSL --max-time 4 https://ifconfig.me 2>/dev/null || echo "")
    echo "$ip6"
}

format_host_port() {
    local ip="$1"
    local port="$2"
    if [ -z "$ip" ]; then
        echo ""
        return
    fi
    if [[ "$ip" == *:* ]]; then
        echo "[${ip}]:${port}"
    else
        echo "${ip}:${port}"
    fi
}

install_panel() {
    ensure_docker
    install_shortcut
    mkdir -p "${INSTALL_DIR}/data"

    # 若已有 .env，继承之前自定义的端口，避免升级后端口变化
    if [ -f "${INSTALL_DIR}/.env" ]; then
        local saved_front saved_back
        saved_front=$(grep -E '^FRONTEND_PORT=' "${INSTALL_DIR}/.env" | tail -n1 | cut -d'=' -f2 || true)
        saved_back=$(grep -E '^BACKEND_PORT=' "${INSTALL_DIR}/.env" | tail -n1 | cut -d'=' -f2 || true)
        [ -n "$saved_front" ] && FRONTEND_PORT="$saved_front"
        [ -n "$saved_back" ] && BACKEND_PORT="$saved_back"
    else
        # 首次安装前做端口占用预检，避免启动冲突
        if port_in_use_by_other "${FRONTEND_PORT}" "vpsoso-box-frontend"; then
            echo -e "${YELLOW}⚠️ 端口 ${FRONTEND_PORT} 已被其他服务占用。${NC}"
            read -p "请输入新的前端访问端口 (默认 16366): " custom_front
            FRONTEND_PORT="${custom_front:-16366}"
        fi
        if port_in_use_by_other "${BACKEND_PORT}" "vpsoso-box-backend"; then
            echo -e "${YELLOW}⚠️ 端口 ${BACKEND_PORT} 已被其他服务占用。${NC}"
            read -p "请输入新的后端通信端口 (默认 16365): " custom_back
            BACKEND_PORT="${custom_back:-16365}"
        fi
    fi

    local pub_ip
    pub_ip=$(detect_public_ip)
    local panel_addr
    panel_addr=$(format_host_port "${pub_ip}" "${BACKEND_PORT}")
    local web_addr
    web_addr=$(format_host_port "${pub_ip:-服务器IP}" "${FRONTEND_PORT}")

    local target_ver="${VPSOSO_VERSION:-latest}"
    if [ ! -f "${INSTALL_DIR}/.env" ]; then
        local jwt_secret
        jwt_secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
        cat <<EOF >"${INSTALL_DIR}/.env"
JWT_SECRET=${jwt_secret}
FRONTEND_PORT=${FRONTEND_PORT}
BACKEND_PORT=${BACKEND_PORT}
FLYX_VERSION=${target_ver}
VPSOSO_DEFAULT_PANEL_ADDR=${panel_addr}
EOF
    else
        if grep -q '^FLYX_VERSION=' "${INSTALL_DIR}/.env"; then
            sed -i "s|^FLYX_VERSION=.*|FLYX_VERSION=${target_ver}|" "${INSTALL_DIR}/.env"
        else
            echo "FLYX_VERSION=${target_ver}" >>"${INSTALL_DIR}/.env"
        fi
    fi

    if [ ! -f "${COMPOSE_FILE}" ] || ! grep -q "vpsoso-box-backend" "${COMPOSE_FILE}" 2>/dev/null; then
        cat <<'EOF' >"${COMPOSE_FILE}"
services:
  backend:
    image: ghcr.io/666shen/vpsoso-box-backend:${FLYX_VERSION:-latest}
    container_name: vpsoso-box-backend
    restart: unless-stopped
    env_file:
      - .env
    logging:
      driver: json-file
      options:
        max-size: "20m"
        max-file: "3"
    environment:
      - SERVER_ADDR=:6365
      - DB_PATH=/app/data/vpsoso-box.db
      - PANEL_DEPLOY_DIR=/opt/vpsoso-box
      - PANEL_BACKEND_CONTAINER=vpsoso-box-backend
      - FLYX_VERSION=${FLYX_VERSION:-latest}
      - TZ=Asia/Shanghai
    volumes:
      - ./data:/app/data
      - /var/run/docker.sock:/var/run/docker.sock
      - ./:/opt/vpsoso-box
    ports:
      - "${BACKEND_PORT:-6365}:6365"
    stop_grace_period: 30s
    stop_signal: SIGTERM

  frontend:
    image: ghcr.io/666shen/vpsoso-box-frontend:${FLYX_VERSION:-latest}
    container_name: vpsoso-box-frontend
    restart: unless-stopped
    logging:
      driver: json-file
      options:
        max-size: "20m"
        max-file: "3"
    depends_on:
      - backend
    ports:
      - "${FRONTEND_PORT:-6366}:80"
EOF
    fi

    echo -e "${YELLOW}正在拉取并启动 Vpsoso Box 主控面板 (${target_ver})...${NC}"
    cd "${INSTALL_DIR}" && docker compose pull && docker compose up -d --force-recreate
    echo -e "${GREEN}✅ Vpsoso Box 部署/升级完成！${NC}"
    echo -e "${CYAN}访问地址: http://${web_addr}${NC}"
    [ -n "${panel_addr}" ] && echo -e "${CYAN}节点连接地址（已自动填入）: ${panel_addr}${NC}"
    echo -e "${YELLOW}默认账号: vpsoso  默认密码: vpsoso（首次登录将强制修改）${NC}"
    echo -e "${GREEN}快捷命令: 终端随时输入 vps 即可调出管理菜单（支持 vps upgrade / vps reset-entry / vps uninstall）${NC}"
}

reset_admin_entry() {
    if ! docker ps --format '{{.Names}}' | grep -q '^vpsoso-box-backend$'; then
        echo -e "${RED}❌ 未检测到运行中的 vpsoso-box-backend 容器${NC}"
        return 1
    fi
    docker exec vpsoso-box-backend /app/paneld reset-admin-entry
}

reset_password_login() {
    if ! docker ps --format '{{.Names}}' | grep -q '^vpsoso-box-backend$'; then
        echo -e "${RED}❌ 未检测到运行中的 vpsoso-box-backend 容器${NC}"
        return 1
    fi
    docker exec vpsoso-box-backend /app/paneld enable-password-login
}

uninstall_panel() {
    echo -e "${YELLOW}提示：卸载仅清理 Vpsoso Box 容器与文件，绝不触碰本机其他容器、SSH、防火墙或业务站点。${NC}"
    read -p "确认卸载 Vpsoso Box 主控面板? (y/N): " confirm
    if [[ "$confirm" != "y" && "$confirm" != "Y" ]]; then
        echo "已取消卸载。"
        return 0
    fi
    if [ -d "${INSTALL_DIR}" ] && [ -f "${COMPOSE_FILE}" ]; then
        (cd "${INSTALL_DIR}" && docker compose down --remove-orphans 2>/dev/null || true)
    else
        docker rm -f vpsoso-box-frontend vpsoso-box-backend 2>/dev/null || true
    fi
    read -p "是否同时清理本地 Vpsoso Box Docker 镜像释放磁盘空间? (y/N): " del_img
    if [[ "$del_img" == "y" || "$del_img" == "Y" ]]; then
        docker images --format '{{.Repository}}:{{.Tag}}' | grep -E 'vpsoso-box-(backend|frontend)' | xargs -r docker rmi -f 2>/dev/null || true
    fi
    read -p "是否同时删除数据库与配置目录 (${INSTALL_DIR})? (y/N): " del_data
    if [[ "$del_data" == "y" || "$del_data" == "Y" ]]; then
        cd / || true
        rm -rf "${INSTALL_DIR}"
        rm -f "${SHORTCUT_BIN}"
        echo -e "${GREEN}✅ 已彻底干净卸载，无任何残留。${NC}"
    else
        rm -f "${SHORTCUT_BIN}"
        echo -e "${GREEN}✅ 容器已卸载，数据保留在 ${INSTALL_DIR}/data（重装可无缝恢复）。${NC}"
    fi
}

install_shortcut

# 支持非交互式快捷子命令：vps install / upgrade / status / restart / reset-entry / reset-pwd / uninstall
case "${1:-}" in
install|upgrade|update)
    install_panel
    exit 0
    ;;
status)
    docker ps -a --filter "name=vpsoso-box"
    docker logs --tail 25 vpsoso-box-backend 2>&1 || true
    exit 0
    ;;
restart)
    [ -d "${INSTALL_DIR}" ] && (cd "${INSTALL_DIR}" && docker compose restart)
    echo -e "${GREEN}✅ 已重启。${NC}"
    exit 0
    ;;
reset-entry)
    reset_admin_entry
    exit 0
    ;;
reset-pwd)
    reset_password_login
    exit 0
    ;;
uninstall)
    uninstall_panel
    exit 0
    ;;
esac

while true; do
    banner
    echo "  1. 一键安装 / 平滑升级 Vpsoso Box 主控面板"
    echo "  2. 查看主控运行状态与最新日志"
    echo "  3. 重启主控面板"
    echo "  4. 重置后台安全入口路径（忘记入口时恢复 / 登录）"
    echo "  5. 重新开启密码登录（忘记通行证/GitHub 时恢复）"
    echo "  6. 干净卸载主控面板（零残留、不碰其他服务）"
    echo "  0. 退出"
    echo -e "${GREEN}============================================================${NC}"
    read -p "请选择 [0-6]: " opt
    case "$opt" in
    1) install_panel; read -p "按回车继续..." ;;
    2)
        docker ps -a --filter "name=vpsoso-box"
        docker logs --tail 25 vpsoso-box-backend 2>&1 || true
        read -p "按回车继续..."
        ;;
    3)
        [ -d "${INSTALL_DIR}" ] && (cd "${INSTALL_DIR}" && docker compose restart)
        echo -e "${GREEN}已重启。${NC}"
        read -p "按回车继续..."
        ;;
    4) reset_admin_entry; read -p "按回车继续..." ;;
    5) reset_password_login; read -p "按回车继续..." ;;
    6) uninstall_panel; read -p "按回车继续..." ;;
    0) exit 0 ;;
    *) echo -e "${RED}无效输入${NC}"; sleep 1 ;;
    esac
done
