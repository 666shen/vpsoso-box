import type { InboundApiItem, NodeApiItem, UnlockProbeItem } from "@/api/types";
import type { SubscriptionDraft } from "@/api";

import { useState } from "react";
import toast from "react-hot-toast";
import { ArrowRight, Sparkles, Wand2 } from "lucide-react";

import {
  getNodeList,
  probeNodeUnlock,
  saveSubscription,
} from "@/api";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Switch } from "@/shadcn-bridge/heroui/switch";

const RULE_PRESET_GROUPS = [
  "ai",
  "netflix",
  "youtube",
  "telegram",
  "github",
  "google",
  "apple",
  "microsoft",
  "ads",
];

interface Props {
  isOpen: boolean;
  onClose: () => void;
  inbounds: InboundApiItem[];
  onCreated: () => void;
}

/**
 * Miaomiaowu-inspired visual 3-step Chain & Smart Rule Subscription Studio:
 * Pick Relay nodes -> Pick Landing/ISP nodes (with live AI/Streaming Unlock
 * probing & auto-tagging) -> One-click generate a multi-client adaptive
 * subscription (Clash/Mihomo dialer-proxy + sing-box detour + Surge).
 */
export function ChainStudioModal({
  isOpen,
  onClose,
  inbounds,
  onCreated,
}: Props) {
  const [subName, setSubName] = useState("VPSOSO 链式精选");
  const [relayNames, setRelayNames] = useState<string[]>([]);
  const [landingNames, setLandingNames] = useState<string[]>([]);
  const [enableRules, setEnableRules] = useState(true);
  const [addFlag, setAddFlag] = useState(true);
  const [hideRelays, setHideRelays] = useState(true);
  const [saving, setSaving] = useState(false);

  // Unlock probe state per server node
  const [nodes, setNodes] = useState<NodeApiItem[]>([]);
  const [probingNodeId, setProbingNodeId] = useState<number>(0);
  const [unlockMap, setUnlockMap] = useState<
    Record<number, UnlockProbeItem[]>
  >({});

  const ensureNodesLoaded = async () => {
    if (nodes.length > 0) return;
    const res = await getNodeList();

    if (res.code === 0 && Array.isArray(res.data)) {
      setNodes(res.data.filter((n) => Number(n.isRemote ?? 0) !== 1));
    }
  };

  const toggleItem = (
    name: string,
    list: string[],
    setList: (v: string[]) => void,
    otherList: string[],
    setOther: (v: string[]) => void,
  ) => {
    if (list.includes(name)) {
      setList(list.filter((x) => x !== name));
    } else {
      setList([...list, name]);
      // Prevent same node from being both relay and landing
      if (otherList.includes(name)) {
        setOther(otherList.filter((x) => x !== name));
      }
    }
  };

  const runUnlockProbe = async (nodeId: number, nodeName: string) => {
    setProbingNodeId(nodeId);
    try {
      const res = await probeNodeUnlock(nodeId, true);

      if (res.code === 0 && res.data?.report) {
        setUnlockMap((prev) => ({
          ...prev,
          [nodeId]: res.data!.report.items || [],
        }));
        toast.success(
          `${nodeName} 解锁体检完成，已自动为 ${res.data.taggedCount} 个节点打标！`,
        );
      } else {
        toast.error(res.msg || "解锁体检失败");
      }
    } finally {
      setProbingNodeId(0);
    }
  };

  const handleGenerate = async () => {
    if (!subName.trim()) {
      toast.error("请输入订阅名称");

      return;
    }
    if (relayNames.length === 0 || landingNames.length === 0) {
      toast.error("请至少选择 1 个中转节点和 1 个落地节点");

      return;
    }
    setSaving(true);
    try {
      const draft: SubscriptionDraft = {
        name: subName.trim(),
        kind: "own",
        remark: "由 VPSOSO Box 链式速配工作台生成",
        enabled: true,
        groupIds: [],
        expireTime: 0,
        trafficLimit: 0,
        resetDay: 0,
        options: {
          lines: "",
          regions: [],
          protocols: [],
          include: "",
          exclude: "",
          rename: "",
          addFlag,
          prefix: "",
          dedupe: true,
          sort: "name",
          regionGroups: enableRules,
          chainLanding: "",
          chainRelay: "",
          rules: enableRules,
          ruleGroups: enableRules ? RULE_PRESET_GROUPS : [],
          chainLandingNames: landingNames,
          chainRelayNames: relayNames,
          chainNoneNames: [],
          chainLandingSources: [],
          chainRelaySources: [],
          chainLandingOwn: false,
          chainSourceFilters: {},
          chainHideRelays: hideRelays,
          chainDropUnused: true,
          script: "",
        },
      };

      const res = await saveSubscription(draft);

      if (res.code === 0) {
        toast.success(
          "链式订阅已一键生成！支持 Mihomo(dialer-proxy) / sing-box(detour) / Surge 自动适配",
        );
        onCreated();
        onClose();
      } else {
        toast.error(res.msg || "生成订阅失败");
      }
    } finally {
      setSaving(false);
    }
  };

  const activeInbounds = inbounds.filter((i) => i.enabled);

  return (
    <Modal
      isOpen={isOpen}
      size="2xl"
      onOpenChange={(open) => {
        if (open) void ensureNodesLoaded();
        else onClose();
      }}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2">
          <Wand2 className="h-4 w-4 text-primary" />
          <span>链式代理与分流速配工作台（妙妙屋精华版）</span>
        </ModalHeader>
        <ModalBody className="space-y-4">
          {/* Flow Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-primary/5 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5 font-medium">
              <span>客户端</span>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <Chip color="primary" size="sm" variant="flat">
                中转节点 ({relayNames.length})
              </Chip>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <Chip color="success" size="sm" variant="flat">
                落地/家宽节点 ({landingNames.length})
              </Chip>
              <ArrowRight className="h-3.5 w-3.5 text-default-400" />
              <span>AI / 流媒体 / TikTok</span>
            </div>
            <a
              className="text-primary hover:underline"
              href="https://vpsoso.com/tiktok"
              rel="noopener noreferrer"
              target="_blank"
            >
              双节点选机参考 (vpsoso.com)
            </a>
          </div>

          <Input
            label="订阅名称"
            placeholder="例如：主力家宽链式 / TikTok 专线"
            size="sm"
            value={subName}
            variant="bordered"
            onChange={(e) => setSubName(e.target.value)}
          />

          {/* Two-column visual picker */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {/* Relay Column */}
            <div className="rounded-lg border border-divider p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-primary">
                  ① 选择中转前置节点（如 CN2 GIA / 9929 / CMIN2）
                </span>
                <span className="text-[11px] text-default-400">
                  已选 {relayNames.length}
                </span>
              </div>
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {activeInbounds.map((item) => {
                  const picked = relayNames.includes(item.name);

                  return (
                    <button
                      key={`r-${item.id}`}
                      className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs transition ${
                        picked
                          ? "border-primary bg-primary/10 font-medium text-primary"
                          : "border-divider/70 hover:bg-default-100/60"
                      }`}
                      type="button"
                      onClick={() =>
                        toggleItem(
                          item.name,
                          relayNames,
                          setRelayNames,
                          landingNames,
                          setLandingNames,
                        )
                      }
                    >
                      <span className="truncate">{item.name}</span>
                      <span className="ml-2 shrink-0 text-[10px] text-default-400">
                        {item.reuse443 ? "443复用" : item.protocol.toUpperCase()}
                      </span>
                    </button>
                  );
                })}
                {activeInbounds.length === 0 && (
                  <p className="py-4 text-center text-xs text-default-400">
                    暂无可用节点，请先在「节点」页创建或导入
                  </p>
                )}
              </div>
            </div>

            {/* Landing Column */}
            <div className="rounded-lg border border-divider p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-success">
                  ② 选择落地出口节点（如住宅家宽 / AI 解锁机）
                </span>
                <span className="text-[11px] text-default-400">
                  已选 {landingNames.length}
                </span>
              </div>
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {activeInbounds.map((item) => {
                  const picked = landingNames.includes(item.name);

                  return (
                    <button
                      key={`l-${item.id}`}
                      className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs transition ${
                        picked
                          ? "border-success bg-success/10 font-medium text-success-700 dark:text-success"
                          : "border-divider/70 hover:bg-default-100/60"
                      }`}
                      type="button"
                      onClick={() =>
                        toggleItem(
                          item.name,
                          landingNames,
                          setLandingNames,
                          relayNames,
                          setRelayNames,
                        )
                      }
                    >
                      <span className="truncate">{item.name}</span>
                      <span className="ml-2 flex shrink-0 items-center gap-1">
                        {(item.tags ?? []).slice(0, 2).map((t) => (
                          <span
                            key={t}
                            className="rounded bg-default-100 px-1 py-0.5 text-[10px] text-default-600"
                          >
                            {t}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Unlock probe section */}
          {nodes.length > 0 && (
            <div className="rounded-lg border border-divider p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Sparkles className="h-3.5 w-3.5 text-warning" />
                <span>AI 与流媒体解锁一键体检（自动为节点打标）</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {nodes.map((n) => (
                  <Button
                    key={n.id}
                    isDisabled={n.status !== 1}
                    isLoading={probingNodeId === n.id}
                    size="sm"
                    variant="flat"
                    onPress={() => runUnlockProbe(n.id, n.name)}
                  >
                    体检 {n.name}
                  </Button>
                ))}
              </div>
              {Object.entries(unlockMap).map(([nid, items]) => {
                const n = nodes.find((x) => x.id === Number(nid));

                return (
                  <div
                    key={nid}
                    className="flex flex-wrap items-center gap-1.5 rounded-md bg-default-100/50 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium">{n?.name ?? `#${nid}`}:</span>
                    {items.map((it) => (
                      <Chip
                        key={it.service}
                        color={
                          it.status === "unlocked"
                            ? "success"
                            : it.status === "partial"
                              ? "warning"
                              : "default"
                        }
                        size="sm"
                        variant="flat"
                      >
                        {it.service}
                        {it.region ? `(${it.region})` : ""}
                      </Chip>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* Options */}
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <Switch
              isSelected={enableRules}
              size="sm"
              onValueChange={setEnableRules}
            >
              <span className="text-xs">
                自动套用 AI / 流媒体 / 广告拦截均衡规则集
              </span>
            </Switch>
            <Switch isSelected={addFlag} size="sm" onValueChange={setAddFlag}>
              <span className="text-xs">自动加地区国旗</span>
            </Switch>
            <Switch
              isSelected={hideRelays}
              size="sm"
              onValueChange={setHideRelays}
            >
              <span className="text-xs">仅在「中转节点」组显示前置中转</span>
            </Switch>
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            取消
          </Button>
          <Button
            color="primary"
            isLoading={saving}
            onPress={handleGenerate}
          >
            一键生成链式订阅
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
