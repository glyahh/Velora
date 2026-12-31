import { existsSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    {
      name: "preload-local-welcome-sky",
      transformIndexHtml: {
        order: "pre",
        handler: () => existsSync(path.resolve(__dirname, "src/components/studio/portal/sky.jpg"))
          ? [{
              tag: "link",
              attrs: {
                rel: "preload",
                as: "image",
                href: "/src/components/studio/portal/sky.jpg",
                fetchpriority: "high",
              },
              injectTo: "head-prepend",
            }]
          : [],
      },
    },
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
