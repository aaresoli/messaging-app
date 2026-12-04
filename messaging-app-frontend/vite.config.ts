import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
  },
  build: {
    target: "es2022",
    cssCodeSplit: true,
    minify: "esbuild",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("@tanstack/react-query")
          ) {
            return "vendor";
          }
          if (
            id.includes("socket.io-client") ||
            id.includes("engine.io-client") ||
            id.includes("@tanstack/react-virtual")
          ) {
            return "workspace-deps";
          }
        },
      },
    },
  },
});
