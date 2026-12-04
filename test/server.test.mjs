import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, "..", "build", "index.js");

async function startServer(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env: { ...process.env, ...env },
    stderr: "ignore",
  });
  const client = new Client({ name: "vale-mcp-tests", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

function errorCodeOf(result) {
  assert.equal(result.isError, true, `expected an error result: ${JSON.stringify(result)}`);
  return JSON.parse(result.content[0].text).error_code;
}

/** Tests that run Vale need the approved executable from the environment. */
const needsVale = process.env.VALE_EXECUTABLE
  ? {}
  : { skip: "set VALE_EXECUTABLE to the approved Vale 3.29.0 executable to run Vale-backed tests" };

let workRoot;
let outsideRoot;
let trustedIni;
let client;

before(async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "vale-server-")));
  workRoot = path.join(base, "allowed");
  outsideRoot = path.join(base, "outside");
  await fs.mkdir(workRoot);
  await fs.mkdir(outsideRoot);
  trustedIni = path.join(base, ".vale.ini");
  await fs.mkdir(path.join(base, "styles"));
  await fs.writeFile(trustedIni, "StylesPath = styles\n");
  await fs.writeFile(path.join(outsideRoot, "outside.md"), "# Outside\n");
  client = await startServer({
    VALE_CONFIG_PATH: trustedIni,
    VALE_MCP_ALLOWED_ROOTS: workRoot,
  });
});

after(async () => {
  await client?.close();
  if (workRoot) {
    await fs.rm(path.dirname(workRoot), { recursive: true, force: true });
  }
});

test("tool surface is exactly check_file and check_text with no command or executable inputs", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["check_file", "check_text"]);
  assert.ok(!names.includes("vale_sync"), "vale_sync must not be exposed");
  assert.ok(!names.includes("vale_status"), "vale_status must not be exposed");
  for (const tool of tools) {
    const props = Object.keys(tool.inputSchema?.properties ?? {});
    for (const prop of props) {
      assert.doesNotMatch(prop, /command|exec|shell|binary/i, `${tool.name} exposes ${prop}`);
    }
  }
  const resources = await client.listResources().catch(() => ({ resources: [] }));
  const prompts = await client.listPrompts().catch(() => ({ prompts: [] }));
  assert.equal(resources.resources.length, 0);
  assert.equal(prompts.prompts.length, 0);
});

test("check_file refuses paths outside the approved roots", async () => {
  const result = await client.callTool({
    name: "check_file",
    arguments: { path: path.join(outsideRoot, "outside.md") },
  });
  assert.equal(errorCodeOf(result), "OUTSIDE_WORKSPACE");
});

test("check_file treats shell metacharacters in file names as literal text", needsVale, async () => {
  const name = "inj & whoami ; $(x).md";
  await fs.writeFile(path.join(workRoot, name), "# Hello\n");
  const result = await client.callTool({
    name: "check_file",
    arguments: { path: path.join(workRoot, name) },
  });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
});

test("caller-supplied config_path cannot select a different configuration", async () => {
  const other = path.join(outsideRoot, "other.ini");
  await fs.writeFile(other, "StylesPath = styles\n");
  await fs.writeFile(path.join(workRoot, "doc.md"), "# Doc\n");
  const result = await client.callTool({
    name: "check_file",
    arguments: { path: path.join(workRoot, "doc.md"), config_path: other },
  });
  assert.equal(errorCodeOf(result), "CONFIG_NOT_PERMITTED");
});

test("check_text rejects extensions Vale cannot lint", async () => {
  const result = await client.callTool({
    name: "check_text",
    arguments: { text: "Some text.", text_file_ext: ".docx" },
  });
  assert.equal(errorCodeOf(result), "UNSUPPORTED_FORMAT");
});

test("missing StylesPath returns structured EXECUTION_FAILED with manual sync guidance", needsVale, async () => {
  const missingRoot = path.join(path.dirname(workRoot), "missing-styles");
  await fs.mkdir(missingRoot, { recursive: true });
  const missingIni = path.join(missingRoot, ".vale.ini");
  await fs.writeFile(missingIni, "StylesPath = not-synced\n");
  await fs.writeFile(path.join(workRoot, "missing-styles.md"), "# Missing\n");
  const missingClient = await startServer({ VALE_CONFIG_PATH: missingIni, VALE_MCP_ALLOWED_ROOTS: workRoot });
  try {
    const result = await missingClient.callTool({
      name: "check_file",
      arguments: { path: path.join(workRoot, "missing-styles.md") },
    });
    assert.equal(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.error_code, "EXECUTION_FAILED");
    assert.equal(body.details?.vale_code, "E201");
    assert.match(body.message, /doesn't exist/);
    assert.match(body.guidance, /vale --config="<path-to-approved-\.vale\.ini>" sync/);
  } finally {
    await missingClient.close();
  }
});

test("supported formats are linted with a known rule violation, in any extension case", needsVale, async () => {
  const styleRoot = path.join(path.dirname(workRoot), "formats");
  await fs.mkdir(path.join(styleRoot, "styles", "Probe"), { recursive: true });
  await fs.writeFile(
    path.join(styleRoot, "styles", "Probe", "Utilize.yml"),
    "extends: existence\nmessage: \"Use 'use' instead of 'utilize'.\"\nlevel: warning\nignorecase: true\ntokens:\n  - utilize\n"
  );
  const probeIni = path.join(styleRoot, ".vale.ini");
  await fs.writeFile(
    probeIni,
    "StylesPath = styles\n[formats]\ndita = md\nditamap = html\n[*]\nBasedOnStyles = Probe\n"
  );
  const probeClient = await startServer({ VALE_CONFIG_PATH: probeIni, VALE_MCP_ALLOWED_ROOTS: workRoot });
  const sentence = "We utilize the tool.\n";
  const bodies = {
    ".md": sentence,
    ".dita": sentence,
    ".ditamap": sentence,
    ".txt": sentence,
  };
  try {
    for (const [ext, body] of Object.entries(bodies)) {
      for (const variant of [ext, ext.toUpperCase()]) {
        const filePath = path.join(workRoot, `format-case${variant}`);
        await fs.writeFile(filePath, body);
        const result = await probeClient.callTool({ name: "check_file", arguments: { path: filePath } });
        assert.notEqual(result.isError, true, `${variant}: ${JSON.stringify(result.content)}`);
        assert.ok(
          result.structuredContent.issues.length >= 1,
          `${variant} produced no findings; Vale ran without applying rules`
        );
      }
    }

    const textResult = await probeClient.callTool({
      name: "check_text",
      arguments: { text: sentence, text_file_ext: ".TXT" },
    });
    assert.notEqual(textResult.isError, true, JSON.stringify(textResult.content));
    assert.ok(textResult.structuredContent.issues.length >= 1);
  } finally {
    await probeClient.close();
  }
});

test("check_text lints the piped text, not a same-named file in the configuration directory", needsVale, async () => {
  const stdinRoot = await fs.mkdtemp(path.join(workRoot, "stdin-literal-"));
  await writeProbeStyle(stdinRoot);
  const probeIni = path.join(stdinRoot, ".vale.ini");
  await fs.writeFile(probeIni, "StylesPath = styles\n[*]\nBasedOnStyles = Probe\n");
  // Vale's working directory is the config directory; a clean stdin.md must not replace the piped text.
  await fs.writeFile(path.join(stdinRoot, "stdin.md"), "Nothing to see here.\n");
  await fs.writeFile(path.join(stdinRoot, "stdin"), "We utilize the tool.\n");
  const client = await startServer({ VALE_CONFIG_PATH: probeIni, VALE_MCP_ALLOWED_ROOTS: workRoot });
  try {
    const result = await client.callTool({
      name: "check_text",
      arguments: { text: "We utilize the tool.\n", text_file_ext: ".md" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.ok(result.structuredContent.issues.length >= 1, "piped text was not linted");
  } finally {
    await client.close();
  }
});

const PROBE_RULE =
  "extends: existence\nmessage: \"Use 'use' instead of 'utilize'.\"\nlevel: warning\nignorecase: true\ntokens:\n  - utilize\n";

async function writeProbeStyle(root) {
  await fs.mkdir(path.join(root, "styles", "Probe"), { recursive: true });
  await fs.writeFile(path.join(root, "styles", "Probe", "Utilize.yml"), PROBE_RULE);
}

test("a conflicting global Vale configuration does not change check_text results", needsVale, async () => {
  const base = path.dirname(workRoot);
  const home = path.join(base, "global-home");
  await fs.mkdir(path.join(home, "vale"), { recursive: true });
  await fs.writeFile(path.join(home, "vale", ".vale.ini"), "StylesPath = globalstyles\n");
  const root = path.join(base, "global-check");
  await fs.mkdir(root);
  await writeProbeStyle(root);
  const ini = path.join(root, ".vale.ini");
  await fs.writeFile(ini, "StylesPath = styles\n[*]\nBasedOnStyles = Probe\n");
  const globalClient = await startServer({
    VALE_CONFIG_PATH: ini,
    VALE_MCP_ALLOWED_ROOTS: workRoot,
    APPDATA: home,
    HOME: home,
    USERPROFILE: home,
  });
  try {
    const result = await globalClient.callTool({
      name: "check_text",
      arguments: { text: "We utilize the tool.\n", text_file_ext: ".md" },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.ok(result.structuredContent.issues.length >= 1, "trusted rules were not applied");
  } finally {
    await globalClient.close();
  }
});

test("path-scoped sections apply only to matching files in the config directory", needsVale, async () => {
  const root = path.join(path.dirname(workRoot), "path-scope");
  await fs.mkdir(path.join(root, "docs", "guide"), { recursive: true });
  await writeProbeStyle(root);
  const ini = path.join(root, ".vale.ini");
  await fs.writeFile(ini, "StylesPath = styles\n[docs/guide/*.md]\nBasedOnStyles = Probe\n");
  const sentence = "We utilize the tool.\n";
  await fs.writeFile(path.join(root, "docs", "guide", "page.md"), sentence);
  await fs.writeFile(path.join(root, "other.md"), sentence);
  const scopedClient = await startServer({ VALE_CONFIG_PATH: ini, VALE_MCP_ALLOWED_ROOTS: root });
  try {
    const matched = await scopedClient.callTool({
      name: "check_file",
      arguments: { path: path.join(root, "docs", "guide", "page.md") },
    });
    assert.notEqual(matched.isError, true, JSON.stringify(matched.content));
    assert.ok(matched.structuredContent.issues.length >= 1, "[docs/guide/*.md] did not apply to its file");

    const unmatched = await scopedClient.callTool({
      name: "check_file",
      arguments: { path: path.join(root, "other.md") },
    });
    assert.notEqual(unmatched.isError, true, JSON.stringify(unmatched.content));
    assert.equal(unmatched.structuredContent.issues.length, 0, "a section applied to a file it does not match");
  } finally {
    await scopedClient.close();
  }
});

test("check_file rejects unsupported formats, including uppercase and image types", async () => {
  for (const name of ["a.adoc", "b.rst", "c.html", "d.docx", "E.DOCX", "f.png", "g.svg", "h.yml"]) {
    const filePath = path.join(workRoot, name);
    await fs.writeFile(filePath, "We utilize the tool.\n");
    const result = await client.callTool({ name: "check_file", arguments: { path: filePath } });
    assert.equal(errorCodeOf(result), "UNSUPPORTED_FORMAT", name);
  }
});

test("check_file handles a misleading extension without crashing the server", needsVale, async () => {
  const filePath = path.join(workRoot, "misleading.TXT");
  await fs.writeFile(filePath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x00, 0x7f]));
  const result = await client.callTool({ name: "check_file", arguments: { path: filePath } });
  assert.ok(typeof result.content?.[0]?.text === "string", JSON.stringify(result));
});

test("uppercase extensions outside the approved roots are still refused", async () => {
  await fs.writeFile(path.join(outsideRoot, "OUTSIDE.TXT"), "We utilize the tool.\n");
  const result = await client.callTool({
    name: "check_file",
    arguments: { path: path.join(outsideRoot, "OUTSIDE.TXT") },
  });
  assert.equal(errorCodeOf(result), "OUTSIDE_WORKSPACE");
});

test("without VALE_EXECUTABLE the server fails closed instead of using PATH", async () => {
  const noExe = await startServer({
    VALE_CONFIG_PATH: trustedIni,
    VALE_MCP_ALLOWED_ROOTS: workRoot,
    VALE_EXECUTABLE: "",
  });
  try {
    const filePath = path.join(workRoot, "no-exe.md");
    await fs.writeFile(filePath, "# Doc\n");
    const result = await noExe.callTool({ name: "check_file", arguments: { path: filePath } });
    assert.equal(result.isError, true);
    const denial = JSON.parse(result.content[0].text);
    assert.equal(denial.error_code, "EXECUTABLE_NOT_CONFIGURED");
    assert.equal(denial.vale_required, true);
    assert.match(denial.message, /does not search PATH/);
  } finally {
    await noExe.close();
  }
});

test("an invalid executable that cannot identify itself as Vale is refused", async () => {
  const base = path.dirname(trustedIni);
  const fakeDir = path.join(base, "fake-bin");
  await fs.mkdir(fakeDir, { recursive: true });
  const fakeExe = path.join(fakeDir, "vale.exe");
  await fs.writeFile(fakeExe, "not an executable Vale build");
  const substituted = await startServer({
    VALE_CONFIG_PATH: trustedIni,
    VALE_MCP_ALLOWED_ROOTS: workRoot,
    VALE_EXECUTABLE: fakeExe,
  });
  try {
    const filePath = path.join(workRoot, "substituted.md");
    await fs.writeFile(filePath, "# Doc\n");
    const result = await substituted.callTool({ name: "check_file", arguments: { path: filePath } });
    // Windows rejects a non-PE file at spawn (EXECUTION_FAILED); other platforms reach the version check.
    assert.ok(
      ["EXECUTABLE_NOT_TRUSTED", "EXECUTION_FAILED"].includes(errorCodeOf(result)),
      `unexpected error code: ${errorCodeOf(result)}`,
    );
  } finally {
    await substituted.close();
  }
});

test("check_file refuses a file over the byte limit before Vale runs", async () => {
  const filePath = path.join(workRoot, "oversized.md");
  await fs.writeFile(filePath, Buffer.alloc(10 * 1024 * 1024 + 1, "a"));
  const result = await client.callTool({ name: "check_file", arguments: { path: filePath } });
  assert.equal(errorCodeOf(result), "OUTPUT_LIMIT");
});

test("check_file and check_text refuse .xml in any case without running Vale", async () => {
  for (const name of ["x.xml", "X.XML", "x.Xml"]) {
    const filePath = path.join(workRoot, name);
    await fs.writeFile(filePath, "<topic/>\n");
    const result = await client.callTool({ name: "check_file", arguments: { path: filePath } });
    assert.equal(errorCodeOf(result), "UNSUPPORTED_FORMAT", name);
  }
  const textResult = await client.callTool({
    name: "check_text",
    arguments: { text: "<topic/>", text_file_ext: ".XML" },
  });
  assert.equal(errorCodeOf(textResult), "UNSUPPORTED_FORMAT");
});

