import type {
  InboundApiItem,
  KernelCapabilitiesApiData,
  NodeApiItem,
  SplitCategory,
} from "@/api/types";
import type { InboundChainTestResult } from "@/api";
import type { SplitRuleForm } from "@/pages/inbound/split-rules";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  GitBranch,
  Link2Off,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Route,
  Server,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  deleteInbound,
  getInboundList,
  getInboundShare,
  getKernelCapabilities,
  getNodeList,
  importInbounds,
  probeInbounds,
  testInboundChain,
  updateInboundSplit,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { ConfirmModal } from "@/components/confirm-modal";
import {
  EmptyHint,
  PageHeader,
  PageTabs,
  PageToolbar,
  RowActionButton,
  StatusPill,
} from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import { ExternalEditModal } from "@/pages/inbound/external";
import {
  type ManualNode,
  ManualNodeFields,
  emptyManualNode,
  manualNodeLink,
  outboundDetailItems,
} from "@/pages/inbound/manual-node";
import { OutboundIPSelect } from "@/pages/inbound/outbound-ip-select";
import { splitFormFromItem, splitPayload } from "@/pages/inbound/presets";
import { ShareModal, copyText } from "@/pages/inbound/share";
import {
  SplitRulesEditor,
  ruleFromTarget,
  ruleTarget,
} from "@/pages/inbound/split-rules";
import { TargetPicker } from "@/pages/inbound/target-picker";
import { Segmented } from "@/pages/subscription/controls";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Textarea } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

type ChainTab = "rules" | "outbounds";
type RuleSubTab = "list" | "edit";
type RouteMode = "global" | "split";

function shortProtoLabel(item: InboundApiItem): string {
  const p = (item.protocol || "").toLowerCase();

  if (p === "vless") {
    if (item.security?.type === "reality") {
      return item.reuse443 ? "VLESS Reality · 443" : "VLESS Reality";
    }

    return item.security?.type === "tls" ? "VLESS TLS" : "VLESS";
  }
  if (p === "shadowsocks") return "SS";
  if (p === "socks" || p === "socks5") return "SOCKS5";
  if (p === "hysteria2") return "Hysteria2";
  if (p === "trojan") return "Trojan";
  if (p === "anytls") return "AnyTLS";
  if (p === "tuic") return "TUIC";
  if (p === "vmess") return "VMess";
  if (p === "http") return "HTTP";

  return item.protocol.toUpperCase();
}

function normalizeOutboundImport(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const s = line.trim();

      if (!s || s.startsWith("#") || s.includes("://")) return s;
      const parts = s.split(":");

      if (parts.length >= 4 && /^\d+$/.test(parts[1])) {
        const host = parts[0];
        const port = parts[1];
        const user = parts[2];
        const pass = parts.slice(3).join(":");

        return `socks5://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}#ISP-${host}`;
      }
      if (parts.length === 2 && /^\d+$/.test(parts[1])) {
        const [host, port] = parts;

        return `socks5://${host}:${port}#S5-${host}`;
      }

      return s;
    })
    .join("\n");
}

function AddOutboundModal({
  isOpen,
  ssMethods,
  onClose,
  onCreated,
}: {
  isOpen: boolean;
  ssMethods: string[];
  onClose: () => void;
  onCreated: (createdId: number) => void;
}) {
  const [mode, setMode] = useState<"manual" | "paste">("manual");
  const [manual, setManual] = useState<ManualNode>(() => ({
    ...emptyManualNode(),
    protocol: "socks5",
  }));
  const [pasteText, setPasteText] = useState("");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setMode("manual");
    setManual({ ...emptyManualNode(), protocol: "socks5" });
    setPasteText("");
    setErrors([]);
  }, [isOpen]);

  const submit = async () => {
    let payload = "";

    if (mode === "manual") {
      const built = manualNodeLink(manual);

      if (built.error || !built.link) {
        toast.error(built.error || "请完整填写出站协议参数");

        return;
      }
      payload = built.link;
    } else {
      payload = normalizeOutboundImport(pasteText).trim();
      if (!payload) {
        toast.error(
          "请粘贴节点链接（ss://、socks5://、http://、vless:// 等）或 ip:port:user:pass",
        );

        return;
      }
    }

    setSaving(true);
    setErrors([]);
    try {
      // Mark relayOnly=true so pure outbound exits do not clutter direct subscriptions
      const res = await importInbounds(payload, true, ["链式出站"]);

      if (res.code === 0 && res.data?.created?.length) {
        toast.success(`已添加 ${res.data.created.length} 个出站节点`);
        onCreated(res.data.created[0]);
        onClose();
      } else {
        const errs = res.data?.errors ?? [res.msg || "添加出站失败"];

        setErrors(errs);
        toast.error(errs[0] || "添加出站失败");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      scrollBehavior="inside"
      size="2xl"
      onOpenChange={onClose}
    >
      <ModalContent>
        <ModalHeader>
          <div>
            <h3 className="text-base font-semibold">
              新增出站节点（全协议支持）
            </h3>
            <p className="mt-0.5 text-xs font-normal text-default-500">
              支持手动录入或粘贴链接：Shadowsocks / SOCKS5 / HTTP / VLESS /
              VMess / Trojan / Hysteria2 / TUIC / AnyTLS
            </p>
          </div>
        </ModalHeader>
        <ModalBody className="space-y-3">
          <Segmented
            options={[
              ["manual", "手动录入协议"],
              ["paste", "粘贴链接 / ip:port:user:pass"],
            ]}
            value={mode}
            onChange={(v) => setMode(v as "manual" | "paste")}
          />

          {mode === "manual" ? (
            <ManualNodeFields
              ssMethods={ssMethods}
              value={manual}
              onChange={setManual}
            />
          ) : (
            <Textarea
              label="节点链接或家宽代理行（每行一条）"
              minRows={5}
              placeholder={
                "socks5://user:pass@1.2.3.4:1080#美国双ISP\nhttp://user:pass@1.2.3.4:8080#HTTP家宽\n1.2.3.4:1080:user:pass\nss://...\nvless://..."
              }
              value={pasteText}
              variant="bordered"
              onChange={(e) => setPasteText(e.target.value)}
            />
          )}

          {errors.length > 0 && (
            <div className="space-y-1 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
              {errors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            取消
          </Button>
          <Button color="primary" isLoading={saving} onPress={submit}>
            保存出站
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ChainDiagBanner({ diag }: { diag: InboundChainTestResult }) {
  const kernelOk = diag.kernelStatus === "running" && !diag.kernelLastError;
  const inOk = Boolean(diag.inboundReachable);
  const hasOut = Boolean(diag.outboundId);
  const outOk = Boolean(diag.outboundReachable) && !diag.compatError;
  const allOk = kernelOk && inOk && (!hasOut || outOk);

  return (
    <div
      className={`space-y-1.5 rounded-xl border px-3.5 py-2.5 text-xs ${
        allOk
          ? "border-success/35 bg-success/10"
          : "border-danger/35 bg-danger/5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-foreground">
        <div className="flex items-center gap-1.5">
          {allOk ? (
            <CheckCircle2 className="h-4 w-4 text-success" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-danger" />
          )}
          <span>
            全链路逐跳诊断 — {diag.inboundName}
            {diag.outboundName ? ` → ${diag.outboundName}` : ""}
          </span>
        </div>
        {allOk && diag.totalLatencyMs ? (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-success-700 dark:text-success">
            端到端参考延迟 ≈ {diag.totalLatencyMs} ms
          </span>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
        <div className="flex items-center gap-1.5">
          {kernelOk ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
          ) : (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
          )}
          <span className="truncate">
            ① 入口内核 ({diag.kernelType}):{" "}
            {kernelOk
              ? "运行中"
              : diag.kernelLastError || diag.kernelStatus || "异常"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {inOk ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
          ) : (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
          )}
          <span className="truncate">
            ② 入站端口:{" "}
            {diag.inboundSkipped
              ? "跳过 (UDP/内网)"
              : inOk
                ? `${diag.inboundEndpoint} (${diag.inboundLatencyMs}ms)`
                : `${diag.inboundEndpoint || ""} ${diag.inboundError || "不通"}`}
          </span>
        </div>
        {hasOut && (
          <div className="flex items-center gap-1.5">
            {outOk ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
            ) : (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
            )}
            <span className="truncate">
              ③ 入口直测落地 ({diag.nodeName} →{" "}
              {diag.outboundEndpoint || "出站"}
              ):{" "}
              {diag.compatError
                ? diag.compatError
                : outOk
                  ? `可达 ${diag.outboundLatencyMs}ms${diag.outboundLossPct ? ` · 丢包 ${diag.outboundLossPct.toFixed(0)}%` : ""}`
                  : diag.outboundError || "不通"}
            </span>
          </div>
        )}
      </div>
      {diag.hops && diag.hops.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-content1/80 px-2.5 py-1.5 text-[11px]">
          <span className="font-semibold text-default-500">链路拓扑：</span>
          <span className="rounded bg-default-100 px-1.5 py-0.5 text-default-600">
            用户
          </span>
          {diag.hops.map((hop, idx) => (
            <span
              key={`${hop.id}-${idx}`}
              className="inline-flex items-center gap-1.5"
            >
              <ArrowRight className="h-3 w-3 text-default-400" />
              <span className="rounded border border-primary/25 bg-primary/5 px-1.5 py-0.5 font-medium text-foreground">
                {hop.nodeName ? `${hop.nodeName} · ` : ""}
                {hop.name} ({hop.protocol.toUpperCase()})
              </span>
            </span>
          ))}
        </div>
      )}
      {diag.egress && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-success/25 bg-success/5 px-2.5 py-1.5 text-[11px]">
          <span className="font-semibold text-success-700 dark:text-success">
            真实落地验证 ({diag.egress.targetName})：
          </span>
          {diag.egress.error ? (
            <span className="text-danger">{diag.egress.error}</span>
          ) : (
            <>
              {diag.egress.egressIp && (
                <span className="rounded bg-content1 px-1.5 py-0.5 font-mono text-foreground">
                  出口 IP: {diag.egress.egressIp}
                  {diag.egress.resolvedIp &&
                  diag.egress.resolvedIp !== diag.egress.egressIp
                    ? ` (${diag.egress.resolvedIp})`
                    : ""}
                </span>
              )}
              {diag.egress.region && (
                <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                  {diag.egress.region}
                </span>
              )}
              {(diag.egress.tags ?? []).map((t) => (
                <span
                  key={t}
                  className="rounded bg-success/15 px-1.5 py-0.5 font-medium text-success-700 dark:text-success"
                >
                  {t}
                </span>
              ))}
            </>
          )}
        </div>
      )}
      {diag.suggestion && (
        <div className="rounded-lg bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning-700 dark:text-warning">
          排查建议：{diag.suggestion}
        </div>
      )}
    </div>
  );
}

/**
 * 3x-ui 风格链式代理与路由工作台：
 * ① 入站（严格选择现有服务器上的节点） → ② 路由规则（全局 / 精细分流） → ③ 出站（选现有节点或手动录入全协议）
 */
export default function ChainPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ChainTab>("rules");
  const [ruleSubTab, setRuleSubTab] = useState<RuleSubTab>("list");
  const [editingExistingRoute, setEditingExistingRoute] = useState(false);
  const [loading, setLoading] = useState(true);
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [inbounds, setInbounds] = useState<InboundApiItem[]>([]);
  const [caps, setCaps] = useState<KernelCapabilitiesApiData | null>(null);
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<number>(0);

  // Outbound reachability probes (0 = master/panel server, >0 = direct from entry node)
  const [probeFromNodeId, setProbeFromNodeId] = useState<number>(0);
  const [probingAllOutbounds, setProbingAllOutbounds] = useState(false);
  const [probingOutboundIds, setProbingOutboundIds] = useState<Set<number>>(
    new Set(),
  );

  // Modals
  const [addOutboundOpen, setAddOutboundOpen] = useState(false);
  const [editExternal, setEditExternal] = useState<InboundApiItem | null>(null);
  const [shareInbound, setShareInbound] = useState<InboundApiItem | null>(null);
  const [confirmState, setConfirmState] = useState<{
    kind: "clearRoute" | "deleteOutbound";
    item: InboundApiItem;
  } | null>(null);

  // Live 3-hop diagnostic results keyed by inboundId
  const [diagMap, setDiagMap] = useState<
    Record<number, InboundChainTestResult>
  >({});
  const [testingId, setTestingId] = useState<number>(0);

  // Editor state: ① Inbound -> ② Routing Rules -> ③ Outbound
  const [selectedServerId, setSelectedServerId] = useState<number>(0);
  const [selectedInboundId, setSelectedInboundId] = useState<number>(0);
  const [routeMode, setRouteMode] = useState<RouteMode>("global");
  // "" = direct, "block" = block, or outbound inbound ID string
  const [defaultOutboundId, setDefaultOutboundId] = useState<string>("");
  const [splitRules, setSplitRules] = useState<SplitRuleForm[]>([]);
  const [outboundIpStrategy, setOutboundIpStrategy] = useState<
    "auto" | "ipv4_only" | "ipv6_only" | "prefer_ipv4" | "prefer_ipv6"
  >("auto");
  const [pickingRuleIndex, setPickingRuleIndex] = useState<number | null>(null);
  const [editorDiag, setEditorDiag] = useState<InboundChainTestResult | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [inRes, nodeRes, capRes] = await Promise.all([
        getInboundList(),
        getNodeList(),
        getKernelCapabilities(),
      ]);

      const localNodes =
        nodeRes.code === 0 && Array.isArray(nodeRes.data)
          ? nodeRes.data.filter((n) => Number(n.isRemote ?? 0) !== 1)
          : [];
      const allInbounds =
        inRes.code === 0 && Array.isArray(inRes.data) ? inRes.data : [];

      setNodes(localNodes);
      setInbounds(allInbounds);
      if (capRes.code === 0 && capRes.data) setCaps(capRes.data);

      setSelectedServerId((prev) => {
        if (prev && localNodes.some((n) => n.id === prev)) return prev;

        return localNodes[0]?.id ?? 0;
      });
    } catch {
      toast.error("加载链式路由数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const inboundById = useMemo(() => {
    const m = new Map<number, InboundApiItem>();

    for (const i of inbounds) m.set(i.id, i);

    return m;
  }, [inbounds]);

  // Self-hosted server inbounds eligible for routing (Xray / sing-box)
  const serverInbounds = useMemo(
    () =>
      inbounds.filter(
        (i) =>
          !i.external &&
          i.nodeId === selectedServerId &&
          i.kernelType !== "snell",
      ),
    [inbounds, selectedServerId],
  );

  const selectedInbound = inboundById.get(selectedInboundId) ?? null;

  // All available outbound targets (other server inbounds + manually added/imported outbounds;
  // excludes bulk remote subscription source nodes so airport subs don't flood chain outbounds)
  const outboundTargets = useMemo(
    () => inbounds.filter((i) => i.id !== selectedInboundId && !i.sourceId),
    [inbounds, selectedInboundId],
  );
  const externalOutbounds = useMemo(
    () => inbounds.filter((i) => i.external && !i.sourceId),
    [inbounds],
  );
  const serverOutbounds = useMemo(
    () => outboundTargets.filter((i) => !i.external),
    [outboundTargets],
  );

  // All configured routing chains (inbounds with outboundId > 0 OR splitRules OR defaultBlock)
  const routedInbounds = useMemo(
    () =>
      inbounds.filter(
        (i) =>
          !i.external &&
          (i.outboundId > 0 ||
            (i.splitRules && i.splitRules.length > 0) ||
            i.defaultBlock),
      ),
    [inbounds],
  );

  const filteredRouted = useMemo(() => {
    const q = search.trim().toLowerCase();

    if (!q) return routedInbounds;

    return routedInbounds.filter((item) => {
      const target = inboundById.get(item.outboundId);

      return `${item.name} ${item.nodeName} ${target?.name ?? ""} ${item.outboundName ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [routedInbounds, search, inboundById]);

  const filteredOutbounds = useMemo(() => {
    const q = search.trim().toLowerCase();

    if (!q) return externalOutbounds;

    return externalOutbounds.filter((item) =>
      `${item.name} ${item.protocol} ${item.listen}:${item.port}`
        .toLowerCase()
        .includes(q),
    );
  }, [externalOutbounds, search]);

  const loadInboundIntoEditor = (item: InboundApiItem, isEdit = true) => {
    setSelectedServerId(item.nodeId);
    setSelectedInboundId(item.id);
    const hasSplit = Boolean(item.splitRules && item.splitRules.length > 0);

    setRouteMode(hasSplit || item.defaultBlock ? "split" : "global");
    setDefaultOutboundId(
      item.defaultBlock
        ? "block"
        : item.outboundId > 0
          ? String(item.outboundId)
          : "",
    );
    setSplitRules(splitFormFromItem(item));
    setOutboundIpStrategy(
      (item.outboundIpStrategy as typeof outboundIpStrategy) || "auto",
    );
    setEditorDiag(null);
    setEditingExistingRoute(isEdit);
    setTab("rules");
    setRuleSubTab("edit");
  };

  const openNewRoute = () => {
    const firstEligible =
      inbounds.find(
        (i) => !i.external && i.kernelType !== "snell" && i.outboundId === 0,
      ) ?? inbounds.find((i) => !i.external && i.kernelType !== "snell");

    if (firstEligible) {
      loadInboundIntoEditor(firstEligible, false);
      // Pre-select first external outbound if available for convenience
      if (firstEligible.outboundId === 0 && externalOutbounds.length > 0) {
        setDefaultOutboundId(String(externalOutbounds[0].id));
      }
    } else {
      setSelectedInboundId(0);
      setRouteMode("global");
      setDefaultOutboundId("");
      setSplitRules([]);
      setOutboundIpStrategy("auto");
      setEditorDiag(null);
      setEditingExistingRoute(false);
      setTab("rules");
      setRuleSubTab("edit");
    }
  };

  // Keep selectedInbound synced when switching server dropdown in editor
  const handleServerChange = (nodeId: number) => {
    setSelectedServerId(nodeId);
    setEditorDiag(null);
    const first = inbounds.find(
      (i) => !i.external && i.nodeId === nodeId && i.kernelType !== "snell",
    );

    if (first) {
      setSelectedInboundId(first.id);
      const hasSplit = Boolean(first.splitRules && first.splitRules.length > 0);

      setRouteMode(hasSplit || first.defaultBlock ? "split" : "global");
      setDefaultOutboundId(
        first.defaultBlock
          ? "block"
          : first.outboundId > 0
            ? String(first.outboundId)
            : externalOutbounds[0]
              ? String(externalOutbounds[0].id)
              : "",
      );
      setSplitRules(splitFormFromItem(first));
      setOutboundIpStrategy(
        (first.outboundIpStrategy as typeof outboundIpStrategy) || "auto",
      );
    } else {
      setSelectedInboundId(0);
    }
  };

  const handleInboundChange = (id: number) => {
    const item = inboundById.get(id);

    if (!item) {
      setSelectedInboundId(0);

      return;
    }
    const alreadyRouted =
      item.outboundId > 0 ||
      Boolean(item.splitRules && item.splitRules.length > 0) ||
      item.defaultBlock;

    loadInboundIntoEditor(item, alreadyRouted);
  };

  const probeSourceLabel = useMemo(() => {
    if (!probeFromNodeId) return "主控机";
    const n = nodes.find((x) => x.id === probeFromNodeId);

    return n ? `入口机「${n.name}」` : "所选入口机";
  }, [nodes, probeFromNodeId]);

  const probeSingleOutbound = async (id: number) => {
    setProbingOutboundIds((prev) => new Set(prev).add(id));
    try {
      const res = await probeInbounds([id], probeFromNodeId || undefined);
      const probe = res.code === 0 ? res.data?.[String(id)] : undefined;

      if (!probe) {
        toast.error(res.msg || "延迟测试失败");

        return;
      }
      setInbounds((prev) =>
        prev.map((i) => (i.id === id ? { ...i, probe } : i)),
      );
      if (probe.skipped) {
        toast("该出站为 UDP 协议，跳过 TCP 连通测试", { icon: "ℹ️" });
      } else if (probe.ok) {
        toast.success(
          `${probeSourceLabel}直测出站可达 · ${probe.latencyMs} ms`,
        );
      } else {
        toast.error(
          `${probeSourceLabel}直测不可达：${probe.error || "连接超时"}`,
        );
      }
    } finally {
      setProbingOutboundIds((prev) => {
        const next = new Set(prev);

        next.delete(id);

        return next;
      });
    }
  };

  const probeAllOutbounds = async () => {
    const ids = externalOutbounds.map((i) => i.id);

    if (ids.length === 0) return;
    setProbingAllOutbounds(true);
    try {
      const res = await probeInbounds(ids, probeFromNodeId || undefined);

      if (res.code !== 0 || !res.data) {
        toast.error(res.msg || "批量测试失败");

        return;
      }
      const data = res.data;

      setInbounds((prev) =>
        prev.map((i) =>
          data[String(i.id)] ? { ...i, probe: data[String(i.id)] } : i,
        ),
      );
      const tested = Object.values(data).filter((p) => !p.skipped);
      const okCount = tested.filter((p) => p.ok).length;

      if (tested.length === 0) {
        toast("所选出站均为 UDP 协议，跳过 TCP 测试", { icon: "ℹ️" });
      } else if (okCount === tested.length) {
        toast.success(`全部 ${okCount} 个出站从${probeSourceLabel}连通正常`);
      } else {
        toast(
          `${probeSourceLabel}直测：${okCount} 个可达，${tested.length - okCount} 个不通`,
          {
            icon: "⚠️",
          },
        );
      }
    } finally {
      setProbingAllOutbounds(false);
    }
  };

  const runDiagnostic = async (
    inboundId: number,
    outboundId?: number,
    forEditor = false,
    verifyEgress = false,
  ) => {
    if (!inboundId) {
      toast.error("请先选择一个入站节点");

      return;
    }
    setTestingId(inboundId);
    try {
      const res = await testInboundChain({
        inboundId,
        outboundId,
        verifyEgress,
      });

      if (res.code === 0 && res.data) {
        if (forEditor) {
          setEditorDiag(res.data);
        } else {
          setDiagMap((prev) => ({ ...prev, [inboundId]: res.data! }));
        }
        const ok =
          res.data.kernelStatus === "running" &&
          !res.data.kernelLastError &&
          res.data.inboundReachable &&
          (!res.data.outboundId ||
            (res.data.outboundReachable && !res.data.compatError));

        if (ok) {
          toast.success("链路诊断全部通过！");
        } else {
          toast.error("检测到链路异常，请查看下方逐跳诊断详情");
        }
      } else {
        toast.error(res.msg || "链路测试失败");
      }
    } finally {
      setTestingId(0);
    }
  };

  const hasExistingRoute = (item: InboundApiItem | null | undefined) =>
    Boolean(
      item &&
        (item.outboundId > 0 ||
          (item.splitRules && item.splitRules.length > 0) ||
          item.defaultBlock),
    );

  const selectedInboundAlreadyRouted =
    !editingExistingRoute && hasExistingRoute(selectedInbound);

  const existingRouteLabel = (item: InboundApiItem) => {
    if (item.splitRules && item.splitRules.length > 0) {
      return `${item.splitRules.length} 条分流规则`;
    }
    if (item.defaultBlock) return "默认阻断";
    const t = inboundById.get(item.outboundId);

    return `→ ${t?.name || item.outboundName || `出站#${item.outboundId}`}`;
  };

  const commitSaveRoute = async () => {
    if (!selectedInbound) return;
    const isGlobal = routeMode === "global";
    const defaultBlock = !isGlobal && defaultOutboundId === "block";
    const numericOutboundId =
      defaultBlock || !defaultOutboundId ? 0 : Number(defaultOutboundId);

    setSaving(true);
    try {
      const res = await updateInboundSplit({
        id: selectedInbound.id,
        outboundId: numericOutboundId,
        splitRules: isGlobal ? [] : (splitPayload(splitRules) ?? []),
        defaultBlock,
        outboundIpStrategy,
      });

      if (res.code !== 0) {
        toast.error(res.msg || "保存路由规则失败");

        return;
      }
      if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️", duration: 6000 });
      } else {
        toast.success(
          `已将路由规则下发到 ${selectedInbound.nodeName} 的 ${selectedInbound.kernelType.toUpperCase()} 内核！`,
        );
      }
      setOverwriteConfirmOpen(false);
      await load();
      setTab("rules");
      setRuleSubTab("list");
      // Immediately run 3-hop diagnostic so user sees live reachability right away!
      void runDiagnostic(
        selectedInbound.id,
        numericOutboundId || undefined,
        false,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRoute = async () => {
    if (!selectedInbound) {
      toast.error("请先在「① 入站」选择一台服务器上的现有节点");

      return;
    }
    const isGlobal = routeMode === "global";
    const defaultBlock = !isGlobal && defaultOutboundId === "block";
    const numericOutboundId =
      defaultBlock || !defaultOutboundId ? 0 : Number(defaultOutboundId);

    if (isGlobal && numericOutboundId === 0) {
      toast.error("全局路由模式下请在「③ 出站」选择一个目标出站节点");

      return;
    }
    if (!isGlobal) {
      if (splitRules.some((r) => r.action === "proxy" && !r.outboundId)) {
        toast.error("请为每条「走指定出站」的分流规则选择目标出站节点");

        return;
      }
      if (defaultBlock && !splitRules.some((r) => r.action !== "block")) {
        toast.error("默认去向为阻断时，至少需要一条放行或走节点的分流规则");

        return;
      }
      if (splitRules.length === 0 && numericOutboundId === 0 && !defaultBlock) {
        toast.error("请至少添加一条分流规则，或为默认去向选择一个出站节点");

        return;
      }
    }

    if (selectedInboundAlreadyRouted) {
      setOverwriteConfirmOpen(true);

      return;
    }

    await commitSaveRoute();
  };

  const handleClearRoute = (item: InboundApiItem) => {
    setConfirmState({ kind: "clearRoute", item });
  };

  const executeConfirm = async () => {
    if (!confirmState) return;
    const { kind, item } = confirmState;

    setBusyId(item.id);
    try {
      if (kind === "clearRoute") {
        const res = await updateInboundSplit({
          id: item.id,
          outboundId: 0,
          splitRules: [],
          defaultBlock: false,
        });

        if (res.code === 0) {
          toast.success(`已恢复「${item.name}」为直连出网`);
          setConfirmState(null);
          await load();
        } else {
          toast.error(res.msg || "操作失败");
        }
      } else {
        const res = await deleteInbound(item.id);

        if (res.code === 0) {
          toast.success(`已删除出站「${item.name}」`);
          setConfirmState(null);
          await load();
        } else {
          toast.error(res.msg || "删除失败");
        }
      }
    } finally {
      setBusyId(0);
    }
  };

  const copySingleNodeLink = async (item: InboundApiItem) => {
    setBusyId(item.id);
    try {
      const res = await getInboundShare(item.id);

      if (res.code === 0 && Array.isArray(res.data) && res.data.length > 0) {
        const direct = res.data.find((e) => e.kind === "direct") ?? res.data[0];
        const link = direct.uri || direct.surge || direct.conf;

        if (link) {
          await copyText(
            link,
            `已复制节点链接「${item.name}」，粘入 v2rayN / 小火箭 / Clash 即用！`,
          );

          return;
        }
      }
      toast.error(res.msg || "获取节点链接失败");
    } finally {
      setBusyId(0);
    }
  };

  const handleDeleteOutbound = (item: InboundApiItem) => {
    setConfirmState({ kind: "deleteOutbound", item });
  };

  const categories: SplitCategory[] = caps?.splitCategories ?? [];

  const summarizeSplitRule = (r: {
    categories?: string[];
    domains?: string[];
    ips?: string[];
    action: string;
    outboundId?: number;
  }) => {
    const parts: string[] = [];

    for (const key of r.categories ?? []) {
      parts.push(categories.find((c) => c.key === key)?.label ?? key);
    }
    if (r.domains?.length) parts.push(`${r.domains.length} 个域名`);
    if (r.ips?.length) parts.push(`${r.ips.length} 个 IP`);
    const target =
      r.action === "direct"
        ? "直连"
        : r.action === "block"
          ? "阻断"
          : (inboundById.get(r.outboundId ?? 0)?.name ??
            `出站#${r.outboundId}`);

    return `${parts.join(" / ") || "条件"} → ${target}`;
  };

  if (loading) return <PageLoadingState message="正在加载链式路由..." />;

  const tabs: Array<{ key: ChainTab; label: string }> = [
    { key: "rules", label: `路由规则 (${routedInbounds.length})` },
    { key: "outbounds", label: `出站管理 (${externalOutbounds.length})` },
  ];

  const ruleSubTabs: Array<{ key: RuleSubTab; label: string }> = [
    { key: "list", label: `路由规则列表 (${routedInbounds.length})` },
    {
      key: "edit",
      label: editingExistingRoute ? "编辑路由规则" : "新增路由规则",
    },
  ];

  const renderOutboundBadge = (target?: InboundApiItem) => {
    if (!target) return null;
    if (target.external) {
      return (
        <span className="inline-flex items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-800 dark:text-warning">
          <Download className="h-2.5 w-2.5" />
          外部出站
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
        <Server className="h-2.5 w-2.5" />
        服务器 · {target.nodeName}
      </span>
    );
  };

  return (
    <AnimatedPage className="space-y-3.5 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="同 3x-ui 服务端链式架构：选择现有服务器「入站」→ 通过「路由规则（全局或按 AI/流媒体/域名分流）」→ 指向「出站（本面板节点或手动录入的全协议家宽）」，保持单节点链接全客户端通用"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <div className="-mb-3 mr-1">
              <PageTabs tabs={tabs} value={tab} onChange={setTab} />
            </div>
            <Button size="sm" variant="flat" onPress={() => navigate("/relay")}>
              需要专线 / IX 端口转发？去中转转发 →
            </Button>
          </div>
        }
        title="链式代理"
      />

      {/* TAB 1: ROUTING RULES (2nd-level tabs: 路由规则列表 | 新增/编辑路由规则) */}
      {tab === "rules" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-content1 px-3.5 py-2 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <PageTabs
              tabs={ruleSubTabs}
              value={ruleSubTab}
              onChange={(next) => {
                if (next === "edit" && ruleSubTab !== "edit") {
                  openNewRoute();
                } else {
                  setRuleSubTab(next);
                }
              }}
            />
            <span className="text-[11px] text-default-500">
              入站（服务器节点）→ 路由规则（全局 / 分流）→ 出站（落地代理）
            </span>
          </div>

          {ruleSubTab === "list" && (
            <div className="space-y-3">
              <PageToolbar
                placeholder="搜索入站名称、服务器或出站目标..."
                search={search}
                onSearch={setSearch}
              >
                <Button
                  color="primary"
                  size="sm"
                  startContent={<Plus className="h-3.5 w-3.5" />}
                  onPress={openNewRoute}
                >
                  新增路由规则
                </Button>
                <Button
                  size="sm"
                  startContent={<Download className="h-3.5 w-3.5" />}
                  variant="bordered"
                  onPress={() => setAddOutboundOpen(true)}
                >
                  新增出站节点
                </Button>
              </PageToolbar>

              {filteredRouted.length === 0 ? (
                <div className="space-y-3">
                  <EmptyHint text="还没有配置任何入站→出站路由规则。点击「新建路由规则」，选择现有服务器的入站节点并绑定出站（家宽 SS/SOCKS5/HTTP/VLESS 等）。" />
                  <div className="flex justify-center gap-2">
                    <Button
                      color="primary"
                      size="sm"
                      startContent={<Route className="h-3.5 w-3.5" />}
                      onPress={openNewRoute}
                    >
                      配置第一条链式路由
                    </Button>
                    <Button
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() => setAddOutboundOpen(true)}
                    >
                      先录入外部出站
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {filteredRouted.map((item) => {
                    const defaultTarget = inboundById.get(item.outboundId);
                    const diag = diagMap[item.id];
                    const hasSplit = Boolean(
                      item.splitRules && item.splitRules.length > 0,
                    );

                    return (
                      <div
                        key={item.id}
                        className="space-y-2.5 rounded-xl border border-border bg-content1 p-3.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/40"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <GitBranch className="h-4 w-4 shrink-0 text-primary" />
                            <span className="truncate text-sm font-semibold text-foreground">
                              {item.name}
                            </span>
                            <StatusPill
                              label={
                                item.kernelStatus === "running"
                                  ? "运行中"
                                  : item.kernelStatus || "异常"
                              }
                              status={
                                item.kernelStatus === "running" ? "ok" : "bad"
                              }
                            />
                            <Chip color="primary" size="sm" variant="flat">
                              {hasSplit ? "精细分流路由" : "全局出站路由"}
                            </Chip>
                            <span className="rounded bg-default-100 px-1.5 py-0.5 font-mono text-[10px] text-default-600">
                              {item.nodeName} · {item.kernelType.toUpperCase()}{" "}
                              · {shortProtoLabel(item)} :
                              {item.reuse443 ? 443 : item.port}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              color="secondary"
                              isLoading={testingId === item.id}
                              size="sm"
                              startContent={
                                <Activity className="h-3.5 w-3.5" />
                              }
                              variant="flat"
                              onPress={() =>
                                void runDiagnostic(
                                  item.id,
                                  item.outboundId || undefined,
                                  false,
                                  false,
                                )
                              }
                            >
                              测试链路
                            </Button>
                            <Button
                              color="success"
                              isLoading={testingId === item.id}
                              size="sm"
                              startContent={
                                <ShieldCheck className="h-3.5 w-3.5" />
                              }
                              title="验证最终落地真实出口 IP 与 AI/流媒体解锁状态"
                              variant="flat"
                              onPress={() =>
                                void runDiagnostic(
                                  item.id,
                                  item.outboundId || undefined,
                                  false,
                                  true,
                                )
                              }
                            >
                              验落地
                            </Button>
                            <Button
                              color="primary"
                              isLoading={busyId === item.id}
                              size="sm"
                              startContent={<Copy className="h-3.5 w-3.5" />}
                              variant="flat"
                              onPress={() => void copySingleNodeLink(item)}
                            >
                              复制节点
                            </Button>
                            <RowActionButton
                              onPress={() => setShareInbound(item)}
                            >
                              <span className="inline-flex items-center gap-1">
                                <QrCode className="h-3 w-3" />
                                二维码
                              </span>
                            </RowActionButton>
                            <RowActionButton
                              onPress={() => loadInboundIntoEditor(item)}
                            >
                              <span className="inline-flex items-center gap-1">
                                <Pencil className="h-3 w-3" />
                                编辑规则
                              </span>
                            </RowActionButton>
                            <RowActionButton
                              onPress={() => void handleClearRoute(item)}
                            >
                              <span className="inline-flex items-center gap-1 text-danger">
                                <Link2Off className="h-3 w-3" />
                                清空恢复直连
                              </span>
                            </RowActionButton>
                          </div>
                        </div>

                        {/* Visual 3-stage pipeline: ① 入站 -> ② 路由规则 -> ③ 出站 */}
                        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-subtle/60 px-3 py-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-content1 px-2 py-0.5 text-[11px]">
                            <span className="font-semibold text-primary">
                              入站
                            </span>
                            <span className="font-medium text-foreground">
                              {item.name}
                            </span>
                            <span className="font-mono text-[10px] text-default-400">
                              :{item.reuse443 ? 443 : item.port}
                            </span>
                          </span>

                          <ArrowRight className="h-3.5 w-3.5 text-default-400" />

                          <div className="flex flex-wrap items-center gap-1.5">
                            {hasSplit ? (
                              <>
                                {(item.splitRules ?? []).map((r, idx) => (
                                  <span
                                    key={idx}
                                    className="rounded-md border border-secondary/30 bg-secondary/10 px-2 py-0.5 text-[11px] font-medium text-secondary-700 dark:text-secondary"
                                  >
                                    规则{idx + 1}: {summarizeSplitRule(r)}
                                  </span>
                                ))}
                                <span className="rounded-md border border-divider bg-content1 px-2 py-0.5 text-[11px] text-default-600">
                                  其余默认 →{" "}
                                  {item.defaultBlock
                                    ? "阻断"
                                    : defaultTarget
                                      ? defaultTarget.name
                                      : "直连"}
                                </span>
                              </>
                            ) : (
                              <span className="rounded-md border border-secondary/30 bg-secondary/10 px-2 py-0.5 text-[11px] font-medium text-secondary-700 dark:text-secondary">
                                全部流量 (全局路由)
                              </span>
                            )}
                          </div>

                          {!hasSplit && (
                            <>
                              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-success/30 bg-content1 px-2 py-0.5 text-[11px]">
                                <span className="font-semibold text-success-700 dark:text-success">
                                  出站
                                </span>
                                <span className="font-medium text-foreground">
                                  {defaultTarget?.name ||
                                    item.outboundName ||
                                    (item.outboundMissing
                                      ? "出站已删除"
                                      : "直连")}
                                </span>
                                {renderOutboundBadge(defaultTarget)}
                                {defaultTarget && (
                                  <span className="font-mono text-[10px] text-default-400">
                                    {shortProtoLabel(defaultTarget)} ·{" "}
                                    {defaultTarget.listen}:
                                    {defaultTarget.reuse443
                                      ? 443
                                      : defaultTarget.port}
                                  </span>
                                )}
                              </span>
                            </>
                          )}
                        </div>

                        {diag && <ChainDiagBanner diag={diag} />}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 2: 3-STAGE 3X-UI ROUTING EDITOR (① 入站 -> ② 路由规则 -> ③ 出站) */}
          {ruleSubTab === "edit" && (
            <div className="space-y-4">
              {/* 3-Stage Stepper Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-content1 px-4 py-2.5 text-xs shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <Chip color="primary" size="sm" variant="flat">
                    ① 入站（现有服务器节点）
                  </Chip>
                  <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                  <Chip color="secondary" size="sm" variant="flat">
                    ② 路由规则（全局 / 分流）
                  </Chip>
                  <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                  <Chip color="success" size="sm" variant="flat">
                    ③ 出站（选节点或手动录入）
                  </Chip>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    color="secondary"
                    isDisabled={!selectedInbound}
                    isLoading={testingId === selectedInboundId}
                    size="sm"
                    startContent={<Activity className="h-3.5 w-3.5" />}
                    variant="flat"
                    onPress={() =>
                      void runDiagnostic(
                        selectedInboundId,
                        defaultOutboundId && defaultOutboundId !== "block"
                          ? Number(defaultOutboundId)
                          : undefined,
                        true,
                      )
                    }
                  >
                    测试链路连通性
                  </Button>
                  <Button
                    color="primary"
                    isDisabled={!selectedInbound}
                    isLoading={saving}
                    size="sm"
                    startContent={<CheckCircle2 className="h-3.5 w-3.5" />}
                    onPress={handleSaveRoute}
                  >
                    保存并下发到内核
                  </Button>
                </div>
              </div>

              {editorDiag && <ChainDiagBanner diag={editorDiag} />}

              {/* Stage 1 & Stage 3 side-by-side + Stage 2 Routing Rules */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* ① 入站（只能选择现有服务器的节点） */}
                <div className="space-y-3 rounded-xl border border-primary/25 bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-primary">
                      <ShieldCheck className="h-4 w-4" />
                      <span>① 选择入站（现有服务器节点）</span>
                    </div>
                    {selectedInbound && (
                      <Chip size="sm" variant="flat">
                        {selectedInbound.kernelType.toUpperCase()}
                      </Chip>
                    )}
                  </div>
                  <p className="text-xs text-default-500">
                    与 3x-ui
                    一致：直接选用你服务器上已建好的现有入站节点，不新建随机端口，避免防火墙拦截。
                  </p>

                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="chain-in-server"
                      >
                        选择服务器
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-background px-2.5 text-xs text-foreground"
                        id="chain-in-server"
                        value={selectedServerId}
                        onChange={(e) =>
                          handleServerChange(Number(e.target.value))
                        }
                      >
                        {nodes.length === 0 && (
                          <option value={0}>暂无服务器</option>
                        )}
                        {nodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name} ({String(n.serverIpV4 || n.serverIp || "")}
                            ){n.status === 1 ? " · 在线" : " · 离线"}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="chain-in-node"
                      >
                        选择该服务器上的现有入站节点
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-background px-2.5 text-xs text-foreground"
                        id="chain-in-node"
                        value={selectedInboundId}
                        onChange={(e) =>
                          handleInboundChange(Number(e.target.value))
                        }
                      >
                        {serverInbounds.length === 0 && (
                          <option value={0}>
                            该服务器暂无可用入站（请先在「节点」页搭建入站）
                          </option>
                        )}
                        {serverInbounds.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} — {shortProtoLabel(item)} :
                            {item.reuse443 ? 443 : item.port}
                            {hasExistingRoute(item)
                              ? `（已配路由 ${existingRouteLabel(item)}）`
                              : ""}
                          </option>
                        ))}
                      </select>
                    </div>

                    {selectedInboundAlreadyRouted && selectedInbound && (
                      <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning-800 dark:text-warning-300">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">
                            注意：「{selectedInbound.name}」已有路由（
                            {existingRouteLabel(selectedInbound)}）
                          </span>
                          <Button
                            color="warning"
                            size="sm"
                            variant="flat"
                            onPress={() => navigate("/inbound")}
                          >
                            去「节点」页新建入站 →
                          </Button>
                        </div>
                        <p className="leading-relaxed">
                          同一个入站同一时间只能绑定 1 个全局出站；直接保存会
                          <strong>替换</strong>
                          现有规则（不会产生第二条）。如需同时保留多条独立链式节点，请先在「节点」页为该服务器再建一个新入站；如需同入站多出站，请在下方切为「按域名
                          / IP 精细分流」。
                        </p>
                      </div>
                    )}

                    {selectedInbound && (
                      <div className="rounded-lg bg-surface-subtle/70 px-3 py-2 text-xs text-default-600">
                        当前入站：
                        <strong className="text-foreground">
                          {selectedInbound.name}
                        </strong>{" "}
                        · 监听{" "}
                        <span className="font-mono">
                          {selectedInbound.reuse443
                            ? "公网 :443 (Nginx SNI 复用)"
                            : `${selectedInbound.listen}:${selectedInbound.port}`}
                        </span>{" "}
                        · 内核状态：
                        <strong
                          className={
                            selectedInbound.kernelStatus === "running"
                              ? "text-success"
                              : "text-danger"
                          }
                        >
                          {selectedInbound.kernelStatus === "running"
                            ? "运行中"
                            : selectedInbound.kernelStatus}
                        </strong>
                      </div>
                    )}
                  </div>
                </div>

                {/* ③ 选择或录入出站 */}
                <div className="space-y-3 rounded-xl border border-success/30 bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-success-700 dark:text-success">
                      <Download className="h-4 w-4" />
                      <span>③ 选择或录入出站（目标出口）</span>
                    </div>
                    <Button
                      color="success"
                      size="sm"
                      startContent={<Plus className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() => setAddOutboundOpen(true)}
                    >
                      手动录入 / 导入出站
                    </Button>
                  </div>
                  <p className="text-xs text-default-500">
                    可选择本面板其他服务器上的节点，或点击右上角手动录入 SOCKS5
                    / SS / HTTP / VLESS / Trojan / Hysteria2 等外部家宽节点。
                  </p>

                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="chain-out-select"
                      >
                        {routeMode === "global"
                          ? "目标出站节点（全部流量走这里）"
                          : "未命中分流规则时的默认出站"}
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-background px-2.5 text-xs text-foreground"
                        id="chain-out-select"
                        value={defaultOutboundId}
                        onChange={(e) => {
                          setDefaultOutboundId(e.target.value);
                          setEditorDiag(null);
                        }}
                      >
                        {routeMode === "split" ? (
                          <>
                            <option value="">
                              直连（由前置服务器本机出网）
                            </option>
                            <option value="block">
                              阻断（仅放行下方分流规则命中的流量）
                            </option>
                          </>
                        ) : (
                          <option value="">-- 请选择目标出站节点 --</option>
                        )}
                        {externalOutbounds.length > 0 && (
                          <optgroup label="外部录入 / 导入出站（家宽 / 第三方）">
                            {externalOutbounds.map((item) => (
                              <option key={item.id} value={String(item.id)}>
                                {item.name} — {shortProtoLabel(item)} ·{" "}
                                {item.listen}:{item.port}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {serverOutbounds.length > 0 && (
                          <optgroup label="本面板其他服务器节点">
                            {serverOutbounds.map((item) => (
                              <option key={item.id} value={String(item.id)}>
                                [{item.nodeName}] {item.name} —{" "}
                                {shortProtoLabel(item)} :
                                {item.reuse443 ? 443 : item.port}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>

                    {selectedInbound && (
                      <OutboundIPSelect
                        kernelType={selectedInbound.kernelType}
                        value={outboundIpStrategy}
                        onChange={(v) =>
                          setOutboundIpStrategy(v as typeof outboundIpStrategy)
                        }
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* ② 路由规则（连接入站和出站的核心面板） */}
              <div className="space-y-3 rounded-xl border border-secondary/30 bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-secondary-700 dark:text-secondary">
                      <Route className="h-4 w-4" />
                      <span>② 路由规则（连接入站与出站）</span>
                    </div>
                    <p className="mt-0.5 text-xs text-default-500">
                      决定来自「① 入站」的流量如何匹配到「③
                      出站」：可一键全局转发，也可像 3x-ui 一样按
                      AI/流媒体/自定义域名精细分流
                    </p>
                  </div>
                  <Segmented
                    options={[
                      ["global", "全局走所选出站"],
                      ["split", "按规则分流（3x-ui 模式）"],
                    ]}
                    value={routeMode}
                    onChange={(v) => setRouteMode(v as RouteMode)}
                  />
                </div>

                {routeMode === "global" ? (
                  <div className="rounded-lg border border-dashed border-divider bg-surface-subtle/50 px-4 py-3 text-xs text-default-600">
                    <strong>当前策略（全局链式）</strong>：所有进入{" "}
                    <strong className="text-foreground">
                      {selectedInbound?.name || "所选入站"}
                    </strong>{" "}
                    的流量，将 100% 由{" "}
                    <strong className="text-foreground">
                      {selectedInbound?.nodeName || "前置服务器"}
                    </strong>{" "}
                    的内核直接路由至{" "}
                    <strong className="text-success-700 dark:text-success">
                      {defaultOutboundId && defaultOutboundId !== "block"
                        ? inboundById.get(Number(defaultOutboundId))?.name ||
                          "目标出站"
                        : "（请在右侧选择出站）"}
                    </strong>{" "}
                    出网。
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-default-500">
                      <span>
                        按从上到下顺序匹配，先命中先生效；未命中的流量走右侧设置的「默认出站」（如直连）
                      </span>
                    </div>
                    <SplitRulesEditor
                      categories={categories}
                      rules={splitRules}
                      targets={outboundTargets}
                      onChange={setSplitRules}
                      onChooseTarget={(idx) => setPickingRuleIndex(idx)}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: OUTBOUND MANAGEMENT (3x-ui Outbounds) */}
      {tab === "outbounds" && (
        <div className="space-y-3">
          <PageToolbar
            placeholder="搜索出站名称、协议或地址..."
            search={search}
            onSearch={setSearch}
          >
            <select
              aria-label="选择出站测速发起服务器"
              className="h-8 rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground outline-none focus:border-primary"
              title="切换测速来源：选择前置入口机可直接测量 入口机 → 落地机 真实延迟"
              value={String(probeFromNodeId)}
              onChange={(e) => setProbeFromNodeId(Number(e.target.value) || 0)}
            >
              <option value="0">测速视角：主控机（参考）</option>
              {nodes
                .filter((n) => n.isRemote !== 1 && n.status === 1)
                .map((n) => (
                  <option key={n.id} value={String(n.id)}>
                    前置直测：{n.name}
                  </option>
                ))}
            </select>
            <Button
              color="secondary"
              isDisabled={externalOutbounds.length === 0}
              isLoading={probingAllOutbounds}
              size="sm"
              startContent={<RefreshCw className="h-3.5 w-3.5" />}
              variant="flat"
              onPress={() => void probeAllOutbounds()}
            >
              {probingAllOutbounds
                ? "探测中..."
                : probeFromNodeId
                  ? "入口机直测全部"
                  : "一键测出站"}
            </Button>
            <Button
              color="primary"
              size="sm"
              startContent={<Plus className="h-3.5 w-3.5" />}
              onPress={() => setAddOutboundOpen(true)}
            >
              手动录入 / 导入出站
            </Button>
          </PageToolbar>

          {filteredOutbounds.length === 0 ? (
            <EmptyHint text="还没有外部出站节点。点击右上角「手动录入 / 导入出站」，支持 Shadowsocks / SOCKS5 / HTTP / VLESS / VMess / Trojan / Hysteria2 等全协议。" />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
              <div className="divide-y divide-divider">
                {filteredOutbounds.map((item) => {
                  const usedBy = routedInbounds.filter(
                    (r) =>
                      r.outboundId === item.id ||
                      (r.splitRules ?? []).some(
                        (sr) => sr.outboundId === item.id,
                      ),
                  );
                  const details = outboundDetailItems(item);
                  const probe = item.probe;
                  const isProbing = probingOutboundIds.has(item.id);

                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 text-xs hover:bg-surface-subtle lg:flex-nowrap"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 lg:flex-nowrap">
                        <span className="shrink-0 text-sm font-semibold text-foreground">
                          {item.name}
                        </span>
                        <Chip
                          className="shrink-0"
                          color="warning"
                          size="sm"
                          variant="flat"
                        >
                          {shortProtoLabel(item)}
                        </Chip>
                        <span className="shrink-0 font-mono text-default-600">
                          {item.listen}:{item.port}
                        </span>

                        {/* 协议核心详情参数（单行紧凑胶囊） */}
                        {details.map((d, idx) => (
                          <span
                            key={`${d.label}-${idx}`}
                            className="inline-flex max-w-[190px] shrink-0 items-center gap-1 truncate rounded border border-divider bg-surface-subtle/70 px-1.5 py-0.5 text-[11px]"
                            title={`${d.label}: ${d.value}`}
                          >
                            <span className="text-default-400">{d.label}:</span>
                            <span className="truncate font-mono text-foreground">
                              {d.value}
                            </span>
                          </span>
                        ))}

                        {usedBy.length > 0 ? (
                          <span
                            className="shrink-0 truncate rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary"
                            title={`已被 ${usedBy.map((u) => u.name).join("、")} 引用`}
                          >
                            已引用 · {usedBy.map((u) => u.name).join("、")}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-full bg-default-100 px-2 py-0.5 text-[10px] text-default-500">
                            未引用
                          </span>
                        )}
                      </div>

                      {/* 主控端延迟 / 连通测试结果 */}
                      <div className="flex shrink-0 items-center gap-2">
                        {probe ? (
                          probe.skipped ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-default-100 px-2.5 py-1 text-[11px] text-default-500"
                              title="UDP 协议跳过主控 TCP 探测"
                            >
                              UDP 跳过
                            </span>
                          ) : probe.ok ? (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium ${
                                (probe.latencyMs ?? 0) < 150
                                  ? "bg-success/15 text-success-700 dark:text-success"
                                  : "bg-warning/15 text-warning-700 dark:text-warning"
                              }`}
                              title="主控服务器直连该出站端口的 TCP 延迟"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              主控 {probe.latencyMs} ms
                            </span>
                          ) : (
                            <span
                              className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-full bg-danger/15 px-2.5 py-1 text-[11px] font-medium text-danger"
                              title={probe.error || "主控连接该出站超时或被拒"}
                            >
                              <XCircle className="h-3 w-3 shrink-0" />
                              <span className="truncate">
                                不通{probe.error ? ` · ${probe.error}` : ""}
                              </span>
                            </span>
                          )
                        ) : (
                          <span className="text-[11px] text-default-400">
                            未测延迟
                          </span>
                        )}

                        <RowActionButton
                          onPress={() => void probeSingleOutbound(item.id)}
                        >
                          <span className="inline-flex items-center gap-1 text-secondary-700 dark:text-secondary">
                            {isProbing ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Activity className="h-3 w-3" />
                            )}
                            {isProbing ? "测速中" : "测延迟"}
                          </span>
                        </RowActionButton>
                        <RowActionButton onPress={() => setEditExternal(item)}>
                          <span className="inline-flex items-center gap-1">
                            <Pencil className="h-3 w-3" />
                            编辑参数
                          </span>
                        </RowActionButton>
                        <RowActionButton
                          onPress={() => void handleDeleteOutbound(item)}
                        >
                          <span className="inline-flex items-center gap-1 text-danger">
                            <Trash2 className="h-3 w-3" />
                            删除
                          </span>
                        </RowActionButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      <AddOutboundModal
        isOpen={addOutboundOpen}
        ssMethods={caps?.ssMethods ?? []}
        onClose={() => setAddOutboundOpen(false)}
        onCreated={(createdId) => {
          void load().then(() => {
            if (tab === "rules" && ruleSubTab === "edit") {
              setDefaultOutboundId(String(createdId));
            }
            void probeSingleOutbound(createdId);
          });
        }}
      />

      <ExternalEditModal
        item={editExternal}
        ssMethods={caps?.ssMethods ?? []}
        onClose={() => setEditExternal(null)}
        onSaved={() => void load()}
      />

      <ShareModal item={shareInbound} onClose={() => setShareInbound(null)} />

      <ConfirmModal
        confirmColor="warning"
        confirmLabel="确认替换原规则"
        description={
          selectedInbound
            ? `入站「${selectedInbound.name}」当前已有链式路由（${existingRouteLabel(selectedInbound)}）。\n\n在 Xray / sing-box 中，一个入站只能绑定一条全局默认路由，继续保存将替换掉原规则。如果希望两条同时存在，请点取消并先去「节点」页新建一个独立入站。`
            : ""
        }
        isOpen={overwriteConfirmOpen}
        loading={saving}
        title="确认替换现有链式路由"
        onClose={() => setOverwriteConfirmOpen(false)}
        onConfirm={() => void commitSaveRoute()}
      />

      <ConfirmModal
        confirmColor={
          confirmState?.kind === "deleteOutbound" ? "danger" : "warning"
        }
        confirmLabel={
          confirmState?.kind === "deleteOutbound" ? "确认删除" : "确认清空"
        }
        description={
          confirmState?.kind === "deleteOutbound"
            ? `确定删除出站节点「${confirmState.item.name}」吗？删除后不可恢复。`
            : `确定清空「${confirmState?.item.name ?? ""}」的链式出站与分流规则吗？（不会删除该入站节点，仅恢复直连出网）`
        }
        isOpen={Boolean(confirmState)}
        loading={Boolean(confirmState && busyId === confirmState.item.id)}
        title={
          confirmState?.kind === "deleteOutbound"
            ? "删除出站节点"
            : "清空链式路由规则"
        }
        onClose={() => setConfirmState(null)}
        onConfirm={() => void executeConfirm()}
      />

      <TargetPicker
        withBlock
        isOpen={pickingRuleIndex !== null}
        targets={outboundTargets}
        title="选择该分流规则的目标出站"
        value={
          pickingRuleIndex !== null && splitRules[pickingRuleIndex]
            ? ruleTarget(splitRules[pickingRuleIndex])
            : ""
        }
        onClose={() => setPickingRuleIndex(null)}
        onPick={(key) => {
          if (pickingRuleIndex !== null) {
            setSplitRules(
              splitRules.map((r, idx) =>
                idx === pickingRuleIndex ? { ...r, ...ruleFromTarget(key) } : r,
              ),
            );
          }
        }}
      />
    </AnimatedPage>
  );
}
