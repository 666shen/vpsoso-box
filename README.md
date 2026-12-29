<div align="center">

# VPSOSO Box

**443 全协议复用 · 多核节点 (Xray + sing-box) · 中转链路 · 订阅规则一体化中控面板**

*由 **6神** 打造 · [VPS 实时监控网 (vpsoso.com)](https://vpsoso.com/) 官方开源生态工具*

[官网与实时库存监控](https://vpsoso.com/) · [全球住宅家宽双 ISP](https://isp.vpsoso.com/) · [Reality 安全避坑指南](https://vpsoso.com/blog/kxsw/reality_safe) · [TCP/BBR 调优指南](https://vpsoso.com/blog/vps/tcp_better) · [TG 补货通知频道](https://telegram.me/vps_soso)

</div>

---

## 核心特性

### 1. 原生 443 端口全协议复用网关（零 Docker 依赖，512MB 小鸡流畅运行）
通过被控机 Agent 一键部署**原生 Nginx（L4 SNI `ssl_preread`）+ 原生 Caddy 单二进制**，让单台 VPS 的一个 **443 端口**同时承载所有业务且互不干扰：

```text
                       ┌── TCP:443 ──▶ 原生 Nginx (L4 不解密，仅读 SNI 分流)
                       │                   ├── 自有伪装域名   ──▶ 127.0.0.1:<内部端口> (Reality-自有模式)
                       │                   │                         └─ 非法探测回落 ──▶ 127.0.0.1:444 (Caddy 静态伪装站)
公网 VPS 443 端口 ─────┤                   ├── 邻居域名       ──▶ 127.0.0.1:<内部端口> (Reality-邻居模式)
                       │                   │                         └─ 非法探测回落 ──▶ 公网 邻居真实IP:443
                       │                   ├── 面板/业务域名   ──▶ 127.0.0.1:444 (Caddy 自动签发 Let's Encrypt)
                       │                   └── 未知/扫 IP     ──▶ 127.0.0.1:59999 (黑洞拒绝，防主动探测)
                       ├── TCP:80  ──▶ 原生 Nginx (ACME 自动续签绿色通道 -> 127.0.0.1:81，其余 301 跳转 HTTPS)
                       └── UDP:443 ──▶ sing-box (Hysteria2 / TUIC，与 TCP:443 零冲突！)
```

- **配置原子校验与自动回滚**：每次变更先执行 `nginx -t` + `caddy validate`，校验失败自动回滚旧配置，绝不把线上 443 搞挂。
- **对外端口自动改写**：开启「复用 443」后，内核仅监听 `127.0.0.1` 内部端口，对外生成的分享链接、二维码、所有客户端订阅全部**自动改写为 `:443`**。

### 2. VLESS + Reality + Vision 双模式伪装（有域名 / 零域名通吃）
- **自有域名模式**：一键在被控机初始化防刷流静态伪装站（`/var/www/vpsoso-decoy`），自动将 Reality 回落目标锁定为 `127.0.0.1:444`，**彻底杜绝 443 死循环**。
- **邻居域名模式（无域名专用）**：内置 Go 高并发 **TLS 1.3 + X25519 + H2 同网段邻居扫描器**，直接在目标 VPS 当地扫描 `/24` 网段低延迟邻居域名，网页端一键点选即可填入。

### 3. 主控 + 轻量 Agent 多机架构（天然兼容单机 All-in-One）
- **Xray + sing-box 原生双核托管**：Agent 直接拉取官方原版内核并做 SHA-256 校验，无需在每台 VPS 上套娃安装 3x-ui；同时支持外部 3x-ui 节点与机场订阅一键导入。
- **全协议覆盖**：VLESS (Reality + Vision / XHTTP / WS / gRPC)、Hysteria2（支持端口跳跃 & UDP:443）、TUIC v5、AnyTLS、ShadowTLS v3、Shadowsocks-2022、Trojan、VMess、WireGuard。

### 4. 中转、链路与多端订阅编排
- **中转与隧道**：支持 Realm / nftables 端口转发、GOST 多跳加密隧道（前置 → 中转 → 落地）、PROXY protocol 真实 IP 透传、入站分流规则与白名单防护。
- **聚合订阅与规则编排**：节点分组、过滤改名、可视化规则模板与客户端链式代理，单条订阅按客户端 UA 自动输出 **Clash / Mihomo、sing-box、Surge、Loon、Shadowrocket、Base64**。

---

## 快速安装

### 主控面板一键安装

```bash
bash <(curl -fsSL https://vpsoso.com/box.sh)
```

安装完成后访问 `http://服务器IP:6366`（也可通过本面板的「443 网关」直接绑定自有域名开启 HTTPS），默认账号密码 `admin_user` / `admin_user`，首次登录请立即修改密码。

### 接入被控服务器（支持单机一体 / 多机集群）
登录面板后进入 **服务器** → 新增服务器 → 复制生成的 Agent 安装命令到目标 VPS 执行；随后在 **443 网关** 页点一下「一键安装原生网关」即可启用 443 全协议复用。

---

## 技术教程与生态资源

- **三网优化线路选型与补货监控**：[VPS 实时监控网 (vpsoso.com)](https://vpsoso.com/)（CN2 GIA / 9929 / CMIN2 30 秒级探活）
- **原生住宅家宽双 ISP 落地机**：[ISP 全球家宽独立站 (isp.vpsoso.com)](https://isp.vpsoso.com/)
- **TikTok 与 AI 跨境双节点搭配方案**：[TikTok 专线选型 (vpsoso.com/tiktok)](https://vpsoso.com/tiktok)
- **VLESS Reality 443 搭建与安全避坑**：[深度教程 (vpsoso.com/blog/kxsw/reality_safe)](https://vpsoso.com/blog/kxsw/reality_safe)
- **节点搭建后 TCP / BBR 深度调优**：[调优实战 (vpsoso.com/blog/vps/tcp_better)](https://vpsoso.com/blog/vps/tcp_better)
- **社群与实时补货推送**：Telegram 频道 [@vps_soso](https://telegram.me/vps_soso) · 站长交流 [@vpsoso_com](https://telegram.me/vpsoso_com)

---

## 致谢与开源许可

本项目基于优秀的开源项目 [FLYX](https://github.com/kure29/flyx) 进行深度改造与功能拓展（新增原生 443 复用网关、Reality 自有/邻居双模式与同网段 TLS 1.3 扫描器、对外 443 端口自动改写与界面精简等），遵循 **GPLv3** 开源协议发布。完整上游版权与致谢信息见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

> **免责声明**：本项目仅供个人学习、网络架构研究与合法合规的运维管理使用。请遵守所在国家或地区法律法规。
