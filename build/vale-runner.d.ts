import { CheckFileResult } from "./types.js";
export interface ValeInstallStatus {
    installed: boolean;
    version?: string;
    error?: string;
    executable?: {
        command: string;
        sha256?: string;
    };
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
/**
 * Returns a copy of the environment that Vale may inherit.
 */
export declare function buildChildEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/**
 * Runs the resolved, version-verified Vale executable with an argument array.
 * No shell is used. A non-zero exit code is returned to the caller, because Vale
 * uses it to report that issues were found.
 */
export declare function runVale(args: readonly string[], options: {
    cwd: string;
    timeoutMs: number;
    input?: string;
}): Promise<ValeRunResult>;
/**
 * Checks if Vale is installed and accessible (cached for the process lifetime).
 */
export declare function checkValeInstalled(): Promise<ValeInstallStatus>;
/**
 * Clear the Vale installation cache (useful for testing or if Vale is installed after server start)
 */
export declare function clearValeInstallCache(): void;
/**
 * Runs vale sync for the trusted configuration only. The destination is the
 * StylesPath inside the config directory, and every package must be approved.
 */
export declare function syncValeStyles(scope: CallerScope): Promise<{
    success: boolean;
    message: string;
    output?: string;
    error?: string;
    packages?: string[];
    styles_directory?: string;
}>;
/**
 * Splits Vale's output into top-level JSON objects. Vale prints a second
 * object after a fatal error, so JSON.parse on the whole output is not enough.
 * Braces inside strings are ignored.
 */
export declare function splitJsonObjects(text: string): Record<string, unknown>[];
/**
 * Lints a file. The path must resolve inside an approved root, and the config
 * must be the trusted one.
 */
export declare function checkFile(requestedPath: unknown, scope: CallerScope): Promise<CheckFileResult>;
/**
 * Lints text passed on stdin. An optional extension selects Vale's format
 * handler and follows the same extension policy as check_file.
 */
export declare function checkText(text: string, textFileExt: string | undefined, scope: CallerScope): Promise<CheckFileResult>;
//# sourceMappingURL=vale-runner.d.ts.map