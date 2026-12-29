import type {
  GatewayRouteApiItem,
  GatewayStatusResponse,
  NeighborScanResult,
  NodeApiItem,
} from "@/api/types";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Plus,
  Radar,
  RefreshCw,
  RotateCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  applyGateway,
  controlGateway,
  deleteGatewayRoute,
  getGatewayStatus,
  getNodeList,
  installGateway,
  listGatewayRoutes,
  saveGatewayRoute,
  saveGatewaySettings,
  scanRealityNeighbors,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Card, CardBody, CardHeader } from "@/shadcn-bridge/heroui/card";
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

const MODE_META: Record<
  GatewayRouteApiItem["mode"],
  { label: string; color: "primary" | "secondary" | "success" }
> = {
  reality_self: { label: "Reality · 自有伪装站", color: "primary" },
  reality_neighbor: { label: "Reality · 邻居域名", color: "secondary" },
  caddy_proxy: { label: "HTTPS 通用反代", color: "success" },
};

export default function GatewayPage() {
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<number>(0);
  const [status, setStatus] = useState<GatewayStatusResponse | null>(null);
  const [routes, setRoutes] = useState<GatewayRouteApiItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [acting, setActing] = useState(false);

  // Settings form
  const [acmeEmail, setAcmeEmail] = useState("");
  const [httpPort, setHttpPort] = useState("81");
  const [httpsPort, setHttpsPort] = useState("444");
  const [blackholePort, setBlackholePort] = useState("59999");

  // Logs & Config modal
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectTab, setInspectTab] = useState<"logs" | "nginx" | "caddy">(
    "logs",
  );

  // Route modal
  const [routeOpen, setRouteOpen] = useState(false);
  const [editRouteId, setEditRouteId] = useState<number>(0);
  const [routeDomain, setRouteDomain] = useState("");
  const [routeMode, setRouteMode] = useState<
    "reality_self" | "reality_neighbor" | "caddy_proxy"
  >("caddy_proxy");
  const [routePort, setRoutePort] = useState("8080");
  const [routeCF, setRouteCF] = useState(false);
  const [routeDecoyTpl, setRouteDecoyTpl] = useState("ai_hub");
  const [routeRemark, setRouteRemark] = useState("");
  const [savingRoute, setSavingRoute] = useState(false);

  // Neighbor scanner
  const [scanTargets, setScanTargets] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanSubnet, setScanSubnet] = useState("");
  const [neighbors, setNeighbors] = useState<NeighborScanResult[]>([]);

  const loadNodes = useCallback(async () => {
    const res = await getNodeList();

    if (res.code === 0 && Array.isArray(res.data)) {
      const list = res.data.filter((n) => Number(n.isRemote ?? 0) !== 1);

      setNodes(list);
      if (list.length > 0 && selectedNodeId === 0) {
        const onlineFirst = list.find((n) => n.status === 1) ?? list[0];

        setSelectedNodeId(onlineFirst.id);
      }
    }
  }, [selectedNodeId]);

  const loadNodeGateway = useCallback(
    async (nodeId: number, includeLogs = false) => {
      if (!nodeId) return;
      setLoading(true);
      try {
        const [stRes, rtRes] = await Promise.all([
          getGatewayStatus(nodeId, includeLogs),
          listGatewayRoutes(nodeId),
        ]);

        if (stRes.code === 0 && stRes.data) {
          setStatus(stRes.data);
          setAcmeEmail(stRes.data.settings.acmeEmail || "");
          setHttpPort(String(stRes.data.settings.httpPort || 81));
          setHttpsPort(String(stRes.data.settings.httpsPort || 444));
          setBlackholePort(String(stRes.data.settings.blackholePort || 59999));
        }
        if (rtRes.code === 0 && Array.isArray(rtRes.data)) {
          setRoutes(rtRes.data);
        }
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadNodes();
  }, [loadNodes]);

  useEffect(() => {
    if (selectedNodeId > 0) {
      void loadNodeGateway(selectedNodeId, false);
    }
  }, [selectedNodeId, loadNodeGateway]);

  const handleInstall = async () => {
    if (!selectedNodeId) return;
    setInstalling(true);
    try {
      const res = await installGateway(selectedNodeId);

      if (res.code === 0) {
        toast.success(
          res.msg && res.msg !== "OK"
            ? res.msg
            : "原生 443 网关（Nginx + Caddy）安装并启动成功！",
        );
        await loadNodeGateway(selectedNodeId, false);
      } else {
        toast.error(res.msg || "安装失败");
      }
    } finally {
      setInstalling(false);
    }
  };

  const handleControl = async (
    service: "nginx" | "caddy" | "all",
    action: "start" | "stop" | "restart" | "reload",
  ) => {
    if (!selectedNodeId) return;
    setActing(true);
    try {
      const res = await controlGateway(selectedNodeId, service, action);

      if (res.code === 0) {
        toast.success(`操作 ${service} ${action} 成功`);
        await loadNodeGateway(selectedNodeId, false);
      } else {
        toast.error(res.msg || "操作失败");
      }
    } finally {
      setActing(false);
    }
  };

  const handleApply = async () => {
    if (!selectedNodeId) return;
    setActing(true);
    try {
      const res = await applyGateway(selectedNodeId);

      if (res.code === 0) {
        toast.success("443 网关配置已校验并热重载");
        await loadNodeGateway(selectedNodeId, false);
      } else {
        toast.error(res.msg || "同步失败");
      }
    } finally {
      setActing(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!selectedNodeId) return;
    setActing(true);
    try {
      const res = await saveGatewaySettings({
        nodeId: selectedNodeId,
        acmeEmail: acmeEmail.trim(),
        httpPort: Number(httpPort) || 81,
        httpsPort: Number(httpsPort) || 444,
        blackholePort: Number(blackholePort) || 59999,
      });

      if (res.code === 0) {
        toast.success("网关参数已保存并生效");
        await loadNodeGateway(selectedNodeId, false);
      } else {
        toast.error(res.msg || "保存失败");
      }
    } finally {
      setActing(false);
    }
  };

  const openAddRoute = () => {
    setEditRouteId(0);
    setRouteDomain("");
    setRouteMode("caddy_proxy");
    setRoutePort("8080");
    setRouteCF(false);
    setRouteDecoyTpl("ai_hub");
    setRouteRemark("");
    setRouteOpen(true);
  };

  const openEditRoute = (r: GatewayRouteApiItem) => {
    setEditRouteId(r.id);
    setRouteDomain(r.domain);
    setRouteMode(r.mode);
    setRoutePort(String(r.backendPort));
    setRouteCF(r.useCfHeaders);
    setRouteDecoyTpl(r.decoyTemplate || "ai_hub");
    setRouteRemark(r.remark);
    setRouteOpen(true);
  };

  const handleSaveRoute = async () => {
    if (!selectedNodeId || !routeDomain.trim()) {
      toast.error("请填写域名");

      return;
    }
    setSavingRoute(true);
    try {
      const res = await saveGatewayRoute({
        id: editRouteId || undefined,
        nodeId: selectedNodeId,
        domain: routeDomain.trim(),
        mode: routeMode,
        backendPort: Number(routePort) || 8080,
        useCfHeaders: routeCF,
        decoyTemplate: routeDecoyTpl,
        remark: routeRemark.trim(),
      });

      if (res.code === 0) {
        toast.success(
          res.msg && res.msg !== "OK" ? res.msg : "443 路由已保存并热重载",
        );
        setRouteOpen(false);
        await loadNodeGateway(selectedNodeId, false);
      } else {
        toast.error(res.msg || "保存失败");
      }
    } finally {
      setSavingRoute(false);
    }
  };

  const handleDeleteRoute = async (id: number) => {
    const res = await deleteGatewayRoute(id);

    if (res.code === 0) {
      toast.success("路由已删除");
      await loadNodeGateway(selectedNodeId, false);
    } else {
      toast.error(res.msg || "删除失败");
    }
  };

  const handleScanNeighbors = async () => {
    if (!selectedNodeId) return;
    setScanning(true);
    try {
      const targets = scanTargets
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await scanRealityNeighbors({
        nodeId: selectedNodeId,
        targets: targets.length > 0 ? targets : undefined,
        topN: 15,
      });

      if (res.code === 0 && res.data) {
        setScanSubnet(res.data.subnet);
        setNeighbors(res.data.neighbors || []);
        toast.success(
          `扫描完成 (${res.data.subnet})：探测 ${res.data.scanned} 个目标，发现 ${res.data.neighbors?.length ?? 0} 个优质 TLS 1.3 邻居`,
        );
      } else {
        toast.error(res.msg || "扫描失败");
      }
    } finally {
      setScanning(false);
    }
  };

  const agent = status?.agent;

  return (
    <AnimatedPage>
      <div className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              <h1 className="text-xl font-bold tracking-tight">
                原生 443 复用网关
              </h1>
              <Chip color="primary" size="sm" variant="flat">
                Nginx SNI + Caddy 无 Docker
              </Chip>
            </div>
            <p className="mt-1 text-xs text-default-500">
              单 443 端口同时承载自有域名 Reality 伪装站、邻居域名
              Reality、HTTPS 网站反代，并与 sing-box UDP:443 零冲突复用。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              className="inline-flex items-center gap-1 rounded-lg border border-divider px-2.5 py-1.5 text-xs text-default-600 hover:border-primary/50 hover:text-primary"
              href="https://vpsoso.com/blog/kxsw/reality_safe"
              rel="noopener noreferrer"
              target="_blank"
            >
              <span>443 复用安全指南</span>
              <ExternalLink className="h-3 w-3" />
            </a>
            <Select
              aria-label="选择服务器"
              className="w-48"
              selectedKeys={selectedNodeId ? [String(selectedNodeId)] : []}
              size="sm"
              variant="bordered"
              onSelectionChange={(keys) => {
                const v = Number(Array.from(keys)[0]);

                if (v) setSelectedNodeId(v);
              }}
            >
              {nodes.map((n) => (
                <SelectItem key={String(n.id)} textValue={n.name}>
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 rounded-full ${n.status === 1 ? "bg-success" : "bg-default-300"}`}
                    />
                    {n.name}
                  </span>
                </SelectItem>
              ))}
            </Select>
            <Button
              isLoading={loading}
              size="sm"
              variant="flat"
              onPress={() => loadNodeGateway(selectedNodeId, false)}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {nodes.length === 0 ? (
          <Card>
            <CardBody className="py-10 text-center space-y-3">
              <Server className="mx-auto h-8 w-8 text-default-400" />
              <p className="text-sm text-default-600">
                还没有接入任何服务器，请先在「服务器」页面添加 VPS 并安装
                Agent。
              </p>
              <p className="text-xs text-default-400">
                正在挑选三网优化线路或住宅家宽 VPS？可前往{" "}
                <a
                  className="text-primary hover:underline"
                  href="https://vpsoso.com/"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  VPS 实时监控网 (vpsoso.com)
                </a>{" "}
                /{" "}
                <a
                  className="text-primary hover:underline"
                  href="https://isp.vpsoso.com/"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  全球家宽双 ISP (isp.vpsoso.com)
                </a>
              </p>
            </CardBody>
          </Card>
        ) : (
          <>
            {/* Status & Control Row */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Card>
                <CardBody className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-default-500">
                      原生 Nginx (TCP 80 / 443 SNI)
                    </span>
                    {agent?.nginxRunning ? (
                      <Chip color="success" size="sm" variant="flat">
                        运行中
                      </Chip>
                    ) : agent?.nginxInstalled ? (
                      <Chip color="warning" size="sm" variant="flat">
                        已停止
                      </Chip>
                    ) : (
                      <Chip color="default" size="sm" variant="flat">
                        未安装
                      </Chip>
                    )}
                  </div>
                  <p className="truncate text-xs text-default-500">
                    {agent?.nginxVersion || "未检测到 Nginx"}
                  </p>
                  <div className="flex items-center gap-1.5 text-xs">
                    {agent?.hasStreamPreread ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                        <span className="text-success">
                          支持 stream_ssl_preread
                        </span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-3.5 w-3.5 text-default-400" />
                        <span className="text-default-400">
                          待安装 stream 模块
                        </span>
                      </>
                    )}
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardBody className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-default-500">
                      原生 Caddy (HTTPS :{httpsPort} / ACME :{httpPort})
                    </span>
                    {agent?.caddyRunning ? (
                      <Chip color="success" size="sm" variant="flat">
                        运行中
                      </Chip>
                    ) : agent?.caddyInstalled ? (
                      <Chip color="warning" size="sm" variant="flat">
                        已停止
                      </Chip>
                    ) : (
                      <Chip color="default" size="sm" variant="flat">
                        未安装
                      </Chip>
                    )}
                  </div>
                  <p className="truncate text-xs text-default-500">
                    {agent?.caddyVersion || "未检测到 Caddy 单二进制"}
                  </p>
                  <div className="flex items-center gap-1.5 text-xs">
                    {agent?.decoyReady ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                        <span className="text-success">
                          本地 Reality 伪装站已就绪
                        </span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-3.5 w-3.5 text-default-400" />
                        <span className="text-default-400">未初始化伪装站</span>
                      </>
                    )}
                  </div>
                  {agent?.certs && agent.certs.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {agent.certs.map((c) => (
                        <Chip
                          key={c.domain}
                          color="success"
                          size="sm"
                          title={`可用于 sing-box Hysteria2/TUIC: ${c.certFile}`}
                          variant="flat"
                        >
                          证书 {c.domain} (剩{c.daysLeft}天)
                        </Chip>
                      ))}
                    </div>
                  )}
                </CardBody>
              </Card>

              <Card>
                <CardBody className="flex flex-col justify-between gap-3">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      color="primary"
                      isDisabled={!status?.nodeOnline}
                      isLoading={installing}
                      size="sm"
                      onPress={handleInstall}
                    >
                      一键安装 / 修复原生网关
                    </Button>
                    <Button
                      isDisabled={!status?.nodeOnline}
                      isLoading={acting}
                      size="sm"
                      variant="flat"
                      onPress={handleApply}
                    >
                      <RotateCw className="mr-1 h-3.5 w-3.5" />
                      同步配置
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      isDisabled={!status?.nodeOnline}
                      isLoading={acting}
                      size="sm"
                      variant="bordered"
                      onPress={() => handleControl("all", "restart")}
                    >
                      重启网关
                    </Button>
                    <Button
                      isDisabled={!status?.nodeOnline}
                      size="sm"
                      variant="bordered"
                      onPress={async () => {
                        await loadNodeGateway(selectedNodeId, true);
                        setInspectOpen(true);
                      }}
                    >
                      <Terminal className="mr-1 h-3.5 w-3.5" />
                      查看配置与日志
                    </Button>
                  </div>
                </CardBody>
              </Card>
            </div>

            {/* Routes Table */}
            <Card>
              <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-2">
                <div>
                  <h2 className="text-sm font-semibold">
                    443 SNI 分流与反代路由表 ({routes.length})
                  </h2>
                  <p className="text-xs text-default-500">
                    在「节点」页开启 443 复用的 Reality
                    节点会自动出现在这里；你也可以手动新增任意网站/面板的 HTTPS
                    反代。
                  </p>
                </div>
                <Button color="primary" size="sm" onPress={openAddRoute}>
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  新增反代 / 443 路由
                </Button>
              </CardHeader>
              <CardBody>
                {routes.length === 0 ? (
                  <p className="py-6 text-center text-xs text-default-400">
                    暂无 443
                    路由规则。点击右上角「新增反代」，或前往「节点」页创建开启
                    443 复用的 VLESS Reality 节点。
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-divider text-default-500">
                          <th className="py-2 pr-3 font-medium">域名 (SNI)</th>
                          <th className="py-2 pr-3 font-medium">分流模式</th>
                          <th className="py-2 pr-3 font-medium">本地后端</th>
                          <th className="py-2 pr-3 font-medium">备注 / 来源</th>
                          <th className="py-2 text-right font-medium">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-divider/60">
                        {routes.map((r) => {
                          const meta = MODE_META[r.mode];

                          return (
                            <tr key={r.id} className="hover:bg-default-100/50">
                              <td className="py-2.5 pr-3 font-mono font-medium">
                                <span className="inline-flex items-center gap-1.5">
                                  <Globe className="h-3.5 w-3.5 text-default-400" />
                                  {r.domain}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3">
                                <Chip
                                  color={meta.color}
                                  size="sm"
                                  variant="flat"
                                >
                                  {meta.label}
                                </Chip>
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-default-600">
                                127.0.0.1:{r.backendPort}
                                {r.mode === "reality_self" && (
                                  <span className="ml-1.5 text-default-400">
                                    (回落 :{httpsPort})
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 text-default-500">
                                {r.remark ||
                                  (r.inboundId > 0
                                    ? `联动节点 #${r.inboundId}`
                                    : "-")}
                              </td>
                              <td className="py-2.5 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <Button
                                    size="sm"
                                    variant="light"
                                    onPress={() => openEditRoute(r)}
                                  >
                                    编辑
                                  </Button>
                                  <Button
                                    color="danger"
                                    size="sm"
                                    variant="light"
                                    onPress={() => handleDeleteRoute(r.id)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>

            {/* Neighbor Scanner & Settings Grid */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-2">
                  <div className="flex items-center gap-2">
                    <Radar className="h-4 w-4 text-primary" />
                    <h2 className="text-sm font-semibold">
                      同网段 TLS 1.3 邻居域名扫描器（无域名 Reality 专用）
                    </h2>
                  </div>
                </CardHeader>
                <CardBody className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Input
                      className="flex-1 min-w-[200px]"
                      placeholder="留空自动扫描目标 VPS 所在 /24 网段，或输入 CIDR / 域名"
                      size="sm"
                      value={scanTargets}
                      variant="bordered"
                      onChange={(e) => setScanTargets(e.target.value)}
                    />
                    <Button
                      color="primary"
                      isDisabled={!status?.nodeOnline}
                      isLoading={scanning}
                      size="sm"
                      onPress={handleScanNeighbors}
                    >
                      <Radar className="mr-1 h-3.5 w-3.5" />
                      一键扫描邻居
                    </Button>
                  </div>
                  {scanSubnet && (
                    <p className="text-xs text-default-500">
                      扫描目标：<span className="font-mono">{scanSubnet}</span>
                    </p>
                  )}
                  {neighbors.length > 0 && (
                    <div className="max-h-60 overflow-y-auto rounded-lg border border-divider">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-divider bg-default-100/60 text-default-500">
                            <th className="px-3 py-1.5">推荐域名</th>
                            <th className="px-2 py-1.5">ALPN</th>
                            <th className="px-2 py-1.5">延迟</th>
                            <th className="px-2 py-1.5">签发商</th>
                            <th className="px-2 py-1.5 text-right">复制</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-divider/60">
                          {neighbors.map((n) => (
                            <tr key={`${n.ip}-${n.domain}`}>
                              <td className="px-3 py-1.5 font-mono font-medium">
                                {n.domain}
                              </td>
                              <td className="px-2 py-1.5">
                                <Chip
                                  color={
                                    n.alpn === "h2" ? "success" : "default"
                                  }
                                  size="sm"
                                  variant="flat"
                                >
                                  {n.alpn || "http/1.1"}
                                </Chip>
                              </td>
                              <td className="px-2 py-1.5 font-mono">
                                {n.latencyMs}ms
                              </td>
                              <td className="px-2 py-1.5 max-w-[140px] truncate text-default-500">
                                {n.issuer}
                              </td>
                              <td className="px-2 py-1.5 text-right">
                                <Button
                                  size="sm"
                                  variant="light"
                                  onPress={() => {
                                    void navigator.clipboard.writeText(
                                      n.domain,
                                    );
                                    toast.success(`已复制 ${n.domain}`);
                                  }}
                                >
                                  复制
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardBody>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <h2 className="text-sm font-semibold">网关基础参数</h2>
                </CardHeader>
                <CardBody className="space-y-3">
                  <Input
                    description="留空则由 Caddy 自动申请证书"
                    label="ACME 证书邮箱（可选）"
                    placeholder="admin@yourdomain.com"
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
                  <Button
                    className="w-full"
                    color="primary"
                    isDisabled={!status?.nodeOnline}
                    isLoading={acting}
                    size="sm"
                    variant="flat"
                    onPress={handleSaveSettings}
                  >
                    保存参数并重载
                  </Button>
                </CardBody>
              </Card>
            </div>
          </>
        )}

        {/* Add/Edit Route Modal */}
        <Modal isOpen={routeOpen} onOpenChange={setRouteOpen}>
          <ModalContent>
            <ModalHeader>
              {editRouteId ? "编辑 443 网关路由" : "新增 443 网关路由"}
            </ModalHeader>
            <ModalBody className="space-y-3">
              <Select
                label="路由模式"
                selectedKeys={[routeMode]}
                variant="bordered"
                onSelectionChange={(keys) => {
                  const v = String(Array.from(keys)[0] || "caddy_proxy") as
                    | "reality_self"
                    | "reality_neighbor"
                    | "caddy_proxy";

                  setRouteMode(v);
                }}
              >
                <SelectItem key="caddy_proxy" textValue="HTTPS 通用反代">
                  HTTPS 通用反代（面板 / 博客 / 探针等，自动签证书）
                </SelectItem>
                <SelectItem key="reality_self" textValue="Reality 自有伪装站">
                  Reality · 自有域名伪装站（Nginx → 节点，回落 Caddy :444）
                </SelectItem>
                <SelectItem key="reality_neighbor" textValue="Reality 邻居域名">
                  Reality · 邻居域名（仅 Nginx SNI 分流，不建 Caddy 块）
                </SelectItem>
              </Select>
              <Input
                label="域名 (SNI)"
                placeholder="app.yourdomain.com"
                value={routeDomain}
                variant="bordered"
                onChange={(e) => setRouteDomain(e.target.value)}
              />
              <Input
                label="本机后端端口"
                placeholder="8080"
                value={routePort}
                variant="bordered"
                onChange={(e) => setRoutePort(e.target.value)}
              />
              {routeMode === "reality_self" && (
                <Select
                  label="伪装站静态模板"
                  selectedKeys={[routeDecoyTpl]}
                  variant="bordered"
                  onSelectionChange={(keys) =>
                    setRouteDecoyTpl(String(Array.from(keys)[0] || "ai_hub"))
                  }
                >
                  <SelectItem key="ai_hub" textValue="AI 模型镜像站">
                    AI 模型镜像站（带 HuggingFace 302 防刷流重定向）
                  </SelectItem>
                  <SelectItem key="cloud_status" textValue="云服务状态页">
                    云服务状态页（EdgeNet Status）
                  </SelectItem>
                  <SelectItem key="minimal" textValue="极简科研归档页">
                    极简科研归档页（零外部链接）
                  </SelectItem>
                </Select>
              )}
              {routeMode === "caddy_proxy" && (
                <Switch
                  isSelected={routeCF}
                  size="sm"
                  onValueChange={setRouteCF}
                >
                  <span className="text-xs">
                    开启 Cloudflare 代理透传头 (X-Real-IP / 隐藏 Server)
                  </span>
                </Switch>
              )}
              <Input
                label="备注（可选）"
                placeholder="例如：管理面板 / 哪吒探针"
                value={routeRemark}
                variant="bordered"
                onChange={(e) => setRouteRemark(e.target.value)}
              />
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setRouteOpen(false)}>
                取消
              </Button>
              <Button
                color="primary"
                isLoading={savingRoute}
                onPress={handleSaveRoute}
              >
                保存并热重载
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* Inspect Config & Logs Modal */}
        <Modal isOpen={inspectOpen} size="2xl" onOpenChange={setInspectOpen}>
          <ModalContent>
            <ModalHeader className="flex items-center justify-between">
              <span>原生 443 网关配置与日志</span>
            </ModalHeader>
            <ModalBody className="space-y-3">
              <div className="flex gap-2">
                <Button
                  color={inspectTab === "logs" ? "primary" : "default"}
                  size="sm"
                  variant={inspectTab === "logs" ? "solid" : "flat"}
                  onPress={() => setInspectTab("logs")}
                >
                  运行日志
                </Button>
                <Button
                  color={inspectTab === "nginx" ? "primary" : "default"}
                  size="sm"
                  variant={inspectTab === "nginx" ? "solid" : "flat"}
                  onPress={() => setInspectTab("nginx")}
                >
                  nginx.conf
                </Button>
                <Button
                  color={inspectTab === "caddy" ? "primary" : "default"}
                  size="sm"
                  variant={inspectTab === "caddy" ? "solid" : "flat"}
                  onPress={() => setInspectTab("caddy")}
                >
                  Caddyfile
                </Button>
              </div>
              <pre className="max-h-[420px] overflow-auto rounded-lg bg-default-100 p-3 font-mono text-xs whitespace-pre-wrap">
                {inspectTab === "logs"
                  ? agent?.logs || "暂无日志输出"
                  : inspectTab === "nginx"
                    ? agent?.nginxConfig || "尚未生成 nginx.conf"
                    : agent?.caddyConfig || "尚未生成 Caddyfile"}
              </pre>
            </ModalBody>
            <ModalFooter>
              <Button variant="flat" onPress={() => setInspectOpen(false)}>
                关闭
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>
      </div>
    </AnimatedPage>
  );
}
