import { ValeServerConfig } from "./types.js";
/**
 * Loads configuration from environment variables
 */
export declare function loadConfig(): ValeServerConfig;
/**
 * Checks if a .vale.ini file exists in the current working directory (async)
 */
export declare function findValeIniInWorkingDir(): Promise<string | null>;
/**
 * Verifies that a Vale config file exists and is readable (async)
 */
export declare function verifyConfigFile(configPath: string): Promise<boolean>;
/**
 * Gets the absolute path for a config file
 */
export declare function resolveConfigPath(configPath: string): string;
export interface TrustedConfigResolution {
    /** Canonical path of the trusted .vale.ini, when one is available. */
    path?: string;
    source: "VALE_CONFIG_PATH" | "working-directory" | "none";
    warning?: string;
}
/**
 * Picks the one configuration that every tool uses. VALE_CONFIG_PATH wins when
 * set. If it is set but invalid, there is no fallback, so the result has no
 * trusted path. Otherwise the .vale.ini in the working directory is used.
 * There is no upward search.
 */
export declare function resolveTrustedConfig(envConfigPath: string | undefined, cwd?: string): Promise<TrustedConfigResolution>;
//# sourceMappingURL=config.d.ts.map