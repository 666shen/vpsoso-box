import type { PublicStatus, PublicStatusNode, PublicStatusPing } from "@/api";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Clock,
  Cpu,
  HardDrive,
  LayoutGrid,
  List,
  MemoryStick,
  Search,
  Server,
  TriangleAlert,
  Wallet,
} from "lucide-react";

import {
  availabilityText,
  Badge,
  Bar,
  bytesText,
  capacity,
  Card,
  cardClass,
  dayClass,
  daysUntil,
  expiryText,
  fetchStatus,
  GOOD_DAY_DOWN_MIN,
  hostLine,
  latencyText,
  lossText,
  nodeFlag,
  nodeHref,
  Notice,
  pct,
  priceText,
  quotaOf,
  RouteTag,
  Segmented,
  Shell,
  speedText,
  splitBytes,
  uptimeShort,
  usageText,
  usePolling,
  groupOf,
} from "./ui";

import { Spinner } from "@/shadcn-bridge/heroui/spinner";
import { siteConfig } from "@/config/site";

const REFRESH_MS = 2_000;
const VIEW_KEY = "flyx-status:view";

type View = "cards" | "list";
type QuickFilter = "all" | "offline" | "highload" | "expiring";

// Approximate FX rates to CNY for aggregate remaining value estimation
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

function cycleDays(cycle?: string): number {
  switch (cycle) {
    case "month":
      return 30;
    case "quarter":
      return 90;
    case "year":
      return 365;
  }
  const m = (cycle ?? "").match(/^(\d+)([my])$/);

  if (!m) return 30;
  const n = Number(m[1]) || 1;

  return m[2] === "y" ? n * 365 : n * 30;
}

function remainingValue(
  node: PublicStatusNode,
): { raw: number; currency: string; cny: number; days: number } | null {
  if (!node.price || !node.expiry) return null;
  const days = daysUntil(node.expiry);

  if (days <= 0)
    return { raw: 0, currency: node.currency || "CNY", cny: 0, days };
  const totalDays = cycleDays(node.cycle);
  const ratio = Math.min(days / totalDays, 1);
  const raw = node.price * ratio;
  const cur = (node.currency || "CNY").toUpperCase();
  const cny = raw * (FX_TO_CNY[cur] ?? 1);

  return { raw, currency: cur, cny, days };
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

function isHighLoad(node: PublicStatusNode): boolean {
  if (!node.online) return false;

  return (
    (node.cpu ?? 0) >= 80 || (node.mem ?? 0) >= 85 || (node.disk ?? 0) >= 90
  );
}

function isExpiringSoon(node: PublicStatusNode): boolean {
  if (!node.expiry) return false;
  const d = daysUntil(node.expiry);

  return d >= 0 && d <= 14;
}

function sampleBarColor(ms: number): string {
  if (ms < 0) return "bg-red-500/85";
  if (ms < 90) return "bg-emerald-500";
  if (ms < 160) return "bg-lime-500";
  if (ms < 240) return "bg-amber-400";

  return "bg-rose-500";
}

// ---------------------------------------------------------------- pieces

interface KpiCardProps {
  label: string;
  value: string;
  unit?: string;
  sub?: string;
  icon: React.ReactNode;
  valueClass?: string;
  barPct?: number;
}

function KpiCard({
  label,
  value,
  unit,
  sub,
  icon,
  valueClass,
  barPct,
}: KpiCardProps) {
  return (
    <div
      className={`${cardClass} flex min-w-0 flex-col justify-between gap-2 px-4 py-3.5 transition hover:border-primary/35`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-default-500">
          {label}
        </span>
        <span className="shrink-0 text-default-400">{icon}</span>
      </div>
      <div className="flex items-baseline gap-1 truncate">
        <span
          className={`text-xl font-bold tracking-tight tabular-nums ${valueClass ?? "text-foreground"}`}
        >
          {value}
        </span>
        {unit && (
          <span className="truncate text-xs font-medium text-default-500">
            {unit}
          </span>
        )}
      </div>
      {barPct !== undefined ? (
        <div className="space-y-1">
          <Bar value={barPct} />
          {sub && (
            <div className="truncate text-[11px] tabular-nums text-default-500">
              {sub}
            </div>
          )}
        </div>
      ) : (
        sub && (
          <div className="truncate text-[11px] tabular-nums text-default-500">
            {sub}
          </div>
        )
      )}
    </div>
  );
}

const Up = () => (
  <span className="text-emerald-600 dark:text-emerald-400">↑</span>
);
const Down = () => <span className="text-sky-600 dark:text-sky-400">↓</span>;

function PingStrip({ ping }: { ping: PublicStatusPing }) {
  const samples = (ping.samples ?? []).slice(-20);
  const padded =
    samples.length < 20
      ? [...Array(20 - samples.length).fill(null), ...samples]
      : samples;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-default-600">
            {ping.name}
          </span>
          <RouteTag route={ping.route} v6={ping.routeV6} />
        </div>
        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          <span className={`font-semibold ${latencyText(ping.ms)}`}>
            {ping.ms === null ? "超时" : `${ping.ms} ms`}
          </span>
          <span className={`text-[10px] ${lossText(ping.loss)}`}>
            丢包 {ping.loss.toFixed(1)}%
          </span>
        </div>
      </div>
      <div
        aria-label={`${ping.name} 最近延迟趋势`}
        className="flex h-2.5 items-stretch gap-[2px]"
      >
        {padded.map((s, idx) => (
          <span
            key={idx}
            className={`flex-1 rounded-[2px] ${
              s === null ? "bg-default-200/70" : sampleBarColor(s)
            }`}
            title={
              s === null
                ? "无数据"
                : s < 0
                  ? `${ping.name}: 超时`
                  : `${ping.name}: ${s} ms`
            }
          />
        ))}
      </div>
    </div>
  );
}

function Days({ node, days }: { node: PublicStatusNode; days: string[] }) {
  return (
    <div aria-label="每日可用率" className="flex gap-[2px]" role="img">
      {days.map((day, i) => {
        const value = node.availability.days[i] ?? null;
        const down = node.availability.down[i] ?? null;

        return (
          <span
            key={day}
            className={`h-2.5 flex-1 rounded-[2px] ${dayClass(down)}`}
            title={
              value === null || down === null
                ? `${day}：无数据`
                : `${day}：可用 ${pct(value)}${down > 0 ? `，离线约 ${down} 分钟` : ""}`
            }
          />
        );
      })}
    </div>
  );
}

function statusBadge(node: PublicStatusNode) {
  if (!node.online) return <Badge tone="bad">离线</Badge>;
  const up = uptimeShort(node.uptime);

  return (
    <Badge title={up ? `已运行 ${up}` : undefined}>
      {up ? `在线 ${up}` : "在线"}
    </Badge>
  );
}

function MetricBox({
  icon,
  label,
  pctValue,
  subText,
  barValue,
}: {
  icon: React.ReactNode;
  label: string;
  pctValue: string;
  subText: string;
  barValue?: number;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <span className="inline-flex items-center gap-1 text-default-500">
          {icon}
          <span>{label}</span>
        </span>
        <span
          className={`font-semibold tabular-nums ${
            barValue !== undefined ? usageText(barValue) : "text-foreground"
          }`}
        >
          {pctValue}
        </span>
      </div>
      <Bar value={barValue ?? 0} />
      <div className="truncate font-mono text-[10px] tabular-nums text-default-400">
        {subText}
      </div>
    </div>
  );
}

function NodeCard({
  node,
  days,
  showTraffic,
}: {
  node: PublicStatusNode;
  days: string[];
  showTraffic: boolean;
}) {
  const [flag, , name] = nodeFlag(node);
  const live = node.online && node.cpu !== undefined;
  const remaining = node.expiry ? daysUntil(node.expiry) : null;
  const remVal = remainingValue(node);
  const host = hostLine(node);
  const quota = showTraffic ? quotaOf(node) : null;
  const price = priceText(node);
  const totalMonth = (node.monthUp ?? 0) + (node.monthDown ?? 0);

  return (
    <a
      className={`${cardClass} group flex min-w-0 flex-col gap-3 p-4 transition-all hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md ${
        node.online ? "" : "opacity-75"
      }`}
      href={nodeHref(node.id)}
    >
      {/* 头部：在线指示灯 + 名称 + 国旗 */}
      <div className="space-y-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              {node.online && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50" />
              )}
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                  node.online ? "bg-emerald-500" : "bg-red-500"
                }`}
              />
            </span>
            <h3 className="truncate text-[15px] font-bold tracking-tight text-foreground">
              {name}
            </h3>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {flag && <span className="text-base leading-none">{flag}</span>}
          </div>
        </div>

        {/* 标签行：在线时长 + 价格 + 系统摘要 */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className={`rounded-md px-1.5 py-0.5 font-medium ${
              node.online
                ? "bg-default-100 text-default-700"
                : "bg-red-500/12 text-red-600 dark:text-red-400"
            }`}
          >
            {node.online
              ? `在线 ${uptimeShort(node.uptime) || "正常"}`
              : "已离线"}
          </span>
          {price && (
            <span className="rounded-md bg-default-100 px-1.5 py-0.5 font-mono text-default-700">
              {price}
            </span>
          )}
          {host && (
            <span
              className="truncate text-default-400"
              title={node.cpuName || host}
            >
              {host}
            </span>
          )}
        </div>
        {node.note && (
          <p
            className="truncate text-[11px] text-default-500"
            title={node.note}
          >
            {node.note}
          </p>
        )}
      </div>

      {/* 核心 2×2 指标网格：CPU / 内存 / 硬盘 / 流量 */}
      <div className="grid grid-cols-2 gap-x-3.5 gap-y-2.5 border-y border-divider/70 py-2.5">
        <MetricBox
          barValue={live ? node.cpu : 0}
          icon={<Cpu className="h-3 w-3 text-sky-500" />}
          label="CPU"
          pctValue={
            live && node.cpu !== undefined ? `${node.cpu.toFixed(1)}%` : "—"
          }
          subText={
            live && node.load
              ? node.load.map((l) => l.toFixed(2)).join(", ")
              : node.cores
                ? `${node.cores} 核`
                : "—"
          }
        />
        <MetricBox
          barValue={live ? node.mem : 0}
          icon={<MemoryStick className="h-3 w-3 text-emerald-500" />}
          label="内存"
          pctValue={
            live && node.mem !== undefined ? `${node.mem.toFixed(1)}%` : "—"
          }
          subText={
            live && node.memTotal
              ? capacity(node.memUsed, node.memTotal) || "—"
              : "—"
          }
        />
        <MetricBox
          barValue={live ? node.disk : 0}
          icon={<HardDrive className="h-3 w-3 text-amber-500" />}
          label="硬盘"
          pctValue={
            live && node.disk !== undefined ? `${node.disk.toFixed(1)}%` : "—"
          }
          subText={
            live && node.diskTotal
              ? capacity(node.diskUsed, node.diskTotal) || "—"
              : "—"
          }
        />
        {showTraffic ? (
          <MetricBox
            barValue={quota ? quota.pct : undefined}
            icon={<Activity className="h-3 w-3 text-indigo-500" />}
            label="流量"
            pctValue={
              quota ? `${quota.pct.toFixed(1)}%` : bytesText(totalMonth)
            }
            subText={quota ? quota.text : `本月累计`}
          />
        ) : (
          <MetricBox
            barValue={live && node.swapTotal ? node.swap : undefined}
            icon={<Activity className="h-3 w-3 text-indigo-500" />}
            label="连接"
            pctValue={live ? `${(node.tcp ?? 0) + (node.udp ?? 0)}` : "—"}
            subText={live ? `TCP ${node.tcp ?? 0} · UDP ${node.udp ?? 0}` : "—"}
          />
        )}
      </div>

      {/* 实时速率 / 本月上下行 / 剩余天数与价值 */}
      <div className="grid grid-cols-3 gap-2 rounded-lg bg-default-50/70 px-2.5 py-2 text-[11px] dark:bg-default-100/20">
        <div className="min-w-0 space-y-0.5 tabular-nums">
          <div className="truncate font-medium text-emerald-600 dark:text-emerald-400">
            ↑ {live && showTraffic ? speedText(node.speedUp) : "—"}
          </div>
          <div className="truncate font-medium text-sky-600 dark:text-sky-400">
            ↓ {live && showTraffic ? speedText(node.speedDown) : "—"}
          </div>
        </div>
        <div className="min-w-0 space-y-0.5 tabular-nums text-default-600">
          <div className="truncate">
            ↑ {showTraffic ? bytesText(node.monthUp) : "—"}
          </div>
          <div className="truncate">
            ↓ {showTraffic ? bytesText(node.monthDown) : "—"}
          </div>
        </div>
        <div className="min-w-0 space-y-0.5 text-right tabular-nums">
          {remaining !== null ? (
            <>
              <div className={`truncate font-medium ${expiryText(remaining)}`}>
                {remaining < 0 ? "已过期" : `剩 ${remaining} 天`}
              </div>
              <div className="truncate text-[10px] text-default-500">
                {remVal
                  ? `${currencySymbol(remVal.currency)}${remVal.raw.toFixed(remVal.raw >= 100 ? 0 : 2)}`
                  : node.expiry}
              </div>
            </>
          ) : (
            <>
              <div className="truncate text-default-600">
                TCP {live ? (node.tcp ?? 0) : "—"}
              </div>
              <div className="truncate text-[10px] text-default-400">
                UDP {live ? (node.udp ?? 0) : "—"}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 三网 / 区域延迟彩色历史条（Komari 同款） */}
      {node.ping && node.ping.length > 0 && (
        <div className="space-y-2">
          {node.ping.map((p) => (
            <PingStrip key={p.name} ping={p} />
          ))}
        </div>
      )}

      {/* 底部 30 天可用率条 */}
      <div className="mt-auto space-y-1 pt-1">
        <Days days={days} node={node} />
        <div className="flex items-center justify-between text-[11px] text-default-500">
          <span>{days.length} 天可用率</span>
          <span
            className={`font-semibold tabular-nums ${availabilityText(node.availability.d30)}`}
          >
            {pct(node.availability.d30)}
          </span>
        </div>
      </div>
    </a>
  );
}

/** CPU, memory and disk in one table cell: a bar and a figure each. */
function Resources({ node, live }: { node: PublicStatusNode; live: boolean }) {
  const rows: Array<[string, number | undefined, string | undefined]> = [
    ["CPU", node.cpu, live && node.cores ? `${node.cores} 核` : undefined],
    ["内存", node.mem, capacity(node.memUsed, node.memTotal)],
    ["磁盘", node.disk, capacity(node.diskUsed, node.diskTotal)],
  ];

  return (
    <div className="grid w-44 grid-cols-[2rem_minmax(0,1fr)_2.75rem] items-center gap-x-2 gap-y-1 text-xs">
      {rows.map(([label, value, title]) => {
        const v = live ? value : undefined;

        return (
          <Fragment key={label}>
            <span className="text-default-500">{label}</span>
            <span title={live ? title : undefined}>
              <Bar value={v ?? 0} />
            </span>
            <span
              className={`text-right font-medium tabular-nums ${
                v === undefined ? "text-default-400" : usageText(v)
              }`}
            >
              {v === undefined ? "—" : `${v.toFixed(1)}%`}
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

interface Section {
  key: string;
  label: string;
  flag: string;
  nodes: PublicStatusNode[];
}

function NodeTable({
  sections,
  days,
  showTraffic,
}: {
  sections: Section[];
  days: string[];
  showTraffic: boolean;
}) {
  const all = sections.flatMap((x) => x.nodes);
  const showPrice = all.some((n) => priceText(n));
  const columns = 6 + (showTraffic ? 2 : 0) + (showPrice ? 1 : 0);
  const th =
    "h-10 whitespace-nowrap px-3 text-left text-[12px] font-semibold text-default-500";
  const td = "whitespace-nowrap px-3 py-2.5 align-middle";

  return (
    <Card className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-border bg-default-50/60">
            <th className={`${th} pl-4`}>服务器</th>
            <th className={th}>状态</th>
            <th className={th}>资源负载</th>
            {showTraffic && <th className={th}>实时速率</th>}
            {showTraffic && <th className={th}>本月流量</th>}
            <th className={th}>TCP / UDP</th>
            <th className={th}>延迟</th>
            {showPrice && <th className={th}>价格</th>}
            <th className={th}>{days.length} 天可用率</th>
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.key}>
            {sections.length > 1 && (
              <tr className="border-b border-border bg-default-50/40">
                <th
                  className="px-4 py-1.5 text-left text-xs font-medium text-default-500"
                  colSpan={columns}
                >
                  {section.flag && (
                    <span className="mr-1.5">{section.flag}</span>
                  )}
                  {section.label}
                  <span className="ml-1.5 tabular-nums opacity-60">
                    {section.nodes.length}
                  </span>
                </th>
              </tr>
            )}
            {section.nodes.map((node) => {
              const [flag, , name] = nodeFlag(node);
              const live = node.online && node.cpu !== undefined;

              return (
                <tr
                  key={node.id}
                  className="relative border-b border-border last:border-0 hover:bg-default-50"
                >
                  <td className={`${td} pl-4`}>
                    <a
                      className="flex items-center gap-2 rounded-sm outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
                      href={nodeHref(node.id)}
                    >
                      {flag && <span className="text-lg">{flag}</span>}
                      <span className="flex min-w-0 max-w-[13rem] flex-col">
                        <span className="truncate font-semibold" title={name}>
                          {name}
                        </span>
                        {(hostLine(node) || node.note) && (
                          <span
                            className="truncate text-[11px] text-default-500"
                            title={[hostLine(node), node.note]
                              .filter(Boolean)
                              .join(" · ")}
                          >
                            {[hostLine(node), node.note]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </span>
                    </a>
                  </td>
                  <td className={td}>{statusBadge(node)}</td>
                  <td className={td}>
                    <Resources live={live} node={node} />
                  </td>
                  {showTraffic && (
                    <td className={`${td} tabular-nums text-xs`}>
                      {live ? (
                        <>
                          <div>
                            <Up /> {speedText(node.speedUp)}
                          </div>
                          <div>
                            <Down /> {speedText(node.speedDown)}
                          </div>
                        </>
                      ) : (
                        <span className="text-default-400">—</span>
                      )}
                    </td>
                  )}
                  {showTraffic && (
                    <td className={`${td} tabular-nums text-xs`}>
                      <div>
                        <Up /> {bytesText(node.monthUp)}
                      </div>
                      <div>
                        <Down /> {bytesText(node.monthDown)}
                      </div>
                      {quotaOf(node) && (
                        <div
                          className="mt-1 w-28"
                          title={`额度 ${quotaOf(node)?.text}`}
                        >
                          <Bar value={quotaOf(node)?.pct ?? 0} />
                        </div>
                      )}
                    </td>
                  )}
                  <td className={`${td} tabular-nums text-xs`}>
                    {live ? (
                      <span>
                        {node.tcp ?? 0}
                        <span className="text-default-400"> / </span>
                        {node.udp ?? 0}
                      </span>
                    ) : (
                      <span className="text-default-400">—</span>
                    )}
                  </td>
                  <td className={td}>
                    <div className="flex flex-col gap-1 text-xs">
                      {(node.ping ?? []).map((p) => (
                        <div key={p.name} className="flex items-center gap-1.5">
                          <span
                            className="max-w-[4.5rem] truncate text-default-500"
                            title={p.name}
                          >
                            {p.name}
                          </span>
                          <b
                            className={`font-medium tabular-nums ${latencyText(p.ms)}`}
                          >
                            {p.ms === null ? "超时" : `${p.ms}ms`}
                          </b>
                          <RouteTag route={p.route} v6={p.routeV6} />
                        </div>
                      ))}
                      {!node.ping?.length && (
                        <span className="text-default-400">—</span>
                      )}
                    </div>
                  </td>
                  {showPrice && (
                    <td className={`${td} tabular-nums text-xs`}>
                      {priceText(node) || (
                        <span className="text-default-400">—</span>
                      )}
                    </td>
                  )}
                  <td className={`${td} pr-4`}>
                    <div className="flex items-center gap-2.5">
                      <div className="w-20">
                        <Days days={days} node={node} />
                      </div>
                      <span
                        className={`text-xs font-medium tabular-nums ${availabilityText(node.availability.d30)}`}
                      >
                        {pct(node.availability.d30)}
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </Card>
  );
}

// ---------------------------------------------------------------- page

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cards";
  } catch {
    return "cards";
  }
}

/** The public status page: served without a login while the admin has it on. */
export default function StatusPage() {
  const [data, setData] = useState<PublicStatus | null>(null);
  const [error, setError] = useState("");
  const [disabled, setDisabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [region, setRegion] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(storedView);

  const load = useCallback(async () => {
    try {
      const res = await fetchStatus();

      if (res.code === 0) {
        setData(res.data);
        setError("");
        setDisabled(false);
      } else if (res.code === 404) {
        setData(null);
        setError(res.msg || "状态页未开启");
        setDisabled(true);
      } else {
        setError(res.msg || "状态数据暂时不可用");
        setDisabled(false);
      }
    } catch {
      setError("无法连接到面板");
      setDisabled(false);
    } finally {
      setLoading(false);
    }
  }, []);

  usePolling(load, REFRESH_MS);

  const retry = () => {
    setLoading(true);
    void load();
  };

  const title = data?.title || siteConfig.name;

  useEffect(() => {
    document.title = `${title} · 服务器探针`;
  }, [title]);

  const changeView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Private mode
    }
  };

  const groupBy = data?.groupBy ?? "region";

  const groups = useMemo(() => {
    const m = new Map<string, { label: string; flag: string; count: number }>();

    for (const n of data?.nodes ?? []) {
      const g = groupOf(n, groupBy);
      const r = m.get(g.key) ?? { label: g.label, flag: g.flag, count: 0 };

      r.count++;
      m.set(g.key, r);
    }

    return [...m.entries()].sort(
      (a, b) => Number(a[0] === "其他") - Number(b[0] === "其他"),
    );
  }, [data, groupBy]);

  const allNodes = data?.nodes ?? [];
  const offlineCount = useMemo(
    () => allNodes.filter((n) => !n.online).length,
    [allNodes],
  );
  const highLoadCount = useMemo(
    () => allNodes.filter(isHighLoad).length,
    [allNodes],
  );
  const expiringCount = useMemo(
    () => allNodes.filter(isExpiringSoon).length,
    [allNodes],
  );

  // Aggregate Komari-style 6-KPI telemetry
  const agg = useMemo(() => {
    let memUsed = 0;
    let memTotal = 0;
    let diskUsed = 0;
    let diskTotal = 0;
    let remValueCNY = 0;
    let hasRemValue = false;

    for (const n of allNodes) {
      if (n.online) {
        memUsed += n.memUsed ?? 0;
        memTotal += n.memTotal ?? 0;
        diskUsed += n.diskUsed ?? 0;
        diskTotal += n.diskTotal ?? 0;
      }
      const rv = remainingValue(n);

      if (rv) {
        hasRemValue = true;
        remValueCNY += rv.cny;
      }
    }

    return {
      memUsed,
      memTotal,
      memPct: memTotal > 0 ? (memUsed / memTotal) * 100 : undefined,
      diskUsed,
      diskTotal,
      diskPct: diskTotal > 0 ? (diskUsed / diskTotal) * 100 : undefined,
      remValueCNY,
      hasRemValue,
    };
  }, [allNodes]);

  const nodes = useMemo(() => {
    const q = query.trim().toLowerCase();

    return allNodes.filter((n) => {
      if (region && groupOf(n, groupBy).key !== region) return false;
      if (quickFilter === "offline" && n.online) return false;
      if (quickFilter === "highload" && !isHighLoad(n)) return false;
      if (quickFilter === "expiring" && !isExpiringSoon(n)) return false;
      if (
        q &&
        !n.name.toLowerCase().includes(q) &&
        !(n.group ?? "").toLowerCase().includes(q) &&
        !(n.note ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }

      return true;
    });
  }, [allNodes, region, quickFilter, query, groupBy]);

  const sections: Section[] = useMemo(() => {
    if (region || quickFilter !== "all" || groups.length < 2) {
      return [{ key: "all", label: "", flag: "", nodes }];
    }

    return groups
      .map(([key, g]) => ({
        key,
        label: g.label,
        flag: g.flag,
        nodes: nodes.filter((n) => groupOf(n, groupBy).key === key),
      }))
      .filter((x) => x.nodes.length > 0);
  }, [groups, nodes, region, quickFilter, groupBy]);

  const t = data?.totals;
  const offline = allNodes.filter((n) => !n.online);
  const [monthV, monthU] = splitBytes(t ? t.monthUp + t.monthDown : 0);
  const [upV, upU] = splitBytes(t ? t.speedUp : 0);
  const [downV, downU] = splitBytes(t ? t.speedDown : 0);
  const [memUsedV, memUsedU] = splitBytes(agg.memUsed);
  const [diskUsedV, diskUsedU] = splitBytes(agg.diskUsed);

  return (
    <Shell title={title}>
      {loading && !data ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <Spinner label="加载中..." size="lg" />
        </div>
      ) : !data || !t ? (
        disabled ? (
          <Notice title={error}>管理员可在「分发 → 探针页」中开启</Notice>
        ) : (
          <Notice title={error || "状态数据暂时不可用"} onRetry={retry}>
            请稍后再试
          </Notice>
        )
      ) : (
        <>
          {/* 标题与实时刷新指示 */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight">实时监控概览</h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                在线 {t.online} / {t.nodes}
              </span>
            </div>
            <div
              className="flex items-center gap-2 text-xs text-default-500"
              title={`每 ${REFRESH_MS / 1000} 秒自动实时刷新`}
            >
              {error ? (
                <Badge title={error} tone="warn">
                  重试中
                </Badge>
              ) : (
                <Badge>2s 实时</Badge>
              )}
              <span className="tabular-nums">
                {new Date(data.generatedAt).toLocaleTimeString("zh-CN", {
                  hour12: false,
                })}
              </span>
            </div>
          </div>

          {offline.length > 0 && (
            <div
              className={`${cardClass} flex items-center gap-3 border-amber-500/40 bg-amber-500/5 px-4 py-2.5`}
              role="alert"
            >
              <TriangleAlert className="shrink-0 text-amber-500" size={16} />
              <div className="min-w-0 text-xs">
                <span className="font-semibold text-foreground">
                  {offline.length === 1
                    ? `${nodeFlag(offline[0])[2]} 当前离线`
                    : `${offline.length} 台服务器离线`}
                </span>
                <span className="ml-2 text-default-500">
                  {offline.length > 1 &&
                    `${offline.map((n) => nodeFlag(n)[2]).join("、")} · `}
                  其余 {t.online} 台运行正常
                </span>
              </div>
            </div>
          )}

          {/* Komari 同款 6-KPI 全局概览条 */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <KpiCard
              barPct={agg.memPct}
              icon={<MemoryStick className="h-4 w-4" />}
              label="内存用量"
              sub={
                agg.memTotal > 0
                  ? `总量 ${bytesText(agg.memTotal)} (${agg.memPct?.toFixed(1)}%)`
                  : "等待上报"
              }
              unit={memUsedU}
              value={memUsedV}
            />
            <KpiCard
              barPct={agg.diskPct}
              icon={<HardDrive className="h-4 w-4" />}
              label="硬盘用量"
              sub={
                agg.diskTotal > 0
                  ? `总量 ${bytesText(agg.diskTotal)} (${agg.diskPct?.toFixed(1)}%)`
                  : "等待上报"
              }
              unit={diskUsedU}
              value={diskUsedV}
            />
            {agg.hasRemValue ? (
              <KpiCard
                icon={<Wallet className="h-4 w-4" />}
                label="剩余价值"
                sub={`${data.days.length} 天可用率 ${pct(t.d30)}`}
                value={`¥${agg.remValueCNY.toLocaleString("zh-CN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`}
              />
            ) : (
              <KpiCard
                icon={<Server className="h-4 w-4" />}
                label={`${data.days.length} 天可用率`}
                sub={`在线 ${t.online} / ${t.nodes} 台`}
                unit={t.d30 === null ? "" : "%"}
                value={
                  t.d30 === null ? "—" : t.d30.toFixed(t.d30 >= 100 ? 0 : 2)
                }
                valueClass={availabilityText(t.d30)}
              />
            )}
            <KpiCard
              icon={<Activity className="h-4 w-4" />}
              label="本月累计流量"
              sub={
                data.showTraffic
                  ? `↑ ${bytesText(t.monthUp)} · ↓ ${bytesText(t.monthDown)}`
                  : "流量统计已隐藏"
              }
              unit={data.showTraffic ? monthU : ""}
              value={data.showTraffic ? monthV : "—"}
            />
            <KpiCard
              icon={<ArrowUp className="h-4 w-4 text-emerald-500" />}
              label="实时上行"
              sub="所有在线服务器汇总"
              unit={data.showTraffic ? `${upU}/s` : ""}
              value={data.showTraffic ? upV : "—"}
            />
            <KpiCard
              icon={<ArrowDown className="h-4 w-4 text-sky-500" />}
              label="实时下行"
              sub="所有在线服务器汇总"
              unit={data.showTraffic ? `${downU}/s` : ""}
              value={data.showTraffic ? downV : "—"}
            />
          </div>

          {/* 快捷筛选 + 分组 + 搜索 + 视图切换 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", "全部节点", allNodes.length],
                  ["offline", "离线", offlineCount],
                  ["highload", "高负载", highLoadCount],
                  ["expiring", "即将到期", expiringCount],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                    quickFilter === key && !region
                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                      : "border-border bg-background text-default-600 hover:bg-default-100"
                  }`}
                  type="button"
                  onClick={() => {
                    setQuickFilter(key);
                    setRegion("");
                  }}
                >
                  {key === "expiring" && <Clock className="h-3 w-3" />}
                  <span>{label}</span>
                  <span className="tabular-nums opacity-70">{count}</span>
                </button>
              ))}

              {groups.length > 1 && (
                <>
                  <span className="mx-1 h-4 w-px bg-border" />
                  {groups.map(([key, r]) => (
                    <button
                      key={key}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                        region === key
                          ? "border-primary bg-primary/12 text-primary"
                          : "border-dashed border-border text-default-600 hover:bg-default-100"
                      }`}
                      type="button"
                      onClick={() => {
                        setRegion(region === key ? "" : key);
                        setQuickFilter("all");
                      }}
                    >
                      {r.flag && (
                        <span className="text-sm leading-none">{r.flag}</span>
                      )}
                      <span>{r.label}</span>
                      <span className="tabular-nums opacity-65">{r.count}</span>
                    </button>
                  ))}
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative w-44 sm:w-52">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-default-400" />
                <input
                  aria-label="搜索服务器"
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none placeholder:text-default-400 focus:border-primary"
                  placeholder="搜索名称 / 分组 / 备注..."
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <Segmented
                label="视图"
                options={[
                  {
                    key: "cards",
                    label: (
                      <>
                        <LayoutGrid size={14} />
                        卡片
                      </>
                    ),
                  },
                  {
                    key: "list",
                    label: (
                      <>
                        <List size={14} />
                        列表
                      </>
                    ),
                  },
                ]}
                value={view}
                onChange={changeView}
              />
            </div>
          </div>

          {/* 服务器列表 / 4列高密度卡片网格 */}
          {nodes.length === 0 ? (
            <Notice
              title={
                query || quickFilter !== "all" || region
                  ? "没有符合筛选条件的服务器"
                  : "暂无服务器"
              }
            />
          ) : view === "list" ? (
            <NodeTable
              days={data.days}
              sections={sections}
              showTraffic={data.showTraffic}
            />
          ) : (
            sections.map((section) => (
              <section key={section.key} className="flex flex-col gap-2.5">
                {sections.length > 1 && (
                  <h3 className="flex items-center gap-1.5 pt-1 text-sm font-semibold text-default-600">
                    {section.flag && <span>{section.flag}</span>}
                    {section.label}
                    <span className="tabular-nums text-default-400">
                      {section.nodes.length}
                    </span>
                  </h3>
                )}
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-4">
                  {section.nodes.map((node) => (
                    <NodeCard
                      key={node.id}
                      days={data.days}
                      node={node}
                      showTraffic={data.showTraffic}
                    />
                  ))}
                </div>
              </section>
            ))
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-default-500">
            <span>
              点击卡片查看历史趋势 · 每 2 秒自动同步 · 按 {data.timezone} 统计 ·{" "}
              <a
                className="text-default-600 underline-offset-2 hover:text-foreground hover:underline"
                href="https://vpsoso.com/"
                rel="noopener noreferrer"
                target="_blank"
              >
                Vpsoso Box · vpsoso.com
              </a>
            </span>
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-[2px] bg-emerald-500" />
                离线 ≤ {GOOD_DAY_DOWN_MIN} 分钟
              </span>
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-[2px] bg-amber-500" />
                {GOOD_DAY_DOWN_MIN}–30 分钟
              </span>
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-[2px] bg-red-500" />
                超过 30 分钟
              </span>
            </span>
          </footer>
        </>
      )}
    </Shell>
  );
}
