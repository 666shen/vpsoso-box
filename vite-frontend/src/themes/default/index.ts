/**
 * Default Theme — Aurora Glass (Komari-inspired soft cyan + lavender frosted glass)
 */

import type { ThemePackage } from "../types";

const defaultTheme: ThemePackage = {
  id: "default",
  name: "极光毛玻璃（默认）",
  author: "Vpsoso Box",
  version: "1.0.0",
  description:
    "Komari 同款清透冰青+淡紫极光渐变与毛玻璃卡片，主面板与公开探针统一视觉",

  tokens: {
    light: {
      "--background": "#eef7fb",
      "--app-canvas-bg":
        "radial-gradient(ellipse 62% 65% at 0% 10%, rgba(112, 236, 255, 0.48), transparent 62%), radial-gradient(ellipse 58% 60% at 100% 12%, rgba(196, 178, 255, 0.44), transparent 60%), radial-gradient(ellipse 54% 55% at 88% 92%, rgba(226, 200, 255, 0.36), transparent 62%), radial-gradient(ellipse 58% 60% at 10% 92%, rgba(132, 238, 245, 0.34), transparent 62%), linear-gradient(125deg, #e7f9fe 0%, #f5f9ff 48%, #f3ecff 100%)",
      "--foreground": "#111827",
      "--border": "rgba(148, 163, 184, 0.24)",
      "--input": "rgba(148, 163, 184, 0.30)",
      "--ring": "#0ea5a4",
      "--content1": "rgba(255, 255, 255, 0.86)",
      "--divider": "rgba(148, 163, 184, 0.18)",
      "--surface-sidebar": "rgba(255, 255, 255, 0.56)",
      "--surface-header": "rgba(255, 255, 255, 0.68)",
      "--surface-subtle": "rgba(248, 250, 252, 0.62)",

      "--default-50": "#f8fafc",
      "--default-100": "#f1f5f9",
      "--default-200": "#e2e8f0",
      "--default-300": "#cbd5e1",
      "--default-400": "#94a3b8",
      "--default-500": "#64748b",
      "--default-600": "#475569",
      "--default-700": "#334155",
      "--default-800": "#1e293b",
      "--default-900": "#0f172a",

      "--primary": "#0d9488",
      "--primary-foreground": "#ffffff",
      "--primary-50": "#f0fdfa",
      "--primary-100": "#ccfbf1",
      "--primary-200": "#99f6e4",
      "--primary-300": "#5eead4",
      "--primary-400": "#2dd4bf",
      "--primary-500": "#14b8a6",
      "--primary-600": "#0d9488",
      "--primary-700": "#0f766e",
      "--primary-800": "#115e59",
      "--primary-900": "#134e4a",

      "--secondary": "#6d28d9",
      "--secondary-foreground": "#ffffff",
      "--secondary-50": "#f5f3ff",
      "--secondary-100": "#ede9fe",
      "--secondary-200": "#ddd6fe",
      "--secondary-300": "#c4b5fd",
      "--secondary-400": "#a78bfa",
      "--secondary-500": "#8b5cf6",
      "--secondary-600": "#7c3aed",
      "--secondary-700": "#6d28d9",
      "--secondary-800": "#5b21b6",
      "--secondary-900": "#4c1d95",
    },

    dark: {
      "--background": "#0b101d",
      "--app-canvas-bg":
        "radial-gradient(ellipse 65% 58% at 10% 10%, rgba(14, 165, 233, 0.18), transparent 62%), radial-gradient(ellipse 60% 55% at 90% 18%, rgba(139, 92, 246, 0.20), transparent 60%), radial-gradient(ellipse 55% 50% at 75% 88%, rgba(168, 85, 247, 0.14), transparent 60%), linear-gradient(135deg, #090f1c 0%, #0e1324 55%, #120f24 100%)",
      "--foreground": "#f1f5f9",
      "--border": "rgba(148, 163, 184, 0.18)",
      "--input": "rgba(148, 163, 184, 0.24)",
      "--ring": "#38bdf8",
      "--content1": "rgba(15, 23, 42, 0.76)",
      "--divider": "rgba(148, 163, 184, 0.14)",
      "--surface-sidebar": "rgba(11, 17, 32, 0.82)",
      "--surface-header": "rgba(15, 23, 42, 0.82)",
      "--surface-subtle": "rgba(30, 41, 59, 0.48)",

      "--default-50": "#0f172a",
      "--default-100": "#1e293b",
      "--default-200": "#334155",
      "--default-300": "#475569",
      "--default-400": "#64748b",
      "--default-500": "#94a3b8",
      "--default-600": "#cbd5e1",
      "--default-700": "#e2e8f0",
      "--default-800": "#f1f5f9",
      "--default-900": "#f8fafc",

      "--primary": "#38bdf8",
      "--primary-foreground": "#082f49",
      "--primary-50": "#0c4a6e",
      "--primary-100": "#075985",
      "--primary-200": "#0369a1",
      "--primary-300": "#0284c7",
      "--primary-400": "#0ea5e9",
      "--primary-500": "#38bdf8",
      "--primary-600": "#7dd3fc",
      "--primary-700": "#bae6fd",
      "--primary-800": "#e0f2fe",
      "--primary-900": "#f0f9ff",

      "--secondary": "#a78bfa",
      "--secondary-foreground": "#1e1b4b",
    },
  },
};

export default defaultTheme;
