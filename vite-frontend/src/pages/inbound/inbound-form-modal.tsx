import type {
  DecoyTemplateApiItem,
  GatewayCertItem,
  GatewayRouteApiItem,
  InboundApiItem,
  KernelApiItem,
  KernelCapabilitiesApiData,
  NeighborScanResult,
  NodeApiItem,
  SNICheckResult,
} from "@/api/types";

import {
  CheckCircle2,
  ChevronRight,
  Info,
  Radar,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";

import {
  CERT_MODE_LABELS,
  PROTOCOL_LABELS,
  SECURITY_LABELS,
  TRANSPORT_LABELS,
  type InboundForm,
  applyPreset,
  buildAutoInboundName,
  emptyForm,
  isAutoName,
  passwordProtocols,
  presetsFor,
  protocolCap,
  sniOptionalProtocols,
  supports443Reuse,
  toPayload,
  usernameProtocols,
  uuidProtocols,
  visionAllowed,
  vlessEncAllowed,
} from "./presets";
import { DROP_NOTICE, savedDespiteDrop } from "./save-recovery";
import { OutboundIPSelect } from "./outbound-ip-select";

import {
  checkRealitySNI,
  createInbound,
  getGatewayStatus,
  installGateway,
  listGatewayCerts,
  listGatewayDecoys,
  listGatewayRoutes,
  saveGatewayRoute,
  scanRealityNeighbors,
  updateInbound,
} from "@/api";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Input, Textarea } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { Select, SelectItem } from "@/shadcn-bridge/heroui/select";
import { Switch } from "@/shadcn-bridge/heroui/switch";

interface Props {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  caps: KernelCapabilitiesApiData | null;
  nodes: NodeApiItem[];
  kernels: KernelApiItem[];
  /** All inbounds, to confirm a save whose answer was lost. */
  inbounds: InboundApiItem[];
  initial: InboundForm;
  onSaved: (createdId?: number) => void;
  onInstallKernel: (nodeId: number, kernelType: string) => void;
}

const XHTTP_MODES = ["auto", "packet-up", "stream-up", "stream-one"];

export function eligibleNodes(nodes: NodeApiItem[]): NodeApiItem[] {
  return nodes.filter(
    (n) => Number(n.isRemote ?? 0) !== 1 && n.forwardMode !== "nftables",
  );
}

/**
 * The node's IPv4 or IPv6 address for the share address: its own field,
 * else its server IP when that is of the family (as the panel resolves it).
 */
function nodeFamilyIP(node: NodeApiItem | undefined, v6: boolean): string {
  for (const raw of [
    v6 ? node?.serverIpV6 : node?.serverIpV4,
    node?.serverIp,
  ]) {
    const host = String(raw ?? "")
      .trim()
      .replace(/^\[|\]$/g, "");

    if (v6 ? host.includes(":") : /^\d{1,3}(\.\d{1,3}){3}$/.test(host))
      return host;
  }

  return "";
}

type GatewayInstallState = "loading" | "installed" | "uninstalled" | "unknown";

export function InboundFormModal({
  isOpen,
  onOpenChange,
  caps,
  nodes,
  kernels,
  inbounds,
  initial,
  onSaved,
  onInstallKernel,
}: Props) {
  const [form, setForm] = useState<InboundForm>(initial);
  const [initialKey, setInitialKey] = useState(initial);
  const [saving, setSaving] = useState(false);
  // Own decoy domains & real business reverse-proxy sites on the selected node
  const [selfDomains, setSelfDomains] = useState<
    Array<{ domain: string; daysLeft?: number }>
  >([]);
  const [realSiteDomains, setRealSiteDomains] = useState<
    Array<{
      domain: string;
      proxyPort: number;
      daysLeft?: number;
      useCfHeaders?: boolean;
    }>
  >([]);
  const [sniChecking, setSniChecking] = useState(false);
  const [sniCheckResult, setSniCheckResult] = useState<SNICheckResult | null>(
    null,
  );
  const [selfUiKind, setSelfUiKind] = useState<"real_site" | "static_decoy">(
    "static_decoy",
  );
  const [quickDecoyDomain, setQuickDecoyDomain] = useState("");
  const [quickDecoyTemplate, setQuickDecoyTemplate] = useState("ai_hub");
  const [quickRealPort, setQuickRealPort] = useState("3000");
  const [quickDecoySaving, setQuickDecoySaving] = useState(false);
  const [decoyTemplates, setDecoyTemplates] = useState<DecoyTemplateApiItem[]>(
    [],
  );
  const [gwState, setGwState] = useState<GatewayInstallState>("unknown");
  const [gwHttpPort, setGwHttpPort] = useState(81);
  const [gwHttpsPort, setGwHttpsPort] = useState(444);
  const [gwBlackholePort, setGwBlackholePort] = useState(59999);
  const [gwCerts, setGwCerts] = useState<GatewayCertItem[]>([]);
  const [gwInstalling, setGwInstalling] = useState(false);
  // Only genuinely advanced/rare fields live inside the folded section.
  const advancedOpen = (f: InboundForm) =>
    Boolean(f.id) &&
    (f.outboundIpStrategy !== "auto" ||
      f.relayOnly ||
      f.acceptProxyProtocol ||
      f.relayWhitelist ||
      Boolean(f.rateUpMbps || f.rateDownMbps || f.extra.trim()));
  const [showAdvanced, setShowAdvanced] = useState(() => advancedOpen(initial));
  const isEdit = Boolean(initial.id);
  const selectedNode = nodes.find((node) => String(node.id) === form.nodeId);
  const shareV4 = nodeFamilyIP(selectedNode, false);
  const shareV6 = nodeFamilyIP(selectedNode, true);
  const prevOpenRef = useRef(false);
  const nameManuallyEditedRef = useRef(false);
  const lastAutoNameRef = useRef("");
  const userTouchedCertModeRef = useRef(false);
  const userTouchedRealityModeRef = useRef(false);

  // Auto-generate clean inbound name from server name + protocol/security when creating
  useEffect(() => {
    if (!isOpen || isEdit) return;
    const autoName = buildAutoInboundName(
      selectedNode?.name,
      form.protocol,
      form.transportType,
      form.securityType,
    );

    if (!autoName) return;
    if (
      !nameManuallyEditedRef.current &&
      (!form.name.trim() ||
        isAutoName(form.name) ||
        form.name === lastAutoNameRef.current)
    ) {
      if (form.name !== autoName) {
        lastAutoNameRef.current = autoName;
        setForm((prev) => ({ ...prev, name: autoName }));
      }
    }
  }, [
    isOpen,
    isEdit,
    selectedNode?.name,
    form.protocol,
    form.transportType,
    form.securityType,
    form.name,
  ]);

  // Reset cleanly whenever the parent passes a new initial item.
  if (initialKey !== initial) {
    setInitialKey(initial);
    nameManuallyEditedRef.current = false;
    lastAutoNameRef.current = "";
    userTouchedCertModeRef.current = false;
    userTouchedRealityModeRef.current = false;
    setForm(initial);
    setQuickDecoyDomain("");
    setShowAdvanced(advancedOpen(initial));
  }

  // Always start fresh when reopening the modal (no stale draft carry-over).
  useEffect(() => {
    if (isOpen && !prevOpenRef.current) {
      nameManuallyEditedRef.current = false;
      lastAutoNameRef.current = "";
      userTouchedCertModeRef.current = false;
      userTouchedRealityModeRef.current = false;
      setForm(initial);
      setQuickDecoyDomain("");
      setSniCheckResult(null);
      setShowAdvanced(advancedOpen(initial));
    }
    prevOpenRef.current = isOpen;
  }, [isOpen, initial]);

  const runSniCheck = async (
    rawDomain?: string,
    modeOverride?: string,
  ): Promise<SNICheckResult | null> => {
    const dom = (rawDomain ?? form.sni).trim();

    if (!dom) {
      toast.error("请先输入伪装域名 (SNI)");

      return null;
    }
    const mode =
      modeOverride ??
      (form.realityMode === "self"
        ? selfUiKind === "real_site"
          ? "real"
          : "self"
        : form.realityMode || "manual");

    setSniChecking(true);
    try {
      const res = await checkRealitySNI({
        domain: dom,
        nodeId: Number(form.nodeId) || undefined,
        mode,
      });

      if (res.code === 0 && res.data) {
        setSniCheckResult(res.data);
        if (!rawDomain) {
          if (!res.data.ok) {
            toast.error(
              res.data.errors[0] || `域名 ${res.data.domain} 存在风险`,
              { id: "sni-check", duration: 3500 },
            );
          } else if (res.data.warnings.length > 0) {
            toast(res.data.warnings[0], { id: "sni-check", duration: 3500 });
          } else {
            toast.success(
              `域名 ${res.data.domain} 体检通过（${res.data.tlsVersion || "TLS 1.3"}${res.data.h2 ? " + H2" : ""}）`,
              { id: "sni-check", duration: 3000 },
            );
          }
        }

        return res.data;
      }
      toast.error(res.msg || "SNI 体检失败", {
        id: "sni-check",
        duration: 3500,
      });

      return null;
    } catch {
      toast.error("SNI 体检请求超时");

      return null;
    } finally {
      setSniChecking(false);
    }
  };

  const reloadSelfDomains = async (nid: number) => {
    if (!nid) {
      setSelfDomains([]);
      setRealSiteDomains([]);

      return;
    }
    try {
      const [routesRes, certsRes] = await Promise.all([
        listGatewayRoutes(nid),
        listGatewayCerts(nid),
      ]);
      const certMap = new Map<string, number>();

      if (certsRes.code === 0 && Array.isArray(certsRes.data)) {
        certsRes.data.forEach((c: GatewayCertItem) => {
          if (c.domain) certMap.set(c.domain.toLowerCase(), c.daysLeft);
        });
      }
      const staticMap = new Map<string, number | undefined>();
      const realMap = new Map<
        string,
        { proxyPort: number; daysLeft?: number; useCfHeaders?: boolean }
      >();

      if (routesRes.code === 0 && Array.isArray(routesRes.data)) {
        routesRes.data.forEach((r: GatewayRouteApiItem) => {
          const dom = (r.domain || "").toLowerCase();

          if (!dom) return;
          const days = certMap.get(dom);

          if (r.mode === "caddy_proxy" || (r.proxyPort ?? 0) > 0) {
            realMap.set(dom, {
              proxyPort: (r.proxyPort ?? 0) > 0 ? r.proxyPort! : r.backendPort,
              daysLeft: days,
              useCfHeaders: Boolean(r.useCfHeaders),
            });
          } else if (r.mode === "reality_self") {
            staticMap.set(dom, days);
          }
        });
      }
      const staticList = Array.from(staticMap.entries()).map(
        ([domain, daysLeft]) => ({
          domain,
          daysLeft,
        }),
      );
      const realList = Array.from(realMap.entries()).map(([domain, info]) => ({
        domain,
        proxyPort: info.proxyPort,
        daysLeft: info.daysLeft,
        useCfHeaders: info.useCfHeaders,
      }));

      setSelfDomains(staticList);
      setRealSiteDomains(realList);

      // 新建 Reality 节点时，若本机已有非 CF 真实业务站或自有静态伪装站，自动优先匹配（与黄金指南保持一致）
      if (!isEdit && !userTouchedRealityModeRef.current) {
        const usableReal = realList.find((d) => !d.useCfHeaders);
        const preferred = usableReal?.domain || staticList[0]?.domain || "";

        if (preferred) {
          setSelfUiKind(usableReal ? "real_site" : "static_decoy");
          setForm((prev) => {
            if (String(prev.nodeId) !== String(nid)) return prev;
            if (prev.securityType !== "reality") return prev;
            const defaultSni = caps?.defaults.realitySni || "yahoo.com";
            const isDefaultManual =
              prev.realityMode === "manual" &&
              (!prev.sni.trim() || prev.sni.trim() === defaultSni);

            if (!isDefaultManual) return prev;

            return {
              ...prev,
              realityMode: "self",
              reuse443: true,
              listen: "127.0.0.1",
              sni: preferred,
              realityDest: `127.0.0.1:${gwHttpsPort || 444}`,
            };
          });
        }
      }
    } catch {
      setSelfDomains([]);
      setRealSiteDomains([]);
    }
  };

  // Load custom & built-in decoy templates once when modal opens
  useEffect(() => {
    if (!isOpen) return;
    let alive = true;

    void listGatewayDecoys()
      .then((res) => {
        if (alive && res.code === 0 && Array.isArray(res.data)) {
          setDecoyTemplates(res.data);
        }
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [isOpen]);

  // Detect whether the selected server has native 443 Gateway (Nginx + Caddy) installed
  useEffect(() => {
    const nid = Number(form.nodeId) || 0;
    const nodeOnline = !selectedNode || selectedNode.status === 1;

    if (!isOpen || !nid || !nodeOnline) {
      setGwState("unknown");
      setGwHttpPort(81);
      setGwHttpsPort(444);
      setGwBlackholePort(59999);
      setGwCerts([]);

      return;
    }
    let alive = true;

    setGwState("loading");
    void getGatewayStatus(nid, false)
      .then((res) => {
        if (!alive) return;
        if (res.code === 0 && res.data) {
          const agent = res.data.agent;
          const installed = Boolean(
            agent?.nginxInstalled && agent?.caddyInstalled,
          );
          const httpP = res.data.settings?.httpPort || 81;
          const hp = res.data.settings?.httpsPort || 444;
          const bh = res.data.settings?.blackholePort || 59999;

          const certsList = Array.isArray(agent?.certs) ? agent.certs : [];

          setGwHttpPort(httpP);
          setGwHttpsPort(hp);
          setGwBlackholePort(bh);
          setGwCerts(certsList);
          setGwState(installed ? "installed" : "uninstalled");
          // For brand-new Reality / TLS inbounds, smartly align reuse443, certMode, SNI & Hysteria2 masquerade
          if (!isEdit) {
            setForm((prev) => {
              if (String(prev.nodeId) !== String(nid)) return prev;
              if (prev.securityType === "reality") {
                if (prev.realityMode === "self") return prev;
                if (installed && !prev.reuse443) {
                  return { ...prev, reuse443: true, listen: "127.0.0.1" };
                }
                if (!installed && prev.reuse443) {
                  return {
                    ...prev,
                    reuse443: false,
                    listen: prev.listen === "127.0.0.1" ? "::" : prev.listen,
                  };
                }

                return prev;
              }
              if (prev.securityType === "tls") {
                const isUdp =
                  prev.protocol === "hysteria2" || prev.protocol === "tuic";

                if (installed) {
                  const nextCertMode = userTouchedCertModeRef.current
                    ? prev.certMode
                    : "gateway";
                  const firstCertDomain = certsList[0]?.domain || "";
                  const nextSni =
                    isUdp && !prev.sni.trim() && firstCertDomain
                      ? firstCertDomain
                      : prev.sni;
                  const nextMasq =
                    prev.protocol === "hysteria2" &&
                    !prev.masquerade.trim() &&
                    nextSni
                      ? `https://${nextSni}`
                      : prev.masquerade;

                  return {
                    ...prev,
                    certMode: nextCertMode,
                    reuse443: true,
                    port: isUdp ? "443" : prev.port === "443" ? "" : prev.port,
                    listen: isUdp ? "::" : "127.0.0.1",
                    sni: nextSni,
                    masquerade: nextMasq,
                  };
                }
                if (!installed && prev.protocol !== "naive") {
                  return {
                    ...prev,
                    certMode: userTouchedCertModeRef.current
                      ? prev.certMode
                      : "gateway",
                    reuse443: false,
                    listen: prev.listen === "127.0.0.1" ? "::" : prev.listen,
                  };
                }
              }

              return prev;
            });
          }
        } else {
          setGwState("unknown");
          setGwCerts([]);
        }
      })
      .catch(() => {
        if (alive) {
          setGwState("unknown");
          setGwCerts([]);
        }
      });

    return () => {
      alive = false;
    };
  }, [isOpen, isEdit, form.nodeId, selectedNode?.status]);

  const handleQuickInstallGateway = async () => {
    const nid = Number(form.nodeId) || 0;

    if (!nid) {
      toast.error("请先选择服务器");

      return;
    }
    setGwInstalling(true);
    try {
      toast("正在为该服务器安装原生 Nginx + Caddy 443 网关，约需 30 秒...", {
        icon: "⚙️",
        duration: 5000,
      });
      const res = await installGateway(nid);

      if (res.code === 0) {
        toast.success("443 网关安装完成！已为你自动启用 443 复用与正规证书");
        setGwState("installed");
        setForm((prev) => {
          if (prev.securityType === "reality") {
            return {
              ...prev,
              reuse443: true,
              listen: "127.0.0.1",
            };
          }
          if (prev.securityType === "tls") {
            const isUdp =
              prev.protocol === "hysteria2" || prev.protocol === "tuic";

            return {
              ...prev,
              certMode: "gateway",
              reuse443: true,
              port: isUdp ? "443" : prev.port === "443" ? "" : prev.port,
              listen: isUdp ? "::" : "127.0.0.1",
            };
          }

          return prev;
        });
      } else {
        toast.error(res.msg || "安装 443 网关失败");
      }
    } finally {
      setGwInstalling(false);
    }
  };

  // Load existing 443 Gateway own decoy domains & real business sites using cached gwCerts (avoids duplicate WS RPC!)
  useEffect(() => {
    const nid = Number(form.nodeId) || 0;

    if (!isOpen || form.securityType !== "reality" || !nid) {
      setSelfDomains([]);
      setRealSiteDomains([]);

      return;
    }
    let alive = true;

    void listGatewayRoutes(nid)
      .then((routesRes) => {
        if (!alive) return;
        const certMap = new Map<string, number>();

        gwCerts.forEach((c) => {
          if (c.domain) certMap.set(c.domain.toLowerCase(), c.daysLeft);
        });
        const staticMap = new Map<string, number | undefined>();
        const realMap = new Map<
          string,
          { proxyPort: number; daysLeft?: number; useCfHeaders?: boolean }
        >();

        if (routesRes.code === 0 && Array.isArray(routesRes.data)) {
          routesRes.data.forEach((r: GatewayRouteApiItem) => {
            const dom = (r.domain || "").toLowerCase();

            if (!dom) return;
            const days = certMap.get(dom);

            if (r.mode === "caddy_proxy" || (r.proxyPort ?? 0) > 0) {
              realMap.set(dom, {
                proxyPort:
                  (r.proxyPort ?? 0) > 0 ? r.proxyPort! : r.backendPort,
                daysLeft: days,
                useCfHeaders: Boolean(r.useCfHeaders),
              });
            } else if (
              r.mode === "reality_self" &&
              !(r.remark || "").startsWith("TLS 证书托管")
            ) {
              staticMap.set(dom, days);
            }
          });
        }
        const staticList = Array.from(staticMap.entries()).map(
          ([domain, daysLeft]) => ({
            domain,
            daysLeft,
          }),
        );
        const realList = Array.from(realMap.entries()).map(
          ([domain, info]) => ({
            domain,
            proxyPort: info.proxyPort,
            daysLeft: info.daysLeft,
            useCfHeaders: info.useCfHeaders,
          }),
        );

        setSelfDomains(staticList);
        setRealSiteDomains(realList);

        if (
          form.realityMode === "self" &&
          form.sni.trim() &&
          realMap.has(form.sni.trim().toLowerCase())
        ) {
          setSelfUiKind("real_site");
        }

        // 新建 Reality 节点时，若本机已有非 CF 真实业务站或自有静态伪装站，自动优先匹配（与黄金指南保持一致）
        if (!isEdit && !userTouchedRealityModeRef.current) {
          const usableReal = realList.find((d) => !d.useCfHeaders);
          const preferred = usableReal?.domain || staticList[0]?.domain || "";

          if (preferred) {
            setSelfUiKind(usableReal ? "real_site" : "static_decoy");
            setForm((prev) => {
              if (String(prev.nodeId) !== String(nid)) return prev;
              if (prev.securityType !== "reality") return prev;
              const defaultSni = caps?.defaults.realitySni || "yahoo.com";
              const isDefaultManual =
                prev.realityMode === "manual" &&
                (!prev.sni.trim() || prev.sni.trim() === defaultSni);

              if (!isDefaultManual) return prev;

              return {
                ...prev,
                realityMode: "self",
                reuse443: true,
                listen: "127.0.0.1",
                sni: preferred,
                realityDest: `127.0.0.1:${gwHttpsPort || 444}`,
              };
            });
          }
        }
      })
      .catch(() => {
        if (alive) {
          setSelfDomains([]);
          setRealSiteDomains([]);
        }
      });

    return () => {
      alive = false;
    };
  }, [
    isOpen,
    isEdit,
    form.nodeId,
    form.securityType,
    gwCerts,
    gwHttpsPort,
    caps?.defaults.realitySni,
  ]);

  const handleQuickConfigureRealSite = async () => {
    const nid = Number(form.nodeId) || 0;
    const dom = quickDecoyDomain.trim().toLowerCase();
    const appPort = Number(quickRealPort) || 0;

    if (!nid) {
      toast.error("请先选择服务器");

      return;
    }
    if (!dom || !dom.includes(".")) {
      toast.error("请输入有效的业务域名，例如 blog.yourdomain.com");

      return;
    }
    if (
      !appPort ||
      appPort < 1 ||
      appPort > 65535 ||
      appPort === 80 ||
      appPort === 443 ||
      appPort === gwHttpPort ||
      appPort === gwHttpsPort
    ) {
      toast.error(
        `请填写有效的本机业务服务端口（如 3000 / 5244 / 8080，不可填 80/443/${gwHttpPort}/${gwHttpsPort}）`,
      );

      return;
    }
    setQuickDecoySaving(true);
    try {
      const checkRes = await checkRealitySNI({
        domain: dom,
        nodeId: nid,
        mode: "real",
      });

      if (checkRes.code === 0 && checkRes.data?.behindCloudflare) {
        setSniCheckResult(checkRes.data);
        toast.error(
          `域名 ${dom} 已开启 Cloudflare 小黄云（CDN 代理），不可用作 Reality 伪装站，请先关闭小黄云或换用其他域名！`,
          { id: "sni-cf-err", duration: 3500 },
        );

        return;
      }
      let httpsPort = gwHttpsPort || 444;
      const stRes = await getGatewayStatus(nid, false);
      const agentSt = stRes.code === 0 ? stRes.data?.agent : undefined;

      if (stRes.code === 0 && stRes.data?.settings?.httpsPort) {
        httpsPort = stRes.data.settings.httpsPort;
      }
      if (!agentSt?.nginxInstalled || !agentSt?.caddyInstalled) {
        toast("检测到本机尚未安装 443 网关，正在自动安装 Nginx + Caddy...", {
          icon: "⚙️",
          duration: 5000,
        });
        const instRes = await installGateway(nid);

        if (instRes.code !== 0) {
          toast.error(instRes.msg || "自动安装 Nginx + Caddy 失败");

          return;
        }
        setGwState("installed");
      }
      const saveRes = await saveGatewayRoute({
        nodeId: nid,
        domain: dom,
        mode: "caddy_proxy",
        backendPort: appPort,
        useCfHeaders: false,
        remark: `真实业务站 :${appPort}`,
        enabled: true,
      });

      if (saveRes.code !== 0) {
        toast.error(saveRes.msg || "保存业务站反代失败");

        return;
      }
      toast.success(
        `已配置业务站 ${dom} → :${appPort} 并自动填入伪装域名，点击下方「创建并下发」即可叠加 Reality！`,
      );
      setQuickDecoyDomain("");
      setForm((prev) => ({
        ...prev,
        realityMode: "self",
        reuse443: true,
        listen: "127.0.0.1",
        sni: dom,
        realityDest: `127.0.0.1:${httpsPort}`,
      }));
      await reloadSelfDomains(nid);
    } finally {
      setQuickDecoySaving(false);
    }
  };

  const handleQuickConfigureSelfDecoy = async () => {
    const nid = Number(form.nodeId) || 0;
    const dom = quickDecoyDomain.trim().toLowerCase();

    if (!nid) {
      toast.error("请先选择服务器");

      return;
    }
    if (!dom || !dom.includes(".")) {
      toast.error("请输入有效的自有域名，例如 decoy.yourdomain.com");

      return;
    }
    setQuickDecoySaving(true);
    try {
      const checkRes = await checkRealitySNI({
        domain: dom,
        nodeId: nid,
        mode: "self",
      });

      if (checkRes.code === 0 && checkRes.data?.behindCloudflare) {
        setSniCheckResult(checkRes.data);
        toast.error(
          `域名 ${dom} 已开启 Cloudflare 小黄云（CDN 代理），不可用作 Reality 自有伪装站，请切为仅 DNS（灰云）！`,
          { id: "sni-cf-err", duration: 3500 },
        );

        return;
      }
      // Check if 443 Gateway (Nginx + Caddy) is installed; if not, install automatically first.
      let httpsPort = 444;
      const stRes = await getGatewayStatus(nid, false);
      const agentSt = stRes.code === 0 ? stRes.data?.agent : undefined;

      if (stRes.code === 0 && stRes.data?.settings?.httpsPort) {
        httpsPort = stRes.data.settings.httpsPort;
      }
      if (!agentSt?.nginxInstalled || !agentSt?.caddyInstalled) {
        toast("检测到本机尚未安装 443 网关，正在自动安装 Nginx + Caddy...", {
          icon: "⚙️",
          duration: 5000,
        });
        const instRes = await installGateway(nid);

        if (instRes.code !== 0) {
          toast.error(instRes.msg || "自动安装 Nginx + Caddy 失败");

          return;
        }
      }
      const saveRes = await saveGatewayRoute({
        nodeId: nid,
        domain: dom,
        mode: "reality_self",
        backendPort: httpsPort,
        decoyTemplate: quickDecoyTemplate || "ai_hub",
        useCfHeaders: false,
        remark: "自有伪装站",
        enabled: true,
      });

      if (saveRes.code !== 0) {
        toast.error(saveRes.msg || "写入 443 网关失败");

        return;
      }
      toast.success(`已配置自有伪装域名 ${dom} 并同步到 443 网关`);
      setGwState("installed");
      setQuickDecoyDomain("");
      setForm((prev) => ({
        ...prev,
        realityMode: "self",
        reuse443: true,
        listen: "127.0.0.1",
        sni: dom,
        realityDest: `127.0.0.1:${httpsPort}`,
      }));
      await reloadSelfDomains(nid);
    } finally {
      setQuickDecoySaving(false);
    }
  };

  const set = <K extends keyof InboundForm>(key: K, value: InboundForm[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const implementedKernels = useMemo(
    () =>
      (caps?.kernels ?? []).filter(
        (k) => k.implemented && !k.relay && (isEdit || k.type !== "snell"),
      ),
    [caps, isEdit],
  );
  const kernelInfo = caps?.kernels.find((k) => k.type === form.kernelType);
  const installedKernel = kernels.find(
    (k) => String(k.nodeId) === form.nodeId && k.kernelType === form.kernelType,
  );
  // snell-server 6.x only serves v6 clients, so new inbounds default to it.
  const defaultSnellVersion =
    form.kernelType === "snell" && installedKernel?.version?.startsWith("6.")
      ? "6"
      : "5";
  // 统一精简为 2 种证书模式：443 网关自动签发正规证书（推荐） & 自签证书（NaïveProxy 仅允许正规证书）。
  // 编辑历史旧配置时保留自定义 file / acme 兼容项，防止存量节点数据丢失。
  const certModes = useMemo(() => {
    const base = form.protocol === "naive" ? ["gateway"] : ["gateway", "self"];

    if (
      isEdit &&
      (form.certMode === "file" || form.certMode === "acme") &&
      !base.includes(form.certMode)
    ) {
      return [...base, form.certMode];
    }

    return base;
  }, [form.protocol, form.certMode, isEdit]);
  const certMode = certModes.includes(form.certMode)
    ? form.certMode
    : (certModes[0] ?? "gateway");
  const isUdp443Proto =
    form.protocol === "hysteria2" || form.protocol === "tuic";
  const isTcp443Reuse =
    form.reuse443 &&
    (form.securityType === "reality" ||
      (form.securityType === "tls" && !isUdp443Proto));
  const pCap = protocolCap(caps, form.kernelType, form.protocol);
  const transports = pCap?.transports ?? [];
  const securities =
    transports.find((t) => t.type === form.transportType)?.securities ?? [];

  // Reality / ShadowTLS borrow a public site's name; it must never leak into
  // a TLS SNI (a self-signed cert would be issued for it), and vice versa.
  const borrowed = (t: string) => t === "reality" || t === "shadowtls";
  const nextSni = (prevSecurity: string, prevSni: string, security: string) => {
    if (borrowed(security)) {
      return borrowed(prevSecurity) && prevSni
        ? prevSni
        : (caps?.defaults.realitySni ?? "");
    }

    return borrowed(prevSecurity) ? "" : prevSni;
  };

  const handleNodeChange = (nextNodeId: string) => {
    setQuickDecoyDomain("");
    setSelfDomains([]);
    if (!isEdit) {
      nameManuallyEditedRef.current = false;
      lastAutoNameRef.current = "";
    }
    setForm((prev) => {
      const defaultSni = caps?.defaults.realitySni || "yahoo.com";
      const clearSelf = !isEdit && prev.realityMode === "self";

      return {
        ...prev,
        nodeId: nextNodeId,
        name: !isEdit ? "" : prev.name,
        sni: clearSelf ? defaultSni : prev.sni,
        realityMode: clearSelf ? "manual" : prev.realityMode,
        realityDest: clearSelf ? `${defaultSni}:443` : prev.realityDest,
        reuse443: clearSelf ? false : prev.reuse443,
        listen: clearSelf ? "::" : prev.listen,
      };
    });
  };

  const changeKernel = (kernelType: string) => {
    const info = caps?.kernels.find((k) => k.type === kernelType);
    const first = presetsFor(caps, kernelType)[0];

    if (!isEdit) {
      nameManuallyEditedRef.current = false;
      lastAutoNameRef.current = "";
    }
    setForm((prev) => {
      // Rebuild a completely clean form for the new kernel so ZERO residue leaks across kernels.
      const base: InboundForm = {
        ...emptyForm(caps, prev.nodeId),
        id: prev.id,
        kernelType,
        enabled: prev.enabled,
      };

      if (first) {
        return applyPreset(base, first, caps, {
          gatewayInstalled: gwState === "installed",
        });
      }
      const proto = info?.protocols?.[0];

      return {
        ...base,
        protocol: proto?.protocol ?? "vless",
        transportType: proto?.transports[0]?.type ?? "tcp",
        securityType: proto?.transports[0]?.securities[0] ?? "none",
      };
    });
  };

  const pickSecurity = (secs: string[], current: string) =>
    secs.includes(current) ? current : (secs[0] ?? "none");

  const changeProtocol = (protocol: string) => {
    const cap = protocolCap(caps, form.kernelType, protocol);
    const transport = cap?.transports.some((t) => t.type === form.transportType)
      ? form.transportType
      : (cap?.transports[0]?.type ?? "tcp");
    const secs =
      cap?.transports.find((t) => t.type === transport)?.securities ?? [];

    setForm((prev) => {
      const security = pickSecurity(secs, prev.securityType);
      const allow443 = supports443Reuse(protocol, security);
      const nextReuse443 = allow443 ? prev.reuse443 : false;

      return {
        ...prev,
        protocol,
        transportType: transport,
        securityType: security,
        sni: nextSni(prev.securityType, prev.sni, security),
        reuse443: nextReuse443,
        realityMode: security === "reality" ? prev.realityMode || "manual" : "",
        realityDest: security === "reality" ? prev.realityDest : "",
        listen:
          !nextReuse443 && prev.listen.trim() === "127.0.0.1"
            ? "::"
            : prev.listen,
        name:
          prev.name.trim() && isAutoName(prev.name)
            ? (PROTOCOL_LABELS[protocol] ?? protocol)
            : prev.name,
      };
    });
  };

  const changeTransport = (transportType: string) => {
    const secs =
      transports.find((t) => t.type === transportType)?.securities ?? [];

    setForm((prev) => {
      const security = pickSecurity(secs, prev.securityType);
      const allow443 = supports443Reuse(prev.protocol, security);
      const nextReuse443 = allow443 ? prev.reuse443 : false;

      return {
        ...prev,
        transportType,
        securityType: security,
        sni: nextSni(prev.securityType, prev.sni, security),
        reuse443: nextReuse443,
        realityMode: security === "reality" ? prev.realityMode || "manual" : "",
        realityDest: security === "reality" ? prev.realityDest : "",
        listen:
          !nextReuse443 && prev.listen.trim() === "127.0.0.1"
            ? "::"
            : prev.listen,
      };
    });
  };

  const changeSecurity = (securityType: string) => {
    setForm((prev) => {
      const allow443 = supports443Reuse(prev.protocol, securityType);
      const nextReuse443 = allow443 ? prev.reuse443 : false;

      return {
        ...prev,
        securityType,
        sni: nextSni(prev.securityType, prev.sni, securityType),
        reuse443: nextReuse443,
        realityMode:
          securityType === "reality" ? prev.realityMode || "manual" : "",
        realityDest: securityType === "reality" ? prev.realityDest : "",
        listen:
          !nextReuse443 && prev.listen.trim() === "127.0.0.1"
            ? "::"
            : prev.listen,
      };
    });
  };

  const portCheck = useMemo<{
    level: "error" | "warn" | "ok" | null;
    message: string;
    canAutoClear?: boolean;
  }>(() => {
    const raw = form.port.trim();

    if (!raw) return { level: null, message: "" };
    const port = Number(raw);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        level: "error",
        message: "端口必须是 1-65535 之间的整数",
        canAutoClear: true,
      };
    }

    const nid = Number(form.nodeId) || 0;
    const gwActive = gwState === "installed" || isTcp443Reuse;

    if (gwActive) {
      if (port === 80) {
        return {
          level: "error",
          message:
            "端口 80 已被「443 网关 Nginx HTTP」占用，请换端口或留空自动分配",
          canAutoClear: true,
        };
      }
      if (port === 443) {
        if (isUdp443Proto) {
          return {
            level: "ok",
            message: "UDP:443 可与 443 网关 TCP:443 共存，无需担心冲突",
          };
        }
        if (isTcp443Reuse) {
          return {
            level: "error",
            message:
              "端口 443 已被「443 网关 Nginx」占用；已开启 443 复用时此处为本机内部端口，请留空自动分配",
            canAutoClear: true,
          };
        }
        if (form.securityType === "reality" || form.securityType === "tls") {
          return {
            level: "error",
            message:
              "端口 443 已被「443 网关 Nginx HTTPS」占用；如需走 443，请开启下方「复用 443」并将此处留空",
            canAutoClear: true,
          };
        }

        return {
          level: "error",
          message:
            "端口 443 已被「443 网关 Nginx HTTPS」占用，请换端口或留空自动分配",
          canAutoClear: true,
        };
      }
      if (port === gwHttpPort) {
        return {
          level: "error",
          message: `端口 ${port} 已被「443 网关 Caddy ACME」占用，请换端口或留空自动分配`,
          canAutoClear: true,
        };
      }
      if (port === gwHttpsPort) {
        return {
          level: "error",
          message: `端口 ${port} 已被「443 网关 Caddy HTTPS 伪装站」占用，请换端口或留空自动分配`,
          canAutoClear: true,
        };
      }
      if (port === gwBlackholePort) {
        return {
          level: "error",
          message: `端口 ${port} 已被「443 网关黑洞」占用，请换端口或留空自动分配`,
          canAutoClear: true,
        };
      }
    }

    if (nid > 0) {
      const conflict = inbounds.find(
        (item) =>
          !item.external &&
          item.nodeId === nid &&
          item.id !== form.id &&
          item.port === port,
      );

      if (conflict) {
        return {
          level: "error",
          message: `端口 ${port} 已被本机节点「${conflict.name}」占用，请换端口或留空自动分配`,
          canAutoClear: true,
        };
      }
    }

    if (port === 22) {
      return {
        level: "warn",
        message:
          "端口 22 通常为服务器 SSH 管理端口，建议换其他端口或留空自动分配",
        canAutoClear: true,
      };
    }

    return { level: null, message: "" };
  }, [
    form.port,
    form.nodeId,
    form.id,
    form.protocol,
    form.securityType,
    form.reuse443,
    gwState,
    gwHttpPort,
    gwHttpsPort,
    gwBlackholePort,
    inbounds,
  ]);

  const validate = (): string | null => {
    if (!form.nodeId) return "请选择服务器";
    if (!installedKernel) return "该服务器还没有安装所选内核";
    if (!form.name.trim()) return "请输入名称";
    if (form.shareAddressMode === "custom" && !form.shareHost.trim())
      return "请输入自定义分享地址";
    if (form.shareAddressMode === "ipv4" && !shareV4)
      return "请先在服务器设置 IPv4 地址";
    if (form.shareAddressMode === "ipv6" && !shareV6)
      return "请先在服务器设置 IPv6 地址";
    if (portCheck.level === "error") {
      return portCheck.message;
    }
    if (isTcp443Reuse && gwState === "uninstalled") {
      return "该服务器尚未安装 443 网关：若仅搭建单节点，请关闭「复用 443」并把端口填 443；如需复用 443，请先点击上方「一键安装 443 网关」";
    }
    if (form.securityType === "tls" && certMode === "gateway") {
      if (gwState === "uninstalled") {
        return form.protocol === "naive"
          ? "NaïveProxy 必须使用正规证书，请先点击上方「一键安装 443 网关」"
          : "该服务器尚未安装 443 网关：请先点击上方「一键安装 443 网关」，或把证书模式切换为「自动生成自签证书」";
      }
      if (!form.sni.trim()) {
        return "使用 443 网关自动签发正规证书时，请填写已解析到本机的域名 (SNI)";
      }
    }
    if (
      form.securityType === "tls" &&
      !form.sni.trim() &&
      !sniOptionalProtocols.includes(form.protocol)
    ) {
      return "TLS 需要填写域名";
    }
    if (form.protocol === "hysteria2" && form.portHopping.trim()) {
      const m = form.portHopping.trim().match(/^(\d+)\s*[-:]\s*(\d+)$/);

      if (
        !m ||
        Number(m[1]) < 1024 ||
        Number(m[2]) > 65535 ||
        Number(m[1]) >= Number(m[2])
      ) {
        return "端口跳跃格式为 起始-结束（1024-65535），例如 20000-30000";
      }
    }
    if (form.securityType === "tls" && certMode === "file") {
      if (!form.certFile.trim() || !form.keyFile.trim()) {
        return "请填写证书和私钥在服务器上的路径";
      }
    }
    if (form.extra.trim()) {
      try {
        const parsed = JSON.parse(form.extra);

        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return "高级配置必须是 JSON 对象";
        }
      } catch {
        return "高级配置不是合法的 JSON";
      }
    }

    return null;
  };

  const submit = async () => {
    const err = validate();

    if (err) {
      toast.error(err);
      // The field may be in the folded section.
      setShowAdvanced(true);

      return;
    }
    setSaving(true);
    try {
      if (form.securityType === "reality" && form.sni.trim()) {
        const sniDom = form.sni.trim().toLowerCase();
        const cfBlockedReal = realSiteDomains.find(
          (d) => d.domain === sniDom && d.useCfHeaders,
        );

        if (form.realityMode === "self" && cfBlockedReal) {
          toast.error(
            `真实业务站 ${sniDom} 已开启 Cloudflare 小黄云，不可用作 Reality 伪装站！`,
            { id: "sni-cf-err", duration: 3500 },
          );

          return;
        }
        if (form.realityMode === "manual") {
          const cached =
            sniCheckResult && sniCheckResult.domain === sniDom
              ? sniCheckResult
              : await runSniCheck(sniDom, "manual");

          if (cached && !cached.ok) {
            toast.error(
              cached.errors[0] ||
                `伪装域名 ${sniDom} 体检未通过，请更换支持 TLS 1.3 且未套 CF 的域名`,
              { duration: 6000 },
            );

            return;
          }
        }
      }
      const payload = toPayload({
        ...form,
        certMode,
        snellVersion: form.snellVersion || defaultSnellVersion,
      });
      const res = isEdit
        ? await updateInbound(payload)
        : await createInbound(payload);

      if (res.code !== 0) {
        const prev = inbounds.find((i) => i.id === form.id);

        if (
          isEdit &&
          prev &&
          (await savedDespiteDrop(res, prev.id, prev.updatedTime))
        ) {
          toast.success(DROP_NOTICE, { duration: 6000 });
          onOpenChange(false);
          onSaved();

          return;
        }
        toast.error(res.msg || "保存失败");

        return;
      }
      if (res.msg && res.msg !== "操作成功") {
        toast(res.msg, { icon: "⚠️", duration: 6000 });
      } else {
        toast.success(isEdit ? "已保存并下发" : "已创建并下发");
      }
      onOpenChange(false);
      onSaved(!isEdit ? res.data?.id : undefined);
    } finally {
      setSaving(false);
    }
  };

  const nodeOptions = eligibleNodes(nodes);

  return (
    <Modal
      classNames={{
        base: "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden",
      }}
      isOpen={isOpen}
      placement="center"
      scrollBehavior="inside"
      size="2xl"
      onOpenChange={onOpenChange}
    >
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>
              <h2 className="text-base font-semibold">
                {isEdit ? "编辑入站" : "新建入站"}
              </h2>
            </ModalHeader>
            <ModalBody>
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Select
                    isDisabled={isEdit}
                    label="服务器"
                    placeholder="选择服务器"
                    selectedKeys={form.nodeId ? [form.nodeId] : []}
                    onSelectionChange={(keys) =>
                      handleNodeChange(String(Array.from(keys)[0] ?? ""))
                    }
                  >
                    {nodeOptions.map((n) => (
                      <SelectItem
                        key={String(n.id)}
                        textValue={
                          n.status === 1 ? n.name : `${n.name}（离线）`
                        }
                      >
                        {n.status === 1 ? n.name : `${n.name}（离线）`}
                      </SelectItem>
                    ))}
                  </Select>
                  <Select
                    isDisabled={isEdit}
                    label="内核"
                    selectedKeys={[form.kernelType]}
                    onSelectionChange={(keys) =>
                      changeKernel(String(Array.from(keys)[0] ?? "xray"))
                    }
                  >
                    {implementedKernels.map((k) => (
                      <SelectItem key={k.type} textValue={k.name}>
                        {k.name}
                      </SelectItem>
                    ))}
                  </Select>
                </div>

                {selectedNode && selectedNode.status !== 1 && (
                  <div className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-800 dark:text-warning-300">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      当前服务器处于<strong>离线</strong>
                      状态：无法即时签发 443
                      网关证书或下发配置，建议先恢复服务器在线后再创建。
                    </span>
                  </div>
                )}

                {form.nodeId && gwState !== "unknown" && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                      gwState === "installed"
                        ? "border-success/30 bg-success/10 text-success-800 dark:text-success-400"
                        : "border-divider bg-surface-subtle/70 text-default-600"
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      {gwState === "installed" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                      ) : (
                        <Info className="h-3.5 w-3.5 shrink-0 text-primary" />
                      )}
                      <span>
                        {gwState === "loading"
                          ? "正在检测该服务器 443 网关状态..."
                          : gwState === "installed"
                            ? "该服务器已安装 443 网关（Nginx + Caddy）：支持 Reality 与 TLS / QUIC 节点自动复用 443 及免费签发正规证书"
                            : "该服务器未安装 443 网关：单节点可直接监听 443（无需 Nginx）；如需自建伪装站或多协议共用 443 并自动签正规证书可一键安装"}
                      </span>
                    </div>
                    {gwState === "uninstalled" && (
                      <Button
                        color="primary"
                        isLoading={gwInstalling}
                        size="sm"
                        startContent={<Wrench className="h-3 w-3" />}
                        variant="flat"
                        onPress={() => void handleQuickInstallGateway()}
                      >
                        一键安装 443 网关
                      </Button>
                    )}
                  </div>
                )}

                {form.nodeId && !installedKernel && (
                  <div className="flex items-center justify-between gap-3 rounded-lg bg-warning/10 px-3 py-2 text-sm">
                    <span className="text-warning-700 dark:text-warning-400">
                      该服务器还没有安装 {kernelInfo?.name ?? form.kernelType}
                    </span>
                    <Button
                      color="warning"
                      size="sm"
                      variant="flat"
                      onPress={() =>
                        onInstallKernel(Number(form.nodeId), form.kernelType)
                      }
                    >
                      去安装
                    </Button>
                  </div>
                )}

                {!isEdit && (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <p className="text-xs font-semibold text-default-600">
                        协议模板（常用置顶 · 全部展开）
                      </p>
                      <span className="text-[11px] text-default-400">
                        {form.kernelType === "singbox"
                          ? "sing-box 推荐：Hysteria2 / AnyTLS / Naïve"
                          : "Xray 推荐：VLESS + Reality + Vision"}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {(() => {
                        const all = presetsFor(caps, form.kernelType);
                        const isActive = (p: (typeof all)[number]) =>
                          form.protocol === p.protocol &&
                          form.transportType === p.transport &&
                          form.securityType === p.security &&
                          Boolean(p.vlessEnc) === form.vlessEnc &&
                          (p.protocol !== "vless" ||
                            p.transport !== "tcp" ||
                            Boolean(p.vision) === form.flowVision);

                        return all.map((p) => {
                          const active = isActive(p);

                          return (
                            <button
                              key={p.key}
                              className={`rounded-lg border px-2.5 py-1.5 text-left transition-all ${
                                active
                                  ? "border-primary bg-primary/10 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
                                  : "border-divider bg-content1 hover:border-primary/40 hover:bg-surface-subtle/70"
                              }`}
                              title={`${p.label}${p.badge ? ` [${p.badge}]` : ""}\n${p.description}`}
                              type="button"
                              onClick={() => {
                                nameManuallyEditedRef.current = false;
                                lastAutoNameRef.current = "";
                                userTouchedCertModeRef.current = false;
                                userTouchedRealityModeRef.current = false;
                                setSniCheckResult(null);
                                setForm((prev) => {
                                  const next = applyPreset(prev, p, caps, {
                                    gatewayInstalled: gwState === "installed",
                                  });

                                  if (gwState === "installed") {
                                    if (
                                      (p.protocol === "hysteria2" ||
                                        p.protocol === "tuic") &&
                                      gwCerts[0]?.domain
                                    ) {
                                      return {
                                        ...next,
                                        sni: gwCerts[0].domain,
                                        masquerade:
                                          p.protocol === "hysteria2"
                                            ? `https://${gwCerts[0].domain}`
                                            : next.masquerade,
                                      };
                                    }
                                    if (p.security === "reality") {
                                      const usableReal = realSiteDomains.find(
                                        (d) => !d.useCfHeaders,
                                      );
                                      const preferred =
                                        usableReal?.domain ||
                                        selfDomains[0]?.domain ||
                                        "";

                                      if (preferred) {
                                        setSelfUiKind(
                                          usableReal
                                            ? "real_site"
                                            : "static_decoy",
                                        );

                                        return {
                                          ...next,
                                          realityMode: "self",
                                          reuse443: true,
                                          listen: "127.0.0.1",
                                          sni: preferred,
                                          realityDest: `127.0.0.1:${gwHttpsPort || 444}`,
                                        };
                                      }
                                    }
                                  }

                                  return next;
                                });
                              }}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span
                                  className={`truncate text-xs font-semibold ${
                                    active ? "text-primary" : "text-foreground"
                                  }`}
                                >
                                  {p.label}
                                </span>
                                {p.badge && (
                                  <span
                                    className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold leading-none ${
                                      active
                                        ? "bg-primary/20 text-primary"
                                        : "bg-default-100 text-default-600"
                                    }`}
                                  >
                                    {p.badge}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 truncate text-[10px] text-default-400">
                                {p.description}
                              </div>
                            </button>
                          );
                        });
                      })()}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="名称"
                    placeholder="例如：66yun-Reality"
                    value={form.name}
                    variant="bordered"
                    onChange={(e) => {
                      const val = e.target.value;

                      nameManuallyEditedRef.current = val.trim() !== "";
                      set("name", val);
                    }}
                  />
                  <div className="space-y-1">
                    <Input
                      description={
                        portCheck.level === "error"
                          ? undefined
                          : form.reuse443 && form.securityType === "reality"
                            ? "已开启 443 复用：对外分享统一走 443，此处为本机内部端口，留空自动分配即可"
                            : form.securityType === "reality" &&
                                gwState === "uninstalled"
                              ? "未装 443 网关时可直接填 443 独占监听，或留空随机端口"
                              : undefined
                      }
                      endContent={
                        portCheck.canAutoClear ? (
                          <button
                            className="shrink-0 whitespace-nowrap rounded bg-danger/10 px-1.5 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/20"
                            type="button"
                            onClick={() => set("port", "")}
                          >
                            清空自动分配
                          </button>
                        ) : form.securityType === "reality" &&
                          !form.reuse443 &&
                          gwState !== "installed" &&
                          form.port !== "443" ? (
                          <button
                            className="shrink-0 whitespace-nowrap rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                            type="button"
                            onClick={() => set("port", "443")}
                          >
                            填 443
                          </button>
                        ) : undefined
                      }
                      errorMessage={
                        portCheck.level === "error"
                          ? portCheck.message
                          : undefined
                      }
                      isInvalid={portCheck.level === "error"}
                      label={
                        isTcp443Reuse ? "内部转发端口（对外固定 443）" : "端口"
                      }
                      placeholder={
                        isTcp443Reuse
                          ? "留空自动分配（客户端连 443）"
                          : "留空随机"
                      }
                      type="number"
                      value={form.port}
                      variant="bordered"
                      onChange={(e) => set("port", e.target.value)}
                    />
                    {portCheck.level === "warn" && (
                      <p className="text-[11px] text-warning-700 dark:text-warning">
                        {portCheck.message}
                      </p>
                    )}
                    {portCheck.level === "ok" && (
                      <p className="text-[11px] text-success-700 dark:text-success">
                        {portCheck.message}
                      </p>
                    )}
                  </div>
                </div>

                {(form.protocol === "socks" || form.protocol === "http") && (
                  <p className="text-xs text-warning">
                    {PROTOCOL_LABELS[form.protocol]}
                    不加密，流量和密码都是明文，适合内网或经加密线路中转后使用
                  </p>
                )}
                {form.securityType === "tls" && (
                  <div className="space-y-3 rounded-lg border border-divider p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">TLS 与正规证书</p>
                      {certMode === "gateway" && gwState === "installed" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success-700 dark:text-success">
                          <CheckCircle2 className="h-3 w-3" />
                          443 网关免 Token 自动签发
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        endContent={
                          certMode === "gateway" && form.sni.trim() ? (
                            <button
                              className="shrink-0 whitespace-nowrap rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                              disabled={sniChecking}
                              type="button"
                              onClick={() =>
                                void runSniCheck(undefined, "self")
                              }
                            >
                              {sniChecking ? "检测中..." : "检测解析"}
                            </button>
                          ) : undefined
                        }
                        label="域名 (SNI)"
                        placeholder={
                          certMode === "gateway"
                            ? isUdp443Proto
                              ? "可复用本机已有证书域名，或填新域名"
                              : "如 anytls.yourdomain.com（独立子域名）"
                            : sniOptionalProtocols.includes(form.protocol)
                              ? "留空使用 www.bing.com（自签）"
                              : "node.example.com"
                        }
                        value={form.sni}
                        variant="bordered"
                        onChange={(e) => {
                          set("sni", e.target.value);
                          setSniCheckResult(null);
                        }}
                      />
                      <Select
                        label="证书方式"
                        selectedKeys={[certMode]}
                        onSelectionChange={(keys) => {
                          userTouchedCertModeRef.current = true;
                          set(
                            "certMode",
                            String(Array.from(keys)[0] ?? certMode),
                          );
                        }}
                      >
                        {certModes.map((m) => (
                          <SelectItem
                            key={m}
                            textValue={CERT_MODE_LABELS[m] ?? m}
                          >
                            {CERT_MODE_LABELS[m] ?? m}
                          </SelectItem>
                        ))}
                      </Select>
                    </div>
                    {certMode === "gateway" &&
                      sniCheckResult &&
                      sniCheckResult.domain ===
                        form.sni.trim().toLowerCase() && (
                        <div
                          className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                            sniCheckResult.behindCloudflare
                              ? "border-danger/40 bg-danger/10 text-danger"
                              : sniCheckResult.pointsToNode
                                ? "border-success/35 bg-success/10 text-success-800 dark:text-success"
                                : "border-warning/35 bg-warning/10 text-warning-800 dark:text-warning-300"
                          }`}
                        >
                          {sniCheckResult.behindCloudflare ? (
                            <span>
                              ❌ 检测到 Cloudflare 小黄云（
                              {sniCheckResult.resolvedIps
                                .slice(0, 2)
                                .join(", ")}
                              ），请先切为仅 DNS（灰云）！
                            </span>
                          ) : sniCheckResult.pointsToNode ? (
                            <span>
                              ✓ 域名已直连解析到本机（
                              {sniCheckResult.resolvedIps[0]}），可直接由 443
                              网关免费签发正规证书！
                            </span>
                          ) : (
                            <span>
                              ⚠️ 解析 IP：
                              {sniCheckResult.resolvedIps.length > 0
                                ? sniCheckResult.resolvedIps
                                    .slice(0, 2)
                                    .join(", ")
                                : "未解析到 IP"}
                              ，尚未指向本机公网 IP，请先在 DNS 添加 A 记录。
                            </span>
                          )}
                        </div>
                      )}
                    {certMode === "gateway" ? (
                      <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
                        {gwState === "uninstalled" ? (
                          <p className="text-warning-700 dark:text-warning">
                            该服务器尚未安装 443 网关：请先点击上方「一键安装
                            443 网关」
                            {form.protocol !== "naive"
                              ? "，或切换为「自动生成自签证书（无需域名）」。"
                              : "（NaïveProxy 必须使用正规证书）。"}
                          </p>
                        ) : (
                          <p className="text-default-600">
                            域名解析到本机（<strong>仅 DNS 灰云</strong>
                            ）即可：保存时由 443 网关通过{" "}
                            <span className="font-mono text-foreground">
                              80→81
                            </span>{" "}
                            自动免费签发正规 Let&apos;s Encrypt
                            证书并永久自动续签，无需 CF API Token，客户端零{" "}
                            <span className="font-mono">allowInsecure</span>。
                          </p>
                        )}
                        {gwCerts.length > 0 &&
                          (isUdp443Proto || !form.reuse443) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <span className="text-[11px] text-default-500">
                                点击直接复用本机已有正规证书：
                              </span>
                              {gwCerts.map((c) => {
                                const active =
                                  form.sni.trim().toLowerCase() ===
                                  c.domain.toLowerCase();

                                return (
                                  <button
                                    key={c.domain}
                                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                                      active
                                        ? "border-primary bg-primary/15 font-semibold text-primary"
                                        : "border-success/40 bg-success/10 text-foreground hover:bg-success/20"
                                    }`}
                                    type="button"
                                    onClick={() => {
                                      setForm((prev) => ({
                                        ...prev,
                                        sni: c.domain,
                                        masquerade:
                                          prev.protocol === "hysteria2" &&
                                          !prev.masquerade.trim()
                                            ? `https://${c.domain}`
                                            : prev.masquerade,
                                      }));
                                      toast.success(
                                        `已复用本机正规证书：${c.domain}`,
                                      );
                                    }}
                                  >
                                    <span>{c.domain}</span>
                                    <span className="text-[10px] text-success">
                                      剩{c.daysLeft}天
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        {!isUdp443Proto && form.reuse443 && (
                          <p className="text-[11px] text-default-500">
                            💡 TCP:443 复用按 SNI 分流：请填写
                            <strong className="text-foreground">
                              未绑定其他节点或网站的独立子域名
                            </strong>
                            （例如{" "}
                            <span className="font-mono text-foreground">
                              {form.protocol === "naive"
                                ? "naive"
                                : form.protocol === "anytls"
                                  ? "anytls"
                                  : "tls"}
                              .你的域名
                            </span>
                            ），保存后自动签发正规证书并打通 443 复用。
                          </p>
                        )}
                      </div>
                    ) : certMode === "self" ? (
                      <p className="text-[11px] text-default-500">
                        无需域名即可 1
                        秒生成，适合临时自用；客户端导入时会自动附加跳过证书校验参数。若有域名强烈建议切换「443
                        网关自动签发正规证书」。
                      </p>
                    ) : (
                      <p className="text-[11px] text-warning-700 dark:text-warning">
                        当前为旧版自定义证书配置（保留兼容）；推荐直接切换为「443
                        网关自动签发正规证书」由网关统一托管续签。
                      </p>
                    )}
                    {form.protocol !== "hysteria2" &&
                      form.protocol !== "tuic" && (
                        <Input
                          label="ALPN（可选）"
                          placeholder="h2,http/1.1"
                          value={form.alpn}
                          variant="bordered"
                          onChange={(e) => set("alpn", e.target.value)}
                        />
                      )}
                  </div>
                )}

                {/* 核心协议参数（始终展开，绝不折叠） */}
                {visionAllowed(form) && (
                  <div className="flex items-center gap-2">
                    <Switch
                      isSelected={form.flowVision}
                      size="sm"
                      onValueChange={(v) => set("flowVision", v)}
                    />
                    <span className="text-sm">启用 XTLS Vision 流控</span>
                  </div>
                )}

                {form.protocol === "shadowsocks" && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Select
                      label="加密方式"
                      selectedKeys={[form.method]}
                      onSelectionChange={(keys) =>
                        setForm((prev) => ({
                          ...prev,
                          method: String(Array.from(keys)[0] ?? prev.method),
                          password: "",
                        }))
                      }
                    >
                      {(caps?.ssMethods ?? []).map((m) => (
                        <SelectItem key={m} textValue={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </Select>
                    <Input
                      description={
                        form.method.startsWith("2022-")
                          ? "SS2022 需要 base64 密钥，建议留空自动生成"
                          : undefined
                      }
                      label="密码"
                      placeholder="留空自动生成"
                      value={form.password}
                      variant="bordered"
                      onChange={(e) => set("password", e.target.value)}
                    />
                  </div>
                )}

                {form.protocol !== "shadowsocks" &&
                  (usernameProtocols.includes(form.protocol) ||
                    passwordProtocols.includes(form.protocol)) && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {usernameProtocols.includes(form.protocol) && (
                        <Input
                          label="用户名"
                          placeholder="留空自动生成"
                          value={form.username}
                          variant="bordered"
                          onChange={(e) => set("username", e.target.value)}
                        />
                      )}
                      {passwordProtocols.includes(form.protocol) && (
                        <Input
                          label={form.protocol === "snell" ? "PSK" : "密码"}
                          placeholder="留空自动生成"
                          value={form.password}
                          variant="bordered"
                          onChange={(e) => set("password", e.target.value)}
                        />
                      )}
                    </div>
                  )}

                {form.protocol === "snell" && (
                  <Select
                    description={
                      form.kernelType === "singbox"
                        ? "客户端使用的协议版本；sing-box 内置 Snell 需要 1.14 及以上，v6 的 PSK 至少 12 位"
                        : "客户端使用的协议版本，要和服务器上的 Snell 一致"
                    }
                    label="Snell 版本"
                    selectedKeys={[form.snellVersion || defaultSnellVersion]}
                    onSelectionChange={(keys) =>
                      set("snellVersion", String(Array.from(keys)[0] ?? "5"))
                    }
                  >
                    {["6", "5", "4"].map((v) => (
                      <SelectItem key={v} textValue={`v${v}`}>
                        {`v${v}`}
                      </SelectItem>
                    ))}
                  </Select>
                )}

                {(form.protocol === "hysteria2" ||
                  form.protocol === "tuic" ||
                  form.securityType === "tls") && (
                  <Port443AndCaddyCertBox
                    form={form}
                    isUdpProto={isUdp443Proto}
                    onToggle443={(enabled) => {
                      if (isUdp443Proto) {
                        setForm((prev) => ({
                          ...prev,
                          reuse443: enabled,
                          port: enabled
                            ? "443"
                            : prev.port === "443"
                              ? ""
                              : prev.port,
                          listen: enabled ? "::" : prev.listen,
                        }));
                      } else {
                        // TCP + TLS (AnyTLS / NaiveProxy / Trojan / VLESS+TLS):
                        // 内核监听 127.0.0.1:内部随机端口，Nginx 在 TCP:443 按 SNI 转发，绝不占 443！
                        setForm((prev) => ({
                          ...prev,
                          reuse443: enabled,
                          listen: enabled
                            ? "127.0.0.1"
                            : prev.listen === "127.0.0.1"
                              ? "::"
                              : prev.listen,
                          port: enabled && prev.port === "443" ? "" : prev.port,
                        }));
                      }
                    }}
                  />
                )}

                {form.protocol === "wireguard" && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        description="服务端用同一网段的 .1"
                        label="客户端地址"
                        placeholder="10.66.66.2"
                        value={form.wgPeerAddress}
                        variant="bordered"
                        onChange={(e) => set("wgPeerAddress", e.target.value)}
                      />
                      <Input
                        label="MTU"
                        placeholder="1420"
                        value={form.wgMtu}
                        variant="bordered"
                        onChange={(e) => set("wgMtu", e.target.value)}
                      />
                    </div>
                    <p className="text-xs text-default-500">
                      密钥自动生成，所有人共用一份客户端配置（在“分享”里）；需要更换时用“换密钥”
                    </p>
                  </div>
                )}

                {form.protocol === "hysteria2" && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        description="QUIC/HTTP3 探测回落站：密码不对时反代该网页，留空返回 404"
                        label="伪装网站（可选）"
                        placeholder={
                          form.sni.trim()
                            ? `https://${form.sni.trim()}`
                            : "https://www.bing.com"
                        }
                        value={form.masquerade}
                        variant="bordered"
                        onChange={(e) => set("masquerade", e.target.value)}
                      />
                      <Input
                        description="防单端口 UDP 限速（需 nftables），如 20000-30000"
                        label="端口跳跃（可选）"
                        placeholder="例如 20000-30000"
                        value={form.portHopping}
                        variant="bordered"
                        onChange={(e) => set("portHopping", e.target.value)}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-divider bg-surface-subtle/60 px-2.5 py-1.5 text-[11px] text-default-500">
                      <span>
                        💡 <strong>伪装说明：</strong>与 Reality 不同，Hysteria2
                        伪装用于响应非法 HTTP/3 探测；可直接复用本机 443
                        网关伪装站/业务站（表里如一）：
                      </span>
                      {gwCerts.map((c) => (
                        <button
                          key={`masq-${c.domain}`}
                          className="rounded border border-primary/35 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary transition hover:bg-primary/20"
                          type="button"
                          onClick={() =>
                            set("masquerade", `https://${c.domain}`)
                          }
                        >
                          https://{c.domain}
                        </button>
                      ))}
                      <button
                        className="rounded border border-divider bg-content1 px-1.5 py-0.5 font-mono text-[10px] text-default-600 transition hover:border-primary/40 hover:text-foreground"
                        type="button"
                        onClick={() =>
                          set("masquerade", "https://www.bing.com")
                        }
                      >
                        https://www.bing.com
                      </button>
                    </div>
                  </div>
                )}

                {(form.transportType === "ws" ||
                  form.transportType === "xhttp") && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="路径"
                      placeholder="留空随机"
                      value={form.path}
                      variant="bordered"
                      onChange={(e) => set("path", e.target.value)}
                    />
                    <Input
                      label="Host（可选）"
                      value={form.host}
                      variant="bordered"
                      onChange={(e) => set("host", e.target.value)}
                    />
                  </div>
                )}
                {form.transportType === "xhttp" && (
                  <Select
                    description="auto 自动协商；packet-up 适合过 CDN/中转抗干扰；stream-up 适合直连低延迟大带宽"
                    label="XHTTP 模式"
                    selectedKeys={[form.xhttpMode]}
                    onSelectionChange={(keys) =>
                      set("xhttpMode", String(Array.from(keys)[0] ?? "auto"))
                    }
                  >
                    {XHTTP_MODES.map((m) => (
                      <SelectItem key={m} textValue={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </Select>
                )}
                {form.transportType === "grpc" && (
                  <Input
                    label="gRPC serviceName"
                    placeholder="grpc"
                    value={form.serviceName}
                    variant="bordered"
                    onChange={(e) => set("serviceName", e.target.value)}
                  />
                )}

                {form.securityType === "reality" && (
                  <div className="space-y-3 rounded-lg border border-divider p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          Reality 伪装与 443 复用
                        </p>
                        <p className="text-[11px] text-default-500">
                          本机有真网站选 ①；有域名没真网站选 ②；没域名选 ③
                          扫邻居或 ④ 手动填（默认 yahoo.com）。
                        </p>
                      </div>
                      <Switch
                        isSelected={form.reuse443}
                        size="sm"
                        onValueChange={(v) => {
                          setForm((prev) => ({
                            ...prev,
                            reuse443: v,
                            listen: v ? "127.0.0.1" : "::",
                            realityMode:
                              prev.realityMode || (v ? "self" : "manual"),
                            realityDest:
                              v &&
                              (prev.realityMode === "self" || !prev.realityMode)
                                ? `127.0.0.1:${gwHttpsPort}`
                                : prev.realityDest,
                          }));
                        }}
                      >
                        <span className="text-xs font-medium">
                          复用 443 端口
                        </span>
                      </Switch>
                    </div>

                    {form.reuse443 &&
                      gwState === "uninstalled" &&
                      form.realityMode !== "self" && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-800 dark:text-warning-300">
                          <div className="flex items-start gap-1.5">
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              本机尚未安装 443 网关：若仅建单节点，请关闭「复用
                              443」并直接把端口填{" "}
                              <strong className="font-mono">443</strong>
                              ；若需多域名共用 443，请先一键安装网关。
                            </span>
                          </div>
                          <Button
                            color="warning"
                            isLoading={gwInstalling}
                            size="sm"
                            variant="flat"
                            onPress={() => void handleQuickInstallGateway()}
                          >
                            一键安装 443 网关
                          </Button>
                        </div>
                      )}

                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {(
                        [
                          {
                            key: "real_site",
                            title: "① 本机真实业务站",
                            desc: "复用本机博客/网盘/AI 反代做伪装（最推荐·零破绽）",
                          },
                          {
                            key: "static_decoy",
                            title: "② 自建静态伪装站",
                            desc: "有自己域名但没真网站，托管精美静态模板",
                          },
                          {
                            key: "neighbor",
                            title: "③ 邻居域名",
                            desc: "没域名推荐，温和探测同网段真实站点",
                          },
                          {
                            key: "manual",
                            title: "④ 手动填域名",
                            desc: "默认 yahoo.com，可自由填写公网 TLS1.3 域名",
                          },
                        ] as const
                      ).map((mode) => {
                        const currentKey =
                          form.realityMode === "self"
                            ? selfUiKind
                            : form.realityMode === "neighbor"
                              ? "neighbor"
                              : "manual";
                        const active = currentKey === mode.key;

                        return (
                          <button
                            key={mode.key}
                            className={`rounded-lg border px-2.5 py-2 text-left transition ${
                              active
                                ? "border-primary bg-primary/10 text-primary shadow-xs"
                                : "border-divider bg-content1 text-foreground hover:border-default-400"
                            }`}
                            type="button"
                            onClick={() => {
                              userTouchedRealityModeRef.current = true;
                              const defaultSni =
                                caps?.defaults.realitySni || "yahoo.com";

                              if (mode.key === "real_site") {
                                setSelfUiKind("real_site");
                                const firstReal =
                                  realSiteDomains[0]?.domain || "";

                                setForm((prev) => {
                                  const isDefaultOrEmpty =
                                    !prev.sni.trim() ||
                                    prev.sni.trim().toLowerCase() ===
                                      defaultSni.toLowerCase();

                                  return {
                                    ...prev,
                                    realityMode: "self",
                                    reuse443: true,
                                    listen: "127.0.0.1",
                                    sni: isDefaultOrEmpty
                                      ? firstReal
                                      : prev.sni,
                                    realityDest: `127.0.0.1:${gwHttpsPort}`,
                                  };
                                });
                              } else if (mode.key === "static_decoy") {
                                setSelfUiKind("static_decoy");
                                const firstOwn = selfDomains[0]?.domain || "";

                                setForm((prev) => {
                                  const isDefaultOrEmpty =
                                    !prev.sni.trim() ||
                                    prev.sni.trim().toLowerCase() ===
                                      defaultSni.toLowerCase();

                                  return {
                                    ...prev,
                                    realityMode: "self",
                                    reuse443: true,
                                    listen: "127.0.0.1",
                                    sni: isDefaultOrEmpty ? firstOwn : prev.sni,
                                    realityDest: `127.0.0.1:${gwHttpsPort}`,
                                  };
                                });
                              } else if (mode.key === "neighbor") {
                                setForm((prev) => {
                                  const wasSelfOrDefault =
                                    prev.realityMode === "self" ||
                                    prev.sni.trim().toLowerCase() ===
                                      defaultSni.toLowerCase();
                                  const keepReuse = gwState === "installed";

                                  return {
                                    ...prev,
                                    realityMode: "neighbor",
                                    reuse443: keepReuse,
                                    listen: keepReuse ? "127.0.0.1" : "::",
                                    sni: wasSelfOrDefault ? "" : prev.sni,
                                    realityDest: wasSelfOrDefault
                                      ? ""
                                      : prev.realityDest.startsWith(
                                            "127.0.0.1:",
                                          )
                                        ? prev.sni
                                          ? `${prev.sni}:443`
                                          : ""
                                        : prev.realityDest,
                                  };
                                });
                              } else {
                                setForm((prev) => {
                                  const keepReuse = gwState === "installed";
                                  const nextSniVal =
                                    prev.realityMode === "self"
                                      ? defaultSni
                                      : prev.sni || defaultSni;

                                  return {
                                    ...prev,
                                    realityMode: "manual",
                                    reuse443: keepReuse,
                                    listen: keepReuse ? "127.0.0.1" : "::",
                                    sni: nextSniVal,
                                    realityDest: prev.realityDest.startsWith(
                                      "127.0.0.1:",
                                    )
                                      ? `${nextSniVal}:443`
                                      : prev.realityDest,
                                  };
                                });
                              }
                            }}
                          >
                            <div className="text-xs font-semibold">
                              {mode.title}
                            </div>
                            <div className="mt-0.5 text-[10px] opacity-75">
                              {mode.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {form.realityMode === "self" &&
                      selfUiKind === "real_site" && (
                        <div className="space-y-2 rounded-md border border-success/30 bg-success/5 p-2.5 text-xs">
                          {realSiteDomains.length > 0 ? (
                            <div className="space-y-1.5">
                              <span className="font-medium text-success-800 dark:text-success">
                                本机已配置的真实业务站（点击直接关联复用，删除节点后自动还原纯反代）：
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {realSiteDomains.map((d) => {
                                  const picked =
                                    form.sni.trim().toLowerCase() === d.domain;
                                  const isCF = Boolean(d.useCfHeaders);

                                  return (
                                    <button
                                      key={d.domain}
                                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-xs transition ${
                                        isCF
                                          ? "cursor-not-allowed border-danger/35 bg-danger/5 text-danger/80 opacity-75"
                                          : picked
                                            ? "border-success bg-success text-white"
                                            : "border-success/40 bg-content1 text-foreground hover:bg-success/10"
                                      }`}
                                      disabled={isCF}
                                      title={
                                        isCF
                                          ? "该真实业务站已开启 Cloudflare 小黄云（CDN 代理），不可用作 Reality 伪装站，否则会导致流量异常或节点不通"
                                          : `点击关联真实业务站 ${d.domain} (:${d.proxyPort})`
                                      }
                                      type="button"
                                      onClick={() => {
                                        if (isCF) {
                                          toast.error(
                                            `${d.domain} 已套 CF 小黄云，不可用作 Reality 伪装站`,
                                          );

                                          return;
                                        }
                                        setSniCheckResult(null);
                                        setForm((prev) => ({
                                          ...prev,
                                          sni: d.domain,
                                          reuse443: true,
                                          listen: "127.0.0.1",
                                          realityDest: `127.0.0.1:${gwHttpsPort}`,
                                        }));
                                      }}
                                    >
                                      <span>{d.domain}</span>
                                      <span className="rounded bg-black/10 px-1 text-[10px]">
                                        :{d.proxyPort}
                                      </span>
                                      {isCF ? (
                                        <span className="rounded bg-danger/15 px-1 font-sans text-[10px] font-semibold text-danger">
                                          CF小黄云·不可用
                                        </span>
                                      ) : (
                                        d.daysLeft !== undefined && (
                                          <span className="text-[10px] opacity-80">
                                            剩{d.daysLeft}天
                                          </span>
                                        )
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                              {realSiteDomains.some((d) => d.useCfHeaders) && (
                                <p className="text-[11px] text-danger">
                                  ⚠️ 标记「CF小黄云」的站点流量经过 Cloudflare
                                  边缘代理，强行用作 Reality
                                  伪装站会导致握手失败或被偷跑流量，已被禁止选用；请先在
                                  CF 关闭小黄云（灰云）或新建独立灰云域名。
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-default-600">
                              本机暂未在 443
                              网关添加真实业务站。在下方填入已解析到本机的业务域名与本地应用端口（如
                              3000 博客 / 5244 Alist），即可一键配置 Caddy HTTPS
                              反代并直接关联为 Reality 伪装站！
                            </p>
                          )}
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_7.5rem_auto]">
                            <Input
                              aria-label="真实业务站域名"
                              placeholder="业务域名，如 blog.yourdomain.com"
                              size="sm"
                              value={quickDecoyDomain}
                              variant="bordered"
                              onChange={(e) =>
                                setQuickDecoyDomain(e.target.value)
                              }
                            />
                            <Input
                              aria-label="本地业务端口"
                              placeholder="端口如 3000"
                              size="sm"
                              type="number"
                              value={quickRealPort}
                              variant="bordered"
                              onChange={(e) => setQuickRealPort(e.target.value)}
                            />
                            <Button
                              className="shrink-0"
                              color="success"
                              isDisabled={
                                !quickDecoyDomain.trim() ||
                                !quickRealPort.trim()
                              }
                              isLoading={quickDecoySaving}
                              size="sm"
                              variant="flat"
                              onPress={() =>
                                void handleQuickConfigureRealSite()
                              }
                            >
                              {realSiteDomains.length > 0
                                ? "新增并关联"
                                : "确定并关联"}
                            </Button>
                          </div>
                        </div>
                      )}

                    {form.realityMode === "self" &&
                      selfUiKind === "static_decoy" && (
                        <div className="space-y-2 rounded-md border border-primary/25 bg-primary/5 p-2.5 text-xs">
                          {selfDomains.length > 0 ? (
                            <div className="space-y-1.5">
                              <span className="font-medium text-primary-700 dark:text-primary">
                                本机已配置的静态伪装域名（点击直接选用）：
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {selfDomains.map((d) => {
                                  const picked =
                                    form.sni.trim().toLowerCase() === d.domain;

                                  return (
                                    <button
                                      key={d.domain}
                                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-xs transition ${
                                        picked
                                          ? "border-primary bg-primary text-primary-foreground"
                                          : "border-primary/35 bg-content1 text-foreground hover:bg-primary/10"
                                      }`}
                                      type="button"
                                      onClick={() =>
                                        setForm((prev) => ({
                                          ...prev,
                                          sni: d.domain,
                                          reuse443: true,
                                          listen: "127.0.0.1",
                                          realityDest: `127.0.0.1:${gwHttpsPort}`,
                                        }))
                                      }
                                    >
                                      <span>{d.domain}</span>
                                      {d.daysLeft !== undefined && (
                                        <span className="text-[10px] opacity-80">
                                          剩{d.daysLeft}天
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ) : (
                            <p className="text-[11px] text-default-600">
                              本机暂未配置自有静态伪装域名。在下方填入已解析到本机的域名并点「确定并配置」：系统将自动安装
                              Nginx + Caddy（若未安装）并同步写入「配置 → 443
                              网关」。
                            </p>
                          )}
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_auto]">
                            <Input
                              aria-label="新增自有伪装域名"
                              placeholder="已解析到本机的域名，如 decoy.yourdomain.com"
                              size="sm"
                              value={quickDecoyDomain}
                              variant="bordered"
                              onChange={(e) =>
                                setQuickDecoyDomain(e.target.value)
                              }
                            />
                            <select
                              aria-label="选择伪装站模板"
                              className="h-9 rounded-lg border border-divider bg-content1 px-2 text-xs text-foreground"
                              value={quickDecoyTemplate}
                              onChange={(e) =>
                                setQuickDecoyTemplate(e.target.value)
                              }
                            >
                              {(decoyTemplates.length > 0
                                ? decoyTemplates
                                : [
                                    {
                                      id: "ai_hub",
                                      name: "OpenWeights AI 模型站",
                                      builtin: true,
                                    },
                                    {
                                      id: "video_stream",
                                      name: "VeloStream 4K 视频站",
                                      builtin: true,
                                    },
                                    {
                                      id: "tech_blog",
                                      name: "极客技术博客",
                                      builtin: true,
                                    },
                                  ]
                              ).map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                  {t.builtin ? "（内置）" : "（自定义）"}
                                </option>
                              ))}
                            </select>
                            <Button
                              className="shrink-0"
                              color="primary"
                              isDisabled={!quickDecoyDomain.trim()}
                              isLoading={quickDecoySaving}
                              size="sm"
                              variant="flat"
                              onPress={() =>
                                void handleQuickConfigureSelfDecoy()
                              }
                            >
                              {selfDomains.length > 0
                                ? "新增并选用"
                                : "确定并配置"}
                            </Button>
                          </div>
                        </div>
                      )}

                    {form.realityMode === "neighbor" && (
                      <RealityNeighborModalTrigger
                        agentVersion={String(selectedNode?.version ?? "")}
                        nodeId={Number(form.nodeId) || 0}
                        nodeIp={shareV4}
                        nodeName={selectedNode?.name || ""}
                        onPick={(dom) =>
                          setForm((prev) => ({
                            ...prev,
                            sni: dom,
                            realityDest: `${dom}:443`,
                          }))
                        }
                      />
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        description={
                          form.realityMode === "self"
                            ? "已解析到本机的自有域名（对外自动走 443）"
                            : form.realityMode === "neighbor"
                              ? "点上方按钮探测并一键填入邻居域名"
                              : "支持 TLS 1.3 + H2 且未套 CF 的公网域名（默认 yahoo.com）"
                        }
                        endContent={
                          form.sni.trim() ? (
                            <button
                              className="shrink-0 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition hover:bg-primary/20 disabled:opacity-50"
                              disabled={sniChecking}
                              title="实时检测该域名是否套了 CF 小黄云、是否支持 TLS 1.3 + HTTP/2"
                              type="button"
                              onClick={() => void runSniCheck()}
                            >
                              {sniChecking ? "体检中..." : "快速体检"}
                            </button>
                          ) : undefined
                        }
                        label="伪装域名 (SNI)"
                        placeholder={
                          form.realityMode === "self"
                            ? "例如：decoy.yourdomain.com"
                            : form.realityMode === "neighbor"
                              ? "请点击上方按钮探测邻居域名"
                              : "例如：yahoo.com"
                        }
                        value={form.sni}
                        variant="bordered"
                        onChange={(e) => {
                          const nextVal = e.target.value;

                          setSniCheckResult(null);
                          setForm((prev) => ({
                            ...prev,
                            sni: nextVal,
                            realityDest:
                              prev.realityMode === "self"
                                ? `127.0.0.1:${gwHttpsPort}`
                                : nextVal.trim()
                                  ? `${nextVal.trim()}:443`
                                  : "",
                          }));
                        }}
                      />
                      <Input
                        description={
                          form.realityMode === "self"
                            ? `自有域名已自动锁定为本机伪装站 :${gwHttpsPort}`
                            : "留空默认 伪装域名:443"
                        }
                        isDisabled={form.realityMode === "self"}
                        label="目标地址 (dest)"
                        placeholder="yahoo.com:443"
                        value={form.realityDest}
                        variant="bordered"
                        onChange={(e) => set("realityDest", e.target.value)}
                      />
                    </div>
                    {sniCheckResult &&
                      sniCheckResult.domain ===
                        form.sni.trim().toLowerCase() && (
                        <div
                          className={`rounded-lg border px-3 py-2 text-xs ${
                            !sniCheckResult.ok
                              ? "border-danger/35 bg-danger/8 text-danger"
                              : sniCheckResult.warnings.length > 0
                                ? "border-warning/35 bg-warning/8 text-warning-800 dark:text-warning"
                                : "border-success/35 bg-success/8 text-success-800 dark:text-success"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                            <span>
                              {!sniCheckResult.ok
                                ? `✗ 域名 ${sniCheckResult.domain} 存在风险，不可用`
                                : sniCheckResult.warnings.length > 0
                                  ? `⚠ 域名 ${sniCheckResult.domain} 可用但有提醒`
                                  : `✓ 域名 ${sniCheckResult.domain} 体检通过（${sniCheckResult.tlsVersion || "TLS 1.3"}${sniCheckResult.h2 ? " + H2" : ""}${sniCheckResult.latencyMs ? ` · ${sniCheckResult.latencyMs}ms` : ""}）`}
                            </span>
                            {sniCheckResult.resolvedIps.length > 0 && (
                              <span className="font-mono text-[10px] opacity-80">
                                IP: {sniCheckResult.resolvedIps[0]}
                              </span>
                            )}
                          </div>
                          {sniCheckResult.errors.map((errMsg, idx) => (
                            <p
                              key={`e-${idx}`}
                              className="mt-1 text-[11px] leading-relaxed"
                            >
                              • {errMsg}
                            </p>
                          ))}
                          {sniCheckResult.warnings.map((warnMsg, idx) => (
                            <p
                              key={`w-${idx}`}
                              className="mt-1 text-[11px] leading-relaxed"
                            >
                              • {warnMsg}
                            </p>
                          ))}
                        </div>
                      )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Select
                        description="写入通用分享链接的 fp 参数，默认 chrome 适配全平台客户端"
                        label="uTLS 指纹 (fp)"
                        selectedKeys={[form.fingerprint || "chrome"]}
                        variant="bordered"
                        onSelectionChange={(keys) => {
                          const v = String(Array.from(keys)[0] ?? "chrome");

                          set("fingerprint", v);
                        }}
                      >
                        <SelectItem key="chrome" textValue="chrome（推荐）">
                          chrome（推荐）
                        </SelectItem>
                        <SelectItem key="firefox" textValue="firefox">
                          firefox
                        </SelectItem>
                        <SelectItem key="safari" textValue="safari">
                          safari
                        </SelectItem>
                        <SelectItem key="ios" textValue="ios">
                          ios
                        </SelectItem>
                        <SelectItem key="edge" textValue="edge">
                          edge
                        </SelectItem>
                        <SelectItem key="random" textValue="random">
                          random
                        </SelectItem>
                        <SelectItem key="randomized" textValue="randomized">
                          randomized
                        </SelectItem>
                      </Select>
                      <div className="flex items-center rounded-xl border border-sky-500/20 bg-sky-500/8 px-3 py-2 text-[11px] leading-relaxed text-default-600">
                        <div>
                          <span className="font-medium text-sky-700 dark:text-sky-300">
                            小火箭适配提示：
                          </span>
                          若使用 Xray{" "}
                          <span className="font-mono text-foreground">
                            v26.9.8+
                          </span>
                          ，请在 Shadowrocket{" "}
                          <span className="font-mono text-foreground">
                            v2.2.94+
                          </span>{" "}
                          的{" "}
                          <span className="font-medium text-foreground">
                            设置 → TLS
                          </span>{" "}
                          开启「强制使用指纹」并选择{" "}
                          <span className="font-mono font-semibold text-sky-700 dark:text-sky-300">
                            Chrome155
                          </span>
                          。
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {form.securityType === "shadowtls" && (
                  <div className="space-y-3 rounded-lg border border-divider p-3">
                    <p className="text-sm font-medium">ShadowTLS v3</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        description="握手转发到该网站的 443 端口，需支持 TLS1.3"
                        label="伪装网站"
                        value={form.sni}
                        variant="bordered"
                        onChange={(e) => set("sni", e.target.value)}
                      />
                      <Input
                        label="ShadowTLS 密码"
                        placeholder="留空自动生成"
                        value={form.shadowTlsPassword}
                        variant="bordered"
                        onChange={(e) =>
                          set("shadowTlsPassword", e.target.value)
                        }
                      />
                    </div>
                  </div>
                )}

                <button
                  aria-expanded={showAdvanced}
                  className="flex items-center gap-1 whitespace-nowrap text-sm text-default-500 hover:text-foreground"
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                >
                  <ChevronRight
                    className={`h-4 w-4 transition-transform ${showAdvanced ? "rotate-90" : ""}`}
                  />
                  高级设置
                  {!showAdvanced && (
                    <span className="hidden text-xs text-default-400 sm:inline">
                      （自定义 UUID/私钥、监听/分享地址、出站 IP
                      策略、中转、限速与 JSON）
                    </span>
                  )}
                </button>
                {showAdvanced && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <Select
                        label="协议"
                        selectedKeys={[form.protocol]}
                        onSelectionChange={(keys) =>
                          changeProtocol(String(Array.from(keys)[0] ?? "vless"))
                        }
                      >
                        {(kernelInfo?.protocols ?? [])
                          .filter((p) => isEdit || p.protocol !== "snell")
                          .map((p) => (
                            <SelectItem
                              key={p.protocol}
                              textValue={
                                PROTOCOL_LABELS[p.protocol] ?? p.protocol
                              }
                            >
                              {PROTOCOL_LABELS[p.protocol] ?? p.protocol}
                            </SelectItem>
                          ))}
                      </Select>
                      <Select
                        isDisabled={transports.length <= 1}
                        label="传输"
                        selectedKeys={[form.transportType]}
                        onSelectionChange={(keys) =>
                          changeTransport(String(Array.from(keys)[0] ?? "tcp"))
                        }
                      >
                        {transports.map((t) => (
                          <SelectItem
                            key={t.type}
                            textValue={TRANSPORT_LABELS[t.type] ?? t.type}
                          >
                            {TRANSPORT_LABELS[t.type] ?? t.type}
                          </SelectItem>
                        ))}
                      </Select>
                      <Select
                        isDisabled={securities.length <= 1}
                        label="安全"
                        selectedKeys={[form.securityType]}
                        onSelectionChange={(keys) =>
                          changeSecurity(String(Array.from(keys)[0] ?? "none"))
                        }
                      >
                        {securities.map((s) => (
                          <SelectItem
                            key={s}
                            textValue={SECURITY_LABELS[s] ?? s}
                          >
                            {SECURITY_LABELS[s] ?? s}
                          </SelectItem>
                        ))}
                      </Select>
                    </div>

                    {uuidProtocols.includes(form.protocol) && (
                      <Input
                        label="UUID"
                        placeholder="留空自动生成"
                        value={form.uuid}
                        variant="bordered"
                        onChange={(e) => set("uuid", e.target.value)}
                      />
                    )}
                    {vlessEncAllowed(form) && (
                      <div className="flex items-start gap-2">
                        <Switch
                          isSelected={form.vlessEnc}
                          size="sm"
                          onValueChange={(v) => set("vlessEnc", v)}
                        />
                        <div>
                          <p className="text-sm">
                            VLESS Encryption（抗量子加密）
                          </p>
                          <p className="text-xs text-default-500">
                            不用证书也能防探测，密钥自动生成。客户端需要 Xray
                            25.9+（v2rayN 等）或 Mihomo；sing-box、Surge
                            等客户端的订阅里会略过它
                          </p>
                        </div>
                      </div>
                    )}
                    {form.securityType === "reality" && (
                      <div className="space-y-3 rounded-lg border border-divider p-3">
                        <p className="text-xs font-medium text-default-600">
                          Reality 高级密钥参数（留空自动生成）
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <Input
                            label="私钥"
                            placeholder="留空自动生成"
                            value={form.realityPrivateKey}
                            variant="bordered"
                            onChange={(e) =>
                              set("realityPrivateKey", e.target.value)
                            }
                          />
                          <Input
                            label="shortId"
                            placeholder="留空自动生成，多个用逗号分隔"
                            value={form.realityShortIds}
                            variant="bordered"
                            onChange={(e) =>
                              set("realityShortIds", e.target.value)
                            }
                          />
                        </div>
                        {form.kernelType === "xray" && (
                          <Input
                            description="低于此版本的客户端会被拒绝。保持 1.0.0 即可兼容 Mihomo 等第三方客户端"
                            label="最低客户端版本"
                            placeholder="1.0.0"
                            value={form.realityMinClientVer}
                            variant="bordered"
                            onChange={(e) =>
                              set("realityMinClientVer", e.target.value)
                            }
                          />
                        )}
                      </div>
                    )}

                    <div className="space-y-3 border-t border-divider pt-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Input
                          description="默认 :: 监听所有地址；127.0.0.1 仅本机（配合隧道中转）"
                          label="监听地址"
                          value={form.listen}
                          variant="bordered"
                          onChange={(e) => set("listen", e.target.value)}
                        />
                        <div className="space-y-2">
                          <Select
                            disabledKeys={[
                              ...(shareV4 ? [] : ["ipv4"]),
                              ...(shareV6 ? [] : ["ipv6"]),
                            ]}
                            label="分享地址"
                            selectedKeys={[form.shareAddressMode]}
                            onSelectionChange={(keys) =>
                              set(
                                "shareAddressMode",
                                String(
                                  Array.from(keys)[0] ?? "auto",
                                ) as InboundForm["shareAddressMode"],
                              )
                            }
                          >
                            <SelectItem
                              key="auto"
                              textValue="自动（服务器默认地址）"
                            >
                              自动（服务器默认地址）
                            </SelectItem>
                            <SelectItem
                              key="ipv4"
                              textValue={`服务器 IPv4${shareV4 ? ` · ${shareV4}` : "（未设置）"}`}
                            >
                              服务器 IPv4
                              {shareV4 ? ` · ${shareV4}` : "（未设置）"}
                            </SelectItem>
                            <SelectItem
                              key="ipv6"
                              textValue={`服务器 IPv6${shareV6 ? ` · ${shareV6}` : "（未设置）"}`}
                            >
                              服务器 IPv6
                              {shareV6 ? ` · ${shareV6}` : "（未设置）"}
                            </SelectItem>
                            <SelectItem
                              key="custom"
                              textValue="自定义域名 / IP"
                            >
                              自定义域名 / IP
                            </SelectItem>
                          </Select>
                          {form.shareAddressMode === "custom" && (
                            <Input
                              aria-label="自定义分享地址"
                              placeholder="域名或 IP，不含端口"
                              value={form.shareHost}
                              variant="bordered"
                              onChange={(e) => set("shareHost", e.target.value)}
                            />
                          )}
                          <p className="text-xs text-default-500">
                            决定分享和订阅中的入口地址，与出站策略独立。IPv4 /
                            IPv6 随服务器设置更新；监听地址需支持对应类型。
                          </p>
                        </div>
                      </div>
                      <OutboundIPSelect
                        kernelType={form.kernelType}
                        value={form.outboundIpStrategy}
                        onChange={(value) => set("outboundIpStrategy", value)}
                      />
                      <div className="space-y-3 rounded-lg border border-divider p-3">
                        <p className="text-sm font-medium">中转相关</p>
                        <div className="flex items-start gap-2">
                          <Switch
                            isDisabled={form.acceptProxyProtocol}
                            isSelected={
                              form.relayOnly || form.acceptProxyProtocol
                            }
                            size="sm"
                            onValueChange={(v) => set("relayOnly", v)}
                          />
                          <div>
                            <p className="text-sm">仅通过中转提供</p>
                            <p className="text-xs text-default-500">
                              订阅和分享中不再给出这个节点的直连地址
                            </p>
                          </div>
                        </div>
                        <div className="flex items-start gap-2">
                          <Switch
                            isDisabled={
                              form.kernelType !== "xray" &&
                              !form.acceptProxyProtocol
                            }
                            isSelected={form.acceptProxyProtocol}
                            size="sm"
                            onValueChange={(v) => set("acceptProxyProtocol", v)}
                          />
                          <div>
                            <p className="text-sm">
                              获取真实客户端 IP（PROXY protocol）
                            </p>
                            <p className="text-xs text-default-500">
                              {form.kernelType === "xray"
                                ? "中转转发会附带客户端地址，节点的内核日志可见真实 IP。开启后直连将无法使用，自动变为仅中转"
                                : "目前只有 Xray 内核支持"}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-start gap-2">
                          <Switch
                            isDisabled={
                              !!selectedNode?.nftError && !form.relayWhitelist
                            }
                            isSelected={form.relayWhitelist}
                            size="sm"
                            onValueChange={(v) => set("relayWhitelist", v)}
                          />
                          <div>
                            <p className="text-sm">
                              仅允许中转机访问（防火墙白名单）
                            </p>
                            <p className="text-xs text-default-500">
                              只放行已对接中转的入口服务器 IP
                              和本机，其他来源访问该端口一律丢弃；需要服务器安装
                              nftables
                            </p>
                            {selectedNode?.nftError ? (
                              <p className="text-xs text-danger mt-0.5">
                                该服务器无法使用：{selectedNode.nftError}
                                {form.relayWhitelist ? "。请关闭后再保存" : ""}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        {form.relayWhitelist && (
                          <Input
                            description="中转机出口 IP 与服务器地址不同时，在此补充；支持 IP 和网段，逗号分隔"
                            label="额外放行"
                            placeholder="203.0.113.9, 10.0.0.0/8"
                            value={form.whitelistExtra}
                            variant="bordered"
                            onChange={(e) =>
                              set("whitelistExtra", e.target.value)
                            }
                          />
                        )}
                      </div>
                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-3">
                          <Input
                            endContent={
                              <span className="text-xs text-default-400">
                                Mbps
                              </span>
                            }
                            inputMode="numeric"
                            label="下载限速"
                            placeholder="不限"
                            value={form.rateDownMbps}
                            variant="bordered"
                            onChange={(e) =>
                              set(
                                "rateDownMbps",
                                e.target.value.replace(/[^\d]/g, ""),
                              )
                            }
                          />
                          <Input
                            endContent={
                              <span className="text-xs text-default-400">
                                Mbps
                              </span>
                            }
                            inputMode="numeric"
                            label="上传限速"
                            placeholder="不限"
                            value={form.rateUpMbps}
                            variant="bordered"
                            onChange={(e) =>
                              set(
                                "rateUpMbps",
                                e.target.value.replace(/[^\d]/g, ""),
                              )
                            }
                          />
                        </div>
                        <p className="text-xs text-default-500">
                          这个节点所有设备共用的总带宽，留空不限。在服务器上按端口限流，任何协议、经中转的连接都有效；需要服务器安装
                          nftables，agent 3.9.4 及以上
                        </p>
                        {selectedNode?.nftError &&
                        (form.rateUpMbps || form.rateDownMbps) ? (
                          <p className="text-xs text-danger">
                            该服务器无法使用：{selectedNode.nftError}
                          </p>
                        ) : null}
                      </div>
                      <Input
                        label="备注"
                        value={form.remark}
                        variant="bordered"
                        onChange={(e) => set("remark", e.target.value)}
                      />
                      <Textarea
                        description="内核原生字段，深度合并到该入站配置中（例如 sniffing、sockopt）"
                        label="高级配置 (JSON)"
                        minRows={3}
                        placeholder='{"streamSettings":{"sockopt":{"tcpFastOpen":true}}}'
                        value={form.extra}
                        variant="bordered"
                        onChange={(e) => set("extra", e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={onClose}>
                取消
              </Button>
              <Button
                color="primary"
                isDisabled={portCheck.level === "error"}
                isLoading={saving}
                onPress={submit}
              >
                {saving && form.securityType === "tls" && certMode === "gateway"
                  ? "签发正规证书并下发中..."
                  : isEdit
                    ? "保存并下发"
                    : "创建并下发"}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

function ipToSubnet(ip: string, mask: 26 | 24 | 22 = 24): string {
  const parts = ip.trim().split(".");

  if (parts.length !== 4) return "";
  const octets = parts.map((p) => Number(p));

  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return "";
  if (mask === 26) {
    return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3] & 192}/26`;
  }
  if (mask === 22) {
    return `${octets[0]}.${octets[1]}.${octets[2] & 252}.0/22`;
  }

  return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
}

function isLegacyScannerAgent(version: string): boolean {
  const m = (version || "").match(/(\d+)\.(\d+)\.(\d+)/);

  if (!m) return false;
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];

  return maj === 0 && min === 1 && pat < 5;
}

function isQualifiedNeighborRow(r: NeighborScanResult): boolean {
  if ((r.alpn || "").toLowerCase() !== "h2") return false;
  const st = r.siteType || "";

  if (
    st.includes("无法直连") ||
    st.includes("超时") ||
    st.includes("HTTP 状态") ||
    st.includes("鉴权")
  ) {
    return false;
  }

  return true;
}

function RealityNeighborModalTrigger({
  nodeId,
  nodeName,
  nodeIp,
  agentVersion,
  onPick,
}: {
  nodeId: number;
  nodeName: string;
  nodeIp: string;
  agentVersion?: string;
  onPick: (domain: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [targetInput, setTargetInput] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scannedSubnet, setScannedSubnet] = useState("");
  const [scannedCount, setScannedCount] = useState(0);
  const [results, setResults] = useState<NeighborScanResult[]>([]);

  const default26 = useMemo(() => ipToSubnet(nodeIp, 26), [nodeIp]);
  const default24 = useMemo(() => ipToSubnet(nodeIp, 24), [nodeIp]);
  const default22 = useMemo(() => ipToSubnet(nodeIp, 22), [nodeIp]);

  // Reset scan state whenever the target server changes so results never bleed across nodes.
  useEffect(() => {
    setTargetInput("");
    setScannedSubnet("");
    setScannedCount(0);
    setResults([]);
  }, [nodeId, nodeIp]);
  const legacyAgent = isLegacyScannerAgent(agentVersion || "");
  const activeMask = useMemo<26 | 24 | 22 | null>(() => {
    const val = targetInput.trim();

    if (val === default26 || val.endsWith("/26")) return 26;
    if (val === default24 || val.endsWith("/24")) return 24;
    if (val === default22 || val.endsWith("/22")) return 22;

    return null;
  }, [targetInput, default26, default24, default22]);

  const runScan = async (overrideTarget?: string) => {
    if (!nodeId) {
      toast.error("请先选择服务器");

      return;
    }
    const raw =
      (overrideTarget ?? targetInput).trim() || default26 || default24;
    const targets = raw
      ? raw
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const maxHosts = raw.endsWith("/22")
      ? 1024
      : raw.endsWith("/26")
        ? 62
        : 254;

    setScanning(true);
    try {
      const res = await scanRealityNeighbors({
        nodeId,
        targets,
        topN: 30,
        maxHosts,
      });

      if (res.code === 0 && res.data) {
        const list = (res.data.neighbors || []).filter(isQualifiedNeighborRow);

        setScannedSubnet(res.data.subnet || raw);
        setScannedCount(res.data.scanned || 0);
        setResults(list);
        if (list.length === 0) {
          toast(
            "该范围未探测到可正常访问的 TLS 1.3 + H2 真实站点，可点「/24」扩大范围，或直接输入单域名体检",
          );
        } else {
          toast.success(
            `已筛选 ${list.length} 个可正常访问的 TLS 1.3 + H2 真实站点，点击即可选用`,
          );
        }
      } else {
        toast.error(res.msg || "探测失败");
      }
    } finally {
      setScanning(false);
    }
  };

  const openAndScan = () => {
    if (!nodeId) {
      toast.error("请先选择服务器");

      return;
    }
    const initTarget = targetInput.trim() || default26 || default24;

    setTargetInput(initTarget);
    setOpen(true);
    if (results.length === 0) {
      void runScan(initTarget);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-primary/40 bg-primary/5 px-3 py-2">
        <div className="text-xs text-default-600">
          <span className="font-medium text-foreground">
            目标服务器：{nodeName || "未选择"}
            {nodeIp ? ` (${nodeIp})` : ""}
          </span>
          {(default26 || default24) && (
            <span className="ml-2 font-mono text-[11px] text-default-500">
              默认极近邻 {default26 || default24}
            </span>
          )}
        </div>
        <Button
          color="primary"
          isDisabled={!nodeId}
          size="sm"
          startContent={<Radar className="h-3.5 w-3.5" />}
          variant="flat"
          onPress={openAndScan}
        >
          探测同网段邻居 / 单域名体检
        </Button>
      </div>

      <Modal
        isOpen={open}
        scrollBehavior="inside"
        size="5xl"
        onOpenChange={setOpen}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader>
                <div>
                  <h3 className="text-base font-semibold">
                    温和探测同网段真实 TLS 1.3 + H2 邻居 —{" "}
                    {nodeName || `服务器 #${nodeId}`}
                  </h3>
                  <p className="mt-0.5 text-xs font-normal text-default-500">
                    低并发温和探测（默认 25 并发防风控）：① 仅探测 443 证书 → ②
                    校验 DNS 落在本网段 → ③ TLS 1.3 + X25519 + H2 → ④
                    剔除超时与错误页；也可直接输入任意域名做 0 风险单站体检
                  </p>
                </div>
              </ModalHeader>
              <ModalBody className="space-y-3">
                <div className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning-800 dark:text-warning-300">
                  ⚠️ <strong>风控提醒：</strong>Hetzner / OVH / Netcup / AWS /
                  GCP 等严管大厂禁止大范围扫段！大厂机建议优先使用「±32 近邻（仅
                  62 IP）」或直接输入单个域名体检（0 风险），或切换「①
                  自己建伪装域名 / ③ 手动填域名」。
                </div>
                {legacyAgent && (
                  <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-800 dark:text-warning-300">
                    ⚠️ 当前服务器 Agent 版本为{" "}
                    <strong className="font-mono">{agentVersion}</strong>
                    （建议前往「服务器 → 列表 → 更多 → 升级
                    Agent」更新至最新版以启用温和低速探测与严格过滤）。
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[210px] flex-1">
                    <Input
                      label="网段或单个域名（输 yahoo.com 可做 0 风险单站体检）"
                      placeholder={
                        default26 || default24 || "例如：yahoo.com 或 /24 网段"
                      }
                      size="sm"
                      value={targetInput}
                      variant="bordered"
                      onChange={(e) => setTargetInput(e.target.value)}
                    />
                  </div>
                  {(
                    [
                      {
                        mask: 26 as const,
                        cidr: default26,
                        label: "±32 近邻",
                        ips: "62 IP · 推荐",
                      },
                      {
                        mask: 24 as const,
                        cidr: default24,
                        label: "/24",
                        ips: "254 IP",
                      },
                      {
                        mask: 22 as const,
                        cidr: default22,
                        label: "/22",
                        ips: "1022 IP · 慎用",
                      },
                    ] as const
                  ).map(
                    (opt) =>
                      opt.cidr && (
                        <Button
                          key={opt.mask}
                          className={
                            activeMask === opt.mask
                              ? "border border-primary bg-primary/15 font-semibold text-primary shadow-xs"
                              : ""
                          }
                          color={
                            activeMask === opt.mask ? "primary" : "default"
                          }
                          size="sm"
                          variant={
                            activeMask === opt.mask ? "flat" : "bordered"
                          }
                          onPress={() => {
                            setTargetInput(opt.cidr);
                            void runScan(opt.cidr);
                          }}
                        >
                          <span>{opt.label}</span>
                          <span className="ml-1 text-[10px] opacity-80">
                            ({opt.ips})
                          </span>
                        </Button>
                      ),
                  )}
                  <Button
                    color="primary"
                    isLoading={scanning}
                    size="sm"
                    startContent={<Radar className="h-3.5 w-3.5" />}
                    onPress={() => void runScan()}
                  >
                    {scanning ? "探测中..." : "开始探测"}
                  </Button>
                </div>

                {scannedSubnet && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-default-500">
                    <span>
                      本次网段：
                      <strong className="font-mono text-foreground">
                        {scannedSubnet}
                      </strong>
                      {" · "}已探测 {scannedCount} 个 IP{" · "}
                      通过严苛校验（本网段 DNS + TLS 1.3 + H2 + 2xx 正常站）{" "}
                      <strong className="text-success">
                        {results.length}
                      </strong>{" "}
                      个
                    </span>
                  </div>
                )}

                {scanning ? (
                  <div className="py-10 text-center text-xs text-default-500">
                    正在由 {nodeName || "目标服务器"} 执行 4 步校验（证书抓包 →
                    严格网段 DNS 反查 → SNI TLS 1.3 + H2 握手 →
                    正常网站可达性检测），请稍候...
                  </div>
                ) : results.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-divider py-8 text-center text-xs text-default-500">
                    当前网段暂未发现可正常访问的 TLS 1.3 + H2 真实建站邻居（纯
                    VPS /24 网段较常见）。
                    <br />
                    建议点击上方「/22 (1022 IP)」或「/21 (2046
                    IP)」扩大同机房搜索范围，或使用「① 自己建伪装域名」/「③
                    手动填域名」。
                  </div>
                ) : (
                  <div className="max-h-96 overflow-y-auto rounded-xl border border-divider">
                    <table className="w-full table-fixed text-left text-xs">
                      <thead className="sticky top-0 border-b border-divider bg-surface-header text-[11px] font-semibold text-default-600">
                        <tr>
                          <th className="w-[30%] px-3 py-2">真实邻居域名</th>
                          <th className="w-[26%] px-3 py-2">网站类型</th>
                          <th className="w-[17%] px-3 py-2">归属 IP</th>
                          <th className="w-[9%] px-3 py-2">ALPN</th>
                          <th className="w-[9%] px-3 py-2">延迟</th>
                          <th className="w-[9%] px-3 py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-divider">
                        {results.map((r) => (
                          <tr
                            key={`${r.ip}-${r.domain}`}
                            className="hover:bg-surface-subtle"
                          >
                            <td
                              className="truncate px-3 py-2 font-mono font-medium text-foreground"
                              title={r.domain}
                            >
                              {r.domain}
                            </td>
                            <td
                              className="truncate px-3 py-2 text-default-600"
                              title={r.siteType || r.issuer || "-"}
                            >
                              {r.siteType || r.issuer || "-"}
                            </td>
                            <td className="truncate px-3 py-2 font-mono text-[11px] text-default-500">
                              {r.ip}
                            </td>
                            <td className="px-3 py-2">
                              <span className="rounded bg-success/15 px-1.5 py-0.5 font-mono text-[10px] text-success-700 dark:text-success">
                                {r.alpn}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono text-success">
                              {r.latencyMs}ms
                            </td>
                            <td className="px-3 py-2 text-right">
                              <Button
                                color="primary"
                                size="sm"
                                variant="flat"
                                onPress={() => {
                                  onPick(r.domain);
                                  toast.success(`已选用邻居域名: ${r.domain}`);
                                  onClose();
                                }}
                              >
                                选用
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  关闭
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </>
  );
}

function Port443AndCaddyCertBox({
  form,
  isUdpProto,
  onToggle443,
}: {
  form: InboundForm;
  isUdpProto: boolean;
  onToggle443: (enabled: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">
          {isUdpProto
            ? "UDP:443 零冲突复用"
            : "TCP:443 网关复用（Nginx SNI 分流）"}
        </p>
        <p className="mt-0.5 text-[11px] text-default-500">
          {isUdpProto
            ? "Nginx 仅占 TCP:443，Hysteria2 / TUIC 直听公网 UDP:443，与 Reality 及网站共用同一域名和证书。"
            : "开启后内核仅监听 127.0.0.1 内部随机端口，由 443 网关 Nginx 按 SNI 无损分流，外网只需放行 443 端口。"}
        </p>
      </div>
      <Switch
        isSelected={
          isUdpProto ? form.reuse443 && form.port === "443" : form.reuse443
        }
        size="sm"
        onValueChange={onToggle443}
      >
        <span className="text-xs font-medium">
          {isUdpProto ? "复用 UDP:443" : "复用 TCP:443"}
        </span>
      </Switch>
    </div>
  );
}
