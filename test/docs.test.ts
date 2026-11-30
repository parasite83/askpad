import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { AGENT_GUIDE } from "../src/cli/help.js";

it("docs/AGENTS.md matches `askpad help agents`", async () => {
  expect(await readFile(new URL("../docs/AGENTS.md", import.meta.url), "utf8")).toBe(AGENT_GUIDE);
});
