import type {
  DecoyTemplateApiItem,
  GatewayRouteApiItem,
  GatewayStatusResponse,
  KernelApiItem,
  NodeApiItem,
} from "@/api/types";
import type { InstallRequest } from "@/pages/inbound/kernel-panel";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileCode2,
  Gauge,
  Globe,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  Wrench,
} from "lucide-react";

import {
  type GatewayVersionOption,
  applyGateway,
  controlGateway,
  deleteGatewayRoute,
  getGatewayStatus,
  getGatewayVersions,
  getKernelList,
  getNodeList,
  installGateway,
  listGatewayDecoys,
  listGatewayRoutes,
  saveGatewayRoute,
  saveGatewaySettings,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { ConfirmModal } from "@/components/confirm-modal";
import {
  EmptyHint,
  PageHeader,
  PageTabs,
  RowActionButton,
  StatusPill,
} from "@/components/page-kit";
import { useLatestRequest } from "@/hooks/use-latest-request";
import { DecoySitesPanel } from "@/pages/gateway/decoy-panel";
import { KernelsTab } from "@/pages/node/kernels-tab";
import { NodeTunePanel } from "@/pages/node/tune-modal";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Select, SelectItem } from "@/shadcn-bridge/heroui/select";
import { Switch } from "@/shadcn-bridge/heroui/switch";

type ConfigTab = "kernels" | "gateway" | "decoy" | "tune";

interface ServerConfigLocationState {
  tab?: ConfigTab;
  nodeId?: number;
  install?: InstallRequest;
}

const FALLBACK_DECOY_TEMPLATES: Array<{ id: string; name: string }> = [
  { id: "ai_hub", name: "OpenWeights AI 开源模型镜像站（内置）" },
  { id: "video_stream", name: "VeloStream 4K 影音流媒体站（内置）" },
  { id: "tech_blog", name: "Systems & Craft 极客技术博客（内置）" },
];

type RouteFilter = "all" | "real_site" | "static_decoy" | "neighbor";

function classifyRoute(
  r: GatewayRouteApiItem,
): "real_site" | "static_decoy" | "neighbor" {
  if (r.mode === "reality_neighbor") return "neighbor";
  if (r.mode === "caddy_proxy" || (r.proxyPort ?? 0) > 0) return "real_site";

  return "static_decoy";
}

interface RouteDraft {
  domain: string;
  kind: "real_site" | "static_decoy" | "neighbor";
  port: string;
  decoy: string;
  cf: boolean;
  remark: string;
}

const EMPTY_ROUTE_DRAFT: RouteDraft = {
  domain: "",
  kind: "real_site",
  port: "3000",
  decoy: "ai_hub",
  cf: false,
  remark: "",
};

function normalizeDecoyId(id?: string): string {
  if (!id || id === "ai_hub") return "ai_hub";
  if (id === "cloud_status" || id === "video_stream") return "video_stream";
  if (id === "minimal" || id === "tech_blog") return "tech_blog";

  return id;
}

function routeDraftFromItem(r: GatewayRouteApiItem): RouteDraft {
  const kind = classifyRoute(r);
  const effectivePort =
    kind === "real_site"
      ? (r.proxyPort ?? 0) > 0
        ? String(r.proxyPort)
        : String(r.backendPort)
      : String(r.backendPort);

  return {
    domain: r.domain,
    kind,
    port: effectivePort,
    decoy: normalizeDecoyId(r.decoyTemplate),
    cf: r.useCfHeaders,
    remark: r.remark || "",
  };
}

/** Extract clean Caddy version token, ignoring any stderr JSON warn lines from older agents. */
function cleanCaddyVersion(raw?: string): string {
  const s = (raw || "").trim();

  if (!s) return "";
  const match = s.match(/v\d+\.\d+\.\d+(?:[-+.\w]*)?/);

  if (match) return match[0];
  if (s.startsWith("{")) return "v2";

  return s.split(/\s+/)[0] || s;
}

function cleanNginxVersion(raw?: string): string {
  const s = (raw || "").trim();

  if (!s) return "";
  const match = s.match(/nginx\/[\d.]+/i);

  return match ? match[0] : s;
}

function nodePrimaryIp(n?: NodeApiItem): string {
  if (!n) return "";

  return String(n.serverIpV4 || n.serverIp || "").trim();
}

/**
 * 服务器配置：按单台服务器集中完成三大底层基建配置：
 * - 第一行 Tab：选择目标服务器
 * - 配置顺序提示条：① 安装内核 → ② 443 网关（可选）→ ③ TCP 调优 → 去「节点」建站
 * - 第二行 Tab：内核管理 | 443 网关 | TCP 调优
 */
export default function GatewayPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state ?? {}) as ServerConfigLocationState;

  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [nodeId, setNodeId] = useState<number>(navState.nodeId || 0);
  const [serverDropdownOpen, setServerDropdownOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState("");
  const serverPickerRef = useRef<HTMLDivElement | null>(null);
  const [subTab, setSubTab] = useState<ConfigTab>(
    navState.install ? "kernels" : (navState.tab ?? "kernels"),
  );
  const [installReq, setInstallReq] = useState<InstallRequest | null>(
    navState.install ?? null,
  );

  useEffect(() => {
    if (!serverDropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        serverPickerRef.current &&
        !serverPickerRef.current.contains(e.target as Node)
      ) {
        setServerDropdownOpen(false);
      }
    };

    document.addEventListener("mousedown", onDocClick);

    return () => document.removeEventListener("mousedown", onDocClick);
  }, [serverDropdownOpen]);

  // Consume one-shot route state
  useEffect(() => {
    if (location.state) {
      navigate(location.pathname, { replace: true });
    }
  }, [location.state, location.pathname, navigate]);

  // 443 Gateway state
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [statusData, setStatusData] = useState<GatewayStatusResponse | null>(
    null,
  );
  const [routes, setRoutes] = useState<GatewayRouteApiItem[]>([]);
  const [decoyTemplates, setDecoyTemplates] = useState<DecoyTemplateApiItem[]>(
    [],
  );
  const [allKernels, setAllKernels] = useState<KernelApiItem[]>([]);

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [acmeEmail, setAcmeEmail] = useState("");
  const [httpPort, setHttpPort] = useState("81");
  const [httpsPort, setHttpsPort] = useState("444");
  const [blackholePort, setBlackholePort] = useState("59999");

  // Route modal state
  const [routeModalOpen, setRouteModalOpen] = useState(false);
  const [routeFilter, setRouteFilter] = useState<RouteFilter>("all");
  const [editingRoute, setEditingRoute] = useState<GatewayRouteApiItem | null>(
    null,
  );
  const [deletingRoute, setDeletingRoute] =
    useState<GatewayRouteApiItem | null>(null);
  const [deletingRouteBusy, setDeletingRouteBusy] = useState(false);
  const [routeDraft, setRouteDraft] = useState<RouteDraft>(EMPTY_ROUTE_DRAFT);
  const isLatestGateway = useLatestRequest(nodeId);

  // Config & logs viewer modal
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [logsText, setLogsText] = useState("");
  const [nginxConfText, setNginxConfText] = useState("");
  const [caddyfileText, setCaddyfileText] = useState("");

  const loadNodes = useCallback(async () => {
    const res = await getNodeList();

    if (res.code === 0 && Array.isArray(res.data)) {
      const locals = res.data.filter((n) => Number(n.isRemote ?? 0) !== 1);

      setNodes(locals);
      setNodeId((prev) => {
        if (prev && locals.some((n) => n.id === prev)) return prev;
        const firstOnline = locals.find((n) => n.status === 1) ?? locals[0];

        return firstOnline?.id ?? 0;
      });
    }
  }, []);

  const loadGateway = useCallback(
    async (id: number, withLogs = false, silent = false) => {
      if (!id) return;
      const isCurrent = isLatestGateway();

      if (!silent) setLoading(true);
      try {
        const [res, routesRes] = await Promise.all([
          getGatewayStatus(id, withLogs),
          listGatewayRoutes(id),
        ]);

        if (!isCurrent()) return;

        if (res.code === 0 && res.data) {
          setStatusData(res.data);
          setAcmeEmail(res.data.settings.acmeEmail || "");
          setHttpPort(String(res.data.settings.httpPort || 81));
          setHttpsPort(String(res.data.settings.httpsPort || 444));
          setBlackholePort(String(res.data.settings.blackholePort || 59999));
          if (withLogs && res.data.agent) {
            setLogsText(res.data.agent.logs || "暂无日志");
            setNginxConfText(res.data.agent.nginxConfig || "尚未生成");
            setCaddyfileText(res.data.agent.caddyConfig || "尚未生成");
          }
        } else if (!silent) {
          toast.error(res.msg || "获取 443 网关状态失败");
        }
        if (routesRes.code === 0 && Array.isArray(routesRes.data)) {
          setRoutes(routesRes.data);
        }
      } finally {
        if (!silent && isCurrent()) setLoading(false);
      }
    },
    [isLatestGateway],
  );

  const loadDecoyTemplates = useCallback(async () => {
    try {
      const res = await listGatewayDecoys();

      if (res.code === 0 && Array.isArray(res.data)) {
        setDecoyTemplates(res.data);
      }
    } catch {
      // keep fallback templates
    }
  }, []);

  const loadKernelsSummary = useCallback(async () => {
    try {
      const res = await getKernelList();

      if (res.code === 0 && Array.isArray(res.data)) {
        setAllKernels(res.data);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadNodes();
    void loadDecoyTemplates();
    void loadKernelsSummary();
  }, [loadNodes, loadDecoyTemplates, loadKernelsSummary]);

  // Immediately reset server-specific gateway state when switching servers so
  // previous server's status/routes/settings can never bleed into the new one.
  useEffect(() => {
    setStatusData(null);
    setRoutes([]);
    setAcmeEmail("");
    setHttpPort("81");
    setHttpsPort("444");
    setBlackholePort("59999");
    setLogsText("");
    setNginxConfText("");
    setCaddyfileText("");
  }, [nodeId]);

  const currentNode = useMemo(
    () => nodes.find((n) => n.id === nodeId) ?? null,
    [nodes, nodeId],
  );
  const st = statusData?.agent;

  useEffect(() => {
    if (nodeId <= 0) return;
    // On non-gateway tabs, only silently probe online nodes so switching to an
    // offline server never blocks waiting for WS RPC timeout.
    if (subTab !== "gateway" && currentNode && currentNode.status !== 1) return;
    void loadGateway(nodeId, false, subTab !== "gateway");
  }, [nodeId, subTab, currentNode, loadGateway]);

  const handleInstall = async () => {
    if (!nodeId) return;
    setInstalling(true);
    try {
      const res = await installGateway(nodeId);

      if (res.code === 0) {
        toast.success("原生 Nginx + Caddy 443 网关安装完成！");
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "安装失败");
      }
    } finally {
      setInstalling(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!nodeId) return;
    setApplying(true);
    try {
      const res = await saveGatewaySettings({
        nodeId,
        acmeEmail: acmeEmail.trim(),
        httpPort: Number(httpPort) || 81,
        httpsPort: Number(httpsPort) || 444,
        blackholePort: Number(blackholePort) || 59999,
      });

      if (res.code === 0) {
        toast.success(
          res.msg && res.msg !== "操作成功" ? res.msg : "网关参数已保存并重载",
        );
        setSettingsOpen(false);
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "保存失败");
      }
    } finally {
      setApplying(false);
    }
  };

  const handleApply = async () => {
    if (!nodeId) return;
    setApplying(true);
    try {
      const res = await applyGateway(nodeId, false);

      if (res.code === 0) {
        toast.success("443 网关配置已通过预检并原子热重载成功！");
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "下发失败");
      }
    } finally {
      setApplying(false);
    }
  };

  const handleDryRun = async () => {
    if (!nodeId) return;
    setDryRunning(true);
    try {
      const res = await applyGateway(nodeId, true);

      if (res.code === 0) {
        toast.success(
          "Dry-Run 预检通过：nginx -t 与 caddy validate 全部正常，未改动线上配置",
        );
      } else {
        toast.error(res.msg || "配置预检未通过");
      }
    } finally {
      setDryRunning(false);
    }
  };

  const [upgradingCaddy, setUpgradingCaddy] = useState(false);
  const [upgradingNginx, setUpgradingNginx] = useState(false);
  const [caddyUpgradeOpen, setCaddyUpgradeOpen] = useState(false);
  const [caddyVersions, setCaddyVersions] = useState<GatewayVersionOption[]>(
    [],
  );
  const [caddyVersionsLoading, setCaddyVersionsLoading] = useState(false);
  const [targetCaddyVersion, setTargetCaddyVersion] = useState("");
  const [nginxUpgradeOpen, setNginxUpgradeOpen] = useState(false);
  const [nginxChannel, setNginxChannel] = useState<"distro" | "official">(
    "distro",
  );

  const openCaddyUpgradeModal = async () => {
    setCaddyUpgradeOpen(true);
    setCaddyVersionsLoading(true);
    try {
      const res = await getGatewayVersions();

      if (res.code === 0 && Array.isArray(res.data?.caddy)) {
        setCaddyVersions(res.data.caddy);
        if (res.data.caddy.length > 0) {
          setTargetCaddyVersion(res.data.caddy[0].version);
        }
      }
    } finally {
      setCaddyVersionsLoading(false);
    }
  };

  const handleControl = async (
    service: "nginx" | "caddy" | "all",
    action:
      | "start"
      | "stop"
      | "restart"
      | "reload"
      | "upgrade_caddy"
      | "upgrade_nginx",
    opts?: { version?: string; channel?: "distro" | "official" },
  ) => {
    if (!nodeId) return;
    if (action === "upgrade_caddy") setUpgradingCaddy(true);
    if (action === "upgrade_nginx") setUpgradingNginx(true);
    try {
      const res = await controlGateway(nodeId, service, action, opts);

      if (res.code === 0) {
        toast.success(
          action === "upgrade_caddy"
            ? `Caddy 已安全热升级至 ${opts?.version || "最新版本"}（配置预检通过，业务零中断）`
            : action === "upgrade_nginx"
              ? "Nginx 已安全升级并平滑重载（现有连接未中断）"
              : "服务操作成功",
        );
        if (action === "upgrade_caddy") setCaddyUpgradeOpen(false);
        if (action === "upgrade_nginx") setNginxUpgradeOpen(false);
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "操作失败");
      }
    } finally {
      if (action === "upgrade_caddy") setUpgradingCaddy(false);
      if (action === "upgrade_nginx") setUpgradingNginx(false);
    }
  };

  const openNewRoute = (kind: RouteDraft["kind"] = "real_site") => {
    setEditingRoute(null);
    setRouteDraft({
      ...EMPTY_ROUTE_DRAFT,
      kind,
      port: kind === "real_site" ? "3000" : kind === "neighbor" ? "28443" : "",
    });
    setRouteModalOpen(true);
  };

  const openEditRoute = (r: GatewayRouteApiItem) => {
    setEditingRoute(r);
    setRouteDraft(routeDraftFromItem(r));
    setRouteModalOpen(true);
  };

  const handleSaveRoute = async () => {
    if (!nodeId) return;
    if (!routeDraft.domain.trim()) {
      toast.error("请输入域名");

      return;
    }
    const cHttp = Number(httpPort) || 81;
    const cHttps = Number(httpsPort) || 444;
    const enteredPort = Number(routeDraft.port) || 0;
    let mode: "reality_self" | "reality_neighbor" | "caddy_proxy" =
      "caddy_proxy";
    let backendPort = enteredPort;
    let proxyPort = 0;

    if (routeDraft.kind === "real_site") {
      if (
        !enteredPort ||
        enteredPort < 1 ||
        enteredPort > 65535 ||
        enteredPort === 80 ||
        enteredPort === 443 ||
        enteredPort === cHttp ||
        enteredPort === cHttps
      ) {
        toast.error(
          `业务反代端口不能为网关端口 (80/443/${cHttp}/${cHttps})，请填写本地应用端口（如 3000 / 5244 / 8080）`,
        );

        return;
      }
      if (editingRoute && editingRoute.inboundId > 0) {
        mode = "reality_self";
        backendPort = editingRoute.backendPort;
        proxyPort = enteredPort;
      } else {
        mode = "caddy_proxy";
        backendPort = enteredPort;
        proxyPort = 0;
      }
    } else if (routeDraft.kind === "static_decoy") {
      mode = "reality_self";
      backendPort = editingRoute?.inboundId ? editingRoute.backendPort : cHttps;
      proxyPort = 0;
    } else {
      mode = "reality_neighbor";
      proxyPort = 0;
      if (!enteredPort || enteredPort < 1 || enteredPort > 65535) {
        toast.error("请填写有效的本地节点监听端口 (1-65535)");

        return;
      }
    }
    const res = await saveGatewayRoute({
      id: editingRoute?.id,
      nodeId,
      domain: routeDraft.domain.trim(),
      mode,
      backendPort,
      proxyPort,
      decoyTemplate: routeDraft.decoy,
      useCfHeaders: routeDraft.cf,
      remark: routeDraft.remark.trim(),
      enabled: true,
    });

    if (res.code === 0) {
      toast.success(
        res.msg && res.msg !== "操作成功"
          ? res.msg
          : "路由已保存并自动应用到 443 网关",
      );
      setRouteModalOpen(false);
      await loadGateway(nodeId);
    } else {
      toast.error(res.msg || "保存路由失败");
    }
  };

  const handleDeleteRoute = (r: GatewayRouteApiItem) => {
    setDeletingRoute(r);
  };

  const confirmDeleteRoute = async () => {
    if (!deletingRoute) return;
    setDeletingRouteBusy(true);
    try {
      const res = await deleteGatewayRoute(deletingRoute.id);

      if (res.code === 0) {
        toast.success("已删除路由并重载 443 网关");
        setDeletingRoute(null);
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "删除失败");
      }
    } finally {
      setDeletingRouteBusy(false);
    }
  };

  const openLogs = async () => {
    setLogsModalOpen(true);
    await loadGateway(nodeId, true);
  };

  const hasInstalledKernel = useMemo(
    () =>
      allKernels.some(
        (k) =>
          k.nodeId === nodeId &&
          k.kernelType !== "gost" &&
          k.status !== "removed",
      ),
    [allKernels, nodeId],
  );
  const gatewayInstalled = Boolean(st?.nginxInstalled && st?.caddyInstalled);

  const configTabs: Array<{
    key: ConfigTab;
    label: string;
    badge: React.ReactNode;
  }> = [
    {
      key: "kernels",
      label: "① 内核管理",
      badge: hasInstalledKernel ? (
        <span className="rounded bg-success/20 px-1.5 py-0.5 font-sans text-[10px] font-medium text-success-800 dark:text-success">
          ✓ 已装
        </span>
      ) : (
        <span className="rounded bg-warning/25 px-1.5 py-0.5 font-sans text-[10px] font-medium text-warning-800 dark:text-warning">
          必装
        </span>
      ),
    },
    {
      key: "gateway",
      label: "② 443 网关",
      badge: gatewayInstalled ? (
        <span className="rounded bg-success/20 px-1.5 py-0.5 font-sans text-[10px] font-medium text-success-800 dark:text-success">
          ✓ 已装
        </span>
      ) : (
        <span className="rounded bg-default-200/80 px-1.5 py-0.5 font-sans text-[10px] font-medium text-default-600 dark:bg-default-100">
          可选
        </span>
      ),
    },
    {
      key: "decoy",
      label: "③ 伪装站点",
      badge: (
        <span className="rounded bg-default-200/80 px-1.5 py-0.5 font-sans text-[10px] font-medium text-default-600 dark:bg-default-100">
          全局·可选
        </span>
      ),
    },
    {
      key: "tune",
      label: "④ TCP 调优",
      badge: (
        <span className="rounded bg-primary/20 px-1.5 py-0.5 font-sans text-[10px] font-medium text-primary-700 dark:text-primary">
          推荐
        </span>
      ),
    },
  ];

  const TAB_HINTS: Record<
    ConfigTab,
    {
      icon: React.ReactNode;
      tag: string;
      tagClass: string;
      benefit: string;
      skip: string;
    }
  > = {
    kernels: {
      icon: <Cpu className="h-3.5 w-3.5 shrink-0 text-warning-700" />,
      tag: "必装",
      tagClass: "text-warning-700 dark:text-warning",
      benefit:
        "提供 Xray / sing-box 代理核心，装完即可搭建节点（默认已选兼容小火箭的 Xray v26.7.28；需要 Hysteria2 / TUIC 再装 sing-box）",
      skip: "不装无法创建任何节点",
    },
    gateway: {
      icon: <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />,
      tag: "按需安装",
      tagClass: "text-foreground",
      benefit:
        "让自有伪装站、多个 Reality 节点和普通 HTTPS 网站共用 443 端口并自动签 SSL 证书",
      skip: "不装也能正常建节点（无域名时单个 Reality 可直接独占 443 或使用随机端口）",
    },
    decoy: {
      icon: <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />,
      tag: "全局共享 · 按需上传",
      tagClass: "text-foreground",
      benefit:
        "上传 AI 生成的大流量静态伪装页，配合「443 网关」让自有域名更逼真抗主动探测",
      skip: "不传默认使用内置 3 套模板，不使用自有伪装域名可直接忽略",
    },
    tune: {
      icon: <Gauge className="h-3.5 w-3.5 shrink-0 text-primary" />,
      tag: "可选但推荐",
      tagClass: "text-primary",
      benefit:
        "一键开启 BBR 拥塞控制与大窗口缓冲，明显改善跨国晚高峰丢包与提速",
      skip: "不调也能正常连接，只是高延迟线路峰值速度可能偏低",
    },
  };
  const activeHint = TAB_HINTS[subTab];

  const decoyOptionList = useMemo(
    () =>
      decoyTemplates.length > 0
        ? decoyTemplates.map((t) => ({
            id: t.id,
            name: `${t.name}${t.builtin ? "（内置）" : "（自定义）"}`,
          }))
        : FALLBACK_DECOY_TEMPLATES,
    [decoyTemplates],
  );

  const certDaysByDomain = useMemo(() => {
    const map = new Map<string, number>();

    (st?.certs ?? []).forEach((c) => {
      if (c.domain) map.set(c.domain.toLowerCase(), c.daysLeft);
    });

    return map;
  }, [st?.certs]);

  const routeCounts = useMemo(() => {
    const c = {
      all: routes.length,
      real_site: 0,
      static_decoy: 0,
      neighbor: 0,
    };

    routes.forEach((r) => {
      c[classifyRoute(r)] += 1;
    });

    return c;
  }, [routes]);

  const filteredRoutes = useMemo(
    () =>
      routeFilter === "all"
        ? routes
        : routes.filter((r) => classifyRoute(r) === routeFilter),
    [routes, routeFilter],
  );

  const decoyNameById = useMemo(() => {
    const map = new Map<string, string>();

    decoyOptionList.forEach((t) => {
      map.set(t.id, t.name.replace(/（内置）|（自定义）/g, ""));
    });

    return map;
  }, [decoyOptionList]);

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="按单台服务器集中配置内核（Xray / sing-box）、443 复用网关、伪装站点与 TCP/BBR 调优"
        title="服务器配置"
      />

      {/* 第一行：优雅的搜索式服务器选择器（支持大量服务器、隐藏外露 IP） */}
      <div
        className={`rounded-xl border border-border bg-content1 px-3.5 py-2 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition ${
          subTab === "decoy" ? "opacity-80" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-default-600">
              <Server className="h-3.5 w-3.5 text-primary" />
              当前服务器
            </span>
            {nodes.length === 0 ? (
              <span className="text-xs text-default-400">
                暂无服务器，请先在「服务器列表」添加并上线 Agent
              </span>
            ) : (
              <div className="flex items-center gap-1.5">
                <div ref={serverPickerRef} className="relative">
                  <button
                    aria-expanded={serverDropdownOpen}
                    className="inline-flex h-8 min-w-[12.5rem] max-w-[18rem] items-center justify-between gap-2 rounded-lg border border-primary/45 bg-primary/8 px-3 text-xs font-semibold text-foreground transition hover:border-primary hover:bg-primary/12"
                    title={
                      currentNode
                        ? `${currentNode.name} (${nodePrimaryIp(currentNode) || "无 IP"})`
                        : "选择服务器"
                    }
                    type="button"
                    onClick={() => {
                      setServerDropdownOpen((v) => !v);
                      setServerSearch("");
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          currentNode?.status === 1
                            ? "bg-success"
                            : "bg-danger/70"
                        }`}
                      />
                      <span className="truncate">
                        {currentNode?.name || "请选择服务器"}
                      </span>
                      {currentNode && currentNode.status !== 1 && (
                        <span className="shrink-0 rounded bg-danger/15 px-1 text-[10px] font-medium text-danger">
                          离线
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-default-500 transition-transform ${
                        serverDropdownOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {serverDropdownOpen && (
                    <div className="absolute left-0 top-full z-40 mt-1.5 w-72 overflow-hidden rounded-xl border border-border bg-content1 shadow-lg">
                      {nodes.length > 4 && (
                        <div className="border-b border-divider p-2">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-default-400" />
                            <input
                              className="h-7 w-full rounded-md border border-divider bg-surface-subtle/60 pl-8 pr-2 text-xs text-foreground outline-none focus:border-primary"
                              placeholder="搜索服务器名称或 IP..."
                              type="text"
                              value={serverSearch}
                              onChange={(e) => setServerSearch(e.target.value)}
                            />
                          </div>
                        </div>
                      )}
                      <div className="max-h-64 overflow-y-auto p-1">
                        {nodes
                          .filter((n) => {
                            const q = serverSearch.trim().toLowerCase();

                            if (!q) return true;

                            return (
                              n.name.toLowerCase().includes(q) ||
                              nodePrimaryIp(n).toLowerCase().includes(q)
                            );
                          })
                          .map((n) => {
                            const selected = n.id === nodeId;
                            const online = n.status === 1;
                            const ip = nodePrimaryIp(n);

                            return (
                              <button
                                key={n.id}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                                  selected
                                    ? "bg-primary/10 font-semibold text-primary"
                                    : "text-foreground hover:bg-surface-subtle"
                                }`}
                                type="button"
                                onClick={() => {
                                  setNodeId(n.id);
                                  setServerDropdownOpen(false);
                                }}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`h-2 w-2 shrink-0 rounded-full ${
                                        online ? "bg-success" : "bg-danger/70"
                                      }`}
                                    />
                                    <span className="truncate">{n.name}</span>
                                    {!online && (
                                      <span className="rounded bg-danger/10 px-1 text-[10px] text-danger">
                                        离线
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-2 pl-3.5 font-mono text-[10px] text-default-400">
                                    {ip && <span>{ip}</span>}
                                    {Boolean(n.version) && (
                                      <span>v{String(n.version)}</span>
                                    )}
                                  </div>
                                </div>
                                {selected && (
                                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                                )}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>

                {nodes.length > 1 && (
                  <div className="inline-flex h-8 items-center rounded-lg border border-divider bg-surface-subtle/50 p-0.5">
                    <button
                      aria-label="上一台服务器"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-default-600 transition hover:bg-content1 hover:text-foreground"
                      title="切换上一台服务器"
                      type="button"
                      onClick={() => {
                        const idx = nodes.findIndex((n) => n.id === nodeId);
                        const prev =
                          nodes[(idx - 1 + nodes.length) % nodes.length];

                        if (prev) setNodeId(prev.id);
                      }}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1.5 font-mono text-[11px] tabular-nums text-default-500">
                      {Math.max(1, nodes.findIndex((n) => n.id === nodeId) + 1)}
                      /{nodes.length}
                    </span>
                    <button
                      aria-label="下一台服务器"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-default-600 transition hover:bg-content1 hover:text-foreground"
                      title="切换下一台服务器"
                      type="button"
                      onClick={() => {
                        const idx = nodes.findIndex((n) => n.id === nodeId);
                        const next = nodes[(idx + 1) % nodes.length];

                        if (next) setNodeId(next.id);
                      }}
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          {subTab === "decoy" ? (
            <span className="rounded-md bg-default-100 px-2 py-0.5 text-[11px] text-default-500">
              当前为全局模板库，所有服务器共享，无需按服务器重复上传
            </span>
          ) : (
            currentNode && (
              <span className="hidden text-[11px] text-default-400 sm:inline">
                在线 {nodes.filter((n) => n.status === 1).length}/{nodes.length}{" "}
                台
              </span>
            )
          )}
        </div>
      </div>

      {/* 第二行 Tab + 当前 Tab 精简说明 */}
      <div className="space-y-2 rounded-xl border border-border bg-content1 px-3.5 py-2.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="[&_.page-tabs]:mb-0">
            <PageTabs tabs={configTabs} value={subTab} onChange={setSubTab} />
          </div>

          {hasInstalledKernel ? (
            <Button
              color="primary"
              endContent={<ArrowRight className="h-3.5 w-3.5" />}
              size="sm"
              variant="flat"
              onPress={() => navigate("/inbound")}
            >
              ✓ 内核已就绪，去「节点」搭建
            </Button>
          ) : (
            <span className="text-[11px] text-default-500">
              只需先安装 <strong className="text-foreground">① 内核</strong>
              ，即可去「节点」搭建；其余三项均按需可选
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-surface-subtle/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-default-600">
          {activeHint.icon}
          <span>
            <strong className={activeHint.tagClass}>{activeHint.tag}：</strong>
            {activeHint.benefit}；
            <span className="text-default-500">{activeHint.skip}。</span>
          </span>
        </div>
      </div>

      {/* 内容区：Tab 1 内核管理 */}
      {subTab === "kernels" && (
        <KernelsTab
          fixedNodeId={nodeId || undefined}
          installRequest={installReq}
          onInstallRequestHandled={() => setInstallReq(null)}
          onKernelsLoaded={setAllKernels}
        />
      )}

      {/* 内容区：Tab 2 443 网关 */}
      {subTab === "gateway" && (
        <div className="space-y-3">
          {currentNode && (
            <div className="rounded-xl border border-border bg-content1 p-3.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="grid flex-1 grid-cols-1 gap-2.5 md:grid-cols-2">
                  {/* Nginx Status */}
                  <div className="flex items-start justify-between gap-2 rounded-lg border border-divider/80 bg-surface-subtle/40 px-3 py-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 shrink-0 text-primary" />
                        <span className="text-xs font-semibold text-foreground">
                          原生 Nginx (80 / 443 SNI)
                        </span>
                        <StatusPill
                          label={
                            st?.nginxRunning
                              ? "运行中"
                              : st?.nginxInstalled
                                ? "未运行"
                                : "未安装"
                          }
                          status={
                            st?.nginxRunning
                              ? "ok"
                              : st?.nginxInstalled
                                ? "warn"
                                : "off"
                          }
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-default-500">
                        <span className="font-mono">
                          {cleanNginxVersion(st?.nginxVersion) || "未检测"}
                        </span>
                        {st?.hasStreamPreread && (
                          <span className="inline-flex items-center gap-1 text-success">
                            <CheckCircle2 className="h-3 w-3" />
                            stream_ssl_preread
                          </span>
                        )}
                      </div>
                    </div>
                    {st?.nginxInstalled && (
                      <Button
                        className="shrink-0"
                        isDisabled={!nodeId || currentNode.status !== 1}
                        isLoading={upgradingNginx}
                        size="sm"
                        startContent={<UploadCloud className="h-3 w-3" />}
                        title="按版本/安全通道无感升级 Nginx（自动预检 + 平滑 reload 不断现有连接）"
                        variant="flat"
                        onPress={() => setNginxUpgradeOpen(true)}
                      >
                        安全升级
                      </Button>
                    )}
                  </div>

                  {/* Caddy Status */}
                  <div className="flex items-start justify-between gap-2 rounded-lg border border-divider/80 bg-surface-subtle/40 px-3 py-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Globe className="h-4 w-4 shrink-0 text-success" />
                        <span className="text-xs font-semibold text-foreground">
                          原生 Caddy (:{httpsPort} / ACME :{httpPort})
                        </span>
                        <StatusPill
                          label={
                            st?.caddyRunning
                              ? "运行中"
                              : st?.caddyInstalled
                                ? "未运行"
                                : "未安装"
                          }
                          status={
                            st?.caddyRunning
                              ? "ok"
                              : st?.caddyInstalled
                                ? "warn"
                                : "off"
                          }
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-default-500">
                        <span className="font-mono">
                          {cleanCaddyVersion(st?.caddyVersion) || "未检测"}
                        </span>
                        {st?.caddyInstalled && st?.decoyReady && (
                          <span className="inline-flex items-center gap-1 text-success">
                            <CheckCircle2 className="h-3 w-3" />
                            伪装站就绪
                          </span>
                        )}
                        {st?.certs &&
                          st.certs.slice(0, 3).map((c) => (
                            <Chip
                              key={c.domain}
                              color={c.daysLeft < 15 ? "warning" : "success"}
                              size="sm"
                              variant="flat"
                            >
                              {c.domain} · 剩{c.daysLeft}天
                            </Chip>
                          ))}
                      </div>
                    </div>
                    {st?.caddyInstalled && (
                      <Button
                        className="shrink-0"
                        color={
                          cleanCaddyVersion(st?.caddyVersion).startsWith("v2.9")
                            ? "warning"
                            : "default"
                        }
                        isDisabled={!nodeId || currentNode.status !== 1}
                        isLoading={upgradingCaddy}
                        size="sm"
                        startContent={<UploadCloud className="h-3 w-3" />}
                        title="按指定官方版本无感升级 Caddy（先跑 caddy validate 预检，失败自动回滚）"
                        variant="flat"
                        onPress={() => void openCaddyUpgradeModal()}
                      >
                        版本升级
                      </Button>
                    )}
                  </div>
                </div>

                {/* Compact action toolbar */}
                <div className="flex flex-wrap items-center gap-1.5 xl:justify-end">
                  <Button
                    color="primary"
                    isDisabled={!nodeId || currentNode.status !== 1}
                    isLoading={installing}
                    size="sm"
                    startContent={<Wrench className="h-3.5 w-3.5" />}
                    onPress={handleInstall}
                  >
                    {st?.nginxInstalled && st?.caddyInstalled
                      ? "修复网关"
                      : "一键安装网关"}
                  </Button>
                  <Button
                    isDisabled={!nodeId || currentNode.status !== 1}
                    isLoading={dryRunning}
                    size="sm"
                    startContent={<ShieldCheck className="h-3.5 w-3.5" />}
                    title="在暂存文件上执行 nginx -t 与 caddy validate，不改动线上配置"
                    variant="bordered"
                    onPress={handleDryRun}
                  >
                    预检配置
                  </Button>
                  <Button
                    isDisabled={!nodeId || currentNode.status !== 1}
                    isLoading={applying}
                    size="sm"
                    startContent={<RotateCw className="h-3.5 w-3.5" />}
                    variant="flat"
                    onPress={handleApply}
                  >
                    同步配置
                  </Button>
                  <Button
                    isDisabled={!nodeId || currentNode.status !== 1}
                    size="sm"
                    variant="bordered"
                    onPress={() => void handleControl("all", "restart")}
                  >
                    重启
                  </Button>
                  <Button
                    isDisabled={!nodeId}
                    size="sm"
                    startContent={<Settings2 className="h-3.5 w-3.5" />}
                    variant="bordered"
                    onPress={() => setSettingsOpen(true)}
                  >
                    基础参数
                  </Button>
                  <Button
                    isDisabled={!nodeId}
                    size="sm"
                    startContent={<FileCode2 className="h-3.5 w-3.5" />}
                    variant="bordered"
                    onPress={openLogs}
                  >
                    配置与日志
                  </Button>
                  <Button
                    isDisabled={!nodeId}
                    isLoading={loading}
                    size="sm"
                    startContent={<RefreshCw className="h-3.5 w-3.5" />}
                    variant="light"
                    onPress={() => void loadGateway(nodeId)}
                  >
                    刷新
                  </Button>
                </div>
              </div>

              {st?.lastError && (
                <div className="mt-2.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                  最近错误：{st.lastError}
                </div>
              )}
            </div>
          )}

          {/* 443 反代与分流中心 */}
          <div className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="space-y-2.5 border-b border-border px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      443 反代与分流中心
                    </h2>
                    <span className="rounded-full bg-default-100 px-2 py-0.5 font-mono text-[11px] text-default-600">
                      {routes.length}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-default-500">
                    统一管理本机 443
                    端口上的「真实业务站」「静态伪装站」与「邻居/外站透传」；真实业务站可直接作为
                    Reality 伪装域名无缝复用。
                  </p>
                </div>
                <Button
                  color="primary"
                  isDisabled={!nodeId}
                  size="sm"
                  startContent={<Plus className="h-3.5 w-3.5" />}
                  onPress={() => openNewRoute("real_site")}
                >
                  添加反代 / 伪装站
                </Button>
              </div>

              {/* 分类筛选胶囊 */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "all", label: "全部", dot: "" },
                    {
                      key: "real_site",
                      label: "真实业务站",
                      dot: "bg-success",
                    },
                    {
                      key: "static_decoy",
                      label: "静态伪装站",
                      dot: "bg-primary",
                    },
                    {
                      key: "neighbor",
                      label: "邻居/外站透传",
                      dot: "bg-secondary",
                    },
                  ] as const
                ).map((item) => {
                  const active = routeFilter === item.key;

                  return (
                    <button
                      key={item.key}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
                        active
                          ? "border-primary/50 bg-primary/10 font-semibold text-primary"
                          : "border-divider bg-surface-subtle/50 text-default-600 hover:border-default-400 hover:text-foreground"
                      }`}
                      type="button"
                      onClick={() => setRouteFilter(item.key)}
                    >
                      {item.dot && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${item.dot}`}
                        />
                      )}
                      <span>{item.label}</span>
                      <span className="font-mono text-[10px] opacity-75">
                        {routeCounts[item.key]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {routes.length === 0 ? (
              <div className="flex flex-col items-center gap-3 p-6 text-center">
                <p className="text-xs text-default-500">
                  当前服务器暂无 443 路由。你可以先把本机网站做成 HTTPS
                  反代（后续随时复用于 Reality），或直接创建静态伪装站。
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    color="primary"
                    isDisabled={!nodeId}
                    size="sm"
                    startContent={<Globe className="h-3.5 w-3.5" />}
                    variant="flat"
                    onPress={() => openNewRoute("real_site")}
                  >
                    + 添加真实业务站反代
                  </Button>
                  <Button
                    isDisabled={!nodeId}
                    size="sm"
                    startContent={<Sparkles className="h-3.5 w-3.5" />}
                    variant="bordered"
                    onPress={() => openNewRoute("static_decoy")}
                  >
                    + 创建静态伪装站
                  </Button>
                </div>
              </div>
            ) : filteredRoutes.length === 0 ? (
              <div className="p-4">
                <EmptyHint text="当前分类下暂无路由，切换到「全部」查看其他类型。" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[740px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-surface-header text-[11px] font-semibold text-default-600">
                      <th className="px-4 py-2">域名 / 类型 / 证书</th>
                      <th className="px-4 py-2">443 流量走向</th>
                      <th className="px-4 py-2">关联节点 / 备注</th>
                      <th className="px-4 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-divider">
                    {filteredRoutes.map((r) => {
                      const kind = classifyRoute(r);
                      const hasReality =
                        r.inboundId > 0 || r.mode === "reality_neighbor";
                      const certDays = certDaysByDomain.get(
                        r.domain.toLowerCase(),
                      );
                      const realAppPort =
                        kind === "real_site"
                          ? (r.proxyPort ?? 0) > 0
                            ? r.proxyPort!
                            : r.backendPort
                          : 0;
                      const tplLabel =
                        decoyNameById.get(normalizeDecoyId(r.decoyTemplate)) ||
                        "静态伪装站";
                      const kernelLabel =
                        r.kernelType === "singbox" ? "sing-box" : "Xray";
                      const isTlsDirectNode =
                        Boolean(r.inboundId > 0) &&
                        Boolean(r.protocol) &&
                        r.protocol !== "vless";
                      const isTlsGatewayCertNode =
                        kind === "static_decoy" && isTlsDirectNode;

                      return (
                        <tr
                          key={r.id}
                          className="transition-colors hover:bg-surface-subtle"
                        >
                          <td className="px-4 py-2.5">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 font-mono font-medium text-foreground">
                                <Globe className="h-3.5 w-3.5 shrink-0 text-default-400" />
                                <span>{r.domain}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1">
                                {kind === "real_site" && (
                                  <Chip
                                    color="success"
                                    size="sm"
                                    variant="flat"
                                  >
                                    真实业务站
                                  </Chip>
                                )}
                                {kind === "static_decoy" &&
                                  (isTlsGatewayCertNode ? (
                                    <Chip
                                      color="secondary"
                                      size="sm"
                                      variant="flat"
                                    >
                                      {(r.protocol || "TLS").toUpperCase()} ·
                                      443 复用
                                    </Chip>
                                  ) : (r.remark || "").startsWith(
                                      "TLS 证书托管",
                                    ) ? (
                                    <Chip
                                      color="default"
                                      size="sm"
                                      variant="flat"
                                    >
                                      TLS 证书托管
                                    </Chip>
                                  ) : (
                                    <Chip
                                      color="primary"
                                      size="sm"
                                      variant="flat"
                                    >
                                      静态伪装站
                                    </Chip>
                                  ))}
                                {kind === "neighbor" && (
                                  <Chip
                                    color="secondary"
                                    size="sm"
                                    variant="flat"
                                  >
                                    {isTlsDirectNode
                                      ? `${(r.protocol || "TLS").toUpperCase()} 节点透传`
                                      : "邻居/外站"}
                                  </Chip>
                                )}
                                {hasReality &&
                                  kind !== "neighbor" &&
                                  !isTlsGatewayCertNode && (
                                    <Chip
                                      color="warning"
                                      size="sm"
                                      variant="flat"
                                    >
                                      + Reality 复用
                                    </Chip>
                                  )}
                                {r.useCfHeaders && (
                                  <Chip
                                    color="danger"
                                    size="sm"
                                    title="已开启 Cloudflare 透传头（小黄云模式），不可作为 Reality 伪装站"
                                    variant="flat"
                                  >
                                    CF小黄云·禁作伪装
                                  </Chip>
                                )}
                                {kind === "neighbor" ? (
                                  <span className="text-[10px] text-default-400">
                                    不签证书
                                  </span>
                                ) : certDays !== undefined ? (
                                  <span
                                    className={`text-[10px] font-medium ${
                                      certDays < 15
                                        ? "text-warning-700"
                                        : "text-success-700 dark:text-success"
                                    }`}
                                  >
                                    SSL 剩 {certDays} 天
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] text-default-600">
                              <span className="rounded bg-default-100 px-1.5 py-0.5 text-foreground">
                                443
                              </span>
                              <ArrowRight className="h-3 w-3 text-default-400" />
                              {kind === "neighbor" ? (
                                <>
                                  <span className="rounded bg-secondary/12 px-1.5 py-0.5 text-secondary-700 dark:text-secondary">
                                    {kernelLabel} :{r.backendPort}
                                  </span>
                                  <span className="font-sans text-[10px] text-default-400">
                                    （仅 SNI 透传）
                                  </span>
                                </>
                              ) : kind === "real_site" ? (
                                hasReality ? (
                                  <>
                                    <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning-800 dark:text-warning">
                                      {kernelLabel} :{r.backendPort}
                                    </span>
                                    <ArrowRight className="h-3 w-3 text-default-400" />
                                    <span className="rounded bg-default-100 px-1.5 py-0.5">
                                      Caddy
                                    </span>
                                    <ArrowRight className="h-3 w-3 text-default-400" />
                                    <span className="rounded bg-success/15 px-1.5 py-0.5 font-semibold text-success-800 dark:text-success">
                                      :{realAppPort}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="rounded bg-default-100 px-1.5 py-0.5">
                                      Caddy
                                    </span>
                                    <ArrowRight className="h-3 w-3 text-default-400" />
                                    <span className="rounded bg-success/15 px-1.5 py-0.5 font-semibold text-success-800 dark:text-success">
                                      :{realAppPort}
                                    </span>
                                  </>
                                )
                              ) : isTlsGatewayCertNode ? (
                                <>
                                  <span className="rounded bg-secondary/12 px-1.5 py-0.5 text-secondary-700 dark:text-secondary">
                                    {kernelLabel} :{r.backendPort}
                                  </span>
                                  <span className="font-sans text-[10px] text-success-700 dark:text-success">
                                    （Caddy 自动续签）
                                  </span>
                                </>
                              ) : hasReality ? (
                                <>
                                  <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning-800 dark:text-warning">
                                    {kernelLabel} :{r.backendPort}
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-default-400" />
                                  <span className="rounded bg-default-100 px-1.5 py-0.5">
                                    Caddy
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-default-400" />
                                  <span className="rounded bg-primary/10 px-1.5 py-0.5 font-sans text-primary">
                                    {tplLabel}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <span className="rounded bg-default-100 px-1.5 py-0.5">
                                    Caddy
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-default-400" />
                                  <span className="rounded bg-primary/10 px-1.5 py-0.5 font-sans text-primary">
                                    {tplLabel}
                                  </span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-default-500">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {r.certUsers && r.certUsers.length > 0 ? (
                                <>
                                  <span className="inline-flex items-center rounded bg-success/15 px-1.5 py-0.5 text-[11px] font-medium text-success-800 dark:text-success">
                                    证书共享中：{r.certUsers.join("、")}
                                  </span>
                                  {r.inboundId > 0 && r.remark && (
                                    <span className="text-[11px] text-default-500">
                                      · {r.remark}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span>
                                  {r.remark ||
                                    (r.inboundId ? "节点自动联动" : "手动配置")}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {kind !== "neighbor" &&
                                !r.domain.startsWith("*.") && (
                                  <a
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-divider bg-content1 px-2 text-[11px] font-medium text-default-600 transition hover:border-primary/45 hover:text-primary"
                                    href={`https://${r.domain}`}
                                    rel="noopener noreferrer"
                                    target="_blank"
                                  >
                                    访问
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              <RowActionButton onPress={() => openEditRoute(r)}>
                                编辑
                              </RowActionButton>
                              <RowActionButton
                                onPress={() => void handleDeleteRoute(r)}
                              >
                                <span className="inline-flex items-center gap-1 text-danger">
                                  <Trash2 className="h-3 w-3" />
                                  删除
                                </span>
                              </RowActionButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 内容区：Tab 3 伪装站点（全局模板库） */}
      {subTab === "decoy" && (
        <DecoySitesPanel onChanged={() => void loadDecoyTemplates()} />
      )}

      {/* 内容区：Tab 4 TCP 调优 */}
      {subTab === "tune" && (
        <NodeTunePanel
          node={
            currentNode
              ? {
                  id: currentNode.id,
                  name: currentNode.name,
                  status: currentNode.status,
                }
              : null
          }
        />
      )}

      {/* Add / Edit Route Modal */}
      <Modal
        isOpen={routeModalOpen}
        size="xl"
        onOpenChange={(open) => setRouteModalOpen(open)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                <span>
                  {editingRoute ? "编辑 443 路由" : "添加反代 / 443 伪装站"}
                </span>
              </ModalHeader>
              <ModalBody className="space-y-3">
                {/* 3 张可视化场景卡 */}
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-default-600">
                    选择路由类型
                  </span>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        {
                          key: "real_site",
                          title: "① 真实业务站",
                          desc: "反代本机服务（博客/网盘/AI），自动签 SSL；可兼作 Reality 伪装",
                        },
                        {
                          key: "static_decoy",
                          title: "② 静态伪装站",
                          desc: "没真业务时用，自动签 SSL 托管精品静态模板",
                        },
                        {
                          key: "neighbor",
                          title: "③ 邻居 / 外站",
                          desc: "仅 Nginx SNI 透传，不签证书（通常由节点页自动创建）",
                        },
                      ] as const
                    ).map((card) => {
                      const active = routeDraft.kind === card.key;
                      const locked =
                        Boolean(editingRoute?.inboundId) &&
                        card.key === "neighbor";

                      return (
                        <button
                          key={card.key}
                          className={`rounded-lg border px-3 py-2 text-left transition ${
                            active
                              ? "border-primary bg-primary/10 text-primary shadow-xs"
                              : "border-divider bg-content1 text-foreground hover:border-default-400"
                          } ${locked ? "cursor-not-allowed opacity-45" : ""}`}
                          disabled={locked}
                          type="button"
                          onClick={() =>
                            setRouteDraft((prev) => ({
                              ...prev,
                              kind: card.key,
                              port:
                                card.key === "real_site"
                                  ? prev.port &&
                                    prev.port !== (httpsPort || "444")
                                    ? prev.port
                                    : "3000"
                                  : card.key === "neighbor"
                                    ? prev.port || "28443"
                                    : "",
                            }))
                          }
                        >
                          <div className="text-xs font-semibold">
                            {card.title}
                          </div>
                          <div className="mt-0.5 text-[10px] leading-snug opacity-75">
                            {card.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Input
                  label="域名 (SNI / HTTPS 访问域名)"
                  placeholder={
                    routeDraft.kind === "real_site"
                      ? "例如：blog.yourdomain.com 或 pan.yourdomain.com"
                      : routeDraft.kind === "static_decoy"
                        ? "例如：ai.yourdomain.com"
                        : "例如：yahoo.com"
                  }
                  size="sm"
                  value={routeDraft.domain}
                  variant="bordered"
                  onChange={(e) =>
                    setRouteDraft((prev) => ({
                      ...prev,
                      domain: e.target.value,
                    }))
                  }
                />

                {routeDraft.kind === "static_decoy" ? (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-default-600">
                      自有静态伪装站由本机 Caddy（:{httpsPort || "444"}
                      ）自动托管静态页并签发 SSL 证书，无需手动填端口；后续新建
                      Reality 节点绑定该域名时会自动接管分流。
                    </div>
                    <div className="space-y-1.5">
                      <Select
                        label="伪装站模板（被探测时展示）"
                        selectedKeys={[
                          decoyOptionList.some((t) => t.id === routeDraft.decoy)
                            ? routeDraft.decoy
                            : decoyOptionList[0].id,
                        ]}
                        size="sm"
                        variant="bordered"
                        onSelectionChange={(keys) =>
                          setRouteDraft((prev) => ({
                            ...prev,
                            decoy: String(Array.from(keys)[0] || "ai_hub"),
                          }))
                        }
                      >
                        {decoyOptionList.map((t) => (
                          <SelectItem key={t.id} textValue={t.name}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </Select>
                      <button
                        className="text-[11px] text-primary hover:underline"
                        type="button"
                        onClick={() => {
                          setRouteModalOpen(false);
                          setSubTab("decoy");
                        }}
                      >
                        预览或上传专属 HTML / ZIP 伪装站 → 前往「③ 伪装站点」
                      </button>
                    </div>
                  </div>
                ) : routeDraft.kind === "real_site" ? (
                  <div className="space-y-2.5">
                    <Input
                      description={`填写本机 Web 服务监听端口，不可填网关占用端口 80/443/${httpPort || "81"}/${httpsPort || "444"}；后续在「节点」页选「本机真实业务站」即可无损复用为 Reality 伪装`}
                      label="本机业务服务端口"
                      placeholder="例如：3000 / 5244 / 8080 / 8096"
                      size="sm"
                      value={routeDraft.port}
                      variant="bordered"
                      onChange={(e) =>
                        setRouteDraft((prev) => ({
                          ...prev,
                          port: e.target.value,
                        }))
                      }
                    />
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-default-400">常用端口速填：</span>
                      {[
                        { p: "3000", label: "3000 博客/Node" },
                        { p: "5244", label: "5244 Alist" },
                        { p: "8080", label: "8080 OpenWebUI" },
                        { p: "8096", label: "8096 Emby" },
                      ].map((s) => (
                        <button
                          key={s.p}
                          className="rounded-md border border-divider bg-surface-subtle/60 px-2 py-0.5 text-default-600 transition hover:border-primary hover:text-primary"
                          type="button"
                          onClick={() =>
                            setRouteDraft((prev) => ({ ...prev, port: s.p }))
                          }
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                    <Switch
                      isSelected={routeDraft.cf}
                      size="sm"
                      onValueChange={(v) =>
                        setRouteDraft((prev) => ({ ...prev, cf: v }))
                      }
                    >
                      <span className="text-xs">
                        套用 Cloudflare 反代头（透传 Host / X-Real-IP 并隐藏
                        Server 头）
                      </span>
                    </Switch>
                  </div>
                ) : (
                  <Input
                    description="本地 Xray / sing-box 节点监听的 127.0.0.1 内部端口（仅 Nginx SNI 透传，不经过 Caddy，不签证书）"
                    label="节点内部端口"
                    placeholder="例如：28443"
                    size="sm"
                    value={routeDraft.port}
                    variant="bordered"
                    onChange={(e) =>
                      setRouteDraft((prev) => ({
                        ...prev,
                        port: e.target.value,
                      }))
                    }
                  />
                )}

                <Input
                  label="备注（可选）"
                  placeholder="例如：我的博客、Alist 网盘"
                  size="sm"
                  value={routeDraft.remark}
                  variant="bordered"
                  onChange={(e) =>
                    setRouteDraft((prev) => ({
                      ...prev,
                      remark: e.target.value,
                    }))
                  }
                />
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button color="primary" onPress={handleSaveRoute}>
                  保存并应用
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {/* Gateway Base Settings Modal */}
      <Modal
        isOpen={settingsOpen}
        size="md"
        onOpenChange={(open) => setSettingsOpen(open)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                网关基础参数 — {currentNode?.name || ""}
              </ModalHeader>
              <ModalBody className="space-y-3">
                <Input
                  description="留空则由 Caddy 自动向 Let's Encrypt 申请证书"
                  label="ACME 证书邮箱（可选）"
                  placeholder="ops@vpsoso.com"
                  size="sm"
                  value={acmeEmail}
                  variant="bordered"
                  onChange={(e) => setAcmeEmail(e.target.value)}
                />
                <div className="grid grid-cols-3 gap-2">
                  <Input
                    label="ACME HTTP"
                    size="sm"
                    value={httpPort}
                    variant="bordered"
                    onChange={(e) => setHttpPort(e.target.value)}
                  />
                  <Input
                    label="Caddy HTTPS"
                    size="sm"
                    value={httpsPort}
                    variant="bordered"
                    onChange={(e) => setHttpsPort(e.target.value)}
                  />
                  <Input
                    label="黑洞端口"
                    size="sm"
                    value={blackholePort}
                    variant="bordered"
                    onChange={(e) => setBlackholePort(e.target.value)}
                  />
                </div>
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button
                  color="primary"
                  isLoading={applying}
                  onPress={handleSaveSettings}
                >
                  保存参数并重载
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {/* Config & Logs Modal */}
      <Modal
        isDismissable
        isOpen={logsModalOpen}
        scrollBehavior="inside"
        size="4xl"
        onOpenChange={(open) => setLogsModalOpen(open)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                443 网关实时配置与日志 — {currentNode?.name || ""}
              </ModalHeader>
              <ModalBody className="space-y-3">
                <div>
                  <div className="mb-1 text-xs font-semibold">
                    /etc/nginx/nginx.conf
                  </div>
                  <pre className="max-h-52 overflow-auto rounded-lg bg-default-100 p-2.5 font-mono text-[11px]">
                    {nginxConfText}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold">
                    /etc/caddy/Caddyfile
                  </div>
                  <pre className="max-h-44 overflow-auto rounded-lg bg-default-100 p-2.5 font-mono text-[11px]">
                    {caddyfileText}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold">
                    Systemd 实时日志 (Nginx / Caddy)
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-lg bg-default-100 p-2.5 font-mono text-[11px]">
                    {logsText}
                  </pre>
                </div>
              </ModalBody>
              <ModalFooter>
                <Button onPress={onClose}>关闭</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <ConfirmModal
        confirmColor="danger"
        confirmLabel="确认删除"
        description={`确定删除 443 路由「${deletingRoute?.domain ?? ""}」吗？删除后将自动重载 Nginx 与 Caddy。`}
        isOpen={Boolean(deletingRoute)}
        loading={deletingRouteBusy}
        title="删除 443 网关路由"
        onClose={() => setDeletingRoute(null)}
        onConfirm={() => void confirmDeleteRoute()}
      />

      {/* Caddy 按版本安全升级弹框 */}
      <Modal
        isOpen={caddyUpgradeOpen}
        size="lg"
        onOpenChange={setCaddyUpgradeOpen}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                原生 Caddy 按版本安全升级 — {currentNode?.name || ""}
              </ModalHeader>
              <ModalBody className="space-y-3">
                <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-default-600">
                  <p className="font-medium text-foreground">
                    零风险切换保护机制：
                  </p>
                  <p className="mt-1">
                    ① 下载目标版本到临时路径 → ② 用新二进制先对线上{" "}
                    <span className="font-mono">Caddyfile</span> 执行{" "}
                    <span className="font-mono">caddy validate</span> 预检 → ③
                    备份旧二进制并原子替换 → ④ 启动若异常自动回滚旧版，Nginx 443
                    节点连接不受影响。
                  </p>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-default-500">当前版本</span>
                  <span className="font-mono font-semibold text-foreground">
                    {cleanCaddyVersion(st?.caddyVersion) || "未知"}
                  </span>
                </div>
                <Select
                  isDisabled={caddyVersionsLoading}
                  label="选择目标 Caddy 官方版本"
                  placeholder={
                    caddyVersionsLoading
                      ? "正在拉取 GitHub 官方版本..."
                      : "选择版本"
                  }
                  selectedKeys={targetCaddyVersion ? [targetCaddyVersion] : []}
                  onSelectionChange={(keys) =>
                    setTargetCaddyVersion(String(Array.from(keys)[0] ?? ""))
                  }
                >
                  {caddyVersions.map((v, i) => (
                    <SelectItem
                      key={v.version}
                      textValue={`${v.version}${i === 0 ? "（最新正式版）" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono">{v.version}</span>
                        <span className="text-[11px] text-default-400">
                          {i === 0 ? "最新正式版" : v.publishedAt || ""}
                        </span>
                      </div>
                    </SelectItem>
                  ))}
                </Select>
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button
                  color="primary"
                  isDisabled={!targetCaddyVersion || caddyVersionsLoading}
                  isLoading={upgradingCaddy}
                  onPress={() =>
                    void handleControl("caddy", "upgrade_caddy", {
                      version: targetCaddyVersion,
                    })
                  }
                >
                  预检并安全升级
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {/* Nginx 零中断安全升级弹框 */}
      <Modal
        isOpen={nginxUpgradeOpen}
        size="lg"
        onOpenChange={setNginxUpgradeOpen}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                原生 Nginx 零中断安全升级 — {currentNode?.name || ""}
              </ModalHeader>
              <ModalBody className="space-y-3">
                <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-default-600">
                  <p className="font-medium text-foreground">
                    业务无感升级机制：
                  </p>
                  <p className="mt-1">
                    升级前自动备份{" "}
                    <span className="font-mono">/etc/nginx/nginx.conf</span>{" "}
                    并锁定保留本地配置；安装完成后先执行{" "}
                    <span className="font-mono">nginx -t</span> 校验，再通过平滑{" "}
                    <span className="font-mono">reload</span> 切换新进程，现有
                    TCP:443 代理与网站连接不断开。
                  </p>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-default-500">当前版本</span>
                  <span className="font-mono font-semibold text-foreground">
                    {cleanNginxVersion(st?.nginxVersion) || "未知"}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    className={`rounded-xl border p-3 text-left transition ${
                      nginxChannel === "distro"
                        ? "border-primary bg-primary/10"
                        : "border-divider bg-surface-subtle/50 hover:border-default-400"
                    }`}
                    type="button"
                    onClick={() => setNginxChannel("distro")}
                  >
                    <p className="text-xs font-semibold text-foreground">
                      系统安全补丁更新（推荐）
                    </p>
                    <p className="mt-1 text-[11px] text-default-500">
                      通过 Debian/Ubuntu/RHEL 官方安全源修补 CVE
                      漏洞，最稳不改变模块依赖。
                    </p>
                  </button>
                  <button
                    className={`rounded-xl border p-3 text-left transition ${
                      nginxChannel === "official"
                        ? "border-primary bg-primary/10"
                        : "border-divider bg-surface-subtle/50 hover:border-default-400"
                    }`}
                    type="button"
                    onClick={() => setNginxChannel("official")}
                  >
                    <p className="text-xs font-semibold text-foreground">
                      Nginx 官方稳定版（nginx.org）
                    </p>
                    <p className="mt-1 text-[11px] text-default-500">
                      接入 nginx.org 官方仓库升级至最新 1.26+/1.28+ 主版本，自带
                      stream 模块。
                    </p>
                  </button>
                </div>
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button
                  color="primary"
                  isLoading={upgradingNginx}
                  onPress={() =>
                    void handleControl("nginx", "upgrade_nginx", {
                      channel: nginxChannel,
                    })
                  }
                >
                  开始无感升级
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </AnimatedPage>
  );
}
