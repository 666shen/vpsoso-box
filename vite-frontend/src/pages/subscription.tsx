import type {
  NodeGroupDraft,
  NodeGroupItem,
  RemoteSourceItem,
  SubPipeline,
  SubPreview,
  SubRuleGroup,
  SubTemplate,
  SubTemplateSlot,
  SubscriptionDraft,
  SubscriptionItem,
} from "@/api";
import type { InboundApiItem } from "@/api/types";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  GitBranch,
  Layers,
  LayoutTemplate,
  Pencil,
  QrCode,
  Server,
} from "lucide-react";

import {
  deleteNodeGroup,
  deleteSubscription,
  getInboundList,
  getNodeGroups,
  getRemoteSources,
  getSubTemplates,
  getSubscriptionAudit,
  getSubscriptions,
  type SubAuditEntry,
  orderNodeGroups,
  orderSubscriptions,
  previewNodeGroup,
  previewSubscription,
  resetSubscription,
  resetSubscriptionTraffic,
  saveNodeGroup,
  saveSubscription,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { SubTrafficStats } from "@/components/lazy-charts";
import {
  EmptyHint,
  PageHeader,
  PageTabs,
  PageToolbar,
  RowActionButton,
  ToolbarButton,
} from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { QrImage, copyText, panelOrigin } from "@/pages/inbound/share";
import { RemoteSourcesSection } from "@/pages/inbound/sources";
import { SubClientGrid } from "@/pages/subscription/client-grid";
import {
  EditorTabs,
  QuickPickRow,
  Section,
  Segmented,
  ToggleRow,
} from "@/pages/subscription/controls";
import {
  EMPTY_GROUP_OPTIONS,
  NodeGroupEditor,
  NodeGroupList,
  groupDraftFrom,
} from "@/pages/subscription/node-groups";
import {
  TEMPLATE_SLOTS,
  TemplateGroups,
  TemplatesModal,
  slotLabel,
} from "@/pages/subscription/templates";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Checkbox } from "@/shadcn-bridge/heroui/checkbox";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Switch } from "@/shadcn-bridge/heroui/switch";
import { formatTraffic } from "@/utils/traffic";

const modalBase = "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden";

const EMPTY_PIPELINE: SubPipeline = {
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
  regionGroups: false,
  chainLanding: "",
  chainRelay: "",
  rules: false,
  ruleGroups: [],
  chainLandingNames: [],
  chainRelayNames: [],
  chainLandingSources: [],
  chainRelaySources: [],
  chainLandingOwn: false,
  chainNoneNames: [],
  chainHideRelays: false,
  chainSourceFilters: {},
  chainDropUnused: false,
  script: "",
  templates: {},
  infoNodes: false,
};

function isChainSub(s: SubscriptionItem): boolean {
  const o = s.options;

  if (!o) return false;

  return Boolean(
    (o.chainRelayNames && o.chainRelayNames.length > 0) ||
      (o.chainLandingNames && o.chainLandingNames.length > 0) ||
      (o.chainRelay && o.chainRelay.trim()) ||
      (o.chainLanding && o.chainLanding.trim()),
  );
}

function toDateInput(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fromDateInput(value: string): number {
  if (!value) return 0;
  const [y, m, d] = value.split("-").map(Number);

  return new Date(y, m - 1, d, 23, 59, 59).getTime();
}

function expiryLabel(ms: number): string {
  if (!ms) return "永不过期";
  const days = Math.ceil((ms - Date.now()) / 86400000);

  if (days <= 0) return `${toDateInput(ms)} 已过期`;

  return `${toDateInput(ms)} 到期 · 剩 ${days} 天`;
}

function UsageBar({ s, track }: { s: SubscriptionItem; track: string }) {
  const used = s.uploadBytes + s.downloadBytes;
  const pct = s.trafficLimit ? Math.min(100, (used / s.trafficLimit) * 100) : 0;
  const tone =
    pct >= 100 ? "bg-danger" : pct >= 90 ? "bg-warning" : "bg-foreground";

  return (
    <div className={`h-[3px] overflow-hidden rounded-full ${track}`}>
      <div
        className={`h-full rounded-full ${tone}`}
        style={{ width: `${Math.max(2, pct)}%` }}
      />
    </div>
  );
}

type EditorStep = "nodes" | "rules" | "quota";

interface Draft extends SubscriptionDraft {
  expire: string;
  limitGB: string;
  // Direct node selection state (seamlessly synced to a backing NodeGroup on save)
  nodeMode: "all" | "pick";
  pickedInboundIds: number[];
  pickedSourceIds: number[];
  addFlag: boolean;
  dedupe: boolean;
  /** Preserves original dedicated group id if editing a subscription with its own group. */
  dedicatedGroupId?: number;
}

const GB = 1024 ** 3;

function gbText(bytes: number): string {
  if (!bytes) return "";
  const v = bytes / GB;

  return String(Number.isInteger(v) ? v : Number(v.toFixed(2)));
}

function draftFrom(
  s?: SubscriptionItem,
  groups: NodeGroupItem[] = [],
  ruleGroups: SubRuleGroup[] = [],
): Draft {
  if (!s) {
    return {
      name: "",
      kind: "share",
      groupIds: [],
      options: {
        ...EMPTY_PIPELINE,
        rules: true,
        regionGroups: true,
        ruleGroups: ruleGroups.map((g) => g.key),
      },
      expireTime: 0,
      expire: "",
      enabled: true,
      remark: "",
      trafficLimit: 0,
      limitGB: "",
      resetDay: 0,
      nodeMode: "all",
      pickedInboundIds: [],
      pickedSourceIds: [],
      addFlag: true,
      dedupe: true,
    };
  }

  const linkedGroups = (s.groupIds ?? [])
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is NodeGroupItem => Boolean(g));
  const primary = linkedGroups[0];
  const isDedicated =
    linkedGroups.length === 1 &&
    primary &&
    primary.subscriptions.every((ref) => ref.id === s.id);
  const allMode =
    linkedGroups.length === 0 || linkedGroups.some((g) => g.sourceAll);
  const pickedInboundIds = Array.from(
    new Set(linkedGroups.flatMap((g) => g.inboundIds ?? [])),
  );
  const pickedSourceIds = Array.from(
    new Set(linkedGroups.flatMap((g) => g.sourceIds ?? [])),
  );

  return {
    id: s.id,
    name: s.name,
    kind: s.kind,
    groupIds: s.groupIds ?? [],
    options: { ...EMPTY_PIPELINE, ...s.options },
    expireTime: s.expireTime,
    expire: toDateInput(s.expireTime),
    enabled: s.enabled,
    remark: s.remark,
    trafficLimit: s.trafficLimit,
    limitGB: gbText(s.trafficLimit),
    resetDay: s.resetDay,
    nodeMode: allMode ? "all" : "pick",
    pickedInboundIds,
    pickedSourceIds,
    addFlag: Boolean(primary?.options?.addFlag),
    dedupe: Boolean(primary?.options?.dedupe),
    dedicatedGroupId: isDedicated ? primary.id : undefined,
  };
}

function toSubPayload(d: Draft, groupIds: number[]): SubscriptionDraft {
  const gb = Number(d.limitGB);

  return {
    ...(d.id ? { id: d.id } : {}),
    name: d.name,
    kind: "share",
    groupIds,
    options: d.options,
    expireTime: fromDateInput(d.expire),
    enabled: d.enabled,
    remark: d.remark,
    trafficLimit: gb > 0 ? Math.round(gb * GB) : 0,
    resetDay: d.resetDay,
  };
}

function SubscriptionEditor({
  draft,
  setDraft,
  inbounds,
  sources,
  ruleGroups,
  templates,
  saving,
  onSave,
  onClose,
  onGoChain,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  inbounds: InboundApiItem[];
  sources: RemoteSourceItem[];
  ruleGroups: SubRuleGroup[];
  templates: SubTemplate[];
  saving: boolean;
  onSave: () => void;
  onClose: () => void;
  onGoChain: () => void;
}) {
  const [step, setStep] = useState<EditorStep>("nodes");
  const [nodeSearch, setNodeSearch] = useState("");
  const [preview, setPreview] = useState<SubPreview | null>(null);
  const [previewKind, setPreviewKind] = useState<SubTemplateSlot | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const o = draft.options;
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setPreview(null);
  };
  const setOpts = (patch: Partial<SubPipeline>) => {
    setDraft({ ...draft, options: { ...o, ...patch } });
    setPreview(null);
  };

  const picked = o.templates ?? {};
  const templateOn = Object.values(picked).some(Boolean);
  const setTemplate = (kind: SubTemplateSlot, id: number) =>
    setOpts({ templates: { ...picked, [kind]: id || undefined } });

  const activeInbounds = useMemo(
    () => inbounds.filter((i) => i.enabled && !(i.external && i.relayOnly)),
    [inbounds],
  );

  const filteredInbounds = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();

    if (!q) return activeInbounds;

    return activeInbounds.filter((i) =>
      `${i.name} ${i.nodeName} ${i.protocol}`.toLowerCase().includes(q),
    );
  }, [activeInbounds, nodeSearch]);

  const toggleInbound = (id: number) => {
    const next = draft.pickedInboundIds.includes(id)
      ? draft.pickedInboundIds.filter((x) => x !== id)
      : [...draft.pickedInboundIds, id];

    set({ pickedInboundIds: next });
  };

  const toggleSource = (id: number) => {
    const next = draft.pickedSourceIds.includes(id)
      ? draft.pickedSourceIds.filter((x) => x !== id)
      : [...draft.pickedSourceIds, id];

    set({ pickedSourceIds: next });
  };

  const selectedCountLabel =
    draft.nodeMode === "all"
      ? `全部 (${activeInbounds.length})`
      : `${draft.pickedInboundIds.length + draft.pickedSourceIds.length}`;

  const runPreview = async () => {
    setPreviewing(true);
    try {
      const grpRes = await previewNodeGroup({
        name: draft.name.trim() || "preview",
        sourceAll: draft.nodeMode === "all",
        inboundIds: draft.nodeMode === "all" ? [] : draft.pickedInboundIds,
        sourceIds: draft.nodeMode === "all" ? [] : draft.pickedSourceIds,
        options: {
          ...EMPTY_GROUP_OPTIONS,
          addFlag: draft.addFlag,
          dedupe: draft.dedupe,
        },
      });

      if (grpRes.code !== 0 || !grpRes.data) {
        toast.error(grpRes.msg || "预览失败");

        return;
      }

      let templatesPreview: SubPreview["templates"] = undefined;

      if (draft.groupIds.length > 0 && templateOn) {
        const subRes = await previewSubscription(
          toSubPayload(draft, draft.groupIds),
        );

        if (subRes.code === 0 && subRes.data?.templates) {
          templatesPreview = subRes.data.templates;
        }
      }

      setPreview({
        items: grpRes.data.items ?? [],
        total: grpRes.data.total ?? 0,
        dropped: grpRes.data.dropped ?? 0,
        templates: templatesPreview,
      });
    } finally {
      setPreviewing(false);
    }
  };

  useEffect(() => {
    if (step === "quota" && !preview && !previewing) {
      void runPreview();
    }
  }, [step, preview]);

  return (
    <>
      <ModalHeader>
        <h2 className="text-lg font-bold">
          {draft.id ? "编辑订阅" : "新建订阅"}
        </h2>
      </ModalHeader>
      <ModalBody className="min-h-[min(64vh,34rem)] space-y-4">
        <div className="sticky top-0 z-10">
          <EditorTabs
            tabs={[
              { key: "nodes", label: "① 选节点", badge: selectedCountLabel },
              {
                key: "rules",
                label: "② 分流规则",
                badge: o.rules || templateOn ? "已开" : "",
              },
              { key: "quota", label: "③ 配额与预览" },
            ]}
            value={step}
            onChange={(v) => setStep(v as EditorStep)}
          />
        </div>

        {step === "nodes" && (
          <div className="space-y-4">
            <Input
              label="订阅名称"
              placeholder="例如：我的主力订阅 / 手机专用"
              value={draft.name}
              variant="bordered"
              onChange={(e) => set({ name: e.target.value })}
            />

            <Section
              hint="每个订阅拥有独立链接与凭据；可直接勾选全部节点，或自由挑选自建/导入节点"
              title="包含的节点"
            >
              <Segmented
                options={[
                  ["all", `全部节点 (${activeInbounds.length})`],
                  ["pick", "自选节点"],
                ]}
                value={draft.nodeMode}
                onChange={(v) => set({ nodeMode: v as "all" | "pick" })}
              />

              {draft.nodeMode === "pick" && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-[180px] flex-1">
                      <Input
                        placeholder="搜索节点名称、服务器或协议..."
                        size="sm"
                        value={nodeSearch}
                        variant="bordered"
                        onChange={(e) => setNodeSearch(e.target.value)}
                      />
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        className="text-primary hover:underline"
                        type="button"
                        onClick={() =>
                          set({
                            pickedInboundIds: activeInbounds.map((i) => i.id),
                          })
                        }
                      >
                        全选节点
                      </button>
                      <button
                        className="text-default-500 hover:underline"
                        type="button"
                        onClick={() =>
                          set({ pickedInboundIds: [], pickedSourceIds: [] })
                        }
                      >
                        清空
                      </button>
                    </div>
                  </div>

                  <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-divider p-2">
                    {filteredInbounds.map((item) => {
                      const checked = draft.pickedInboundIds.includes(item.id);

                      return (
                        <button
                          key={item.id}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                            checked
                              ? "border-primary bg-primary/10"
                              : "border-transparent hover:bg-default-100/70"
                          }`}
                          type="button"
                          onClick={() => toggleInbound(item.id)}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-foreground">
                              {item.name}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                              {item.external ? (
                                <span className="inline-flex items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-warning-800 dark:text-warning">
                                  <Download className="h-2.5 w-2.5" />
                                  外部导入
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-primary">
                                  <Server className="h-2.5 w-2.5" />
                                  自建 · {item.nodeName}
                                </span>
                              )}
                              <span className="font-mono text-default-400">
                                {item.protocol.toUpperCase()}
                              </span>
                            </div>
                          </div>
                          <Checkbox
                            isSelected={checked}
                            onValueChange={() => toggleInbound(item.id)}
                          />
                        </button>
                      );
                    })}
                    {filteredInbounds.length === 0 && (
                      <p className="py-6 text-center text-xs text-default-400">
                        暂无可选节点，请先在左侧「节点」页创建或导入
                      </p>
                    )}
                  </div>

                  {sources.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-default-600">
                        外部订阅源（可选）
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {sources.map((src) => {
                          const on = draft.pickedSourceIds.includes(src.id);

                          return (
                            <button
                              key={src.id}
                              className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                                on
                                  ? "border-primary bg-primary/10 font-medium text-primary"
                                  : "border-divider text-default-600 hover:border-primary/40"
                              }`}
                              type="button"
                              onClick={() => toggleSource(src.id)}
                            >
                              {src.name} ({src.nodeCount})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Section>

            <Section title="节点整理">
              <ToggleRow
                hint="根据节点地区自动在名称前加上国旗 Emoji（如 🇺🇸 / 🇭🇰）"
                id="sub-add-flag"
                label="自动添加地区国旗"
                value={draft.addFlag}
                onChange={(addFlag) => set({ addFlag })}
              />
              <ToggleRow
                hint="自动去除地址与端口完全相同的重复节点"
                id="sub-dedupe"
                label="自动去重"
                value={draft.dedupe}
                onChange={(dedupe) => set({ dedupe })}
              />
            </Section>
          </div>
        )}

        {step === "rules" && (
          <div className="space-y-4">
            <Section
              hint="为 Mihomo / Clash Verge、sing-box (1.12+)、Surge、Shadowrocket、Loon、Quantumult X 自动下发分流规则；国内直连、境外与 AI/流媒体按需分流"
              title="智能分流规则"
            >
              <ToggleRow
                hint="推荐开启：自动生成国内直连 + 境外代理 + 下方勾选的策略分组"
                id="sub-rules"
                label="开启智能分流规则"
                value={o.rules}
                onChange={(rules) =>
                  setOpts(
                    rules && !o.rules && o.ruleGroups.length === 0
                      ? { rules, ruleGroups: ruleGroups.map((g) => g.key) }
                      : { rules },
                  )
                }
              />
              <ToggleRow
                disabled={o.rules}
                hint={
                  o.rules
                    ? "开启智能分流后已自动包含地区自动测速分组"
                    : "在客户端内按地区自动生成测速选择组"
                }
                id="sub-groups"
                label="按地区自动分组"
                value={o.rules || o.regionGroups}
                onChange={(regionGroups) => setOpts({ regionGroups })}
              />

              {o.rules && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-xs font-medium text-foreground">
                    启用的分流策略组
                  </p>
                  <p className="text-xs text-default-500">
                    AI 服务默认美国，微软 / 苹果 /
                    游戏默认直连，广告拦截默认拦截
                  </p>
                  <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3">
                    {ruleGroups.map((g) => (
                      <Checkbox
                        key={g.key}
                        isSelected={o.ruleGroups.includes(g.key)}
                        onValueChange={(on) =>
                          setOpts({
                            ruleGroups: on
                              ? [...o.ruleGroups, g.key]
                              : o.ruleGroups.filter((x) => x !== g.key),
                          })
                        }
                      >
                        <span className="text-sm">{g.name}</span>
                      </Checkbox>
                    ))}
                  </div>
                </div>
              )}
            </Section>

            <Section
              collapsible
              defaultOpen={templateOn}
              summary={
                templateOn ? "已指定自定义模板" : "未启用（使用内置分流）"
              }
              title="高级：使用自定义客户端模板"
            >
              {templates.length === 0 ? (
                <p className="text-xs text-default-500">
                  还没有自定义模板，可在订阅页右上角「模板」中添加 Mihomo /
                  sing-box / Surge 骨架模板。
                </p>
              ) : (
                <div className="space-y-2">
                  {TEMPLATE_SLOTS.map(([kind, label, format]) => {
                    const options = templates.filter((t) => t.kind === format);

                    return (
                      <div
                        key={kind}
                        className="grid grid-cols-[7.5rem_1fr] items-center gap-2"
                      >
                        <label className="text-sm" htmlFor={`sub-tpl-${kind}`}>
                          {label}
                        </label>
                        <select
                          className="block h-9 w-full rounded-lg border border-divider bg-background px-2 text-sm disabled:opacity-50"
                          disabled={options.length === 0}
                          id={`sub-tpl-${kind}`}
                          value={picked[kind] ?? 0}
                          onChange={(e) =>
                            setTemplate(kind, Number(e.target.value))
                          }
                        >
                          <option value={0}>
                            {options.length === 0
                              ? "没有这种格式的模板"
                              : "不使用模板（内置规则）"}
                          </option>
                          {options.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </Section>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-primary/35 bg-primary/5 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-default-600">
                <GitBranch className="h-4 w-4 shrink-0 text-primary" />
                <span>
                  需要「前置线路机 →
                  落地家宽」链式代理订阅？请前往左侧「链式代理」专属工作台配置。
                </span>
              </div>
              <Button
                color="primary"
                size="sm"
                variant="flat"
                onPress={() => {
                  onClose();
                  onGoChain();
                }}
              >
                去链式代理 →
              </Button>
            </div>
          </div>
        )}

        {step === "quota" && (
          <div className="space-y-4">
            <Section title="有效期与流量限额">
              <div className="space-y-1">
                <label className="text-sm font-medium" htmlFor="sub-expire">
                  到期日期
                </label>
                <QuickPickRow
                  picks={[30, 90, 365].map((d) => ({
                    label: d === 365 ? "1年" : `${d}天`,
                    onPick: () =>
                      set({ expire: toDateInput(Date.now() + d * 86400000) }),
                  }))}
                >
                  <input
                    className="block h-10 w-full appearance-none rounded-lg border border-divider bg-background px-2 text-left text-sm"
                    id="sub-expire"
                    type="date"
                    value={draft.expire}
                    onChange={(e) => set({ expire: e.target.value })}
                  />
                </QuickPickRow>
                <p className="text-xs text-default-500">
                  {draft.expire
                    ? "到期当天 23:59 自动断开"
                    : "留空表示永不过期"}
                </p>
              </div>

              <div className="space-y-1">
                <label className="text-sm font-medium" htmlFor="sub-limit">
                  流量上限
                </label>
                <QuickPickRow
                  picks={[50, 100, 500].map((g) => ({
                    label: `${g}G`,
                    onPick: () => set({ limitGB: String(g) }),
                  }))}
                >
                  <input
                    className="block h-10 w-full rounded-lg border border-divider bg-background px-2 pr-9 text-sm"
                    id="sub-limit"
                    inputMode="decimal"
                    placeholder="不限"
                    value={draft.limitGB}
                    onChange={(e) =>
                      set({ limitGB: e.target.value.replace(/[^\d.]/g, "") })
                    }
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-default-500">
                    GB
                  </span>
                </QuickPickRow>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <label className="text-sm" htmlFor="sub-reset-day">
                    每月重置日
                  </label>
                  <select
                    className="h-9 rounded-lg border border-divider bg-background px-2 text-sm"
                    id="sub-reset-day"
                    value={draft.resetDay}
                    onChange={(e) => set({ resetDay: Number(e.target.value) })}
                  >
                    <option value={0}>不自动重置</option>
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={d}>
                        每月 {d} 号
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <Input
                label="备注（可选）"
                placeholder="例如：给家人手机用"
                value={draft.remark}
                variant="bordered"
                onChange={(e) => set({ remark: e.target.value })}
              />

              <ToggleRow
                hint="在客户端节点列表最前面显示到期日期与剩余流量提示节点"
                id="sub-info-nodes"
                label="在节点列表显示到期和流量"
                value={!!o.infoNodes}
                onChange={(infoNodes) => setOpts({ infoNodes })}
              />
            </Section>

            <Section title="当前订阅节点预览">
              {previewing ? (
                <p className="py-4 text-center text-xs text-default-400">
                  正在生成节点预览...
                </p>
              ) : preview ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-default-500">
                    <span>共 {preview.items.length} 个下发节点</span>
                    <button
                      className="text-primary hover:underline"
                      type="button"
                      onClick={() => void runPreview()}
                    >
                      刷新预览
                    </button>
                  </div>
                  {preview.items.length === 0 ? (
                    <p className="py-4 text-center text-xs text-default-400">
                      当前条件下暂无可下发节点，请回到「①
                      选节点」确认已启用节点或订阅源
                    </p>
                  ) : (
                    <div className="max-h-48 divide-y divide-divider overflow-y-auto rounded-lg border border-divider text-xs">
                      {preview.items.map((item, idx) => (
                        <div
                          key={`${item.name}-${idx}`}
                          className="flex items-center justify-between gap-2 px-3 py-1.5"
                        >
                          <span className="truncate font-medium text-foreground">
                            {item.name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-default-400">
                            {item.protocol.toUpperCase()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {Object.keys(preview.templates ?? {}).length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          Object.keys(
                            preview.templates ?? {},
                          ) as SubTemplateSlot[]
                        ).map((k) => (
                          <Button
                            key={k}
                            size="sm"
                            variant={previewKind === k ? "flat" : "bordered"}
                            onPress={() =>
                              setPreviewKind(previewKind === k ? null : k)
                            }
                          >
                            {slotLabel(k)} 策略组
                          </Button>
                        ))}
                      </div>
                      {previewKind && preview.templates?.[previewKind] && (
                        <TemplateGroups
                          groups={preview.templates[previewKind].groups ?? []}
                          warnings={preview.templates[previewKind].warnings}
                        />
                      )}
                    </div>
                  )}
                </div>
              ) : null}
            </Section>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="light" onPress={onClose}>
          取消
        </Button>
        <Button color="primary" isLoading={saving} onPress={onSave}>
          {draft.id ? "保存订阅" : "创建订阅"}
        </Button>
      </ModalFooter>
    </>
  );
}

const PAGE = "subscription";

export default function SubscriptionPage() {
  const navigate = useNavigate();
  const [subTab, setSubTab] = useState<"subs" | "sources">("subs");
  const [loading, setLoading] = useState(() => !pageCached(PAGE));
  const [subs, setSubs] = useCachedState<SubscriptionItem[]>(PAGE, "subs", []);
  const [regions, setRegions] = useCachedState<string[]>(PAGE, "regions", []);
  const [ruleGroups, setRuleGroups] = useCachedState<SubRuleGroup[]>(
    PAGE,
    "ruleGroups",
    [],
  );
  const [inbounds, setInbounds] = useCachedState<InboundApiItem[]>(
    PAGE,
    "inbounds",
    [],
  );
  const [sources, setSources] = useCachedState<RemoteSourceItem[]>(
    PAGE,
    "sources",
    [],
  );
  const [groups, setGroups] = useCachedState<NodeGroupItem[]>(
    PAGE,
    "groups",
    [],
  );
  const [groupDraft, setGroupDraft] = useState<NodeGroupDraft | null>(null);
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<SubscriptionItem | null>(null);
  const [detailTab, setDetailTab] = useState<"import" | "traffic" | "audit">(
    "import",
  );
  const [auditEntries, setAuditEntries] = useState<SubAuditEntry[]>([]);
  const [auditUnique24h, setAuditUnique24h] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);

  const loadSubAudit = useCallback(async (subId: number) => {
    setAuditLoading(true);
    try {
      const res = await getSubscriptionAudit(subId);

      if (res.code === 0 && res.data) {
        setAuditEntries(res.data.entries ?? []);
        setAuditUnique24h(res.data.uniqueIp24h ?? 0);
      }
    } finally {
      setAuditLoading(false);
    }
  }, []);
  const [qrFor, setQrFor] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<"reset" | "delete" | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);
  const [resettingTraffic, setResettingTraffic] = useState(false);
  const [templates, setTemplates] = useCachedState<SubTemplate[]>(
    PAGE,
    "templates",
    [],
  );
  const [templatesOpen, setTemplatesOpen] = useState(false);

  useEffect(() => {
    if (!detail) setDetailTab("import");
  }, [detail]);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await getSubTemplates();

      if (res.code === 0) setTemplates(res.data ?? []);
    } catch {}
  }, []);

  const load = useCallback(async () => {
    try {
      const [subRes, inRes, srcRes, groupRes] = await Promise.all([
        getSubscriptions(),
        getInboundList(),
        getRemoteSources(),
        getNodeGroups(),
      ]);

      if (srcRes.code === 0) setSources(srcRes.data ?? []);
      if (groupRes.code === 0) setGroups(groupRes.data?.items ?? []);

      if (subRes.code === 0 && subRes.data) {
        setSubs(subRes.data.items ?? []);
        setRegions(subRes.data.regions ?? []);
        setRuleGroups(subRes.data.ruleGroups ?? []);
        markPageCached(PAGE);
      } else {
        toast.error(subRes.msg || "加载订阅失败");
      }
      if (inRes.code === 0) setInbounds(inRes.data ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadTemplates();
  }, [load, loadTemplates]);

  const url = (s: SubscriptionItem, format = "") =>
    `${panelOrigin()}${s.path}${format ? `?format=${format}` : ""}`;

  const showResult = (msg: string | undefined, ok: string) => {
    if (msg && msg !== "操作成功") toast(msg, { icon: "⚠️" });
    else toast.success(ok);
  };

  const save = async () => {
    if (!draft) return;
    const trimmed = draft.name.trim();

    if (!trimmed) {
      toast.error("请填写订阅名称");

      return;
    }
    if (
      draft.nodeMode === "pick" &&
      draft.pickedInboundIds.length === 0 &&
      draft.pickedSourceIds.length === 0
    ) {
      toast.error(
        "自选模式下请至少勾选 1 个节点或订阅源，或切换为「全部节点」",
      );

      return;
    }

    setSaving(true);
    try {
      // Automatically create or update the backing NodeGroup so users never
      // have to juggle a separate "Node Groups" tab for normal subscriptions.
      const existingGroup = draft.dedicatedGroupId
        ? groups.find((g) => g.id === draft.dedicatedGroupId)
        : undefined;
      const grpRes = await saveNodeGroup({
        ...(existingGroup ? { id: existingGroup.id } : {}),
        name: existingGroup?.name || `订阅·${trimmed}`,
        sourceAll: draft.nodeMode === "all",
        inboundIds: draft.nodeMode === "all" ? [] : draft.pickedInboundIds,
        sourceIds: draft.nodeMode === "all" ? [] : draft.pickedSourceIds,
        options: {
          ...EMPTY_GROUP_OPTIONS,
          ...(existingGroup?.options ?? {}),
          addFlag: draft.addFlag,
          dedupe: draft.dedupe,
        },
      });

      if (grpRes.code !== 0 || !grpRes.data?.id) {
        toast.error(grpRes.msg || "保存节点选择失败");

        return;
      }

      const res = await saveSubscription(
        toSubPayload({ ...draft, name: trimmed }, [grpRes.data.id]),
      );

      if (res.code !== 0) {
        toast.error(res.msg || "保存失败");

        return;
      }
      showResult(
        res.msg,
        draft.id ? "订阅已保存" : "订阅已创建，点击「复制链接」即可导入客户端",
      );
      setDraft(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (s: SubscriptionItem) => {
    setToggling(s.id);
    try {
      const res = await saveSubscription(
        toSubPayload(
          { ...draftFrom(s, groups, ruleGroups), enabled: !s.enabled },
          s.groupIds ?? [],
        ),
      );

      if (res.code !== 0) toast.error(res.msg || "操作失败");
      else showResult(res.msg, s.enabled ? "已停用" : "已启用");
      await load();
    } finally {
      setToggling(null);
    }
  };

  const moveGroup = async (a: number, b: number) => {
    const next = [...groups];
    const i = next.findIndex((g) => g.id === a);
    const j = next.findIndex((g) => g.id === b);

    if (i < 0 || j < 0) return;
    [next[i], next[j]] = [next[j], next[i]];
    setGroups(next);
    const res = await orderNodeGroups(next.map((g) => g.id));

    if (res.code !== 0) {
      toast.error(res.msg || "排序失败");
      await load();
    }
  };

  const moveSub = async (a: number, b: number) => {
    const next = [...subs];
    const i = next.findIndex((s) => s.id === a);
    const j = next.findIndex((s) => s.id === b);

    if (i < 0 || j < 0) return;
    [next[i], next[j]] = [next[j], next[i]];
    setSubs(next);
    const res = await orderSubscriptions(next.map((s) => s.id));

    if (res.code !== 0) {
      toast.error(res.msg || "排序失败");
      await load();
    }
  };

  const resetTraffic = async () => {
    if (!detail) return;
    setResettingTraffic(true);
    try {
      const res = await resetSubscriptionTraffic(detail.id);

      if (res.code !== 0 || !res.data) {
        toast.error(res.msg || "操作失败");

        return;
      }
      toast.success(detail.overQuota ? "流量已重置，已恢复连接" : "流量已重置");
      setDetail(res.data);
      await load();
    } finally {
      setResettingTraffic(false);
    }
  };

  const runConfirm = async () => {
    if (!detail || !confirm) return;
    setSaving(true);
    try {
      const res =
        confirm === "reset"
          ? await resetSubscription(detail.id)
          : await deleteSubscription(detail.id);

      if (res.code !== 0) {
        toast.error(res.msg || "操作失败");

        return;
      }
      // Clean up auto-created dedicated group on delete
      if (confirm === "delete" && detail.groupIds?.length === 1) {
        const g = groups.find((x) => x.id === detail.groupIds[0]);

        if (
          g &&
          (g.name.startsWith("订阅·") || g.name.startsWith("链式·")) &&
          g.subscriptions.filter((ref) => ref.id !== detail.id).length === 0
        ) {
          await deleteNodeGroup(g.id).catch(() => {});
        }
      }
      showResult(
        res.msg,
        confirm === "reset" ? "已重置，旧链接立即失效" : "已删除",
      );
      setConfirm(null);
      setDetail(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <PageLoadingState message="正在加载..." />;

  const q = query.trim().toLowerCase();
  const shownSubs = q
    ? subs.filter((s) => `${s.name} ${s.remark}`.toLowerCase().includes(q))
    : subs;

  const stateChip = (s: SubscriptionItem) =>
    !s.enabled ? (
      <Chip size="sm" variant="flat">
        已停用
      </Chip>
    ) : (
      !s.active && (
        <Chip color="danger" size="sm" variant="flat">
          {s.overQuota ? "流量用完" : "已过期"}
        </Chip>
      )
    );

  const subTabs: Array<{
    key: "subs" | "sources";
    label: string;
    badge?: React.ReactNode;
  }> = [
    { key: "subs", label: "订阅列表", badge: subs.length || undefined },
    {
      key: "sources",
      label: "外部订阅源",
      badge: sources.some((s) => s.lastError) ? (
        <span className="text-danger">异常</span>
      ) : (
        sources.length || undefined
      ),
    },
  ];

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="一条链接自动适配 Clash / Mihomo、sing-box、Surge、Shadowrocket 等客户端；也支持在「外部订阅源」拉取第三方订阅合并分发"
        extra={
          <div className="-mb-3">
            <PageTabs tabs={subTabs} value={subTab} onChange={setSubTab} />
          </div>
        }
        title="订阅"
      />

      <TemplatesModal
        isOpen={templatesOpen}
        subscriptions={subs}
        templates={templates}
        onChanged={loadTemplates}
        onClose={() => setTemplatesOpen(false)}
      />

      {subTab === "sources" ? (
        <RemoteSourcesSection sources={sources} onChanged={() => void load()} />
      ) : (
        <>
          <PageToolbar
            placeholder="搜索订阅名称或备注"
            primary={{
              key: "create",
              label: "新建订阅",
              onPress: () => setDraft(draftFrom(undefined, groups, ruleGroups)),
            }}
            search={query}
            onSearch={setQuery}
          >
            <ToolbarButton onPress={() => setTemplatesOpen(true)}>
              <LayoutTemplate className="h-3.5 w-3.5" />
              客户端模板
              {templates.length > 0 && (
                <span className="tabular-nums text-default-400">
                  {templates.length}
                </span>
              )}
            </ToolbarButton>
            <ToolbarButton onPress={() => setGroupsModalOpen(true)}>
              <Layers className="h-3.5 w-3.5" />
              高级节点组
              {groups.length > 0 && (
                <span className="tabular-nums text-default-400">
                  {groups.length}
                </span>
              )}
            </ToolbarButton>
          </PageToolbar>

          {subs.length === 0 ? (
            <EmptyHint
              text={
                inbounds.length === 0
                  ? "还没有节点。先在左侧「节点」页搭建或导入节点，再回到这里一键生成订阅"
                  : "点击右上角「新建订阅」，直选节点并开启分流规则，一条链接适配全部客户端"
              }
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
              <div className="flex flex-col">
                {shownSubs.map((s, i) => {
                  const chain = isChainSub(s);

                  return (
                    <div
                      key={s.id}
                      className="list-row group flex cursor-pointer flex-wrap items-center gap-3 border-b border-divider px-3.5 py-3 transition-colors last:border-b-0 hover:bg-surface-subtle"
                      role="button"
                      tabIndex={0}
                      onClick={() => setDetail(s)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDetail(s);
                        }
                      }}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${s.active ? "bg-success" : s.enabled ? "bg-danger" : "bg-default-300"}`}
                      />

                      <div className="min-w-[180px] flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-foreground">
                            {s.name}
                          </span>
                          {chain && (
                            <Chip color="secondary" size="sm" variant="flat">
                              链式订阅
                            </Chip>
                          )}
                          {s.options?.rules && (
                            <Chip color="primary" size="sm" variant="flat">
                              智能分流
                            </Chip>
                          )}
                          {stateChip(s)}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-default-500">
                          {s.nodeCount} 个节点
                          {s.expireTime
                            ? ` · ${expiryLabel(s.expireTime)}`
                            : " · 永不过期"}
                          {s.remark ? ` · ${s.remark}` : ""}
                        </div>
                        {s.trafficLimit > 0 && (
                          <div className="mt-1.5 max-w-xs">
                            <UsageBar s={s} track="bg-default-100" />
                          </div>
                        )}
                      </div>

                      <div className="hidden w-36 shrink-0 text-right font-mono text-xs tabular-nums text-foreground sm:block">
                        {formatTraffic(s.uploadBytes + s.downloadBytes)}
                        <span className="text-default-400">
                          {s.trafficLimit
                            ? ` / ${formatTraffic(s.trafficLimit)}`
                            : " · 不限"}
                        </span>
                      </div>

                      <div
                        className="ml-auto flex shrink-0 items-center gap-1.5 sm:ml-0"
                        role="presentation"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="hidden items-center transition-opacity lg:flex lg:opacity-0 lg:group-hover:opacity-100">
                          <Button
                            isIconOnly
                            aria-label={`上移 ${s.name}`}
                            className="text-default-500"
                            isDisabled={i === 0}
                            size="sm"
                            title="上移"
                            variant="light"
                            onPress={() =>
                              void moveSub(s.id, shownSubs[i - 1].id)
                            }
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            isIconOnly
                            aria-label={`下移 ${s.name}`}
                            className="text-default-500"
                            isDisabled={i === shownSubs.length - 1}
                            size="sm"
                            title="下移"
                            variant="light"
                            onPress={() =>
                              void moveSub(s.id, shownSubs[i + 1].id)
                            }
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                        </span>

                        <RowActionButton
                          onPress={() => copyText(url(s), "订阅链接已复制")}
                        >
                          <span className="inline-flex items-center gap-1 text-primary">
                            <Copy className="h-3 w-3" />
                            复制链接
                          </span>
                        </RowActionButton>
                        <RowActionButton
                          onPress={() => {
                            setQrFor(null);
                            setDetail(s);
                          }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <QrCode className="h-3 w-3" />
                            客户端
                          </span>
                        </RowActionButton>
                        <RowActionButton
                          onPress={() =>
                            setDraft(draftFrom(s, groups, ruleGroups))
                          }
                        >
                          <span className="inline-flex items-center gap-1">
                            <Pencil className="h-3 w-3" />
                            编辑
                          </span>
                        </RowActionButton>

                        <span
                          className="flex pl-0.5"
                          title={
                            s.enabled
                              ? "已启用，点击停用订阅"
                              : "已停用，点击启用订阅"
                          }
                        >
                          <Switch
                            aria-label={`${s.enabled ? "停用" : "启用"} ${s.name}`}
                            isDisabled={toggling === s.id}
                            isSelected={s.enabled}
                            size="sm"
                            onValueChange={() => toggle(s)}
                          />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Detail: import into clients, QR code, traffic & reset/delete */}
      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(detail) && !confirm}
        placement="center"
        scrollBehavior="inside"
        size="lg"
        onOpenChange={(open) => !open && setDetail(null)}
      >
        <ModalContent>
          {(onClose) =>
            detail && (
              <>
                <ModalHeader closable className="flex flex-col gap-1">
                  <h2 className="break-all text-base font-semibold">
                    {detail.name}
                  </h2>
                  <p className="text-small font-normal text-default-500">
                    {detail.nodeCount} 个节点
                    {detail.expireTime
                      ? ` · ${expiryLabel(detail.expireTime)}`
                      : ""}
                  </p>
                </ModalHeader>
                <ModalBody className="space-y-3">
                  <div className="space-y-1.5 rounded-lg border border-divider px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm tabular-nums">
                        {formatTraffic(
                          detail.uploadBytes + detail.downloadBytes,
                        )}
                        <span className="text-default-500">
                          {detail.trafficLimit
                            ? ` / ${formatTraffic(detail.trafficLimit)}`
                            : " · 不限流量"}
                        </span>
                      </span>
                      <Button
                        className="h-7 min-w-0 px-2 text-xs"
                        isDisabled={
                          detail.uploadBytes + detail.downloadBytes === 0
                        }
                        isLoading={resettingTraffic}
                        size="sm"
                        variant="flat"
                        onPress={resetTraffic}
                      >
                        重置流量
                      </Button>
                    </div>
                    {detail.trafficLimit > 0 && (
                      <UsageBar s={detail} track="bg-default-200" />
                    )}
                    <p
                      className={`text-xs ${detail.overQuota ? "text-danger" : "text-default-500"}`}
                    >
                      {detail.overQuota
                        ? "流量已用完，已从服务器上断开"
                        : [
                            `↑ ${formatTraffic(detail.uploadBytes)} ↓ ${formatTraffic(detail.downloadBytes)}`,
                            `${new Date(detail.trafficSince).toLocaleDateString(undefined, { month: "numeric", day: "numeric" })} 起`,
                            detail.resetDay
                              ? `每月 ${detail.resetDay} 号重置`
                              : "不自动重置",
                          ].join(" · ")}
                    </p>
                  </div>
                  <Segmented
                    options={[
                      ["import", "客户端导入"],
                      ["traffic", "流量统计"],
                      ["audit", "拉取审计"],
                    ]}
                    value={detailTab}
                    onChange={(v) => {
                      const next = v as "import" | "traffic" | "audit";

                      setDetailTab(next);
                      if (next === "audit" && detail) {
                        void loadSubAudit(detail.id);
                      }
                    }}
                  />
                  {detailTab === "traffic" ? (
                    <SubTrafficStats id={detail.id} />
                  ) : detailTab === "audit" ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-divider bg-surface-subtle/40 px-3 py-2 text-xs">
                        <span>
                          近 24 小时独立拉取 IP：
                          <strong
                            className={`ml-1 tabular-nums ${
                              auditUnique24h >= 8
                                ? "text-danger"
                                : "text-foreground"
                            }`}
                          >
                            {auditUnique24h} 个
                          </strong>
                          {auditUnique24h >= 8 && (
                            <span className="ml-1.5 text-danger">
                              （疑似链接泄露，建议重置）
                            </span>
                          )}
                        </span>
                        <Button
                          size="sm"
                          variant="flat"
                          onPress={() => void loadSubAudit(detail.id)}
                        >
                          刷新
                        </Button>
                      </div>
                      {auditLoading ? (
                        <p className="py-6 text-center text-xs text-default-500">
                          加载拉取审计日志中...
                        </p>
                      ) : auditEntries.length === 0 ? (
                        <p className="py-6 text-center text-xs text-default-500">
                          暂无订阅拉取记录（客户端更新订阅后将自动记录 IP、UA
                          与格式）
                        </p>
                      ) : (
                        <div className="max-h-72 divide-y divide-divider overflow-y-auto rounded-lg border border-divider text-xs">
                          {auditEntries.map((entry, idx) => (
                            <div
                              key={`${entry.at}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-medium text-foreground">
                                    {entry.clientIp || "未知 IP"}
                                  </span>
                                  <Chip size="sm" variant="flat">
                                    {entry.format || "auto"}
                                  </Chip>
                                </div>
                                <div className="truncate text-[11px] text-default-500">
                                  {entry.userAgent || "未知客户端 UA"}
                                </div>
                              </div>
                              <span className="shrink-0 tabular-nums text-[11px] text-default-400">
                                {new Date(entry.at).toLocaleString()}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-primary">
                            通用智能订阅链接（推荐 · 单链接自动识别）
                          </span>
                          <span className="text-[11px] text-default-500">
                            支持 Clash / sing-box / 小火箭 / v2rayN / Hiddify /
                            Karing / Surge / Loon
                          </span>
                        </div>
                        <div className="flex gap-2">
                          <Button
                            className="flex-1"
                            color="primary"
                            size="sm"
                            startContent={<Copy className="h-3.5 w-3.5" />}
                            onPress={() =>
                              copyText(url(detail), "通用智能订阅链接已复制")
                            }
                          >
                            复制通用订阅链接（自动适配客户端）
                          </Button>
                          <Button
                            isIconOnly
                            aria-expanded={qrFor === detail.id}
                            aria-label="订阅二维码"
                            size="sm"
                            title="订阅二维码"
                            variant={qrFor === detail.id ? "flat" : "bordered"}
                            onPress={() =>
                              setQrFor((id) =>
                                id === detail.id ? null : detail.id,
                              )
                            }
                          >
                            <QrCode className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                      {qrFor === detail.id && (
                        <div className="flex flex-col items-center gap-2 py-2">
                          <QrImage text={url(detail)} />
                          <p className="text-xs text-default-400">
                            用客户端扫码导入（自动识别客户端格式）
                          </p>
                        </div>
                      )}
                      <SubClientGrid
                        configClients={Object.entries(
                          detail.options.templates ?? {},
                        )
                          .filter(([, id]) => id)
                          .map(([slot]) => slot)}
                        link={(format) => url(detail, format)}
                        name={detail.name}
                        rules={detail.options.rules}
                      />
                      <p className="rounded-lg border border-divider bg-default-50/70 px-3 py-2 text-[11px] leading-relaxed text-default-500">
                        💡 <strong>客户端格式提示：</strong>
                        <strong>v2rayN</strong>{" "}
                        请复制「通用」或「mihomo」订阅（不支持直接导入 sing-box
                        JSON 订阅）；<strong>NaïveProxy</strong> 节点请使用{" "}
                        <strong>sing-box / Karing / Hiddify</strong>{" "}
                        订阅或在「节点 → 分享」中扫码导入小火箭；纯{" "}
                        <strong>HTTP</strong> 代理节点不生成通用分享链接（可在
                        Clash / sing-box 中使用）。
                      </p>
                    </>
                  )}
                </ModalBody>
                <ModalFooter className="flex-wrap">
                  <Button
                    color="danger"
                    size="sm"
                    variant="light"
                    onPress={() => setConfirm("delete")}
                  >
                    删除
                  </Button>
                  <Button
                    color="warning"
                    size="sm"
                    variant="light"
                    onPress={() => setConfirm("reset")}
                  >
                    重置链接和凭据
                  </Button>
                  <Button
                    color="primary"
                    size="sm"
                    onPress={() => {
                      const s = detail;

                      onClose();
                      setDraft(draftFrom(s, groups, ruleGroups));
                    }}
                  >
                    编辑
                  </Button>
                </ModalFooter>
              </>
            )
          }
        </ModalContent>
      </Modal>

      {/* 3-Step Streamlined Subscription Editor */}
      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(draft)}
        placement="center"
        scrollBehavior="inside"
        size="2xl"
        onOpenChange={(open) => !open && setDraft(null)}
      >
        <ModalContent>
          {(onClose) =>
            draft && (
              <SubscriptionEditor
                draft={draft}
                inbounds={inbounds}
                ruleGroups={ruleGroups}
                saving={saving}
                setDraft={setDraft}
                sources={sources}
                templates={templates}
                onClose={onClose}
                onGoChain={() => navigate("/chain")}
                onSave={save}
              />
            )
          }
        </ModalContent>
      </Modal>

      {/* Advanced Node Groups Drawer/Modal (hidden from main tabs) */}
      <Modal
        classNames={{ base: modalBase }}
        isOpen={groupsModalOpen && !groupDraft}
        placement="center"
        scrollBehavior="inside"
        size="2xl"
        onOpenChange={(open) => !open && setGroupsModalOpen(false)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                <div>
                  <h2 className="text-base font-bold">
                    高级节点组（正则改名 / 脚本清洗）
                  </h2>
                  <p className="mt-0.5 text-xs font-normal text-default-500">
                    日常使用直接新建/编辑订阅即可；如需用正则批量改名、JS
                    脚本清洗或多订阅复用同一节点集合，可在此管理。
                  </p>
                </div>
              </ModalHeader>
              <ModalBody>
                <NodeGroupList
                  groups={groups}
                  onEdit={(g) => setGroupDraft(groupDraftFrom(g))}
                  onMove={(i, d) =>
                    void moveGroup(groups[i].id, groups[i + d].id)
                  }
                />
              </ModalBody>
              <ModalFooter>
                <Button
                  size="sm"
                  variant="flat"
                  onPress={() => setGroupDraft(groupDraftFrom())}
                >
                  新建节点组
                </Button>
                <Button size="sm" variant="light" onPress={onClose}>
                  关闭
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(groupDraft)}
        placement="center"
        scrollBehavior="inside"
        size="2xl"
        onOpenChange={(open) => !open && setGroupDraft(null)}
      >
        <ModalContent>
          {(onClose) =>
            groupDraft && (
              <NodeGroupEditor
                draft={groupDraft}
                inbounds={inbounds}
                regions={regions}
                setDraft={setGroupDraft}
                sources={sources}
                usedBy={
                  groups.find((g) => g.id === groupDraft.id)?.subscriptions ??
                  []
                }
                onClose={onClose}
                onSaved={() => {
                  setGroupDraft(null);
                  void load();
                }}
              />
            )
          }
        </ModalContent>
      </Modal>

      <Modal
        classNames={{ base: modalBase }}
        isOpen={Boolean(confirm)}
        placement="center"
        onOpenChange={(open) => !open && setConfirm(null)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                <h2
                  className={`text-lg font-bold ${confirm === "delete" ? "text-danger" : ""}`}
                >
                  {confirm === "reset" ? "重置链接" : "删除订阅"}
                </h2>
              </ModalHeader>
              <ModalBody>
                <p className="text-sm text-default-600">
                  {confirm === "reset"
                    ? "旧链接和已导入的配置会立即失效，需要用新链接重新导入。"
                    : "订阅链接立即失效，无法恢复。"}
                </p>
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button
                  color={confirm === "delete" ? "danger" : "warning"}
                  isLoading={saving}
                  onPress={runConfirm}
                >
                  {confirm === "delete" ? "删除" : "重置"}
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </AnimatedPage>
  );
}
