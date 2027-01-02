import type {
  InboundApiItem,
  KernelApiItem,
  KernelCapabilitiesApiData,
  NodeApiItem,
} from "@/api/types";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
  Activity,
  ArrowRight,
  ChevronDown,
  Copy,
  Layers,
  LayoutGrid,
  Loader2,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Table2,
  Zap,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

import {
  batchDeleteInbounds,
  batchToggleInbounds,
  deleteInbound,
  getInboundList,
  getKernelCapabilities,
  getKernelList,
  getNodeList,
  probeInbounds,
  regenerateInbound,
  resetInboundTraffic,
  toggleInbound,
} from "@/api";
import {
  AnimatedPage,
  StaggerItem,
  StaggerList,
} from "@/components/animated-page";
import { PageLoadingState } from "@/components/page-state";
import { MissingLatencyTargetsHint } from "@/components/missing-latency-hint";
import {
  PageHeader,
  PageToolbar,
  RowActionButton,
  SelectionBar,
  StatusPill,
  type RowStatus,
} from "@/components/page-kit";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { useVisiblePolling } from "@/hooks/use-visible-polling";
import { LatencyCell } from "@/components/latency-cell";
import { RouteModal } from "@/components/route-modal";
import { LatencyTrendModal } from "@/components/lazy-charts";
import { ActionSheet } from "@/components/action-sheet";
import { InboundDiagnoseModal } from "@/pages/inbound/diagnose-modal";
import { InboundFormModal } from "@/pages/inbound/inbound-form-modal";
import { ShareModal, copyText } from "@/pages/inbound/share";
import { TagChips, TagsModal, collectTags } from "@/pages/inbound/tags";
import {
  type InboundForm,
  KERNEL_LABELS,
  PRESETS,
  applyPreset,
  describeInbound,
  describeInboundPreset,
  emptyForm,
  kernelStatusText,
  formFromItem,
} from "@/pages/inbound/presets";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Card, CardBody } from "@/shadcn-bridge/heroui/card";
import { Checkbox } from "@/shadcn-bridge/heroui/checkbox";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Switch } from "@/shadcn-bridge/heroui/switch";
import { formatTraffic } from "@/utils/traffic";
import { latestProbe } from "@/utils/latest-probe";

const modalBase = "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden";

type ConfirmAction = "delete" | "regenerate" | "reset";

const CONFIRM_TEXT: Record<
  ConfirmAction,
  { title: string; body: string; button: string; color: "danger" | "warning" }
> = {
  delete: {
    title: "删除入站",
    body: "删除后服务器上的该服务会立即停止，且无法恢复。",
    button: "确认删除",
    color: "danger",
  },
  regenerate: {
    title: "重新生成密钥",
    body: "会重新生成 UUID / 密码 / Reality 密钥，已有客户端需要重新导入配置。",
    button: "重新生成",
    color: "warning",
  },
  reset: {
    title: "重置流量",
    body: "将该入站的上传和下载流量清零。",
    button: "重置",
    color: "warning",
  },
};

function detailRows(item: InboundApiItem): Array<[string, string]> {
  const host = item.shareAddress || item.shareHost || item.nodeServerIp;

  if (item.importedParams) {
    return [
      ["地址", host],
      ["端口", String(item.port)],
      ["协议", describeInbound(item)],
      ...item.importedParams,
    ];
  }
  const rows: Array<[string, string]> = [
    ["地址", host],
    ["端口", String(item.port)],
    ["协议", describeInbound(item)],
  ];
  const s = item.settings;
  const t = item.transport;
  const sec = item.security;

  if (s.uuid) rows.push(["UUID", s.uuid]);
  if (s.username) rows.push(["用户名", s.username]);
  if (s.flow) rows.push(["Flow", s.flow]);
  if (s.method) rows.push(["加密方式", s.method]);
  if (s.password)
    rows.push([item.protocol === "snell" ? "PSK" : "密码", s.password]);
  if (s.snellVersion) rows.push(["Snell 版本", `v${s.snellVersion}`]);
  if (s.snellMode) rows.push(["流量整形", s.snellMode]);
  if (s.masquerade) rows.push(["伪装网站", s.masquerade]);
  if (s.portHopping) rows.push(["端口跳跃", `${s.portHopping}（UDP）`]);
  if (t.path) rows.push(["路径", t.path]);
  if (t.host) rows.push(["Host", t.host]);
  if (t.serviceName) rows.push(["serviceName", t.serviceName]);
  if (t.mode) rows.push(["XHTTP 模式", t.mode]);
  if (sec.sni) {
    rows.push([
      sec.type === "shadowtls" ? "ShadowTLS 伪装网站" : "SNI",
      sec.sni,
    ]);
  }
  if (sec.shadowTlsPassword) {
    rows.push(["ShadowTLS 密码", sec.shadowTlsPassword]);
    rows.push(["ShadowTLS 版本", "3"]);
  }
  if (sec.fingerprint) rows.push(["指纹 (fp)", sec.fingerprint]);
  if (sec.realityPublicKey)
    rows.push(["Reality 公钥 (pbk)", sec.realityPublicKey]);
  if (sec.realityShortIds?.length) {
    rows.push(["shortId (sid)", sec.realityShortIds[0]]);
  }
  if (sec.type === "tls" && sec.certMode === "self") {
    rows.push(["证书", "自签（客户端需允许不安全证书或固定证书）"]);
  }
  if (
    sec.type === "tls" &&
    sec.certMode === "file" &&
    sec.certFile?.toLowerCase().includes("caddy")
  ) {
    rows.push(["证书", "443 网关正规证书（Let's Encrypt · 自动续签）"]);
  }
  if (sec.type === "tls" && sec.certMode === "acme") {
    rows.push([
      "证书",
      `自动申请（${sec.acmeDns ? `${sec.acmeDns} DNS 验证` : "HTTP 验证"}）`,
    ]);
  }

  return rows;
}

function groupKeyOf(i: InboundApiItem): string {
  return String(i.nodeId);
}

function groupLabelOf(i: InboundApiItem): string {
  return i.nodeName || `服务器 ${i.nodeId}`;
}

const PAGE = "inbound";

export default function InboundPage() {
  // A revisit shows the last data at once and reloads in the background.
  const [loading, setLoading] = useState(() => !pageCached(PAGE));
  const [caps, setCaps] = useCachedState<KernelCapabilitiesApiData | null>(
    PAGE,
    "caps",
    null,
  );
  const [nodes, setNodes] = useCachedState<NodeApiItem[]>(PAGE, "nodes", []);
  const [kernels, setKernels] = useCachedState<KernelApiItem[]>(
    PAGE,
    "kernels",
    [],
  );
  const [inbounds, setInbounds] = useCachedState<InboundApiItem[]>(
    PAGE,
    "inbounds",
    [],
  );
  const [searchKeyword, setSearchKeyword] = useLocalStorageState(
    "inbound-search-keyword",
    "",
  );
  const [nodeFilter, setNodeFilter] = useState("");
  const [viewMode, setViewMode] = useLocalStorageState<"table" | "card">(
    "inbound-view-mode",
    "table",
  );
  const [guideExpanded, setGuideExpanded] = useLocalStorageState<boolean>(
    "inbound-protocol-guide-expanded",
    true,
  );
  const [tagFilter, setTagFilter] = useLocalStorageState(
    "inbound-tag-filter",
    "",
  );
  const [tagTarget, setTagTarget] = useState<{
    ids: number[];
    tags: string[];
    title: string;
  } | null>(null);
  const navigate = useNavigate();
  const [sheetFor, setSheetFor] = useState<number | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [formInitial, setFormInitial] = useState<InboundForm>(() =>
    emptyForm(null),
  );
  const [details, setDetails] = useState<InboundApiItem | null>(null);
  const [sharing, setSharing] = useState<InboundApiItem | null>(null);
  const [diagnosing, setDiagnosing] = useState<InboundApiItem | null>(null);
  const [confirm, setConfirm] = useState<{
    action: ConfirmAction;
    item: InboundApiItem;
  } | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [toggling, setToggling] = useState<number | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchToggling, setBatchToggling] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probingIds, setProbingIds] = useState<Set<number>>(new Set());
  const [routeNode, setRouteNode] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const [trendNode, setTrendNode] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const loadingRef = useRef(false);
  const reloadPendingRef = useRef(false);
  const metadataLoadedAtRef = useRef(0);

  const loadData = useCallback(
    async (initial = false, options?: { silent?: boolean }): Promise<void> => {
      const silent = options?.silent ?? false;

      if (loadingRef.current) {
        if (!silent && !initial) reloadPendingRef.current = true;

        return;
      }
      loadingRef.current = true;
      if (initial) setLoading(true);
      try {
        // Status comes with every poll; form capabilities and subscription
        // sources at most every thirty seconds.
        const metadata =
          !silent || Date.now() - metadataLoadedAtRef.current >= 30_000;
        const [capsRes, nodeRes, kernelRes, inboundRes] = await Promise.all([
          metadata ? getKernelCapabilities() : null,
          metadata ? getNodeList() : null,
          metadata ? getKernelList() : null,
          getInboundList(),
        ]);

        if (metadata) metadataLoadedAtRef.current = Date.now();
        if (capsRes?.code === 0) setCaps(capsRes.data);
        if (nodeRes?.code === 0) setNodes(nodeRes.data || []);
        if (kernelRes?.code === 0) setKernels(kernelRes.data || []);
        if (inboundRes.code === 0) {
          const rows = (inboundRes.data || []).filter((i) => !i.external);

          setInbounds((prev) => {
            const previous = new Map(prev.map((i) => [i.id, i]));

            return rows.map((i) => ({
              ...i,
              probe: latestProbe(i.probe, previous.get(i.id)?.probe),
            }));
          });
          markPageCached(PAGE);
          setSelectedIds((prev) => {
            if (prev.size === 0) return prev;
            const alive = new Set(rows.map((i) => i.id));

            return new Set([...prev].filter((id) => alive.has(id)));
          });
        } else if (!silent) {
          toast.error(inboundRes.msg || "获取入站列表失败");
        }
      } catch {
        if (!silent) toast.error("加载数据失败");
      } finally {
        loadingRef.current = false;
        if (initial) setLoading(false);
        if (reloadPendingRef.current) {
          reloadPendingRef.current = false;
          void loadData(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    // With cached data on screen, reload without the loading state.
    loadData(!pageCached(PAGE));
  }, [loadData]);
  useVisiblePolling(
    useCallback(() => loadData(false, { silent: true }), [loadData]),
  );

  const selfInbounds = useMemo(
    () => inbounds.filter((i) => !i.external),
    [inbounds],
  );

  const nodeOptions = useMemo(() => {
    const map = new Map<string, string>();

    for (const i of selfInbounds) {
      map.set(groupKeyOf(i), groupLabelOf(i));
    }

    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "zh-CN"));
  }, [selfInbounds]);

  const allTags = useMemo(() => collectTags(selfInbounds), [selfInbounds]);
  // A remembered tag that no node carries any more filters nothing.
  const activeTag = allTags.includes(tagFilter) ? tagFilter : "";

  const filtered = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();

    return selfInbounds.filter(
      (i) =>
        (!nodeFilter || groupKeyOf(i) === nodeFilter) &&
        (!activeTag || (i.tags ?? []).includes(activeTag)) &&
        (!kw ||
          [
            i.name,
            i.nodeName,
            i.protocol,
            String(i.port),
            i.remark,
            ...(i.tags ?? []),
          ]
            .join(" ")
            .toLowerCase()
            .includes(kw)),
    );
  }, [selfInbounds, searchKeyword, nodeFilter, activeTag]);

  const flatFiltered = useMemo(
    () =>
      [...filtered].sort((a, b) => {
        const ga = groupLabelOf(a).localeCompare(groupLabelOf(b), "zh-CN");

        if (ga !== 0) return ga;

        return a.name.localeCompare(b.name, "zh-CN");
      }),
    [filtered],
  );

  const nodeCounts = useMemo(() => {
    const m = new Map<string, number>();

    for (const i of selfInbounds) {
      const k = groupKeyOf(i);

      m.set(k, (m.get(k) ?? 0) + 1);
    }

    return m;
  }, [selfInbounds]);

  const openCreate = () => {
    const firstKernelNode = kernels[0]?.nodeId;

    setFormInitial(
      emptyForm(caps, firstKernelNode ? String(firstKernelNode) : ""),
    );
    setFormOpen(true);
  };

  const openCreateWithPreset = (kernelType: string, presetKey: string) => {
    const activeNodeId = nodeFilter ? Number(nodeFilter) : 0;
    const matchedKernel =
      (activeNodeId > 0
        ? kernels.find(
            (k) =>
              k.nodeId === activeNodeId &&
              k.kernelType === kernelType &&
              k.status !== "removed",
          )
        : undefined) ??
      kernels.find(
        (k) => k.kernelType === kernelType && k.status !== "removed",
      ) ??
      kernels[0];
    const targetNodeId = matchedKernel?.nodeId
      ? String(matchedKernel.nodeId)
      : "";
    const base: InboundForm = {
      ...emptyForm(caps, targetNodeId),
      kernelType,
    };
    const preset = PRESETS.find((p) => p.key === presetKey);
    const next = preset
      ? applyPreset(base, preset, caps, { gatewayInstalled: true })
      : base;

    setFormInitial(next);
    setFormOpen(true);
  };

  const openTags = (item: InboundApiItem) =>
    setTagTarget({ ids: [item.id], tags: item.tags ?? [], title: item.name });

  const openEdit = (item: InboundApiItem) => {
    setFormInitial(formFromItem(item));
    setFormOpen(true);
  };

  // Kernels live under 服务器 → 配置 → ① 内核管理.
  const handleInstallFromForm = useCallback(
    (nodeId: number, kernelType: string) => {
      setFormOpen(false);
      navigate("/gateway", {
        state: {
          tab: "kernels",
          nodeId,
          install: { nodeId, kernelType },
        },
      });
    },
    [navigate],
  );

  const handleToggle = async (item: InboundApiItem) => {
    setToggling(item.id);
    try {
      const res = await toggleInbound(item.id, !item.enabled);

      if (res.code !== 0) {
        toast.error(res.msg || "操作失败");
      } else if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️" });
      }
      await loadData(false);
    } finally {
      setToggling(null);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setConfirmLoading(true);
    try {
      const { action, item } = confirm;
      const res =
        action === "delete"
          ? await deleteInbound(item.id)
          : action === "regenerate"
            ? await regenerateInbound(item.id)
            : await resetInboundTraffic(item.id);

      if (res.code !== 0) {
        toast.error(res.msg || "操作失败");

        return;
      }
      if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️" });
      } else {
        toast.success("操作成功");
      }
      setConfirm(null);
      await loadData(false);
    } finally {
      setConfirmLoading(false);
    }
  };

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((i) => selectedIds.has(i.id));

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);

      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);

      for (const i of filtered) {
        if (allFilteredSelected) next.delete(i.id);
        else next.add(i.id);
      }

      return next;
    });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const runBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    setBatchDeleting(true);
    try {
      const res = await batchDeleteInbounds([...selectedIds]);

      if (res.code !== 0) {
        toast.error(res.msg || "删除失败");

        return;
      }
      const { successCount = 0, failCount = 0 } = res.data ?? {};

      if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️" });
      } else if (failCount > 0) {
        toast(`已删除 ${successCount} 个，${failCount} 个失败`, {
          icon: "⚠️",
        });
      } else {
        toast.success(`已删除 ${successCount} 个入站`);
      }
      setBatchDeleteOpen(false);
      exitSelectMode();
      await loadData(false);
    } catch {
      toast.error("删除失败");
    } finally {
      setBatchDeleting(false);
    }
  };

  const runBatchToggle = async (enabled: boolean) => {
    if (selectedIds.size === 0) return;
    setBatchToggling(true);
    try {
      const res = await batchToggleInbounds([...selectedIds], enabled);

      if (res.code !== 0) {
        toast.error(res.msg || "操作失败");

        return;
      }
      const { successCount = 0, failCount = 0 } = res.data ?? {};
      const verb = enabled ? "启用" : "停用";

      if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️" });
      } else if (failCount > 0) {
        toast(`已${verb} ${successCount} 个，${failCount} 个失败`, {
          icon: "⚠️",
        });
      } else {
        toast.success(`已${verb} ${successCount} 个入站`);
      }
      exitSelectMode();
      await loadData(false);
    } catch {
      toast.error("操作失败");
    } finally {
      setBatchToggling(false);
    }
  };

  const runProbe = async () => {
    const ids = selfInbounds.map((i) => i.id);

    if (ids.length === 0) return;
    setProbing(true);
    try {
      const res = await probeInbounds(ids);

      if (res.code !== 0) {
        toast.error(res.msg || "检测失败");

        return;
      }
      const results = Object.values(res.data ?? {}).filter((p) => !p.skipped);
      const down = results.filter((p) => !p.ok).length;

      if (down > 0) {
        toast(`${results.length - down} 个可连接，${down} 个连不上`, {
          icon: "⚠️",
        });
      } else {
        toast.success(`${results.length} 个节点都能连接`);
      }
      await loadData(false);
    } catch {
      toast.error("检测失败");
    } finally {
      setProbing(false);
    }
  };

  // Probes one inbound again and patches its result in place.
  const probeOne = async (id: number) => {
    setProbingIds((prev) => new Set(prev).add(id));
    try {
      const res = await probeInbounds([id]);
      const probe = res.code === 0 ? res.data?.[String(id)] : undefined;

      if (!probe) {
        toast.error(res.msg || "检测失败");

        return;
      }
      setInbounds((prev) =>
        prev.map((i) =>
          i.id === id ? { ...i, probe: latestProbe(probe, i.probe) } : i,
        ),
      );
    } catch {
      toast.error("检测失败");
    } finally {
      setProbingIds((prev) => {
        const next = new Set(prev);

        next.delete(id);

        return next;
      });
    }
  };

  const INBOUND_TABLE_GRID =
    "lg:grid lg:grid-cols-[34px_72px_minmax(135px,0.95fr)_minmax(190px,1.25fr)_minmax(115px,0.75fr)_minmax(145px,0.85fr)_84px_248px] lg:items-center lg:gap-3";
  const gridClass =
    viewMode === "card"
      ? "grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]"
      : "flex flex-col";

  const renderInbound = (item: InboundApiItem, index = 0) => {
    const probe = item.probe?.skipped ? undefined : item.probe;
    const kernelBad =
      item.enabled && !item.external && item.kernelStatus !== "running";
    // A stopped kernel explains a failed probe, so it is shown instead.
    const unreachable =
      item.enabled && !kernelBad && probe !== undefined && !probe.ok;
    const running = item.enabled && !kernelBad && !unreachable;
    const where = `${item.nodeName} · ${KERNEL_LABELS[item.kernelType] ?? item.kernelType}`;

    const selected = selectMode && selectedIds.has(item.id);
    const hasProbeData = Boolean(
      probe &&
        (probe.ok !== undefined ||
          (probe.points && probe.points.length > 0) ||
          probe.latencyMs !== undefined),
    );
    // Show full connectivity/latency details for ALL nodes (self-hosted & imported).
    const connectivity = !item.enabled ? (
      <span className="text-[11px] text-default-400">已停用</span>
    ) : hasProbeData ? (
      <LatencyCell
        probe={probe}
        probing={probingIds.has(item.id)}
        onProbe={() => probeOne(item.id)}
        onShowRoute={
          !item.external
            ? () => setRouteNode({ id: item.nodeId, name: item.nodeName })
            : undefined
        }
        onShowTrend={
          !item.external
            ? () => setTrendNode({ id: item.nodeId, name: item.nodeName })
            : undefined
        }
      />
    ) : (
      <button
        className="inline-flex items-center gap-1 rounded-full border border-border bg-content1 px-2 py-0.5 text-[11px] font-medium text-default-600 transition-colors hover:border-primary/50 hover:bg-primary-50/70 hover:text-primary-800 dark:hover:bg-primary/15 dark:hover:text-primary"
        disabled={probingIds.has(item.id)}
        title="点击检测该节点连通性与延迟"
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void probeOne(item.id);
        }}
      >
        {probingIds.has(item.id) ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Activity className="h-3 w-3" />
        )}
        {probingIds.has(item.id) ? "检测中" : "测连通"}
      </button>
    );
    const activate = () =>
      selectMode ? toggleSelect(item.id) : setSheetFor(item.id);
    const rowStatus: RowStatus = unreachable
      ? "bad"
      : running
        ? "ok"
        : item.enabled
          ? "warn"
          : "off";
    const statusLabel = unreachable
      ? "异常"
      : running
        ? "正常"
        : item.enabled
          ? item.kernelStatus === "offline"
            ? "离线"
            : "告警"
          : "停用";
    const stateText = unreachable
      ? `连不上：${probe?.error ?? ""}`
      : running
        ? probe
          ? item.external
            ? `可连接 · ${probe.latencyMs} ms`
            : "可连接"
          : "运行中"
        : item.enabled
          ? kernelStatusText(item.kernelStatus)
          : "已停用";
    const isAlert = unreachable || kernelBad;

    const badges = (
      <>
        <TagChips max={3} tags={item.tags} />
        {item.outboundIpStrategy && item.outboundIpStrategy !== "auto" && (
          <Chip
            className="shrink-0 whitespace-nowrap"
            color="primary"
            size="sm"
            variant="flat"
          >
            {
              {
                ipv4_only: "IPv4 出站",
                ipv6_only: "IPv6 出站",
                prefer_ipv4: "优先 IPv4",
                prefer_ipv6: "优先 IPv6",
              }[item.outboundIpStrategy]
            }
          </Chip>
        )}
        {item.relayCount > 0 && (
          <Chip
            className="shrink-0 whitespace-nowrap"
            color="secondary"
            size="sm"
            variant="flat"
          >
            {item.relayCount} 中转
          </Chip>
        )}
        {item.outboundId > 0 && (
          <Chip
            className="shrink-0 whitespace-nowrap"
            color={item.outboundMissing ? "danger" : "warning"}
            size="sm"
            title={
              item.outboundMissing
                ? "出站节点已删除"
                : `经 ${item.outboundName} 出站`
            }
            variant="flat"
          >
            {item.outboundMissing ? "出站已删除" : "链式"}
          </Chip>
        )}
        {item.splitRules?.length > 0 && (
          <Chip
            className="shrink-0 whitespace-nowrap"
            color={item.defaultBlock ? "danger" : "primary"}
            size="sm"
            title={
              item.defaultBlock
                ? "只放行分流规则选中的流量，其他的丢弃"
                : undefined
            }
            variant="flat"
          >
            {item.defaultBlock ? "仅分流放行" : "分流"}
          </Chip>
        )}
        {Boolean(item.rateDownMbps || item.rateUpMbps) && (
          <Chip
            className="shrink-0 whitespace-nowrap"
            size="sm"
            title="节点总带宽限速"
            variant="flat"
          >
            限速
            {item.rateDownMbps ? ` ↓${item.rateDownMbps}M` : ""}
            {item.rateUpMbps ? ` ↑${item.rateUpMbps}M` : ""}
          </Chip>
        )}
        {item.relayOnly && (
          <Chip className="shrink-0 whitespace-nowrap" size="sm" variant="flat">
            仅中转
          </Chip>
        )}
        {kernelBad && (
          <Chip color="warning" size="sm" variant="flat">
            {kernelStatusText(item.kernelStatus)}
          </Chip>
        )}
      </>
    );

    if (viewMode === "card") {
      return (
        <div
          key={item.id}
          aria-pressed={selectMode ? selected : undefined}
          className={`group flex h-full cursor-pointer flex-col justify-between gap-2 rounded-xl border px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition-all ${
            selected
              ? "border-primary/60 bg-primary-50/75 dark:bg-primary/15"
              : isAlert
                ? "border-danger/30 bg-danger-50/45 hover:border-danger/50 dark:bg-danger-900/10"
                : "border-border bg-content1 hover:border-primary/45 hover:bg-surface-subtle"
          }`}
          role="button"
          tabIndex={0}
          onClick={activate}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              activate();
            }
          }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              {selectMode && (
                <div
                  className="flex shrink-0"
                  role="presentation"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    aria-label={`选择 ${item.name}`}
                    isSelected={selected}
                    onValueChange={() => toggleSelect(item.id)}
                  />
                </div>
              )}
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">
                {item.name}
              </span>
              <StatusPill
                label={statusLabel}
                status={rowStatus}
                title={stateText}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-default-500">
              <span
                className="rounded border border-secondary/20 bg-secondary-100/80 px-1.5 py-0 text-secondary-700 dark:bg-secondary/20 dark:text-secondary-600"
                title={`${describeInbound(item)} :${item.reuse443 ? 443 : item.port}`}
              >
                {describeInboundPreset(item)} :{item.reuse443 ? 443 : item.port}
              </span>
              <span className="truncate">{where}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1 empty:hidden">
              {badges}
            </div>

            <div
              className="flex items-center justify-between gap-2 pt-0.5"
              role="presentation"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-[11px] text-default-400">连通性</span>
              <div>{connectivity}</div>
            </div>
          </div>

          <div
            className="flex items-center justify-between gap-2 border-t border-divider/70 pt-2"
            role="presentation"
            onClick={(e) => e.stopPropagation()}
          >
            <span
              className="font-mono text-[11px] font-medium tabular-nums text-default-600"
              title={`↑ ${formatTraffic(item.uploadBytes)} · ↓ ${formatTraffic(item.downloadBytes)}`}
            >
              {formatTraffic(item.uploadBytes + item.downloadBytes)}
            </span>
            {!selectMode && (
              <div className="flex items-center gap-1">
                <RowActionButton
                  danger={isAlert}
                  onPress={() => setDiagnosing(item)}
                >
                  诊断
                </RowActionButton>
                <RowActionButton onPress={() => setSharing(item)}>
                  分享
                </RowActionButton>
                <RowActionButton onPress={() => openEdit(item)}>
                  编辑
                </RowActionButton>
                <RowActionButton
                  danger
                  onPress={() => setConfirm({ action: "delete", item })}
                >
                  删除
                </RowActionButton>
                <Switch
                  isDisabled={toggling === item.id}
                  isSelected={item.enabled}
                  size="sm"
                  onValueChange={() => handleToggle(item)}
                />
              </div>
            )}
          </div>
        </div>
      );
    }

    return (
      <div
        key={item.id}
        aria-pressed={selectMode ? selected : undefined}
        className={`list-row group flex w-full cursor-pointer flex-wrap items-center gap-2 border-b border-divider px-3 py-2 text-left text-xs transition-colors last:border-b-0 ${INBOUND_TABLE_GRID} ${
          selected
            ? "bg-primary-50/80 dark:bg-primary/15"
            : isAlert
              ? "bg-danger-50/45 hover:bg-danger-50/75 dark:bg-danger-900/10"
              : index % 2 === 1
                ? "bg-surface-subtle/45 hover:bg-surface-subtle"
                : "bg-content1 hover:bg-surface-subtle"
        }`}
        data-selected={selected ? "true" : undefined}
        role="button"
        tabIndex={0}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        }}
      >
        {/* Col 0: Row Index */}
        <div className="hidden font-mono text-[11px] font-medium tabular-nums text-default-400 lg:block">
          {index + 1}
        </div>

        {/* Col 1: Checkbox + Status */}
        <div className="flex shrink-0 items-center gap-1.5">
          {selectMode && (
            <div
              className="flex shrink-0"
              role="presentation"
              onClick={(e) => e.stopPropagation()}
            >
              <Checkbox
                aria-label={`选择 ${item.name}`}
                isSelected={selected}
                onValueChange={() => toggleSelect(item.id)}
              />
            </div>
          )}
          <StatusPill
            label={statusLabel}
            status={rowStatus}
            title={stateText}
          />
        </div>

        {/* Col 2: Name & Tags */}
        <div className="min-w-0 flex-1 lg:flex-none">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="min-w-0 max-w-full truncate text-[13px] font-semibold text-foreground">
              {item.name}
            </span>
            {badges}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-default-400 lg:hidden">
            {describeInbound(item)} :{item.port} · {where} ·{" "}
            {formatTraffic(item.uploadBytes + item.downloadBytes)}
          </div>
        </div>

        {/* Col 3: Protocol & Port */}
        <div className="hidden min-w-0 lg:flex lg:flex-wrap lg:items-center lg:gap-1">
          <span
            className="inline-block max-w-full truncate rounded border border-secondary/20 bg-secondary-100/80 px-2 py-0.5 font-mono text-[11px] text-secondary-700 dark:bg-secondary/20 dark:text-secondary-600"
            title={`${describeInbound(item)} :${item.reuse443 ? 443 : item.port}`}
          >
            {describeInboundPreset(item)} :{item.reuse443 ? 443 : item.port}
          </span>
          {item.reuse443 &&
            item.protocol !== "hysteria2" &&
            item.protocol !== "tuic" &&
            !item.gatewayReady && (
              <span
                className="inline-block rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning-700 dark:text-warning-400"
                title="该节点开启了 443 复用，但所属服务器的原生 443 网关尚未安装或未运行，请前往「服务器 → 配置 → 443 网关」安装"
              >
                443网关未就绪
              </span>
            )}
        </div>

        {/* Col 4: Server / Kernel */}
        <div className="hidden min-w-0 truncate text-default-600 lg:block">
          {where}
        </div>

        {/* Col 5: Connectivity / Latency */}
        <div
          className="hidden items-center justify-start lg:flex"
          role="presentation"
          onClick={(e) => e.stopPropagation()}
        >
          {connectivity}
        </div>

        {/* Col 6: Traffic */}
        <div
          className="hidden text-right font-mono font-medium tabular-nums text-foreground lg:block"
          title={`↑ ${formatTraffic(item.uploadBytes)} · ↓ ${formatTraffic(item.downloadBytes)}`}
        >
          {formatTraffic(item.uploadBytes + item.downloadBytes)}
        </div>

        {/* Col 7: Quick Actions + Switch */}
        <div
          className={`ml-auto flex shrink-0 items-center justify-end gap-2 whitespace-nowrap lg:ml-0 ${selectMode ? "hidden" : ""}`}
          role="presentation"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="hidden shrink-0 items-center gap-1 sm:flex">
            <RowActionButton
              danger={isAlert}
              onPress={() => setDiagnosing(item)}
            >
              诊断
            </RowActionButton>
            <RowActionButton onPress={() => setSharing(item)}>
              分享
            </RowActionButton>
            <RowActionButton onPress={() => openEdit(item)}>
              编辑
            </RowActionButton>
            <RowActionButton
              danger
              onPress={() => setConfirm({ action: "delete", item })}
            >
              删除
            </RowActionButton>
          </div>
          <Switch
            isDisabled={toggling === item.id}
            isSelected={item.enabled}
            size="sm"
            onValueChange={() => handleToggle(item)}
          />
        </div>
      </div>
    );
  };

  if (loading) {
    return <PageLoadingState message="正在加载..." />;
  }

  const sheetItem = selfInbounds.find((i) => i.id === sheetFor) ?? null;

  const totalInboundFlow = selfInbounds.reduce(
    (sum, i) => sum + i.uploadBytes + i.downloadBytes,
    0,
  );
  const enabledInboundCount = selfInbounds.filter((i) => i.enabled).length;

  return (
    <AnimatedPage className="px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="管理自己服务器上部署的 Xray / sing-box 自建入站节点（外部出站请前往「链式代理 → 出站管理」，第三方订阅源请前往「订阅 → 外部订阅源」）"
        extra={
          <span className="font-mono text-[11px] text-default-500">
            入站 {enabledInboundCount}/{selfInbounds.length} 启用 · 累计{" "}
            {formatTraffic(totalInboundFlow)}
          </span>
        }
        title="节点"
      />

      <>
        {!selectMode && (
          <PageToolbar
            more={[
              {
                key: "batch",
                label: "批量操作",
                disabled: selfInbounds.length === 0,
                onPress: () => setSelectMode(true),
              },
            ]}
            placeholder="搜索名称、服务器、协议、端口"
            primary={{
              key: "create",
              label: "新建入站",
              disabled: kernels.length === 0,
              onPress: openCreate,
            }}
            search={searchKeyword}
            onSearch={setSearchKeyword}
          >
            <button
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                probing
                  ? "border-primary/50 bg-primary-100/90 text-primary-800 dark:bg-primary/20 dark:text-primary"
                  : "border-border bg-content1 text-default-700 hover:border-primary/45 hover:bg-surface-subtle hover:text-foreground"
              }`}
              disabled={probing || selfInbounds.length === 0}
              title="批量检测所有自建入站的连通性与延迟"
              type="button"
              onClick={runProbe}
            >
              {probing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {probing ? "检测中..." : "一键测连通"}
            </button>
            {allTags.length > 0 && (
              <div className="relative max-w-[8.5rem] shrink-0">
                <select
                  aria-label="按标签筛选"
                  className="h-8 w-full appearance-none truncate rounded-lg border border-border bg-content1 pl-2.5 pr-7 text-xs text-default-600 outline-none hover:border-primary/40 hover:text-foreground"
                  value={activeTag}
                  onChange={(e) => setTagFilter(e.target.value)}
                >
                  <option value="">全部标签</option>
                  {allTags.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-default-400" />
              </div>
            )}
            <div className="inline-flex h-8 items-center rounded-lg border border-border bg-content1 p-0.5">
              <button
                aria-pressed={viewMode === "table"}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
                  viewMode === "table"
                    ? "bg-primary-100/90 font-medium text-primary-800 dark:bg-primary/20 dark:text-primary"
                    : "text-default-500 hover:text-foreground"
                }`}
                title="高密度表格视图"
                type="button"
                onClick={() => setViewMode("table")}
              >
                <Table2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">表格</span>
              </button>
              <button
                aria-pressed={viewMode === "card"}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
                  viewMode === "card"
                    ? "bg-primary-100/90 font-medium text-primary-800 dark:bg-primary/20 dark:text-primary"
                    : "text-default-500 hover:text-foreground"
                }`}
                title="自适应铺满卡片视图"
                type="button"
                onClick={() => setViewMode("card")}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">卡片</span>
              </button>
            </div>
          </PageToolbar>
        )}

        {/* 服务器快捷筛选胶囊条（对标图二顶部节点筛选条） */}
        {!selectMode && nodeOptions.length > 1 && (
          <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
            <button
              className={`h-7 rounded-lg border px-2.5 text-xs transition-all ${
                nodeFilter === ""
                  ? "border-primary/50 bg-primary-100/90 font-medium text-primary-800 dark:bg-primary/20 dark:text-primary"
                  : "border-border bg-content1 text-default-600 hover:border-primary/35 hover:text-foreground"
              }`}
              type="button"
              onClick={() => setNodeFilter("")}
            >
              全部入站{" "}
              <span className="font-mono text-[11px] opacity-75">
                {selfInbounds.length}
              </span>
            </button>
            {nodeOptions.map(([id, name]) => (
              <button
                key={id}
                className={`h-7 rounded-lg border px-2.5 text-xs transition-all ${
                  nodeFilter === id
                    ? "border-primary/50 bg-primary-100/90 font-medium text-primary-800 dark:bg-primary/20 dark:text-primary"
                    : "border-border bg-content1 text-default-600 hover:border-primary/35 hover:text-foreground"
                }`}
                type="button"
                onClick={() => setNodeFilter(nodeFilter === id ? "" : id)}
              >
                {name}{" "}
                <span className="font-mono text-[11px] opacity-70">
                  {nodeCounts.get(id) ?? 0}
                </span>
              </button>
            ))}
          </div>
        )}

        {selectMode && (
          <SelectionBar
            actions={[
              {
                key: "enable",
                label: "启用",
                disabled: selectedIds.size === 0 || batchToggling,
                onPress: () => runBatchToggle(true),
              },
              {
                key: "disable",
                label: "停用",
                disabled: selectedIds.size === 0 || batchToggling,
                onPress: () => runBatchToggle(false),
              },
              {
                key: "tags",
                label: "标签",
                disabled: selectedIds.size === 0,
                onPress: () => {
                  const chosen = selfInbounds.filter((i) =>
                    selectedIds.has(i.id),
                  );
                  const shared = (chosen[0]?.tags ?? []).filter((t) =>
                    chosen.every((i) => (i.tags ?? []).includes(t)),
                  );

                  setTagTarget({
                    ids: chosen.map((i) => i.id),
                    tags: shared,
                    title: `已选 ${chosen.length} 个`,
                  });
                },
              },
              {
                key: "delete",
                label: "删除",
                danger: true,
                disabled: selectedIds.size === 0,
                onPress: () => setBatchDeleteOpen(true),
              },
            ]}
            allSelected={allFilteredSelected}
            count={selectedIds.size}
            onExit={exitSelectMode}
            onToggleAll={toggleSelectAll}
          />
        )}

        <MissingLatencyTargetsHint />

        {filtered.length === 0 ? (
          <Card className="shadow-sm bg-default-50/50">
            <CardBody className="text-center py-16 flex flex-col items-center justify-center gap-3">
              <h3 className="text-lg font-medium">
                {selfInbounds.length === 0 ? "暂无自建入站" : "没有匹配的入站"}
              </h3>
              <p className="text-default-500 text-sm max-w-sm">
                {kernels.length === 0 && selfInbounds.length === 0
                  ? "请先前往「服务器 → 配置」为服务器安装 Xray 或 sing-box 内核，再回到这里创建入站节点。"
                  : selfInbounds.length === 0
                    ? "点击右上角「新建入站」，选择协议模板即可快速创建（支持 443 复用与 Reality）。"
                    : "换个关键词、服务器或标签试试。"}
              </p>
              {kernels.length === 0 && selfInbounds.length === 0 && (
                <Button
                  color="primary"
                  size="sm"
                  variant="flat"
                  onPress={() =>
                    navigate("/gateway", {
                      state: { tab: "kernels" },
                    })
                  }
                >
                  去服务器配置安装内核
                </Button>
              )}
            </CardBody>
          </Card>
        ) : viewMode === "card" ? (
          <StaggerList className={gridClass}>
            {flatFiltered.map((i, idx) => (
              <StaggerItem key={i.id}>{renderInbound(i, idx)}</StaggerItem>
            ))}
          </StaggerList>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="min-w-[960px]">
              <div
                className={`hidden border-b border-border bg-surface-header px-3 py-2 text-[11px] font-semibold text-default-600 ${INBOUND_TABLE_GRID}`}
              >
                <div>#</div>
                <div>状态</div>
                <div>节点名称 / 标签</div>
                <div>协议 / 端口</div>
                <div>服务器 / 内核</div>
                <div>连通性 / 延迟</div>
                <div className="text-right">累计流量</div>
                <div className="text-right">快捷操作</div>
              </div>
              <StaggerList className={gridClass}>
                {flatFiltered.map((i, idx) => (
                  <StaggerItem key={i.id}>{renderInbound(i, idx)}</StaggerItem>
                ))}
              </StaggerList>
            </div>
          </div>
        )}

        {/* 主流协议黄金组合 · 搭建指南 */}
        <section className="overflow-hidden rounded-xl border border-border bg-content1/90 shadow-[0_1px_2px_rgba(60,42,20,0.04)] backdrop-blur-md">
          <div
            className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-surface-subtle/50"
            role="button"
            tabIndex={0}
            onClick={() => setGuideExpanded((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setGuideExpanded((v) => !v);
              }
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/12 text-primary">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <h2 className="text-sm font-semibold text-foreground">
                主流协议黄金组合 · 搭建指南
              </h2>
              <span className="hidden rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary sm:inline-flex">
                一台 VPS 靠 443 网关跑满 TCP + UDP · 正规证书全自动签发
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition hover:bg-primary/10"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate("/gateway", { state: { tab: "gateway" } });
                }}
              >
                <span>配置 443 网关</span>
                <ArrowRight className="h-3 w-3" />
              </button>
              <ChevronDown
                className={`h-4 w-4 text-default-400 transition-transform duration-200 ${
                  guideExpanded ? "rotate-180" : ""
                }`}
              />
            </div>
          </div>

          {guideExpanded && (
            <div className="space-y-3 border-t border-divider px-4 py-3.5">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                {/* 卡片 1: VLESS + Reality + Vision */}
                <div className="flex flex-col justify-between rounded-xl border border-emerald-500/25 bg-gradient-to-br from-emerald-500/[0.06] via-content1 to-content1 p-3.5">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                          <ShieldCheck className="h-4 w-4" />
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <h3 className="text-xs font-bold text-foreground">
                              VLESS + Reality + Vision
                            </h3>
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              主力首选
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-default-500">
                            Xray · TCP :443 · 0 证书维护
                          </p>
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] leading-relaxed text-default-600">
                      当前最稳抗封主力，支持所有主流客户端；搭配本机真实业务站或静态伪装站，隐蔽度拉满。
                    </p>
                    <ol className="space-y-1.5 text-[11px] leading-relaxed text-default-600">
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          1
                        </span>
                        <span>
                          在「配置 → 内核管理」装好{" "}
                          <strong className="text-foreground">Xray</strong>
                          ；有域名再一键装「443 网关」。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          2
                        </span>
                        <span>
                          优先选「本机真实业务站 /
                          自建静态伪装站」；无域名直接选邻居或{" "}
                          <span className="font-mono text-foreground">
                            yahoo.com
                          </span>
                          。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          3
                        </span>
                        <span>
                          开启「复用 443 端口」，端口留空保存即走公网{" "}
                          <span className="font-mono text-foreground">
                            TCP:443
                          </span>
                          。
                        </span>
                      </li>
                    </ol>
                  </div>
                  <div className="mt-3 border-t border-divider/60 pt-2">
                    <Button
                      className="w-full"
                      color="primary"
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() =>
                        openCreateWithPreset("xray", "vless-reality-vision")
                      }
                    >
                      按此模板新建 Reality
                    </Button>
                  </div>
                </div>

                {/* 卡片 2: Hysteria2 */}
                <div className="flex flex-col justify-between rounded-xl border border-amber-500/25 bg-gradient-to-br from-amber-500/[0.06] via-content1 to-content1 p-3.5">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
                          <Zap className="h-4 w-4" />
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <h3 className="text-xs font-bold text-foreground">
                              Hysteria2
                            </h3>
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                              晚高峰提速
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-default-500">
                            sing-box · UDP :443 · 共享网关证书
                          </p>
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] leading-relaxed text-default-600">
                      基于 QUIC 的高丢包弱网救星，跑满宽带极快；走{" "}
                      <span className="font-mono text-foreground">UDP:443</span>{" "}
                      与 Nginx TCP:443 零冲突共存。
                    </p>
                    <ol className="space-y-1.5 text-[11px] leading-relaxed text-default-600">
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                          1
                        </span>
                        <span>
                          服务器安装{" "}
                          <strong className="text-foreground">sing-box</strong>{" "}
                          内核，选{" "}
                          <span className="font-mono text-foreground">
                            Hysteria2
                          </span>{" "}
                          并开启「复用 UDP:443」。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                          2
                        </span>
                        <span>
                          证书保持「443 网关自动签发」，点击直接复用已有 Reality
                          域名证书（0 秒生效，无{" "}
                          <span className="font-mono">insecure</span>）。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                          3
                        </span>
                        <span>
                          若宽带对单端口 UDP 限速，可顺手填入「端口跳跃」如{" "}
                          <span className="font-mono text-foreground">
                            20000-30000
                          </span>
                          。
                        </span>
                      </li>
                    </ol>
                  </div>
                  <div className="mt-3 border-t border-divider/60 pt-2">
                    <Button
                      className="w-full"
                      color="warning"
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() =>
                        openCreateWithPreset("singbox", "hysteria2")
                      }
                    >
                      按此模板新建 Hysteria2
                    </Button>
                  </div>
                </div>

                {/* 卡片 3: AnyTLS / NaïveProxy */}
                <div className="flex flex-col justify-between rounded-xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.06] via-content1 to-content1 p-3.5">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                          <Shield className="h-4 w-4" />
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <h3 className="text-xs font-bold text-foreground">
                              AnyTLS / NaïveProxy
                            </h3>
                            <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                              纯净 TCP 备用
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-default-500">
                            sing-box · TCP :443 · 独立子域名
                          </p>
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] leading-relaxed text-default-600">
                      新一代抗 TLS-in-TLS 指纹与 Chrome 级 HTTPS 伪装，免配 CF
                      Token，443 网关全自动签正规证书。
                    </p>
                    <ol className="space-y-1.5 text-[11px] leading-relaxed text-default-600">
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/15 font-mono text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          1
                        </span>
                        <span>
                          准备独立子域名（如{" "}
                          <span className="font-mono text-foreground">
                            anytls.xxx.com
                          </span>
                          ），DNS A 记录直指本机（关小黄云）。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/15 font-mono text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          2
                        </span>
                        <span>
                          保持「443 网关自动签发正规证书」并开启「复用
                          TCP:443」，端口留空自动分配。
                        </span>
                      </li>
                      <li className="flex gap-1.5">
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/15 font-mono text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          3
                        </span>
                        <span>
                          点击创建等待约 5 秒，网关自动走 80→81 签发正规 SSL
                          并永久自动续签。
                        </span>
                      </li>
                    </ol>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-divider/60 pt-2">
                    <Button
                      color="secondary"
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() => openCreateWithPreset("singbox", "anytls")}
                    >
                      新建 AnyTLS
                    </Button>
                    <Button
                      color="secondary"
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="bordered"
                      onPress={() => openCreateWithPreset("singbox", "naive")}
                    >
                      新建 Naïve
                    </Button>
                  </div>
                </div>
              </div>

              {/* 底部精简条：中转 / 链式落地搭配建议 */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-divider bg-surface-subtle/60 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-default-600">
                  <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                    <Layers className="h-3.5 w-3.5 text-primary" />
                    中转 / 链式落地搭配：
                  </span>
                  <span>
                    家宽/流媒体落地机建议建{" "}
                    <strong className="text-foreground">
                      Shadowsocks 2022
                    </strong>
                    （加密轻量极速），入口机用{" "}
                    <strong className="text-foreground">VLESS + Reality</strong>
                    ，再通过「链式代理」路由规则一键串联，兼顾抗封与纯净 IP。
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="flat"
                    onPress={() => openCreateWithPreset("xray", "ss2022")}
                  >
                    新建 SS2022 落地
                  </Button>
                  <Button
                    color="primary"
                    size="sm"
                    variant="light"
                    onPress={() => navigate("/chain")}
                  >
                    去链式代理 →
                  </Button>
                </div>
              </div>
            </div>
          )}
        </section>
      </>

      <ActionSheet
        actions={
          sheetItem
            ? [
                {
                  key: "share",
                  label: "分享",
                  color: "primary" as const,
                  onPress: () => setSharing(sheetItem),
                },
                {
                  key: "details",
                  label: "参数",
                  onPress: () => setDetails(sheetItem),
                },
                {
                  key: "edit",
                  label: "编辑",
                  onPress: () => openEdit(sheetItem),
                },
                {
                  key: "tags",
                  label: "标签",
                  onPress: () => openTags(sheetItem),
                },
                {
                  key: "reset",
                  label: "重置流量",
                  onPress: () =>
                    setConfirm({ action: "reset", item: sheetItem }),
                },
                {
                  key: "regenerate",
                  label: "换密钥",
                  onPress: () =>
                    setConfirm({ action: "regenerate", item: sheetItem }),
                },
                {
                  key: "delete",
                  label: "删除",
                  color: "danger" as const,
                  onPress: () =>
                    setConfirm({ action: "delete", item: sheetItem }),
                },
              ]
            : []
        }
        isOpen={Boolean(sheetItem)}
        subtitle={
          sheetItem &&
          `${sheetItem.nodeName} · ${
            sheetItem.reuse443
              ? "公网 :443 (443复用)"
              : `${sheetItem.listen === "::" || sheetItem.listen === "0.0.0.0" ? "" : `${sheetItem.listen}:`}${sheetItem.port}`
          }`
        }
        title={sheetItem?.name ?? ""}
        onClose={() => setSheetFor(null)}
      >
        {sheetItem && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              <Chip color="primary" size="sm" variant="flat">
                {describeInbound(sheetItem)}
              </Chip>
              <TagChips tags={sheetItem.tags} />
              <Chip size="sm" variant="flat">
                {KERNEL_LABELS[sheetItem.kernelType] ?? sheetItem.kernelType}
              </Chip>
              {sheetItem.relayOnly && (
                <Chip size="sm" variant="flat">
                  仅中转
                </Chip>
              )}
              {sheetItem.acceptProxyProtocol && (
                <Chip size="sm" variant="flat">
                  真实 IP
                </Chip>
              )}
              {sheetItem.relayWhitelist && (
                <Chip color="warning" size="sm" variant="flat">
                  白名单
                </Chip>
              )}
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-default-500">流量</span>
              <span className="tabular-nums text-xs">
                ↑ {formatTraffic(sheetItem.uploadBytes)} · ↓{" "}
                {formatTraffic(sheetItem.downloadBytes)}
              </span>
            </div>
            {sheetItem.remark && (
              <p className="text-xs text-default-500">{sheetItem.remark}</p>
            )}
          </div>
        )}
      </ActionSheet>

      <ShareModal item={sharing} onClose={() => setSharing(null)} />
      <TagsModal
        suggestions={allTags}
        target={tagTarget}
        onClose={() => setTagTarget(null)}
        onSaved={() => loadData(false)}
      />

      <InboundFormModal
        caps={caps}
        inbounds={selfInbounds}
        initial={formInitial}
        isOpen={formOpen}
        kernels={kernels}
        nodes={nodes}
        onInstallKernel={handleInstallFromForm}
        onOpenChange={setFormOpen}
        onSaved={(createdId) => {
          void loadData(false).then(() => {
            if (createdId) void probeOne(createdId);
          });
        }}
      />

      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(details)}
        placement="center"
        scrollBehavior="inside"
        size="2xl"
        onOpenChange={(open) => !open && setDetails(null)}
      >
        <ModalContent>
          {() => (
            <>
              <ModalHeader closable className="flex flex-col gap-1">
                <h2 className="text-lg font-bold">{details?.name}</h2>
                <p className="text-small text-default-500">
                  手动配置客户端时使用；一般直接用“分享”或订阅导入即可
                </p>
              </ModalHeader>
              <ModalBody>
                <div className="divide-y divide-divider">
                  {details &&
                    detailRows(details).map(([k, v]) => (
                      <div
                        key={k}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <span className="text-sm text-default-500 shrink-0">
                          {k}
                        </span>
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="text-sm tabular-nums break-all text-right">
                            {v}
                          </span>
                          <Button
                            isIconOnly
                            aria-label={`复制${k}`}
                            size="sm"
                            variant="light"
                            onPress={() => copyText(v)}
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                </div>
              </ModalBody>
            </>
          )}
        </ModalContent>
      </Modal>

      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(confirm)}
        placement="center"
        onOpenChange={(open) => !open && setConfirm(null)}
      >
        <ModalContent>
          {(onClose) =>
            confirm && (
              <>
                <ModalHeader>
                  <h2
                    className={`text-lg font-bold ${
                      confirm.action === "delete" ? "text-danger" : ""
                    }`}
                  >
                    {CONFIRM_TEXT[confirm.action].title}
                  </h2>
                </ModalHeader>
                <ModalBody>
                  <p className="text-default-600">
                    入站{" "}
                    <span className="font-semibold text-foreground">
                      {confirm.item.name}
                    </span>
                  </p>
                  <p className="text-small text-default-500">
                    {confirm.item.external && confirm.action === "delete"
                      ? "只删除面板里的记录和相关中转，原服务器上的节点不受影响。"
                      : CONFIRM_TEXT[confirm.action].body}
                  </p>
                </ModalBody>
                <ModalFooter>
                  <Button variant="light" onPress={onClose}>
                    取消
                  </Button>
                  <Button
                    color={CONFIRM_TEXT[confirm.action].color}
                    isLoading={confirmLoading}
                    onPress={runConfirm}
                  >
                    {CONFIRM_TEXT[confirm.action].button}
                  </Button>
                </ModalFooter>
              </>
            )
          }
        </ModalContent>
      </Modal>

      <Modal
        classNames={{ base: modalBase }}
        isOpen={batchDeleteOpen}
        placement="center"
        onOpenChange={(open) => !open && setBatchDeleteOpen(false)}
      >
        <ModalContent>
          {(onClose) => {
            const chosen = inbounds.filter((i) => selectedIds.has(i.id));
            const panelOnly = chosen.every((i) => i.external);

            return (
              <>
                <ModalHeader>
                  <h2 className="text-lg font-bold text-danger">
                    删除 {chosen.length} 个入站
                  </h2>
                </ModalHeader>
                <ModalBody>
                  <p className="max-h-40 overflow-y-auto text-small text-default-600 break-all">
                    {chosen.map((i) => i.name).join("、")}
                  </p>
                  <p className="text-small text-default-500">
                    {panelOnly
                      ? "只删除面板里的记录和相关中转，原服务器上的节点不受影响。"
                      : "相关中转会一并删除；面板创建的入站会在服务器上立即停止，且无法恢复。"}
                  </p>
                </ModalBody>
                <ModalFooter>
                  <Button variant="light" onPress={onClose}>
                    取消
                  </Button>
                  <Button
                    color="danger"
                    isLoading={batchDeleting}
                    onPress={runBatchDelete}
                  >
                    删除
                  </Button>
                </ModalFooter>
              </>
            );
          }}
        </ModalContent>
      </Modal>
      <RouteModal
        nodeId={routeNode?.id ?? null}
        nodeName={routeNode?.name}
        onClose={() => setRouteNode(null)}
      />
      <LatencyTrendModal
        nodeId={trendNode?.id ?? null}
        nodeName={trendNode?.name}
        onClose={() => setTrendNode(null)}
      />
      <InboundDiagnoseModal
        inbound={diagnosing}
        onClose={() => setDiagnosing(null)}
      />
    </AnimatedPage>
  );
}
