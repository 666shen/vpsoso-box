import type {
  InboundApiItem,
  KernelApiItem,
  KernelCapabilitiesApiData,
  NodeApiItem,
  UnlockProbeItem,
} from "@/api/types";
import type { NodeGroupItem, SubscriptionDraft, SubscriptionItem } from "@/api";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  GitBranch,
  Link2Off,
  Pencil,
  Plus,
  QrCode,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";

import {
  createInbound,
  deleteInbound,
  deleteNodeGroup,
  deleteSubscription,
  getInboundList,
  getInboundShare,
  getKernelCapabilities,
  getKernelList,
  getNodeGroups,
  getNodeList,
  getSubscriptions,
  importInbounds,
  probeNodeUnlock,
  saveNodeGroup,
  saveSubscription,
  setInboundTags,
  updateInboundSplit,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import {
  EmptyHint,
  PageHeader,
  PageTabs,
  PageToolbar,
  RowActionButton,
  StatusPill,
} from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  type ManualNode,
  type ManualProtocol,
  ManualNodeFields,
  emptyManualNode,
  manualNodeLink,
} from "@/pages/inbound/manual-node";
import {
  QrImage,
  ShareModal,
  copyText,
  panelOrigin,
} from "@/pages/inbound/share";
import { SubClientGrid } from "@/pages/subscription/client-grid";
import { Segmented } from "@/pages/subscription/controls";
import { EMPTY_GROUP_OPTIONS } from "@/pages/subscription/node-groups";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input, Textarea } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

const RULE_PRESET_GROUPS = [
  "ai",
  "netflix",
  "youtube",
  "telegram",
  "github",
  "google",
  "apple",
  "microsoft",
  "ads",
];

type ChainTab = "list" | "create";
type FrontMode = "server" | "import";
type LandingMode = "import" | "server";
type BindMode = "clone" | "bind";

function isChainSubscription(sub: SubscriptionItem): boolean {
  const opt = sub.options;

  if (!opt) return false;

  return Boolean(
    (opt.chainRelayNames && opt.chainRelayNames.length > 0) ||
      (opt.chainLandingNames && opt.chainLandingNames.length > 0) ||
      (opt.chainRelay && opt.chainRelay.trim()) ||
      (opt.chainLanding && opt.chainLanding.trim()),
  );
}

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

/**
 * Normalizes common residential ISP proxy lines like `ip:port:user:pass` or
 * `ip:port` into standard `socks5://` links so the backend importer parses them.
 */
function normalizeImportLines(raw: string, fallbackPrefix = "ISP"): string {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const s = line.trim();

      if (!s || s.startsWith("#") || s.includes("://")) return s;
      const parts = s.split(":");

      if (parts.length === 4 && /^\d+$/.test(parts[1])) {
        const [host, port, user, pass] = parts;

        return `socks5://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}#${fallbackPrefix}-${host}`;
      }
      if (parts.length === 2 && /^\d+$/.test(parts[1])) {
        const [host, port] = parts;

        return `socks5://${host}:${port}#${fallbackPrefix}-${host}`;
      }

      return s;
    })
    .join("\n");
}

function makeManualDefault(proto: ManualProtocol): ManualNode {
  return {
    ...emptyManualNode(),
    protocol: proto,
    security: proto === "vless" ? "reality" : "none",
  };
}

/**
 * 链式代理：
 * 1) 主模式（前置选自己的服务器）：服务端直连出站（inbound.outboundId -> 落地节点），
 *    生成真正独立的 1 个新节点链接，v2rayN / Shadowrocket / Clash / sing-box 全客户端一键直连！
 * 2) 备选模式（前置为外部导入节点）：客户端级链式订阅（Clash dialer-proxy / sing-box detour）。
 */
export default function ChainPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState<ChainTab>("list");
  const [loading, setLoading] = useState(true);
  const [inbounds, setInbounds] = useState<InboundApiItem[]>([]);
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [kernels, setKernels] = useState<KernelApiItem[]>([]);
  const [subs, setSubs] = useState<SubscriptionItem[]>([]);
  const [groups, setGroups] = useState<NodeGroupItem[]>([]);
  const [caps, setCaps] = useState<KernelCapabilitiesApiData | null>(null);
  const [listSearch, setListSearch] = useState("");
  const [busyId, setBusyId] = useState<number>(0);

  // Share modals (single node share OR legacy client-chain sub share)
  const [shareInbound, setShareInbound] = useState<InboundApiItem | null>(null);
  const [shareSub, setShareSub] = useState<SubscriptionItem | null>(null);
  const [showQr, setShowQr] = useState(false);

  // Builder state — cleanly separated Front vs Landing (no giant mixed lists!)
  const [editingInboundId, setEditingInboundId] = useState<number>(0);
  const [chainName, setChainName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);

  // Left card: Front (Relay / Entry)
  const [frontMode, setFrontMode] = useState<FrontMode>("server");
  const [frontServerId, setFrontServerId] = useState<number>(0);
  const [frontInboundId, setFrontInboundId] = useState<number>(0); // 0 = auto create VLESS+Reality
  const [frontBindMode, setFrontBindMode] = useState<BindMode>("clone");
  const [frontImportPick, setFrontImportPick] = useState<number>(0); // 0 = paste/manual new
  const [frontImportInputMode, setFrontImportInputMode] = useState<
    "paste" | "manual"
  >("paste");
  const [frontImportText, setFrontImportText] = useState("");
  const [frontManual, setFrontManual] = useState<ManualNode>(() =>
    makeManualDefault("vless"),
  );

  // Right card: Landing (Exit / ISP)
  const [landingMode, setLandingMode] = useState<LandingMode>("import");
  const [landingServerId, setLandingServerId] = useState<number>(0);
  const [landingInboundId, setLandingInboundId] = useState<number>(0);
  const [landingImportPick, setLandingImportPick] = useState<number>(0); // 0 = paste/manual new
  const [landingImportInputMode, setLandingImportInputMode] = useState<
    "paste" | "manual"
  >("paste");
  const [landingImportText, setLandingImportText] = useState("");
  const [landingManual, setLandingManual] = useState<ManualNode>(() =>
    makeManualDefault("socks5"),
  );

  const [saving, setSaving] = useState(false);

  // Unlock probe state
  const [probingNodeId, setProbingNodeId] = useState<number>(0);
  const [unlockMap, setUnlockMap] = useState<Record<number, UnlockProbeItem[]>>(
    {},
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [inRes, nodeRes, kRes, subRes, grpRes, capRes] = await Promise.all([
        getInboundList(),
        getNodeList(),
        getKernelList(),
        getSubscriptions(),
        getNodeGroups(),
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
      if (kRes.code === 0 && Array.isArray(kRes.data)) setKernels(kRes.data);
      if (subRes.code === 0 && Array.isArray(subRes.data?.items)) {
        setSubs(subRes.data.items);
      }
      if (grpRes.code === 0 && Array.isArray(grpRes.data?.items)) {
        setGroups(grpRes.data.items);
      }
      if (capRes.code === 0 && capRes.data) setCaps(capRes.data);

      // Default front server to first online server that has a kernel
      setFrontServerId((prev) => {
        if (prev && localNodes.some((n) => n.id === prev)) return prev;

        return localNodes[0]?.id ?? 0;
      });
      setLandingServerId((prev) => {
        if (prev && localNodes.some((n) => n.id === prev)) return prev;

        return localNodes[1]?.id ?? localNodes[0]?.id ?? 0;
      });
    } catch {
      toast.error("加载链式代理数据失败");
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

  // Self-hosted inbounds grouped by server
  const frontServerInbounds = useMemo(
    () =>
      inbounds.filter(
        (i) =>
          !i.external &&
          i.nodeId === frontServerId &&
          i.kernelType !== "snell" &&
          i.enabled,
      ),
    [inbounds, frontServerId],
  );

  const landingServerInbounds = useMemo(
    () =>
      inbounds.filter(
        (i) =>
          !i.external &&
          i.nodeId === landingServerId &&
          i.enabled &&
          // Don't let the user chain a node to itself
          !(
            frontMode === "server" &&
            frontBindMode === "bind" &&
            frontInboundId > 0 &&
            i.id === frontInboundId
          ),
      ),
    [inbounds, landingServerId, frontMode, frontBindMode, frontInboundId],
  );

  // Strictly isolated external imports so importing a front node NEVER appears in landing & vice versa
  const externalFrontCandidates = useMemo(
    () =>
      inbounds.filter(
        (i) => i.external && !(i.tags ?? []).includes("链式落地"),
      ),
    [inbounds],
  );
  const externalLandingCandidates = useMemo(
    () =>
      inbounds.filter(
        (i) => i.external && !(i.tags ?? []).includes("链式前置"),
      ),
    [inbounds],
  );

  // Auto-select sensible default inbound when server changes
  useEffect(() => {
    if (editingInboundId > 0) return;
    if (
      frontInboundId > 0 &&
      !frontServerInbounds.some((i) => i.id === frontInboundId)
    ) {
      setFrontInboundId(frontServerInbounds[0]?.id ?? 0);
    }
  }, [frontServerId, frontServerInbounds, frontInboundId, editingInboundId]);

  useEffect(() => {
    if (
      landingInboundId > 0 &&
      !landingServerInbounds.some((i) => i.id === landingInboundId)
    ) {
      setLandingInboundId(landingServerInbounds[0]?.id ?? 0);
    }
  }, [landingServerId, landingServerInbounds, landingInboundId]);

  // Auto-suggest chain node name until user edits manually
  useEffect(() => {
    if (nameTouched || editingInboundId > 0) return;
    const fNode = nodes.find((n) => n.id === frontServerId);
    const fIn = inboundById.get(frontInboundId);
    const fExt = inboundById.get(frontImportPick);
    const frontLabel =
      frontMode === "server"
        ? fNode?.name || fIn?.name || "前置"
        : fExt?.name || "外部前置";

    const lNode = nodes.find((n) => n.id === landingServerId);
    const lIn = inboundById.get(landingInboundId);
    const lExt = inboundById.get(landingImportPick);
    const landingLabel =
      landingMode === "server"
        ? lIn?.name || lNode?.name || "落地"
        : lExt?.name || "家宽落地";

    setChainName(`${frontLabel}→${landingLabel}`);
  }, [
    nameTouched,
    editingInboundId,
    frontMode,
    frontServerId,
    frontInboundId,
    frontImportPick,
    landingMode,
    landingServerId,
    landingInboundId,
    landingImportPick,
    nodes,
    inboundById,
  ]);

  // Primary list: real server-side single-node chains (outboundId > 0)
  const serverChainNodes = useMemo(
    () => inbounds.filter((i) => !i.external && i.outboundId > 0),
    [inbounds],
  );

  // Secondary list: legacy / external-front client-side chain subscriptions
  const clientChainSubs = useMemo(
    () => subs.filter(isChainSubscription),
    [subs],
  );

  const filteredServerChains = useMemo(() => {
    const q = listSearch.trim().toLowerCase();

    if (!q) return serverChainNodes;

    return serverChainNodes.filter((item) => {
      const target = inboundById.get(item.outboundId);

      return `${item.name} ${item.nodeName} ${target?.name ?? ""} ${item.outboundName ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [serverChainNodes, listSearch, inboundById]);

  const filteredClientSubs = useMemo(() => {
    const q = listSearch.trim().toLowerCase();

    if (!q) return clientChainSubs;

    return clientChainSubs.filter((s) =>
      `${s.name} ${(s.options?.chainRelayNames ?? []).join(" ")} ${(s.options?.chainLandingNames ?? []).join(" ")}`
        .toLowerCase()
        .includes(q),
    );
  }, [clientChainSubs, listSearch]);

  const resetBuilder = () => {
    setEditingInboundId(0);
    setNameTouched(false);
    setChainName("");
    setFrontMode("server");
    setFrontBindMode("clone");
    setFrontImportPick(0);
    setFrontImportText("");
    setFrontManual(makeManualDefault("vless"));
    setLandingMode("import");
    setLandingImportPick(0);
    setLandingImportText("");
    setLandingManual(makeManualDefault("socks5"));
  };

  const startCreate = () => {
    resetBuilder();
    setTab("create");
  };

  const startEditNodeChain = (item: InboundApiItem) => {
    setEditingInboundId(item.id);
    setNameTouched(true);
    setChainName(item.name);
    setFrontMode("server");
    setFrontServerId(item.nodeId);
    setFrontInboundId(item.id);
    setFrontBindMode("bind");

    const target = inboundById.get(item.outboundId);

    if (target && !target.external) {
      setLandingMode("server");
      setLandingServerId(target.nodeId);
      setLandingInboundId(target.id);
    } else if (target && target.external) {
      setLandingMode("import");
      setLandingImportPick(target.id);
    } else {
      setLandingMode("import");
      setLandingImportPick(0);
    }
    setTab("create");
  };

  // Support deep link from /subscription edit button
  useEffect(() => {
    const state = location.state as { editId?: number } | null;

    if (!state?.editId) return;
    setTab("list");
    navigate("/chain", { replace: true, state: null });
  }, [location.state, navigate]);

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
            `已复制单个链式节点链接「${item.name}」，可直接粘贴到 v2rayN / 小火箭 / Clash！`,
          );

          return;
        }
      }
      toast.error(res.msg || "获取节点链接失败");
    } finally {
      setBusyId(0);
    }
  };

  const handleUnbindNodeChain = async (item: InboundApiItem) => {
    if (
      !window.confirm(
        `确定解除「${item.name}」的链式出站吗？解除后该节点将恢复直连出网。`,
      )
    ) {
      return;
    }
    setBusyId(item.id);
    try {
      const res = await updateInboundSplit({
        id: item.id,
        outboundId: 0,
        splitRules: item.splitRules ?? [],
      });

      if (res.code === 0) {
        toast.success(`已解除「${item.name}」的链式出站`);
        await load();
      } else {
        toast.error(res.msg || "解除失败");
      }
    } finally {
      setBusyId(0);
    }
  };

  const handleDeleteNodeChain = async (item: InboundApiItem) => {
    if (!window.confirm(`确定彻底删除链式节点「${item.name}」吗？`)) return;
    setBusyId(item.id);
    try {
      const res = await deleteInbound(item.id);

      if (res.code === 0) {
        toast.success(`已删除链式节点「${item.name}」`);
        await load();
      } else {
        toast.error(res.msg || "删除失败");
      }
    } finally {
      setBusyId(0);
    }
  };

  const handleDeleteClientSub = async (sub: SubscriptionItem) => {
    if (!window.confirm(`确定删除客户端链式订阅「${sub.name}」吗？`)) return;
    setBusyId(sub.id);
    try {
      const res = await deleteSubscription(sub.id);

      if (res.code === 0) {
        if (sub.groupIds?.length === 1) {
          const g = groups.find((x) => x.id === sub.groupIds[0]);

          if (
            g &&
            g.name.startsWith("链式·") &&
            g.subscriptions.filter((ref) => ref.id !== sub.id).length === 0
          ) {
            await deleteNodeGroup(g.id).catch(() => {});
          }
        }
        toast.success(`已删除「${sub.name}」`);
        await load();
      } else {
        toast.error(res.msg || "删除失败");
      }
    } finally {
      setBusyId(0);
    }
  };

  /** Imports a pasted/manual external node and returns its new inbound ID + name. */
  const importSingleExternal = async (
    inputMode: "paste" | "manual",
    rawText: string,
    manual: ManualNode,
    roleTag: "链式前置" | "链式落地",
    relayOnly: boolean,
  ): Promise<{ id: number; name: string } | null> => {
    let payload = "";

    if (inputMode === "manual") {
      const built = manualNodeLink(manual);

      if (built.error || !built.link) {
        toast.error(built.error || "请完整填写外部节点信息");

        return null;
      }
      payload = built.link;
    } else {
      payload = normalizeImportLines(
        rawText,
        roleTag === "链式落地" ? "ISP" : "Relay",
      ).trim();
      if (!payload) {
        toast.error(
          roleTag === "链式落地"
            ? "请粘贴落地节点链接（如 socks5://、ss:// 或 ip:port:user:pass）"
            : "请粘贴前置节点链接（如 vless://、hy2://、trojan://）",
        );

        return null;
      }
    }

    const impRes = await importInbounds(payload, relayOnly, [roleTag]);

    if (impRes.code !== 0 || !impRes.data?.created?.length) {
      toast.error(impRes.data?.errors?.[0] || impRes.msg || "导入外部节点失败");

      return null;
    }
    const createdId = impRes.data.created[0];
    const fresh = await getInboundList();
    const row =
      fresh.code === 0 && Array.isArray(fresh.data)
        ? fresh.data.find((i) => i.id === createdId)
        : undefined;

    return { id: createdId, name: row?.name || `节点#${createdId}` };
  };

  const handleGenerate = async () => {
    const finalName = chainName.trim() || "链式节点";

    setSaving(true);
    try {
      // 1. Resolve Landing node ID & name
      let targetLandingId = 0;
      let targetLandingName = "";

      if (landingMode === "server") {
        if (!landingInboundId) {
          toast.error("请在右侧选择落地服务器上的目标节点");

          return;
        }
        const target = inboundById.get(landingInboundId);

        if (!target) {
          toast.error("所选落地节点不存在");

          return;
        }
        targetLandingId = target.id;
        targetLandingName = target.name;
      } else {
        if (landingImportPick > 0) {
          const existing = inboundById.get(landingImportPick);

          if (!existing) {
            toast.error("所选外部落地节点不存在");

            return;
          }
          targetLandingId = existing.id;
          targetLandingName = existing.name;
        } else {
          const imported = await importSingleExternal(
            landingImportInputMode,
            landingImportText,
            landingManual,
            "链式落地",
            true,
          );

          if (!imported) return;
          targetLandingId = imported.id;
          targetLandingName = imported.name;
        }
      }

      // 2A. Front is MY OWN SERVER -> TRUE Server-Side Single-Node Chain!
      if (frontMode === "server") {
        if (!frontServerId) {
          toast.error("请在左侧选择前置服务器");

          return;
        }

        // Case 2A-1: Edit existing chain node or bind directly to an existing inbound
        if (
          editingInboundId > 0 ||
          (frontBindMode === "bind" && frontInboundId > 0)
        ) {
          const targetFrontId = editingInboundId || frontInboundId;

          if (targetFrontId === targetLandingId) {
            toast.error("前置节点与落地节点不能是同一个节点");

            return;
          }
          const existingFront = inboundById.get(targetFrontId);
          const res = await updateInboundSplit({
            id: targetFrontId,
            outboundId: targetLandingId,
            splitRules: existingFront?.splitRules ?? [],
          });

          if (res.code !== 0) {
            toast.error(res.msg || "绑定链式出站失败");

            return;
          }
          toast.success(
            `链式节点「${existingFront?.name || finalName}」已更新！点击「复制节点链接」即可在 v2rayN 中作为单个节点使用`,
          );
          resetBuilder();
          await load();
          setTab("list");

          return;
        }

        // Case 2A-2: Clone/Create a brand-new standalone chained inbound on the front server!
        const template =
          frontInboundId > 0 ? inboundById.get(frontInboundId) : undefined;
        const serverKernels = kernels.filter(
          (k) =>
            k.nodeId === frontServerId &&
            (k.kernelType === "xray" || k.kernelType === "singbox"),
        );
        const preferredKernel =
          template?.kernelType ||
          serverKernels.find((k) => k.kernelType === "xray")?.kernelType ||
          serverKernels[0]?.kernelType;

        if (!preferredKernel) {
          toast.error(
            "所选前置服务器尚未安装 Xray 或 sing-box 内核，请先到「服务器 → 配置」安装内核",
          );

          return;
        }

        // Build fresh standalone inbound config (random free port, fresh credentials, outboundId = targetLandingId)
        const baseSettings = template
          ? {
              ...template.settings,
              uuid: "",
              password: "",
              username: template.settings?.username || "",
            }
          : { flow: "xtls-rprx-vision" };
        const baseTransport = template
          ? { ...template.transport }
          : { type: "tcp" };
        const baseSecurity = template
          ? {
              ...template.security,
              realityPrivateKey: "",
              realityPublicKey: "",
              realityShortIds: [],
            }
          : {
              type: "reality",
              sni: caps?.defaults?.realitySni || "www.microsoft.com",
              realityDest: `${caps?.defaults?.realitySni || "www.microsoft.com"}:443`,
              fingerprint: caps?.defaults?.fingerprint || "chrome",
            };

        const createRes = await createInbound({
          nodeId: frontServerId,
          kernelType: preferredKernel,
          name: finalName,
          protocol: template?.protocol || "vless",
          listen: "::",
          port: 0, // Auto-pick free port on the server so it never clashes with existing nodes
          settings: baseSettings,
          transport: baseTransport,
          security: baseSecurity,
          extra: "",
          shareAddressMode: "auto",
          shareHost: template?.shareHost || "",
          remark: `链式代理 → ${targetLandingName}`,
          relayOnly: false,
          acceptProxyProtocol: false,
          relayWhitelist: false,
          whitelistExtra: "",
          outboundId: targetLandingId,
          splitRules: [],
          enabled: true,
          reuse443: false,
          realityMode:
            baseSecurity.type === "reality"
              ? template?.realityMode || "manual"
              : "",
        });

        if (createRes.code !== 0 || !createRes.data?.id) {
          toast.error(createRes.msg || "生成链式节点失败");

          return;
        }

        const newId = createRes.data.id;

        // Tag it as 链式代理 for clear management
        await setInboundTags([newId], ["链式代理"]).catch(() => {});

        const freshRes = await getInboundList();
        const createdItem =
          freshRes.code === 0 && Array.isArray(freshRes.data)
            ? freshRes.data.find((i) => i.id === newId)
            : undefined;

        toast.success(
          `✅ 已生成全新链式节点「${finalName}」！可直接复制单条链接导入 v2rayN / 小火箭 / Clash`,
        );
        resetBuilder();
        await load();
        setTab("list");
        if (createdItem) {
          setShareInbound(createdItem);
        }

        return;
      }

      // 2B. Front is an EXTERNALLY IMPORTED node -> Client-side chain (Clash/sing-box only)
      let frontId = 0;
      let frontName = "";

      if (frontImportPick > 0) {
        const existing = inboundById.get(frontImportPick);

        if (!existing) {
          toast.error("所选外部前置节点不存在");

          return;
        }
        frontId = existing.id;
        frontName = existing.name;
      } else {
        const imported = await importSingleExternal(
          frontImportInputMode,
          frontImportText,
          frontManual,
          "链式前置",
          false,
        );

        if (!imported) return;
        frontId = imported.id;
        frontName = imported.name;
      }

      if (frontId === targetLandingId) {
        toast.error("前置节点与落地节点不能是同一个节点");

        return;
      }

      const grpRes = await saveNodeGroup({
        name: `链式·${finalName}`,
        sourceAll: false,
        inboundIds: [frontId, targetLandingId],
        sourceIds: [],
        options: {
          ...EMPTY_GROUP_OPTIONS,
          addFlag: true,
          dedupe: true,
          sort: "name",
        },
      });

      if (grpRes.code !== 0 || !grpRes.data?.id) {
        toast.error(grpRes.msg || "保存客户端链式分组失败");

        return;
      }

      const draft: SubscriptionDraft = {
        name: finalName,
        kind: "share",
        remark: `客户端链式（仅 Clash/sing-box）：${frontName} → ${targetLandingName}`,
        enabled: true,
        groupIds: [grpRes.data.id],
        expireTime: 0,
        trafficLimit: 0,
        resetDay: 0,
        options: {
          lines: "",
          regions: [],
          protocols: [],
          include: "",
          exclude: "",
          rename: "",
          addFlag: false,
          prefix: "",
          dedupe: false,
          sort: "",
          regionGroups: true,
          chainLanding: "",
          chainRelay: "",
          rules: true,
          ruleGroups: RULE_PRESET_GROUPS,
          chainLandingNames: [targetLandingName],
          chainRelayNames: [frontName],
          chainNoneNames: [],
          chainLandingSources: [],
          chainRelaySources: [],
          chainLandingOwn: false,
          chainSourceFilters: {},
          chainHideRelays: true,
          chainDropUnused: true,
          script: "",
        },
      };

      const subRes = await saveSubscription(draft);

      if (subRes.code !== 0) {
        toast.error(subRes.msg || "创建客户端链式订阅失败");

        return;
      }

      toast.success(
        "已生成客户端链式配置（请导入 Clash / Mihomo 或 sing-box 使用）",
      );
      resetBuilder();
      await load();
      setTab("list");
    } finally {
      setSaving(false);
    }
  };

  const runUnlockProbe = async (nodeId: number, nodeName: string) => {
    setProbingNodeId(nodeId);
    try {
      const res = await probeNodeUnlock(nodeId, true);

      if (res.code === 0 && res.data?.report) {
        setUnlockMap((prev) => ({
          ...prev,
          [nodeId]: res.data!.report.items || [],
        }));
        toast.success(
          `${nodeName} 解锁体检完成，已自动为 ${res.data.taggedCount} 个节点打标！`,
        );
        void load();
      } else {
        toast.error(res.msg || "解锁体检失败");
      }
    } finally {
      setProbingNodeId(0);
    }
  };

  const subUrl = (s: SubscriptionItem, format?: string) => {
    const base = `${panelOrigin()}${s.path}`;

    return format ? `${base}?format=${format}` : base;
  };

  if (loading) return <PageLoadingState message="正在加载链式代理..." />;

  const totalCount = serverChainNodes.length + clientChainSubs.length;
  const tabs: Array<{ key: ChainTab; label: string }> = [
    { key: "list", label: `链式列表 (${totalCount})` },
    { key: "create", label: editingInboundId ? "修改链式落地" : "新建链式" },
  ];

  const renderOriginBadge = (item?: InboundApiItem) => {
    if (!item) return null;
    if (item.external) {
      return (
        <span className="inline-flex items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-800 dark:text-warning">
          <Download className="h-2.5 w-2.5" />
          外部导入
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
        <Server className="h-2.5 w-2.5" />
        自建 · {item.nodeName}
      </span>
    );
  };

  return (
    <AnimatedPage className="space-y-3.5 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="服务端真·链式代理：在前置优化线路机上生成 1 个独立新节点（单条分享链接），后端内核自动将出站流量经落地家宽出网，v2rayN / Shadowrocket / Clash / sing-box 全客户端直接复制即用"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <div className="-mb-3 mr-1">
              <PageTabs
                tabs={tabs}
                value={tab}
                onChange={(next) => {
                  if (next === "list") setEditingInboundId(0);
                  setTab(next);
                }}
              />
            </div>
            <Button size="sm" variant="flat" onPress={() => navigate("/relay")}>
              需要专线 / IX 端口转发？去中转转发 →
            </Button>
          </div>
        }
        title="链式代理"
      />

      {tab === "list" ? (
        <div className="space-y-4">
          <PageToolbar
            placeholder="搜索链式节点名称、前置服务器或落地节点..."
            search={listSearch}
            onSearch={setListSearch}
          >
            <Button
              color="primary"
              size="sm"
              startContent={<Plus className="h-3.5 w-3.5" />}
              onPress={startCreate}
            >
              新建链式节点
            </Button>
          </PageToolbar>

          {/* Section 1: TRUE Single-Node Server-Side Chains */}
          {filteredServerChains.length === 0 &&
          filteredClientSubs.length === 0 ? (
            <div className="space-y-3">
              <EmptyHint text="还没有链式节点。点击「新建链式节点」，选好前置服务器与落地出口，一键生成可在 v2rayN / 小火箭 / Clash 中直接使用的单个新节点！" />
              <div className="flex justify-center">
                <Button
                  color="primary"
                  size="sm"
                  startContent={<Wand2 className="h-3.5 w-3.5" />}
                  onPress={startCreate}
                >
                  立即生成第一个链式节点
                </Button>
              </div>
            </div>
          ) : (
            <>
              {filteredServerChains.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-foreground">
                      服务端链式节点（单条链接 · v2rayN / 小火箭 / Clash /
                      sing-box 通用）
                    </span>
                    <span className="text-[11px] text-default-400">
                      共 {filteredServerChains.length} 个独立节点
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5">
                    {filteredServerChains.map((item) => {
                      const landing = inboundById.get(item.outboundId);

                      return (
                        <div
                          key={item.id}
                          className="rounded-xl border border-border bg-content1 p-3.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/40"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <GitBranch className="h-4 w-4 shrink-0 text-primary" />
                              <span className="truncate text-sm font-semibold text-foreground">
                                {item.name}
                              </span>
                              <StatusPill
                                label={item.enabled ? "运行中" : "已停用"}
                                status={item.enabled ? "ok" : "off"}
                              />
                              <Chip color="success" size="sm" variant="flat">
                                单节点 · 全客户端通用
                              </Chip>
                              <span className="rounded bg-default-100 px-1.5 py-0.5 font-mono text-[10px] text-default-600">
                                {shortProtoLabel(item)} :
                                {item.reuse443 ? 443 : item.port}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                color="primary"
                                isLoading={busyId === item.id}
                                size="sm"
                                startContent={<Copy className="h-3.5 w-3.5" />}
                                variant="flat"
                                onPress={() => void copySingleNodeLink(item)}
                              >
                                复制节点链接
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
                                onPress={() => startEditNodeChain(item)}
                              >
                                <span className="inline-flex items-center gap-1">
                                  <Pencil className="h-3 w-3" />
                                  换落地
                                </span>
                              </RowActionButton>
                              <RowActionButton
                                onPress={() => void handleUnbindNodeChain(item)}
                              >
                                <span className="inline-flex items-center gap-1">
                                  <Link2Off className="h-3 w-3" />
                                  解除
                                </span>
                              </RowActionButton>
                              <RowActionButton
                                onPress={() => void handleDeleteNodeChain(item)}
                              >
                                <span className="inline-flex items-center gap-1 text-danger">
                                  <Trash2 className="h-3 w-3" />
                                  删除
                                </span>
                              </RowActionButton>
                            </div>
                          </div>

                          {/* Visual single-node server chain topology */}
                          <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg bg-surface-subtle/60 px-3 py-2 text-xs">
                            <span className="font-medium text-default-500">
                              客户端 (1条链接)
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                            <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-content1 px-2 py-0.5 text-[11px]">
                              <span className="font-medium text-foreground">
                                前置入口：{item.name}
                              </span>
                              {renderOriginBadge(item)}
                              <span className="font-mono text-[10px] text-default-400">
                                {shortProtoLabel(item)}
                              </span>
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                            <span className="inline-flex items-center gap-1.5 rounded-md border border-success/30 bg-content1 px-2 py-0.5 text-[11px]">
                              <span className="font-medium text-foreground">
                                落地出口：
                                {landing?.name ||
                                  item.outboundName ||
                                  (item.outboundMissing
                                    ? "落地已删除"
                                    : `#${item.outboundId}`)}
                              </span>
                              {renderOriginBadge(landing)}
                              {landing && (
                                <span className="font-mono text-[10px] text-default-400">
                                  {shortProtoLabel(landing)}
                                </span>
                              )}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Section 2: Client-side chain subscriptions (only when front is external) */}
              {filteredClientSubs.length > 0 && (
                <div className="space-y-2.5 pt-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-default-600">
                      客户端链式订阅（外部前置模式 · 仅 Clash / Mihomo /
                      sing-box 支持，v2rayN 通用链接不支持）
                    </span>
                    <span className="text-[11px] text-default-400">
                      共 {filteredClientSubs.length} 条
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {filteredClientSubs.map((sub) => (
                      <div
                        key={sub.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-divider bg-content1/80 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {sub.name}
                          </span>
                          <Chip color="warning" size="sm" variant="flat">
                            仅 Clash / sing-box
                          </Chip>
                          <span className="text-default-500">
                            {(sub.options?.chainRelayNames ?? []).join(", ")} →{" "}
                            {(sub.options?.chainLandingNames ?? []).join(", ")}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <RowActionButton
                            onPress={() =>
                              copyText(
                                subUrl(sub, "clash"),
                                "已复制 Clash/Mihomo 链式配置链接",
                              )
                            }
                          >
                            复制 Clash 链接
                          </RowActionButton>
                          <RowActionButton
                            onPress={() => {
                              setShowQr(false);
                              setShareSub(sub);
                            }}
                          >
                            更多客户端
                          </RowActionButton>
                          <RowActionButton
                            onPress={() => void handleDeleteClientSub(sub)}
                          >
                            <span className="text-danger">删除</span>
                          </RowActionButton>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* Mode Banner */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
              frontMode === "server"
                ? "border-success/35 bg-success/10 text-success-800 dark:text-success"
                : "border-warning/35 bg-warning/10 text-warning-800 dark:text-warning"
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {frontMode === "server" ? (
                <span>
                  服务端链式模式：将在前置服务器上直接生成{" "}
                  <strong>1 个全新单节点</strong>（单条 vless/hy2 链接），v2rayN
                  / Shadowrocket / Clash / sing-box 直接粘贴即用，出口 IP = 落地
                  IP！
                </span>
              ) : (
                <span>
                  外部前置模式：因外部服务器无法由面板修改出站，将生成客户端链式配置（仅支持
                  Clash / Mihomo / sing-box，不支持 v2rayN 单链接）。
                </span>
              )}
            </div>
            <a
              className="shrink-0 font-medium underline"
              href="https://isp.vpsoso.com/"
              rel="noopener noreferrer"
              target="_blank"
            >
              家宽落地参考 (isp.vpsoso.com)
            </a>
          </div>

          {/* Main Card: Name + Two Focused Selectors (NO mixed node dump!) */}
          <div className="space-y-4 rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[240px] max-w-md flex-1">
                <Input
                  isDisabled={editingInboundId > 0}
                  label={
                    editingInboundId
                      ? "当前修改的链式节点"
                      : "生成的链式节点名称"
                  }
                  placeholder="例如：66yun→美国双ISP家宽"
                  size="sm"
                  value={chainName}
                  variant="bordered"
                  onChange={(e) => {
                    setNameTouched(true);
                    setChainName(e.target.value);
                  }}
                />
              </div>
              <div className="flex items-center gap-2">
                {editingInboundId > 0 && (
                  <Button
                    size="sm"
                    variant="light"
                    onPress={() => {
                      resetBuilder();
                      setTab("list");
                    }}
                  >
                    取消修改
                  </Button>
                )}
                <Button
                  color="primary"
                  isLoading={saving}
                  startContent={<Wand2 className="h-4 w-4" />}
                  onPress={handleGenerate}
                >
                  {editingInboundId > 0
                    ? "保存并更新落地出站"
                    : frontMode === "server"
                      ? "一键生成链式节点"
                      : "生成客户端链式配置"}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* LEFT CARD: Front / Entry Relay */}
              <div className="space-y-3 rounded-xl border border-primary/25 bg-surface-subtle/30 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                      <ShieldCheck className="h-4 w-4" />
                      <span>① 前置线路（抗封入口）</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-default-500">
                      推荐用自己的优化线路 VPS（VLESS+Reality+Vision /
                      Hysteria2）
                    </p>
                  </div>
                </div>

                {editingInboundId === 0 && (
                  <Segmented
                    options={[
                      ["server", "选择我的服务器节点（推荐）"],
                      ["import", "导入外部前置"],
                    ]}
                    value={frontMode}
                    onChange={(v) => setFrontMode(v as FrontMode)}
                  />
                )}

                {frontMode === "server" ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="chain-front-server"
                      >
                        1. 选择前置服务器
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                        disabled={editingInboundId > 0}
                        id="chain-front-server"
                        value={frontServerId}
                        onChange={(e) => {
                          setFrontServerId(Number(e.target.value));
                          setFrontInboundId(0);
                        }}
                      >
                        {nodes.length === 0 && (
                          <option value={0}>暂无在线服务器</option>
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
                        htmlFor="chain-front-inbound"
                      >
                        2. 选择该服务器上的入口节点 / 模板
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                        disabled={editingInboundId > 0}
                        id="chain-front-inbound"
                        value={frontInboundId}
                        onChange={(e) =>
                          setFrontInboundId(Number(e.target.value))
                        }
                      >
                        <option value={0}>
                          ✨ 自动新建专属 VLESS + Reality + Vision 入口节点
                        </option>
                        {frontServerInbounds.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} — {shortProtoLabel(item)} :
                            {item.reuse443 ? 443 : item.port}
                          </option>
                        ))}
                      </select>
                    </div>

                    {editingInboundId === 0 && frontInboundId > 0 && (
                      <div className="space-y-1.5 rounded-lg border border-divider bg-content1 p-2.5 text-xs">
                        <div className="font-medium text-foreground">
                          生成方式
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <label className="flex cursor-pointer items-center gap-2">
                            <input
                              checked={frontBindMode === "clone"}
                              name="front-bind-mode"
                              type="radio"
                              onChange={() => setFrontBindMode("clone")}
                            />
                            <span>
                              <strong>克隆生成全新链式节点</strong>
                              （推荐：保留原直连节点，单独分配端口）
                            </span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2">
                            <input
                              checked={frontBindMode === "bind"}
                              name="front-bind-mode"
                              type="radio"
                              onChange={() => setFrontBindMode("bind")}
                            />
                            <span>
                              直接将该节点的出站改为落地（不新增端口）
                            </span>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {externalFrontCandidates.length > 0 && (
                      <div className="space-y-1">
                        <label
                          className="text-xs font-medium text-foreground"
                          htmlFor="chain-front-ext"
                        >
                          选择已有外部前置，或导入新节点
                        </label>
                        <select
                          className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                          id="chain-front-ext"
                          value={frontImportPick}
                          onChange={(e) =>
                            setFrontImportPick(Number(e.target.value))
                          }
                        >
                          <option value={0}>+ 导入新的外部前置节点</option>
                          {externalFrontCandidates.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({shortProtoLabel(item)})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {frontImportPick === 0 && (
                      <>
                        <Segmented
                          options={[
                            ["paste", "粘贴链接"],
                            ["manual", "手动填写"],
                          ]}
                          value={frontImportInputMode}
                          onChange={(v) =>
                            setFrontImportInputMode(v as "paste" | "manual")
                          }
                        />
                        {frontImportInputMode === "paste" ? (
                          <Textarea
                            minRows={4}
                            placeholder="粘贴前置节点链接：vless://... / hysteria2://... / trojan://..."
                            value={frontImportText}
                            variant="bordered"
                            onChange={(e) => setFrontImportText(e.target.value)}
                          />
                        ) : (
                          <ManualNodeFields
                            ssMethods={caps?.ssMethods ?? []}
                            value={frontManual}
                            onChange={setFrontManual}
                          />
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* RIGHT CARD: Landing / ISP Exit */}
              <div className="space-y-3 rounded-xl border border-success/30 bg-surface-subtle/30 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-success-700 dark:text-success">
                      <Sparkles className="h-4 w-4" />
                      <span>② 落地出口（家宽 / 双 ISP / 解锁机）</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-default-500">
                      推荐轻量 Shadowsocks / SOCKS5（如购买的住宅家宽代理）
                    </p>
                  </div>
                </div>

                <Segmented
                  options={[
                    ["import", "导入外部落地 (SS / S5)"],
                    ["server", "选择我的服务器节点"],
                  ]}
                  value={landingMode}
                  onChange={(v) => setLandingMode(v as LandingMode)}
                />

                {landingMode === "import" ? (
                  <div className="space-y-2.5">
                    {externalLandingCandidates.length > 0 && (
                      <div className="space-y-1">
                        <label
                          className="text-xs font-medium text-foreground"
                          htmlFor="chain-landing-ext"
                        >
                          选择已有外部落地，或导入新落地
                        </label>
                        <select
                          className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                          id="chain-landing-ext"
                          value={landingImportPick}
                          onChange={(e) =>
                            setLandingImportPick(Number(e.target.value))
                          }
                        >
                          <option value={0}>
                            + 导入新的外部落地节点（SS / SOCKS5 / 链接）
                          </option>
                          {externalLandingCandidates.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({shortProtoLabel(item)} ·{" "}
                              {item.listen}:{item.port})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {landingImportPick === 0 && (
                      <>
                        <Segmented
                          options={[
                            ["paste", "粘贴链接 / ip:port:user:pass"],
                            ["manual", "手动填写 (SOCKS5 / SS)"],
                          ]}
                          value={landingImportInputMode}
                          onChange={(v) =>
                            setLandingImportInputMode(v as "paste" | "manual")
                          }
                        />
                        {landingImportInputMode === "paste" ? (
                          <Textarea
                            minRows={4}
                            placeholder={
                              "支持直接粘贴住宅家宽代理：\nsocks5://user:pass@1.2.3.4:1080#美国双ISP\n或 1.2.3.4:1080:user:pass\n或 ss://... / vless://..."
                            }
                            value={landingImportText}
                            variant="bordered"
                            onChange={(e) =>
                              setLandingImportText(e.target.value)
                            }
                          />
                        ) : (
                          <ManualNodeFields
                            ssMethods={caps?.ssMethods ?? []}
                            value={landingManual}
                            onChange={setLandingManual}
                          />
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="text-xs font-medium text-foreground"
                        htmlFor="chain-landing-server"
                      >
                        1. 选择落地服务器
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                        id="chain-landing-server"
                        value={landingServerId}
                        onChange={(e) => {
                          setLandingServerId(Number(e.target.value));
                          setLandingInboundId(0);
                        }}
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
                        htmlFor="chain-landing-inbound"
                      >
                        2. 选择该服务器上的落地节点
                      </label>
                      <select
                        className="block h-9 w-full rounded-lg border border-divider bg-content1 px-2.5 text-xs text-foreground"
                        id="chain-landing-inbound"
                        value={landingInboundId}
                        onChange={(e) =>
                          setLandingInboundId(Number(e.target.value))
                        }
                      >
                        {landingServerInbounds.length === 0 && (
                          <option value={0}>
                            该服务器暂无可选落地节点（请先在「节点」页搭建 SS /
                            SOCKS5）
                          </option>
                        )}
                        {landingServerInbounds.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} — {shortProtoLabel(item)} :
                            {item.reuse443 ? 443 : item.port}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Live Unlock Probe Card */}
          <div className="space-y-3 rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-warning" />
                <span className="text-sm font-semibold text-foreground">
                  AI 与流媒体解锁一键体检（自动为自建服务器节点打标）
                </span>
              </div>
              <span className="text-xs text-default-400">
                OpenAI / Claude / Gemini / Netflix / TikTok / YouTube
              </span>
            </div>

            {nodes.length === 0 ? (
              <p className="text-xs text-default-400">
                还没有在线服务器，请先在「服务器 → 列表」添加并上线 Agent。
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {nodes.map((n) => (
                  <Button
                    key={n.id}
                    isDisabled={n.status !== 1}
                    isLoading={probingNodeId === n.id}
                    size="sm"
                    variant="flat"
                    onPress={() => runUnlockProbe(n.id, n.name)}
                  >
                    体检 {n.name}
                  </Button>
                ))}
              </div>
            )}

            {Object.entries(unlockMap).map(([nid, items]) => {
              const n = nodes.find((x) => x.id === Number(nid));

              return (
                <div
                  key={nid}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg bg-default-100/50 px-3 py-2 text-xs"
                >
                  <span className="font-medium text-foreground">
                    {n?.name ?? `#${nid}`}:
                  </span>
                  {items.map((it) => (
                    <Chip
                      key={it.service}
                      color={
                        it.status === "unlocked"
                          ? "success"
                          : it.status === "partial"
                            ? "warning"
                            : "default"
                      }
                      size="sm"
                      variant="flat"
                    >
                      {it.service}
                      {it.region ? `(${it.region})` : ""}
                    </Chip>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Single-Node Share & QR Modal for Server-Side Chained Nodes */}
      <ShareModal item={shareInbound} onClose={() => setShareInbound(null)} />

      {/* Client-Side Chain Subscription Modal (Clash / sing-box only) */}
      <Modal
        isOpen={Boolean(shareSub)}
        scrollBehavior="inside"
        size="lg"
        onOpenChange={(open) => !open && setShareSub(null)}
      >
        <ModalContent>
          {(onClose) =>
            shareSub && (
              <>
                <ModalHeader>
                  <div>
                    <h3 className="text-base font-semibold">
                      {shareSub.name} — 客户端链式订阅
                    </h3>
                    <p className="mt-0.5 text-xs font-normal text-warning-700 dark:text-warning">
                      注意：外部前置模式仅支持 Clash/Mihomo（dialer-proxy）与
                      sing-box（detour），不支持 v2rayN 通用链接
                    </p>
                  </div>
                </ModalHeader>
                <ModalBody className="space-y-3">
                  <div className="flex gap-2">
                    <Button
                      className="flex-1"
                      color="primary"
                      size="sm"
                      startContent={<Copy className="h-3.5 w-3.5" />}
                      onPress={() =>
                        copyText(
                          subUrl(shareSub, "clash"),
                          "Clash/Mihomo 链式链接已复制",
                        )
                      }
                    >
                      复制 Clash / Mihomo 链式配置
                    </Button>
                    <Button
                      isIconOnly
                      aria-label="二维码"
                      size="sm"
                      variant={showQr ? "flat" : "bordered"}
                      onPress={() => setShowQr((v) => !v)}
                    >
                      <QrCode className="h-4 w-4" />
                    </Button>
                  </div>
                  {showQr && (
                    <div className="flex justify-center rounded-lg border border-divider bg-white p-3">
                      <QrImage text={subUrl(shareSub, "clash")} />
                    </div>
                  )}
                  <SubClientGrid
                    link={(fmt) => subUrl(shareSub, fmt)}
                    name={shareSub.name}
                    rules={Boolean(shareSub.options?.rules)}
                  />
                </ModalBody>
                <ModalFooter>
                  <Button variant="light" onPress={onClose}>
                    关闭
                  </Button>
                </ModalFooter>
              </>
            )
          }
        </ModalContent>
      </Modal>
    </AnimatedPage>
  );
}
