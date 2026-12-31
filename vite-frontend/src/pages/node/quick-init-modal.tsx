import type { Node } from "@/pages/node/types";

import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import {
  CheckCircle2,
  Copy,
  Loader2,
  Rocket,
  Sparkles,
  XCircle,
} from "lucide-react";

import {
  createInbound,
  getInboundShare,
  getKernelList,
  installKernel,
  nodeTune,
} from "@/api";
import { copyText } from "@/pages/inbound/share";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Switch } from "@/shadcn-bridge/heroui/switch";

const DEFAULT_XRAY_VERSION = "25.10.15";

type StepState = "idle" | "running" | "done" | "skipped" | "error";

interface StepRow {
  key: "kernel" | "bbr" | "inbound";
  label: string;
  state: StepState;
  detail?: string;
}

function randomHighPort(): number {
  return 20000 + Math.floor(Math.random() * 35000);
}

export function QuickInitModal({
  isOpen,
  nodes,
  initialNodeId,
  onClose,
  onDone,
}: {
  isOpen: boolean;
  nodes: Node[];
  initialNodeId?: number;
  onClose: () => void;
  onDone?: () => void;
}) {
  const onlineNodes = useMemo(
    () =>
      nodes.filter((n) => n.isRemote !== 1 && n.connectionStatus === "online"),
    [nodes],
  );
  const [nodeId, setNodeId] = useState<number>(0);
  const [enableBBR, setEnableBBR] = useState(true);
  const [enableInbound, setEnableInbound] = useState(true);
  const [sni, setSni] = useState("yahoo.com");
  const [port, setPort] = useState("");
  const [running, setRunning] = useState(false);
  const [shareUri, setShareUri] = useState("");
  const [steps, setSteps] = useState<StepRow[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const picked =
      (initialNodeId && onlineNodes.find((n) => n.id === initialNodeId)?.id) ||
      onlineNodes[0]?.id ||
      0;

    setNodeId(picked);
    setEnableBBR(true);
    setEnableInbound(true);
    setSni("yahoo.com");
    setPort(String(randomHighPort()));
    setRunning(false);
    setShareUri("");
    setSteps([]);
  }, [isOpen, initialNodeId, onlineNodes]);

  const targetNode = onlineNodes.find((n) => n.id === nodeId);

  const updateStep = (
    key: StepRow["key"],
    state: StepState,
    detail?: string,
  ) => {
    setSteps((prev) =>
      prev.map((s) => (s.key === key ? { ...s, state, detail } : s)),
    );
  };

  const runWizard = async () => {
    if (!targetNode) {
      toast.error("请先选择一台在线服务器");

      return;
    }
    const parsedPort = Number(port);

    if (
      enableInbound &&
      (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)
    ) {
      toast.error("请输入有效端口 (1–65535)");

      return;
    }
    const cleanSni = (sni.trim() || "yahoo.com").toLowerCase();

    setRunning(true);
    setShareUri("");
    setSteps([
      {
        key: "kernel",
        label: `① 安装 Xray 内核 (${DEFAULT_XRAY_VERSION} 小火箭兼容版)`,
        state: "running",
      },
      {
        key: "bbr",
        label: "② 开启 BBR TCP 网络调优",
        state: enableBBR ? "idle" : "skipped",
        detail: enableBBR ? undefined : "已跳过",
      },
      {
        key: "inbound",
        label: `③ 创建 VLESS + Reality + Vision 节点 (:${parsedPort})`,
        state: enableInbound ? "idle" : "skipped",
        detail: enableInbound ? undefined : "已跳过",
      },
    ]);

    try {
      // Step 1: Check if Xray already installed on node; install if needed
      const kRes = await getKernelList(targetNode.id);
      const hasXray =
        kRes.code === 0 &&
        (kRes.data ?? []).some(
          (k) => k.nodeId === targetNode.id && k.kernelType === "xray",
        );

      if (hasXray) {
        updateStep("kernel", "done", "已安装 Xray 内核，跳过重复安装");
      } else {
        const insRes = await installKernel({
          nodeId: targetNode.id,
          kernelType: "xray",
          version: DEFAULT_XRAY_VERSION,
        });

        if (insRes.code !== 0) {
          updateStep("kernel", "error", insRes.msg || "安装 Xray 失败");
          toast.error(insRes.msg || "安装 Xray 失败");

          return;
        }
        updateStep("kernel", "done", `已安装 Xray ${DEFAULT_XRAY_VERSION}`);
      }

      // Step 2: BBR auto tune
      if (enableBBR) {
        updateStep("bbr", "running");
        const tuneRes = await nodeTune(targetNode.id, "auto");

        if (tuneRes.code === 0) {
          updateStep("bbr", "done", "BBR 与 TCP 缓冲区优化已生效");
        } else {
          updateStep(
            "bbr",
            "error",
            tuneRes.msg || "BBR 调优未完全生效（不影响建节点）",
          );
        }
      }

      // Step 3: Create VLESS + Reality + Vision inbound
      if (enableInbound) {
        updateStep("inbound", "running");
        const inRes = await createInbound({
          nodeId: targetNode.id,
          kernelType: "xray",
          name: `${targetNode.name}-Reality`,
          protocol: "vless",
          listen: "0.0.0.0",
          port: parsedPort,
          settings: { flow: "xtls-rprx-vision" },
          transport: { type: "tcp" },
          security: {
            type: "reality",
            sni: cleanSni,
            realityDest: `${cleanSni}:443`,
            fingerprint: "chrome",
          },
          extra: "",
          shareAddressMode: "auto",
          shareHost: "",
          remark: "一键初始化向导创建",
          relayOnly: false,
          acceptProxyProtocol: false,
          relayWhitelist: false,
          whitelistExtra: "",
          outboundId: 0,
          splitRules: [],
          enabled: true,
          reuse443: false,
          realityMode: "manual",
        });

        if (inRes.code !== 0 || !inRes.data?.id) {
          updateStep("inbound", "error", inRes.msg || "创建节点失败");
          toast.error(inRes.msg || "创建节点失败");

          return;
        }
        updateStep(
          "inbound",
          "done",
          `${targetNode.name}-Reality 已启动 (:${parsedPort})`,
        );

        const shareRes = await getInboundShare(inRes.data.id);

        const firstUri = Array.isArray(shareRes.data)
          ? shareRes.data[0]?.uri
          : undefined;

        if (shareRes.code === 0 && firstUri) {
          setShareUri(firstUri);
        }
      }

      toast.success(`服务器「${targetNode.name}」一键初始化完成！`);
      onDone?.();
    } catch {
      toast.error("初始化过程发生网络错误");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      isDismissable={!running}
      isOpen={isOpen}
      size="lg"
      onOpenChange={(open) => !open && !running && onClose()}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <span>新机初始化一键向导</span>
        </ModalHeader>
        <ModalBody className="space-y-4">
          <p className="text-xs text-default-500">
            自动串联「安装小火箭兼容版 Xray → 开启 BBR TCP 调优 → 创建 VLESS +
            Reality + Vision 节点」，30 秒内让新机直接可用。
          </p>

          {onlineNodes.length === 0 ? (
            <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs text-warning-700 dark:text-warning">
              当前没有在线的本地服务器，请先新建服务器并安装上线 Agent。
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label
                  className="text-xs font-medium text-default-700"
                  htmlFor="quick-init-node-select"
                >
                  目标在线服务器
                </label>
                <select
                  className="h-9 w-full rounded-lg border border-divider bg-content1 px-3 text-sm text-foreground outline-none focus:border-primary"
                  disabled={running}
                  id="quick-init-node-select"
                  value={String(nodeId)}
                  onChange={(e) => setNodeId(Number(e.target.value))}
                >
                  {onlineNodes.map((n) => (
                    <option key={n.id} value={String(n.id)}>
                      {n.name} ({n.serverIpV4 || n.serverIp || n.ip})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2.5 rounded-xl border border-divider bg-surface-subtle/50 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium text-foreground">
                      开启 BBR TCP 拥塞控制与缓冲区优化
                    </div>
                    <div className="text-[11px] text-default-500">
                      显著提升跨国晚高峰吞吐与稳定性
                    </div>
                  </div>
                  <Switch
                    isDisabled={running}
                    isSelected={enableBBR}
                    size="sm"
                    onValueChange={setEnableBBR}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-divider pt-2.5 text-xs">
                  <div>
                    <div className="font-medium text-foreground">
                      自动创建 VLESS + Reality + Vision 节点
                    </div>
                    <div className="text-[11px] text-default-500">
                      免域名、抗封锁、兼容 v2rayN / Shadowrocket / Clash
                    </div>
                  </div>
                  <Switch
                    isDisabled={running}
                    isSelected={enableInbound}
                    size="sm"
                    onValueChange={setEnableInbound}
                  />
                </div>

                {enableInbound && (
                  <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
                    <Input
                      isDisabled={running}
                      label="监听端口"
                      size="sm"
                      type="number"
                      value={port}
                      variant="bordered"
                      onChange={(e) => setPort(e.target.value)}
                    />
                    <Input
                      isDisabled={running}
                      label="Reality 伪装域名 (SNI)"
                      placeholder="yahoo.com"
                      size="sm"
                      value={sni}
                      variant="bordered"
                      onChange={(e) => setSni(e.target.value)}
                    />
                  </div>
                )}
              </div>

              {steps.length > 0 && (
                <div className="space-y-2 rounded-xl border border-divider bg-content1 p-3 text-xs">
                  {steps.map((s) => (
                    <div key={s.key} className="flex items-start gap-2">
                      {s.state === "running" ? (
                        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                      ) : s.state === "done" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                      ) : s.state === "error" ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
                      ) : (
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-default-300" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-foreground">
                          {s.label}
                        </div>
                        {s.detail && (
                          <div className="mt-0.5 text-[11px] text-default-500">
                            {s.detail}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {shareUri && (
                <div className="space-y-2 rounded-xl border border-success/35 bg-success/10 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-success-700 dark:text-success">
                      节点已就绪，复制即可导入客户端
                    </span>
                    <Button
                      color="success"
                      size="sm"
                      startContent={<Copy className="h-3.5 w-3.5" />}
                      variant="flat"
                      onPress={() => copyText(shareUri, "节点链接已复制")}
                    >
                      复制节点链接
                    </Button>
                  </div>
                  <div className="max-h-16 overflow-y-auto break-all rounded-md bg-background/80 px-2.5 py-1.5 font-mono text-[11px] text-default-700">
                    {shareUri}
                  </div>
                </div>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter>
          <Button isDisabled={running} variant="light" onPress={onClose}>
            {shareUri ? "完成" : "关闭"}
          </Button>
          {!shareUri && (
            <Button
              color="primary"
              isDisabled={!targetNode || running}
              isLoading={running}
              startContent={!running && <Rocket className="h-3.5 w-3.5" />}
              onPress={() => void runWizard()}
            >
              {running ? "正在初始化..." : "开始一键初始化"}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
