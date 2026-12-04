// NI-ONLY: Vale execution uses argument arrays (no shell), a restricted
// environment, timeouts, and an output cap. Callers never choose the config,
// executable, or sync destination; see security.ts.

import { spawn } from "child_process";
import * as fs from "fs/promises";
import * as path from "path";
import {
  ValeRawOutput,
  ValeIssue,
  NormalizedValeIssue,
  ValeSummary,
  CheckFileResult,
} from "./types.js";
import {
  MAX_LINT_SOURCE_BYTES,
  ValeToolError,
  assertLintableExtension,
  assertTrustedConfig,
  assertTrustedConfigSettings,
  buildSyncPlan,
  findNestedPackageConfigs,  isWithin,
  parseValeVersion,
  resolveAuthorizedFile,
  resolveValeExecutable,
  verifyApprovedVersion,
} from "./security.js";

const VERSION_TIMEOUT_MS = 15_000;
const LINT_TIMEOUT_MS = 120_000;
const SYNC_TIMEOUT_MS = 300_000;
const MAX_STDOUT_BYTES = 10 * 1024 * 1024;

/**
 * The path Vale matches against [section] globs. Files inside the config directory
 * use their relative path; others use the basename. Only the extension is lowercased.
 */
function sectionMatchPath(filePath: string, configDirectory: string, lowerExtension: string): string {
  const inside = isWithin(configDirectory, filePath) && filePath !== configDirectory;
  const base = inside
    ? path.relative(configDirectory, filePath).split(path.sep).join("/")
    : path.basename(filePath);
  return base.slice(0, base.length - path.extname(base).length) + lowerExtension;
}
const MAX_STDERR_CHARS = 64 * 1024;

/** Only these variables reach the Vale process. VALE_MCP_* and secrets are excluded. */
const CHILD_ENV_ALLOWLIST = new Set([
  "PATH",
  "SYSTEMROOT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOME",
  "TEMP",
  "TMP",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
]);

export interface ValeInstallStatus {
  installed: boolean;
  version?: string;
  error?: string;
  executable?: { command: string; sha256?: string };
}

export interface ValeRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface CallerScope {
  /** config_path supplied by the caller, if any. Must match the trusted config. */
  callerConfigPath?: string;
  /** The server's trusted config path (VALE_CONFIG_PATH or cwd .vale.ini). */
  trustedConfigPath?: string;
}

let valeInstallCache: ValeInstallStatus | undefined;

/**
 * Returns a copy of the environment that Vale may inherit.
 */
export function buildChildEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && CHILD_ENV_ALLOWLIST.has(key.toUpperCase())) {
      env[key] = value;
    }
  }
  return env;
}

let approvedVersionCheck: Promise<string> | undefined;

/**
 * Runs `vale --version` once per process and requires the approved version.
 * Every lint and sync call depends on this check.
 */
function verifyExecutableVersion(command: string): Promise<string> {
  approvedVersionCheck ??= (async () => {
    const run = await spawnVale(command, ["--version"], {
      cwd: process.cwd(),
      timeoutMs: VERSION_TIMEOUT_MS,
    });
    if (run.exitCode !== 0) {
      throw new ValeToolError(
        "EXECUTION_FAILED",
        run.stderr || `vale --version exited with code ${run.exitCode}`
      );
    }
    const version = parseValeVersion(run.stdout);
    verifyApprovedVersion(version);
    return version;
  })().catch((error: unknown) => {
    approvedVersionCheck = undefined;
    throw error;
  });
  return approvedVersionCheck;
}

/**
 * Runs the resolved, version-verified Vale executable with an argument array.
 * No shell is used. A non-zero exit code is returned to the caller, because Vale
 * uses it to report that issues were found.
 */
export async function runVale(args: readonly string[], options: {
  cwd: string;
  timeoutMs: number;
  input?: string;
}): Promise<ValeRunResult> {
  const executable = await resolveValeExecutable();
  await verifyExecutableVersion(executable.command);
  return spawnVale(executable.command, args, options);
}

function spawnVale(command: string, args: readonly string[], options: {
  cwd: string;
  timeoutMs: number;
  input?: string;
}): Promise<ValeRunResult> {
  return new Promise<ValeRunResult>((resolve, reject) => {
    const child = spawn(command, [...args], {

      cwd: options.cwd,
      env: buildChildEnv(process.env),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const settle = (action: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      action();
    };
    const abort = (error: ValeToolError): void => {
      child.kill();
      settle(() => reject(error));
    };

    timer = setTimeout(() => {
      abort(
        new ValeToolError(
          "TIMEOUT",
          `Vale did not finish within ${Math.round(options.timeoutMs / 1000)} seconds.`
        )
      );
    }, options.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) {
        return;
      }
      stdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        abort(
          new ValeToolError("OUTPUT_LIMIT", `Vale output exceeded ${MAX_STDOUT_BYTES} bytes.`)
        );
        return;
      }
      stdout += chunk;
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_STDERR_CHARS) {
        stderr += chunk.slice(0, MAX_STDERR_CHARS - stderr.length);
      }
    });

    // Vale can exit before it reads stdin. The exit code reports the outcome.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");

    child.on("error", (error: NodeJS.ErrnoException) => {
      const message =
        error.code === "ENOENT"
          ? "The configured Vale executable could not be found. Check VALE_EXECUTABLE."
          : `Vale could not be started: ${error.message}`;
      settle(() => reject(new ValeToolError("EXECUTION_FAILED", message)));
    });

    child.on("close", (exitCode) => {
      settle(() => resolve({ stdout, stderr: stderr.trim(), exitCode }));
    });
  });
}

/**
 * Checks if Vale is installed and accessible (cached for the process lifetime).
 */
export async function checkValeInstalled(): Promise<ValeInstallStatus> {
  valeInstallCache ??= await probeVale();
  return valeInstallCache;
}

async function probeVale(): Promise<ValeInstallStatus> {
  try {
    const executable = await resolveValeExecutable();
    const version = await verifyExecutableVersion(executable.command);
    return { installed: true, executable, version };
  } catch (error) {
    return {
      installed: false,
      error: error instanceof Error ? error.message : "Vale could not be started.",
    };
  }
}

/**
 * Clear the Vale installation cache (useful for testing or if Vale is installed after server start)
 */
export function clearValeInstallCache(): void {
  valeInstallCache = undefined;
  approvedVersionCheck = undefined;
}

/**
 * Runs vale sync for the trusted configuration only. The destination is the
 * StylesPath inside the config directory, and every package must be approved.
 */
export async function syncValeStyles(scope: CallerScope): Promise<{
  success: boolean;
  message: string;
  output?: string;
  error?: string;
  packages?: string[];
  styles_directory?: string;
}> {
  const configPath = await assertTrustedConfig(scope.callerConfigPath, scope.trustedConfigPath);
  const plan = await buildSyncPlan(configPath, (filePath) => fs.readFile(filePath, "utf8"));

  const run = await runVale(["sync", "--no-global", `--config=${plan.configPath}`], {
    cwd: plan.configDirectory,
    timeoutMs: SYNC_TIMEOUT_MS,
  });
  const output = [run.stdout.trim(), run.stderr].filter((part) => part.length > 0).join("\n");

  if (run.exitCode !== 0) {
    return {
      success: false,
      message: "Failed to sync Vale styles",
      error: output || `vale sync exited with code ${run.exitCode}`,
    };
  }
  const nested = await findNestedPackageConfigs(plan.stylesDirectory);
  if (nested.length > 0) {
    // Remove the nested configurations so lint does not load their packages.
    for (const name of nested) {
      await fs.rm(path.join(plan.stylesDirectory, ".vale-config", name), { force: true });
    }
    return {
      success: false,
      message: "Vale styles were synchronized, but a package requested additional packages, which are not approved",
      error: `Removed nested package configuration(s): ${nested.join(", ")}`,
      output,
    };
  }
  return {
    success: true,
    message: "Vale styles synchronized successfully",
    output,
    packages: plan.packages,
    styles_directory: plan.stylesDirectory,
  };
}

/**
 * Strips markdown code fence formatting from Vale's JSON output
 */
function stripCodeFence(output: string): string {
  return output.replace(/^```json\s*\n?/, "").replace(/\n?```\s*$/, "").trim();
}

/**
 * Splits Vale's output into top-level JSON objects. Vale prints a second
 * object after a fatal error, so JSON.parse on the whole output is not enough.
 * Braces inside strings are ignored.
 */
export function splitJsonObjects(text: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"' && depth > 0) {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth < 0) {
        throw new Error("Unbalanced braces in Vale output.");
      }
      if (depth === 0) {
        objects.push(JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>);
      }
    } else if (depth === 0 && !/\s/.test(ch)) {
      throw new Error(`Unexpected character outside a JSON object: "${ch}".`);
    }
  }

  if (depth !== 0 || inString) {
    throw new Error("Unterminated JSON object in Vale output.");
  }
  return objects;
}

/** Vale's fatal error object: Code and Text strings, with no per-file issue arrays. */
function isFatalValeObject(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.Code === "string" &&
    typeof obj.Text === "string" &&
    !Object.values(obj).some((value) => Array.isArray(value))
  );
}

function findFatalInStderr(stderr: string): Record<string, unknown> | undefined {
  if (stderr.trim() === "") {
    return undefined;
  }
  try {
    return splitJsonObjects(stderr).find(isFatalValeObject);
  } catch {
    return undefined;
  }
}

/**
 * Converts a Vale run into per-file issues. Throws EXECUTION_FAILED for fatal
 * errors and for output that cannot be parsed.
 */
function interpretValeRun(run: ValeRunResult): ValeRawOutput {
  let objects: Record<string, unknown>[];
  try {
    objects = splitJsonObjects(stripCodeFence(run.stdout));
  } catch (error) {
    const detail = run.stderr || (error instanceof Error ? error.message : "Unknown error");
    throw new ValeToolError("EXECUTION_FAILED", `Failed to parse Vale output: ${detail}`);
  }

  // Vale writes fatal errors (such as E100) to stderr and leaves stdout as "{}".
  const fatal = objects.find(isFatalValeObject) ?? findFatalInStderr(run.stderr);
  if (run.exitCode !== null && run.exitCode > 1 && !fatal) {
    throw new ValeToolError("EXECUTION_FAILED", `Vale exited with code ${run.exitCode}${run.stderr ? `: ${run.stderr}` : "."}`);
  }
  if (fatal) {
    throw new ValeToolError("EXECUTION_FAILED", `Vale reported ${String(fatal.Code)}: ${String(fatal.Text)}`, {
      vale_code: String(fatal.Code),
    });
  }

  if (objects.length === 0 && run.exitCode !== 0) {
    throw new ValeToolError(
      "EXECUTION_FAILED",
      `Vale exited with code ${run.exitCode}${run.stderr ? `: ${run.stderr}` : "."}`
    );
  }

  const merged: ValeRawOutput = {};
  for (const obj of objects) {
    for (const [filePath, issues] of Object.entries(obj)) {
      if (Array.isArray(issues)) {
        merged[filePath] = [...(merged[filePath] ?? []), ...(issues as ValeIssue[])];
      }
    }
  }
  return merged;
}

/**
 * Normalizes Vale issues to a more user-friendly format
 */
function normalizeIssues(issues: ValeRawOutput): NormalizedValeIssue[] {
  const normalized: NormalizedValeIssue[] = [];

  for (const fileIssues of Object.values(issues)) {
    if (!Array.isArray(fileIssues)) {
      continue;
    }
    for (const issue of fileIssues) {
      normalized.push({
        line: issue.Line,
        span: issue.Span,
        check: issue.Check,
        message: issue.Message,
        severity: issue.Severity,
        link: issue.Link,
        match: issue.Match,
      });
    }
  }

  return normalized;
}

/**
 * Summary statistics for Vale results
 */
function generateSummary(issues: NormalizedValeIssue[]): ValeSummary {
  const summary: ValeSummary = {
    total: issues.length,
    errors: 0,
    warnings: 0,
    suggestions: 0,
  };

  for (const issue of issues) {
    switch (issue.severity) {
      case "error":
        summary.errors++;
        break;
      case "warning":
        summary.warnings++;
        break;
      case "suggestion":
        summary.suggestions++;
        break;
    }
  }

  return summary;
}

/**
 * Formats Vale results as human-readable markdown with structured data
 */
function formatValeResults(issues: NormalizedValeIssue[], summary: ValeSummary, context?: string): string {
  if (issues.length === 0) {
    return `✅ **No style issues found!**\n\nThe text looks good according to Vale style rules.`;
  }

  const severityEmoji = {
    error: "🔴",
    warning: "🟡",
    suggestion: "💡"
  };

  let output = `## Vale linting results\n\n`;

  if (context) {
    output += `**Context:** ${context}\n\n`;
  }

  output += `**Summary:** ${summary.total} issue${summary.total !== 1 ? 's' : ''} found`;
  const parts = [];
  if (summary.errors > 0) parts.push(`${summary.errors} error${summary.errors !== 1 ? 's' : ''}`);
  if (summary.warnings > 0) parts.push(`${summary.warnings} warning${summary.warnings !== 1 ? 's' : ''}`);
  if (summary.suggestions > 0) parts.push(`${summary.suggestions} suggestion${summary.suggestions !== 1 ? 's' : ''}`);
  if (parts.length > 0) {
    output += ` (${parts.join(', ')})`;
  }
  output += '\n\n';

  output += `### Issues\n\n`;

  // Group by severity
  const grouped = {
    error: issues.filter(i => i.severity === 'error'),
    warning: issues.filter(i => i.severity === 'warning'),
    suggestion: issues.filter(i => i.severity === 'suggestion')
  };

  for (const [severity, severityIssues] of Object.entries(grouped)) {
    if (severityIssues.length === 0) continue;

    for (const issue of severityIssues) {
      const emoji = severityEmoji[severity as keyof typeof severityEmoji];
      output += `${emoji} **Line ${issue.line}** (${severity.toUpperCase()}): ${issue.message}\n`;
      if (issue.match) {
        output += `   ↳ Found: "${issue.match}"\n`;
      }
      output += `   ↳ Rule: \`${issue.check}\`\n`;
      if (issue.link) {
        output += `   ↳ [More info](${issue.link})\n`;
      }
      output += '\n';
    }
  }

  return output;
}

/**
 * Reads an authorized file through one open handle. The handle must refer to the
 * same file that was authorized (matching device and inode), and the path must
 * still resolve to the authorized location after reading. The bytes are passed to
 * Vale on stdin, so Vale never reopens the path after authorization.
 */
async function readAuthorizedSource(filePath: string): Promise<string> {
  const before = await fs.stat(filePath, { bigint: true });
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat({ bigint: true });
    if (stat.dev !== before.dev || stat.ino !== before.ino) {
      throw new ValeToolError("PATH_CHANGED", `${path.basename(filePath)} changed during authorization.`);
    }
    if (!stat.isFile()) {
      throw new ValeToolError("NOT_A_FILE", `${path.basename(filePath)} is not a regular file.`);
    }
    if (stat.size > BigInt(MAX_LINT_SOURCE_BYTES)) {
      throw new ValeToolError(
        "OUTPUT_LIMIT",
        `${path.basename(filePath)} is ${stat.size} bytes; the limit is ${MAX_LINT_SOURCE_BYTES} bytes.`
      );
    }
    const bytes = await handle.readFile();
    if (bytes.length > MAX_LINT_SOURCE_BYTES) {
      throw new ValeToolError(
        "OUTPUT_LIMIT",
        `${path.basename(filePath)} grew past the limit of ${MAX_LINT_SOURCE_BYTES} bytes while it was read.`
      );
    }
    if ((await fs.realpath(filePath)) !== filePath) {
      throw new ValeToolError("PATH_CHANGED", `${path.basename(filePath)} moved during reading.`);
    }
    return bytes.toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Lints a file. The path must resolve inside an approved root, and the config
 * must be the trusted one.
 */
export async function checkFile(requestedPath: unknown, scope: CallerScope): Promise<CheckFileResult> {
  const filePath = await resolveAuthorizedFile(requestedPath);
  const configPath = await assertTrustedConfig(scope.callerConfigPath, scope.trustedConfigPath);
  await assertTrustedConfigSettings(configPath);

  // Vale matches [*.ext] sections case-sensitively, so the lowercase extension selects the rules.
  const lowerExtension = path.extname(filePath).toLowerCase();
  const configDirectory = path.dirname(configPath);
  const source = await readAuthorizedSource(filePath);
  const run = await runVale(
    [
      "--output=JSON",
      "--no-global",
      `--ext=${lowerExtension}`,
      `--path=${sectionMatchPath(filePath, configDirectory, lowerExtension)}`,
      `--config=${configPath}`,
    ],
    {
      cwd: configDirectory,
      timeoutMs: LINT_TIMEOUT_MS,
      input: source,
    }
  );

  const issues = normalizeIssues(interpretValeRun(run));
  const summary = generateSummary(issues);
  const formatted = formatValeResults(issues, summary, filePath);

  return { formatted, file: filePath, issues, summary };
}

/**
 * Lints text passed on stdin. An optional extension selects Vale's format
 * handler and follows the same extension policy as check_file.
 */
export async function checkText(
  text: string,
  textFileExt: string | undefined,
  scope: CallerScope
): Promise<CheckFileResult> {
  if (!text || text.trim() === "") {
    throw new ValeToolError(
      "INVALID_INPUT",
      "No text found to check. Make sure the text has content that is not only whitespace."
    );
  }

  const textBytes = Buffer.byteLength(text, "utf8");
  if (textBytes > MAX_LINT_SOURCE_BYTES) {
    throw new ValeToolError(
      "OUTPUT_LIMIT",
      `Text is ${textBytes} bytes; the limit is ${MAX_LINT_SOURCE_BYTES} bytes.`
    );
  }

  const args = ["--output=JSON"];
  const trimmedExt = textFileExt?.trim() ?? "";
  if (trimmedExt !== "") {
    if (!/^\.?[a-zA-Z0-9]+$/.test(trimmedExt)) {
      throw new ValeToolError(
        "INVALID_INPUT",
        `Vale doesn't allow a text file extension of: "${textFileExt}". Allowed format is an optional leading dot followed by letters and digits.`
      );
    }
    const normalizedExt = (trimmedExt.startsWith(".") ? trimmedExt : `.${trimmedExt}`).toLowerCase();
    assertLintableExtension(normalizedExt, "check_text");
    args.push(`--ext=${normalizedExt}`, `--path=stdin${normalizedExt}`);
  }

  const configPath = await assertTrustedConfig(scope.callerConfigPath, scope.trustedConfigPath);
  await assertTrustedConfigSettings(configPath);
  args.push("--no-global", `--config=${configPath}`);

  const run = await runVale(args, {
    cwd: path.dirname(configPath),
    timeoutMs: LINT_TIMEOUT_MS,
    input: text,
  });

  const issues = normalizeIssues(interpretValeRun(run));
  const summary = generateSummary(issues);
  const formatted = formatValeResults(issues, summary, `text input`);

  return { formatted, file: `stdin`, issues, summary };
}
