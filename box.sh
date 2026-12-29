#!/bin/bash
# ==============================================================================
# Vpsoso Box — 一键安装与管理脚本 (by 6神 · https://vpsoso.com)
# 官网与实时库存监控: https://vpsoso.com  |  TG 频道: https://telegram.me/vps_soso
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
    clear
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

install_panel() {
    ensure_docker
    install_shortcut
    mkdir -p "${INSTALL_DIR}/data"

    local pub_ip
    pub_ip=$(curl -fsSL --max-time 4 https://api.ipify.org 2>/dev/null || curl -fsSL --max-time 4 https://ifconfig.me 2>/dev/null || echo "")

    local target_ver="${VPSOSO_VERSION:-latest}"
    if [ ! -f "${INSTALL_DIR}/.env" ]; then
        local jwt_secret
        jwt_secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
        cat <<EOF >"${INSTALL_DIR}/.env"
JWT_SECRET=${jwt_secret}
FRONTEND_PORT=${FRONTEND_PORT}
BACKEND_PORT=${BACKEND_PORT}
FLYX_VERSION=${target_ver}
VPSOSO_DEFAULT_PANEL_ADDR=${pub_ip:+${pub_ip}:${BACKEND_PORT}}
EOF
    else
        # 更新面板时同步重置版本为目标版本（默认 latest），避免之前在 Web 端锁定旧版本后更新无效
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
    local display_ip="${pub_ip:-服务器IP}"
    echo -e "${GREEN}✅ Vpsoso Box 安装完成！${NC}"
    echo -e "${CYAN}访问地址: http://${display_ip}:${FRONTEND_PORT}${NC}"
    echo -e "${CYAN}节点连接地址（已自动填入）: ${display_ip}:${BACKEND_PORT}${NC}"
    echo -e "${YELLOW}默认账号: vpsoso  默认密码: vpsoso（请立即修改）${NC}"
    echo -e "${GREEN}快捷命令: 终端随时输入 vps 即可快速调出 Vpsoso Box 管理面板${NC}"
    echo -e "${CYAN}提示：可在「服务器 → 配置」页为本机部署原生 Nginx+Caddy 443 复用网关。${NC}"
}

uninstall_panel() {
    read -p "确认卸载 Vpsoso Box 主控面板? (y/n): " confirm
    if [[ "$confirm" == "y" ]]; then
        if [ -d "${INSTALL_DIR}" ]; then
            (cd "${INSTALL_DIR}" && docker compose down 2>/dev/null || true)
            read -p "是否同时删除所有数据库和配置数据 (${INSTALL_DIR}/data)? (y/n): " del_data
            if [[ "$del_data" == "y" ]]; then
                cd / || true
                rm -rf "${INSTALL_DIR}"
                rm -f "${SHORTCUT_BIN}"
            fi
        fi
        echo -e "${GREEN}✅ 已卸载。${NC}"
    fi
}

install_shortcut

while true; do
    banner
    echo "  1. 安装 / 更新 Vpsoso Box 主控面板"
    echo "  2. 查看主控运行状态与日志"
    echo "  3. 重启主控面板"
    echo "  4. 卸载主控面板"
    echo "  0. 退出"
    echo -e "${GREEN}============================================================${NC}"
    read -p "请选择 [0-4]: " opt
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
    4) uninstall_panel; read -p "按回车继续..." ;;
    0) exit 0 ;;
    *) echo -e "${RED}无效输入${NC}"; sleep 1 ;;
    esac
done
