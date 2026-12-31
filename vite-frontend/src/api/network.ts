import axios, { AxiosResponse } from "axios";

import {
  extractApiErrorMessage,
  isUnauthorizedError,
} from "@/api/error-message";
import { getPanelAddresses, isWebViewFunc } from "@/utils/panel";
import { clearSession, getToken } from "@/utils/session";

interface PanelAddress {
  name: string;
  address: string;
  inx: boolean;
}

const setPanelAddressesFunc = (newAddress: PanelAddress[]) => {
  newAddress.forEach((item) => {
    if (item.inx) {
      baseURL = `${item.address}/api/v1/`;
      axios.defaults.baseURL = baseURL;
    }
  });
};

function getWebViewPanelAddress() {
  (window as any).setAddresses = setPanelAddressesFunc;
  getPanelAddresses("setAddresses");
}

let baseURL: string = "";

export const reinitializeBaseURL = () => {
  if (isWebViewFunc()) {
    getWebViewPanelAddress();
  } else {
    baseURL = import.meta.env.VITE_API_BASE
      ? `${import.meta.env.VITE_API_BASE}/api/v1/`
      : "/api/v1/";
    axios.defaults.baseURL = baseURL;
  }
};

reinitializeBaseURL();

interface ApiResponse<T = unknown> {
  code: number;
  msg: string;
  data: T;
}

const ADMIN_ENTRY_STORAGE_KEY = "vpsoso_admin_entry";

export function getStoredAdminEntry(): string {
  try {
    return (sessionStorage.getItem(ADMIN_ENTRY_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setStoredAdminEntry(slug: string): void {
  try {
    const clean = slug.trim().replace(/^\/+|\/+$/g, "");

    if (clean) sessionStorage.setItem(ADMIN_ENTRY_STORAGE_KEY, clean);
    else sessionStorage.removeItem(ADMIN_ENTRY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

const buildHeaders = (json = false, entryOverride?: string) => {
  const headers: Record<string, string> = {};
  const token = getToken();

  if (token) headers.Authorization = token;
  if (json) headers["Content-Type"] = "application/json";
  const entry =
    entryOverride !== undefined ? entryOverride : getStoredAdminEntry();

  if (entry) headers["X-Admin-Entry"] = entry;

  return headers;
};

interface RequestOptions {
  timeout?: number;
  adminEntry?: string;
}

// 处理token失效的逻辑
function handleTokenExpired() {
  clearSession();

  // 跳转到登录页面
  if (window.location.pathname !== "/") {
    window.location.href = "/";
  }
}

// 检查响应是否为token失效
function isTokenExpired(response: ApiResponse<unknown>) {
  return (
    response &&
    response.code === 401 &&
    (response.msg === "未登录或token已过期" ||
      response.msg === "无效的token或token已过期" ||
      response.msg === "无法获取用户权限信息")
  );
}

// Transient 502/503/504 or dropped TCP connections from upstream reverse
// proxies (e.g. Caddy <-> Nginx keepalive race or brief panel restart) can
// safely be retried once for idempotent read endpoints.
const READ_RETRY_DELAY_MS = 350;

function isTransientNetworkError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (error.code === "ERR_CANCELED") return false;
  if (!error.response) return true;

  return (
    error.response.status === 502 ||
    error.response.status === 503 ||
    error.response.status === 504
  );
}

function isSafeReadPostPath(path: string): boolean {
  const clean = path.split("?")[0].replace(/\/+$/, "");

  return (
    clean.endsWith("/list") ||
    clean.endsWith("/capabilities") ||
    clean.endsWith("/month") ||
    clean.endsWith("/releases") ||
    clean.endsWith("/preview") ||
    clean === "/gateway/status" ||
    clean.endsWith("/gateway/status")
  );
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const Network = {
  get: async function <T = unknown>(
    path: string = "",
    data: unknown = {},
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    // 如果baseURL是默认值且是WebView环境，说明没有设置面板地址
    if (baseURL === "") {
      return { code: -1, msg: " - 请先设置面板地址", data: null as T };
    }

    const execute = () =>
      axios.get(path, {
        params: data,
        timeout: options.timeout ?? 30000,
        headers: buildHeaders(false, options.adminEntry),
      });

    try {
      let response: AxiosResponse<ApiResponse<T>>;

      try {
        response = await execute();
      } catch (firstErr) {
        if (!isTransientNetworkError(firstErr)) throw firstErr;
        await delay(READ_RETRY_DELAY_MS);
        response = await execute();
      }

      if (isTokenExpired(response.data)) {
        handleTokenExpired();
      }

      return response.data;
    } catch (error: unknown) {
      const errorMessage = extractApiErrorMessage(error);

      if (isUnauthorizedError(error)) {
        handleTokenExpired();

        return {
          code: 401,
          msg: "未登录或token已过期",
          data: null as T,
        };
      }

      return {
        code: -1,
        msg: errorMessage,
        data: null as T,
      };
    }
  },

  post: async function <T = unknown>(
    path: string = "",
    data: unknown = {},
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    // 如果baseURL是默认值且是WebView环境，说明没有设置面板地址
    if (baseURL === "") {
      return { code: -1, msg: " - 请先设置面板地址", data: null as T };
    }

    const execute = () =>
      axios.post(path, data, {
        timeout: options.timeout ?? 30000,
        headers: buildHeaders(true, options.adminEntry),
      });

    try {
      let response: AxiosResponse<ApiResponse<T>>;

      try {
        response = await execute();
      } catch (firstErr) {
        if (!isSafeReadPostPath(path) || !isTransientNetworkError(firstErr)) {
          throw firstErr;
        }
        await delay(READ_RETRY_DELAY_MS);
        response = await execute();
      }

      if (isTokenExpired(response.data)) {
        handleTokenExpired();
      }

      return response.data;
    } catch (error: unknown) {
      const errorMessage = extractApiErrorMessage(error);

      if (isUnauthorizedError(error)) {
        handleTokenExpired();

        return {
          code: 401,
          msg: "未登录或token已过期",
          data: null as T,
        };
      }

      return {
        code: -1,
        msg: errorMessage,
        data: null as T,
      };
    }
  },
};

export default Network;
