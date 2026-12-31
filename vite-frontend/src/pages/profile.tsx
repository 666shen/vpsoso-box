import React, { useState, useEffect } from "react";
import { toast } from "react-hot-toast";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  CheckCircle2,
  ChevronRight,
  Fingerprint,
  GitBranch,
  Github,
  KeyRound,
  LogOut,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/shadcn-bridge/heroui/button";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  useDisclosure,
} from "@/shadcn-bridge/heroui/modal";
import { Input } from "@/shadcn-bridge/heroui/input";
import { isWebViewFunc } from "@/utils/panel";
import { siteConfig } from "@/config/site";
import { VersionFooter } from "@/components/version-footer";
import {
  getGithubInfo,
  getPasskeyStatus,
  listPasskeys,
  updatePassword,
  type GithubInfo,
  type PasskeyItem,
} from "@/api";
import { safeLogout } from "@/utils/logout";
import { getSessionName } from "@/utils/session";
import { PasskeyModal } from "@/components/passkey-manager";
import { GithubBindingModal } from "@/components/github-binding";
import { PageHeader } from "@/components/page-kit";
import { useH5Mode } from "@/hooks/useH5Mode";

interface PasswordForm {
  newUsername: string;
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

interface SecurityItem {
  key: string;
  label: string;
  description: string;
  /** The current state, e.g. "已绑定 kure29". */
  status: string;
  /** Whether the status is a good one (bound, set up). */
  active?: boolean;
  icon: LucideIcon;
  onPress: () => void;
}

interface RowItem {
  key: string;
  label: string;
  description?: string;
  status?: string;
  active?: boolean;
  icon: LucideIcon;
  onPress: () => void;
}

/**
 * A titled group of rows split by hairlines, as on the other pages; on a
 * phone a white rounded group with an icon tile per row (iOS settings).
 */
function RowGroup({
  title,
  items,
  tiles,
}: {
  title?: string;
  items: RowItem[];
  tiles?: boolean;
}) {
  return (
    <section>
      {title && (
        <h2 className="list-group-title border-b border-divider px-1 pb-1.5 text-xs font-medium text-default-500">
          {title}
        </h2>
      )}
      <div className="phone-card divide-y divide-divider border-b border-divider">
        {items.map((item) => (
          <button
            key={item.key}
            className={`list-row flex w-full items-center gap-3 px-1 text-left transition-colors hover:bg-default-50 ${tiles ? "py-2.5" : "py-3"}`}
            type="button"
            onClick={item.onPress}
          >
            {tiles ? (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-default-100 dark:bg-default-200">
                <item.icon className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </span>
            ) : (
              <item.icon
                className="h-4 w-4 shrink-0 text-default-500"
                strokeWidth={1.75}
              />
            )}
            <span className="min-w-0 flex-1">
              <span
                className={`block truncate ${tiles ? "text-[15px]" : "text-sm"}`}
              >
                {item.label}
              </span>
              {item.description && (
                <span
                  className={`truncate text-default-400 ${tiles ? "block text-[13px]" : "hidden text-xs sm:block"}`}
                >
                  {item.description}
                </span>
              )}
            </span>
            {item.status && (
              <span
                className={`max-w-[45%] truncate text-xs ${item.active ? "text-default-600" : "text-default-400"}`}
              >
                {item.status}
              </span>
            )}
            <ChevronRight className="h-4 w-4 shrink-0 text-default-300" />
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * The login rows (passkey, GitHub) only show once their status loads, so
 * the page jumped as they popped in. The last status is remembered per
 * user in this browser and shown at once, then refreshed.
 */
interface LoginCache {
  passkeyEnabled: boolean;
  passkeyCount: number;
  github: GithubInfo | null;
}

const loginCacheKey = () => `flyx_login_rows_${getSessionName() || ""}`;

function readLoginCache(): LoginCache {
  try {
    const raw = JSON.parse(localStorage.getItem(loginCacheKey()) || "null");

    if (raw && typeof raw === "object") return raw as LoginCache;
  } catch {
    // ignore: the rows just load as before
  }

  return { passkeyEnabled: false, passkeyCount: 0, github: null };
}

function writeLoginCache(patch: Partial<LoginCache>) {
  try {
    localStorage.setItem(
      loginCacheKey(),
      JSON.stringify({ ...readLoginCache(), ...patch }),
    );
  } catch {
    // ignore
  }
}

export default function ProfilePage() {
  const navigate = useNavigate();
  const isH5 = useH5Mode();
  const { isOpen, onOpen, onOpenChange } = useDisclosure();
  const [username, setUsername] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordForm, setPasswordForm] = useState<PasswordForm>({
    newUsername: "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });

  const [cached] = useState(readLoginCache);
  const [passkeyEnabled, setPasskeyEnabled] = useState(cached.passkeyEnabled);
  const [passkeys, setPasskeys] = useState<PasskeyItem[] | null>(null);
  const passkeyCount = passkeys?.length ?? cached.passkeyCount;
  const [github, setGithub] = useState<GithubInfo | null>(cached.github);
  const [openLogin, setOpenLogin] = useState<"passkey" | "github" | null>(null);
  // The app's WebView can't do passkeys or come back from GitHub.
  const webView = isWebViewFunc();

  const loadPasskeys = () =>
    listPasskeys()
      .then((res) => {
        if (res.code === 0) {
          setPasskeys(res.data || []);
          writeLoginCache({ passkeyCount: (res.data || []).length });
        }
      })
      .catch(() => setPasskeys([]));
  const loadGithub = () =>
    getGithubInfo()
      .then((res) => {
        if (res.code === 0) {
          setGithub(res.data);
          writeLoginCache({ github: res.data });
        }
      })
      .catch(() => setGithub(null));

  useEffect(() => {
    // 获取用户信息
    setUsername(getSessionName() || "Admin");
    void loadGithub();
    if (
      window.isSecureContext &&
      typeof window.PublicKeyCredential !== "undefined"
    ) {
      getPasskeyStatus()
        .then((res) => {
          if (res.code !== 0) return;
          setPasskeyEnabled(res.data.enabled);
          writeLoginCache({ passkeyEnabled: res.data.enabled });
          if (res.data.enabled) void loadPasskeys();
        })
        .catch(() => setPasskeyEnabled(false));
    }
  }, []);

  const go = (path: string) => () => navigate(path);

  // On phones the sidebar is gone; these are its admin pages.
  const shortcuts: RowItem[] = [
    {
      key: "/gateway",
      label: "服务器配置",
      description: "内核管理、443 网关、伪装站点与 TCP 调优",
      icon: SlidersHorizontal,
      onPress: go("/gateway"),
    },
    {
      key: "/chain",
      label: "链式代理",
      description: "入站→路由规则→出站链式编排",
      icon: GitBranch,
      onPress: go("/chain"),
    },
    {
      key: "/probe",
      label: "公开探针页",
      description: "免登录实时探针开关、主题与公开链接",
      icon: Activity,
      onPress: go("/probe"),
    },
    {
      key: "/config",
      label: "网站配置",
      description: "站点、登录与备份",
      icon: Settings,
      onPress: go("/config"),
    },
  ];

  // 退出登录
  const handleLogout = () => {
    safeLogout();
  };

  // 密码表单验证
  const validatePasswordForm = (): boolean => {
    if (!passwordForm.newUsername.trim()) {
      toast.error("请输入新用户名");

      return false;
    }
    if (passwordForm.newUsername.length < 3) {
      toast.error("用户名长度至少3位");

      return false;
    }
    if (!passwordForm.currentPassword) {
      toast.error("请输入当前密码");

      return false;
    }
    if (!passwordForm.newPassword) {
      toast.error("请输入新密码");

      return false;
    }
    if (passwordForm.newPassword.length < 6) {
      toast.error("新密码长度不能少于6位");

      return false;
    }
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      toast.error("两次输入密码不一致");

      return false;
    }

    return true;
  };

  // 提交密码修改
  const handlePasswordSubmit = async () => {
    if (!validatePasswordForm()) return;

    setPasswordLoading(true);
    try {
      const response = await updatePassword(passwordForm);

      if (response.code === 0) {
        toast.success("密码修改成功，请重新登录");
        onOpenChange();
        handleLogout();
      } else {
        toast.error(response.msg || "密码修改失败");
      }
    } catch {
      toast.error("修改密码时发生错误");
    } finally {
      setPasswordLoading(false);
    }
  };

  // 重置密码表单
  const resetPasswordForm = () => {
    setPasswordForm({
      newUsername: "",
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    });
  };

  const securityItems: SecurityItem[] = [
    {
      key: "password",
      label: "用户名与密码",
      description: "修改登录用的用户名和密码，改完需要重新登录",
      status: username,
      icon: KeyRound,
      onPress: onOpen,
    },
    ...(passkeyEnabled && !webView
      ? [
          {
            key: "passkey",
            label: "通行证密钥",
            description: "用指纹、面容或设备密码登录，不用输入密码",
            status: passkeyCount > 0 ? `${passkeyCount} 个` : "未设置",
            active: passkeyCount > 0,
            icon: Fingerprint,
            onPress: () => setOpenLogin("passkey"),
          },
        ]
      : []),
    // Shown once an admin turns GitHub login on, or while still bound so
    // the user can unbind.
    ...(github && !webView && (github.enabled || github.bound)
      ? [
          {
            key: "github",
            label: "GitHub 登录",
            description: "在登录页用 GitHub 账号一键登录",
            status: github.bound ? `已绑定 ${github.login}` : "未绑定",
            active: github.bound,
            icon: Github,
            onPress: () => setOpenLogin("github"),
          },
        ]
      : []),
  ];

  const desktopAccount = (
    <div className="space-y-4">
      {/* 顶部管理员身份 Hero 卡片 */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-content1 p-5 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-xl font-bold text-primary ring-1 ring-primary/25">
            {(username || "A").slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-foreground">
                {username}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                <ShieldCheck className="h-3 w-3" />
                超级管理员
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-default-500">
              <span className="inline-flex items-center gap-1 text-success-700 dark:text-success">
                <CheckCircle2 className="h-3.5 w-3.5" />
                密码认证已启用
              </span>
              {passkeyEnabled && (
                <span>
                  · 通行证密钥{" "}
                  <strong className="text-foreground">{passkeyCount}</strong> 个
                </span>
              )}
              {github && (github.enabled || github.bound) && (
                <span>
                  · GitHub{" "}
                  <strong className="text-foreground">
                    {github.bound ? github.login : "未绑定"}
                  </strong>
                </span>
              )}
            </div>
          </div>
        </div>

        <Button
          color="danger"
          size="sm"
          startContent={<LogOut className="h-3.5 w-3.5" />}
          variant="flat"
          onPress={handleLogout}
        >
          退出登录
        </Button>
      </div>

      {/* 2×2 安全认证功能卡片 */}
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
        {/* 用户名与密码 */}
        <div className="flex flex-col justify-between rounded-2xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/35">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <KeyRound className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  用户名与密码
                </h3>
                <span className="rounded-md bg-default-100 px-2 py-0.5 font-mono text-[11px] text-default-600">
                  {username}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-default-500">
                定期更换强密码可有效防止面板被暴力破解。修改完成后当前会话将自动失效，需使用新凭据重新登录。
              </p>
            </div>
          </div>
          <div className="mt-4 flex justify-end border-t border-divider/60 pt-3">
            <Button color="primary" size="sm" variant="flat" onPress={onOpen}>
              修改用户名 / 密码
            </Button>
          </div>
        </div>

        {/* 通行证密钥 Passkey */}
        <div className="flex flex-col justify-between rounded-2xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/35">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary/12 text-secondary-700 dark:text-secondary">
              <Fingerprint className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  通行证密钥 (Passkey)
                </h3>
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    passkeyCount > 0
                      ? "bg-success/12 text-success-700 dark:text-success"
                      : "bg-default-100 text-default-500"
                  }`}
                >
                  {passkeyEnabled
                    ? passkeyCount > 0
                      ? `已绑定 ${passkeyCount} 个`
                      : "未设置"
                    : "需 HTTPS 访问"}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-default-500">
                通过指纹、面容 ID 或硬件安全密钥实现免密防钓鱼登录（需要通过
                HTTPS 域名访问面板）。
              </p>
            </div>
          </div>
          <div className="mt-4 flex justify-end border-t border-divider/60 pt-3">
            <Button
              isDisabled={!passkeyEnabled || webView}
              size="sm"
              variant="bordered"
              onPress={() => setOpenLogin("passkey")}
            >
              {passkeyEnabled ? "管理通行证密钥" : "当前环境不可用"}
            </Button>
          </div>
        </div>

        {/* GitHub OAuth 登录 */}
        <div className="flex flex-col justify-between rounded-2xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] transition hover:border-primary/35">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-default-100 text-foreground">
              <Github className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  GitHub 快捷登录
                </h3>
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    github?.bound
                      ? "bg-success/12 text-success-700 dark:text-success"
                      : "bg-default-100 text-default-500"
                  }`}
                >
                  {github?.bound
                    ? `已绑定 ${github.login}`
                    : github?.enabled
                      ? "未绑定"
                      : "未在设置中开启"}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-default-500">
                绑定管理员 GitHub 账号后，可在登录页使用 OAuth
                一键认证；未开启时可前往「网站配置 → 安全与登录」填写 OAuth
                凭据。
              </p>
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2 border-t border-divider/60 pt-3">
            {github && !webView && (github.enabled || github.bound) ? (
              <Button
                size="sm"
                variant="bordered"
                onPress={() => setOpenLogin("github")}
              >
                {github.bound ? "管理绑定" : "立即绑定 GitHub"}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="light"
                onPress={() => navigate("/config?section=security")}
              >
                前往开启 GitHub 登录 →
              </Button>
            )}
          </div>
        </div>

        {/* 安全与快捷入口 */}
        <div className="flex flex-col justify-between rounded-2xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-success/10 text-success">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  会话与面板安全建议
                </h3>
                <span className="rounded-md bg-success/12 px-2 py-0.5 text-[11px] font-medium text-success-700 dark:text-success">
                  v{siteConfig.version}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-default-500">
                建议避免使用默认账号密码，并在公网部署时配合 HTTPS
                反代与登录验证码，同时定期在「网站配置 → 备份与恢复」导出备份。
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-divider/60 pt-3">
            <Button
              size="sm"
              variant="light"
              onPress={() => navigate("/config?section=security")}
            >
              安全与登录设置
            </Button>
            <Button
              size="sm"
              variant="bordered"
              onPress={() => navigate("/config?section=backup")}
            >
              备份与恢复
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  const account = (
    <div className="list-row flex items-center gap-3 py-3.5">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-foreground text-lg font-semibold text-background">
        {(username || "?").slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] font-semibold">
          {username}
        </span>
        <span className="block text-[13px] text-default-500">管理员</span>
      </span>
    </div>
  );
  const logoutRow = (
    <button
      className="list-row flex w-full items-center justify-center gap-3 border-b border-divider px-1 py-3 text-left text-[15px] text-danger transition-colors hover:bg-default-50"
      type="button"
      onClick={handleLogout}
    >
      退出登录
    </button>
  );

  return (
    <div className="flex min-h-full flex-col px-3.5 py-3 lg:px-5 lg:py-3.5">
      <div
        className={`mx-auto w-full flex-1 ${isH5 ? "max-w-2xl" : "max-w-5xl"}`}
      >
        <PageHeader
          description={
            isH5
              ? undefined
              : "管理当前管理员账号、密码安全、通行证密钥与快捷登录"
          }
          title={isH5 ? "更多" : "账户与登录"}
        />
        {isH5 ? (
          <div className="space-y-6">
            {account}
            <RowGroup tiles items={shortcuts} title="管理" />
            <RowGroup tiles items={securityItems} title="登录与安全" />
            {logoutRow}
          </div>
        ) : (
          desktopAccount
        )}
      </div>

      {/* The desktop sidebar already shows the version. */}
      {isH5 && (
        <VersionFooter
          containerClassName="mt-8 text-center"
          poweredClassName="text-xs text-default-400"
          updateBadgeClassName="ml-1.5 text-foreground"
          version={
            isWebViewFunc() ? siteConfig.app_version : siteConfig.version
          }
          versionClassName="mt-1 text-xs text-default-400"
        />
      )}

      <PasskeyModal
        isOpen={openLogin === "passkey"}
        items={passkeys ?? []}
        onChanged={() => void loadPasskeys()}
        onClose={() => setOpenLogin(null)}
      />
      <GithubBindingModal
        info={github}
        isOpen={openLogin === "github"}
        onChanged={() => void loadGithub()}
        onClose={() => setOpenLogin(null)}
      />

      {/* 修改密码弹窗 */}
      <Modal
        classNames={{
          base: "!w-[calc(100%-32px)] !mx-auto sm:!w-full overflow-hidden",
        }}
        isOpen={isOpen}
        placement="center"
        scrollBehavior="inside"
        size="2xl"
        onOpenChange={() => {
          onOpenChange();
          resetPasswordForm();
        }}
      >
        <ModalContent>
          {(onClose: () => void) => (
            <>
              <ModalHeader className="flex flex-col gap-1">
                修改密码
              </ModalHeader>
              <ModalBody>
                <div className="space-y-4">
                  <Input
                    label="新用户名"
                    placeholder="请输入新用户名（至少3位）"
                    value={passwordForm.newUsername}
                    variant="bordered"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setPasswordForm((prev) => ({
                        ...prev,
                        newUsername: e.target.value,
                      }))
                    }
                  />
                  <Input
                    label="当前密码"
                    placeholder="请输入当前密码"
                    type="password"
                    value={passwordForm.currentPassword}
                    variant="bordered"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setPasswordForm((prev) => ({
                        ...prev,
                        currentPassword: e.target.value,
                      }))
                    }
                  />
                  <Input
                    label="新密码"
                    placeholder="请输入新密码（至少6位）"
                    type="password"
                    value={passwordForm.newPassword}
                    variant="bordered"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setPasswordForm((prev) => ({
                        ...prev,
                        newPassword: e.target.value,
                      }))
                    }
                  />
                  <Input
                    label="确认密码"
                    placeholder="请再次输入新密码"
                    type="password"
                    value={passwordForm.confirmPassword}
                    variant="bordered"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setPasswordForm((prev) => ({
                        ...prev,
                        confirmPassword: e.target.value,
                      }))
                    }
                  />
                </div>
              </ModalBody>
              <ModalFooter>
                <Button color="default" variant="light" onPress={onClose}>
                  取消
                </Button>
                <Button
                  color="primary"
                  isLoading={passwordLoading}
                  onPress={handlePasswordSubmit}
                >
                  修改密码
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  );
}
