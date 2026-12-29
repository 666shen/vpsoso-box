import type {
  InboundApiItem,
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
  Copy,
  Download,
  GitBranch,
  Pencil,
  Plus,
  QrCode,
  Rss,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";

import {
  deleteNodeGroup,
  deleteSubscription,
  getInboundList,
  getKernelCapabilities,
  getNodeGroups,
  getNodeList,
  getSubscriptions,
  importInbounds,
  probeNodeUnlock,
  saveNodeGroup,
  saveSubscription,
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
import { QrImage, copyText, panelOrigin } from "@/pages/inbound/share";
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
import { Switch } from "@/shadcn-bridge/heroui/switch";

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

/** Concise protocol label for badges (e.g. VLESS Reality / Hysteria2 / SS / SOCKS5). */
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

/** Relay ranking: anti-censorship protocols first, bare HTTP/SOCKS5 last. */
function relayTier(item: InboundApiItem): {
  rank: number;
  tag?: string;
  tone?: "primary" | "warning";
} {
  const p = (item.protocol || "").toLowerCase();

  if (p === "vless" && item.security?.type === "reality") {
    return { rank: 0, tag: "抗封推荐", tone: "primary" };
  }
  if (p === "hysteria2" || p === "trojan" || p === "anytls" || p === "tuic") {
    return { rank: 1, tag: "抗封推荐", tone: "primary" };
  }
  if (p === "vless" || p === "vmess" || p === "shadowsocks") {
    return { rank: 2 };
  }
  if (p === "http" || p === "socks" || p === "socks5") {
    return { rank: 4, tag: "裸协议不推荐前置", tone: "warning" };
  }

  return { rank: 3 };
}

/** Landing ranking: lightweight SS / SOCKS5 / HTTP / ISP exit nodes first. */
function landingTier(item: InboundApiItem): {
  rank: number;
  tag?: string;
  tone?: "success";
} {
  const p = (item.protocol || "").toLowerCase();

  if (p === "shadowsocks" || p === "socks" || p === "socks5") {
    return { rank: 0, tag: "落地推荐", tone: "success" };
  }
  if (p === "http") {
    return { rank: 1, tag: "落地可用", tone: "success" };
  }

  return { rank: 2 };
}

/**
 * Normalizes common residential ISP proxy lines like `ip:port:user:pass` or
 * `ip:port` into standard `socks5://` links so the backend importer parses them.
 */
function normalizeImportLines(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const s = line.trim();

      if (!s || s.startsWith("#") || s.includes("://")) return s;
      const parts = s.split(":");

      if (parts.length === 4 && /^\d+$/.test(parts[1])) {
        const [host, port, user, pass] = parts;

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

function QuickImportChainNodeModal({
  role,
  ssMethods,
  onClose,
  onImported,
}: {
  role: "relay" | "landing" | null;
  ssMethods: string[];
  onClose: () => void;
  onImported: (createdIds: number[], targetRole: "relay" | "landing") => void;
}) {
  const [mode, setMode] = useState<"paste" | "manual">("paste");
  const [links, setLinks] = useState("");
  const [manual, setManual] = useState<ManualNode>(() => emptyManualNode());
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    if (!role) return;
    setMode("paste");
    setLinks("");
    setErrors([]);
    const base = emptyManualNode();
    const defaultProto: ManualProtocol = role === "relay" ? "vless" : "socks5";

    setManual({
      ...base,
      protocol: defaultProto,
      security: defaultProto === "vless" ? "reality" : "none",
    });
  }, [role]);

  if (!role) return null;
  const isRelay = role === "relay";

  const submit = async () => {
    let payload = "";

    if (mode === "manual") {
      const built = manualNodeLink(manual);

      if (built.error || !built.link) {
        toast.error(built.error || "请完整填写节点信息");

        return;
      }
      payload = built.link;
    } else {
      payload = normalizeImportLines(links).trim();
      if (!payload) {
        toast.error("请粘贴节点分享链接、订阅内容或 ip:port:user:pass");

        return;
      }
    }

    setSaving(true);
    setErrors([]);
    try {
      const tags = isRelay ? ["链式前置"] : ["链式落地"];
      const res = await importInbounds(payload, false, tags);

      if (res.code === 0 && res.data) {
        const created = res.data.created ?? [];
        const errs = res.data.errors ?? [];

        if (created.length > 0) {
          toast.success(
            `已导入 ${created.length} 个外部节点，并自动加入${isRelay ? "前置线路" : "落地出口"}`,
          );
          onImported(created, role);
          onClose();
        } else {
          setErrors(errs.length > 0 ? errs : [res.msg || "没有成功导入节点"]);
          toast.error(errs[0] || res.msg || "导入失败");
        }
      } else {
        setErrors(res.data?.errors ?? [res.msg || "导入失败"]);
        toast.error(res.msg || "导入失败");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen scrollBehavior="inside" size="2xl" onOpenChange={onClose}>
      <ModalContent>
        <ModalHeader>
          <div>
            <h3 className="text-base font-semibold">
              {isRelay
                ? "导入外部前置线路节点"
                : "导入外部落地出口节点（家宽 / S5 / SS）"}
            </h3>
            <p className="mt-0.5 text-xs font-normal text-default-500">
              {isRelay
                ? "支持导入其他面板或机场的 VLESS+Reality / Hysteria2 / Trojan 等抗封前置节点"
                : "支持粘贴 socks5://、ss://、vless:// 链接，或直接粘贴 ip:port:user:pass 家宽代理行，也支持手动填写"}
            </p>
          </div>
        </ModalHeader>
        <ModalBody className="space-y-3">
          <Segmented
            options={[
              ["paste", "粘贴链接 / 代理行"],
              ["manual", "手动填写"],
            ]}
            value={mode}
            onChange={(v) => setMode(v as "paste" | "manual")}
          />

          {mode === "paste" ? (
            <Textarea
              label={
                isRelay
                  ? "节点分享链接或订阅地址（每行一条）"
                  : "节点分享链接、订阅地址或 ip:port:user:pass（每行一条）"
              }
              minRows={5}
              placeholder={
                isRelay
                  ? "vless://...\nhysteria2://...\ntrojan://..."
                  : "socks5://user:pass@1.2.3.4:1080#美国双ISP家宽\n1.2.3.4:1080:user:pass\nss://..."
              }
              value={links}
              variant="bordered"
              onChange={(e) => setLinks(e.target.value)}
            />
          ) : (
            <ManualNodeFields
              ssMethods={ssMethods}
              value={manual}
              onChange={setManual}
            />
          )}

          {errors.length > 0 && (
            <div className="space-y-1 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
              {errors.map((e, idx) => (
                <div key={idx}>{e}</div>
              ))}
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            取消
          </Button>
          <Button color="primary" isLoading={saving} onPress={submit}>
            导入并自动勾选
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * 链式代理 (L7 Client-side Proxy Chaining: Clash dialer-proxy / sing-box detour).
 * Supports mixing self-hosted nodes and externally imported nodes on both ends.
 */
export default function ChainPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState<ChainTab>("list");
  const [loading, setLoading] = useState(true);
  const [inbounds, setInbounds] = useState<InboundApiItem[]>([]);
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [subs, setSubs] = useState<SubscriptionItem[]>([]);
  const [groups, setGroups] = useState<NodeGroupItem[]>([]);
  const [caps, setCaps] = useState<KernelCapabilitiesApiData | null>(null);
  const [listSearch, setListSearch] = useState("");
  const [deletingId, setDeletingId] = useState<number>(0);

  // Import & share modals
  const [importRole, setImportRole] = useState<"relay" | "landing" | null>(
    null,
  );
  const [shareSub, setShareSub] = useState<SubscriptionItem | null>(null);
  const [showQr, setShowQr] = useState(false);

  // Builder / edit form state
  const [editingSub, setEditingSub] = useState<SubscriptionItem | null>(null);
  const [subName, setSubName] = useState("Vpsoso 链式精选");
  const [relayNames, setRelayNames] = useState<string[]>([]);
  const [landingNames, setLandingNames] = useState<string[]>([]);
  const [relaySearch, setRelaySearch] = useState("");
  const [landingSearch, setLandingSearch] = useState("");
  const [enableRules, setEnableRules] = useState(true);
  const [addFlag, setAddFlag] = useState(true);
  const [hideRelays, setHideRelays] = useState(true);
  const [saving, setSaving] = useState(false);

  // Unlock probe state
  const [probingNodeId, setProbingNodeId] = useState<number>(0);
  const [unlockMap, setUnlockMap] = useState<Record<number, UnlockProbeItem[]>>(
    {},
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [inRes, nodeRes, subRes, grpRes, capRes] = await Promise.all([
        getInboundList(),
        getNodeList(),
        getSubscriptions(),
        getNodeGroups(),
        getKernelCapabilities(),
      ]);

      if (inRes.code === 0 && Array.isArray(inRes.data)) {
        setInbounds(inRes.data);
      }
      if (nodeRes.code === 0 && Array.isArray(nodeRes.data)) {
        setNodes(nodeRes.data.filter((n) => Number(n.isRemote ?? 0) !== 1));
      }
      if (subRes.code === 0 && Array.isArray(subRes.data?.items)) {
        setSubs(subRes.data.items);
      }
      if (grpRes.code === 0 && Array.isArray(grpRes.data?.items)) {
        setGroups(grpRes.data.items);
      }
      if (capRes.code === 0 && capRes.data) {
        setCaps(capRes.data);
      }
    } catch {
      toast.error("加载链式代理数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Support jumping straight into editing a specific chain subscription from /subscription
  useEffect(() => {
    const state = location.state as { editId?: number } | null;

    if (!state?.editId || subs.length === 0) return;
    const target = subs.find((s) => s.id === state.editId);

    if (target) {
      startEdit(target);
      navigate("/chain", { replace: true, state: null });
    }
  }, [location.state, subs]);

  const inboundByName = useMemo(() => {
    const map = new Map<string, InboundApiItem>();

    for (const item of inbounds) {
      map.set(item.name, item);
    }

    return map;
  }, [inbounds]);

  const chainSubs = useMemo(() => subs.filter(isChainSubscription), [subs]);

  const filteredChainSubs = useMemo(() => {
    const q = listSearch.trim().toLowerCase();

    if (!q) return chainSubs;

    return chainSubs.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.options?.chainRelayNames ?? []).some((n) =>
          n.toLowerCase().includes(q),
        ) ||
        (s.options?.chainLandingNames ?? []).some((n) =>
          n.toLowerCase().includes(q),
        ),
    );
  }, [chainSubs, listSearch]);

  const subUrl = (s: SubscriptionItem, format?: string) => {
    const base = `${panelOrigin()}${s.path}`;

    return format ? `${base}?format=${format}` : base;
  };

  const resetBuilder = () => {
    setEditingSub(null);
    setSubName("Vpsoso 链式精选");
    setRelayNames([]);
    setLandingNames([]);
    setEnableRules(true);
    setAddFlag(true);
    setHideRelays(true);
  };

  const startCreate = () => {
    resetBuilder();
    setTab("create");
  };

  const startEdit = (sub: SubscriptionItem) => {
    setEditingSub(sub);
    setSubName(sub.name);
    setRelayNames(sub.options?.chainRelayNames ?? []);
    setLandingNames(sub.options?.chainLandingNames ?? []);
    setEnableRules(Boolean(sub.options?.rules));
    // Read addFlag from the dedicated node group if available
    const linkedGroup =
      sub.groupIds?.length === 1
        ? groups.find((g) => g.id === sub.groupIds[0])
        : undefined;

    setAddFlag(linkedGroup ? Boolean(linkedGroup.options?.addFlag) : true);
    setHideRelays(sub.options?.chainHideRelays !== false);
    setTab("create");
  };

  const handleDelete = async (sub: SubscriptionItem) => {
    if (!window.confirm(`确定删除链式订阅「${sub.name}」吗？`)) return;
    setDeletingId(sub.id);
    try {
      const res = await deleteSubscription(sub.id);

      if (res.code === 0) {
        // Clean up dedicated auto-created chain group if no other subscription uses it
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
      setDeletingId(0);
    }
  };

  const toggleItem = (
    name: string,
    list: string[],
    setList: (v: string[]) => void,
    otherList: string[],
    setOther: (v: string[]) => void,
  ) => {
    if (list.includes(name)) {
      setList(list.filter((x) => x !== name));
    } else {
      setList([...list, name]);
      if (otherList.includes(name)) {
        setOther(otherList.filter((x) => x !== name));
      }
    }
  };

  const handleImported = async (
    createdIds: number[],
    targetRole: "relay" | "landing",
  ) => {
    const inRes = await getInboundList();

    if (inRes.code === 0 && Array.isArray(inRes.data)) {
      setInbounds(inRes.data);
      const addedNames = inRes.data
        .filter((i) => createdIds.includes(i.id))
        .map((i) => i.name);

      if (targetRole === "relay") {
        setRelayNames((prev) => Array.from(new Set([...prev, ...addedNames])));
        setLandingNames((prev) => prev.filter((n) => !addedNames.includes(n)));
      } else {
        setLandingNames((prev) =>
          Array.from(new Set([...prev, ...addedNames])),
        );
        setRelayNames((prev) => prev.filter((n) => !addedNames.includes(n)));
      }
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

  const handleSave = async () => {
    const trimmedName = subName.trim();

    if (!trimmedName) {
      toast.error("请输入链式方案名称");

      return;
    }
    if (relayNames.length === 0 || landingNames.length === 0) {
      toast.error("请至少选择 1 个前置线路节点和 1 个落地出口节点");

      return;
    }

    // Resolve the exact inbound IDs for the selected relay + landing nodes
    const pickedNames = new Set([...relayNames, ...landingNames]);
    const pickedIds = inbounds
      .filter((i) => pickedNames.has(i.name))
      .map((i) => i.id);

    if (pickedIds.length === 0) {
      toast.error("所选节点不存在，请刷新后重试");

      return;
    }

    setSaving(true);
    try {
      // Reuse dedicated group if editing an existing chain sub with its own group;
      // otherwise create a dedicated NodeGroup so groupIds is valid & addFlag works.
      let existingDedicatedGroupId: number | undefined;

      if (editingSub && editingSub.groupIds?.length === 1) {
        const g = groups.find((x) => x.id === editingSub.groupIds[0]);

        if (
          g &&
          g.subscriptions.every((ref) => ref.id === editingSub.id) &&
          !g.sourceAll
        ) {
          existingDedicatedGroupId = g.id;
        }
      }

      const grpRes = await saveNodeGroup({
        ...(existingDedicatedGroupId ? { id: existingDedicatedGroupId } : {}),
        name: `链式·${trimmedName}`,
        sourceAll: false,
        inboundIds: pickedIds,
        sourceIds: [],
        options: {
          ...EMPTY_GROUP_OPTIONS,
          addFlag,
          dedupe: true,
          sort: "name",
        },
      });

      if (grpRes.code !== 0 || !grpRes.data?.id) {
        toast.error(grpRes.msg || "保存链式节点组失败");

        return;
      }

      const baseOpt = editingSub?.options;
      const draft: SubscriptionDraft = {
        ...(editingSub ? { id: editingSub.id } : {}),
        name: trimmedName,
        kind: editingSub?.kind || "share",
        remark:
          editingSub?.remark ||
          `链式：${relayNames.length} 前置 → ${landingNames.length} 落地`,
        enabled: editingSub ? editingSub.enabled : true,
        groupIds: [grpRes.data.id],
        expireTime: editingSub?.expireTime ?? 0,
        trafficLimit: editingSub?.trafficLimit ?? 0,
        resetDay: editingSub?.resetDay ?? 0,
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
          regionGroups: enableRules,
          chainLanding: "",
          chainRelay: "",
          rules: enableRules,
          ruleGroups: enableRules ? RULE_PRESET_GROUPS : [],
          chainLandingNames: landingNames,
          chainRelayNames: relayNames,
          chainNoneNames: baseOpt?.chainNoneNames ?? [],
          chainLandingSources: baseOpt?.chainLandingSources ?? [],
          chainRelaySources: baseOpt?.chainRelaySources ?? [],
          chainLandingOwn: false,
          chainSourceFilters: baseOpt?.chainSourceFilters ?? {},
          chainHideRelays: hideRelays,
          chainDropUnused: true,
          script: "",
        },
      };

      const res = await saveSubscription(draft);

      if (res.code === 0) {
        toast.success(
          editingSub
            ? "链式代理配置已更新！"
            : "链式代理已生成！可直接复制订阅链接导入 Clash/Mihomo、sing-box 或 Surge",
        );
        resetBuilder();
        await load();
        setTab("list");
      } else {
        toast.error(res.msg || "保存链式代理失败");
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <PageLoadingState message="正在加载链式代理..." />;

  const activeInbounds = inbounds.filter((i) => i.enabled);
  const sortedRelays = [...activeInbounds]
    .filter((i) =>
      !relaySearch.trim()
        ? true
        : `${i.name} ${i.nodeName} ${i.protocol}`
            .toLowerCase()
            .includes(relaySearch.trim().toLowerCase()),
    )
    .sort((a, b) => {
      const diff = relayTier(a).rank - relayTier(b).rank;

      if (diff !== 0) return diff;

      return a.name.localeCompare(b.name);
    });

  const sortedLandings = [...activeInbounds]
    .filter((i) =>
      !landingSearch.trim()
        ? true
        : `${i.name} ${i.nodeName} ${i.protocol}`
            .toLowerCase()
            .includes(landingSearch.trim().toLowerCase()),
    )
    .sort((a, b) => {
      const diff = landingTier(a).rank - landingTier(b).rank;

      if (diff !== 0) return diff;

      return a.name.localeCompare(b.name);
    });

  const renderOriginBadge = (item?: InboundApiItem) => {
    if (!item) {
      return (
        <span className="rounded bg-default-100 px-1.5 py-0.5 text-[10px] text-default-500">
          已匹配
        </span>
      );
    }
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
        自建 · {item.nodeName || "本面板"}
      </span>
    );
  };

  const tabs: Array<{ key: ChainTab; label: string }> = [
    { key: "list", label: `链式列表 (${chainSubs.length})` },
    { key: "create", label: editingSub ? "编辑链式" : "新建链式" },
  ];

  return (
    <AnimatedPage className="space-y-3.5 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="L7 客户端代理套代理（dialer-proxy / detour）：用抗封优化线路机（VLESS+Reality / Hy2）带家宽双 ISP 落地（SS / SOCKS5），支持自建与外部导入自由组合"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <div className="-mb-3 mr-1">
              <PageTabs
                tabs={tabs}
                value={tab}
                onChange={(next) => {
                  if (next === "list") setEditingSub(null);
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
        <div className="space-y-3">
          <PageToolbar
            placeholder="搜索链式名称、前置线路或落地节点..."
            search={listSearch}
            onSearch={setListSearch}
          >
            <Button
              color="primary"
              size="sm"
              startContent={<Plus className="h-3.5 w-3.5" />}
              onPress={startCreate}
            >
              新建链式代理
            </Button>
            <Button
              size="sm"
              startContent={<Rss className="h-3.5 w-3.5" />}
              variant="bordered"
              onPress={() => navigate("/subscription")}
            >
              订阅分发管理
            </Button>
          </PageToolbar>

          {filteredChainSubs.length === 0 ? (
            <div className="space-y-3">
              <EmptyHint
                text={
                  chainSubs.length === 0
                    ? "还没有配置链式代理。点击右上角「新建链式代理」，将自建或导入的前置线路与家宽落地一键串联"
                    : "没有匹配的链式代理方案"
                }
              />
              {chainSubs.length === 0 && (
                <div className="flex justify-center">
                  <Button
                    color="primary"
                    size="sm"
                    startContent={<Wand2 className="h-3.5 w-3.5" />}
                    onPress={startCreate}
                  >
                    立即创建第一条链式代理
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5">
              {filteredChainSubs.map((sub) => {
                const relays = sub.options?.chainRelayNames ?? [];
                const landings = sub.options?.chainLandingNames ?? [];

                return (
                  <div
                    key={sub.id}
                    className="rounded-xl border border-border bg-content1 p-3.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <GitBranch className="h-4 w-4 shrink-0 text-primary" />
                        <span className="truncate text-sm font-semibold text-foreground">
                          {sub.name}
                        </span>
                        <StatusPill
                          label={sub.enabled ? "已启用" : "已停用"}
                          status={sub.enabled ? "ok" : "off"}
                        />
                        {sub.options?.rules && (
                          <Chip color="primary" size="sm" variant="flat">
                            AI/流媒体分流
                          </Chip>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <RowActionButton
                          onPress={() =>
                            copyText(subUrl(sub), "链式订阅链接已复制")
                          }
                        >
                          <span className="inline-flex items-center gap-1 text-primary">
                            <Copy className="h-3 w-3" />
                            复制订阅
                          </span>
                        </RowActionButton>
                        <RowActionButton
                          onPress={() => {
                            setShowQr(false);
                            setShareSub(sub);
                          }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <QrCode className="h-3 w-3" />
                            客户端
                          </span>
                        </RowActionButton>
                        <RowActionButton onPress={() => startEdit(sub)}>
                          <span className="inline-flex items-center gap-1">
                            <Pencil className="h-3 w-3" />
                            编辑
                          </span>
                        </RowActionButton>
                        <RowActionButton onPress={() => void handleDelete(sub)}>
                          <span className="inline-flex items-center gap-1 text-danger">
                            <Trash2 className="h-3 w-3" />
                            {deletingId === sub.id ? "删除中..." : "删除"}
                          </span>
                        </RowActionButton>
                      </div>
                    </div>

                    {/* Visual chain pipeline with Self-hosted vs Imported indicators */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg bg-surface-subtle/60 px-3 py-2 text-xs">
                      <span className="font-medium text-default-500">
                        客户端
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                      <div className="flex flex-wrap items-center gap-1.5">
                        {relays.length > 0 ? (
                          relays.map((r) => {
                            const info = inboundByName.get(r);

                            return (
                              <span
                                key={`rl-${r}`}
                                className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-content1 px-2 py-0.5 text-[11px]"
                              >
                                <span className="font-medium text-foreground">
                                  {r}
                                </span>
                                {info && (
                                  <span className="font-mono text-[10px] text-default-400">
                                    {shortProtoLabel(info)}
                                  </span>
                                )}
                                {renderOriginBadge(info)}
                              </span>
                            );
                          })
                        ) : (
                          <Chip size="sm" variant="flat">
                            规则匹配前置
                          </Chip>
                        )}
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                      <div className="flex flex-wrap items-center gap-1.5">
                        {landings.length > 0 ? (
                          landings.map((l) => {
                            const info = inboundByName.get(l);

                            return (
                              <span
                                key={`ld-${l}`}
                                className="inline-flex items-center gap-1 rounded-md border border-success/30 bg-content1 px-2 py-0.5 text-[11px]"
                              >
                                <span className="font-medium text-foreground">
                                  {l}
                                </span>
                                {info && (
                                  <span className="font-mono text-[10px] text-default-400">
                                    {shortProtoLabel(info)}
                                  </span>
                                )}
                                {renderOriginBadge(info)}
                              </span>
                            );
                          })
                        ) : (
                          <Chip size="sm" variant="flat">
                            规则匹配落地
                          </Chip>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* Topology Preview Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-content1 px-4 py-3 text-xs shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-center gap-2 font-medium">
              <GitBranch className="h-4 w-4 text-primary" />
              <span>客户端</span>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <Chip color="primary" size="sm" variant="flat">
                ① 抗封前置线路 ({relayNames.length})
              </Chip>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <Chip color="success" size="sm" variant="flat">
                ② 落地/家宽出口 ({landingNames.length})
              </Chip>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <span>ChatGPT / Claude / TikTok / 流媒体</span>
            </div>
            <a
              className="text-primary hover:underline"
              href="https://isp.vpsoso.com/"
              rel="noopener noreferrer"
              target="_blank"
            >
              全球住宅家宽落地参考 (isp.vpsoso.com)
            </a>
          </div>

          {/* Main 2-column Visual Chain Builder */}
          <div className="space-y-4 rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[240px] max-w-md flex-1">
                <Input
                  label={editingSub ? "编辑链式方案名称" : "新建链式方案名称"}
                  placeholder="例如：主力家宽链式 / TikTok 专线"
                  size="sm"
                  value={subName}
                  variant="bordered"
                  onChange={(e) => setSubName(e.target.value)}
                />
              </div>
              <div className="flex items-center gap-2">
                {editingSub && (
                  <Button
                    size="sm"
                    variant="light"
                    onPress={() => {
                      resetBuilder();
                      setTab("list");
                    }}
                  >
                    取消编辑
                  </Button>
                )}
                <Button
                  color="primary"
                  isDisabled={
                    relayNames.length === 0 || landingNames.length === 0
                  }
                  isLoading={saving}
                  startContent={<Wand2 className="h-4 w-4" />}
                  onPress={handleSave}
                >
                  {editingSub ? "保存链式修改" : "一键生成链式订阅"}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              {/* Column 1: Relay / Line nodes */}
              <div className="space-y-2.5 rounded-xl border border-divider bg-surface-subtle/30 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>① 前置线路节点（负责抗封过墙）</span>
                      <Chip color="primary" size="sm" variant="flat">
                        已选 {relayNames.length}
                      </Chip>
                    </div>
                    <p className="mt-0.5 text-[11px] text-default-500">
                      推荐 VLESS+Reality+Vision / Hysteria2 / Trojan
                      等强抗封优化线路
                    </p>
                  </div>
                  <Button
                    color="primary"
                    size="sm"
                    startContent={<Download className="h-3.5 w-3.5" />}
                    variant="flat"
                    onPress={() => setImportRole("relay")}
                  >
                    导入前置
                  </Button>
                </div>

                <Input
                  placeholder="搜索前置节点名称、服务器或协议..."
                  size="sm"
                  value={relaySearch}
                  variant="bordered"
                  onChange={(e) => setRelaySearch(e.target.value)}
                />

                <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                  {sortedRelays.map((item) => {
                    const picked = relayNames.includes(item.name);
                    const tier = relayTier(item);

                    return (
                      <button
                        key={`r-${item.id}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                          picked
                            ? "border-primary bg-primary/10 shadow-xs"
                            : "border-divider/70 bg-content1 hover:border-primary/40 hover:bg-default-50"
                        }`}
                        type="button"
                        onClick={() =>
                          toggleItem(
                            item.name,
                            relayNames,
                            setRelayNames,
                            landingNames,
                            setLandingNames,
                          )
                        }
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`truncate font-medium ${picked ? "text-primary" : "text-foreground"}`}
                            >
                              {item.name}
                            </span>
                            {tier.tag && (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] ${
                                  tier.tone === "warning"
                                    ? "bg-warning/15 text-warning-700 dark:text-warning"
                                    : "bg-primary/10 text-primary"
                                }`}
                              >
                                {tier.tag}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {renderOriginBadge(item)}
                            <span className="rounded bg-default-100 px-1.5 py-0.5 font-mono text-[10px] text-default-600">
                              {shortProtoLabel(item)}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            picked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-divider text-default-400"
                          }`}
                        >
                          {picked ? "已选" : "选择"}
                        </span>
                      </button>
                    );
                  })}
                  {sortedRelays.length === 0 && (
                    <div className="py-8 text-center text-xs text-default-400">
                      暂无可用节点，可点击右上角「导入前置」或前往「节点」页搭建
                    </div>
                  )}
                </div>
              </div>

              {/* Column 2: Landing / Residential ISP nodes */}
              <div className="space-y-2.5 rounded-xl border border-divider bg-surface-subtle/30 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-success-700 dark:text-success">
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>② 落地出口节点（负责纯净 IP / 解锁）</span>
                      <Chip color="success" size="sm" variant="flat">
                        已选 {landingNames.length}
                      </Chip>
                    </div>
                    <p className="mt-0.5 text-[11px] text-default-500">
                      推荐轻量 Shadowsocks / SOCKS5（如购买的双 ISP 家宽代理）
                    </p>
                  </div>
                  <Button
                    color="success"
                    size="sm"
                    startContent={<Download className="h-3.5 w-3.5" />}
                    variant="flat"
                    onPress={() => setImportRole("landing")}
                  >
                    导入落地 (SS/S5)
                  </Button>
                </div>

                <Input
                  placeholder="搜索落地节点名称、服务器或协议..."
                  size="sm"
                  value={landingSearch}
                  variant="bordered"
                  onChange={(e) => setLandingSearch(e.target.value)}
                />

                <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                  {sortedLandings.map((item) => {
                    const picked = landingNames.includes(item.name);
                    const tier = landingTier(item);

                    return (
                      <button
                        key={`l-${item.id}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                          picked
                            ? "border-success bg-success/10 shadow-xs"
                            : "border-divider/70 bg-content1 hover:border-success/40 hover:bg-default-50"
                        }`}
                        type="button"
                        onClick={() =>
                          toggleItem(
                            item.name,
                            landingNames,
                            setLandingNames,
                            relayNames,
                            setRelayNames,
                          )
                        }
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`truncate font-medium ${picked ? "text-success-700 dark:text-success" : "text-foreground"}`}
                            >
                              {item.name}
                            </span>
                            {tier.tag && (
                              <span className="rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success-700 dark:text-success">
                                {tier.tag}
                              </span>
                            )}
                            {(item.tags ?? []).slice(0, 2).map((t) => (
                              <span
                                key={t}
                                className="rounded bg-default-100 px-1.5 py-0.5 text-[10px] text-default-600"
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {renderOriginBadge(item)}
                            <span className="rounded bg-default-100 px-1.5 py-0.5 font-mono text-[10px] text-default-600">
                              {shortProtoLabel(item)}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            picked
                              ? "border-success bg-success text-success-foreground"
                              : "border-divider text-default-400"
                          }`}
                        >
                          {picked ? "已选" : "选择"}
                        </span>
                      </button>
                    );
                  })}
                  {sortedLandings.length === 0 && (
                    <div className="py-8 text-center text-xs text-default-400">
                      暂无可用落地节点，点击右上角「导入落地
                      (SS/S5)」即可导入家宽代理
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Rule & Client Options */}
            <div className="flex flex-wrap items-center gap-6 border-t border-divider pt-3">
              <Switch
                isSelected={enableRules}
                size="sm"
                onValueChange={setEnableRules}
              >
                <span className="text-xs text-foreground">
                  自动套用 AI / 流媒体 / 广告拦截分流规则集
                </span>
              </Switch>
              <Switch isSelected={addFlag} size="sm" onValueChange={setAddFlag}>
                <span className="text-xs text-foreground">
                  自动添加地区国旗
                </span>
              </Switch>
              <Switch
                isSelected={hideRelays}
                size="sm"
                onValueChange={setHideRelays}
              >
                <span className="text-xs text-foreground">
                  仅在「中转节点」组显示前置线路
                </span>
              </Switch>
            </div>
          </div>

          {/* Live Unlock Probe Card */}
          <div className="space-y-3 rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-warning" />
                <span className="text-sm font-semibold text-foreground">
                  AI 与流媒体解锁一键体检（自动为自建节点打标）
                </span>
              </div>
              <span className="text-xs text-default-400">
                实时由目标服务器 Agent 发起探测：OpenAI / Claude / Gemini /
                Netflix / TikTok / YouTube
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

      {/* Quick Import Modal for Relay / Landing external nodes */}
      <QuickImportChainNodeModal
        role={importRole}
        ssMethods={caps?.ssMethods ?? []}
        onClose={() => setImportRole(null)}
        onImported={(ids, r) => void handleImported(ids, r)}
      />

      {/* Quick Client Import & QR Modal right inside Chain List */}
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
                      {shareSub.name} — 获取链式订阅
                    </h3>
                    <p className="mt-0.5 text-xs font-normal text-default-500">
                      支持 Mihomo / Clash Verge（dialer-proxy）、sing-box
                      （detour）、Surge、Shadowrocket 自动识别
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
                        copyText(subUrl(shareSub), "链式订阅链接已复制")
                      }
                    >
                      复制订阅链接（自动识别客户端）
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
                      <QrImage text={subUrl(shareSub)} />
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
