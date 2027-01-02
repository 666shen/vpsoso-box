import type { InstallRequest } from "@/pages/inbound/kernel-panel";

import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  ChevronDown,
  GitBranch,
  Globe,
  Rss,
  Server,
  Sliders,
  Sparkles,
} from "lucide-react";

import { AnimatedPage } from "@/components/animated-page";
import { MissingLatencyTargetsHint } from "@/components/missing-latency-hint";
import { PageHeader } from "@/components/page-kit";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";
import NodePage from "@/pages/node";
import { NodeMonitorDetail } from "@/pages/monitor";
import { Button } from "@/shadcn-bridge/heroui/button";

/** Where other pages send someone to install a kernel (route state). */
export interface NodeHubState {
  tab?: "nodes" | "kernels";
  install?: InstallRequest;
}

/** 服务器列表: pure server inventory, agent management, and live monitoring. */
export default function NodeHubPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state ?? {}) as NodeHubState;
  const [monitorNode, setMonitorNode] = useState<number | null>(null);
  const [guideOpen, setGuideOpen] = useLocalStorageState<boolean>(
    "node-hub-onboarding-guide-open",
    true,
  );

  // Any legacy navigation requesting the kernels tab or kernel install redirects
  // straight into the unified「服务器配置」page.
  useEffect(() => {
    if (state.install || state.tab === "kernels") {
      navigate("/gateway", {
        replace: true,
        state: {
          tab: "kernels",
          nodeId: state.install?.nodeId,
          install: state.install,
        },
      });
    }
  }, [state.install, state.tab, navigate]);

  const workflowSteps: Array<{
    step: string;
    menu: string;
    title: string;
    tag: string;
    tagClass: string;
    desc: string;
    icon: React.ReactNode;
    actions?: Array<{
      label: string;
      onPress: () => void;
      primary?: boolean;
    }>;
  }> = [
    {
      step: "1",
      menu: "服务器 → 列表",
      title: "添加并上线服务器",
      tag: "必做",
      tagClass: "bg-primary/15 text-primary",
      desc: "点击本页右上角「新建服务器」，复制一键安装命令到 VPS 终端粘贴执行，10 秒上线 Agent 并自动开始监控。",
      icon: <Server className="h-4 w-4 text-primary" />,
    },
    {
      step: "2",
      menu: "服务器 → 配置",
      title: "装内核、443 网关与 BBR",
      tag: "必装内核",
      tagClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      desc: "① 必装「内核管理」（Xray / sing-box）；② 有域名强烈建议一键装「443 网关」（多协议复用 443 + 自动免费签正规证书）；③ 顺手开启「TCP 调优（BBR）」。",
      icon: <Sliders className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
      actions: [
        {
          label: "去服务器配置",
          primary: true,
          onPress: () => navigate("/gateway", { state: { tab: "kernels" } }),
        },
      ],
    },
    {
      step: "3",
      menu: "服务器 → 节点",
      title: "一键搭建主力代理节点",
      tag: "核心",
      tagClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      desc: "按需搭建 VLESS + Reality + Vision（主力抗封）、Hysteria2（UDP:443 晚高峰提速）或 AnyTLS / NaïveProxy（纯净 TCP），443 网关全自动签发与续签证书。",
      icon: (
        <Globe className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
      ),
      actions: [
        {
          label: "去搭建节点",
          primary: true,
          onPress: () => navigate("/inbound"),
        },
      ],
    },
    {
      step: "4",
      menu: "中转 → 转发 / 链式",
      title: "中转加速或链式落地",
      tag: "进阶可选",
      tagClass: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
      desc: "国内/专线转发加速用「中转转发」；需要抗封入口机 + 住宅家宽/流媒体纯净落地机，在「链式代理」通过入站/路由/出站一键串联。",
      icon: (
        <GitBranch className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
      ),
      actions: [
        {
          label: "中转转发",
          onPress: () => navigate("/forward"),
        },
        {
          label: "链式代理",
          onPress: () => navigate("/chain"),
        },
      ],
    },
    {
      step: "5",
      menu: "分发 → 订阅 & 探针页",
      title: "聚合订阅与配置探针监测",
      tag: "推荐",
      tagClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
      desc: "在「订阅」把所有节点一键聚合成 Clash / v2rayN / Shadowrocket / sing-box 订阅；在「探针页」勾选你所在省市三网延迟测试点并开启免登录公开探针。",
      icon: <Rss className="h-4 w-4 text-sky-600 dark:text-sky-400" />,
      actions: [
        {
          label: "订阅分发",
          onPress: () => navigate("/subscription"),
        },
        {
          label: "探针与测试点",
          onPress: () => navigate("/probe", { state: { tab: "latency" } }),
        },
      ],
    },
  ];

  return (
    <AnimatedPage className="space-y-3 px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="装了 vpsoso-box-agent 的服务器清单：实时状态、监控与管理；内核、443 网关与 TCP 调优统一在「服务器配置」中完成"
        title="服务器列表"
      />
      {monitorNode !== null && (
        <NodeMonitorDetail
          key={monitorNode}
          nodeId={monitorNode}
          onBack={() => setMonitorNode(null)}
        />
      )}
      <div className={monitorNode !== null ? "hidden" : "space-y-3"}>
        <MissingLatencyTargetsHint />
        <NodePage
          embedded
          active={monitorNode === null}
          onOpenMonitor={setMonitorNode}
        />

        {/* VPS 宝盒 · 从零到上线全流程上手指南 */}
        <section className="overflow-hidden rounded-xl border border-border bg-content1/90 shadow-[0_1px_2px_rgba(60,42,20,0.04)] backdrop-blur-md">
          <div
            className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-surface-subtle/50"
            role="button"
            tabIndex={0}
            onClick={() => setGuideOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setGuideOpen((v) => !v);
              }
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/12 text-primary">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <h2 className="text-sm font-semibold text-foreground">
                Vpsoso Box · 新手从零到上线全流程指南
              </h2>
              <span className="hidden rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary sm:inline-flex">
                按左侧菜单顺序 5 步走完：上线机器 → 配内核/443 网关 → 建节点 →
                订阅与探针
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition hover:bg-primary/10"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate("/probe", { state: { tab: "latency" } });
                }}
              >
                <Activity className="h-3.5 w-3.5" />
                <span>配置延迟测试点</span>
                <ArrowRight className="h-3 w-3" />
              </button>
              <ChevronDown
                className={`h-4 w-4 text-default-400 transition-transform duration-200 ${
                  guideOpen ? "rotate-180" : ""
                }`}
              />
            </div>
          </div>

          {guideOpen && (
            <div className="border-t border-divider px-4 py-3.5">
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-5">
                {workflowSteps.map((item) => (
                  <div
                    key={item.step}
                    className="flex flex-col justify-between rounded-xl border border-divider/80 bg-surface-subtle/40 p-3 transition hover:border-primary/35 hover:bg-content1"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-default-500">
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/12 font-mono text-[11px] font-bold text-primary">
                            {item.step}
                          </span>
                          <span>{item.menu}</span>
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${item.tagClass}`}
                        >
                          {item.tag}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {item.icon}
                        <h3 className="text-xs font-bold text-foreground">
                          {item.title}
                        </h3>
                      </div>
                      <p className="text-[11px] leading-relaxed text-default-600">
                        {item.desc}
                      </p>
                    </div>
                    {item.actions && item.actions.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-divider/60 pt-2">
                        {item.actions.map((act) => (
                          <Button
                            key={act.label}
                            className="flex-1"
                            color={act.primary ? "primary" : "default"}
                            size="sm"
                            variant={act.primary ? "flat" : "bordered"}
                            onPress={act.onPress}
                          >
                            {act.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </AnimatedPage>
  );
}
