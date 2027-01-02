import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import toast from "react-hot-toast";
import {
  Activity,
  Copy,
  ExternalLink,
  Gauge,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from "lucide-react";

import { getConfigs, updateConfigs } from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { PageHeader, PageTabs, StatusPill } from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  LATENCY_TARGETS_KEY,
  LatencySettings,
} from "@/pages/config/latency-card";
import {
  StatusPageSettings,
  statusPageSummary,
} from "@/pages/config/status-page-card";
import { ConfigLayoutContext, type ConfigLayout } from "@/pages/config/section";
import { Button } from "@/shadcn-bridge/heroui/button";
import { copyWithToast } from "@/utils/clipboard";
import { parseLatencyTargets } from "@/utils/latency-targets";

const noop = () => {};

type ProbeTab = "settings" | "latency";

/**
 * 探针与延迟监测中心（分发 → 探针页）：
 * - Tab 1: 公开探针配置与外观（Bento 12 列双栏）
 * - Tab 2: 延迟测试点（全国 31 省 zstaticcdn.com 三网勾选矩阵）
 */
export default function ProbePage() {
  const location = useLocation();
  const initialTab =
    ((location.state as { tab?: ProbeTab } | null)?.tab ?? "settings") ===
    "latency"
      ? "latency"
      : "settings";
  const [tab, setTab] = useState<ProbeTab>(initialTab);

  useEffect(() => {
    const reqTab = (location.state as { tab?: ProbeTab } | null)?.tab;

    if (reqTab === "latency" || reqTab === "settings") {
      setTab(reqTab);
    }
  }, [location.state]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configs, setConfigs] = useState<Record<string, string>>({});
  const [originalConfigs, setOriginalConfigs] = useState<
    Record<string, string>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getConfigs();

      if (res.code === 0 && res.data) {
        setConfigs(res.data);
        setOriginalConfigs(res.data);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleChange = useCallback((key: string, value: string) => {
    setConfigs((prev) => ({ ...prev, [key]: value }));
  }, []);

  const changedPayload = useMemo(() => {
    const diff: Record<string, string> = {};
    const keys = new Set([
      ...Object.keys(configs),
      ...Object.keys(originalConfigs),
    ]);

    for (const k of keys) {
      if (!k.startsWith("status_page_") && k !== LATENCY_TARGETS_KEY) continue;
      if ((configs[k] ?? "") !== (originalConfigs[k] ?? "")) {
        diff[k] = configs[k] ?? "";
      }
    }

    return diff;
  }, [configs, originalConfigs]);

  const hasChanges = Object.keys(changedPayload).length > 0;
  const enabled = configs.status_page_enabled === "true";
  const publicUrl =
    typeof window !== "undefined" ? `${window.location.origin}/status/` : "";
  const latencyCount = useMemo(
    () => parseLatencyTargets(configs[LATENCY_TARGETS_KEY]).length,
    [configs],
  );

  const handleSave = async () => {
    if (!hasChanges) return;
    setSaving(true);
    try {
      const res = await updateConfigs(changedPayload);

      if (res.code === 0) {
        toast.success("探针与测试点配置已保存");
        setOriginalConfigs((prev) => ({ ...prev, ...changedPayload }));
      } else {
        toast.error(res.msg || "保存失败");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setConfigs(originalConfigs);
  };

  const layout = useMemo<ConfigLayout>(
    () => ({
      mode: "split",
      active: "probe",
      visited: new Set(["probe"]),
      transition: null,
      onTransitionEnd: noop,
      back: noop,
    }),
    [],
  );

  if (loading) return <PageLoadingState message="正在加载探针页配置..." />;

  const probeTabs: Array<{
    key: ProbeTab;
    label: string;
    icon: React.ReactNode;
    badge?: React.ReactNode;
  }> = [
    {
      key: "settings",
      label: "探针配置与外观",
      icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
    },
    {
      key: "latency",
      label: "延迟测试点（全国 31 省）",
      icon: <Gauge className="h-3.5 w-3.5" />,
      badge: (
        <span className="rounded bg-default-100 px-1.5 py-0.5 font-mono text-[10px] text-default-600">
          {latencyCount}
        </span>
      ),
    },
  ];

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="公开免登录实时探针与全国 31 省三网延迟测试点管理（2 秒高频刷新，自动脱敏 IP、端口与节点协议）"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            {hasChanges && (
              <Button
                size="sm"
                startContent={<RotateCcw className="h-3.5 w-3.5" />}
                variant="light"
                onPress={handleReset}
              >
                撤销修改
              </Button>
            )}
            <Button
              color="primary"
              isDisabled={!hasChanges}
              isLoading={saving}
              size="sm"
              startContent={<Save className="h-3.5 w-3.5" />}
              onPress={() => void handleSave()}
            >
              {hasChanges ? "保存修改" : "已保存"}
            </Button>
          </div>
        }
        title="探针页"
      />

      {/* 顶部公开访问链接条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-content1 px-4 py-2.5 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <Activity className="h-4 w-4 shrink-0 text-primary" />
          <span className="text-xs font-semibold text-foreground">
            公开探针地址
          </span>
          <StatusPill
            label={enabled ? "已对外公开" : "未开启"}
            status={enabled ? "ok" : "off"}
          />
          <span className="truncate font-mono text-xs text-default-600">
            {publicUrl || "/status/"}
          </span>
          <span className="hidden text-[11px] text-default-400 md:inline">
            · {statusPageSummary(configs)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            startContent={<Copy className="h-3.5 w-3.5" />}
            variant="bordered"
            onPress={() =>
              void copyWithToast(publicUrl, "已复制公开探针页链接")
            }
          >
            复制链接
          </Button>
          <Button
            color={enabled ? "primary" : "default"}
            endContent={<ExternalLink className="h-3.5 w-3.5" />}
            size="sm"
            variant={enabled ? "flat" : "bordered"}
            onPress={() =>
              window.open("/status/", "_blank", "noopener,noreferrer")
            }
          >
            打开公开探针页
          </Button>
        </div>
      </div>

      {/* 二级 Tab：探针配置与外观 | 延迟测试点 */}
      <div className="[&_.page-tabs]:mb-0">
        <PageTabs tabs={probeTabs} value={tab} onChange={setTab} />
      </div>

      <ConfigLayoutContext.Provider value={layout}>
        {tab === "settings" ? (
          <StatusPageSettings
            configs={configs}
            originalConfigs={originalConfigs}
            onChange={handleChange}
          />
        ) : (
          <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
            <LatencySettings configs={configs} onChange={handleChange} />
          </div>
        )}
      </ConfigLayoutContext.Provider>
    </AnimatedPage>
  );
}
