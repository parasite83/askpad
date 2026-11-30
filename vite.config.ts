import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: path("src/ui"),
  base: "/",
  // license: lists the bundled libraries in dist/ui/.vite/license.md, which ships in the package.
  build: { outDir: path("dist/ui"), emptyOutDir: true, license: true },
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
});
