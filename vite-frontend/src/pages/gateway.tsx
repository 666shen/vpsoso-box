import type {
  DecoyTemplateApiItem,
  GatewayRouteApiItem,
  GatewayStatusResponse,
  KernelApiItem,
  NodeApiItem,
} from "@/api/types";
import type { InstallRequest } from "@/pages/inbound/kernel-panel";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  FileCode2,
  Gauge,
  Globe,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";

import {
  applyGateway,
  controlGateway,
  deleteGatewayRoute,
  getGatewayStatus,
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

const MODE_LABELS: Record<
  string,
  { label: string; color: "primary" | "secondary" | "success" }
> = {
  reality_self: { label: "Reality · 自有伪装站", color: "primary" },
  reality_neighbor: {
    label: "Reality · 邻居/外站 (仅SNI透传)",
    color: "secondary",
  },
  caddy_proxy: { label: "HTTPS 网站反代", color: "success" },
};

const FALLBACK_DECOY_TEMPLATES: Array<{ id: string; name: string }> = [
  { id: "ai_hub", name: "OpenWeights AI 开源模型镜像站（内置）" },
  { id: "cloud_status", name: "EdgeNet 云监控状态页（内置）" },
  { id: "minimal", name: "极简静态学术镜像页（内置）" },
];

interface RouteDraft {
  domain: string;
  mode: "reality_self" | "reality_neighbor" | "caddy_proxy";
  port: string;
  decoy: string;
  cf: boolean;
  remark: string;
}

const EMPTY_ROUTE_DRAFT: RouteDraft = {
  domain: "",
  mode: "caddy_proxy",
  port: "8080",
  decoy: "ai_hub",
  cf: false,
  remark: "",
};

function routeDraftFromItem(r: GatewayRouteApiItem): RouteDraft {
  return {
    domain: r.domain,
    mode: r.mode,
    port: String(r.backendPort),
    decoy: r.decoyTemplate || "ai_hub",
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
  const [subTab, setSubTab] = useState<ConfigTab>(
    navState.install ? "kernels" : (navState.tab ?? "kernels"),
  );
  const [installReq, setInstallReq] = useState<InstallRequest | null>(
    navState.install ?? null,
  );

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
      const res = await applyGateway(nodeId);

      if (res.code === 0) {
        toast.success("443 网关配置已原子校验并热重载成功！");
        await loadGateway(nodeId);
      } else {
        toast.error(res.msg || "下发失败");
      }
    } finally {
      setApplying(false);
    }
  };

  const handleControl = async (
    service: "nginx" | "caddy" | "all",
    action: "start" | "stop" | "restart" | "reload",
  ) => {
    if (!nodeId) return;
    const res = await controlGateway(nodeId, service, action);

    if (res.code === 0) {
      toast.success("服务操作成功");
      await loadGateway(nodeId);
    } else {
      toast.error(res.msg || "操作失败");
    }
  };

  const openNewRoute = () => {
    setEditingRoute(null);
    setRouteDraft(EMPTY_ROUTE_DRAFT);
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
    let backendPort = Number(routeDraft.port) || 0;

    if (routeDraft.mode === "reality_self") {
      // Pure self-hosted decoy always routes to Caddy HTTPS port until an inbound adopts it.
      backendPort = editingRoute?.inboundId ? editingRoute.backendPort : cHttps;
    } else if (routeDraft.mode === "caddy_proxy") {
      if (
        !backendPort ||
        backendPort < 1 ||
        backendPort > 65535 ||
        backendPort === 80 ||
        backendPort === 443 ||
        backendPort === cHttp ||
        backendPort === cHttps
      ) {
        toast.error(
          `网站反代端口不能为网关端口 (80/443/${cHttp}/${cHttps})，请填写本地应用端口（如 3000 / 6366）`,
        );

        return;
      }
    } else if (!backendPort || backendPort < 1 || backendPort > 65535) {
      toast.error("请填写有效的本地节点监听端口 (1-65535)");

      return;
    }
    const res = await saveGatewayRoute({
      id: editingRoute?.id,
      nodeId,
      domain: routeDraft.domain.trim(),
      mode: routeDraft.mode,
      backendPort,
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

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="按单台服务器集中配置内核（Xray / sing-box）、443 复用网关、伪装站点与 TCP/BBR 调优"
        title="服务器配置"
      />

      {/* 第一行 Tab：选择目标服务器 */}
      <div
        className={`rounded-xl border border-border bg-content1 px-3.5 py-2.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition ${
          subTab === "decoy" ? "opacity-80" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-default-600">
              <Server className="h-3.5 w-3.5 text-primary" />
              选择服务器：
            </span>
            {nodes.length === 0 ? (
              <span className="text-xs text-default-400">
                暂无服务器，请先在「服务器列表」添加并上线 Agent
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {nodes.map((n) => {
                  const selected = n.id === nodeId;
                  const online = n.status === 1;
                  const ip = nodePrimaryIp(n);

                  return (
                    <button
                      key={n.id}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition ${
                        selected
                          ? "border-primary bg-primary/10 font-semibold text-primary shadow-xs"
                          : "border-divider bg-surface-subtle/50 text-default-700 hover:border-default-400 hover:bg-content1"
                      }`}
                      type="button"
                      onClick={() => setNodeId(n.id)}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          online ? "bg-success" : "bg-danger/70"
                        }`}
                      />
                      <span>{n.name}</span>
                      {ip && (
                        <span className="font-mono text-[11px] opacity-75">
                          {ip}
                        </span>
                      )}
                      {!online && (
                        <span className="text-[10px] text-danger">离线</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {subTab === "decoy" && (
            <span className="rounded-md bg-default-100 px-2 py-0.5 text-[11px] text-default-500">
              当前为全局模板库，所有服务器共享，无需按服务器重复上传
            </span>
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

          {/* 443 SNI 分流与反代路由表 */}
          <div className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">
                    443 SNI 分流与反代路由表
                  </h2>
                  <span className="rounded-full bg-default-100 px-2 py-0.5 font-mono text-[11px] text-default-600">
                    {routes.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-default-500">
                  在「节点」页开启 443 复用的 Reality
                  节点会自动联动到这里；也可手动新增任意网站 / 面板的 HTTPS
                  反代。
                </p>
              </div>
              <Button
                color="primary"
                isDisabled={!nodeId}
                size="sm"
                startContent={<Plus className="h-3.5 w-3.5" />}
                onPress={openNewRoute}
              >
                新增反代 / 443 路由
              </Button>
            </div>

            {routes.length === 0 ? (
              <div className="p-4">
                <EmptyHint text="当前服务器暂无 443 路由。可在「节点」页创建开启 443 复用的 Reality 节点，或点击右上角手动新增反代域名。" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[660px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-surface-header text-[11px] font-semibold text-default-600">
                      <th className="px-4 py-2">域名 (SNI)</th>
                      <th className="px-4 py-2">分流模式</th>
                      <th className="px-4 py-2">本地后端</th>
                      <th className="px-4 py-2">备注 / 来源</th>
                      <th className="px-4 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-divider">
                    {routes.map((r) => {
                      const meta =
                        MODE_LABELS[r.mode] ?? MODE_LABELS.caddy_proxy;

                      return (
                        <tr
                          key={r.id}
                          className="transition-colors hover:bg-surface-subtle"
                        >
                          <td className="px-4 py-2.5 font-mono font-medium text-foreground">
                            <div className="flex items-center gap-1.5">
                              <Globe className="h-3.5 w-3.5 shrink-0 text-default-400" />
                              <span>{r.domain}</span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <Chip color={meta.color} size="sm" variant="flat">
                              {meta.label}
                            </Chip>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-default-600">
                            {r.mode === "reality_self" && !r.inboundId ? (
                              <span className="text-default-500">
                                Caddy 伪装站 (:{httpsPort})
                              </span>
                            ) : (
                              <>
                                127.0.0.1:{r.backendPort}
                                {r.mode === "reality_self" && (
                                  <span className="ml-1.5 text-[11px] text-default-400">
                                    (回落 :{httpsPort})
                                  </span>
                                )}
                                {r.mode === "reality_neighbor" && (
                                  <span className="ml-1.5 text-[11px] text-default-400">
                                    (不签证书)
                                  </span>
                                )}
                              </>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-default-500">
                            {r.remark ||
                              (r.inboundId ? "节点自动联动" : "手动配置")}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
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
        size="lg"
        onOpenChange={(open) => setRouteModalOpen(open)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                <span>
                  {editingRoute ? "编辑 443 路由" : "新增 443 路由 / 网站反代"}
                </span>
              </ModalHeader>
              <ModalBody className="space-y-3">
                <Input
                  label="域名 (SNI / HTTPS 访问域名)"
                  placeholder="例如：decoy.vpsoso.com 或 panel.example.com"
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
                <Select
                  label="分流模式"
                  selectedKeys={[routeDraft.mode]}
                  size="sm"
                  variant="bordered"
                  onSelectionChange={(keys) => {
                    const k = String(
                      Array.from(keys)[0] || "caddy_proxy",
                    ) as RouteDraft["mode"];

                    setRouteDraft((prev) => {
                      let nextPort = prev.port;

                      if (!editingRoute) {
                        if (
                          k === "reality_self" &&
                          (!prev.port || prev.port === "8080")
                        ) {
                          nextPort = httpsPort || "444";
                        } else if (
                          k === "caddy_proxy" &&
                          prev.port === (httpsPort || "444")
                        ) {
                          nextPort = "8080";
                        }
                      }

                      return {
                        ...prev,
                        mode: k,
                        port: nextPort,
                      };
                    });
                  }}
                >
                  <SelectItem key="caddy_proxy">
                    HTTPS 网站反代（Caddy 自动申请证书并反代本地端口）
                  </SelectItem>
                  <SelectItem key="reality_self">
                    Reality · 自有伪装站（Nginx 443 分流至 Xray/sing-box，回落
                    Caddy 伪装站）
                  </SelectItem>
                  <SelectItem key="reality_neighbor">
                    Reality · 邻居/外站域名（Nginx 443 按 SNI 直接透明分发）
                  </SelectItem>
                </Select>
                {routeDraft.mode === "reality_self" ? (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-default-600">
                      自有伪装站由本机 Caddy（:{httpsPort || "444"}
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
                        想要更逼真的专属伪装站？去「③ 伪装站点」上传 HTML / ZIP
                        →
                      </button>
                    </div>
                  </div>
                ) : (
                  <Input
                    description={
                      routeDraft.mode === "caddy_proxy"
                        ? `填写你本地应用监听的端口（如 3000 / 6366），不可填网关占用端口 80/443/${httpPort || "81"}/${httpsPort || "444"}`
                        : "本地 Xray / sing-box 节点监听的 127.0.0.1 内部端口（仅 Nginx SNI 透传，不签证书）"
                    }
                    label={
                      routeDraft.mode === "caddy_proxy"
                        ? "反代目标端口（本机应用端口）"
                        : "节点内部端口"
                    }
                    placeholder={
                      routeDraft.mode === "caddy_proxy"
                        ? "例如：3000 或 6366"
                        : "例如：28443"
                    }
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
                {routeDraft.mode === "caddy_proxy" && (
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
                )}
                <Input
                  label="备注（可选）"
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
    </AnimatedPage>
  );
}
