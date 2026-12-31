import type { ThemePackage } from "../types";

const warmAmberTheme: ThemePackage = {
  id: "warm-amber",
  name: "暖纸琥珀（经典）",
  author: "Vpsoso Box",
  version: "1.0.0",
  description: "经典暖米黄纸张质感与琥珀金点缀，柔和护眼",

  tokens: {
    light: {
      "--background": "#f5f0e6",
      "--app-canvas-bg": "#f5f0e6",
      "--foreground": "#241f18",
      "--border": "#e3d9c6",
      "--input": "#ddd1ba",
      "--ring": "#c88a2e",
      "--content1": "#fffdf9",
      "--divider": "#e8dfd0",
      "--surface-sidebar": "#eee7d8",
      "--surface-header": "#efe8da",
      "--surface-subtle": "#f8f3e9",
      "--primary": "#b45309",
      "--primary-foreground": "#fffdf9",
      "--secondary": "#7e5229",
      "--secondary-foreground": "#fffdf9",
    },

    dark: {
      "--background": "#141210",
      "--app-canvas-bg": "#141210",
      "--foreground": "#f3ede2",
      "--border": "#322c25",
      "--input": "#3c352c",
      "--ring": "#d97706",
      "--content1": "#1c1916",
      "--divider": "#2c2620",
      "--surface-sidebar": "#181512",
      "--surface-header": "#26211c",
      "--surface-subtle": "#231f1a",
      "--primary": "#e59838",
      "--primary-foreground": "#17120c",
      "--secondary": "#c89b6e",
      "--secondary-foreground": "#17120c",
    },
  },
};

export default warmAmberTheme;
