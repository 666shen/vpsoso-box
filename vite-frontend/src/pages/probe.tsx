import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { Activity, Copy, ExternalLink, RotateCcw, Save } from "lucide-react";

import { getConfigs, updateConfigs } from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { PageHeader, StatusPill } from "@/components/page-kit";
import { PageLoadingState } from "@/components/page-state";
import {
  StatusPageSettings,
  statusPageSummary,
} from "@/pages/config/status-page-card";
import { ConfigLayoutContext, type ConfigLayout } from "@/pages/config/section";
import { Button } from "@/shadcn-bridge/heroui/button";
import { copyWithToast } from "@/utils/clipboard";

const noop = () => {};

/**
 * 公开探针页（分发 → 探针页）：
 * 免登录公开服务器探针地址预览、快捷开关、隐私展示项、主题与可见服务器设置。
 */
export default function ProbePage() {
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
      if (!k.startsWith("status_page_")) continue;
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

  const handleSave = async () => {
    if (!hasChanges) return;
    setSaving(true);
    try {
      const res = await updateConfigs(changedPayload);

      if (res.code === 0) {
        toast.success("公开探针页设置已保存");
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

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="对外免登录的实时服务器探针面板：展示在线状态、负载、三网延迟与 30 天可用率（自动脱敏 IP、端口与节点协议）"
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

      {/* 顶部实时探针链接条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-content1 px-4 py-3 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              公开访问地址
            </span>
            <StatusPill
              label={enabled ? "已对外公开" : "未开启"}
              status={enabled ? "ok" : "off"}
            />
            <span className="text-[11px] text-default-400">
              {statusPageSummary(configs)}
            </span>
          </div>
          <div className="truncate font-mono text-xs text-default-600">
            {publicUrl || "/status/"}
          </div>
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

      {/* 探针配置主体 */}
      <ConfigLayoutContext.Provider value={layout}>
        <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] space-y-4">
          <StatusPageSettings
            configs={configs}
            originalConfigs={originalConfigs}
            onChange={handleChange}
          />
        </div>
      </ConfigLayoutContext.Provider>
    </AnimatedPage>
  );
}
