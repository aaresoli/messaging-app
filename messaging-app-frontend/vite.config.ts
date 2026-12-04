import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const COMPRESSIBLE_EXTS = new Set([".js", ".css", ".html", ".svg"]);

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function precompressAssets(): Plugin {
  let outDir = "dist";
  return {
    name: "precompress-assets",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = await collectFiles(outDir);
      await Promise.all(
        files
          .filter((file) => COMPRESSIBLE_EXTS.has(path.extname(file)))
          .map(async (file) => {
            const content = await readFile(file);
            const [br, gz] = await Promise.all([
              brotliAsync(content, {
                params: {
                  [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
                },
              }),
              gzipAsync(content, { level: 9 }),
            ]);
            await Promise.all([
              writeFile(`${file}.br`, br),
              writeFile(`${file}.gz`, gz),
            ]);
          }),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precompressAssets()],
  server: {
    port: 5173,
  },
  build: {
    target: "es2022",
    cssCodeSplit: true,
    cssMinify: "esbuild",
    minify: "oxc",
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: {
        comments: false,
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
