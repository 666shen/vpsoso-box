// Shared pieces of the built-in status theme: formatting, colours and the
// small shadcn/ui-style building blocks (card, badge, segmented tabs, page
// shell) both pages use.
import type { PublicStatus, PublicStatusNode } from "@/api";

import { useEffect } from "react";
import { Moon, Sun } from "lucide-react";

import { BrandLogo } from "@/components/brand-logo";
import { useTheme } from "@/shadcn-bridge/heroui/use-theme";
import { isLoggedIn } from "@/utils/auth";

// ---------------------------------------------------------------- formatting

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** Splits a byte count into a number and its unit, e.g. [3.42, "GB"]. */
export function splitBytes(bytes: number | undefined): [string, string] {
  let v = bytes && bytes > 0 ? bytes : 0;
  let u = 0;

  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u++;
  }

  return [
    u === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : 2),
    UNITS[u],
  ];
}

export const bytesText = (bytes: number | undefined) =>
  splitBytes(bytes).join(" ");
export const speedText = (bps: number | undefined) => `${bytesText(bps)}/s`;

/** "1.2 GB / 4 GB", or undefined when the agent does not report it. */
export const capacity = (used?: number, total?: number) =>
  total ? `${bytesText(used)} / ${bytesText(total)}` : undefined;

export const pct = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined ? "—" : `${v.toFixed(v >= 100 ? 0 : digits)}%`;

/** The regional-indicator flag a name starts with, as [flag, code, rest]. */
export function splitFlag(name: string): [string, string, string] {
  const m = name.match(/^\s*([\u{1F1E6}-\u{1F1FF}]{2})\s*/u);

  if (!m) return ["", "", name];
  const code = [...m[1]]
    .map((c) => String.fromCharCode((c.codePointAt(0) ?? 0) - 0x1f1e6 + 65))
    .join("");

  return [m[1], code, name.slice(m[0].length) || name];
}

/**
 * The node's flag as [flag, code, name]: the flag its name starts with, else
 * the region the panel reports (set by the admin or detected from its address).
 */
export function nodeFlag(node: {
  name: string;
  region?: string;
}): [string, string, string] {
  const split = splitFlag(node.name);
  const code = (node.region ?? "").toUpperCase();

  if (split[0] || !/^[A-Z]{2}$/.test(code)) return split;
  const flag = String.fromCodePoint(
    ...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65),
  );

  return [flag, code, node.name];
}

export const daysUntil = (date: string) => {
  const end = new Date(`${date}T23:59:59`).getTime();

  return Math.ceil((end - Date.now()) / 86_400_000);
};

/** "23 天" / "5 小时" / "12 分钟": how long a server has been up. */
export function uptimeShort(seconds: number | undefined): string {
  if (!seconds || seconds < 0) return "";
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)} 天`;
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)} 小时`;

  return `${Math.max(1, Math.floor(seconds / 60))} 分钟`;
}

/** The node's page under this theme: /status/node/<position>. */
export const nodeHref = (id: number) => `${import.meta.env.BASE_URL}node/${id}`;

/** "Debian 12 · x86_64 · kvm", when the admin shows system information. */
export function hostLine(node: PublicStatusNode): string {
  const os = (node.os ?? "")
    .replace(/\s*\(.*\)\s*$/, "")
    .replace(/\s*GNU\/Linux/, "")
    .replace(/\s+LTS$/, "");
  const virt = node.virtualization === "none" ? "" : node.virtualization;

  return [os, node.arch, virt].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------- colours

// Minutes down a day may have and still count as a good day: a restart or
// a short network blip is not an outage.
export const GOOD_DAY_DOWN_MIN = 5;

export const dayClass = (down: number | null) =>
  down === null
    ? "bg-default-200 dark:bg-default-200"
    : down <= GOOD_DAY_DOWN_MIN
      ? "bg-emerald-500"
      : down <= 30
        ? "bg-amber-500"
        : "bg-red-500";

/** Plain text while fine; colour only when something needs a look. */
export const usageText = (v: number) =>
  v >= 90
    ? "text-red-600 dark:text-red-400"
    : v >= 80
      ? "text-amber-600 dark:text-amber-400"
      : "";

export const usageBar = (v: number) =>
  v >= 90 ? "bg-red-500" : v >= 80 ? "bg-amber-500" : "bg-primary";

export const latencyText = (ms: number | null) =>
  ms === null
    ? "text-red-600 dark:text-red-400"
    : ms >= 200
      ? "text-red-600 dark:text-red-400"
      : ms >= 120
        ? "text-amber-600 dark:text-amber-400"
        : "";

export const lossText = (loss: number) =>
  loss >= 10
    ? "text-red-600 dark:text-red-400"
    : loss >= 1
      ? "text-amber-600 dark:text-amber-400"
      : "text-default-500";

export const availabilityText = (v: number | null | undefined) =>
  v === null || v === undefined
    ? "text-default-500"
    : v >= 99.5
      ? ""
      : v >= 95
        ? "text-amber-600 dark:text-amber-400"
        : "text-red-600 dark:text-red-400";

export const expiryText = (days: number) =>
  days < 7
    ? "text-red-600 dark:text-red-400"
    : days < 30
      ? "text-amber-600 dark:text-amber-400"
      : "";

// ---------------------------------------------------------------- building blocks

export const kpiGlassClass =
  "rounded-2xl border border-white/65 bg-white/46 text-foreground shadow-[0_4px_20px_rgba(30,64,120,0.04)] backdrop-blur-md dark:border-white/10 dark:bg-slate-900/50 dark:shadow-[0_4px_20px_rgba(0,0,0,0.22)]";

export const cardClass =
  "rounded-2xl border border-white/85 bg-white/88 text-foreground shadow-[0_8px_28px_rgba(30,64,120,0.06)] backdrop-blur-md dark:border-white/10 dark:bg-slate-900/78 dark:shadow-[0_8px_28px_rgba(0,0,0,0.32)]";

/** Refined 15x15 SVG distro icon (replaces clunky text pills). */
export function OsIcon({
  os,
  className = "h-4 w-4",
}: {
  os?: string;
  className?: string;
}) {
  const s = (os ?? "").toLowerCase();

  if (!s) return null;
  if (s.includes("debian")) {
    return (
      <svg aria-label="Debian" className={className} viewBox="0 0 24 24">
        <title>{os}</title>
        <path
          d="M14.3 11.4c-.3.4-.9.5-1.3.2-.6-.4-.7-1.3-.2-1.9.7-.9 2-1 2.9-.2 1.2 1.1 1.2 3 .1 4.2-1.4 1.6-3.9 1.6-5.4.1-2-1.9-2-5.1-.1-7.1 2.3-2.4 6.2-2.4 8.6 0 1.4 1.4 2.1 3.3 2 5.3-.1 3.6-2.5 6.8-5.9 7.8-4.2 1.3-8.7-1.1-9.9-5.3C3.9 10.3 6.3 5.8 10.5 4.6c1.5-.4 3.1-.4 4.6.1"
          fill="none"
          stroke="#d70a53"
          strokeLinecap="round"
          strokeWidth="1.9"
        />
      </svg>
    );
  }
  if (s.includes("ubuntu")) {
    return (
      <svg aria-label="Ubuntu" className={className} viewBox="0 0 24 24">
        <title>{os}</title>
        <circle cx="12" cy="12" fill="#e95420" r="9.5" />
        <circle
          cx="12"
          cy="12"
          fill="none"
          r="4.2"
          stroke="#fff"
          strokeWidth="1.6"
        />
        <circle cx="17.2" cy="12" fill="#fff" r="1.4" />
        <circle cx="9.4" cy="7.5" fill="#fff" r="1.4" />
        <circle cx="9.4" cy="16.5" fill="#fff" r="1.4" />
      </svg>
    );
  }
  if (s.includes("alpine")) {
    return (
      <svg aria-label="Alpine" className={className} viewBox="0 0 24 24">
        <title>{os}</title>
        <polygon fill="#0d597f" points="12,3 21,18 3,18" />
        <polyline
          fill="none"
          points="7.5,15.5 11,10.5 14,14.5 16.5,11.5"
          stroke="#fff"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      </svg>
    );
  }

  return (
    <svg aria-label={os || "Linux"} className={className} viewBox="0 0 24 24">
      <title>{os || "Linux"}</title>
      <circle cx="12" cy="12" fill="#64748b" opacity="0.16" r="9.5" />
      <circle
        cx="12"
        cy="10"
        fill="none"
        r="3.5"
        stroke="#475569"
        strokeWidth="1.7"
      />
      <path
        d="M7.5 18.2c1-2.4 2.7-3.7 4.5-3.7s3.5 1.3 4.5 3.7"
        fill="none"
        stroke="#475569"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </svg>
  );
}

export function Card({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={`${cardClass} ${className}`}>{children}</div>;
}

export function Badge({
  tone = "ok",
  children,
  title,
}: {
  tone?: "ok" | "bad" | "warn" | "muted";
  children: React.ReactNode;
  title?: string;
}) {
  const dot =
    tone === "ok"
      ? "bg-emerald-500"
      : tone === "bad"
        ? "bg-red-500"
        : tone === "warn"
          ? "bg-amber-500"
          : "";

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium ${
        tone === "muted"
          ? "border-transparent bg-default-100 text-default-700"
          : tone === "bad"
            ? "border-border text-red-600 dark:text-red-400"
            : "border-border"
      }`}
      title={title}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />}
      {children}
    </span>
  );
}

/** A small rounded label for a return route line, e.g. "CN2 GIA". */
export function RouteTag({ route, v6 }: { route?: string; v6?: string }) {
  if (!route && !v6) return null;

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {route && (
        <span className="truncate rounded bg-default-100 px-1.5 py-px text-[11px] font-medium text-default-700">
          {route}
        </span>
      )}
      {v6 && (
        <span
          className="truncate rounded border border-border px-1.5 py-px text-[11px] text-default-600"
          title="IPv6 回程"
        >
          v6 {v6}
        </span>
      )}
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ key: T; label: React.ReactNode }>;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div
      aria-label={label}
      className="inline-flex shrink-0 rounded-lg bg-default-100 p-[3px]"
      role="tablist"
    >
      {options.map((o) => (
        <button
          key={o.key}
          aria-selected={value === o.key}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[13px] font-medium transition-colors ${
            value === o.key
              ? "bg-background text-foreground shadow-sm dark:border dark:border-border"
              : "text-default-500 hover:text-foreground"
          }`}
          role="tab"
          type="button"
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Bar({
  value,
  colorClass,
}: {
  value: number;
  colorClass?: string;
}) {
  const fill =
    value >= 90
      ? "bg-red-500"
      : value >= 80
        ? "bg-amber-500"
        : (colorClass ?? usageBar(value));

  return (
    <div className="h-[5px] overflow-hidden rounded-full bg-slate-200/75 dark:bg-slate-700/60">
      <div
        className={`h-full rounded-full transition-all duration-300 ${fill}`}
        style={{ width: `${Math.min(Math.max(value, 0), 100)}%` }}
      />
    </div>
  );
}

const buttonBase =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/70 bg-white/75 text-[13px] font-medium shadow-xs backdrop-blur-md transition-colors hover:bg-white dark:border-white/12 dark:bg-slate-900/70 dark:hover:bg-slate-800/80";
const buttonClass = `${buttonBase} px-3`;

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const dark = theme === "dark";

  return (
    <button
      aria-label={dark ? "切换到浅色" : "切换到深色"}
      className={`${buttonBase} w-8`}
      title={dark ? "浅色" : "深色"}
      type="button"
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      {dark ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}

/** The top bar and the page column both pages sit in. */
export function Shell({
  title,
  headerRight,
  children,
}: {
  title: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
}) {
  const home = import.meta.env.BASE_URL;

  return (
    <div
      className="min-h-screen text-foreground"
      style={{
        background: "var(--app-canvas-bg, var(--background))",
        backgroundAttachment: "fixed",
      }}
    >
      <header className="sticky top-0 z-20 border-b border-white/60 bg-white/65 backdrop-blur-md dark:border-white/10 dark:bg-slate-950/65">
        <div className="mx-auto flex h-12 max-w-[87.5rem] items-center gap-2 px-3 sm:h-14 sm:gap-3 sm:px-8">
          <a className="flex min-w-0 items-center gap-2" href={home}>
            <BrandLogo className="h-6 w-6 shrink-0" size={24} />
            <span className="truncate text-sm font-semibold tracking-tight sm:text-base">
              {title}
            </span>
          </a>
          <div className="flex-1" />
          {headerRight}
          <ThemeToggle />
          {isLoggedIn() && (
            <a
              className={`${buttonClass} hidden sm:inline-flex`}
              href="/dashboard"
            >
              进入面板
            </a>
          )}
        </div>
      </header>
      <main className="mx-auto flex max-w-[87.5rem] flex-col gap-3.5 px-3 py-4 sm:gap-4 sm:px-8 sm:py-6">
        {children}
      </main>
    </div>
  );
}

export function Notice({
  title,
  children,
  onRetry,
}: {
  title: string;
  children?: React.ReactNode;
  /** Shows a retry button. */
  onRetry?: () => void;
}) {
  return (
    <Card className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <span className="text-base font-medium">{title}</span>
      {children && <span className="text-sm text-default-500">{children}</span>}
      {onRetry && (
        <button
          className={`${buttonClass} mt-2`}
          type="button"
          onClick={onRetry}
        >
          重试
        </button>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- API

export interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

export async function getJSON<T>(path: string): Promise<Envelope<T>> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  return res.json();
}

/** The public status API (flyxApi 1): no login, the panel's usual envelope. */
export const fetchStatus = () => getJSON<PublicStatus>("/api/v1/public/status");

/**
 * Runs load now, every ms while the page is visible, and at once when the
 * page becomes visible again (a background tab skips the timer, so its data
 * would otherwise stay stale until the next tick).
 */
export function usePolling(load: () => void, ms: number) {
  useEffect(() => {
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, ms);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };

    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, ms]);
}

// ---------------------------------------------------------------- price, groups

const CURRENCY_SIGNS: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  EUR: "€",
  GBP: "£",
  HKD: "HK$",
  JPY: "JP¥",
  TWD: "NT$",
  SGD: "S$",
  KRW: "₩",
};

/** "年", "季", "月", "6 个月", "2 年" for a renewal cycle. */
export function cycleText(cycle?: string): string {
  switch (cycle) {
    case "month":
      return "月";
    case "quarter":
      return "季";
    case "year":
      return "年";
  }
  const m = (cycle ?? "").match(/^(\d+)([my])$/);

  if (!m) return "";

  return m[2] === "y" ? `${m[1]} 年` : `${m[1]} 个月`;
}

/** "¥151.2/年", or "" when the server has no price shown. */
export function priceText(node: PublicStatusNode): string {
  if (!node.price) return "";
  const cur = node.currency || "CNY";
  const sign = CURRENCY_SIGNS[cur];
  const amount = `${sign ?? `${cur} `}${node.price}`;
  const cycle = cycleText(node.cycle);

  return cycle ? `${amount}/${cycle}` : amount;
}

/**
 * The group a server is listed under: the admin's group, or its region,
 * as the page groups them; "其他" for servers without one.
 */
export function groupOf(
  node: PublicStatusNode,
  by: PublicStatus["groupBy"],
): { key: string; label: string; flag: string } {
  if (by === "group") {
    const g = node.group?.trim() ?? "";

    return { key: g || "其他", label: g || "其他", flag: "" };
  }
  const [flag, code] = nodeFlag(node);

  return { key: code || "其他", label: code || "其他", flag };
}

/** "300 GB / 1 TB" and the share used, when the server has a quota. */
export function quotaOf(
  node: PublicStatusNode,
): { text: string; pct: number } | null {
  if (!node.quota) return null;
  const used = node.quotaUsed ?? 0;

  return {
    text: `${bytesText(used)} / ${bytesText(node.quota)}`,
    pct: Math.min((used / node.quota) * 100, 100),
  };
}
