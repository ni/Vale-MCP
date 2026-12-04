// NI-ONLY: verifies compiled output against build/integrity.json. The manifest
// is not a signature. The release artifact checksum is the external control.

import * as fs from "fs/promises";
import * as path from "path";
import { createHash } from "crypto";
import { fileURLToPath } from "url";

export const INTEGRITY_MANIFEST_NAME = "integrity.json";

export interface IntegrityManifest {
  algorithm: "sha256";
  files: Record<string, string>;
}

export interface IntegrityResult {
  ok: boolean;
  checked: number;
  problems: string[];
}

/** build/ next to this compiled file. */
export function defaultBuildDirectory(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

async function sha256(filePath: string): Promise<string> {
  return createHash("sha256").update(await fs.readFile(filePath)).digest("hex");
}

async function listJavaScript(directory: string, prefix = ""): Promise<string[]> {
  const entries = await fs.readdir(path.join(directory, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listJavaScript(directory, relative)));
    } else if (entry.name.endsWith(".js") && relative !== INTEGRITY_MANIFEST_NAME) {
      files.push(relative);
    }
  }
  return files.sort();
}

/**
 * Writes a manifest of SHA-256 hashes for every .js file under buildDir.
 * Called by scripts/write-integrity-manifest.mjs after tsc.
 */
export async function writeIntegrityManifest(buildDir: string): Promise<IntegrityManifest> {
  const files: Record<string, string> = {};
  for (const relative of await listJavaScript(buildDir)) {
    files[relative] = await sha256(path.join(buildDir, relative));
  }
  const manifest: IntegrityManifest = { algorithm: "sha256", files };
  await fs.writeFile(path.join(buildDir, INTEGRITY_MANIFEST_NAME), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

/** Compares build output with the manifest. Reports missing, changed, and unlisted files. */
export async function verifyIntegrity(buildDir: string = defaultBuildDirectory()): Promise<IntegrityResult> {
  const problems: string[] = [];
  let manifest: IntegrityManifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(buildDir, INTEGRITY_MANIFEST_NAME), "utf8")) as IntegrityManifest;
  } catch {
    return { ok: false, checked: 0, problems: [`Missing or unreadable ${INTEGRITY_MANIFEST_NAME} in ${buildDir}`] };
  }
  if (manifest.algorithm !== "sha256" || typeof manifest.files !== "object" || manifest.files === null) {
    return { ok: false, checked: 0, problems: ["Manifest format is not recognized"] };
  }

  for (const [relative, expected] of Object.entries(manifest.files)) {
    if (relative.includes("..") || path.isAbsolute(relative)) {
      problems.push(`Invalid manifest entry: ${relative}`);
      continue;
    }
    try {
      const actual = await sha256(path.join(buildDir, relative));
      if (actual !== expected) {
        problems.push(`Hash mismatch: ${relative}`);
      }
    } catch {
      problems.push(`Missing file: ${relative}`);
    }
  }

  const onDisk = await listJavaScript(buildDir);
  for (const relative of onDisk) {
    if (!(relative in manifest.files)) {
      problems.push(`File not in manifest: ${relative}`);
    }
  }

  return { ok: problems.length === 0, checked: Object.keys(manifest.files).length, problems };
}
