import { useEffect, useState } from "react";
import { ArrowRight, Gauge } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { getConfigByName } from "@/api";
import { LATENCY_TARGETS_KEY } from "@/pages/config/latency-card";
import { parseLatencyTargets } from "@/utils/latency-targets";

/**
 * Shown on 服务器列表 and 节点 when the admin has not configured any global
 * latency reference points yet, guiding them directly to 探针页 → 延迟测试点.
 */
export function MissingLatencyTargetsHint() {
  const navigate = useNavigate();
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;

    void getConfigByName(LATENCY_TARGETS_KEY)
      .then((res) => {
        if (!alive) return;
        if (res.code === 0) {
          const data = res.data as
            | string
            | { name?: string; value?: string }
            | null
            | undefined;
          const raw =
            typeof data === "string"
              ? data
              : typeof data?.value === "string"
                ? data.value
                : "";

          setMissing(parseLatencyTargets(raw).length === 0);
        }
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, []);

  if (!missing) return null;

  return (
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3.5 py-2 text-xs text-warning-900 dark:text-warning-200">
      <div className="flex items-center gap-2">
        <Gauge className="h-4 w-4 shrink-0 text-warning-700 dark:text-warning" />
        <span>
          尚未配置延迟测试点：请前往「<strong>探针页 → 延迟测试点</strong>
          」勾选你所在省市三网 IP，配置后将自动展示各节点实时延迟与丢包。
        </span>
      </div>
      <button
        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-warning/40 bg-content1 px-2.5 py-1 text-xs font-medium text-warning-800 transition hover:bg-warning/15 dark:text-warning"
        type="button"
        onClick={() => navigate("/probe", { state: { tab: "latency" } })}
      >
        <span>去配置延迟测试点</span>
        <ArrowRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
