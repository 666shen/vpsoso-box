import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Globe2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";

import { Button } from "@/shadcn-bridge/heroui/button";
import { Checkbox } from "@/shadcn-bridge/heroui/checkbox";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Switch } from "@/shadcn-bridge/heroui/switch";
import {
  LATENCY_TARGETS_KEY,
  type LatencyTarget,
  parseLatencyTargets,
} from "@/utils/latency-targets";

export { LATENCY_TARGETS_KEY };

const MAX_TARGETS = 30;

const CARRIERS = [
  ["电信", "ct"],
  ["联通", "cu"],
  ["移动", "cm"],
] as const;

interface RegionGroup {
  region: string;
  provinces: ReadonlyArray<readonly [name: string, code: string]>;
}

// All 31 mainland China provinces supported by ip.zstaticcdn.com (port 80 TCP-ping).
const REGION_GROUPS: readonly RegionGroup[] = [
  {
    region: "华北",
    provinces: [
      ["北京", "bj"],
      ["天津", "tj"],
      ["河北", "he"],
      ["山西", "sx"],
      ["内蒙古", "nm"],
    ],
  },
  {
    region: "华东",
    provinces: [
      ["上海", "sh"],
      ["江苏", "js"],
      ["浙江", "zj"],
      ["安徽", "ah"],
      ["福建", "fj"],
      ["江西", "jx"],
      ["山东", "sd"],
    ],
  },
  {
    region: "华南",
    provinces: [
      ["广东", "gd"],
      ["广西", "gx"],
      ["海南", "hi"],
    ],
  },
  {
    region: "华中",
    provinces: [
      ["河南", "ha"],
      ["湖北", "hb"],
      ["湖南", "hn"],
    ],
  },
  {
    region: "西南",
    provinces: [
      ["重庆", "cq"],
      ["四川", "sc"],
      ["贵州", "gz"],
      ["云南", "yn"],
      ["西藏", "xz"],
    ],
  },
  {
    region: "西北",
    provinces: [
      ["陕西", "sn"],
      ["甘肃", "gs"],
      ["青海", "qh"],
      ["宁夏", "nx"],
      ["新疆", "xj"],
    ],
  },
  {
    region: "东北",
    provinces: [
      ["辽宁", "ln"],
      ["吉林", "jl"],
      ["黑龙江", "hl"],
    ],
  },
];

function makeZstaticTarget(
  provName: string,
  provCode: string,
  carrierName: string,
  carrierCode: string,
): LatencyTarget {
  return {
    name: `${provName}${carrierName}`,
    host: `${provCode}-${carrierCode}-v4.ip.zstaticcdn.com`,
    port: 80,
    enabled: true,
  };
}

const ALL_PRESETS: LatencyTarget[] = REGION_GROUPS.flatMap((g) =>
  g.provinces.flatMap(([pName, pCode]) =>
    CARRIERS.map(([cName, cCode]) =>
      makeZstaticTarget(pName, pCode, cName, cCode),
    ),
  ),
);

const CLASSIC_THREE_NAMES = ["广东电信", "上海联通", "北京移动"];
const BSG_NINE_NAMES = [
  "北京电信",
  "北京联通",
  "北京移动",
  "上海电信",
  "上海联通",
  "上海移动",
  "广东电信",
  "广东联通",
  "广东移动",
];

/** One line for the collapsed section. */
export function latencySummary(configs: Record<string, string>): string {
  const targets = parseLatencyTargets(configs[LATENCY_TARGETS_KEY]);
  const enabled = targets.filter((t) => t.enabled);

  if (targets.length === 0) return "未设置 · 延迟从面板服务器测";

  return `${targets.length} 个测试点，默认测 ${enabled.length} 个`;
}

/** Reference points nodes measure latency to, saved with the page. */
export function LatencySettings({
  configs,
  onChange,
}: {
  configs: Record<string, string>;
  onChange: (key: string, value: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [regionFilter, setRegionFilter] = useState("");
  const targets = parseLatencyTargets(configs[LATENCY_TARGETS_KEY]);

  const hostSet = useMemo(
    () => new Set(targets.map((t) => t.host.trim().toLowerCase())),
    [targets],
  );
  const nameSet = useMemo(
    () => new Set(targets.map((t) => t.name.trim())),
    [targets],
  );

  const save = (next: LatencyTarget[]) => {
    const clean = next.map(({ pinned: _drop, ...t }) => t);

    onChange(LATENCY_TARGETS_KEY, JSON.stringify(clean));
  };

  const update = (i: number, patch: Partial<LatencyTarget>) => {
    save(targets.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
  };

  const move = (i: number, d: -1 | 1) => {
    const j = i + d;

    if (j < 0 || j >= targets.length) return;
    const next = [...targets];

    [next[i], next[j]] = [next[j], next[i]];
    save(next);
  };

  const add = (items: LatencyTarget[]) => {
    const seenHosts = new Set(hostSet);
    const seenNames = new Set(nameSet);
    const fresh = items.filter((p) => {
      const h = p.host.trim().toLowerCase();

      if (seenHosts.has(h) || seenNames.has(p.name)) return false;
      seenHosts.add(h);
      seenNames.add(p.name);

      return true;
    });

    if (fresh.length === 0) return;
    save([...targets, ...fresh].slice(0, MAX_TARGETS));
  };

  const togglePreset = (preset: LatencyTarget) => {
    const keyHost = preset.host.trim().toLowerCase();
    const exists = targets.some(
      (t) =>
        t.host.trim().toLowerCase() === keyHost ||
        t.name.trim() === preset.name,
    );

    if (exists) {
      save(
        targets.filter(
          (t) =>
            t.host.trim().toLowerCase() !== keyHost &&
            t.name.trim() !== preset.name,
        ),
      );
    } else {
      if (targets.length >= MAX_TARGETS) return;
      save([...targets, preset]);
    }
  };

  const applyQuickSet = (presetNames: string[]) => {
    const picked = presetNames
      .map((n) => ALL_PRESETS.find((p) => p.name === n))
      .filter((p): p is LatencyTarget => Boolean(p));

    add(picked);
  };

  const full = targets.length >= MAX_TARGETS;
  const kw = regionFilter.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    if (!kw) return REGION_GROUPS;

    return REGION_GROUPS.map((g) => ({
      ...g,
      provinces: g.provinces.filter(
        ([name, code]) =>
          g.region.includes(kw) || name.includes(kw) || code.includes(kw),
      ),
    })).filter((g) => g.provinces.length > 0);
  }, [kw]);

  return (
    <div className="space-y-3">
      {/* 顶部操作与说明工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-divider bg-surface-subtle/40 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">
              已配置延迟测试点
            </span>
            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
              {targets.length} / {MAX_TARGETS}
            </span>
            {targets.length > 9 && (
              <span className="text-[11px] text-warning-700 dark:text-warning">
                建议常用 3~9 个，过多会增加测速开销
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-default-500">
            内置全国 31 省电信 / 联通 / 移动共 93 个{" "}
            <span className="font-mono text-foreground">zstaticcdn.com</span>{" "}
            节点；开启「默认」的测试点将自动应用到全部服务器和公开探针页。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            color="primary"
            size="sm"
            startContent={<Globe2 className="h-3.5 w-3.5" />}
            variant="flat"
            onPress={() => setPickerOpen(true)}
          >
            勾选全国 31 省三网
          </Button>
          <Button
            isDisabled={full}
            size="sm"
            startContent={<Plus className="h-3.5 w-3.5" />}
            variant="bordered"
            onPress={() =>
              save([
                ...targets,
                { name: "", host: "", port: 80, enabled: true },
              ])
            }
          >
            自定义
          </Button>
        </div>
      </div>

      {targets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-divider bg-surface-subtle/25 px-4 py-8 text-center">
          <Globe2 className="mx-auto mb-2 h-7 w-7 text-default-300" />
          <p className="text-sm font-medium text-foreground">
            暂未添加国内延迟测试点
          </p>
          <p className="mt-1 text-xs text-default-500">
            默认不预置任何地区，你可以按需从全国 31 省电信 / 联通 /
            移动节点中自由勾选，添加后记得点击右上角「保存修改」。
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button
              color="primary"
              size="sm"
              startContent={<Globe2 className="h-3.5 w-3.5" />}
              variant="flat"
              onPress={() => setPickerOpen(true)}
            >
              从全国 31 省三网勾选
            </Button>
            <Button
              size="sm"
              startContent={<Sparkles className="h-3.5 w-3.5" />}
              variant="bordered"
              onPress={() => applyQuickSet(CLASSIC_THREE_NAMES)}
            >
              快速添加经典三网（粤电信 / 沪联通 / 京移动）
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2">
          {targets.map((t, i) => (
            <div
              key={`${i}-${t.host || "new"}`}
              className="flex flex-col gap-2 rounded-xl border border-divider bg-content1 p-2.5 transition hover:border-primary/35"
            >
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)_4.5rem]">
                <Input
                  aria-label="名称"
                  placeholder="广东电信"
                  size="sm"
                  value={t.name}
                  variant="bordered"
                  onChange={(e) => update(i, { name: e.target.value })}
                />
                <Input
                  aria-label="地址"
                  classNames={{ input: "font-mono text-xs" }}
                  placeholder="gd-ct-v4.ip.zstaticcdn.com"
                  size="sm"
                  value={t.host}
                  variant="bordered"
                  onChange={(e) => update(i, { host: e.target.value })}
                />
                <Input
                  aria-label="端口"
                  classNames={{ input: "font-mono text-xs" }}
                  placeholder="80"
                  size="sm"
                  type="number"
                  value={t.port ? String(t.port) : ""}
                  variant="bordered"
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);

                    update(i, {
                      port: Number.isFinite(n) && n > 0 && n <= 65535 ? n : 0,
                    });
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-divider/60 pt-1.5">
                <Switch
                  isSelected={t.enabled}
                  size="sm"
                  onValueChange={(enabled) => update(i, { enabled })}
                >
                  <span className="text-[11px] text-default-600">
                    全服默认测试
                  </span>
                </Switch>
                <div className="flex items-center gap-0.5">
                  <Button
                    isIconOnly
                    aria-label="上移"
                    isDisabled={i === 0}
                    size="sm"
                    variant="light"
                    onPress={() => move(i, -1)}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    isIconOnly
                    aria-label="下移"
                    isDisabled={i === targets.length - 1}
                    size="sm"
                    variant="light"
                    onPress={() => move(i, 1)}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    isIconOnly
                    aria-label="删除"
                    color="danger"
                    size="sm"
                    variant="light"
                    onPress={() => save(targets.filter((_, idx) => idx !== i))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 全国 31 省三网节点勾选弹窗 */}
      <Modal
        isDismissable
        isOpen={pickerOpen}
        scrollBehavior="inside"
        size="4xl"
        onOpenChange={setPickerOpen}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader className="flex flex-col gap-1">
                <span>选择全国三网延迟测试点（ip.zstaticcdn.com）</span>
                <span className="text-xs font-normal text-default-500">
                  已选 {targets.length} / {MAX_TARGETS} 个（推荐选 3~9
                  个代表地区即可，修改后记得点击页面「保存」）
                </span>
              </ModalHeader>
              <ModalBody className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      color="primary"
                      size="sm"
                      variant="flat"
                      onPress={() => applyQuickSet(CLASSIC_THREE_NAMES)}
                    >
                      经典三网 3 点
                    </Button>
                    <Button
                      size="sm"
                      variant="bordered"
                      onPress={() => applyQuickSet(BSG_NINE_NAMES)}
                    >
                      北上广三网 9 点
                    </Button>
                    {targets.length > 0 && (
                      <Button
                        color="danger"
                        size="sm"
                        variant="light"
                        onPress={() => save([])}
                      >
                        清空已选
                      </Button>
                    )}
                  </div>
                  <Input
                    className="w-full sm:w-52"
                    placeholder="筛选省份或大区，如 四川 / 华东..."
                    size="sm"
                    value={regionFilter}
                    variant="bordered"
                    onChange={(e) => setRegionFilter(e.target.value)}
                  />
                </div>

                <div className="space-y-3">
                  {visibleGroups.map((group) => (
                    <div
                      key={group.region}
                      className="rounded-xl border border-divider bg-surface-subtle/35 p-3"
                    >
                      <div className="mb-2 text-xs font-semibold text-foreground">
                        {group.region}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {group.provinces.map(([pName, pCode]) => (
                          <div
                            key={pCode}
                            className="flex items-center justify-between gap-2 rounded-lg border border-divider/80 bg-content1 px-2.5 py-1.5"
                          >
                            <span className="text-xs font-medium text-foreground">
                              {pName}
                            </span>
                            <div className="flex items-center gap-2.5">
                              {CARRIERS.map(([cName, cCode]) => {
                                const preset = makeZstaticTarget(
                                  pName,
                                  pCode,
                                  cName,
                                  cCode,
                                );
                                const checked =
                                  hostSet.has(preset.host.toLowerCase()) ||
                                  nameSet.has(preset.name);

                                return (
                                  <Checkbox
                                    key={cCode}
                                    isDisabled={!checked && full}
                                    isSelected={checked}
                                    size="sm"
                                    onValueChange={() => togglePreset(preset)}
                                  >
                                    <span className="text-[11px]">{cName}</span>
                                  </Checkbox>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </ModalBody>
              <ModalFooter>
                <Button color="primary" onPress={onClose}>
                  完成选择
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  );
}
