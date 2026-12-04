// NI-ONLY: path, configuration, executable, and vale_sync policy enforcement.

import * as fs from "fs/promises";
import { createHash } from "crypto";
import * as path from "path";

export type ValeErrorCode =
  | "INVALID_INPUT"
  | "OUTSIDE_WORKSPACE"
  | "FILE_NOT_FOUND"
  | "NOT_A_FILE"
  | "UNSUPPORTED_FORMAT"
  | "NO_TRUSTED_CONFIG"
  | "CONFIG_NOT_PERMITTED"
  | "EXECUTABLE_NOT_CONFIGURED"
  | "EXECUTABLE_NOT_TRUSTED"
  | "EXECUTION_FAILED"
  | "TIMEOUT"
  | "OUTPUT_LIMIT"
  | "PACKAGE_NOT_APPROVED"
  | "DESTINATION_NOT_APPROVED";

/**
 * Error with a stable code. Tool handlers return these as structured JSON.
 */
export class ValeToolError extends Error {
  readonly code: ValeErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ValeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ValeToolError";
    this.code = code;
    this.details = details;
  }

  toJSON(): Record<string, unknown> {
    return {
      error_code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export const DEFAULT_WINDOWS_ROOT = "C:\\dev";

/** Extensions Vale can lint natively or with an installed external converter. */
/**
 * Extensions Vale can lint natively with the approved configuration.
 * .ditamap is linted only when the trusted config has a [*.ditamap] section and maps
 * ditamap = html in [formats]; without that section Vale reports no checks.
 */
export const LINTABLE_EXTENSIONS: readonly string[] = [
  ".md",
  ".dita",
  ".ditamap",
  ".xml",
  ".txt",
];

/** Largest file, in bytes, read into memory to lint an uppercase-extension file. */
export const MAX_LINT_SOURCE_BYTES = 10 * 1024 * 1024;

/** Permitted input types that this server refuses, with the reason for each. */
const UNSUPPORTED_EXTENSION_REASONS: Record<string, string> = {
  ".adoc":
    "AsciiDoc needs the asciidoctor converter to produce text Vale can read. This server does not install or run converters.",
  ".rst":
    "reStructuredText needs the rst2html converter to produce text Vale can read. This server does not install or run converters.",
  ".html":
    "The approved Vale configuration has no [*.html] section, so HTML files would pass without any rule checks.",
  ".docx":
    "Word files are zip archives that Vale cannot read directly. Extracting text needs a converter or a zip reader, which is not approved yet.",
  ".png":
    "PNG images contain no text that Vale can read. Extracting text would require OCR or another external converter, which this server does not use.",
  ".svg":
    "SVG has no Vale handler. Extracting text would require an external converter, which this server does not use.",
  ".yml":
    "YAML is not a native Vale format. Vale would lint it as plain text and report misleading results.",
  ".yaml":
    "YAML is not a native Vale format. Vale would lint it as plain text and report misleading results.",
};

export function getExtension(filePath: string): string {
  return path.extname(filePath).toLowerCase();
}

/**
 * Throws UNSUPPORTED_FORMAT unless the extension is one Vale can lint.
 * Matching is case-insensitive.
 */
export function assertLintableExtension(extension: string, label: string): void {
  const normalized = extension.toLowerCase();
  if (LINTABLE_EXTENSIONS.includes(normalized)) {
    return;
  }
  const reason =
    UNSUPPORTED_EXTENSION_REASONS[normalized] ??
    `The extension "${normalized || "(none)"}" is not in the list of supported extensions.`;
  throw new ValeToolError("UNSUPPORTED_FORMAT", `${label}: ${reason}`, {
    extension: normalized || null,
    supported_extensions: LINTABLE_EXTENSIONS,
  });
}

const caseFold = (value: string, platform: NodeJS.Platform): string =>
  platform === "win32" ? value.toLowerCase() : value;

/** True when target is root or lies beneath it. Both paths must be absolute. */
export function isWithin(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const relative = path.relative(caseFold(root, platform), caseFold(target, platform));
  if (relative === "") {
    return true;
  }
  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Returns the approved workspace roots: C:\dev on Windows by default, plus any
 * absolute paths listed in VALE_MCP_ALLOWED_ROOTS (separated by the platform
 * path delimiter).
 */
export function getConfiguredRoots(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const roots: string[] = platform === "win32" ? [DEFAULT_WINDOWS_ROOT] : [];
  for (const entry of (env.VALE_MCP_ALLOWED_ROOTS ?? "").split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    if (!path.isAbsolute(trimmed)) {
      throw new Error(`VALE_MCP_ALLOWED_ROOTS entries must be absolute paths: "${trimmed}"`);
    }
    roots.push(path.resolve(trimmed));
  }
  return roots;
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

/**
 * Resolves a caller-supplied path to a canonical file inside an approved root.
 * Rejects NUL bytes, paths outside the roots (after resolving "..", symlinks,
 * and junctions), non-files, and extensions Vale cannot lint.
 * Returns the canonical path.
 */
export async function resolveAuthorizedFile(
  requestedPath: unknown,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}
): Promise<string> {
  const platform = options.platform ?? process.platform;
  if (typeof requestedPath !== "string" || requestedPath.length === 0) {
    throw new ValeToolError("INVALID_INPUT", "A file path is required.");
  }
  if (requestedPath.includes("\0")) {
    throw new ValeToolError("INVALID_INPUT", "The file path contains a NUL character.");
  }

  const absolutePath = path.resolve(options.cwd ?? process.cwd(), requestedPath);
  const roots = getConfiguredRoots(options.env, platform);
  const outsideMessage =
    "The file is outside the approved workspace roots. Approved roots are C:\\dev by default and any entries in VALE_MCP_ALLOWED_ROOTS.";

  // Lexical check first so paths outside the roots are rejected without probing the filesystem.
  if (!roots.some((root) => isWithin(root, absolutePath, platform))) {
    throw new ValeToolError("OUTSIDE_WORKSPACE", outsideMessage, { roots });
  }

  const realRoots: string[] = [];
  for (const root of roots) {
    const realRoot = await realpathOrNull(root);
    if (realRoot) {
      realRoots.push(realRoot);
    }
  }

  const realPath = await realpathOrNull(absolutePath);
  if (!realPath) {
    throw new ValeToolError("FILE_NOT_FOUND", `File not found: ${absolutePath}`);
  }
  if (!realRoots.some((root) => isWithin(root, realPath, platform))) {
    throw new ValeToolError("OUTSIDE_WORKSPACE", outsideMessage, {
      reason: "The path resolves through a symlink or junction to a location outside the approved roots.",
    });
  }

  const stat = await fs.stat(realPath);
  if (!stat.isFile()) {
    throw new ValeToolError("NOT_A_FILE", `Not a regular file: ${realPath}`);
  }

  assertLintableExtension(getExtension(realPath), `Cannot lint ${path.basename(realPath)}`);
  return realPath;
}

/**
 * Checks that a caller-supplied config path, if any, is the trusted config.
 * Callers cannot select another configuration.
 */
export async function assertTrustedConfig(
  callerConfigPath: string | undefined,
  trustedConfigPath: string | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  if (!trustedConfigPath) {
    throw new ValeToolError(
      "NO_TRUSTED_CONFIG",
      "No trusted Vale configuration is available. Set VALE_CONFIG_PATH to an approved .vale.ini, or start the server from a directory that contains one."
    );
  }
  if (callerConfigPath === undefined || callerConfigPath === "") {
    return trustedConfigPath;
  }
  const requestedReal = await realpathOrNull(path.resolve(callerConfigPath));
  const trustedReal = await realpathOrNull(trustedConfigPath);
  if (!requestedReal || !trustedReal || caseFold(requestedReal, platform) !== caseFold(trustedReal, platform)) {
    throw new ValeToolError(
      "CONFIG_NOT_PERMITTED",
      "config_path must be omitted or match the trusted Vale configuration. Callers cannot select another configuration.",
      { trusted_config: trustedConfigPath }
    );
  }
  return trustedConfigPath;
}

/**
 * vale_sync package list comes only from the trusted .vale.ini. This check
 * validates the shape of each entry: a bare Vale package name, or an https URL
 * without credentials whose optional fragment is a sha256 pin. Local paths and
 * other schemes are rejected.
 */
export function assertPackageSource(entry: string): void {
  if (/^https:\/\//i.test(entry)) {
    const hashIndex = entry.indexOf("#");
    const base = hashIndex >= 0 ? entry.slice(0, hashIndex) : entry;
    const fragment = hashIndex >= 0 ? entry.slice(hashIndex + 1) : undefined;
    if (fragment !== undefined && !/^sha256:[0-9a-f]{64}$/i.test(fragment)) {
      throw new ValeToolError("PACKAGE_NOT_APPROVED", `Package URL has an unsupported fragment: ${entry}`);
    }
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      throw new ValeToolError("PACKAGE_NOT_APPROVED", `Package URL is not valid: ${entry}`);
    }
    if (url.username || url.password) {
      throw new ValeToolError("PACKAGE_NOT_APPROVED", "Package URLs must not contain credentials.");
    }
    return;
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry)) {
    throw new ValeToolError(
      "PACKAGE_NOT_APPROVED",
      `Local paths and non-https package sources are not permitted: ${entry}`
    );
  }
}

export interface TopLevelIniSettings {
  packages: string[];
  stylesPath?: string;
}

/**
 * Reads Packages and StylesPath from the global (pre-section) part of a
 * .vale.ini. Inline comments are removed only when "#" follows whitespace,
 * so "#sha256:" fragments survive.
 */
export function parseTopLevelIni(iniText: string): TopLevelIniSettings {
  const packages: string[] = [];
  let stylesPath: string | undefined;

  for (const rawLine of iniText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) {
      continue;
    }
    if (line.startsWith("[")) {
      break;
    }
    const match = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1].toLowerCase();
    const value = match[2].replace(/\s+#.*$/, "").trim();
    if (key === "packages") {
      packages.push(...value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0));
    } else if (key === "stylespath") {
      stylesPath = value;
    }
  }

  return { packages, stylesPath };
}

/**
 * Resolves StylesPath and checks that it stays inside the config directory.
 * Works for paths that do not exist yet by resolving the nearest existing ancestor.
 */
export async function resolveStylesDirectory(configDirReal: string, stylesPath: string | undefined): Promise<string> {
  const candidate = path.resolve(configDirReal, stylesPath ?? "styles");
  let probe = candidate;
  let existingReal: string | null = null;
  while (existingReal === null) {
    existingReal = await realpathOrNull(probe);
    if (existingReal === null) {
      const parent = path.dirname(probe);
      if (parent === probe) {
        break;
      }
      probe = parent;
    }
  }
  const resolved = existingReal
    ? path.join(existingReal, path.relative(probe, candidate))
    : candidate;

  if (!isWithin(configDirReal, resolved)) {
    throw new ValeToolError(
      "DESTINATION_NOT_APPROVED",
      "StylesPath resolves outside the directory of the trusted Vale configuration. Style sync may only write inside that directory.",
      { styles_path: resolved, config_directory: configDirReal }
    );
  }
  return resolved;
}

export interface SyncPlan {
  configPath: string;
  configDirectory: string;
  stylesDirectory: string;
  packages: string[];
}

/**
 * Builds a vale sync plan from the trusted configuration. Validates every package
 * source and the StylesPath destination before anything is downloaded.
 */
export async function buildSyncPlan(
  trustedConfigPath: string,
  readConfig: (filePath: string) => Promise<string>
): Promise<SyncPlan> {
  const configPath = path.resolve(trustedConfigPath);
  const settings = parseTopLevelIni(await readConfig(configPath));
  for (const entry of settings.packages) {
    assertPackageSource(entry);
  }
  const configDirectory = (await fs.realpath(path.dirname(configPath)));
  const stylesDirectory = await resolveStylesDirectory(configDirectory, settings.stylesPath);
  return {
    configPath,
    configDirectory,
    stylesDirectory,
    packages: settings.packages,
  };
}

/**
 * The Vale version this server is approved to run. It matches the Chocolatey
 * package `vale` 3.29.0. Other versions are rejected before any lint or sync.
 */
export const APPROVED_VALE_VERSION = "3.29.0";

export interface ResolvedValeExecutable {
  command: string;
  /** Informational only. Reported by vale_status; it is not a configured gate. */
  sha256: string;
}

let executableCache: Promise<ResolvedValeExecutable> | undefined;

/**
 * Returns the configured Vale executable. There is no PATH fallback: the server
 * fails closed unless VALE_EXECUTABLE names an absolute file called vale or vale.exe.
 * The version is verified separately (see verifyApprovedVersion). Callers never
 * choose the executable.
 */
export function resolveValeExecutable(env: NodeJS.ProcessEnv = process.env): Promise<ResolvedValeExecutable> {
  executableCache ??= resolveValeExecutableUncached(env).catch((error: unknown) => {
    executableCache = undefined;
    throw error;
  });
  return executableCache;
}

async function resolveValeExecutableUncached(env: NodeJS.ProcessEnv): Promise<ResolvedValeExecutable> {
  const configured = env.VALE_EXECUTABLE?.trim();
  if (!configured) {
    throw new ValeToolError(
      "EXECUTABLE_NOT_CONFIGURED",
      `VALE_EXECUTABLE is not set. Set it to the absolute path of the approved Vale ${APPROVED_VALE_VERSION} executable.`
    );
  }
  if (!path.isAbsolute(configured)) {
    throw new ValeToolError("EXECUTABLE_NOT_TRUSTED", "VALE_EXECUTABLE must be an absolute path.");
  }
  const real = await realpathOrNull(configured);
  if (!real || !(await fs.stat(real)).isFile()) {
    throw new ValeToolError("EXECUTABLE_NOT_TRUSTED", `VALE_EXECUTABLE does not point to a file: ${configured}`);
  }
  if (!VALE_EXECUTABLE_NAMES.has(path.basename(real).toLowerCase())) {
    throw new ValeToolError("EXECUTABLE_NOT_TRUSTED", "VALE_EXECUTABLE must point to a file named vale or vale.exe.");
  }
  return { command: real, sha256: await sha256File(real) };
}

const VALE_EXECUTABLE_NAMES = new Set(["vale", "vale.exe"]);

/**
 * Checks that --version output identifies Vale and returns the normalized version.
 * Throws EXECUTABLE_NOT_TRUSTED when the output is not Vale version output.
 */
export function parseValeVersion(output: string): string {
  const match = /^vale version (\d+\.\d+\.\d+)\s*$/im.exec(output.trim());
  if (!match) {
    throw new ValeToolError("EXECUTABLE_NOT_TRUSTED", "The executable did not identify itself as Vale.", {
      output: output.trim().slice(0, 200),
    });
  }
  return match[1];
}

/** Throws EXECUTABLE_NOT_TRUSTED unless the reported version is APPROVED_VALE_VERSION. */
export function verifyApprovedVersion(reportedVersion: string): void {
  if (reportedVersion !== APPROVED_VALE_VERSION) {
    throw new ValeToolError(
      "EXECUTABLE_NOT_TRUSTED",
      `Vale ${reportedVersion} is not the approved version ${APPROVED_VALE_VERSION}.`,
      { reported_version: reportedVersion, approved_version: APPROVED_VALE_VERSION }
    );
  }
}

/** Clears the cached executable resolution (used by tests). */
export function clearExecutableCache(): void {
  executableCache = undefined;
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await fs.readFile(filePath));
  return hash.digest("hex");
}
