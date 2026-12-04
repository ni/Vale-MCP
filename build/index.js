#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { checkValeInstalled, checkFile, checkText, syncValeStyles } from "./vale-runner.js";
import { loadConfig, resolveTrustedConfig } from "./config.js";
import { NI_SERVER_NAME } from "./identity.js";
import { ValeToolError, getConfiguredRoots, buildSyncPlan, APPROVED_VALE_VERSION } from "./security.js";
import { readFile } from "node:fs/promises";
import { verifyIntegrity } from "./integrity.js";
import * as path from "path";
import * as fs from "fs";
import { fileURLToPath } from "url";
// Get version from package.json
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageJsonPath = path.join(__dirname, "..", "package.json");
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
const VERSION = packageJson.version;
// Parse command line arguments for debug mode
const args = process.argv.slice(2);
const DEBUG = args.includes("--debug") || args.includes("--verbose") || args.includes("-v");
// Show help and exit
if (args.includes("--help") || args.includes("-h")) {
    console.error(`
Vale MCP Server v${VERSION}

A Model Context Protocol server for Vale prose linting.

Usage:
  ni-vale-mcp [options]

Options:
  --debug, --verbose, -v    Enable debug logging
  --help, -h                Show this help message
  --version                 Show version number
  --verify-integrity        Check build/ files against build/integrity.json and exit

The server communicates via stdio for MCP protocol.

Configuration:
  One trusted .vale.ini is used by every tool. Callers cannot choose another.
  1. VALE_CONFIG_PATH, if it points to a readable file
  2. .vale.ini in the working directory
  There is no upward search and no fallback when VALE_CONFIG_PATH is invalid.
  A config_path argument is accepted only if it matches the trusted config.

File access:
  Files must resolve inside C:\\dev (Windows) or an entry in VALE_MCP_ALLOWED_ROOTS.
  Only .md, .dita, .ditamap, .xml, and .txt files are linted. Extension matching is case-insensitive.
  .ditamap needs a [*.ditamap] section and ditamap = html in the trusted config.
  .adoc, .rst, .html, .docx, .png, and .svg are rejected.

Environment variables:
  VALE_CONFIG_PATH                  Trusted .vale.ini file
  VALE_MCP_ALLOWED_ROOTS            Extra absolute roots, separated by the path delimiter
  VALE_EXECUTABLE                   Absolute path to the approved vale executable (required; no PATH fallback).
                                    Must report Vale ${APPROVED_VALE_VERSION}. Install with: choco install vale --version ${APPROVED_VALE_VERSION}

Packages for vale_sync come only from the Packages key in the trusted .vale.ini.

Example:
  # Use specific config file
  VALE_CONFIG_PATH=/path/to/.vale.ini ni-vale-mcp

  # Enable debug logging
  ni-vale-mcp --debug

Documentation: https://vale.sh/docs/
`);
    process.exit(0);
}
// Show version and exit
if (args.includes("--version")) {
    console.error(VERSION);
    process.exit(0);
}
// Verify build output against build/integrity.json and exit
if (args.includes("--verify-integrity")) {
    verifyIntegrity()
        .then((result) => {
        console.error(result.ok
            ? `Integrity OK: ${result.checked} files match build/integrity.json.`
            : `Integrity FAILED:\n  ${result.problems.join("\n  ")}`);
        process.exit(result.ok ? 0 : 1);
    })
        .catch((error) => {
        console.error("Integrity check could not run:", error);
        process.exit(1);
    });
}
/**
 * Debug logger - only logs if DEBUG is enabled
 */
function debug(...args) {
    if (DEBUG) {
        console.error("[DEBUG]", new Date().toISOString(), ...args);
    }
}
// Server configuration
const config = loadConfig();
let valeConfigPath;
/**
 * Get platform-specific installation instructions for Vale
 */
function getInstallationInstructions() {
    const platform = process.platform;
    const instructions = {
        platform,
        documentation: "https://vale.sh/docs/vale-cli/installation/",
        methods: [],
    };
    switch (platform) {
        case "darwin":
            instructions.methods = [
                {
                    name: "Homebrew (recommended)",
                    command: "brew install vale",
                },
                {
                    name: "Download binary",
                    command: "Download from GitHub releases",
                    url: "https://github.com/errata-ai/vale/releases",
                },
            ];
            break;
        case "linux":
            instructions.methods = [
                {
                    name: "Snap",
                    command: "sudo snap install vale",
                },
                {
                    name: "Download binary",
                    command: "Download from GitHub releases and add to PATH",
                    url: "https://github.com/errata-ai/vale/releases",
                },
            ];
            break;
        case "win32":
            instructions.methods = [
                {
                    name: "Chocolatey (approved)",
                    command: `choco install vale --version ${APPROVED_VALE_VERSION} --yes`,
                },
                {
                    name: "Set the approved executable",
                    command: `$env:VALE_EXECUTABLE = "C:\\ProgramData\\chocolatey\\lib\\vale\\tools\\vale.exe"  (adjust to your install path)`,
                },
            ];
            break;
        default:
            instructions.methods = [
                {
                    name: "Download binary",
                    command: "Download from GitHub releases",
                    url: "https://github.com/errata-ai/vale/releases",
                },
            ];
    }
    return instructions;
}
/**
 * Lists the packages from the trusted config's Packages key, for vale_status.
 * Returns null when the config cannot be read or validated.
 */
async function readTrustedConfigPackages() {
    if (!valeConfigPath) {
        return null;
    }
    try {
        const plan = await buildSyncPlan(valeConfigPath, (filePath) => readFile(filePath, "utf8"));
        return plan.packages;
    }
    catch {
        return null;
    }
}
/**
 * Helper function to generate "Vale not installed" error response
 */
function createValeNotInstalledResponse(reason) {
    return {
        isError: true,
        content: [
            {
                type: "text",
                text: JSON.stringify({
                    error: `The approved Vale executable is not available. Set VALE_EXECUTABLE to Vale ${APPROVED_VALE_VERSION}.`,
                    vale_required: true,
                    installation_instructions: getInstallationInstructions(),
                    message: `${reason ? `${reason} ` : ""}Vale must be installed and configured by an administrator. The server does not search PATH for Vale.`,
                }, null, 2),
            },
        ],
    };
}
/**
 * Check if an error is an E100 styles directory error
 */
function isStylesDirectoryError(errorMessage) {
    // E100 errors typically contain these patterns
    return /E100|does not exist|Runtime error/i.test(errorMessage);
}
/**
 * Builds the CallToolResult for a caught linting error, with dedicated
 * guidance when it looks like Vale's styles directory hasn't been synced.
 */
function handleValeLintError(error) {
    if (isValeUnavailableError(error)) {
        return createValeNotInstalledResponse(error.message);
    }
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    if (isStylesDirectoryError(errorMessage)) {
        return {
            isError: true,
            content: [
                {
                    type: "text",
                    text: `❌ **Vale configuration error**

${errorMessage}

This error indicates that Vale's styles directory is missing or the configured packages haven't been downloaded yet.

**Solution:**
Run the \`vale_sync\` tool to download the required style packages:

\`\`\`
vale_sync
\`\`\`

This will:
1. Read your .vale.ini configuration
2. Download all configured style packages
3. Create the necessary styles directory

After running \`vale_sync\`, you can try \`check_file\` again.

For more information, see: https://vale.sh/docs/topics/packages/`,
                },
            ],
        };
    }
    return toStructuredErrorResult(error);
}
/** True when the approved Vale executable is missing or fails identity checks. */
function isValeUnavailableError(error) {
    return (error instanceof ValeToolError &&
        (error.code === "EXECUTABLE_NOT_CONFIGURED" || error.code === "EXECUTABLE_NOT_TRUSTED"));
}
/**
 * Returns a stable JSON error for ValeToolError. Other errors are reported
 * without a stack trace, so internal paths are not exposed.
 */
function toStructuredErrorResult(error) {
    if (error instanceof ValeToolError) {
        return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(error.toJSON()) }],
        };
    }
    return {
        isError: true,
        content: [
            {
                type: "text",
                text: JSON.stringify({
                    error_code: "EXECUTION_FAILED",
                    message: error instanceof Error ? error.message : "Unknown error",
                }),
            },
        ],
    };
}
// Initialize the MCP server
const server = new McpServer({
    name: NI_SERVER_NAME,
    version: VERSION,
});
/** Trusted config is fixed at startup. Callers may only repeat it. */
function callerScope(callerConfigPath) {
    return { callerConfigPath, trustedConfigPath: valeConfigPath };
}
server.registerTool("vale_status", {
    description: "Check if Vale (vale.sh) is installed and accessible. Use this first if other Vale tools fail. Returns installation status, version if available, and installation instructions for the current platform.",
    annotations: {
        readOnlyHint: true,
        openWorldHint: false,
    },
}, async () => {
    debug("Checking Vale installation status...");
    const valeCheck = await checkValeInstalled();
    debug(`Vale installed: ${valeCheck.installed}, version: ${valeCheck.version}`);
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify({
                    installed: valeCheck.installed,
                    version: valeCheck.version,
                    platform: process.platform,
                    executable_source: valeCheck.executable ? "VALE_EXECUTABLE" : null,
                    executable_sha256: valeCheck.executable?.sha256 ?? null,
                    trusted_config: valeConfigPath ?? null,
                    approved_roots: getConfiguredRoots(),
                    approved_vale_version: APPROVED_VALE_VERSION,
                    approved_packages: await readTrustedConfigPackages(),
                    installation_instructions: valeCheck.installed
                        ? null
                        : getInstallationInstructions(),
                    message: valeCheck.installed
                        ? `Vale is installed and ready to use (${valeCheck.version})`
                        : `The approved Vale executable is not available: ${valeCheck.error ?? "unknown error"}`,
                }, null, 2),
            },
        ],
    };
});
server.registerTool("vale_sync", {
    description: "Download Vale styles and packages by running 'vale sync'. Use this when you see errors about missing styles directories (E100 errors like 'The path does not exist'). Syncs the trusted .vale.ini only. Packages must be approved, and styles are written inside that config's directory.",
    inputSchema: {
        config_path: z
            .string()
            .optional()
            .describe("Optional. Must match the server's trusted .vale.ini. Other paths are rejected."),
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
    },
}, async ({ config_path }) => {
    debug(`vale_sync called - config_path: ${config_path}`);
    let syncResult;
    try {
        syncResult = await syncValeStyles(callerScope(config_path));
    }
    catch (error) {
        if (isValeUnavailableError(error)) {
            return createValeNotInstalledResponse(error.message);
        }
        return toStructuredErrorResult(error);
    }
    if (syncResult.success) {
        return {
            content: [
                {
                    type: "text",
                    text: `✅ **Vale sync successful**

${syncResult.message}

${syncResult.output ? `**Output:**\n\`\`\`\n${syncResult.output}\n\`\`\`` : ""}

The styles have been downloaded and are ready to use. You can now run \`check_file\` again.`,
                },
            ],
        };
    }
    return {
        isError: true,
        content: [
            {
                type: "text",
                text: `❌ **Vale sync failed**

${syncResult.message}

${syncResult.error ? `**Error:**\n\`\`\`\n${syncResult.error}\n\`\`\`` : ""}

Please check your .vale.ini configuration and ensure:
1. The StylesPath is correct
2. Packages are properly defined
3. You have internet connectivity to download packages

See Vale documentation: https://vale.sh/docs/topics/packages/`,
            },
        ],
    };
});
server.registerTool("check_file", {
    description: "Lint a file at a specific path against Vale style rules. Returns issues found with their locations and severity. If Vale is not installed, returns error with installation guidance.",
    inputSchema: {
        path: z.string().describe("Absolute path to the file to check. Must be inside C:\\dev or VALE_MCP_ALLOWED_ROOTS."),
        config_path: z
            .string()
            .optional()
            .describe("Optional. Must match the server's trusted .vale.ini. Other paths are rejected."),
    },
    annotations: {
        readOnlyHint: true,
        openWorldHint: false,
    },
}, async ({ path: filePath, config_path }) => {
    debug(`check_file called - path: ${filePath}, config_path: ${config_path}`);
    try {
        const result = await checkFile(filePath, callerScope(config_path));
        debug(`check_file result - file: ${result.file}, issues found: ${result.issues.length}, errors: ${result.summary.errors}, warnings: ${result.summary.warnings}, suggestions: ${result.summary.suggestions}`);
        return {
            content: [
                {
                    type: "text",
                    text: result.formatted,
                },
            ],
            structuredContent: {
                file: result.file,
                issues: result.issues,
                summary: result.summary,
            },
        };
    }
    catch (error) {
        return handleValeLintError(error);
    }
});
server.registerTool("check_text", {
    description: "Lint text content directly against Vale style rules without requiring a file. Useful for checking text snippets, clipboard content, or dynamically generated content. Returns issues found with their locations and severity.",
    inputSchema: {
        text: z.string().describe("The text content to check with Vale"),
        text_file_ext: z
            .string()
            .optional()
            .describe("Optional file extension that selects Vale's format handler: .md, .dita, .ditamap, .xml, or .txt. Other extensions are rejected."),
        config_path: z
            .string()
            .optional()
            .describe("Optional. Must match the server's trusted .vale.ini. Other paths are rejected."),
    },
    annotations: {
        readOnlyHint: true,
        openWorldHint: false,
    },
}, async ({ text, text_file_ext, config_path }) => {
    debug(`check_text called - text length: ${text?.length}, text_file_ext: ${text_file_ext}, config_path: ${config_path}`);
    try {
        const result = await checkText(text, text_file_ext, callerScope(config_path));
        debug(`check_text result - issues found: ${result.issues.length}, errors: ${result.summary.errors}, warnings: ${result.summary.warnings}, suggestions: ${result.summary.suggestions}`);
        return {
            content: [
                {
                    type: "text",
                    text: result.formatted,
                },
            ],
            structuredContent: {
                file: result.file,
                issues: result.issues,
                summary: result.summary,
            },
        };
    }
    catch (error) {
        return handleValeLintError(error);
    }
});
/**
 * Initialize Vale configuration
 */
async function initializeValeConfig() {
    // The trusted config does not depend on Vale, so resolve it even when Vale is unavailable.
    const resolution = await resolveTrustedConfig(config.configPath);
    if (resolution.path) {
        valeConfigPath = resolution.path;
        console.error(`Trusted Vale config (${resolution.source}): ${valeConfigPath}`);
    }
    else {
        console.error(`WARNING: ${resolution.warning}`);
        console.error("check_file and check_text return NO_TRUSTED_CONFIG until a trusted config is available.");
        console.error("");
    }
    const valeCheck = await checkValeInstalled();
    if (!valeCheck.installed) {
        console.error("WARNING: Vale is not available from VALE_EXECUTABLE");
        console.error("The server will start, but linting tools will not work until Vale is installed.");
        console.error("");
        console.error("Installation instructions:");
        const instructions = getInstallationInstructions();
        instructions.methods.forEach((method) => {
            console.error(`  ${method.name}: ${method.command}`);
            if (method.url) {
                console.error(`    ${method.url}`);
            }
        });
        console.error("");
        console.error(`Documentation: ${instructions.documentation}`);
        console.error("");
        console.error("Use the 'vale_status' tool to check installation status after installing.");
        console.error("");
        // Don't exit - allow server to start
        return;
    }
    console.error(`Vale version: ${valeCheck.version}`);
}
/**
 * Main entry point
 */
async function main() {
    try {
        // Show version and startup info
        const title = `Vale MCP Server v${VERSION}`;
        const boxWidth = Math.max(title.length + 4, 43); // At least 43 chars wide
        const padding = ' '.repeat(Math.floor((boxWidth - title.length - 2) / 2));
        const titleLine = `║${padding}${title}${padding}${title.length % 2 === 0 ? ' ' : ''}║`;
        const border = '═'.repeat(boxWidth - 2);
        console.error(`\n╔${border}╗`);
        console.error(titleLine);
        console.error(`╚${border}╝\n`);
        if (DEBUG) {
            console.error("🐛 Debug mode enabled\n");
        }
        // Fail closed on invalid VALE_MCP_ALLOWED_ROOTS entries
        getConfiguredRoots();
        // Initialize Vale configuration
        await initializeValeConfig();
        // Start the server
        const transport = new StdioServerTransport();
        await server.connect(transport);
        console.error(`✓ Vale MCP Server v${VERSION} running on stdio`);
        if (DEBUG) {
            console.error("✓ Debug logging active - tool calls will be logged");
        }
        console.error("");
    }
    catch (error) {
        console.error("Failed to start server:", error);
        process.exit(1);
    }
}
if (!args.includes("--verify-integrity")) {
    main();
}
//# sourceMappingURL=index.js.map