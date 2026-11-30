// Builds on `npm install` and on installs from a git URL.
// In `npm install -g <git url>`, npm passes "global" on to the dependency install in its temporary
// clone, so the build tools are missing there. Install them locally first in that case.
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";

const run = (command, env = {}) => execSync(command, { stdio: "inherit", env: { ...process.env, ...env } });

if (!existsSync("node_modules/typescript") || !existsSync("node_modules/vite")) {
  run("npm install --ignore-scripts --include=dev --no-audit --no-fund", { npm_config_global: "false", npm_config_location: "project" });
}
run("npm run build");
