import type { PublicStatus, PublicStatusNode, PublicStatusPing } from "@/api";

import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  GripVertical,
  HardDrive,
  LayoutGrid,
  List,
  Megaphone,
  MemoryStick,
  RotateCcw,
  Search,
  Server,
  TriangleAlert,
  Wallet,
} from "lucide-react";

import {
  Badge,
  Bar,
  bytesText,
  capacity,
  Card,
  cardClass,
  daysUntil,
  expiryText,
  fetchStatus,
  hostLine,
  kpiGlassClass,
  latencyText,
  lossText,
  nodeFlag,
  nodeHref,
  Notice,
  OsIcon,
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
const COLS_KEY = "vpsoso-status:cols";
const ORDER_KEY = "vpsoso-status:order";

function storedOrder(): number[] {
  try {
    const raw = localStorage.getItem(ORDER_KEY);

    if (!raw) return [];
    const parsed = JSON.parse(raw);

    return Array.isArray(parsed)
      ? parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
      : [];
  } catch {
    return [];
  }
}

async function persistAdminNodeOrder(ids: number[]): Promise<void> {
  try {
    const token = localStorage.getItem("token");

    if (!token) return;
    await fetch("/api/v1/config/update-single", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: token,
      },
      body: JSON.stringify({
        name: "status_page_node_order",
        value: ids.join(","),
      }),
    });
  } catch {
    // non-admin or network error; local order still applies smoothly
  }
}

type View = "cards" | "list";
type QuickFilter = "all" | "offline" | "highload" | "expiring";
type SortBy = "default" | "traffic" | "load" | "expiry";
type ColChoice = "auto" | "2" | "3" | "4" | "5" | "6";

function resolveGridColsClass(choice: ColChoice, count: number): string {
  const eff =
    choice === "auto" ? (count <= 2 ? "2" : count === 3 ? "3" : "4") : choice;

  switch (eff) {
    case "2":
      return "grid-cols-1 md:grid-cols-2";
    case "3":
      return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
    case "5":
      return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5";
    case "6":
      return "grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6";
    default:
      return "grid-cols-1 md:grid-cols-2 xl:grid-cols-4";
  }
}

function storedCols(): ColChoice | null {
  try {
    const v = localStorage.getItem(COLS_KEY);

    if (
      v === "auto" ||
      v === "2" ||
      v === "3" ||
      v === "4" ||
      v === "5" ||
      v === "6"
    ) {
      return v;
    }
  } catch {
    // ignore
  }

  return null;
}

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

function KpiCard({
  label,
  value,
  unit,
  inlineTotal,
  icon,
  valueClass,
}: {
  label: string;
  value: string;
  unit?: string;
  inlineTotal?: string;
  icon: React.ReactNode;
  valueClass?: string;
}) {
  return (
    <div
      className={`${kpiGlassClass} flex min-w-0 flex-col justify-between gap-3 px-4 py-3.5 transition hover:border-white/90 dark:hover:border-white/20`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[12px] font-medium text-slate-500 dark:text-slate-400">
          {label}
        </span>
        <span className="shrink-0 text-slate-400/75">{icon}</span>
      </div>
      <div className="flex items-baseline gap-1 truncate">
        <span
          className={`text-[22px] font-semibold leading-none tracking-tight tabular-nums ${valueClass ?? "text-slate-900 dark:text-slate-100"}`}
        >
          {value}
        </span>
        {unit && (
          <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400">
            {unit}
          </span>
        )}
        {inlineTotal && (
          <span className="truncate text-[12px] font-normal tabular-nums text-slate-400 dark:text-slate-500">
            / {inlineTotal}
          </span>
        )}
      </div>
    </div>
  );
}

const Up = () => (
  <span className="text-emerald-600 dark:text-emerald-400">↑</span>
);
const Down = () => <span className="text-sky-600 dark:text-sky-400">↓</span>;

function PingStrip({ ping }: { ping: PublicStatusPing }) {
  const samples = (ping.samples ?? []).slice(-14);
  const padded =
    samples.length < 14
      ? [...Array(14 - samples.length).fill(null), ...samples]
      : samples;

  const shortName = ping.name.length > 6 ? ping.name.slice(0, 6) : ping.name;

  return (
    <div
      className="grid grid-cols-2 gap-3"
      title={`${ping.name}${ping.route ? ` (${ping.route})` : ""} · 延迟 ${ping.ms === null ? "超时" : `${ping.ms}ms`} · 丢包 ${ping.loss.toFixed(1)}%${ping.volatility ? ` · 抖动 ${ping.volatility.toFixed(2)}` : ""}`}
    >
      {/* 左半边：运营商 + 延迟 ms + 彩色延迟竖条 */}
      <div className="min-w-0 space-y-1">
        <div className="flex items-baseline justify-between gap-1 text-[11px]">
          <span className="truncate font-medium text-slate-600 dark:text-slate-300">
            {shortName}
          </span>
          <span
            className={`shrink-0 font-medium tabular-nums ${
              ping.ms === null
                ? "text-rose-500"
                : "text-slate-700 dark:text-slate-200"
            }`}
          >
            {ping.ms === null ? "超时" : `${ping.ms} ms`}
          </span>
        </div>
        <div className="flex h-[10px] items-stretch gap-[2px]">
          {padded.map((s, idx) => (
            <span
              key={idx}
              className={`flex-1 rounded-[2px] ${
                s === null
                  ? "bg-slate-200/75 dark:bg-slate-700/60"
                  : sampleBarColor(s)
              }`}
            />
          ))}
        </div>
      </div>

      {/* 右半边：丢包率 + 独立绿色/红色竖条 */}
      <div className="min-w-0 space-y-1">
        <div className="flex items-baseline justify-between gap-1 text-[11px]">
          <span className="text-slate-400">丢包</span>
          <span
            className={`shrink-0 font-medium tabular-nums ${
              ping.loss > 0
                ? lossText(ping.loss)
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {ping.loss.toFixed(1)}%
          </span>
        </div>
        <div className="flex h-[10px] items-stretch gap-[2px]">
          {padded.map((s, idx) => (
            <span
              key={idx}
              className={`flex-1 rounded-[2px] ${
                s === null
                  ? "bg-slate-200/75 dark:bg-slate-700/60"
                  : s < 0
                    ? "bg-rose-500"
                    : "bg-emerald-500"
              }`}
            />
          ))}
        </div>
      </div>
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
  barColor,
  pctClass,
}: {
  icon: React.ReactNode;
  label: string;
  pctValue: string;
  subText: string;
  barValue?: number;
  barColor?: string;
  pctClass?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-1 text-[12px]">
        <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
          {icon}
          <span>{label}</span>
        </span>
        <span
          className={`font-medium tabular-nums ${
            pctClass ??
            (barValue !== undefined
              ? usageText(barValue) || "text-slate-800 dark:text-slate-100"
              : "text-slate-800 dark:text-slate-100")
          }`}
        >
          {pctValue}
        </span>
      </div>
      <Bar colorClass={barColor} value={barValue ?? 0} />
      <div className="truncate text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
        {subText}
      </div>
    </div>
  );
}

function NodeCard({
  node,
  showTraffic,
  sortable,
}: {
  node: PublicStatusNode;
  showTraffic: boolean;
  sortable?: boolean;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: node.id, disabled: !sortable });
  const [flag, , name] = nodeFlag(node);
  const live = node.online && node.cpu !== undefined;
  const remaining = node.expiry ? daysUntil(node.expiry) : null;
  const remVal = remainingValue(node);
  const quota = showTraffic ? quotaOf(node) : null;
  const price = priceText(node);
  const totalMonth = (node.monthUp ?? 0) + (node.monthDown ?? 0);

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 30 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      className={`min-w-0 rounded-2xl ${
        sortable ? "touch-none cursor-grab active:cursor-grabbing" : ""
      } ${isDragging ? "scale-[1.02] shadow-2xl opacity-90" : ""}`}
      style={style}
      {...(sortable ? attributes : {})}
      {...(sortable ? listeners : {})}
    >
      <a
        className={`${cardClass} group flex h-full min-w-0 flex-col gap-3.5 p-4 transition-shadow duration-200 hover:shadow-[0_12px_32px_rgba(30,64,120,0.1)] ${
          node.online ? "" : "opacity-75"
        }`}
        draggable={false}
        href={nodeHref(node.id)}
        onClick={(e) => {
          if (isDragging) e.preventDefault();
        }}
      >
        {/* 头部：在线指示灯 + 名称 + 精致 SVG 系统图标 + 国旗 */}
        <div className="space-y-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {sortable && (
                <GripVertical
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-slate-400/70 transition-colors group-hover:text-primary"
                />
              )}
              <span className="relative flex h-2 w-2 shrink-0">
                {node.online && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-55" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    node.online ? "bg-emerald-500" : "bg-rose-500"
                  }`}
                />
              </span>
              <h3 className="truncate text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                {name}
              </h3>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <OsIcon className="h-4 w-4 shrink-0" os={node.os} />
              {flag && <span className="text-[17px] leading-none">{flag}</span>}
            </div>
          </div>

          {/* 轻柔胶囊行：在线天数 + 价格 */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className={`rounded-md px-2 py-0.5 font-medium tabular-nums ${
                node.online
                  ? "bg-slate-100/90 text-slate-600 dark:bg-slate-800/80 dark:text-slate-300"
                  : "bg-rose-500/12 text-rose-600 dark:text-rose-400"
              }`}
            >
              {node.online
                ? `在线 ${uptimeShort(node.uptime) || "正常"}`
                : "已离线"}
            </span>
            {price && (
              <span className="rounded-md bg-slate-100/90 px-2 py-0.5 font-medium tabular-nums text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
                {price}
              </span>
            )}
          </div>
        </div>

        {/* 核心 2×2 四色语义进度网格：CPU / 内存 / 硬盘 / 流量 */}
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <MetricBox
            barColor="bg-sky-400"
            barValue={live ? node.cpu : 0}
            icon={<Cpu className="h-3.5 w-3.5 text-sky-500" />}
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
            barColor="bg-emerald-500"
            barValue={live ? node.mem : 0}
            icon={<MemoryStick className="h-3.5 w-3.5 text-emerald-500" />}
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
            barColor="bg-amber-500"
            barValue={live ? node.disk : 0}
            icon={<HardDrive className="h-3.5 w-3.5 text-amber-500" />}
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
              barColor="bg-cyan-500"
              barValue={quota ? quota.pct : undefined}
              icon={<Activity className="h-3.5 w-3.5 text-cyan-500" />}
              label="流量"
              pctClass={
                quota && quota.pct < 80
                  ? "text-teal-600 dark:text-teal-400"
                  : undefined
              }
              pctValue={
                quota ? `${quota.pct.toFixed(1)}%` : bytesText(totalMonth)
              }
              subText={quota ? quota.text : "本月累计"}
            />
          ) : (
            <MetricBox
              barColor="bg-indigo-400"
              barValue={live && node.swapTotal ? node.swap : undefined}
              icon={<Activity className="h-3.5 w-3.5 text-indigo-500" />}
              label="连接"
              pctValue={live ? `${(node.tcp ?? 0) + (node.udp ?? 0)}` : "—"}
              subText={
                live ? `TCP ${node.tcp ?? 0} · UDP ${node.udp ?? 0}` : "—"
              }
            />
          )}
        </div>

        {/* 通透无底框三列实时数据行 */}
        <div className="grid grid-cols-3 gap-2 border-t border-slate-200/60 pt-2.5 text-[11px] dark:border-slate-700/50">
          <div className="min-w-0 space-y-1 tabular-nums">
            <div className="truncate font-medium text-emerald-600 dark:text-emerald-400">
              ↑ {live && showTraffic ? speedText(node.speedUp) : "—"}
            </div>
            <div className="truncate font-medium text-sky-600 dark:text-sky-400">
              ↓ {live && showTraffic ? speedText(node.speedDown) : "—"}
            </div>
          </div>
          <div className="min-w-0 space-y-1 tabular-nums text-slate-600 dark:text-slate-300">
            <div className="truncate">
              ↑ {showTraffic ? bytesText(node.monthUp) : "—"}
            </div>
            <div className="truncate">
              ↓ {showTraffic ? bytesText(node.monthDown) : "—"}
            </div>
          </div>
          <div className="min-w-0 space-y-1 text-right tabular-nums">
            {remaining !== null ? (
              <>
                <div
                  className={`truncate font-medium ${expiryText(remaining) || "text-slate-600 dark:text-slate-300"}`}
                >
                  {remaining < 0 ? "已过期" : `剩余 ${remaining} 天`}
                </div>
                <div className="truncate text-slate-500 dark:text-slate-400">
                  {remVal
                    ? `${currencySymbol(remVal.currency)}${remVal.raw.toFixed(remVal.raw >= 100 ? 0 : 2)}`
                    : node.expiry}
                </div>
              </>
            ) : (
              <>
                <div className="truncate text-slate-600 dark:text-slate-300">
                  TCP {live ? (node.tcp ?? 0) : "—"}
                </div>
                <div className="truncate text-slate-400">
                  UDP {live ? (node.udp ?? 0) : "—"}
                </div>
              </>
            )}
          </div>
        </div>

        {/* 三网 / 区域双列对齐延迟 & 丢包历史条（Komari 原版同款布局） */}
        {node.ping && node.ping.length > 0 && (
          <div className="space-y-2 border-t border-slate-200/60 pt-2.5 dark:border-slate-700/50">
            {node.ping.map((p) => (
              <PingStrip key={p.name} ping={p} />
            ))}
          </div>
        )}
      </a>
    </div>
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
  showTraffic,
}: {
  sections: Section[];
  showTraffic: boolean;
}) {
  const all = sections.flatMap((x) => x.nodes);
  const showPrice = all.some((n) => priceText(n));
  const columns = 5 + (showTraffic ? 2 : 0) + (showPrice ? 1 : 0);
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
            {showPrice && <th className={`${th} pr-4`}>价格</th>}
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
                    <td className={`${td} pr-4 tabular-nums text-xs`}>
                      {priceText(node) || (
                        <span className="text-default-400">—</span>
                      )}
                    </td>
                  )}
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
  const [sortBy, setSortBy] = useState<SortBy>("default");
  const [colOverride, setColOverride] = useState<ColChoice | null>(storedCols);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(storedView);
  const [customOrder, setCustomOrder] = useState<number[]>(storedOrder);
  const [orderSavedFlash, setOrderSavedFlash] = useState(false);
  const isDraggingRef = useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const effectiveCols: ColChoice =
    colOverride ??
    ((data?.columns === "auto" ||
    data?.columns === "2" ||
    data?.columns === "3" ||
    data?.columns === "4" ||
    data?.columns === "5" ||
    data?.columns === "6"
      ? data.columns
      : "4") as ColChoice);

  const changeCols = (next: ColChoice) => {
    setColOverride(next);
    try {
      localStorage.setItem(COLS_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    isDraggingRef.current = false;
    const { active, over } = event;

    if (!over || active.id === over.id) return;
    const fromId = Number(active.id);
    const toId = Number(over.id);
    const baseIds = (data?.nodes ?? []).map((n) => n.id);
    const merged = [
      ...customOrder.filter((id) => baseIds.includes(id)),
      ...baseIds.filter((id) => !customOrder.includes(id)),
    ];
    const fromIdx = merged.indexOf(fromId);
    const toIdx = merged.indexOf(toId);

    if (fromIdx < 0 || toIdx < 0) return;
    const next = arrayMove(merged, fromIdx, toIdx);

    setCustomOrder(next);
    setOrderSavedFlash(true);
    window.setTimeout(() => setOrderSavedFlash(false), 2000);
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    void persistAdminNodeOrder(next);
  };

  const resetCustomOrder = () => {
    setCustomOrder([]);
    try {
      localStorage.removeItem(ORDER_KEY);
    } catch {
      // ignore
    }
    void persistAdminNodeOrder([]);
  };

  const load = useCallback(async () => {
    if (isDraggingRef.current) return;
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

  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >({});
  const toggleGroupCollapse = (key: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));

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

    const filtered = allNodes.filter((n) => {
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

    if (sortBy === "default") {
      if (customOrder.length === 0) return filtered;
      const rank = new Map<number, number>();

      customOrder.forEach((id, idx) => rank.set(id, idx));

      return [...filtered].sort((a, b) => {
        const ra = rank.get(a.id);
        const rb = rank.get(b.id);

        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;

        return 0;
      });
    }

    return [...filtered].sort((a, b) => {
      if (sortBy === "traffic") {
        return (
          (b.monthUp ?? 0) +
          (b.monthDown ?? 0) -
          ((a.monthUp ?? 0) + (a.monthDown ?? 0))
        );
      }
      if (sortBy === "load") {
        return (b.cpu ?? -1) - (a.cpu ?? -1);
      }
      const da = a.expiry ? daysUntil(a.expiry) : Number.MAX_SAFE_INTEGER;
      const db = b.expiry ? daysUntil(b.expiry) : Number.MAX_SAFE_INTEGER;

      return da - db;
    });
  }, [allNodes, region, quickFilter, query, groupBy, sortBy, customOrder]);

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

  const headerRight = data ? (
    <div
      className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400"
      title={`每 ${REFRESH_MS / 1000} 秒自动实时刷新`}
    >
      {error ? (
        <Badge title={error} tone="warn">
          重试中
        </Badge>
      ) : (
        <Badge>2s 实时</Badge>
      )}
      <span className="hidden tabular-nums sm:inline">
        {new Date(data.generatedAt).toLocaleTimeString("zh-CN", {
          hour12: false,
        })}
      </span>
    </div>
  ) : null;

  return (
    <Shell headerRight={headerRight} title={title}>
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

          {data.notice && (
            <div className="flex items-center gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/8 px-3.5 py-2.5 text-xs text-slate-700 backdrop-blur-md dark:border-sky-400/25 dark:bg-sky-500/12 dark:text-slate-200">
              <Megaphone className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
              <span className="leading-relaxed">{data.notice}</span>
            </div>
          )}

          {/* Komari 同款 6-KPI 超薄高透毛玻璃概览条 */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-3 xl:grid-cols-6">
            <KpiCard
              icon={<MemoryStick className="h-4 w-4" />}
              inlineTotal={
                agg.memTotal > 0 ? bytesText(agg.memTotal) : undefined
              }
              label="内存用量"
              unit={memUsedU}
              value={memUsedV}
            />
            <KpiCard
              icon={<HardDrive className="h-4 w-4" />}
              inlineTotal={
                agg.diskTotal > 0 ? bytesText(agg.diskTotal) : undefined
              }
              label="硬盘用量"
              unit={diskUsedU}
              value={diskUsedV}
            />
            {agg.hasRemValue ? (
              <KpiCard
                icon={<Wallet className="h-4 w-4" />}
                label="剩余价值"
                value={`¥${agg.remValueCNY.toLocaleString("zh-CN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`}
              />
            ) : (
              <KpiCard
                icon={<Server className="h-4 w-4" />}
                inlineTotal={`${t.nodes} 台`}
                label="在线服务器"
                value={String(t.online)}
                valueClass={
                  t.online < t.nodes ? "text-rose-600 dark:text-rose-400" : ""
                }
              />
            )}
            <KpiCard
              icon={<Activity className="h-4 w-4" />}
              label="累计流量"
              unit={data.showTraffic ? monthU : ""}
              value={data.showTraffic ? monthV : "—"}
            />
            <KpiCard
              icon={<ArrowUp className="h-4 w-4" />}
              label="实时上行"
              unit={data.showTraffic ? `${upU}/s` : ""}
              value={data.showTraffic ? upV : "—"}
            />
            <KpiCard
              icon={<ArrowDown className="h-4 w-4" />}
              label="实时下行"
              unit={data.showTraffic ? `${downU}/s` : ""}
              value={data.showTraffic ? downV : "—"}
            />
          </div>

          {/* 快捷筛选 + 分组 + 搜索 + 视图切换 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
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
                  className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors ${
                    quickFilter === key && !region
                      ? "bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/25 dark:bg-emerald-500/20 dark:text-emerald-300"
                      : "bg-white/45 text-slate-600 hover:bg-white/75 dark:bg-slate-900/45 dark:text-slate-300 dark:hover:bg-slate-800/70"
                  }`}
                  type="button"
                  onClick={() => {
                    setQuickFilter(key);
                    setRegion("");
                  }}
                >
                  {key === "expiring" && <Clock className="h-3 w-3" />}
                  <span>{label}</span>
                  <span className="tabular-nums opacity-65">{count}</span>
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

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-40 sm:w-48">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-default-400" />
                <input
                  aria-label="搜索服务器"
                  className="h-8 w-full rounded-lg border border-white/70 bg-white/75 pl-8 pr-3 text-xs outline-none backdrop-blur-md placeholder:text-default-400 focus:border-primary dark:border-white/12 dark:bg-slate-900/70"
                  placeholder="搜索名称 / 分组 / 备注..."
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select
                aria-label="排序方式"
                className="h-8 rounded-lg border border-white/70 bg-white/75 px-2 text-xs text-foreground outline-none backdrop-blur-md focus:border-primary dark:border-white/12 dark:bg-slate-900/70"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
              >
                <option value="default">默认排序</option>
                <option value="traffic">按本月流量</option>
                <option value="load">按 CPU 负载</option>
                <option value="expiry">按到期时间</option>
              </select>
              {orderSavedFlash && (
                <span className="inline-flex h-8 items-center rounded-lg bg-emerald-500/15 px-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  ✓ 排序已保存
                </span>
              )}
              {sortBy === "default" && customOrder.length > 0 && (
                <button
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/70 bg-white/75 px-2 text-xs text-slate-600 backdrop-blur-md transition hover:border-primary/40 hover:text-foreground dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-300"
                  title="恢复服务器默认顺序"
                  type="button"
                  onClick={resetCustomOrder}
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>重置排序</span>
                </button>
              )}
              {view === "cards" && (
                <select
                  aria-label="每行卡片列数"
                  className="hidden h-8 rounded-lg border border-white/70 bg-white/75 px-2 text-xs text-foreground outline-none backdrop-blur-md focus:border-primary md:block dark:border-white/12 dark:bg-slate-900/70"
                  title="自定义每行卡片列数"
                  value={effectiveCols}
                  onChange={(e) => changeCols(e.target.value as ColChoice)}
                >
                  <option value="auto">列数：自动</option>
                  <option value="2">每行 2 列</option>
                  <option value="3">每行 3 列</option>
                  <option value="4">每行 4 列</option>
                  <option value="5">每行 5 列</option>
                  <option value="6">每行 6 列</option>
                </select>
              )}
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
            <NodeTable sections={sections} showTraffic={data.showTraffic} />
          ) : (
            sections.map((section) => {
              const collapsed = !!collapsedGroups[section.key];

              return (
                <section key={section.key} className="flex flex-col gap-2.5">
                  {sections.length > 1 && (
                    <button
                      className="flex w-fit items-center gap-1.5 rounded-lg px-1.5 py-0.5 pt-1 text-sm font-semibold text-default-600 transition hover:bg-white/50 hover:text-foreground dark:hover:bg-slate-800/60"
                      type="button"
                      onClick={() => toggleGroupCollapse(section.key)}
                    >
                      {collapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-default-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-default-400" />
                      )}
                      {section.flag && <span>{section.flag}</span>}
                      <span>{section.label}</span>
                      <span className="tabular-nums text-default-400">
                        {section.nodes.length}
                      </span>
                    </button>
                  )}
                  {!collapsed && (
                    <DndContext
                      collisionDetection={closestCenter}
                      sensors={sensors}
                      onDragCancel={() => {
                        isDraggingRef.current = false;
                      }}
                      onDragEnd={handleDragEnd}
                      onDragStart={() => {
                        isDraggingRef.current = true;
                      }}
                    >
                      <SortableContext
                        items={section.nodes.map((n) => n.id)}
                        strategy={rectSortingStrategy}
                      >
                        <div
                          className={`grid gap-3.5 ${resolveGridColsClass(effectiveCols, section.nodes.length)}`}
                        >
                          {section.nodes.map((node) => (
                            <NodeCard
                              key={node.id}
                              node={node}
                              showTraffic={data.showTraffic}
                              sortable={sortBy === "default"}
                            />
                          ))}
                        </div>
                      </SortableContext>
                    </DndContext>
                  )}
                </section>
              );
            })
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-default-500">
            <span>
              点击卡片查看历史趋势 · 支持拖动卡片自由排序 · 每 2 秒自动同步 · 按{" "}
              {Intl.DateTimeFormat().resolvedOptions().timeZone ||
                data.timezone}{" "}
              统计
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
