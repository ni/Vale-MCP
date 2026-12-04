import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyIntegrity, writeIntegrityManifest } from "../build/integrity.js";

async function buildFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vale-integrity-"));
  await fs.writeFile(path.join(dir, "index.js"), "console.log('a');\n");
  await fs.mkdir(path.join(dir, "sub"));
  await fs.writeFile(path.join(dir, "sub", "helper.js"), "export const b = 2;\n");
  await writeIntegrityManifest(dir);
  return dir;
}

test("verifyIntegrity passes for an untouched build directory", async () => {
  const dir = await buildFixture();
  try {
    const result = await verifyIntegrity(dir);
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(result.checked, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("verifyIntegrity reports modified, missing, and unlisted files", async () => {
  const dir = await buildFixture();
  try {
    await fs.writeFile(path.join(dir, "index.js"), "console.log('tampered');\n");
    await fs.rm(path.join(dir, "sub", "helper.js"));
    await fs.writeFile(path.join(dir, "extra.js"), "export {};\n");

    const result = await verifyIntegrity(dir);
    assert.equal(result.ok, false);
    const text = result.problems.join("\n");
    assert.match(text, /index\.js/);
    assert.match(text, /helper\.js/);
    assert.match(text, /extra\.js/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
