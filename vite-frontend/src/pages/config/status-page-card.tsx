import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import {
  Eye,
  Palette,
  RotateCcw,
  Server,
  SlidersHorizontal,
} from "lucide-react";

import { getNodeList, resetNodeLatencyHistory } from "@/api";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Checkbox } from "@/shadcn-bridge/heroui/checkbox";
import { Input } from "@/shadcn-bridge/heroui/input";
import { Switch } from "@/shadcn-bridge/heroui/switch";
import { StatusThemeManager } from "@/pages/config/status-theme-manager";

interface StatusPageSettingsProps {
  configs: Record<string, string>;
  originalConfigs: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

const HIDDEN_KEY = "status_page_hidden_nodes";

const hiddenIds = (configs: Record<string, string>) =>
  new Set(
    (configs[HIDDEN_KEY] ?? "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0),
  );

/** One line for the collapsed section, e.g. "已开启 · 隐藏 2 台". */
export function statusPageSummary(configs: Record<string, string>): string {
  if (configs.status_page_enabled !== "true") return "未开启";
  const hidden = hiddenIds(configs).size;

  return [
    "已开启",
    configs.status_page_show_traffic === "false" ? "不显示流量" : "",
    hidden ? `隐藏 ${hidden} 台` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * 公开探针页 Bento 配置面板：
 * 左侧（7列）展示开关卡片与公开服务器列表；右侧（5列）展示主题与外观设置，消除大片留白。
 */
export function StatusPageSettings({
  configs,
  originalConfigs,
  onChange,
}: StatusPageSettingsProps) {
  const [nodes, setNodes] = useState<
    Array<{ id: number; name: string; status: number }>
  >([]);
  const [resettingLoss, setResettingLoss] = useState(false);
  const enabled = configs.status_page_enabled === "true";

  const handleResetLatencyHistory = async () => {
    setResettingLoss(true);
    try {
      const res = await resetNodeLatencyHistory();

      if (res.code === 0) {
        toast.success("已清空历史丢包与延迟样本，新数据将按精准算法重新累计");
      } else {
        toast.error(res.msg || "清空失败");
      }
    } catch {
      toast.error("清空失败");
    } finally {
      setResettingLoss(false);
    }
  };
  const hidden = hiddenIds(configs);

  useEffect(() => {
    getNodeList()
      .then((res) => {
        if (res.code === 0 && Array.isArray(res.data)) {
          setNodes(
            res.data.map((n) => ({
              id: n.id,
              name: n.name,
              status: Number(n.status ?? 0),
            })),
          );
        }
      })
      .catch(() => {});
  }, []);

  const changedClass = (key: string) =>
    configs[key] !== originalConfigs[key]
      ? "border-warning-300 data-[hover=true]:border-warning-400"
      : "";

  const setHidden = (id: number, hide: boolean) => {
    const next = new Set(hidden);

    if (hide) next.add(id);
    else next.delete(id);
    onChange(HIDDEN_KEY, [...next].sort((a, b) => a - b).join(","));
  };

  const setAllVisible = (visible: boolean) => {
    if (visible) {
      onChange(HIDDEN_KEY, "");
    } else {
      onChange(
        HIDDEN_KEY,
        nodes
          .map((n) => n.id)
          .sort((a, b) => a - b)
          .join(","),
      );
    }
  };

  const switchCards: Array<{
    key: string;
    label: string;
    desc: string;
    on: boolean;
  }> = [
    {
      key: "status_page_enabled",
      label: "开启公开探针页",
      desc: "免登录访问，自动脱敏 IP、端口与节点协议",
      on: enabled,
    },
    {
      key: "status_page_show_traffic",
      label: "显示网速与本月流量",
      desc: "实时上下行速率、本月流量进度与额度",
      on: configs.status_page_show_traffic !== "false",
    },
    {
      key: "status_page_show_host",
      label: "显示系统与虚拟化",
      desc: "OS、架构、虚拟化与 CPU 型号（隐藏内核）",
      on: configs.status_page_show_host === "true",
    },
    {
      key: "status_page_show_expiry",
      label: "显示到期日与剩余天数",
      desc: "展示续费倒计时与剩余价值汇总",
      on: configs.status_page_show_expiry === "true",
    },
    {
      key: "status_page_show_price",
      label: "显示服务器价格",
      desc: "卡片上显示续费周期价格，如 ¥149/月",
      on: configs.status_page_show_price === "true",
    },
  ];

  const shownCount = nodes.filter((n) => !hidden.has(n.id)).length;

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* 左栏 7 列：基础配置 + 2列紧凑开关卡片 + 公开服务器勾选 */}
      <div className="space-y-4 xl:col-span-7">
        {/* 卡片 1：标题、分组方式与显示开关 */}
        <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] space-y-4">
          <div className="flex items-center gap-2 border-b border-divider/70 pb-2.5">
            <SlidersHorizontal className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              展示内容与隐私控制
            </h3>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-xs font-medium text-default-600">
                探针页标题
              </span>
              <Input
                aria-label="探针页标题"
                classNames={{
                  input: "text-sm",
                  inputWrapper: changedClass("status_page_title"),
                }}
                placeholder={configs.app_name || "Vpsoso Box"}
                size="sm"
                value={configs.status_page_title ?? ""}
                variant="bordered"
                onChange={(e) => onChange("status_page_title", e.target.value)}
              />
            </div>

            <div>
              <span className="mb-1 block text-xs font-medium text-default-600">
                卡片分组方式
              </span>
              <div
                className="flex h-8 items-center gap-1 rounded-lg bg-default-100 p-[3px]"
                role="radiogroup"
              >
                {(
                  [
                    ["auto", "自动"],
                    ["group", "按分组"],
                    ["region", "按地区"],
                  ] as const
                ).map(([key, label]) => {
                  const on = (configs.status_page_group_mode || "auto") === key;

                  return (
                    <button
                      key={key}
                      aria-checked={on}
                      className={`h-full flex-1 rounded-md px-2 text-xs font-medium transition-colors ${
                        on
                          ? "bg-background text-foreground shadow-sm"
                          : "text-default-500 hover:text-foreground"
                      }`}
                      role="radio"
                      type="button"
                      onClick={() => onChange("status_page_group_mode", key)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <span className="mb-1 block text-xs font-medium text-default-600">
              默认每行卡片列数（桌面端）
            </span>
            <div
              className="flex h-8 items-center gap-1 rounded-lg bg-default-100 p-[3px]"
              role="radiogroup"
            >
              {(
                [
                  ["auto", "自动铺满"],
                  ["2", "2 列"],
                  ["3", "3 列"],
                  ["4", "4 列"],
                  ["5", "5 列"],
                  ["6", "6 列"],
                ] as const
              ).map(([key, label]) => {
                const on = (configs.status_page_columns || "auto") === key;

                return (
                  <button
                    key={key}
                    aria-checked={on}
                    className={`h-full flex-1 rounded-md px-2 text-xs font-medium transition-colors ${
                      on
                        ? "bg-background text-foreground shadow-sm"
                        : "text-default-500 hover:text-foreground"
                    }`}
                    role="radio"
                    type="button"
                    onClick={() => onChange("status_page_columns", key)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-default-400">
              「自动铺满」会按服务器数量智能选 2~4
              列避免留白；访客在公开探针页右上角也可随时临时切换。
            </p>
          </div>

          <div>
            <span className="mb-1 block text-xs font-medium text-default-600">
              顶部公告栏（可选）
            </span>
            <Input
              aria-label="顶部公告栏"
              classNames={{
                input: "text-sm",
                inputWrapper: changedClass("status_page_notice"),
              }}
              placeholder="留空不显示；可用于发布维护通知或服务器说明"
              size="sm"
              value={configs.status_page_notice ?? ""}
              variant="bordered"
              onChange={(e) => onChange("status_page_notice", e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-divider bg-surface-subtle/40 px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                清理历史丢包与延迟记录
              </div>
              <div className="text-[11px] text-default-500">
                若此前因网络波动或旧版探测留下异常丢包记录，可一键重置重新统计
              </div>
            </div>
            <Button
              color="warning"
              isLoading={resettingLoss}
              size="sm"
              startContent={<RotateCcw className="h-3.5 w-3.5" />}
              variant="flat"
              onPress={handleResetLatencyHistory}
            >
              重置丢包历史
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {switchCards.map((item) => (
              <div
                key={item.key}
                className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition ${
                  item.on
                    ? "border-primary/30 bg-primary/5"
                    : "border-divider bg-surface-subtle/35"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {item.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-default-500">
                    {item.desc}
                  </div>
                </div>
                <Switch
                  aria-label={item.label}
                  className="shrink-0"
                  isSelected={item.on}
                  size="sm"
                  onValueChange={(v) =>
                    onChange(item.key, v ? "true" : "false")
                  }
                />
              </div>
            ))}
          </div>
        </div>

        {/* 卡片 2：对外可见的服务器 */}
        <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider/70 pb-2.5">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">
                公开展示的服务器
              </h3>
              <span className="rounded-md bg-default-100 px-1.5 py-0.5 font-mono text-[11px] text-default-600">
                {shownCount} / {nodes.length}
              </span>
            </div>
            {nodes.length > 0 && (
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="light"
                  onPress={() => setAllVisible(true)}
                >
                  全部公开
                </Button>
                <Button
                  size="sm"
                  variant="light"
                  onPress={() => setAllVisible(false)}
                >
                  全部隐藏
                </Button>
              </div>
            )}
          </div>

          {nodes.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-dashed border-divider p-4 text-xs text-default-500">
              <Server className="h-4 w-4 text-default-400" />
              <span>暂无服务器，先在「服务器列表」添加并上线后即可勾选。</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
              {nodes.map((n) => {
                const visible = !hidden.has(n.id);

                return (
                  <div
                    key={n.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition ${
                      visible
                        ? "border-primary/30 bg-primary/5"
                        : "border-divider bg-surface-subtle/30 opacity-70"
                    }`}
                  >
                    <Checkbox
                      isSelected={visible}
                      size="sm"
                      onValueChange={(on) => setHidden(n.id, !on)}
                    >
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            n.status === 1 ? "bg-success" : "bg-default-400"
                          }`}
                        />
                        <span className="truncate">{n.name}</span>
                      </span>
                    </Checkbox>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 右栏 5 列：公开探针主题管理 */}
      <div className="xl:col-span-5">
        <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] space-y-3">
          <div className="flex items-center gap-2 border-b border-divider/70 pb-2.5">
            <Palette className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              公开探针主题模板
            </h3>
          </div>
          <StatusThemeManager />
        </div>
      </div>
    </div>
  );
}
