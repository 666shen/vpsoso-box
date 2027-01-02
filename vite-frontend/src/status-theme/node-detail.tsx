import type {
  PublicStatus,
  PublicStatusMetricHistory,
  PublicStatusNode,
  PublicStatusPingHistory,
  PublicStatusRange,
} from "@/api";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Network,
  Server,
} from "lucide-react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  Badge,
  bytesText,
  Card,
  daysUntil,
  expiryText,
  fetchStatus,
  getJSON,
  hostLine,
  kpiGlassClass,
  latencyText,
  lossText,
  nodeFlag,
  nodeHref,
  Notice,
  OsIcon,
  pct,
  priceText,
  quotaOf,
  RouteTag,
  Segmented,
  Shell,
  speedText,
  splitBytes,
  usageText,
  usePolling,
} from "./ui";

import { Spinner } from "@/shadcn-bridge/heroui/spinner";
import { siteConfig } from "@/config/site";
import { formatUptime } from "@/pages/node/format";

const METRIC_RANGES: Array<{ key: PublicStatusRange; label: string }> = [
  { key: "live", label: "实时" },
  { key: "1h", label: "1 小时" },
  { key: "6h", label: "6 小时" },
  { key: "24h", label: "24 小时" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
];

type PingRange = Exclude<PublicStatusRange, "live">;

const PING_RANGES: Array<{ key: PingRange; label: string }> = [
  { key: "1h", label: "1 小时" },
  { key: "6h", label: "6 小时" },
  { key: "24h", label: "24 小时" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
];

const METRIC_REFRESH_MS: Record<PublicStatusRange, number> = {
  live: 2_000,
  "1h": 10_000,
  "6h": 30_000,
  "24h": 60_000,
  "7d": 120_000,
  "30d": 300_000,
};

const PING_REFRESH_MS: Record<PingRange, number> = {
  "1h": 15_000,
  "6h": 30_000,
  "24h": 60_000,
  "7d": 120_000,
  "30d": 300_000,
};

const COLORS = {
  cpu: "#f97316",
  load: "#f59e0b",
  mem: "#ef4444",
  memTotal: "#3b82f6",
  swap: "#f59e0b",
  swapTotal: "#a855f7",
  disk: "#10b981",
  diskTotal: "#3b82f6",
  in: "#3b82f6",
  out: "#8b5cf6",
  tcp: "#ef4444",
  udp: "#f59e0b",
  procs: "#8b5cf6",
};

const PING_COLORS = [
  "#f43f5e",
  "#10b981",
  "#0ea5e9",
  "#8b5cf6",
  "#f59e0b",
  "#ec4899",
  "#14b8a6",
  "#64748b",
];

const FX_TO_CNY: Record<string, number> = {
  CNY: 1,
  USD: 7.2,
  EUR: 7.8,
  GBP: 9.1,
  HKD: 0.92,
  JPY: 0.048,
  TWD: 0.22,
  SGD: 5.35,
  KRW: 0.0052,
};

function cycleMonths(cycle?: string): number {
  switch (cycle) {
    case "month":
      return 1;
    case "quarter":
      return 3;
    case "year":
      return 12;
  }
  const m = (cycle ?? "").match(/^(\d+)([my])$/);

  if (!m) return 1;
  const n = Number(m[1]) || 1;

  return m[2] === "y" ? n * 12 : n;
}

function currencySymbol(cur?: string): string {
  switch ((cur || "CNY").toUpperCase()) {
    case "USD":
      return "$";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "HKD":
      return "HK$";
    case "JPY":
      return "JP¥";
    case "TWD":
      return "NT$";
    case "SGD":
      return "S$";
    default:
      return "¥";
  }
}

function monthlySpendText(node: PublicStatusNode): string {
  if (!node.price) return "";
  const months = cycleMonths(node.cycle);
  const perMonth = node.price / months;

  return `${currencySymbol(node.currency)}${perMonth.toFixed(2)} /月`;
}

function remainingValueCNY(node: PublicStatusNode): number | null {
  if (!node.price || !node.expiry) return null;
  const days = daysUntil(node.expiry);

  if (days <= 0) return 0;
  const totalDays = cycleMonths(node.cycle) * 30.4375;
  const ratio = Math.min(days / totalDays, 1);
  const cur = (node.currency || "CNY").toUpperCase();

  return node.price * ratio * (FX_TO_CNY[cur] ?? 1);
}

function timeLabel(t: number, range: PublicStatusRange) {
  const d = new Date(t);

  if (range === "live") {
    return d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }
  const hm = d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  return range === "7d" || range === "30d"
    ? `${d.getMonth() + 1}/${d.getDate()} ${hm}`
    : hm;
}

interface MiniSeries {
  key: string;
  name: string;
  color: string;
  yAxisId?: "left" | "right";
}

function MiniChartCard({
  title,
  icon,
  rightText,
  rows,
  series,
  range,
  formatLeft,
  formatRight,
  axisFormatLeft,
  domainLeft,
  refLine,
}: {
  title: string;
  icon: React.ReactNode;
  rightText?: string;
  rows: Array<Record<string, number | null>>;
  series: MiniSeries[];
  range: PublicStatusRange;
  formatLeft: (v: number) => string;
  formatRight?: (v: number) => string;
  axisFormatLeft?: (v: number) => string;
  domainLeft?: [number, number | "auto"];
  refLine?: { value: number; label: string; color: string };
}) {
  const id = useId().replace(/:/g, "");
  const hasRight = series.some((s) => s.yAxisId === "right");

  return (
    <Card className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            {icon}
          </span>
          <h3 className="truncate text-sm font-semibold text-foreground">
            {title}
          </h3>
        </div>
        {rightText && (
          <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-default-600">
            {rightText}
          </span>
        )}
      </div>

      <div className="h-44 text-default-500">
        {rows.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-default-400">
            正在收集实时采样点...
          </div>
        ) : (
          <ResponsiveContainer
            height="100%"
            initialDimension={{ width: 1, height: 1 }}
            width="100%"
          >
            <ComposedChart
              data={rows}
              margin={{ top: 6, right: hasRight ? 4 : 4, bottom: 0, left: 0 }}
            >
              <defs>
                {series.map((s) => (
                  <linearGradient
                    key={s.key}
                    id={`${id}-${s.key}`}
                    x1="0"
                    x2="0"
                    y1="0"
                    y2="1"
                  >
                    <stop offset="5%" stopColor={s.color} stopOpacity={0.22} />
                    <stop offset="95%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid
                stroke="currentColor"
                strokeDasharray="3 3"
                strokeOpacity={0.18}
                vertical={false}
              />
              <XAxis
                axisLine={false}
                dataKey="t"
                fontSize={10}
                minTickGap={42}
                stroke="currentColor"
                tickFormatter={(t: number) => timeLabel(t, range)}
                tickLine={false}
                tickMargin={6}
              />
              <YAxis
                axisLine={false}
                domain={domainLeft ?? [0, "auto"]}
                fontSize={10}
                stroke="currentColor"
                tickFormatter={axisFormatLeft ?? formatLeft}
                tickLine={false}
                width={46}
                yAxisId="left"
              />
              {hasRight && (
                <YAxis
                  axisLine={false}
                  domain={[0, "auto"]}
                  fontSize={10}
                  orientation="right"
                  stroke="currentColor"
                  tickFormatter={(v: number) =>
                    formatRight ? formatRight(v) : v.toFixed(2)
                  }
                  tickLine={false}
                  width={34}
                  yAxisId="right"
                />
              )}
              {refLine && refLine.value > 0 && (
                <ReferenceLine
                  stroke={refLine.color}
                  strokeDasharray="4 4"
                  strokeOpacity={0.65}
                  y={refLine.value}
                  yAxisId="left"
                />
              )}
              <Tooltip
                contentStyle={{
                  backgroundColor: "var(--content1)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  boxShadow: "0 6px 20px rgba(0,0,0,0.08)",
                  color: "var(--foreground)",
                  fontSize: 12,
                }}
                cursor={{ stroke: "currentColor", strokeOpacity: 0.25 }}
                formatter={(value: unknown, name: unknown) => {
                  const s = series.find((x) => x.name === String(name));
                  const num = Number(value);

                  if (
                    value === null ||
                    value === undefined ||
                    Number.isNaN(num)
                  )
                    return ["—", String(name)];

                  return [
                    s?.yAxisId === "right" && formatRight
                      ? formatRight(num)
                      : formatLeft(num),
                    String(name),
                  ];
                }}
                itemStyle={{ padding: 0 }}
                labelFormatter={(t: unknown) => timeLabel(Number(t), range)}
                labelStyle={{ color: "var(--foreground)", marginBottom: 2 }}
              />
              {series.map((s) => (
                <Area
                  key={s.key}
                  activeDot={{ r: 3 }}
                  connectNulls={false}
                  dataKey={s.key}
                  dot={false}
                  fill={`url(#${id}-${s.key})`}
                  isAnimationActive={false}
                  name={s.name}
                  stroke={s.color}
                  strokeWidth={1.75}
                  type="monotone"
                  yAxisId={s.yAxisId ?? "left"}
                />
              ))}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-default-500">
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1">
            <span
              className="h-2 w-2 rounded-[2px]"
              style={{ backgroundColor: s.color }}
            />
            {s.name}
          </span>
        ))}
        {refLine && refLine.value > 0 && (
          <span className="inline-flex items-center gap-1">
            <span
              className="h-0.5 w-3 border-t border-dashed"
              style={{ borderColor: refLine.color }}
            />
            {refLine.label}
          </span>
        )}
      </div>
    </Card>
  );
}

const pctFmt = (v: number) => `${v.toFixed(1)}%`;
const loadFmt = (v: number) => v.toFixed(2);
const countFmt = (v: number) => String(Math.round(v));
const msFmt = (v: number) => `${Math.round(v)} ms`;
const speedFmt = (v: number) => speedText(v);
const speedAxisFmt = (v: number) => {
  const [n, u] = splitBytes(v);

  return `${n}${u}`;
};
const bytesAxisFmt = (v: number) => {
  const [n, u] = splitBytes(v);

  return `${n}${u}`;
};

export default function NodeDetailPage({ id }: { id: number }) {
  const nodeId = id;
  const [range, setRange] = useState<PublicStatusRange>("live");
  const [pingRange, setPingRange] = useState<PingRange>("1h");
  const [smoothPing, setSmoothPing] = useState(true);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(new Set());

  const [status, setStatus] = useState<PublicStatus | null>(null);
  const [metrics, setMetrics] = useState<PublicStatusMetricHistory | null>(
    null,
  );
  const [pings, setPings] = useState<PublicStatusPingHistory | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const loadStatusAndMetrics = useCallback(async () => {
    try {
      const [sRes, mRes] = await Promise.all([
        fetchStatus(),
        getJSON<PublicStatusMetricHistory>(
          `/api/v1/public/status/history?node=${nodeId}&range=${range}`,
        ),
      ]);

      if (sRes.code === 0) setStatus(sRes.data);
      if (mRes.code === 0) {
        setMetrics(mRes.data);
        setError("");
      } else {
        setError(mRes.msg || "状态数据暂时不可用");
      }
    } catch {
      setError("无法连接到面板");
    } finally {
      setLoading(false);
    }
  }, [nodeId, range]);

  const loadPings = useCallback(async () => {
    try {
      const pRes = await getJSON<PublicStatusPingHistory>(
        `/api/v1/public/status/ping-history?node=${nodeId}&range=${pingRange}`,
      );

      if (pRes.code === 0) setPings(pRes.data);
    } catch {
      // ignore transient ping history fetch failure
    }
  }, [nodeId, pingRange]);

  usePolling(loadStatusAndMetrics, METRIC_REFRESH_MS[range]);
  usePolling(loadPings, PING_REFRESH_MS[pingRange]);

  // Reset hidden series when switching server
  useEffect(() => {
    setHiddenSeries(new Set());
  }, [nodeId]);

  const allNodes = status?.nodes ?? [];
  const node = allNodes.find((n) => n.id === nodeId);
  const nodeIndex = allNodes.findIndex((n) => n.id === nodeId);
  const [flag, , name] = node ? nodeFlag(node) : ["", "", `服务器 #${nodeId}`];
  const title = status?.title || siteConfig.name;

  useEffect(() => {
    document.title = `${name} · ${title}`;
  }, [name, title]);

  const rows = useMemo(() => {
    const memTotal = node?.memTotal ?? 0;
    const swapTotal = node?.swapTotal ?? 0;
    const diskTotal = node?.diskTotal ?? 0;

    return (metrics?.points ?? []).map((p) => ({
      ...p,
      memUsedBytes: memTotal > 0 ? Math.round((p.mem / 100) * memTotal) : null,
      swapUsedBytes:
        swapTotal > 0 ? Math.round((p.swap / 100) * swapTotal) : null,
      diskUsedBytes:
        diskTotal > 0 ? Math.round((p.disk / 100) * diskTotal) : null,
    }));
  }, [metrics, node?.memTotal, node?.swapTotal, node?.diskTotal]);

  const pingSeries = pings?.points ?? [];
  const pingRows = useMemo(() => {
    const byT = new Map<number, Record<string, number | null>>();

    for (const s of pingSeries) {
      for (const sample of s.samples) {
        const row = byT.get(sample.t) ?? { t: sample.t };

        row[s.name] = sample.ms;
        byT.set(sample.t, row);
      }
    }

    return [...byT.values()].sort((a, b) => Number(a.t) - Number(b.t));
  }, [pingSeries]);

  const home = import.meta.env.BASE_URL;
  const live = Boolean(node?.online && node.cpu !== undefined);
  const remaining = node?.expiry ? daysUntil(node.expiry) : null;
  const remValCNY = node ? remainingValueCNY(node) : null;
  const price = node ? priceText(node) : "";
  const monthly = node ? monthlySpendText(node) : "";
  const quota = node && status?.showTraffic ? quotaOf(node) : null;
  const totalMonth = (node?.monthUp ?? 0) + (node?.monthDown ?? 0);
  const connsTotal = live ? (node?.tcp ?? 0) + (node?.udp ?? 0) : 0;

  const goNode = (nextId: number) => {
    window.location.href = nodeHref(nextId);
  };

  const toggleSeries = (seriesName: string) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);

      if (next.has(seriesName)) next.delete(seriesName);
      else next.add(seriesName);

      return next;
    });
  };

  const compactStats: Array<{
    label: string;
    value: string;
    sub?: string;
    valueClass?: string;
  }> = [];

  if (price) {
    compactStats.push({
      label: "价格 / 月均",
      value: price,
      sub: monthly !== price ? `月均 ${monthly}` : undefined,
    });
  }
  if (remaining !== null) {
    compactStats.push({
      label: "剩余时间 / 价值",
      value: remaining < 0 ? "已过期" : `${remaining} 天`,
      sub: remValCNY !== null ? `剩值 ¥${remValCNY.toFixed(2)}` : node?.expiry,
      valueClass: expiryText(remaining),
    });
  }
  compactStats.push({
    label: "运行时间 / 连接",
    value: live && node?.uptime ? formatUptime(node.uptime) : "离线",
    sub: live
      ? `连接 ${connsTotal} (TCP ${node?.tcp ?? 0} / UDP ${node?.udp ?? 0})`
      : undefined,
  });
  if (node?.memTotal) {
    compactStats.push({
      label: "内存 / Swap",
      value: `${bytesText(node.memUsed)} / ${bytesText(node.memTotal)}`,
      sub: `${pct(node.mem, 1)}${node.swapTotal ? ` · Swap ${bytesText(node.swapTotal)}` : ""}`,
      valueClass: live && node.mem !== undefined ? usageText(node.mem) : "",
    });
  }
  if (node?.diskTotal) {
    compactStats.push({
      label: "硬盘",
      value: `${bytesText(node.diskUsed)} / ${bytesText(node.diskTotal)}`,
      sub: `已用 ${pct(node.disk, 1)}`,
      valueClass: live && node.disk !== undefined ? usageText(node.disk) : "",
    });
  }
  if (status?.showTraffic !== false) {
    compactStats.push({
      label: quota ? `本月流量 (${quota.pct.toFixed(1)}%)` : "本月累计流量",
      value: quota ? quota.text : bytesText(totalMonth),
      sub: `↑ ${bytesText(node?.monthUp)} · ↓ ${bytesText(node?.monthDown)}`,
      valueClass: quota ? usageText(quota.pct) : "",
    });
    compactStats.push({
      label: "实时速率 / 24h 峰值",
      value: live
        ? `↑ ${speedText(node?.speedUp)} · ↓ ${speedText(node?.speedDown)}`
        : "—",
      sub:
        node?.peakUp24h !== undefined || node?.peakDown24h !== undefined
          ? `峰值 ↑ ${speedText(node?.peakUp24h)} · ↓ ${speedText(node?.peakDown24h)}`
          : undefined,
    });
  }

  const retry = () => {
    setLoading(true);
    void loadStatusAndMetrics();
    void loadPings();
  };

  return (
    <Shell title={title}>
      {loading && !metrics && !node ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <Spinner label="加载服务器详情..." size="lg" />
        </div>
      ) : error && !metrics && !node ? (
        <Notice title={error} onRetry={retry}>
          <a className="hover:underline" href={home}>
            返回监控概览
          </a>
        </Notice>
      ) : (
        <>
          {/* 第 1 行：身份 + 硬件系统摘要 + 服务器秒切栏 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <a
                aria-label="返回概览"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/75 bg-white/70 text-foreground shadow-xs backdrop-blur-md transition hover:bg-white dark:border-white/12 dark:bg-slate-900/70"
                href={home}
              >
                <ArrowLeft className="h-4 w-4" />
              </a>
              {flag && <span className="text-xl leading-none">{flag}</span>}
              <h1 className="truncate text-lg font-semibold tracking-tight text-slate-900 sm:text-xl dark:text-slate-100">
                {name}
              </h1>
              {node &&
                (node.online ? (
                  <Badge>在线</Badge>
                ) : (
                  <Badge tone="bad">离线</Badge>
                ))}
              {node && (
                <div className="hidden items-center gap-2 text-xs text-slate-500 md:flex dark:text-slate-400">
                  <span className="text-slate-300 dark:text-slate-600">|</span>
                  <OsIcon className="h-3.5 w-3.5 shrink-0" os={node.os} />
                  <span className="truncate">
                    {[
                      node.os || hostLine(node),
                      node.cpuName
                        ? `${node.cpuName}${node.cores ? ` (${node.cores}C)` : ""}`
                        : node.cores
                          ? `${node.cores} vCPU`
                          : "",
                      node.virtualization,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {node.hasIpv4 && (
                    <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400">
                      IPv4
                    </span>
                  )}
                  {node.hasIpv6 && (
                    <span className="rounded bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-400">
                      IPv6
                    </span>
                  )}
                </div>
              )}
            </div>

            {allNodes.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex h-8 items-center rounded-lg border border-white/75 bg-white/70 px-1 shadow-xs backdrop-blur-md dark:border-white/12 dark:bg-slate-900/70">
                  <button
                    aria-label="上一台服务器"
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300"
                    type="button"
                    onClick={() => {
                      const prev =
                        allNodes[
                          (nodeIndex - 1 + allNodes.length) % allNodes.length
                        ];

                      if (prev) goNode(prev.id);
                    }}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <select
                    aria-label="快速切换服务器"
                    className="h-7 max-w-[11rem] bg-transparent px-1.5 text-xs font-medium text-foreground outline-none"
                    value={nodeId}
                    onChange={(e) => goNode(Number(e.target.value))}
                  >
                    {allNodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.online ? "● " : "○ "}
                        {nodeFlag(n)[2]}
                      </option>
                    ))}
                  </select>
                  <button
                    aria-label="下一台服务器"
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300"
                    type="button"
                    onClick={() => {
                      const next = allNodes[(nodeIndex + 1) % allNodes.length];

                      if (next) goNode(next.id);
                    }}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
                {node?.group && (
                  <span className="rounded-lg border border-white/75 bg-white/60 px-2.5 py-1 text-xs font-medium text-slate-600 backdrop-blur-md dark:border-white/12 dark:bg-slate-900/60 dark:text-slate-300">
                    {node.group}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 第 2 行：单条高密度资产与资源毛玻璃横幅（首屏直接展现下方 6 张实时监控图！） */}
          <div
            className={`${kpiGlassClass} grid grid-cols-2 divide-y divide-slate-200/50 sm:grid-cols-3 lg:flex lg:flex-wrap lg:divide-x lg:divide-y-0 dark:divide-slate-700/45`}
          >
            {compactStats.map((st) => (
              <div
                key={st.label}
                className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-3.5 py-2.5"
              >
                <span className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {st.label}
                </span>
                <span
                  className={`truncate text-[14px] font-semibold tracking-tight tabular-nums ${st.valueClass || "text-slate-900 dark:text-slate-100"}`}
                >
                  {st.value}
                </span>
                {st.sub && (
                  <span className="truncate text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                    {st.sub}
                  </span>
                )}
              </div>
            ))}
          </div>

          {/* 3×2 六宫格实时监控图表（首屏完整呈现） */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Segmented
                label="监控时间范围"
                options={METRIC_RANGES}
                value={range}
                onChange={setRange}
              />
              <span className="text-xs text-default-500">
                {range === "live"
                  ? "每 2 秒自动实时滚动（最近 5 分钟）"
                  : `每点 ${metrics?.bucketSec ?? 0} 秒均值`}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {/* 1. CPU 与负载 */}
              <MiniChartCard
                domainLeft={[0, 100]}
                formatLeft={pctFmt}
                formatRight={loadFmt}
                icon={<Cpu className="h-4 w-4" />}
                range={range}
                rightText={
                  live && node?.cpu !== undefined
                    ? `${node.cpu.toFixed(1)}% · 负载 ${node.load?.[0]?.toFixed(2) ?? "0.00"}`
                    : "—"
                }
                rows={rows}
                series={[
                  {
                    key: "cpu",
                    name: "CPU",
                    color: COLORS.cpu,
                    yAxisId: "left",
                  },
                  {
                    key: "load",
                    name: "负载",
                    color: COLORS.load,
                    yAxisId: "right",
                  },
                ]}
                title="CPU 与负载"
              />

              {/* 2. 内存与 Swap */}
              <MiniChartCard
                axisFormatLeft={node?.memTotal ? bytesAxisFmt : pctFmt}
                domainLeft={
                  node?.memTotal
                    ? [0, Math.max(node.memTotal, node.swapTotal ?? 0) * 1.08]
                    : [0, 100]
                }
                formatLeft={node?.memTotal ? bytesText : pctFmt}
                icon={<MemoryStick className="h-4 w-4" />}
                range={range}
                refLine={
                  node?.memTotal
                    ? {
                        value: node.memTotal,
                        label: `RAM 总量 ${bytesText(node.memTotal)}`,
                        color: COLORS.memTotal,
                      }
                    : undefined
                }
                rightText={
                  live && node?.memTotal
                    ? `${bytesText(node.memUsed)} / ${bytesText(node.memTotal)}`
                    : live && node?.mem !== undefined
                      ? `${node.mem.toFixed(1)}%`
                      : "—"
                }
                rows={rows}
                series={
                  node?.memTotal
                    ? [
                        { key: "memUsedBytes", name: "RAM", color: COLORS.mem },
                        ...(node.swapTotal
                          ? [
                              {
                                key: "swapUsedBytes",
                                name: "Swap",
                                color: COLORS.swap,
                              },
                            ]
                          : []),
                      ]
                    : [
                        { key: "mem", name: "RAM", color: COLORS.mem },
                        { key: "swap", name: "Swap", color: COLORS.swap },
                      ]
                }
                title="内存与 Swap"
              />

              {/* 3. 磁盘 */}
              <MiniChartCard
                axisFormatLeft={node?.diskTotal ? bytesAxisFmt : pctFmt}
                domainLeft={
                  node?.diskTotal ? [0, node.diskTotal * 1.08] : [0, 100]
                }
                formatLeft={node?.diskTotal ? bytesText : pctFmt}
                icon={<HardDrive className="h-4 w-4" />}
                range={range}
                refLine={
                  node?.diskTotal
                    ? {
                        value: node.diskTotal,
                        label: `磁盘总量 ${bytesText(node.diskTotal)}`,
                        color: COLORS.diskTotal,
                      }
                    : undefined
                }
                rightText={
                  live && node?.diskTotal
                    ? `${bytesText(node.diskUsed)} / ${bytesText(node.diskTotal)}`
                    : live && node?.disk !== undefined
                      ? `${node.disk.toFixed(1)}%`
                      : "—"
                }
                rows={rows}
                series={[
                  {
                    key: node?.diskTotal ? "diskUsedBytes" : "disk",
                    name: "磁盘已用",
                    color: COLORS.disk,
                  },
                ]}
                title="磁盘"
              />

              {/* 4. 实时网络 */}
              {status?.showTraffic !== false && (
                <MiniChartCard
                  axisFormatLeft={speedAxisFmt}
                  formatLeft={speedFmt}
                  icon={<Activity className="h-4 w-4" />}
                  range={range}
                  rightText={
                    live
                      ? `↑ ${speedText(node?.speedUp)} · ↓ ${speedText(node?.speedDown)}`
                      : "—"
                  }
                  rows={rows}
                  series={[
                    { key: "netIn", name: "下载", color: COLORS.in },
                    { key: "netOut", name: "上传", color: COLORS.out },
                  ]}
                  title="实时网络"
                />
              )}

              {/* 5. 网络连接 */}
              <MiniChartCard
                formatLeft={countFmt}
                icon={<Network className="h-4 w-4" />}
                range={range}
                rightText={
                  live ? `TCP: ${node?.tcp ?? 0} · UDP: ${node?.udp ?? 0}` : "—"
                }
                rows={rows}
                series={[
                  { key: "tcp", name: "TCP", color: COLORS.tcp },
                  { key: "udp", name: "UDP", color: COLORS.udp },
                ]}
                title="网络连接"
              />

              {/* 6. 进程数 */}
              <MiniChartCard
                formatLeft={countFmt}
                icon={<Layers className="h-4 w-4" />}
                range={range}
                rightText={
                  live && node?.procs !== undefined ? `${node.procs}` : "—"
                }
                rows={rows}
                series={[{ key: "procs", name: "进程数", color: COLORS.procs }]}
                title="进程"
              />
            </div>
          </div>

          {/* 底部全宽：三网延迟监测与抖动对比中心（Komari 同款） */}
          {(pingSeries.length > 0 || (node?.ping && node.ping.length > 0)) && (
            <Card className="space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Segmented
                    label="延迟时间范围"
                    options={PING_RANGES}
                    value={pingRange}
                    onChange={setPingRange}
                  />
                  <button
                    className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition ${
                      smoothPing
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border bg-transparent text-default-500 hover:text-foreground"
                    }`}
                    type="button"
                    onClick={() => setSmoothPing((v) => !v)}
                  >
                    {smoothPing ? "平滑曲线：开" : "平滑曲线：关"}
                  </button>
                </div>

                {pingSeries.length > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-default-600 hover:bg-default-100 hover:text-foreground"
                      type="button"
                      onClick={() => setHiddenSeries(new Set())}
                    >
                      全选
                    </button>
                    <button
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-default-600 hover:bg-default-100 hover:text-foreground"
                      type="button"
                      onClick={() =>
                        setHiddenSeries(new Set(pingSeries.map((p) => p.name)))
                      }
                    >
                      全不选
                    </button>
                  </div>
                )}
              </div>

              {/* 可点击开关的各省三网指标卡片 */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                {pingSeries.map((s, idx) => {
                  const color = PING_COLORS[idx % PING_COLORS.length];
                  const off = hiddenSeries.has(s.name);
                  const liveMeta = node?.ping?.find((p) => p.name === s.name);

                  return (
                    <button
                      key={s.name}
                      className={`flex flex-col gap-1 rounded-xl border p-2.5 text-left transition ${
                        off
                          ? "border-divider/60 bg-default-50/40 opacity-45"
                          : "border-border bg-content1 shadow-xs hover:border-primary/40"
                      }`}
                      title={`点击${off ? "显示" : "隐藏"}「${s.name}」曲线（最低 ${s.min ?? 0}ms / 均值 ${s.avg ?? 0}ms / 最高 ${s.max ?? 0}ms）`}
                      type="button"
                      onClick={() => toggleSeries(s.name)}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-3.5 w-1 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          <span className="truncate text-xs font-semibold text-foreground">
                            {s.name}
                          </span>
                        </div>
                        {liveMeta && (
                          <RouteTag
                            route={liveMeta.route}
                            v6={liveMeta.routeV6}
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] tabular-nums">
                        <span
                          className={`font-bold ${latencyText(s.latest ?? null)}`}
                        >
                          {s.latest !== undefined
                            ? `${Math.round(s.latest)}ms`
                            : "超时"}
                        </span>
                        <span className="text-default-300">·</span>
                        <span className={lossText(s.loss ?? 0)}>
                          {(s.loss ?? 0).toFixed(2)}%
                        </span>
                        {s.volatility !== undefined && s.volatility > 0 && (
                          <>
                            <span className="text-default-300">·</span>
                            <span
                              className="text-default-500"
                              title="抖动指数 (P99-P50 归一化，越小越稳)"
                            >
                              {s.volatility.toFixed(2)}
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* 全宽多线延迟趋势图 */}
              <div className="h-64 text-default-500 sm:h-72">
                {pingRows.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-default-400">
                    暂无该时间段的延迟采样数据
                  </div>
                ) : (
                  <ResponsiveContainer
                    height="100%"
                    initialDimension={{ width: 1, height: 1 }}
                    width="100%"
                  >
                    <ComposedChart
                      data={pingRows}
                      margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                    >
                      <CartesianGrid
                        stroke="currentColor"
                        strokeDasharray="3 3"
                        strokeOpacity={0.18}
                        vertical={false}
                      />
                      <XAxis
                        axisLine={false}
                        dataKey="t"
                        fontSize={11}
                        minTickGap={48}
                        stroke="currentColor"
                        tickFormatter={(t: number) => timeLabel(t, pingRange)}
                        tickLine={false}
                        tickMargin={8}
                      />
                      <YAxis
                        axisLine={false}
                        domain={[
                          (min: number) =>
                            Math.max(0, Math.floor((min - 15) / 10) * 10),
                          (max: number) => Math.ceil((max + 15) / 10) * 10,
                        ]}
                        fontSize={11}
                        stroke="currentColor"
                        tickFormatter={(v: number) => `${Math.round(v)}`}
                        tickLine={false}
                        width={44}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "var(--content1)",
                          border: "1px solid var(--border)",
                          borderRadius: 10,
                          boxShadow: "0 6px 20px rgba(0,0,0,0.08)",
                          color: "var(--foreground)",
                          fontSize: 12,
                        }}
                        cursor={{ stroke: "currentColor", strokeOpacity: 0.25 }}
                        formatter={(value: unknown, name: unknown) => [
                          value === null || value === undefined
                            ? "超时"
                            : msFmt(Number(value)),
                          String(name),
                        ]}
                        itemStyle={{ padding: 0 }}
                        labelFormatter={(t: unknown) =>
                          timeLabel(Number(t), "7d")
                        }
                        labelStyle={{
                          color: "var(--foreground)",
                          marginBottom: 4,
                        }}
                      />
                      {pingSeries.map((s, idx) =>
                        hiddenSeries.has(s.name) ? null : (
                          <Line
                            key={s.name}
                            activeDot={{ r: 3.5 }}
                            connectNulls={false}
                            dataKey={s.name}
                            dot={false}
                            isAnimationActive={false}
                            name={s.name}
                            stroke={PING_COLORS[idx % PING_COLORS.length]}
                            strokeWidth={1.75}
                            type={smoothPing ? "monotone" : "linear"}
                          />
                        ),
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
            </Card>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3 text-xs text-default-500">
            <span className="inline-flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5" />按{" "}
              {Intl.DateTimeFormat().resolvedOptions().timeZone ||
                status?.timezone ||
                "本地时区"}{" "}
              显示
              {error ? ` · ${error}，显示的是上次的数据` : ""}
            </span>
            <a
              className="text-default-500 underline-offset-2 hover:text-foreground hover:underline"
              href="https://vpsoso.com/"
              rel="noopener noreferrer"
              target="_blank"
            >
              Powered by 6神 · vpsoso.com 实时监控网
            </a>
          </footer>
        </>
      )}
    </Shell>
  );
}
