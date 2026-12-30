import type { SubscriptionItem } from "@/api";
import type {
  InboundApiItem,
  InboundRelayApiItem,
  KernelApiItem,
  NodeApiItem,
} from "@/api/types";

import { useCallback, useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, BookOpen, ChevronRight, RefreshCw } from "lucide-react";

import brandLogoImg from "@/assets/logo.png";
import vpsosoSiteImg from "@/assets/vpsoso-site.png";
import { siteConfig } from "@/config/site";
import { StatusPill } from "@/components/page-kit";
import { hasVersionUpdate } from "@/utils/version-update";
import { useVisiblePolling } from "@/hooks/use-visible-polling";
import {
  getInboundList,
  getInboundRelays,
  getKernelList,
  getNodeList,
  getSubscriptions,
} from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { PageLoadingState } from "@/components/page-state";
import {
  markPageCached,
  pageCached,
  useCachedState,
} from "@/hooks/use-cached-state";
import { formatTraffic } from "@/utils/traffic";

const DAY = 86400000;
const SOON = 3 * DAY;

function daysLeft(ms: number): string {
  const d = Math.ceil((ms - Date.now()) / DAY);

  return d <= 0 ? "已到期" : `剩 ${d} 天`;
}

function shortAgentVersion(raw?: unknown): string {
  const s = String(raw ?? "").trim();
  const m = s.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);

  return m ? m[1] : s.split(/\s+/)[0] || "";
}

/** One problem; problems of the same kind are shown as one group. */
interface Issue {
  kind: IssueKind;
  level: "danger" | "warning";
  /** What the problem is about, shown as a chip, e.g. a node's name. */
  name: string;
  /** Extra detail on the chip's tooltip. */
  detail: string;
  nodeId?: number;
}

type IssueKind =
  | "offline"
  | "expired"
  | "expiring"
  | "kernel"
  | "gateway"
  | "inbound"
  | "probe"
  | "agent_outdated"
  | "subflow"
  | "subexpire";

const KINDS: Record<
  IssueKind,
  {
    label: (n: number) => string;
    hint: string;
    path: string;
    tab?: "kernels" | "gateway";
  }
> = {
  offline: {
    label: (n) => `${n} 个服务器离线`,
    hint: "agent 没有连接面板，检查服务器上的 agent 是否在运行",
    path: "/node",
  },
  expired: {
    label: (n) => `${n} 个服务器已到期`,
    hint: "续费后在服务器里更新到期时间",
    path: "/node",
  },
  expiring: {
    label: (n) => `${n} 个服务器即将到期`,
    hint: "3 天内到期",
    path: "/node",
  },
  kernel: {
    label: (n) => `${n} 个内核出错`,
    hint: "在「服务器配置 → 内核管理」查看日志",
    path: "/gateway",
    tab: "kernels",
  },
  gateway: {
    label: (n) => `${n} 个节点等待安装 443 网关`,
    hint: "已开启 443 复用，前往「服务器配置 → 443 网关」一键安装即可生效",
    path: "/gateway",
    tab: "gateway",
  },
  inbound: {
    label: (n) => `${n} 个节点未运行`,
    hint: "内核已停止或等待下发，服务器上线后会自动补上",
    path: "/inbound",
  },
  probe: {
    label: (n) => `${n} 个节点连不上`,
    hint: "从面板服务器检测",
    path: "/inbound",
  },
  agent_outdated: {
    label: (n) => `${n} 台服务器 Agent 有新版可升级`,
    hint: "在「服务器列表」一键升级 Agent，以获得最新 443 网关与伪装站功能",
    path: "/node",
  },
  subflow: {
    label: (n) => `${n} 个分享订阅流量快用完`,
    hint: "用到 90% 以上；用完后自动断开",
    path: "/subscription",
  },
  subexpire: {
    label: (n) => `${n} 个分享订阅即将到期`,
    hint: "3 天内到期或已到期",
    path: "/subscription",
  },
};

/** A compact headline figure card: auto-fills the top summary strip. */
function Metric({
  label,
  value,
  total,
  foot,
  footTone,
  footRight,
  onPress,
}: {
  label: string;
  value: number;
  /** Shown as "value / total", when set. */
  total?: number;
  foot: string;
  /** Only problems get a color; "all good" stays quiet. */
  footTone?: "danger" | "warning" | "success";
  footRight?: string;
  onPress: () => void;
}) {
  const pct =
    total !== undefined && total > 0
      ? Math.min(100, Math.round((value / total) * 100))
      : null;
  const barTone =
    footTone === "danger"
      ? "bg-danger"
      : footTone === "warning"
        ? "bg-warning"
        : "bg-success";

  return (
    <button
      className="phone-card-fill group flex flex-col justify-between rounded-xl border border-border bg-content1 px-3.5 py-2.5 text-left shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition-all hover:border-primary/45 hover:bg-surface-subtle active:bg-default-100"
      type="button"
      onClick={onPress}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-default-500">
          {label}
        </span>
        {footRight && (
          <span className="shrink-0 font-mono text-[11px] text-default-400">
            {footRight}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <div className="text-xl font-bold tabular-nums tracking-tight text-foreground">
          {value}
          {total !== undefined && (
            <span className="ml-1 text-xs font-normal text-default-400">
              / {total}
            </span>
          )}
        </div>
        <span
          className={`truncate text-[11px] font-medium ${
            footTone === "danger"
              ? "text-danger"
              : footTone === "warning"
                ? "text-warning-700 dark:text-warning-400"
                : footTone === "success"
                  ? "text-success-700 dark:text-success-400"
                  : "text-default-400"
          }`}
        >
          {foot}
        </span>
      </div>
      {pct !== null && (
        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-default-100">
          <div
            className={`h-full rounded-full transition-all ${barTone}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </button>
  );
}

function Panel({
  title,
  badge,
  action,
  children,
}: {
  title: string;
  badge?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
      <div className="list-group-title flex items-center gap-2 border-b border-border bg-surface-header px-3.5 py-2">
        <h2 className="text-xs font-semibold tracking-wide text-default-700">
          {title}
        </h2>
        {badge}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** "全部 →" link in a panel's title row. */
function MoreLink({ onPress }: { onPress: () => void }) {
  return (
    <button
      className="flex items-center text-xs text-default-500 hover:text-foreground"
      type="button"
      onClick={onPress}
    >
      全部
      <ChevronRight className="h-3.5 w-3.5" />
    </button>
  );
}

const PAGE = "admin-overview";

/** The admin's overview: health of nodes → landings → relays → subscriptions. */
export function AdminOverview() {
  const navigate = useNavigate();
  // A revisit shows the last data at once and reloads in the background.
  const [loading, setLoading] = useState(() => !pageCached(PAGE));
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
  const [relays, setRelays] = useCachedState<InboundRelayApiItem[]>(
    PAGE,
    "relays",
    [],
  );
  const [subs, setSubs] = useCachedState<SubscriptionItem[]>(PAGE, "subs", []);

  const loadPending = useRef(0);

  const load = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;

    if (silent && loadPending.current > 0) return;
    loadPending.current += 1;
    try {
      const [n, k, i, r, s] = await Promise.all([
        getNodeList().catch(() => null),
        getKernelList().catch(() => null),
        getInboundList().catch(() => null),
        getInboundRelays(0).catch(() => null),
        getSubscriptions().catch(() => null),
      ]);

      if (n?.code === 0) setNodes(n.data ?? []);
      if (k?.code === 0) setKernels(k.data ?? []);
      if (i?.code === 0) setInbounds(i.data ?? []);
      if (r?.code === 0) setRelays(r.data ?? []);
      if (s?.code === 0) setSubs(s.data?.items ?? []);
      markPageCached(PAGE);
    } finally {
      loadPending.current -= 1;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useVisiblePolling(
    useCallback(() => load({ silent: true }), [load]),
    30_000,
  );

  if (loading) return <PageLoadingState message="正在加载..." />;

  const now = Date.now();
  const panelVer = shortAgentVersion(siteConfig.version);
  const online = nodes.filter((n) => n.status === 1).length;
  // Only count actual server inbounds; exclude imported external chain outbounds (NodeID=0)
  const realInbounds = inbounds.filter((i) => !i.external);
  const gatewayNotReady = (i: InboundApiItem) =>
    i.enabled &&
    Boolean(i.reuse443) &&
    i.gatewayReady === false &&
    !["hysteria2", "tuic", "wireguard"].includes(i.protocol);
  const kernelDown = (i: InboundApiItem) =>
    i.enabled && i.kernelStatus !== "running";
  // A stopped kernel or missing 443 gateway is reported directly, not as a generic failed probe.
  const probeDown = (i: InboundApiItem) =>
    i.enabled &&
    !kernelDown(i) &&
    !gatewayNotReady(i) &&
    Boolean(i.probe && !i.probe.skipped && !i.probe.ok);
  const badInbound = (i: InboundApiItem) =>
    kernelDown(i) || gatewayNotReady(i) || probeDown(i);
  const enabledInbounds = realInbounds.filter((i) => i.enabled);
  const runningInbounds = enabledInbounds.filter((i) => !badInbound(i));
  const relaysUp = relays.filter(
    (r) => r.forwardExists && r.forwardStatus === 1,
  );
  const shares = subs.filter((s) => s.kind === "share");
  const activeSubs = subs.filter((s) => s.active);

  const issues: Issue[] = [];

  for (const n of nodes) {
    if (n.status !== 1) {
      issues.push({
        kind: "offline",
        level: "danger",
        name: n.name,
        detail: "agent 没有连接面板",
        nodeId: n.id,
      });
    } else if (panelVer) {
      const nv = shortAgentVersion(n.version);

      if (nv && hasVersionUpdate(nv, panelVer)) {
        issues.push({
          kind: "agent_outdated",
          level: "warning",
          name: `${n.name} (v${nv})`,
          detail: `当前 Agent v${nv}，建议升级至 v${panelVer}`,
          nodeId: n.id,
        });
      }
    }
    if (
      n.expiryTime &&
      n.expiryTime - now <= SOON &&
      !n.expiryReminderDismissed
    ) {
      const expired = n.expiryTime <= now;

      issues.push({
        kind: expired ? "expired" : "expiring",
        level: expired ? "danger" : "warning",
        name: n.name,
        detail: daysLeft(n.expiryTime),
        nodeId: n.id,
      });
    }
  }
  for (const k of kernels) {
    if (k.status === "error") {
      issues.push({
        kind: "kernel",
        level: "danger",
        name: `${k.nodeName} · ${k.kernelType}`,
        detail: k.lastError || "查看内核日志",
        nodeId: k.nodeId,
      });
    }
  }
  for (const i of realInbounds) {
    // Kernel errors are listed per kernel above.
    if (kernelDown(i) && i.kernelStatus !== "error") {
      issues.push({
        kind: "inbound",
        level: "warning",
        name: i.name,
        detail: `${i.nodeName} · ${i.kernelStatus}`,
        nodeId: i.nodeId,
      });
    }
    if (gatewayNotReady(i)) {
      issues.push({
        kind: "gateway",
        level: "warning",
        name: i.name,
        detail: `${i.nodeName} 尚未安装 443 网关`,
        nodeId: i.nodeId,
      });
    }
    if (probeDown(i)) {
      issues.push({
        kind: "probe",
        level: "warning",
        name: i.name,
        detail: i.probe?.error || "连不上",
        nodeId: i.nodeId,
      });
    }
  }
  for (const s of shares) {
    const used = s.uploadBytes + s.downloadBytes;

    if (s.enabled && s.trafficLimit && used >= s.trafficLimit * 0.9) {
      issues.push({
        kind: "subflow",
        level: s.overQuota ? "danger" : "warning",
        name: s.name,
        detail: `${formatTraffic(used)} / ${formatTraffic(s.trafficLimit)}`,
      });
    }
    if (s.enabled && s.expireTime && s.expireTime - now <= SOON) {
      issues.push({
        kind: "subexpire",
        level: s.expireTime <= now ? "danger" : "warning",
        name: s.name,
        detail: daysLeft(s.expireTime),
      });
    }
  }
  const groups = (Object.keys(KINDS) as IssueKind[])
    .map((kind) => {
      const items = issues.filter((i) => i.kind === kind);

      return {
        kind,
        items,
        level: items.some((i) => i.level === "danger") ? "danger" : "warning",
      };
    })
    .filter((g) => g.items.length > 0)
    .sort((a, b) => (a.level === b.level ? 0 : a.level === "danger" ? -1 : 1));

  const up = realInbounds.reduce((t, i) => t + i.uploadBytes, 0);
  const down = realInbounds.reduce((t, i) => t + i.downloadBytes, 0);
  const top = [...realInbounds]
    .filter((i) => i.uploadBytes + i.downloadBytes > 0)
    .sort(
      (a, b) =>
        b.uploadBytes + b.downloadBytes - (a.uploadBytes + a.downloadBytes),
    )
    .slice(0, 4);
  const topMax = top[0] ? top[0].uploadBytes + top[0].downloadBytes : 1;

  const expiring = [
    ...nodes
      .filter(
        (n) =>
          n.expiryTime &&
          n.expiryTime - now <= 30 * DAY &&
          !n.expiryReminderDismissed,
      )
      .map((n) => ({
        key: `n${n.id}`,
        kind: "服务器",
        name: n.name,
        at: n.expiryTime ?? 0,
        path: "/node",
      })),
    ...shares
      .filter(
        (s) => s.enabled && s.expireTime && s.expireTime - now <= 30 * DAY,
      )
      .map((s) => ({
        key: `s${s.id}`,
        kind: "订阅",
        name: s.name,
        at: s.expireTime,
        path: "/subscription",
      })),
  ]
    .sort((a, b) => a.at - b.at)
    .slice(0, 5);

  const shownNodes = [...nodes].sort((a, b) => a.status - b.status);

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      {/* 单行紧凑顶栏：标题 + 累计流量 + 刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title text-[17px] font-semibold tracking-tight text-foreground">
            概览
          </h1>
          <span className="hidden text-xs text-default-500 sm:inline">
            累计流量{" "}
            <strong className="font-mono text-foreground">
              {formatTraffic(up + down)}
            </strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden text-[11px] text-default-400 md:inline">
            {new Date().toLocaleDateString("zh-CN", {
              month: "long",
              day: "numeric",
              weekday: "short",
            })}
            {" · 30s 自动刷新"}
          </span>
          <button
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-content1 px-2.5 text-xs font-medium text-default-700 transition-colors hover:border-primary/45 hover:bg-surface-subtle hover:text-foreground"
            type="button"
            onClick={() => void load()}
          >
            <RefreshCw className="h-3 w-3" />
            刷新状态
          </button>
        </div>
      </div>

      <VpsosoEcosystemCard />

      {/* 紧凑 4 列核心指标条 */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Metric
          foot={
            nodes.length === 0
              ? "还没有服务器"
              : online === nodes.length
                ? "全部在线"
                : `${nodes.length - online} 个离线`
          }
          footRight={
            nodes.length
              ? `${Math.round((online / nodes.length) * 100)}%`
              : undefined
          }
          footTone={
            nodes.length > online
              ? "danger"
              : nodes.length
                ? "success"
                : undefined
          }
          label="服务器在线"
          total={nodes.length}
          value={online}
          onPress={() => navigate("/node")}
        />
        <Metric
          foot={
            enabledInbounds.length === 0
              ? realInbounds.length === 0
                ? "还没有节点"
                : "全部停用"
              : runningInbounds.length === enabledInbounds.length
                ? "全部正常"
                : `${enabledInbounds.length - runningInbounds.length} 个异常`
          }
          footRight={
            realInbounds.length > enabledInbounds.length
              ? `${realInbounds.length - enabledInbounds.length} 个停用`
              : undefined
          }
          footTone={
            runningInbounds.length < enabledInbounds.length
              ? "warning"
              : enabledInbounds.length
                ? "success"
                : undefined
          }
          label="节点运行"
          total={enabledInbounds.length}
          value={runningInbounds.length}
          onPress={() => navigate("/inbound")}
        />
        <Metric
          foot={
            relays.length === 0
              ? "还没有中转"
              : relaysUp.length === relays.length
                ? "全部正常"
                : `${relays.length - relaysUp.length} 条未启用`
          }
          footTone={
            relays.length > relaysUp.length
              ? "warning"
              : relays.length
                ? "success"
                : undefined
          }
          label="中转线路"
          total={relays.length || undefined}
          value={relaysUp.length}
          onPress={() => navigate("/relay")}
        />
        <Metric
          foot={
            subs.length === 0
              ? "还没有订阅"
              : activeSubs.length === subs.length
                ? "全部有效"
                : `${subs.length - activeSubs.length} 个失效`
          }
          footRight={shares.length ? `分享 ${shares.length} 个` : undefined}
          footTone={
            activeSubs.length < subs.length
              ? "warning"
              : subs.length
                ? "success"
                : undefined
          }
          label="有效订阅"
          total={subs.length}
          value={activeSubs.length}
          onPress={() => navigate("/subscription")}
        />
      </div>

      {/* 服务器状态自适应铺满微卡条（对标图二顶部节点状态墙） */}
      {shownNodes.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-semibold text-default-600">
              服务器速览{" "}
              <span className="font-mono font-normal text-default-400">
                {online}/{nodes.length}
              </span>
            </span>
            <MoreLink onPress={() => navigate("/node")} />
          </div>
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
            {shownNodes.map((n) => {
              const up = n.status === 1;
              const ip = String(n.serverIpV4 || n.serverIp || "");
              const shortVer = shortAgentVersion(n.version);
              const outdated =
                up &&
                Boolean(
                  shortVer && panelVer && hasVersionUpdate(shortVer, panelVer),
                );

              return (
                <button
                  key={n.id}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2 text-left shadow-[0_1px_2px_rgba(60,42,20,0.03)] transition-all hover:border-primary/45 ${
                    up
                      ? "border-border bg-content1 hover:bg-surface-subtle"
                      : "border-danger/30 bg-danger-50/45 hover:bg-danger-50/70 dark:bg-danger-900/10"
                  }`}
                  title={
                    n.version
                      ? `Agent ${n.version}${outdated ? `（可升级至 v${panelVer}）` : ""}`
                      : undefined
                  }
                  type="button"
                  onClick={() => navigate("/node")}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                      {n.name}
                    </span>
                    <StatusPill
                      label={up ? "在线" : "离线"}
                      status={up ? "ok" : "bad"}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-default-500">
                    <span className="min-w-0 truncate font-mono">
                      {ip || "—"}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 font-mono text-default-400">
                      <span>{shortVer ? `v${shortVer}` : "—"}</span>
                      {outdated && (
                        <span className="rounded bg-warning/20 px-1 py-0.25 font-sans text-[10px] font-medium text-warning-800 dark:text-warning">
                          有新版
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 下方主体高密度 Bento 网格：左需处理与到期，右节点流量排行 */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-7">
          <Panel
            badge={
              issues.length > 0 ? (
                <StatusPill label={`${issues.length} 项`} status="warn" />
              ) : (
                <StatusPill label="全部正常" status="ok" />
              )
            }
            title="需要处理"
          >
            {groups.length === 0 ? (
              <p className="px-3.5 py-3 text-xs text-default-500">
                所有服务器、内核、节点与订阅状态正常。
              </p>
            ) : (
              <div className="divide-y divide-divider">
                {groups.map((g) => {
                  const danger = g.level === "danger";
                  const meta = KINDS[g.kind];
                  const hint =
                    g.kind === "probe" && g.items[0].detail
                      ? `${meta.hint}：${g.items[0].detail}`
                      : meta.hint;
                  const names = g.items.slice(0, 4).map((it) => it.name);

                  return (
                    <button
                      key={g.kind}
                      className={`list-row flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors ${
                        danger
                          ? "bg-danger-50/40 hover:bg-danger-50/70 dark:bg-danger-900/10"
                          : "bg-content1 hover:bg-surface-subtle"
                      }`}
                      title={hint}
                      type="button"
                      onClick={() =>
                        meta.tab
                          ? navigate(meta.path, {
                              state: {
                                tab: meta.tab,
                                nodeId: g.items[0]?.nodeId,
                              },
                            })
                          : navigate(meta.path)
                      }
                    >
                      <StatusPill
                        label={danger ? "异常" : "警告"}
                        status={danger ? "bad" : "warn"}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-medium text-foreground">
                          {meta.label(g.items.length)}
                        </span>
                        <span className="block truncate text-[11px] text-default-500">
                          {names.join("、")}
                          {g.items.length > names.length &&
                            ` 等 ${g.items.length} 个`}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-default-400" />
                    </button>
                  );
                })}
              </div>
            )}
          </Panel>

          {expiring.length > 0 && (
            <Panel title="即将到期">
              <div className="divide-y divide-divider">
                {expiring.map((e) => {
                  const days = Math.ceil((e.at - now) / DAY);

                  return (
                    <button
                      key={e.key}
                      className="list-row flex w-full items-center gap-3 bg-content1 px-3.5 py-2 text-left text-xs transition-colors hover:bg-surface-subtle"
                      type="button"
                      onClick={() => navigate(e.path)}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {e.name}
                      </span>
                      <span className="shrink-0 rounded bg-default-100 px-1.5 py-0.5 text-[11px] text-default-600">
                        {e.kind}
                      </span>
                      <span
                        className={`w-16 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums ${days <= 3 ? "text-danger" : "text-warning-700 dark:text-warning-400"}`}
                      >
                        {daysLeft(e.at)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Panel>
          )}
        </div>

        <div className="space-y-3 lg:col-span-5">
          <Panel
            action={
              <span className="font-mono text-[11px] tabular-nums text-default-500">
                ↑ {formatTraffic(up)} · ↓ {formatTraffic(down)}
              </span>
            }
            title="节点流量排行"
          >
            {top.length === 0 ? (
              <p className="px-3.5 py-3 text-xs text-default-400">
                还没有流量数据（导入的节点不统计流量）
              </p>
            ) : (
              <div className="divide-y divide-divider">
                {top.map((i) => {
                  const total = i.uploadBytes + i.downloadBytes;

                  return (
                    <div key={i.id} className="bg-content1 px-3.5 py-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium text-foreground">
                          {i.name}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-default-600">
                          {formatTraffic(total)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-default-100">
                        <div
                          className="h-full rounded-full bg-primary/80"
                          style={{
                            width: `${Math.max(4, (total / topMax) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </AnimatedPage>
  );
}

function VpsosoEcosystemCard() {
  const links: Array<{
    title: string;
    desc: string;
    host: string;
    href: string;
    icon?: string;
    iconClass?: string;
    isDoc?: boolean;
  }> = [
    {
      title: "VPS实时监控网",
      desc: "搬瓦工 / DMIT / 9929 补货监控",
      host: "vpsoso.com",
      href: "https://vpsoso.com/",
      icon: vpsosoSiteImg,
      iconClass: "h-7 w-7 object-contain",
    },
    {
      title: "全球住宅家宽监控网",
      desc: "双 ISP 原生落地 · AI / TK 解锁",
      host: "isp.vpsoso.com",
      href: "https://isp.vpsoso.com/",
      icon: vpsosoSiteImg,
      iconClass: "h-7 w-7 object-contain",
    },
    {
      title: "6神技术博客",
      desc: "网络架构 · BBR 调优 · 线路实测",
      host: "vpsoso.com/blog",
      href: "https://vpsoso.com/blog/",
      icon: vpsosoSiteImg,
      iconClass: "h-7 w-7 object-contain",
    },
    {
      title: "Vpsoso Box文档",
      desc: "一键部署 · 443 网关 · 链式教程",
      host: "vpsoso.com/box",
      href: "https://vpsoso.com/box",
      isDoc: true,
    },
    {
      title: "TG 补货频道",
      desc: "特价传家宝 · 热门机房秒级通知",
      host: "@vps_soso",
      href: "https://telegram.me/vps_soso",
      icon: brandLogoImg,
      iconClass: "h-7 w-7 rounded-md object-cover",
    },
  ];

  return (
    <section className="rounded-2xl border border-border bg-content1 p-3.5 shadow-[0_1px_3px_rgba(60,42,20,0.05)]">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <img
            alt="Vpsoso Box"
            className="h-4 w-4 rounded object-cover"
            src={brandLogoImg}
          />
          <span className="font-semibold text-foreground">Vpsoso 生态导航</span>
          <span className="text-default-400">6神出品 · vpsoso.com</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        {links.map((item) => (
          <a
            key={item.href}
            className="group flex items-center gap-2.5 rounded-xl border border-border/80 bg-surface-subtle/45 px-3 py-2.5 transition-all hover:-translate-y-0.5 hover:border-primary/45 hover:bg-content1 hover:shadow-[0_4px_12px_rgba(60,42,20,0.06)]"
            href={item.href}
            rel="noopener noreferrer"
            target="_blank"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/80 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:bg-default-100">
              {item.isDoc ? (
                <BookOpen className="h-5 w-5 text-primary" />
              ) : (
                <img
                  alt={item.title}
                  className={item.iconClass}
                  src={item.icon}
                />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[13px] font-semibold text-foreground transition-colors group-hover:text-primary">
                  {item.title}
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-default-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
              </div>
              <p className="mt-0.5 truncate text-[11px] text-default-500">
                {item.desc}
              </p>
              <span className="mt-0.5 block truncate font-mono text-[10px] text-default-400">
                {item.host}
              </span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
