export type ValeErrorCode = "INVALID_INPUT" | "OUTSIDE_WORKSPACE" | "FILE_NOT_FOUND" | "NOT_A_FILE" | "PATH_CHANGED" | "UNSUPPORTED_FORMAT" | "NO_TRUSTED_CONFIG" | "CONFIG_NOT_PERMITTED" | "EXECUTABLE_NOT_CONFIGURED" | "EXECUTABLE_NOT_TRUSTED" | "EXECUTION_FAILED" | "TIMEOUT" | "OUTPUT_LIMIT" | "PACKAGE_NOT_APPROVED" | "DESTINATION_NOT_APPROVED";
/**
 * Error with a stable code. Tool handlers return these as structured JSON.
 */
export declare class ValeToolError extends Error {
    readonly code: ValeErrorCode;
    readonly details?: Record<string, unknown>;
    constructor(code: ValeErrorCode, message: string, details?: Record<string, unknown>);
    toJSON(): Record<string, unknown>;
}
export declare const DEFAULT_WINDOWS_ROOT = "C:\\dev";
/** Extensions Vale can lint natively or with an installed external converter. */
/**
 * Extensions Vale can lint natively with the approved configuration.
 * .ditamap is linted only when the trusted config has a [*.ditamap] section and maps
 * ditamap = html in [formats]; without that section Vale reports no checks.
 */
export declare const LINTABLE_EXTENSIONS: readonly string[];
/** Largest file, in bytes, read into memory to lint an uppercase-extension file. */
export declare const MAX_LINT_SOURCE_BYTES: number;
export declare function getExtension(filePath: string): string;
/**
 * Throws UNSUPPORTED_FORMAT unless the extension is one Vale can lint.
 * Matching is case-insensitive.
 */
export declare function assertLintableExtension(extension: string, label: string): void;
/**
 * True when target is root or lies beneath it. Both paths must be absolute.
 * Uses the path API for the requested platform, so Windows rules (drive letters,
 * UNC roots, case-insensitive names) apply even when the host is POSIX.
 */
export declare function isWithin(root: string, target: string, platform?: NodeJS.Platform): boolean;
/**
 * Returns the approved workspace roots: C:\dev on Windows by default, plus any
 * absolute paths listed in VALE_MCP_ALLOWED_ROOTS (separated by the platform
 * path delimiter).
 */
export declare function getConfiguredRoots(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string[];
/**
 * Resolves a caller-supplied path to a canonical file inside an approved root.
 * Rejects NUL bytes, paths outside the roots (after resolving "..", symlinks,
 * and junctions), non-files, and extensions Vale cannot lint.
 * Returns the canonical path.
 */
export declare function resolveAuthorizedFile(requestedPath: unknown, options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
}): Promise<string>;
/**
 * Checks that a caller-supplied config path, if any, is the trusted config.
 * Callers cannot select another configuration.
 */
export declare function assertTrustedConfig(callerConfigPath: string | undefined, trustedConfigPath: string | undefined, platform?: NodeJS.Platform): Promise<string>;
/**
 * vale_sync package list comes only from the trusted .vale.ini. This check
 * validates the shape of each entry: a bare Vale package name, or an https URL
 * without credentials whose optional fragment is a sha256 pin. Local paths and
 * other schemes are rejected.
 */
export declare function assertPackageSource(entry: string): void;
export interface TopLevelIniSettings {
    packages: string[];
    stylesPath?: string;
    /** Packages or StylesPath keys written in a [default] section, which Vale applies globally. */
    defaultSectionKeys: string[];
}
/**
 * Reads Packages and StylesPath from the global (pre-section) part of a
 * .vale.ini. Keys under a [default] section are reported separately because
 * Vale applies that section to every file. Inline comments are removed only
 * when "#" follows whitespace, so "#sha256:" fragments survive.
 */
export declare function parseTopLevelIni(iniText: string): TopLevelIniSettings;
/**
 * Vale applies a [default] section to every file, so Packages or StylesPath there
 * would override the trusted settings. Such configurations are refused.
 */
export declare function assertNoDefaultSectionKeys(settings: TopLevelIniSettings): void;
/** Reads the trusted configuration and refuses it if a [default] section overrides global keys. */
export declare function assertTrustedConfigSettings(configPath: string): Promise<void>;
/**
 * Resolves StylesPath and checks that it stays inside the config directory.
 * Works for paths that do not exist yet by resolving the nearest existing ancestor.
 */
export declare function resolveStylesDirectory(configDirReal: string, stylesPath: string | undefined): Promise<string>;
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
export declare function buildSyncPlan(trustedConfigPath: string, readConfig: (filePath: string) => Promise<string>): Promise<SyncPlan>;
/**
 * Vale 3.29.0 cannot be told to skip packages that a package's own configuration
 * requests. Those configurations are written to StylesPath/.vale-config/. This
 * returns the names of such files that declare Packages, or that cannot be parsed,
 * so the caller can remove them.
 */
export declare function findNestedPackageConfigs(stylesDirectory: string): Promise<string[]>;
/**
 * The Vale version this server is approved to run. It matches the Chocolatey
 * package `vale` 3.29.0. Other versions are rejected before any lint or sync.
 */
export declare const APPROVED_VALE_VERSION = "3.29.0";
export interface ResolvedValeExecutable {
    command: string;
    /** Informational only. Reported by vale_status; it is not a configured gate. */
    sha256: string;
}
/**
 * Returns the configured Vale executable. There is no PATH fallback: the server
 * fails closed unless VALE_EXECUTABLE names an absolute file called vale or vale.exe.
 * The version is verified separately (see verifyApprovedVersion). Callers never
 * choose the executable.
 */
export declare function resolveValeExecutable(env?: NodeJS.ProcessEnv): Promise<ResolvedValeExecutable>;
/**
 * Checks that --version output identifies Vale and returns the normalized version.
 * Throws EXECUTABLE_NOT_TRUSTED when the output is not Vale version output.
 */
export declare function parseValeVersion(output: string): string;
/** Throws EXECUTABLE_NOT_TRUSTED unless the reported version is APPROVED_VALE_VERSION. */
export declare function verifyApprovedVersion(reportedVersion: string): void;
/** Clears the cached executable resolution (used by tests). */
export declare function clearExecutableCache(): void;
export declare function sha256File(filePath: string): Promise<string>;
//# sourceMappingURL=security.d.ts.map