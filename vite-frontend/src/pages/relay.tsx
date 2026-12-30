import type { InboundApiItem } from "@/api/types";

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { GitBranch, Link2 } from "lucide-react";

import { getStoredValue, setStoredValue } from "@/utils/identity-storage";
import { getInboundList } from "@/api";
import { AnimatedPage } from "@/components/animated-page";
import { PageHeader, PageTabs } from "@/components/page-kit";
import ForwardPage from "@/pages/forward";
import { RelayModal } from "@/pages/inbound/relay-modal";
import TunnelPage from "@/pages/tunnel";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

type RelayTab = "tunnels" | "rules";

const TAB_KEY = "flyx_relay_tab";

function readTab(): RelayTab {
  try {
    const v = getStoredValue(localStorage, TAB_KEY);

    if (v === "tunnels" || v === "rules") return v;
  } catch {
    // Remembering the tab is only a convenience.
  }

  return "tunnels";
}

const TABS: Array<{ key: RelayTab; label: string }> = [
  { key: "tunnels", label: "转发隧道" },
  { key: "rules", label: "转发规则" },
];

/**
 * 中转转发 (L4 服务端转发):
 * - Tab 1: 转发隧道 (单端转发/IPLC专线 · 双端隧道 · 多跳隧道/前置→IX→落地)
 * - Tab 2: 转发规则 (全部 L4 端口转发规则统一管理)
 * 延迟监控与重复的“线路”页签已移除；给本面板节点套中转可通过右上角快捷入口或直接在「节点」页操作。
 */
export default function RelayPage() {
  const navigate = useNavigate();
  const [tab, setTabState] = useState<RelayTab>(readTab);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loadingNodes, setLoadingNodes] = useState(false);
  const [inbounds, setInbounds] = useState<InboundApiItem[]>([]);
  const [search, setSearch] = useState("");
  const [selectedInbound, setSelectedInbound] = useState<InboundApiItem | null>(
    null,
  );
  const [refreshTick, setRefreshTick] = useState(0);

  const setTab = (t: RelayTab) => {
    setTabState(t);
    try {
      setStoredValue(localStorage, TAB_KEY, t);
    } catch {
      // ignore
    }
  };

  const openInboundPicker = async () => {
    setPickerOpen(true);
    setLoadingNodes(true);
    try {
      const res = await getInboundList();

      if (res.code === 0 && Array.isArray(res.data)) {
        // Only actual server inbounds can be wrapped with L4 relay; exclude imported chain outbounds
        setInbounds(res.data.filter((item) => !item.external));
      } else {
        toast.error(res.msg || "加载节点列表失败");
      }
    } catch {
      toast.error("加载节点列表失败");
    } finally {
      setLoadingNodes(false);
    }
  };

  const filteredInbounds = inbounds.filter((i) =>
    !search.trim()
      ? true
      : i.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <AnimatedPage className="px-3.5 py-3 lg:px-5 lg:py-3.5">
      <PageHeader
        description="L4 服务端端口/隧道转发：支持单端转发（IPLC/IEPL 专线）、双端加密隧道、多跳隧道（前置 → IX → 落地）"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <div className="-mb-3 mr-1">
              <PageTabs tabs={TABS} value={tab} onChange={setTab} />
            </div>
            <Button
              size="sm"
              startContent={<Link2 className="h-3.5 w-3.5" />}
              variant="flat"
              onPress={openInboundPicker}
            >
              给节点套中转
            </Button>
            <Button
              size="sm"
              startContent={<GitBranch className="h-3.5 w-3.5" />}
              variant="bordered"
              onPress={() => navigate("/chain")}
            >
              线路机带家宽？去链式代理 →
            </Button>
          </div>
        }
        title="中转转发"
      />

      {tab === "tunnels" ? (
        <TunnelPage key={`tunnels-${refreshTick}`} embedded />
      ) : (
        <ForwardPage key={`rules-${refreshTick}`} embedded />
      )}

      {/* Quick picker to bind a tunnel to an existing panel inbound */}
      <Modal
        isDismissable
        isOpen={pickerOpen}
        size="lg"
        onOpenChange={(open) => setPickerOpen(open)}
      >
        <ModalContent>
          <ModalHeader className="flex flex-col gap-0.5">
            <span>选择需要套 L4 中转入口的落地节点</span>
            <span className="text-xs font-normal text-default-500">
              绑定后会自动创建对应端口转发规则，并将中转入口写入订阅
            </span>
          </ModalHeader>
          <ModalBody className="pb-5 space-y-3">
            <Input
              placeholder="搜索节点名称..."
              size="sm"
              value={search}
              variant="bordered"
              onChange={(e) => setSearch(e.target.value)}
            />
            {loadingNodes ? (
              <p className="py-6 text-center text-xs text-default-400">
                正在加载节点...
              </p>
            ) : filteredInbounds.length === 0 ? (
              <p className="py-6 text-center text-xs text-default-400">
                暂无可用节点，请先在「节点」页创建或导入
              </p>
            ) : (
              <div className="max-h-72 divide-y divide-divider overflow-y-auto rounded-lg border border-divider">
                {filteredInbounds.map((item) => (
                  <button
                    key={item.id}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs transition hover:bg-default-100/60"
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      setSelectedInbound(item);
                    }}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">
                        {item.name}
                      </div>
                      <div className="font-mono text-[11px] text-default-400">
                        {item.external ? "导入节点" : item.nodeName} :
                        {item.reuse443 ? "443 (443复用)" : item.port}
                      </div>
                    </div>
                    <span className="shrink-0 text-primary">配置中转 →</span>
                  </button>
                ))}
              </div>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>

      <RelayModal
        item={selectedInbound}
        onChanged={() => setRefreshTick((v) => v + 1)}
        onClose={() => setSelectedInbound(null)}
      />
    </AnimatedPage>
  );
}
