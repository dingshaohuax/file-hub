import { cloudflare } from "@cloudflare/vite-plugin";
import { fileViewerRenderers } from "@file-viewer/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command, isPreview }) => ({
  define: {
    __FILE_HUB_DEV_SERVER__: command === "serve" && !isPreview,
  },
  optimizeDeps: { include: ["@file-viewer/react"] },
  plugins: [
    react(),
    fileViewerRenderers({
      inject: false,
      chunkStrategy: "none",
      copyAssets: {
        publicDir: ".wrangler/file-viewer-assets",
        outDir: "dist/client",
        baseDir: "file-viewer",
      },
    }),
    cloudflare(),
  ],
}));
