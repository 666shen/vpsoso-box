import type { InboundApiItem, InboundShareEntry } from "@/api/types";

import axios from "axios";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Copy, QrCode, ShieldCheck } from "lucide-react";

import { copyWithToast } from "@/utils/clipboard";
import { getInboundShare } from "@/api";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

const modalBase = "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden";

export async function copyText(text: string, label = "已复制") {
  await copyWithToast(text, label);
}

/** The panel origin the browser talks to, so links work behind a proxy. */
export function panelOrigin(): string {
  const base = axios.defaults.baseURL || "";

  try {
    return new URL(base, window.location.origin).origin;
  } catch {
    return window.location.origin;
  }
}

export function QrImage({ text, size = 220 }: { text: string; size?: number }) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    let alive = true;

    QRCode.toDataURL(text, {
      margin: 1,
      width: size,
      errorCorrectionLevel: "M",
    })
      .then((url) => alive && setSrc(url))
      .catch(() => alive && setSrc(""));

    return () => {
      alive = false;
    };
  }, [text, size]);

  if (!src) {
    return (
      <div
        className="flex items-center justify-center text-xs text-default-500 bg-default-100 rounded-xl"
        style={{ width: size, height: size }}
      >
        内容过长，无法生成二维码
      </div>
    );
  }

  return (
    <img
      alt="二维码"
      className="rounded-xl bg-white p-2"
      height={size}
      src={src}
      width={size}
    />
  );
}

function naiveToShadowrocketHttp2(uri: string): string | null {
  if (!uri.startsWith("naive+https://")) return null;
  try {
    const u = new URL(uri.replace(/^naive\+/, ""));
    const user = decodeURIComponent(u.username);
    const pass = decodeURIComponent(u.password);
    const host = u.hostname;
    const port = u.port || "443";
    const sni = u.searchParams.get("sni") || host;
    const remark = u.hash ? u.hash.slice(1) : "";
    const raw = `${user}:${pass}@${host}:${port}`;
    const b64 = btoa(unescape(encodeURIComponent(raw)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    return `http2://${b64}?peer=${encodeURIComponent(sni)}&padding=1${remark ? `#${remark}` : ""}`;
  } catch {
    return null;
  }
}

function ShareEntryCard({ entry }: { entry: InboundShareEntry }) {
  const [showQr, setShowQr] = useState(false);
  // Snell has no common link format; its Surge line is all there is.
  const surgeOnly = !entry.uri;
  // WireGuard apps import a config file or scan it as a QR code.
  const [asConf, setAsConf] = useState(Boolean(entry.conf));
  const srNaiveUri = naiveToShadowrocketHttp2(entry.uri || "");
  const [naiveFormat, setNaiveFormat] = useState<"sr" | "generic">("sr");
  const text =
    (asConf && entry.conf) ||
    (srNaiveUri && naiveFormat === "sr" ? srNaiveUri : entry.uri) ||
    entry.surge;

  return (
    <div className="rounded-lg border border-divider p-4 space-y-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <Chip
            color={entry.kind === "relay" ? "secondary" : "primary"}
            size="sm"
            variant="flat"
          >
            {entry.kind === "relay" ? "中转" : "直连"}
          </Chip>
          <span className="font-medium truncate">{entry.name}</span>
        </div>
        <p className="text-xs text-default-500 font-mono mt-1 break-all">
          {entry.host}:{entry.port}
        </p>
      </div>

      {entry.conf && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-default-100 p-1 text-sm">
          {[
            [true, "配置文件"],
            [false, "分享链接"],
          ].map(([conf, label]) => (
            <button
              key={String(conf)}
              className={`rounded-lg py-1 ${asConf === conf ? "bg-background font-medium shadow-sm" : "text-default-500"}`}
              type="button"
              onClick={() => setAsConf(Boolean(conf))}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {srNaiveUri && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-default-100 p-1 text-xs">
          {(
            [
              ["sr", "小火箭专用 (http2://)"],
              ["generic", "通用 (NekoBox / sing-box)"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              className={`rounded-lg py-1.5 transition ${naiveFormat === mode ? "bg-background font-medium text-foreground shadow-sm" : "text-default-500 hover:text-foreground"}`}
              type="button"
              onClick={() => setNaiveFormat(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <pre className="text-xs font-mono whitespace-pre-wrap break-all rounded-xl bg-default-100 p-3 max-h-32 overflow-y-auto select-all">
        {text}
      </pre>

      <div className="flex gap-2">
        <Button
          className="flex-1"
          color="primary"
          startContent={<Copy className="w-4 h-4" />}
          onPress={() =>
            copyText(
              text,
              asConf
                ? "WireGuard 配置已复制"
                : surgeOnly
                  ? "Surge 配置行已复制"
                  : srNaiveUri && naiveFormat === "sr"
                    ? "小火箭 HTTP2 链接已复制"
                    : "链接已复制",
            )
          }
        >
          {asConf ? "复制配置" : surgeOnly ? "复制 Surge 配置" : "复制链接"}
        </Button>
        {!surgeOnly && (
          <Button
            isIconOnly
            aria-label="二维码"
            variant={showQr ? "solid" : "flat"}
            onPress={() => setShowQr((v) => !v)}
          >
            <QrCode className="w-4 h-4" />
          </Button>
        )}
      </div>

      {srNaiveUri && (
        <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] leading-relaxed text-default-600 space-y-1">
          <p className="font-semibold text-foreground">
            💡 NaïveProxy 各平台推荐客户端
          </p>
          <p>
            • <strong>iOS / macOS (M 芯片)</strong>：
            <strong>Shadowrocket (小火箭)</strong>{" "}
            直接扫码或复制上方「小火箭专用 http2://」导入；
          </p>
          <p>
            • <strong>Windows / macOS / Android</strong>：使用{" "}
            <strong>NekoBox / NekoRay</strong>（复制上方「通用」链接）、或{" "}
            <strong>Karing / Hiddify / sing-box 官方客户端</strong>
            （在左侧「订阅」复制 sing-box 订阅）；
          </p>
          <p className="text-warning-700 dark:text-warning-400">
            • <strong>注意</strong>：<strong>v2rayN</strong> 不支持直接导入
            sing-box 订阅和 <code>naive+https://</code> 链接（通用订阅会自动跳过
            NaïveProxy 与 HTTP 节点）。若主力使用 v2rayN，推荐用{" "}
            <strong>VLESS+Reality / Hysteria2 / AnyTLS</strong>。
          </p>
        </div>
      )}

      {surgeOnly && (
        <p className="text-xs text-default-500">
          Snell 没有通用分享链接，粘贴到 Surge 配置的 [Proxy] 段，或使用 Surge
          订阅。
        </p>
      )}
      {asConf && (
        <p className="text-xs text-default-500">
          WireGuard 官方 App 扫码或导入配置即可；v2rayN、Clash
          等用分享链接或订阅
        </p>
      )}
      {showQr && (
        <div className="flex justify-center">
          <QrImage text={text} />
        </div>
      )}
    </div>
  );
}

export function ShareModal({
  item,
  onClose,
}: {
  item: InboundApiItem | null;
  onClose: () => void;
}) {
  const [entries, setEntries] = useState<InboundShareEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!item) return;
    setEntries([]);
    setLoading(true);
    getInboundShare(item.id)
      .then((res) => {
        if (res.code === 0) {
          setEntries(res.data || []);
        } else {
          toast.error(res.msg || "获取分享链接失败");
        }
      })
      .finally(() => setLoading(false));
  }, [item]);

  return (
    <Modal
      classNames={{ base: modalBase }}
      isOpen={Boolean(item)}
      placement="center"
      scrollBehavior="inside"
      size="lg"
      onOpenChange={(open) => !open && onClose()}
    >
      <ModalContent>
        {() => (
          <>
            <ModalHeader closable className="flex flex-col gap-1">
              <h2 className="text-lg font-bold">分享 · {item?.name}</h2>
              <p className="text-small text-default-500">
                {item?.protocol === "naive"
                  ? "复制链接或扫码导入 Shadowrocket（小火箭）、NekoBox / NekoRay 等支持 NaïveProxy 的客户端"
                  : "复制链接或扫码导入 v2rayN、Shadowrocket、NekoBox 等客户端；Surge 请使用订阅"}
              </p>
            </ModalHeader>
            <ModalBody>
              {loading && <p className="text-sm text-default-500">加载中...</p>}
              {!loading && entries.length === 0 && (
                <p className="text-sm text-default-500">
                  没有可分享的地址：入站仅监听本机或设置了仅中转，但还没有对接中转。
                </p>
              )}
              <div className="space-y-3">
                {entries.map((e) => (
                  <ShareEntryCard
                    key={`${e.kind}-${e.host}-${e.port}`}
                    entry={e}
                  />
                ))}
              </div>
              {item?.security?.type === "reality" && (
                <div className="mt-1 flex items-start gap-2.5 rounded-xl border border-sky-500/20 bg-sky-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-default-600">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
                  <div>
                    <span className="font-semibold text-foreground">
                      小火箭（Shadowrocket）连接小贴士：
                    </span>
                    若该服务器使用 Xray{" "}
                    <code className="rounded bg-default-100 px-1 py-0.5 font-mono text-[11px] text-foreground">
                      v26.9.8+
                    </code>
                    ，请将小火箭升级至{" "}
                    <code className="rounded bg-default-100 px-1 py-0.5 font-mono text-[11px] text-foreground">
                      v2.2.94+
                    </code>
                    ，并在{" "}
                    <span className="font-medium text-foreground">
                      设置 → TLS
                    </span>{" "}
                    开启{" "}
                    <span className="font-semibold text-sky-700 dark:text-sky-300">
                      「强制使用指纹」
                    </span>{" "}
                    并选择{" "}
                    <code className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                      Chrome155
                    </code>
                    （设一次永久生效）。
                  </div>
                </div>
              )}
            </ModalBody>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
