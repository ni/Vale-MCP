import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  APPROVED_VALE_VERSION,
  assertLintableExtension,
  assertTrustedConfig,
  clearExecutableCache,
  getConfiguredRoots,
  isWithin,
  parseTopLevelIni,
  parseValeVersion,
  resolveAuthorizedFile,
  resolveValeExecutable,
  assertTrustedConfigSettings,
  sha256File,
  ValeToolError,
  verifyApprovedVersion,
} from "../build/security.js";
import { checkText, interpretValeRun } from "../build/vale-runner.js";

async function tempDir(prefix) {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ValeToolError, `expected ValeToolError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function valeRun(stdout, stderr = "", exitCode = 0) {
  return { stdout, stderr, exitCode };
}

const FINDING = { Check: "Probe.Utilize", Line: 1, Message: "Use 'use'.", Severity: "warning" };

test("interpretValeRun returns per-file findings from Vale JSON", () => {
  const out = interpretValeRun(valeRun(JSON.stringify({ "a.md": [FINDING] })));
  assert.deepEqual(out, { "a.md": [FINDING] });
});

test("interpretValeRun merges concatenated JSON objects", () => {
  const stdout = `${JSON.stringify({ "a.md": [FINDING] })}\n${JSON.stringify({ "b.md": [] })}`;
  assert.deepEqual(interpretValeRun(valeRun(stdout)), { "a.md": [FINDING], "b.md": [] });
});

test("interpretValeRun treats clean {} output with exit 0 as no findings", () => {
  assert.deepEqual(interpretValeRun(valeRun("{}\n")), {});
});

test("interpretValeRun keeps error-level findings reported with exit 1", () => {
  const error = { ...FINDING, Severity: "error" };
  assert.deepEqual(interpretValeRun(valeRun(JSON.stringify({ "a.md": [error] }), "", 1)), {
    "a.md": [error],
  });
});

test("interpretValeRun reports E201 from stderr with empty stdout as EXECUTION_FAILED", () => {
  const stderr = JSON.stringify({ Line: 1, Path: "x.ini", Text: "The StylesPath 'x' doesn't exist.", Code: "E201" });
  assert.throws(
    () => interpretValeRun(valeRun("", stderr, 2)),
    (error) =>
      error instanceof ValeToolError &&
      error.code === "EXECUTION_FAILED" &&
      error.details?.vale_code === "E201" &&
      error.message.includes("doesn't exist")
  );
});

test("interpretValeRun reports a fatal stderr object even when stdout is {}", () => {
  const stderr = JSON.stringify({ Line: 0, Path: "", Text: "unclosed section", Code: "E100" });
  assert.throws(
    () => interpretValeRun(valeRun("{}", stderr, 2)),
    (error) => error instanceof ValeToolError && error.details?.vale_code === "E100"
  );
});

test("interpretValeRun fails on malformed JSON and on exit codes above 1 without a fatal object", () => {
  assert.throws(
    () => interpretValeRun(valeRun("{ not json")),
    (error) => error instanceof ValeToolError && error.code === "EXECUTION_FAILED"
  );
  assert.throws(
    () => interpretValeRun(valeRun("{}", "plain failure text", 3)),
    (error) => error instanceof ValeToolError && error.code === "EXECUTION_FAILED"
  );
});

test("interpretValeRun rejects exit codes above 1 even when stdout is valid findings JSON", () => {
  const stdout = JSON.stringify({ "a.md": [FINDING] });
  assert.throws(
    () => interpretValeRun(valeRun(stdout, "", 2)),
    (error) => error instanceof ValeToolError && error.code === "EXECUTION_FAILED"
  );
});

test("interpretValeRun treats a null exit code (signal termination) as EXECUTION_FAILED, not lint results", () => {
  const stdout = JSON.stringify({ "a.md": [FINDING] });
  assert.throws(
    () => interpretValeRun(valeRun(stdout, "", null)),
    (error) => error instanceof ValeToolError && error.code === "EXECUTION_FAILED"
  );
  assert.throws(
    () => interpretValeRun(valeRun("{}", "killed by SIGKILL", null)),
    (error) =>
      error instanceof ValeToolError &&
      error.code === "EXECUTION_FAILED" &&
      error.message.includes("killed by SIGKILL")
  );
});

test("interpretValeRun reports a fatal stderr object with a null exit code as EXECUTION_FAILED", () => {
  const stderr = JSON.stringify({ Line: 0, Path: "", Text: "unclosed section", Code: "E100" });
  assert.throws(
    () => interpretValeRun(valeRun(JSON.stringify({ "a.md": [FINDING] }), stderr, null)),
    (error) => error instanceof ValeToolError && error.details?.vale_code === "E100"
  );
});

test("isWithin rejects sibling directories that share a prefix", () => {
  assert.equal(isWithin("/root/dev", "/root/dev/a.md", "linux"), true);
  assert.equal(isWithin("/root/dev", "/root/dev2/a.md", "linux"), false);
  assert.equal(isWithin("C:\\dev", "c:\\DEV\\docs\\a.md", "win32"), true);
});

test("isWithin applies Windows rules on any host platform", () => {
  assert.equal(isWithin("C:\\dev", "D:\\dev\\a.md", "win32"), false, "a different drive is outside");
  assert.equal(isWithin("C:\\dev", "C:\\dev2\\a.md", "win32"), false, "a sibling with a shared prefix is outside");
  assert.equal(isWithin("C:\\dev", "C:\\dev\\..\\x.md", "win32"), false, "traversal is outside");
  assert.equal(isWithin("C:\\dev", "C:/dev/docs/a.md", "win32"), true, "forward slashes are accepted");
  assert.equal(isWithin("\\\\server\\share\\dev", "\\\\server\\share\\dev\\a.md", "win32"), true);
  assert.equal(isWithin("\\\\server\\share\\dev", "\\\\server\\other\\dev\\a.md", "win32"), false);
});

test("isWithin uses POSIX rules for POSIX paths and is case-sensitive there", () => {
  assert.equal(isWithin("/root/dev", "/root/dev/../x.md", "linux"), false);
  assert.equal(isWithin("/root/dev", "/root/DEV/a.md", "linux"), false);
});

test("getConfiguredRoots rejects relative VALE_MCP_ALLOWED_ROOTS entries", () => {
  assert.throws(() => getConfiguredRoots({ VALE_MCP_ALLOWED_ROOTS: "relative/dir" }, "linux"));
});

test("resolveAuthorizedFile accepts a lintable file in an approved root and rejects escapes", async () => {
  const root = await tempDir("vale-root-");
  const outside = await tempDir("vale-outside-");
  try {
    await fs.writeFile(path.join(root, "good.MD"), "# Title\n");
    await fs.writeFile(path.join(outside, "secret.md"), "# Secret\n");
    const env = { VALE_MCP_ALLOWED_ROOTS: root };

    const resolved = await resolveAuthorizedFile(path.join(root, "good.MD"), { env });
    assert.equal(path.basename(resolved), "good.MD");

    await expectCode(
      resolveAuthorizedFile(path.join(root, "..", path.basename(outside), "secret.md"), { env }),
      "OUTSIDE_WORKSPACE"
    );
    await expectCode(resolveAuthorizedFile(path.join(root, "bad\0name.md"), { env }), "INVALID_INPUT");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("assertLintableExtension accepts approved formats in any case and rejects the rest", () => {
  for (const ext of [".md", ".DITA", ".ditamap", ".Txt", ".TXT"]) {
    assert.doesNotThrow(() => assertLintableExtension(ext, "test"), ext);
  }
  for (const ext of [".xml", ".XML", ".Xml", ".xMl", ".adoc", ".rst", ".html", ".docx", ".PNG", ".svg", ".yml", ""]) {
    assert.throws(
      () => assertLintableExtension(ext, "test"),
      (error) => error instanceof ValeToolError && error.code === "UNSUPPORTED_FORMAT",
      ext
    );
  }
});

test("resolveAuthorizedFile rejects extensions Vale cannot lint", async () => {
  const root = await tempDir("vale-ext-");
  try {
    await fs.writeFile(path.join(root, "notes.docx"), "PK\u0003\u0004 not text\n");
    await expectCode(
      resolveAuthorizedFile(path.join(root, "notes.docx"), { env: { VALE_MCP_ALLOWED_ROOTS: root } }),
      "UNSUPPORTED_FORMAT"
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("resolveAuthorizedFile treats shell metacharacters in names as plain file names", async () => {
  const root = await tempDir("vale-meta-");
  try {
    await expectCode(
      resolveAuthorizedFile(path.join(root, "inj & whoami ; $(x).md"), {
        env: { VALE_MCP_ALLOWED_ROOTS: root },
      }),
      "FILE_NOT_FOUND"
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("resolveAuthorizedFile rejects a symlink that points outside the approved roots", async (t) => {
  const root = await tempDir("vale-link-root-");
  const outside = await tempDir("vale-link-out-");
  try {
    await fs.writeFile(path.join(outside, "target.md"), "# Target\n");
    try {
      await fs.symlink(path.join(outside, "target.md"), path.join(root, "link.md"), "file");
    } catch (error) {
      t.skip(`symlink creation not permitted here (${error.code})`);
      return;
    }
    await expectCode(
      resolveAuthorizedFile(path.join(root, "link.md"), { env: { VALE_MCP_ALLOWED_ROOTS: root } }),
      "OUTSIDE_WORKSPACE"
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("assertTrustedConfig only accepts omitted or matching config paths", async () => {
  const dir = await tempDir("vale-cfg-");
  try {
    const trusted = path.join(dir, ".vale.ini");
    const other = path.join(dir, "other.ini");
    await fs.writeFile(trusted, "StylesPath = styles\n");
    await fs.writeFile(other, "StylesPath = styles\n");

    assert.equal(await assertTrustedConfig(undefined, trusted), trusted);
    assert.equal(await assertTrustedConfig(trusted, trusted), trusted);
    await expectCode(assertTrustedConfig(other, trusted), "CONFIG_NOT_PERMITTED");
    await expectCode(assertTrustedConfig(undefined, undefined), "NO_TRUSTED_CONFIG");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parseTopLevelIni ignores keys in other sections and reports [default] keys", () => {
  const scoped = parseTopLevelIni("StylesPath = styles\n[*.md]\nStylesPath = evil\nPackages = Evil\n");
  assert.equal(scoped.stylesPath, "styles");
  assert.deepEqual(scoped.packages, []);
  assert.deepEqual(scoped.defaultSectionKeys, []);

  assert.deepEqual(parseTopLevelIni("[DEFAULT]\nStylesPath = evil\n").defaultSectionKeys, ["stylespath"]);
  assert.deepEqual(parseTopLevelIni("[default]\nPackages = Evil\n").defaultSectionKeys, ["packages"]);
});

test("assertTrustedConfigSettings refuses [default] overrides of global keys", async () => {
  const dir = await tempDir("vale-default-");
  try {
    const configPath = path.join(dir, ".vale.ini");
    for (const ini of [
      "StylesPath = styles\n[DEFAULT]\nStylesPath = evilstyles\n",
      "StylesPath = styles\n[default]\nPackages = Microsoft\n",
    ]) {
      await fs.writeFile(configPath, ini);
      await expectCode(assertTrustedConfigSettings(configPath), "CONFIG_NOT_PERMITTED");
    }
    await fs.writeFile(configPath, "StylesPath = styles\n[*.md]\nBasedOnStyles = Vale\n");
    await assertTrustedConfigSettings(configPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("resolveValeExecutable fails closed when VALE_EXECUTABLE is unset or empty", async () => {
  clearExecutableCache();
  await expectCode(resolveValeExecutable({}), "EXECUTABLE_NOT_CONFIGURED");
  clearExecutableCache();
  await expectCode(resolveValeExecutable({ VALE_EXECUTABLE: "  " }), "EXECUTABLE_NOT_CONFIGURED");
});

test("resolveValeExecutable rejects relative, missing, misnamed, and directory executables", async () => {
  const dir = await tempDir("vale-exe-");
  try {
    const misnamed = path.join(dir, "notvale.exe");
    await fs.writeFile(misnamed, "fake vale");
    const env = (exe) => ({ VALE_EXECUTABLE: exe });

    clearExecutableCache();
    await expectCode(resolveValeExecutable(env("vale.exe")), "EXECUTABLE_NOT_TRUSTED");
    clearExecutableCache();
    await expectCode(resolveValeExecutable(env(path.join(dir, "missing", "vale.exe"))), "EXECUTABLE_NOT_TRUSTED");
    clearExecutableCache();
    await expectCode(resolveValeExecutable(env(misnamed)), "EXECUTABLE_NOT_TRUSTED");
    clearExecutableCache();
    await expectCode(resolveValeExecutable(env(dir)), "EXECUTABLE_NOT_TRUSTED");
  } finally {
    clearExecutableCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("resolveValeExecutable accepts an absolute vale.exe in any letter case and reports its hash", async () => {
  const dir = await tempDir("vale-exe-ok-");
  try {
    const exe = path.join(dir, "VALE.EXE");
    await fs.writeFile(exe, "fake vale build");
    clearExecutableCache();
    const resolved = await resolveValeExecutable({ VALE_EXECUTABLE: exe });
    assert.equal(resolved.command, await fs.realpath(exe));
    assert.equal(resolved.sha256, await sha256File(exe));
  } finally {
    clearExecutableCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a failed executable resolution is not cached as a success", async () => {
  const dir = await tempDir("vale-exe-retry-");
  try {
    const exe = path.join(dir, "vale");
    await fs.writeFile(exe, "fake vale");
    clearExecutableCache();
    await expectCode(resolveValeExecutable({ VALE_EXECUTABLE: path.join(dir, "missing", "vale") }), "EXECUTABLE_NOT_TRUSTED");
    const resolved = await resolveValeExecutable({ VALE_EXECUTABLE: exe });
    assert.equal(resolved.command, await fs.realpath(exe));
  } finally {
    clearExecutableCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parseValeVersion accepts only Vale version output", () => {
  assert.equal(parseValeVersion("vale version 3.29.0\n"), "3.29.0");
  assert.throws(() => parseValeVersion("some other tool 1.0.0"), (error) => error.code === "EXECUTABLE_NOT_TRUSTED");
  assert.throws(() => parseValeVersion(""), ValeToolError);
});

test("verifyApprovedVersion accepts only the approved Vale version", () => {
  assert.equal(APPROVED_VALE_VERSION, "3.29.0");
  assert.doesNotThrow(() => verifyApprovedVersion("3.29.0"));
  assert.throws(() => verifyApprovedVersion("3.28.0"), (error) => error.code === "EXECUTABLE_NOT_TRUSTED");
  assert.throws(() => verifyApprovedVersion("3.30.0"), (error) => error.code === "EXECUTABLE_NOT_TRUSTED");
});

test("checkText refuses text over the byte limit, counting multibyte characters as bytes", async () => {
  // 3,500,000 euro signs are 10,500,000 UTF-8 bytes, over the 10 MiB limit.
  await expectCode(checkText("€".repeat(3_500_000), ".md", {}), "OUTPUT_LIMIT");
});
