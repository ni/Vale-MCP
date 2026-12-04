import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  APPROVED_VALE_VERSION,
  assertLintableExtension,
  assertPackageSource,
  assertTrustedConfig,
  buildSyncPlan,
  clearExecutableCache,
  findNestedPackageConfigs,
  getConfiguredRoots,
  isWithin,
  parseTopLevelIni,
  parseValeVersion,
  resolveAuthorizedFile,
  resolveStylesDirectory,
  resolveValeExecutable,
  assertTrustedConfigSettings,
  sha256File,
  ValeToolError,
  verifyApprovedVersion,
} from "../build/security.js";
import { checkText } from "../build/vale-runner.js";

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
  for (const ext of [".md", ".DITA", ".ditamap", ".Xml", ".TXT"]) {
    assert.doesNotThrow(() => assertLintableExtension(ext, "test"), ext);
  }
  for (const ext of [".adoc", ".rst", ".html", ".docx", ".PNG", ".svg", ".yml", ""]) {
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

test("assertPackageSource accepts bare names and credential-free https sources only", () => {
  assert.doesNotThrow(() => assertPackageSource("Microsoft"));
  assert.doesNotThrow(() => assertPackageSource("NI"));
  assert.doesNotThrow(() =>
    assertPackageSource("https://packages.example.internal/vale/ni.zip#sha256:" + "a".repeat(64))
  );

  assert.throws(() => assertPackageSource("C:\\packages\\local.zip"), ValeToolError);
  assert.throws(() => assertPackageSource("../escape"), ValeToolError);
  assert.throws(() => assertPackageSource("http://packages.example.internal/x.zip"), ValeToolError);
  assert.throws(
    () => assertPackageSource("https://user:pw@packages.example.internal/vale/x.zip"),
    ValeToolError
  );
  assert.throws(
    () => assertPackageSource("https://packages.example.internal/x.zip#md5:abc"),
    ValeToolError
  );
});

test("buildSyncPlan uses only the Packages key of the supplied config and writes nowhere else", async () => {
  const dir = await tempDir("vale-plan-");
  try {
    const configPath = path.join(dir, ".vale.ini");
    const ini = "StylesPath = styles\nPackages = Microsoft, NI\n\n[*.md]\nBasedOnStyles = Vale\n";
    const plan = await buildSyncPlan(configPath, async () => ini);
    assert.deepEqual(plan.packages, ["Microsoft", "NI"]);
    assert.equal(plan.stylesDirectory, path.join(await fs.realpath(dir), "styles"));

    await expectCode(
      buildSyncPlan(configPath, async () => "StylesPath = ../escape\nPackages = Microsoft\n"),
      "DESTINATION_NOT_APPROVED"
    );
    await expectCode(
      buildSyncPlan(configPath, async () => "StylesPath = styles\nPackages = https://u:p@evil.example/x.zip\n"),
      "PACKAGE_NOT_APPROVED"
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("buildSyncPlan refuses bare package names that a local file or directory would shadow", async () => {
  const dir = await tempDir("vale-shadow-");
  try {
    const configPath = path.join(dir, ".vale.ini");
    const ini = "StylesPath = styles\nPackages = Microsoft\n";
    await fs.mkdir(path.join(dir, "Microsoft"));
    await expectCode(buildSyncPlan(configPath, async () => ini), "PACKAGE_NOT_APPROVED");
    await fs.rm(path.join(dir, "Microsoft"), { recursive: true });
    await fs.writeFile(path.join(dir, "Microsoft.zip"), "");
    await expectCode(buildSyncPlan(configPath, async () => ini), "PACKAGE_NOT_APPROVED");
    await fs.rm(path.join(dir, "Microsoft.zip"));
    await buildSyncPlan(configPath, async () => ini);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("findNestedPackageConfigs flags nested configurations that request packages", async () => {
  const styles = await tempDir("vale-nested-");
  try {
    const nested = path.join(styles, ".vale-config");
    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested, "1-Plain.ini"), "[*]\nBasedOnStyles = Plain\n");
    assert.deepEqual(await findNestedPackageConfigs(styles), []);
    await fs.writeFile(path.join(nested, "2-Deep.ini"), "Packages = Other\n");
    assert.deepEqual(await findNestedPackageConfigs(styles), ["2-Deep.ini"]);
  } finally {
    await fs.rm(styles, { recursive: true, force: true });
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

test("buildSyncPlan and assertTrustedConfigSettings refuse [default] overrides of global keys", async () => {
  const dir = await tempDir("vale-default-");
  try {
    const configPath = path.join(dir, ".vale.ini");
    for (const ini of [
      "StylesPath = styles\n[DEFAULT]\nStylesPath = evilstyles\n",
      "StylesPath = styles\n[default]\nPackages = Microsoft\n",
    ]) {
      await expectCode(buildSyncPlan(configPath, async () => ini), "CONFIG_NOT_PERMITTED");
    }
    await fs.writeFile(configPath, "StylesPath = styles\n[Default]\nStylesPath = evil\n");
    await expectCode(assertTrustedConfigSettings(configPath), "CONFIG_NOT_PERMITTED");
    await fs.writeFile(configPath, "StylesPath = styles\n[*.md]\nBasedOnStyles = Vale\n");
    await assertTrustedConfigSettings(configPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("resolveStylesDirectory keeps the styles directory inside the config directory", async () => {
  const dir = await tempDir("vale-styles-");
  try {
    const inside = await resolveStylesDirectory(dir, "styles");
    assert.equal(inside, path.join(dir, "styles"));
    await expectCode(resolveStylesDirectory(dir, path.join("..", "escape")), "DESTINATION_NOT_APPROVED");
    await expectCode(resolveStylesDirectory(dir, path.resolve(os.tmpdir(), "elsewhere")), "DESTINATION_NOT_APPROVED");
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
