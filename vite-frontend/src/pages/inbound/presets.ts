import type { SplitRuleForm } from "./split-rules";
import type {
  InboundApiItem,
  InboundMutationPayload,
  KernelCapabilitiesApiData,
  KernelProtocolCap,
} from "@/api/types";

export const PROTOCOL_LABELS: Record<string, string> = {
  vless: "VLESS",
  vmess: "VMess",
  trojan: "Trojan",
  shadowsocks: "Shadowsocks",
  hysteria2: "Hysteria2",
  tuic: "TUIC v5",
  anytls: "AnyTLS",
  snell: "Snell",
  naive: "NaïveProxy",
  socks: "SOCKS5",
  http: "HTTP",
  wireguard: "WireGuard",
};

export const KERNEL_LABELS: Record<string, string> = {
  xray: "Xray",
  singbox: "sing-box",
  snell: "Snell",
};

export const TRANSPORT_LABELS: Record<string, string> = {
  tcp: "TCP",
  ws: "WebSocket",
  grpc: "gRPC",
  xhttp: "XHTTP",
  quic: "QUIC",
  udp: "UDP",
};

export const SECURITY_LABELS: Record<string, string> = {
  none: "无",
  tls: "TLS",
  reality: "Reality",
  shadowtls: "ShadowTLS v3",
};

export const CERT_MODE_LABELS: Record<string, string> = {
  gateway: "443 网关自动签发（推荐）",
  self: "自签证书（无需域名）",
  file: "自定义服务器证书（旧配置）",
  acme: "内核 ACME 证书（旧配置）",
};

export const ACME_DNS_LABELS: Record<string, string> = {
  "": "HTTP 验证（需要服务器 80 端口）",
  cloudflare: "Cloudflare DNS",
  alidns: "阿里云 DNS",
};

export const KERNEL_STATUS: Record<
  string,
  { label: string; color: "success" | "warning" | "danger" | "default" }
> = {
  running: { label: "运行中", color: "success" },
  stopped: { label: "已停止", color: "default" },
  pending: { label: "待下发", color: "warning" },
  error: { label: "异常", color: "danger" },
  // The server is offline: the last reported state may be out of date.
  offline: { label: "服务器离线", color: "default" },
};

/** A kernel status for an inbound: "内核运行中", or "服务器离线". */
export function kernelStatusText(status: string): string {
  if (status === "offline") return KERNEL_STATUS.offline.label;

  return `内核${KERNEL_STATUS[status]?.label ?? "异常"}`;
}

export interface InboundForm {
  id?: number;
  nodeId: string;
  kernelType: string;
  name: string;
  protocol: string;
  listen: string;
  port: string;
  uuid: string;
  flowVision: boolean;
  password: string;
  method: string;
  snellVersion: string;
  snellMode: string;
  masquerade: string;
  backendPort: number;
  portHopping: string;
  username: string;
  /** VLESS Encryption (Xray); decryption keeps the stored server key. */
  vlessEnc: boolean;
  decryption: string;
  wgPrivateKey: string;
  wgPeerPrivateKey: string;
  wgPeerAddress: string;
  wgMtu: string;
  transportType: string;
  path: string;
  host: string;
  serviceName: string;
  xhttpMode: string;
  securityType: string;
  sni: string;
  alpn: string;
  fingerprint: string;
  certMode: string;
  certFile: string;
  keyFile: string;
  realityDest: string;
  realityPrivateKey: string;
  realityShortIds: string;
  realityMinClientVer: string;
  shadowTlsPassword: string;
  acmeEmail: string;
  acmeDns: string;
  reuse443: boolean;
  realityMode: "" | "self" | "neighbor" | "manual";
  acmeDnsKey: string;
  acmeDnsSecret: string;
  acmeDnsSet: boolean;
  shareAddressMode: "auto" | "ipv4" | "ipv6" | "custom";
  shareHost: string;
  remark: string;
  extra: string;
  relayOnly: boolean;
  acceptProxyProtocol: boolean;
  relayWhitelist: boolean;
  whitelistExtra: string;
  /** Speed limits in Mbit/s as typed; "" is no limit. */
  rateUpMbps: string;
  rateDownMbps: string;
  /** Chained outbound inbound id; "" leaves directly. */
  outboundId: string;
  outboundIpStrategy:
    | "auto"
    | "ipv4_only"
    | "ipv6_only"
    | "prefer_ipv4"
    | "prefer_ipv6";
  splitRules: SplitRuleForm[];
  enabled: boolean;
}

export interface Preset {
  key: string;
  label: string;
  description: string;
  badge?: string;
  kernel?: string; // only offered for this kernel
  protocol: string;
  transport: string;
  security: string;
  vision?: boolean;
  vlessEnc?: boolean;
  needsDomain?: boolean;
  certMode?: string;
}

export const PRESETS: Preset[] = [
  {
    key: "vless-reality-vision",
    label: "VLESS + Reality + Vision",
    description: "直连主力首选，抗探测、全客户端兼容",
    badge: "主力",
    protocol: "vless",
    transport: "tcp",
    security: "reality",
    vision: true,
  },
  {
    key: "vless-xhttp-reality",
    label: "VLESS + XHTTP + Reality",
    description: "XHTTP 分片传输，适合中转/抗 QoS",
    badge: "抗干扰",
    protocol: "vless",
    transport: "xhttp",
    security: "reality",
  },
  {
    key: "ss2022",
    label: "Shadowsocks",
    description: "轻量高速，链式落地/中转首选",
    badge: "落地",
    protocol: "shadowsocks",
    transport: "tcp",
    security: "none",
  },
  {
    key: "vless-enc-vision",
    label: "VLESS + Encryption + Vision",
    description: "抗量子裸加密，适合专线/落地（无伪装）",
    badge: "抗量子",
    kernel: "xray",
    protocol: "vless",
    transport: "tcp",
    security: "none",
    vision: true,
    vlessEnc: true,
  },
  {
    key: "hysteria2",
    label: "Hysteria2",
    description: "QUIC 弱网晚高峰提速，UDP:443 零冲突",
    badge: "提速",
    kernel: "singbox",
    protocol: "hysteria2",
    transport: "quic",
    security: "tls",
  },
  {
    key: "anytls",
    label: "AnyTLS",
    description: "消除 TLS-in-TLS 特征，TCP:443 自动签正规证",
    badge: "TCP备用",
    kernel: "singbox",
    protocol: "anytls",
    transport: "tcp",
    security: "tls",
  },
  {
    key: "naive",
    label: "NaïveProxy",
    description: "Chrome 级 HTTPS 伪装，网关自动签正规证",
    badge: "HTTPS",
    kernel: "singbox",
    protocol: "naive",
    transport: "tcp",
    security: "tls",
    needsDomain: true,
    certMode: "gateway",
  },
  {
    key: "tuic",
    label: "TUIC v5",
    description: "QUIC + BBR 拥塞控制，UDP:443 共存",
    kernel: "singbox",
    protocol: "tuic",
    transport: "quic",
    security: "tls",
  },
  {
    key: "ss2022-shadowtls",
    label: "Shadowsocks + ShadowTLS",
    description: "握手伪装真实网站（仅 TCP）",
    kernel: "singbox",
    protocol: "shadowsocks",
    transport: "tcp",
    security: "shadowtls",
  },
  {
    key: "trojan-tls",
    label: "Trojan + TLS",
    description: "经典 TLS 协议，网关自动签正规证或自签",
    protocol: "trojan",
    transport: "tcp",
    security: "tls",
    needsDomain: true,
  },
  {
    key: "vmess-ws-tls",
    label: "VMess + WS + TLS",
    description: "兼容老客户端与 CDN 场景",
    protocol: "vmess",
    transport: "ws",
    security: "tls",
    needsDomain: true,
  },
  {
    key: "wireguard",
    label: "WireGuard",
    description: "组网或专用设备，共用一份客户端配置",
    protocol: "wireguard",
    transport: "udp",
    security: "none",
  },
  {
    key: "socks5",
    label: "SOCKS5",
    description: "明文代理，适合内网或经加密线路中转",
    protocol: "socks",
    transport: "tcp",
    security: "none",
  },
  {
    key: "http",
    label: "HTTP 代理",
    description: "明文 HTTP 代理，适合内网或本机程序",
    protocol: "http",
    transport: "tcp",
    security: "none",
  },
  {
    key: "snell",
    label: "Snell",
    description: "Surge 专用协议",
    protocol: "snell",
    transport: "tcp",
    security: "none",
  },
  {
    key: "snell-shadowtls",
    label: "Snell + ShadowTLS",
    description: "Surge 专用，握手伪装成访问真实网站",
    protocol: "snell",
    transport: "tcp",
    security: "shadowtls",
  },
];

const KERNEL_PRESET_PRIORITY: Record<string, string[]> = {
  xray: [
    "vless-reality-vision",
    "vless-xhttp-reality",
    "ss2022",
    "vless-enc-vision",
    "trojan-tls",
    "vmess-ws-tls",
    "wireguard",
    "socks5",
    "http",
  ],
  singbox: [
    "hysteria2",
    "anytls",
    "naive",
    "tuic",
    "vless-reality-vision",
    "ss2022",
    "ss2022-shadowtls",
    "trojan-tls",
    "vmess-ws-tls",
    "wireguard",
    "socks5",
    "http",
  ],
};

/** Presets the given kernel can serve with its exact transport + security, ordered by popularity. */
export function presetsFor(
  caps: KernelCapabilitiesApiData | null,
  kernelType: string,
): Preset[] {
  const list = PRESETS.filter((p) => {
    if (p.protocol === "snell") return false;
    if (p.kernel && p.kernel !== kernelType) return false;
    const cap = protocolCap(caps, kernelType, p.protocol);

    return Boolean(
      cap?.transports.some(
        (t) => t.type === p.transport && t.securities.includes(p.security),
      ),
    );
  });
  const order = KERNEL_PRESET_PRIORITY[kernelType];

  if (!order) return list;

  return [...list].sort((a, b) => {
    const ia = order.indexOf(a.key);
    const ib = order.indexOf(b.key);

    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
}

export function emptyForm(
  caps: KernelCapabilitiesApiData | null,
  nodeId = "",
): InboundForm {
  return {
    nodeId,
    kernelType: "xray",
    name: "",
    protocol: "vless",
    listen: "::",
    port: "",
    uuid: "",
    flowVision: true,
    password: "",
    method: caps?.defaults.ssMethod ?? "2022-blake3-aes-128-gcm",
    snellVersion: "",
    snellMode: "",
    masquerade: "",
    backendPort: 0,
    portHopping: "",
    username: "",
    vlessEnc: false,
    decryption: "",
    wgPrivateKey: "",
    wgPeerPrivateKey: "",
    wgPeerAddress: "",
    wgMtu: "",
    transportType: "tcp",
    path: "",
    host: "",
    serviceName: "",
    xhttpMode: "auto",
    securityType: "reality",
    sni: caps?.defaults.realitySni || "yahoo.com",
    alpn: "",
    fingerprint: caps?.defaults.fingerprint ?? "chrome",
    certMode: "gateway",
    certFile: "",
    keyFile: "",
    realityDest: "",
    realityPrivateKey: "",
    realityShortIds: "",
    realityMinClientVer: "",
    shadowTlsPassword: "",
    acmeEmail: "",
    acmeDns: "",
    acmeDnsKey: "",
    acmeDnsSecret: "",
    acmeDnsSet: false,
    shareAddressMode: "auto",
    shareHost: "",
    remark: "",
    extra: "",
    relayOnly: false,
    acceptProxyProtocol: false,
    relayWhitelist: false,
    whitelistExtra: "",
    rateUpMbps: "",
    rateDownMbps: "",
    outboundId: "",
    outboundIpStrategy: "auto",
    splitRules: [],
    enabled: true,
    reuse443: false,
    realityMode: "manual",
  };
}

/** A name still holding a template or protocol label was filled in by us. */
export function isAutoName(name: string): boolean {
  const n = name.trim();

  return (
    n === "" ||
    PRESETS.some((p) => p.label === n) ||
    Object.values(PROTOCOL_LABELS).includes(n)
  );
}

/** Whether a protocol + security combination supports 443 port reuse. */
export function supports443Reuse(
  protocol: string,
  securityType: string,
): boolean {
  return (
    securityType === "reality" ||
    securityType === "tls" ||
    protocol === "hysteria2" ||
    protocol === "tuic"
  );
}

export function applyPreset(
  form: InboundForm,
  preset: Preset,
  caps: KernelCapabilitiesApiData | null,
  opts?: { gatewayInstalled?: boolean; keepName?: boolean },
): InboundForm {
  const realitySni = caps?.defaults.realitySni || "yahoo.com";
  const isReality = preset.security === "reality";
  const isShadowTLS = preset.security === "shadowtls";
  const isTLS = preset.security === "tls";
  const isUdp443 =
    preset.protocol === "hysteria2" || preset.protocol === "tuic";
  const gwReady = opts?.gatewayInstalled ?? true;
  const autoReuse443 =
    preset.protocol === "naive" || Boolean((isReality || isTLS) && gwReady);
  // 所有需要 TLS 证书的协议统一默认「443 网关自动签发（推荐）」
  const defaultCertMode = isTLS ? "gateway" : "self";

  // Build a completely clean protocol/transport/security/credential baseline so
  // switching templates NEVER carries stale fields from the previous template.
  const fresh = emptyForm(caps, form.nodeId);

  return {
    ...fresh,
    id: form.id,
    nodeId: form.nodeId,
    kernelType: form.kernelType,
    enabled: form.enabled,
    protocol: preset.protocol,
    transportType: preset.transport,
    securityType: preset.security,
    flowVision: Boolean(preset.vision),
    vlessEnc: Boolean(preset.vlessEnc),
    sni: isReality || isShadowTLS ? realitySni : "",
    certMode: defaultCertMode,
    reuse443: autoReuse443,
    port: isUdp443 && autoReuse443 ? "443" : "",
    realityMode: isReality ? "manual" : "",
    realityDest: isReality ? `${realitySni}:443` : "",
    listen: !isUdp443 && autoReuse443 ? "127.0.0.1" : "::",
    name:
      opts?.keepName && form.name.trim() && !isAutoName(form.name)
        ? form.name
        : "",
  };
}

/** Generates a clean default inbound name from server name + protocol/security. */
export function buildAutoInboundName(
  nodeName: string | undefined,
  protocol: string,
  transportType: string,
  securityType: string,
): string {
  const p = (protocol || "").toLowerCase();
  const t = (transportType || "").toLowerCase();
  const s = (securityType || "").toLowerCase();

  let tag = p.toUpperCase() || "Node";

  if (p === "vless") {
    if (s === "reality") {
      tag = t === "xhttp" ? "XHTTP-Reality" : "Reality";
    } else if (t === "ws") {
      tag = "VLESS-WS";
    } else if (t === "xhttp") {
      tag = "VLESS-XHTTP";
    } else {
      tag = "VLESS";
    }
  } else if (p === "hysteria2") {
    tag = "Hysteria2";
  } else if (p === "tuic") {
    tag = "TUIC";
  } else if (p === "shadowsocks") {
    tag = s === "shadowtls" ? "SS-ShadowTLS" : "SS";
  } else if (p === "trojan") {
    tag = "Trojan";
  } else if (p === "vmess") {
    tag = t === "ws" ? "VMess-WS" : "VMess";
  } else if (p === "anytls") {
    tag = "AnyTLS";
  } else if (p === "naive") {
    tag = "Naive";
  } else if (p === "wireguard") {
    tag = "WireGuard";
  } else if (p === "snell") {
    tag = s === "shadowtls" ? "Snell-ShadowTLS" : "Snell";
  } else if (p === "socks") {
    tag = "SOCKS5";
  } else if (p === "http") {
    tag = "HTTP";
  }

  const host = (nodeName || "").trim();

  return host ? `${host}-${tag}` : tag;
}

export function formFromItem(item: InboundApiItem): InboundForm {
  return {
    id: item.id,
    nodeId: String(item.nodeId),
    kernelType: item.kernelType,
    name: item.name,
    protocol: item.protocol,
    listen: item.listen,
    port: String(item.port),
    uuid: item.settings.uuid ?? "",
    flowVision: Boolean(item.settings.flow),
    password: item.settings.password ?? "",
    method: item.settings.method ?? "",
    snellVersion: item.settings.snellVersion
      ? String(item.settings.snellVersion)
      : "",
    snellMode: item.settings.snellMode ?? "",
    masquerade: item.settings.masquerade ?? "",
    backendPort: item.settings.backendPort ?? 0,
    portHopping: item.settings.portHopping ?? "",
    username: item.settings.username ?? "",
    vlessEnc: Boolean(item.settings.decryption),
    decryption: item.settings.decryption ?? "",
    wgPrivateKey: item.settings.privateKey ?? "",
    wgPeerPrivateKey: item.settings.peerPrivateKey ?? "",
    wgPeerAddress: item.settings.peerAddress ?? "",
    wgMtu: item.settings.mtu ? String(item.settings.mtu) : "",
    transportType: item.transport.type || "tcp",
    path: item.transport.path ?? "",
    host: item.transport.host ?? "",
    serviceName: item.transport.serviceName ?? "",
    xhttpMode: item.transport.mode || "auto",
    securityType: item.security.type || "none",
    sni: item.security.sni ?? "",
    alpn: (item.security.alpn ?? []).join(","),
    fingerprint: item.security.fingerprint ?? "",
    certMode:
      item.security.certMode === "file" &&
      (item.security.certFile ?? "").toLowerCase().includes("caddy")
        ? "gateway"
        : item.security.certMode || "self",
    certFile: item.security.certFile ?? "",
    keyFile: item.security.keyFile ?? "",
    realityDest: item.security.realityDest ?? "",
    realityPrivateKey: item.security.realityPrivateKey ?? "",
    realityShortIds: (item.security.realityShortIds ?? []).join(","),
    realityMinClientVer: item.security.realityMinClientVer ?? "",
    shadowTlsPassword: item.security.shadowTlsPassword ?? "",
    acmeEmail: item.security.acmeEmail ?? "",
    acmeDns: item.security.acmeDns ?? "",
    acmeDnsKey: "",
    acmeDnsSecret: "",
    acmeDnsSet: Boolean(item.security.acmeDnsSet),
    shareAddressMode:
      item.shareAddressMode ?? (item.shareHost ? "custom" : "auto"),
    shareHost: item.shareHost,
    remark: item.remark,
    extra: item.extra,
    relayOnly: item.relayOnly,
    acceptProxyProtocol: item.acceptProxyProtocol,
    relayWhitelist: item.relayWhitelist,
    whitelistExtra: item.whitelistExtra,
    rateUpMbps: item.rateUpMbps ? String(item.rateUpMbps) : "",
    rateDownMbps: item.rateDownMbps ? String(item.rateDownMbps) : "",
    outboundId: item.outboundId ? String(item.outboundId) : "",
    outboundIpStrategy: item.outboundIpStrategy || "auto",
    splitRules: splitFormFromItem(item),
    enabled: item.enabled,
    reuse443: Boolean(item.reuse443),
    realityMode: item.realityMode ?? "",
  };
}

/** An inbound's 分流 rules as edited. */
export function splitFormFromItem(item: InboundApiItem): SplitRuleForm[] {
  return (item.splitRules ?? []).map((r) => ({
    categories: r.categories ?? [],
    domains: (r.domains ?? []).join(", "),
    ips: (r.ips ?? []).join(", "),
    action: r.action,
    outboundId: r.outboundId ? String(r.outboundId) : "",
  }));
}

export function splitPayload(
  rules: SplitRuleForm[],
): InboundMutationPayload["splitRules"] {
  return rules.map((r) => ({
    categories: r.categories,
    domains: splitList(r.domains),
    ips: splitList(r.ips),
    action: r.action,
    outboundId: r.action === "proxy" ? Number(r.outboundId) || 0 : undefined,
  }));
}

export const uuidProtocols = ["vless", "vmess", "tuic"];
export const passwordProtocols = [
  "trojan",
  "shadowsocks",
  "hysteria2",
  "tuic",
  "anytls",
  "snell",
  "naive",
  "socks",
  "http",
];

/** Protocols with a username next to the password. */
export const usernameProtocols = ["naive", "socks", "http"];

/** TLS on these protocols defaults its SNI server-side, so it is optional. */
export const sniOptionalProtocols = ["hysteria2", "tuic", "anytls"];

function splitList(v: string): string[] {
  return v
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function visionAllowed(form: InboundForm): boolean {
  return (
    form.protocol === "vless" &&
    form.transportType === "tcp" &&
    (form.securityType !== "none" || (vlessEncAllowed(form) && form.vlessEnc))
  );
}

/** VLESS Encryption is an Xray feature. */
export function vlessEncAllowed(form: InboundForm): boolean {
  return form.protocol === "vless" && form.kernelType === "xray";
}

export function toPayload(form: InboundForm): InboundMutationPayload {
  const usesUUID = uuidProtocols.includes(form.protocol);
  const usesPassword = passwordProtocols.includes(form.protocol);
  const allow443 = supports443Reuse(form.protocol, form.securityType);
  const effectiveReuse443 = allow443 && form.reuse443;
  const effectiveListen =
    !effectiveReuse443 &&
    !form.relayOnly &&
    !form.acceptProxyProtocol &&
    form.listen.trim() === "127.0.0.1"
      ? "::"
      : form.listen.trim();

  return {
    id: form.id,
    nodeId: form.nodeId ? Number(form.nodeId) : undefined,
    kernelType: form.kernelType,
    name: form.name.trim(),
    protocol: form.protocol,
    listen: effectiveListen,
    port: form.port.trim() ? Number(form.port) : 0,
    settings: {
      uuid: usesUUID ? form.uuid.trim() : undefined,
      flow:
        visionAllowed(form) && form.flowVision ? "xtls-rprx-vision" : undefined,
      password: usesPassword ? form.password.trim() : undefined,
      method: form.protocol === "shadowsocks" ? form.method : undefined,
      snellVersion:
        form.protocol === "snell" && form.snellVersion
          ? Number(form.snellVersion)
          : undefined,
      snellMode:
        form.protocol === "snell" && form.snellVersion === "6"
          ? form.snellMode || undefined
          : undefined,
      masquerade:
        form.protocol === "hysteria2" ? form.masquerade.trim() : undefined,
      backendPort: form.backendPort || undefined,
      portHopping:
        form.protocol === "hysteria2"
          ? form.portHopping.trim() || undefined
          : undefined,
      username: usernameProtocols.includes(form.protocol)
        ? form.username.trim() || undefined
        : undefined,
      decryption:
        vlessEncAllowed(form) && form.vlessEnc
          ? form.decryption || "auto"
          : undefined,
      privateKey:
        form.protocol === "wireguard"
          ? form.wgPrivateKey || undefined
          : undefined,
      peerPrivateKey:
        form.protocol === "wireguard"
          ? form.wgPeerPrivateKey || undefined
          : undefined,
      peerAddress:
        form.protocol === "wireguard"
          ? form.wgPeerAddress.trim() || undefined
          : undefined,
      mtu:
        form.protocol === "wireguard" && form.wgMtu.trim()
          ? Number(form.wgMtu)
          : undefined,
    },
    transport: {
      type: form.transportType,
      path: form.path.trim() || undefined,
      host: form.host.trim() || undefined,
      serviceName: form.serviceName.trim() || undefined,
      mode: form.transportType === "xhttp" ? form.xhttpMode : undefined,
    },
    security: {
      type: form.securityType,
      sni: form.sni.trim() || undefined,
      alpn: form.alpn.trim() ? splitList(form.alpn) : undefined,
      fingerprint: form.fingerprint.trim() || undefined,
      certMode: form.securityType === "tls" ? form.certMode : undefined,
      certFile: form.certFile.trim() || undefined,
      keyFile: form.keyFile.trim() || undefined,
      realityDest: form.realityDest.trim() || undefined,
      realityPrivateKey: form.realityPrivateKey.trim() || undefined,
      realityShortIds: form.realityShortIds.trim()
        ? splitList(form.realityShortIds)
        : undefined,
      realityMinClientVer:
        form.securityType === "reality"
          ? form.realityMinClientVer.trim() || undefined
          : undefined,
      shadowTlsPassword:
        form.securityType === "shadowtls"
          ? form.shadowTlsPassword.trim() || undefined
          : undefined,
      ...(form.securityType === "tls" && form.certMode === "acme"
        ? {
            acmeEmail: form.acmeEmail.trim() || undefined,
            acmeDns: form.acmeDns || undefined,
            // Empty keeps the stored credentials when editing.
            acmeDnsKey: form.acmeDnsKey.trim() || undefined,
            acmeDnsSecret: form.acmeDnsSecret.trim() || undefined,
          }
        : {}),
    },
    extra: form.extra.trim(),
    shareAddressMode: form.shareAddressMode,
    shareHost: form.shareAddressMode === "custom" ? form.shareHost.trim() : "",
    remark: form.remark.trim(),
    relayOnly: form.relayOnly || form.acceptProxyProtocol,
    acceptProxyProtocol: form.acceptProxyProtocol,
    relayWhitelist: form.relayWhitelist,
    whitelistExtra: form.relayWhitelist ? form.whitelistExtra.trim() : "",
    rateUpMbps: rateMbps(form.rateUpMbps),
    rateDownMbps: rateMbps(form.rateDownMbps),
    outboundId: Number(form.outboundId) || 0,
    outboundIpStrategy: form.outboundIpStrategy,
    splitRules: splitPayload(form.splitRules),
    enabled: form.enabled,
    reuse443: effectiveReuse443,
    realityMode: form.securityType === "reality" ? form.realityMode : "",
  };
}

export function protocolCap(
  caps: KernelCapabilitiesApiData | null,
  kernelType: string,
  protocol: string,
): KernelProtocolCap | undefined {
  return caps?.kernels
    .find((k) => k.type === kernelType)
    ?.protocols?.find((p) => p.protocol === protocol);
}

export function describeInbound(item: InboundApiItem): string {
  if (item.importedSummary) return item.importedSummary;
  const parts = [PROTOCOL_LABELS[item.protocol] ?? item.protocol];

  const implicitTransport = [
    "shadowsocks",
    "snell",
    "hysteria2",
    "tuic",
    "anytls",
    "naive",
    "socks",
    "http",
    "wireguard",
  ];

  if (!implicitTransport.includes(item.protocol)) {
    parts.push(TRANSPORT_LABELS[item.transport.type] ?? item.transport.type);
  }
  if (item.protocol === "snell" && item.settings.snellVersion) {
    parts[0] = `Snell v${item.settings.snellVersion}`;
  }
  if (item.security.type && item.security.type !== "none") {
    parts.push(SECURITY_LABELS[item.security.type] ?? item.security.type);
  }
  if (item.settings.decryption) {
    parts.push("Encryption");
  }
  if (item.settings.flow) {
    parts.push("Vision");
  }
  if (item.security.certMode === "acme") {
    parts.push("ACME");
  }
  if (item.settings.portHopping) {
    parts.push("端口跳跃");
  }
  if (item.reuse443) {
    parts.push("443复用");
  }

  return parts.join(" + ");
}

/**
 * 简洁协议模板名（用于节点列表「协议 / 端口」列）：
 * 优先精确匹配创建模板名（如 VLESS + Reality + Vision、Shadowsocks、HTTP），
 * 不追加多余的 TCP / ACME / 443复用 等长后缀，避免表格拥挤变形。
 */
export function describeInboundPreset(item: InboundApiItem): string {
  if (item.importedSummary) return item.importedSummary;
  const matched = PRESETS.find((p) => {
    if (p.protocol !== item.protocol) return false;
    if (p.transport !== (item.transport.type || "tcp")) return false;
    if (p.security !== (item.security.type || "none")) return false;
    if (Boolean(p.vision) !== Boolean(item.settings.flow)) return false;
    if (Boolean(p.vlessEnc) !== Boolean(item.settings.decryption)) return false;

    return true;
  });

  if (matched) return matched.label;

  const base = PROTOCOL_LABELS[item.protocol] ?? item.protocol;
  const parts = [base];

  if (item.transport.type && item.transport.type !== "tcp") {
    parts.push(TRANSPORT_LABELS[item.transport.type] ?? item.transport.type);
  }
  if (item.security.type && item.security.type !== "none") {
    parts.push(SECURITY_LABELS[item.security.type] ?? item.security.type);
  }
  if (item.settings.flow) {
    parts.push("Vision");
  }

  return parts.join(" + ");
}

/** A typed speed limit as whole Mbit/s; blank or invalid is 0 (no limit). */
export function rateMbps(v: string): number {
  const n = Math.round(Number(v.trim()));

  return Number.isFinite(n) && n > 0 ? n : 0;
}
