import toast from "react-hot-toast";
import { Copy, RefreshCw, ShieldCheck } from "lucide-react";

import { Field, SubHeading } from "@/pages/config/section";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Input } from "@/shadcn-bridge/heroui/input";

interface AdminEntryCardProps {
  configs: Record<string, string>;
  originalConfigs: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

function generateEntrySlug(): string {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "box-";

  for (let i = 0; i < 8; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }

  return out;
}

export function AdminEntryCard({
  configs,
  originalConfigs,
  onChange,
}: AdminEntryCardProps) {
  const raw = (configs.admin_entry_path ?? "").trim().replace(/^\/+|\/+$/g, "");
  const changed =
    (configs.admin_entry_path ?? "") !==
    (originalConfigs.admin_entry_path ?? "");
  const fullUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/${raw}`
      : `/${raw}`;

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      toast.success("安全入口地址已复制，请妥善保存！");
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3.5">
      <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <ShieldCheck className="h-4 w-4 text-primary" />
        <span>后台安全入口路径（防公网扫描 + 主域名直开探针页）</span>
      </div>
      <p className="text-xs leading-relaxed text-default-600">
        设置自定义入口（如{" "}
        <code className="rounded bg-default-100 px-1 py-0.5">box-8a9k2m</code>
        ）并保存后：访客直接访问主域名{" "}
        <code className="rounded bg-default-100 px-1 py-0.5">/</code>{" "}
        将自动跳转到精美的公开探针页{" "}
        <code className="rounded bg-default-100 px-1 py-0.5">/status/</code>
        ，不再暴露后台登录页与登录接口；管理员需通过专属入口地址登录。留空表示关闭。
      </p>

      <Field
        help="3–48 位字母、数字、短横线或下划线；留空恢复根路径 / 直接登录"
        label="安全入口路径"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[200px] flex-1">
            <Input
              aria-label="安全入口路径"
              classNames={{
                input: "font-mono text-sm",
                inputWrapper: changed
                  ? "border-warning-300 data-[hover=true]:border-warning-400"
                  : "",
              }}
              placeholder="例如 box-8a9k2m（留空关闭）"
              size="sm"
              startContent={
                <span className="font-mono text-xs text-default-400">/</span>
              }
              value={configs.admin_entry_path ?? ""}
              variant="bordered"
              onChange={(e) =>
                onChange(
                  "admin_entry_path",
                  e.target.value.replace(/[^a-zA-Z0-9_-]/g, ""),
                )
              }
            />
          </div>
          <Button
            size="sm"
            startContent={<RefreshCw className="h-3.5 w-3.5" />}
            variant="flat"
            onPress={() => onChange("admin_entry_path", generateEntrySlug())}
          >
            随机生成
          </Button>
          {raw && (
            <Button
              color="primary"
              size="sm"
              startContent={<Copy className="h-3.5 w-3.5" />}
              variant="flat"
              onPress={() => void copyUrl()}
            >
              复制登录链接
            </Button>
          )}
        </div>
      </Field>

      {raw && (
        <div className="rounded-lg border border-divider bg-content1 px-3 py-2 text-xs">
          <div className="text-default-500">保存后的管理员专属登录地址：</div>
          <div className="mt-0.5 break-all font-mono font-medium text-primary">
            {fullUrl}
          </div>
        </div>
      )}

      <SubHeading>防锁死逃生命令</SubHeading>
      <p className="text-[11px] text-default-500">
        若不慎忘记安全入口路径，在主控机 SSH 执行：
        <code className="ml-1 rounded bg-default-100 px-1.5 py-0.5 font-mono text-foreground">
          docker compose exec backend /app/paneld reset-admin-entry
        </code>
      </p>
    </div>
  );
}
