import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { append, parseJsonc, valueOf, type ObjectNode } from "../src/setup/jsonc.js";

const SETTINGS = ".vscode/settings.json";
const TASKS = ".vscode/tasks.json";
const DEV = ".devcontainer/devcontainer.json";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askpad-setup-"));
});

async function run(args: string[]) {
  let out = "", err = "";
  const code = await main(args, { cwd: root, readStdin: async () => "", out: (s) => (out += s), err: (s) => (err += s) });
  let json: any;
  try { json = JSON.parse(out || err); } catch { /* pretty output */ }
  return { code, out, err, json };
}
const read = (file: string) => readFile(join(root, file), "utf8");
const data = async (file: string) => valueOf(parseJsonc(await read(file))!) as any;
const put = async (file: string, text: string) => {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), text);
};
const setPort = async (port: unknown) => {
  const config = JSON.parse(await read(".askpad/config.json"));
  config.ui.port = port;
  await put(".askpad/config.json", JSON.stringify(config));
};
const setup = async (...flags: string[]) => {
  const r = await run(["setup", "vscode", ...flags]);
  expect(r.code, r.err).toBe(0);
  return Object.fromEntries(r.json.files.map((f: any) => [f.file, f])) as Record<string, any>;
};

describe("setup vscode", () => {
  beforeEach(async () => { await run(["init"]); });

  it("init alone touches no editor files", () => {
    expect(existsSync(join(root, ".vscode"))).toBe(false);
  });

  it("creates the VS Code files, but not a dev container", async () => {
    const files = await setup();
    expect(files[SETTINGS].status).toBe("created");
    expect(files[TASKS].status).toBe("created");
    expect(files[DEV]).toMatchObject({ status: "skipped", reason: "file does not exist" });
    expect(existsSync(join(root, ".devcontainer"))).toBe(false);
    expect(await data(SETTINGS)).toEqual({
      "remote.autoForwardPorts": true,
      "remote.autoForwardPortsSource": "process",
      "remote.portsAttributes": { "4317": { label: "Askpad", onAutoForward: "notify" } },
    });
    expect(await data(TASKS)).toMatchObject({
      version: "2.0.0",
      tasks: [{ label: "Askpad UI", command: "npx --offline --no askpad ui --pretty", isBackground: true, runOptions: { runOn: "folderOpen" } }],
    });
  });

  it("keeps comments, formatting and other entries", async () => {
    await put(SETTINGS, `// project settings
{
\t"editor.tabSize": 2, // keep me
\t/* ports */
\t"remote.portsAttributes": {
\t\t"3000": { "label": "App" }, // the app
\t},
}
`);
    await put(TASKS, `{
    "version": "2.0.0",
    "tasks": [
        // build first
        {
            "label": "build",
            "type": "npm",
            "script": "build"
        } // end of build
    ]
}
`);
    await put(DEV, `{
  "image": "node:22", // base
  "forwardPorts": [3000]
}
`);
    await setup();
    expect(await read(SETTINGS)).toBe(`// project settings
{
\t"editor.tabSize": 2, // keep me
\t/* ports */
\t"remote.portsAttributes": {
\t\t"3000": { "label": "App" }, // the app
\t\t"4317": {
\t\t\t"label": "Askpad",
\t\t\t"onAutoForward": "notify"
\t\t},
\t},
\t"remote.autoForwardPorts": true,
\t"remote.autoForwardPortsSource": "process",
}
`);
    const tasks = await read(TASKS);
    expect(tasks).toContain('        // build first\n');
    expect(tasks).toContain('        }, // end of build\n        {\n            "label": "Askpad UI",');
    expect((await data(TASKS)).tasks.map((t: any) => t.label)).toEqual(["build", "Askpad UI"]);
    expect(await read(DEV)).toBe(`{
  "image": "node:22", // base
  "forwardPorts": [3000, 4317],
  "portsAttributes": {
    "4317": {
      "label": "Askpad"
    }
  }
}
`);
  });

  it("changes nothing when run twice", async () => {
    await put(DEV, "{}\n");
    await setup();
    const before = await Promise.all([SETTINGS, TASKS, DEV].map(read));
    const files = await setup();
    expect(Object.values(files).map((f) => f.status)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(await Promise.all([SETTINGS, TASKS, DEV].map(read))).toEqual(before);
  });

  it("a changed port moves Askpad's own entries and keeps what the user added to them", async () => {
    await put(DEV, '{\n  "forwardPorts": [3000],\n  "portsAttributes": { "3000": { "label": "App" } }\n}\n');
    await setup();
    await put(SETTINGS, (await read(SETTINGS)).replace('"label": "Askpad",', '"label": "Askpad", // mine\n      "protocol": "http",'));
    await setPort(5000);
    const files = await setup();
    expect(files[SETTINGS].changes).toEqual([expect.objectContaining({ setting: "remote.portsAttributes.5000", action: "update", from: "4317" })]);
    expect((await data(SETTINGS))["remote.portsAttributes"]).toEqual({ "5000": { label: "Askpad", protocol: "http", onAutoForward: "notify" } });
    expect(await read(SETTINGS)).toContain("// mine");
    expect(await data(DEV)).toEqual({ forwardPorts: [3000, 5000], portsAttributes: { "3000": { label: "App" }, "5000": { label: "Askpad" } } });
    expect(files[TASKS].status).toBe("unchanged");
  });

  it("reports different values and leaves them", async () => {
    await put(SETTINGS, '{\n  "remote.autoForwardPorts": false,\n  "remote.portsAttributes": { "4317": { "label": "Mine" } }\n}\n');
    await put(TASKS, '{ "version": "2.0.0", "tasks": [{ "label": "Askpad UI", "type": "shell", "command": "askpad ui --host 0.0.0.0" }] }\n');
    const files = await setup();
    expect(files[SETTINGS].skipped).toEqual([
      expect.objectContaining({ setting: "remote.autoForwardPorts", current: false, wanted: true }),
      expect.objectContaining({ setting: "remote.portsAttributes.4317.label", current: "Mine", wanted: "Askpad" }),
    ]);
    expect(await data(SETTINGS)).toMatchObject({
      "remote.autoForwardPorts": false,
      "remote.portsAttributes": { "4317": { label: "Mine", onAutoForward: "notify" } },
    });
    expect(files[TASKS].skipped).toEqual([expect.objectContaining({ setting: "tasks[Askpad UI].command" })]);
    expect((await data(TASKS)).tasks).toHaveLength(1);
    expect((await data(TASKS)).tasks[0].command).toBe("askpad ui --host 0.0.0.0");
  });

  it("does not take over a port entry that is someone else's", async () => {
    await put(DEV, "{}\n");
    await setup();
    await put(DEV, '{ "forwardPorts": [4317, 5000], "portsAttributes": { "4317": { "label": "Askpad" }, "5000": { "label": "App" } } }\n');
    await setPort(5000);
    const files = await setup();
    expect(files[DEV].status).toBe("skipped");
    expect(files[DEV].skipped.map((s: any) => s.setting)).toEqual(["portsAttributes.4317", "portsAttributes.5000.label"]);
    expect((await data(DEV)).portsAttributes["5000"].label).toBe("App");
  });

  it("does not duplicate a port forwarded as host:port", async () => {
    await put(DEV, '{ "forwardPorts": ["localhost:4317"] }\n');
    await setup();
    expect((await data(DEV)).forwardPorts).toEqual(["localhost:4317"]);
  });

  it("leaves a file it cannot parse or does not understand, and still does the others", async () => {
    await put(SETTINGS, "{ nope");
    await put(TASKS, '{ "version": "2.0.0", "tasks": {} }\n');
    await put(DEV, "[]");
    const files = await setup();
    expect(files[SETTINGS]).toMatchObject({ status: "skipped", reason: expect.stringMatching(/cannot parse/) });
    expect(files[TASKS].skipped[0]).toMatchObject({ setting: "tasks", reason: "expected an array" });
    expect(files[DEV].reason).toMatch(/top level is not an object/);
    expect(await read(SETTINGS)).toBe("{ nope");
    expect(await read(DEV)).toBe("[]");
  });

  it("fills an empty or comment-only file, keeping the comment", async () => {
    await put(SETTINGS, "// nothing yet");
    await put(TASKS, "");
    await setup();
    expect(await read(SETTINGS)).toMatch(/^\/\/ nothing yet\n\{/);
    expect((await data(SETTINGS))["remote.autoForwardPorts"]).toBe(true);
    expect((await data(TASKS)).tasks).toHaveLength(1);
  });

  it("--dry-run reports the changes and writes nothing", async () => {
    await put(DEV, "{}\n");
    const files = await setup("--dry-run");
    expect(files[SETTINGS].status).toBe("created");
    expect(files[DEV].changes.map((c: any) => c.setting)).toEqual(["portsAttributes", "forwardPorts"]);
    expect(existsSync(join(root, ".vscode"))).toBe(false);
    expect(await read(DEV)).toBe("{}\n");
    const pretty = await run(["setup", "vscode", "--dry-run", "--pretty"]);
    expect(pretty.out).toMatch(/nothing was written/);
    expect(pretty.out).toContain(".vscode/settings.json: would be created");
  });

  it("writes to the project root from a subfolder, using the configured port", async () => {
    await setPort(5001);
    await mkdir(join(root, "src"));
    let out = "";
    expect(await main(["setup", "vscode"], { cwd: join(root, "src"), readStdin: async () => "", out: (s) => (out += s), err: () => {} })).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, root, port: 5001, dryRun: false });
    expect((await data(SETTINGS))["remote.portsAttributes"]).toHaveProperty("5001");
  });

  it("rejects a bad port and bad usage", async () => {
    await setPort("4317");
    expect((await run(["setup", "vscode"])).json.error.message).toMatch(/ui\.port/);
    expect((await run(["setup"])).code).toBe(2);
    expect((await run(["setup", "emacs"])).code).toBe(2);
  });
});

describe("init --vscode", () => {
  it("initializes and sets up VS Code", async () => {
    const r = await run(["init", "--vscode"]);
    expect(r.code, r.err).toBe(0);
    expect(r.json.vscode.files.map((f: any) => f.status)).toEqual(["created", "created", "skipped"]);
    expect(existsSync(join(root, TASKS))).toBe(true);
  });

  it("refuses --dry-run, which would still initialize", async () => {
    expect((await run(["init", "--vscode", "--dry-run"])).code).toBe(2);
    expect(existsSync(join(root, ".askpad"))).toBe(false);
  });
});

describe("jsonc append", () => {
  // Every shape must stay parseable and keep the earlier entries.
  const shapes = [
    "{}", "{\n}\n", "{ /* c */ }", "{\n  // c\n}\n", '{"a":1}', '{"a":1,}', '{ "a": 1 /* c */ }',
    '{\n  "a": 1\n}', '{\n  "a": 1, // c\n}', '{\n  "a": 1 /* c */ // d\n  // e\n}', '{\n  "a": 1\n  ,\n}',
    '{\n  "a": 1 }', '{\r\n  "a": 1\r\n}\r\n', '{\n  "a": 1 /* long\n  comment */\n}', '﻿{\n  "a": "// }"\n}',
  ];
  it.each(shapes)("adds to %j", (text) => {
    const before = valueOf(parseJsonc(text)!) as object;
    const out = append(text, parseJsonc(text) as ObjectNode, { c: [1] }, "b");
    expect(valueOf(parseJsonc(out)!)).toEqual({ ...before, b: { c: [1] } });
    for (const comment of text.match(/\/\*[\s\S]*?\*\/|\/\/ \w/g) ?? []) expect(out).toContain(comment);
    if (text.includes("\r\n")) expect(out.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("rejects broken input", () => {
    for (const bad of ["{", '{"a" 1}', '{"a":1 "b":2}', "{}{}", "/* x", "{a:1}", "[1,,2]"]) {
      expect(() => parseJsonc(bad), bad).toThrow(SyntaxError);
    }
  });
});
