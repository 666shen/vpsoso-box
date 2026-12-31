import path from "path";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // No service worker for the online demo.
      disable: process.env.VITE_DEMO === "true",
      registerType: "prompt",
      injectRegister: "auto",
      includeAssets: ["favicon.ico", "apple-touch-icon.png"],
      manifest: {
        name: "Vpsoso Box",
        short_name: "Vpsoso Box",
        description: "Vpsoso Box — 节点、443 网关与中转/链式编排面板",
        theme_color: "#0a0a0a",
        background_color: "#ffffff",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        navigateFallback: "/index.html",
        // The status page is served by the backend (a theme), not this app.
        navigateFallbackDenylist: [/^\/status(\/|$)/],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
    }),
  ],
  // The online demo is served from the docs site (VITE_BASE=/flyx/demo/).
  base: process.env.VITE_BASE || "/",
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: Number(process.env.VITE_PORT || 5173),
    // Bind localhost by default so the dev server is not exposed on public interfaces.
    // Set VITE_HOST=0.0.0.0 only on trusted LAN / SSH tunnel setups.
    host: process.env.VITE_HOST || "127.0.0.1",
    proxy: process.env.VITE_DEV_API
      ? {
          "/api": {
            target: process.env.VITE_DEV_API,
            changeOrigin: true,
            secure: false,
          },
          "/status": {
            target: process.env.VITE_DEV_API,
            changeOrigin: true,
            secure: false,
          },
          "/system-info": {
            target: process.env.VITE_DEV_API.replace(/^http/, "ws"),
            ws: true,
            changeOrigin: true,
            secure: false,
          },
        }
      : undefined,
    watch: {
      followSymlinks: false,
      ignored: (watchPath: string) =>
        watchPath.includes("/node_modules/") ||
        watchPath.includes("/.pnpm/") ||
        watchPath.includes("/pnpm/store/") ||
        watchPath.includes("/dist/"),
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
