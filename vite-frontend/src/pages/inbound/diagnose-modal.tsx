import type { InboundApiItem, InboundDiagnoseReport } from "@/api/types";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Lightbulb,
  MinusCircle,
  RefreshCw,
  Stethoscope,
  XCircle,
} from "lucide-react";

import { diagnoseInbound } from "@/api";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

interface Props {
  inbound: InboundApiItem | null;
  onClose: () => void;
}

const STEP_STYLE: Record<
  "ok" | "warn" | "fail" | "skip",
  {
    icon: typeof CheckCircle2;
    iconClass: string;
    borderClass: string;
    bgClass: string;
    badge: string;
    badgeColor: "success" | "warning" | "danger" | "default";
  }
> = {
  ok: {
    icon: CheckCircle2,
    iconClass: "text-success",
    borderClass: "border-success/25",
    bgClass: "bg-success/5",
    badge: "正常",
    badgeColor: "success",
  },
  warn: {
    icon: AlertTriangle,
    iconClass: "text-warning-600 dark:text-warning",
    borderClass: "border-warning/35",
    bgClass: "bg-warning/8",
    badge: "警告",
    badgeColor: "warning",
  },
  fail: {
    icon: XCircle,
    iconClass: "text-danger",
    borderClass: "border-danger/35",
    bgClass: "bg-danger/8",
    badge: "异常",
    badgeColor: "danger",
  },
  skip: {
    icon: MinusCircle,
    iconClass: "text-default-400",
    borderClass: "border-divider",
    bgClass: "bg-default-50/60",
    badge: "跳过",
    badgeColor: "default",
  },
};

export function InboundDiagnoseModal({ inbound, onClose }: Props) {
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<InboundDiagnoseReport | null>(null);
  const [error, setError] = useState("");

  const runDiagnose = useCallback(async (id: number) => {
    setLoading(true);
    setError("");
    try {
      const res = await diagnoseInbound(id);

      if (res.code === 0 && res.data) {
        setReport(res.data);
      } else {
        setError(res.msg || "诊断执行失败");
      }
    } catch {
      setError("请求诊断接口超时或失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!inbound) {
      setReport(null);
      setError("");

      return;
    }
    void runDiagnose(inbound.id);
  }, [inbound, runDiagnose]);

  return (
    <Modal
      isDismissable={false}
      isOpen={Boolean(inbound)}
      scrollBehavior="inside"
      size="2xl"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2 text-base">
          <Stethoscope className="h-4.5 w-4.5 text-primary" />
          <span>节点一键诊断</span>
          {inbound && (
            <span className="truncate font-mono text-xs font-normal text-default-500">
              · {inbound.name}
            </span>
          )}
        </ModalHeader>

        <ModalBody className="space-y-3">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
              <RefreshCw className="h-6 w-6 animate-spin text-primary" />
              <p className="text-sm font-medium text-foreground">
                正在执行 5 项全链路深度体检...
              </p>
              <p className="text-xs text-default-500">
                检测内核监听与 443 网关 → 伪装回落/落地连通 → 主控公网 TCPing →
                协议/SNI/小火箭兼容 → 国内三网对照
              </p>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
              {error}
            </div>
          ) : report ? (
            <>
              {/* Top Verdict Banner */}
              <div
                className={`rounded-xl border p-3.5 ${
                  report.verdict === "ok"
                    ? "border-success/30 bg-success/8"
                    : report.verdict === "warn"
                      ? "border-warning/35 bg-warning/10"
                      : "border-danger/35 bg-danger/8"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {report.verdict === "ok" ? (
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
                    ) : report.verdict === "warn" ? (
                      <AlertTriangle className="h-5 w-5 shrink-0 text-warning-600 dark:text-warning" />
                    ) : (
                      <XCircle className="h-5 w-5 shrink-0 text-danger" />
                    )}
                    <span className="text-sm font-semibold text-foreground">
                      {report.verdict === "ok"
                        ? "体检通过"
                        : report.verdict === "warn"
                          ? "发现兼容性/网络警告"
                          : "检测到连通故障"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-default-600">
                    <span className="rounded bg-content1/80 px-1.5 py-0.5">
                      {report.nodeName || "未知服务器"}
                    </span>
                    <span className="rounded bg-content1/80 px-1.5 py-0.5">
                      {report.endpoint}
                    </span>
                    {report.kernelType && (
                      <span className="rounded bg-content1/80 px-1.5 py-0.5">
                        {report.kernelType} {report.kernelVersion}
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-default-700">
                  {report.verdictText}
                </p>
              </div>

              {/* 5 Diagnostic Steps */}
              <div className="space-y-2">
                {report.steps.map((step) => {
                  const style = STEP_STYLE[step.status] ?? STEP_STYLE.skip;
                  const Icon = style.icon;

                  return (
                    <div
                      key={step.key}
                      className={`rounded-lg border p-3 ${style.borderClass} ${style.bgClass}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2">
                          <Icon
                            className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconClass}`}
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-semibold text-foreground">
                              {step.title}
                            </div>
                            <div className="text-xs text-default-700">
                              {step.summary}
                            </div>
                            {step.detail && (
                              <div className="text-[11px] leading-relaxed text-default-500">
                                {step.detail}
                              </div>
                            )}
                          </div>
                        </div>
                        <Chip
                          className="shrink-0"
                          color={style.badgeColor}
                          size="sm"
                          variant="flat"
                        >
                          {style.badge}
                        </Chip>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Suggestions */}
              {report.suggestions.length > 0 && (
                <div className="rounded-xl border border-primary/25 bg-primary/5 p-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-primary">
                    <Lightbulb className="h-3.5 w-3.5" />
                    <span>修复建议</span>
                  </div>
                  <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-default-700">
                    {report.suggestions.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : null}
        </ModalBody>

        <ModalFooter>
          <Button
            isDisabled={!inbound || loading}
            size="sm"
            startContent={<RefreshCw className="h-3.5 w-3.5" />}
            variant="flat"
            onPress={() => {
              if (inbound) void runDiagnose(inbound.id);
            }}
          >
            重新诊断
          </Button>
          <Button color="primary" size="sm" onPress={onClose}>
            关闭
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
