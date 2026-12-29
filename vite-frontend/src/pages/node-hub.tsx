import type { InstallRequest } from "@/pages/inbound/kernel-panel";

import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { AnimatedPage } from "@/components/animated-page";
import { PageHeader } from "@/components/page-kit";
import NodePage from "@/pages/node";
import { NodeMonitorDetail } from "@/pages/monitor";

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

  return (
    <AnimatedPage className="px-3.5 py-3 lg:px-5 lg:py-3.5">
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
      <div className={monitorNode !== null ? "hidden" : ""}>
        <NodePage
          embedded
          active={monitorNode === null}
          onOpenMonitor={setMonitorNode}
        />
      </div>
    </AnimatedPage>
  );
}
