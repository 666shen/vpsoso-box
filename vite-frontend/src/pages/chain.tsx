import type { InboundApiItem, NodeApiItem, UnlockProbeItem } from "@/api/types";
import type { SubscriptionDraft, SubscriptionItem } from "@/api";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  ArrowRight,
  GitBranch,
  Pencil,
  Plus,
  Rss,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";

import {
  deleteSubscription,
  getInboundList,
  getNodeList,
  getSubscriptions,
  probeNodeUnlock,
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
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input } from "@/shadcn-bridge/heroui/input";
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

/**
 * 链式代理 (L7 Client-side Proxy Chaining: Clash dialer-proxy / sing-box detour).
 * Two tabs: 链式列表 (manage existing chains) | 新建链式 (visual builder & unlock probe).
 */
export default function ChainPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ChainTab>("list");
  const [loading, setLoading] = useState(true);
  const [inbounds, setInbounds] = useState<InboundApiItem[]>([]);
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [subs, setSubs] = useState<SubscriptionItem[]>([]);
  const [listSearch, setListSearch] = useState("");
  const [deletingId, setDeletingId] = useState<number>(0);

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
      const [inRes, nodeRes, subRes] = await Promise.all([
        getInboundList(),
        getNodeList(),
        getSubscriptions(),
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
    } catch {
      toast.error("加载链式代理数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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
    setAddFlag(Boolean(sub.options?.addFlag));
    setHideRelays(sub.options?.chainHideRelays !== false);
    setTab("create");
  };

  const handleDelete = async (sub: SubscriptionItem) => {
    if (!window.confirm(`确定删除链式订阅「${sub.name}」吗？`)) return;
    setDeletingId(sub.id);
    try {
      const res = await deleteSubscription(sub.id);

      if (res.code === 0) {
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
    if (!subName.trim()) {
      toast.error("请输入链式方案名称");

      return;
    }
    if (relayNames.length === 0 || landingNames.length === 0) {
      toast.error("请至少选择 1 个前置线路节点和 1 个落地出口节点");

      return;
    }
    setSaving(true);
    try {
      const baseOpt = editingSub?.options;
      const draft: SubscriptionDraft = {
        ...(editingSub ? { id: editingSub.id } : {}),
        name: subName.trim(),
        kind: editingSub?.kind || "own",
        remark: editingSub?.remark || "由 Vpsoso Box 链式代理工作台生成",
        enabled: editingSub ? editingSub.enabled : true,
        groupIds: editingSub?.groupIds ?? [],
        expireTime: editingSub?.expireTime ?? 0,
        trafficLimit: editingSub?.trafficLimit ?? 0,
        resetDay: editingSub?.resetDay ?? 0,
        options: {
          lines: baseOpt?.lines ?? "",
          regions: baseOpt?.regions ?? [],
          protocols: baseOpt?.protocols ?? [],
          include: baseOpt?.include ?? "",
          exclude: baseOpt?.exclude ?? "",
          rename: baseOpt?.rename ?? "",
          addFlag,
          prefix: baseOpt?.prefix ?? "",
          dedupe: baseOpt?.dedupe ?? true,
          sort: baseOpt?.sort ?? "name",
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
          chainLandingOwn: baseOpt?.chainLandingOwn ?? false,
          chainSourceFilters: baseOpt?.chainSourceFilters ?? {},
          chainHideRelays: hideRelays,
          chainDropUnused: true,
          script: baseOpt?.script ?? "",
        },
      };

      const res = await saveSubscription(draft);

      if (res.code === 0) {
        toast.success(
          editingSub
            ? "链式代理配置已更新！"
            : "链式代理已创建！自动适配 Mihomo(dialer-proxy) / sing-box(detour) / Surge",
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
  const filteredRelays = activeInbounds.filter((i) =>
    !relaySearch.trim()
      ? true
      : i.name.toLowerCase().includes(relaySearch.trim().toLowerCase()),
  );
  const filteredLandings = activeInbounds.filter((i) =>
    !landingSearch.trim()
      ? true
      : i.name.toLowerCase().includes(landingSearch.trim().toLowerCase()),
  );

  const tabs: Array<{ key: ChainTab; label: string }> = [
    { key: "list", label: `链式列表 (${chainSubs.length})` },
    { key: "create", label: editingSub ? "编辑链式" : "新建链式" },
  ];

  return (
    <AnimatedPage className="space-y-3.5 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="L7 客户端代理套代理（dialer-proxy / detour）：用搬瓦工 / DMIT / 9929 等优化线路机带家宽双 ISP 落地，服务器免开转发端口"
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
                    ? "还没有配置链式代理。点击右上角「新建链式代理」，将优化线路机与家宽/AI 落地机一键串联"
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
                      <div className="flex items-center gap-1.5">
                        <RowActionButton onPress={() => startEdit(sub)}>
                          <span className="inline-flex items-center gap-1">
                            <Pencil className="h-3 w-3" />
                            编辑
                          </span>
                        </RowActionButton>
                        <RowActionButton
                          onPress={() => navigate("/subscription")}
                        >
                          获取订阅
                        </RowActionButton>
                        <RowActionButton onPress={() => void handleDelete(sub)}>
                          <span className="inline-flex items-center gap-1 text-danger">
                            <Trash2 className="h-3 w-3" />
                            {deletingId === sub.id ? "删除中..." : "删除"}
                          </span>
                        </RowActionButton>
                      </div>
                    </div>

                    {/* Visual chain pipeline */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-lg bg-surface-subtle/60 px-3 py-2 text-xs">
                      <span className="text-default-500">客户端</span>
                      <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                      <div className="flex flex-wrap items-center gap-1">
                        {relays.length > 0 ? (
                          relays.map((r) => (
                            <Chip
                              key={`rl-${r}`}
                              color="primary"
                              size="sm"
                              variant="flat"
                            >
                              前置: {r}
                            </Chip>
                          ))
                        ) : (
                          <Chip size="sm" variant="flat">
                            规则匹配前置
                          </Chip>
                        )}
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-default-400" />
                      <div className="flex flex-wrap items-center gap-1">
                        {landings.length > 0 ? (
                          landings.map((l) => (
                            <Chip
                              key={`ld-${l}`}
                              color="success"
                              size="sm"
                              variant="flat"
                            >
                              落地: {l}
                            </Chip>
                          ))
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
                ① 前置线路节点 ({relayNames.length})
              </Chip>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <Chip color="success" size="sm" variant="flat">
                ② 落地/家宽节点 ({landingNames.length})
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

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {/* Column 1: Relay / Line nodes */}
              <div className="space-y-2.5 rounded-xl border border-divider p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-primary">
                    ① 选择前置线路节点（CN2 GIA / 9929 / CMIN2 等）
                  </span>
                  <Chip color="primary" size="sm" variant="flat">
                    已选 {relayNames.length}
                  </Chip>
                </div>
                <Input
                  placeholder="搜索前置节点..."
                  size="sm"
                  value={relaySearch}
                  variant="bordered"
                  onChange={(e) => setRelaySearch(e.target.value)}
                />
                <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                  {filteredRelays.map((item) => {
                    const picked = relayNames.includes(item.name);

                    return (
                      <button
                        key={`r-${item.id}`}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                          picked
                            ? "border-primary bg-primary/10 font-medium text-primary"
                            : "border-divider/70 hover:bg-default-100/60"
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
                        <span className="truncate">{item.name}</span>
                        <span className="ml-2 shrink-0 font-mono text-[10px] text-default-400">
                          {item.reuse443
                            ? "443复用"
                            : item.protocol.toUpperCase()}
                        </span>
                      </button>
                    );
                  })}
                  {activeInbounds.length === 0 && (
                    <div className="py-8 text-center text-xs text-default-400">
                      暂无可用节点，请先在「节点」页创建或导入节点
                    </div>
                  )}
                </div>
              </div>

              {/* Column 2: Landing / Residential ISP nodes */}
              <div className="space-y-2.5 rounded-xl border border-divider p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-success-700 dark:text-success">
                    ② 选择落地出口节点（原生家宽 / 双 ISP / AI 解锁机）
                  </span>
                  <Chip color="success" size="sm" variant="flat">
                    已选 {landingNames.length}
                  </Chip>
                </div>
                <Input
                  placeholder="搜索落地节点..."
                  size="sm"
                  value={landingSearch}
                  variant="bordered"
                  onChange={(e) => setLandingSearch(e.target.value)}
                />
                <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                  {filteredLandings.map((item) => {
                    const picked = landingNames.includes(item.name);

                    return (
                      <button
                        key={`l-${item.id}`}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                          picked
                            ? "border-success bg-success/10 font-medium text-success-700 dark:text-success"
                            : "border-divider/70 hover:bg-default-100/60"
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
                        <span className="truncate">{item.name}</span>
                        <span className="ml-2 flex shrink-0 items-center gap-1">
                          {(item.tags ?? []).slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="rounded bg-default-100 px-1.5 py-0.5 text-[10px] text-default-600"
                            >
                              {t}
                            </span>
                          ))}
                        </span>
                      </button>
                    );
                  })}
                  {activeInbounds.length === 0 && (
                    <div className="py-8 text-center text-xs text-default-400">
                      暂无可用落地节点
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
                  AI 与流媒体解锁一键体检（自动为落地节点打标）
                </span>
              </div>
              <span className="text-xs text-default-400">
                实时由目标服务器 Agent 发起探测：OpenAI / Claude / Gemini /
                Netflix / TikTok / YouTube
              </span>
            </div>

            {nodes.length === 0 ? (
              <p className="text-xs text-default-400">
                还没有在线服务器，请先在「服务器」页添加并上线 Agent。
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
    </AnimatedPage>
  );
}
