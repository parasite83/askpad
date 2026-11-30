import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: path("src/ui"),
  base: "/",
  build: { outDir: path("dist/ui"), emptyOutDir: true },
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
});
