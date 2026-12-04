import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import { ValeServerConfig } from "./types.js";

/**
 * Loads configuration from environment variables
 */
export function loadConfig(): ValeServerConfig {
  const config: ValeServerConfig = {};

  // Load config path if specified
  if (process.env.VALE_CONFIG_PATH) {
    config.configPath = process.env.VALE_CONFIG_PATH;
  }

  return config;
}

/**
 * Checks if a .vale.ini file exists in the current working directory (async)
 */
export async function findValeIniInWorkingDir(): Promise<string | null> {
  const cwd = process.cwd();
  const valeIniPath = path.join(cwd, ".vale.ini");

  try {
    await fs.access(valeIniPath, fsSync.constants.R_OK);
    return valeIniPath;
  } catch {
    return null;
  }
}

/**
 * Verifies that a Vale config file exists and is readable (async)
 */
export async function verifyConfigFile(configPath: string): Promise<boolean> {
  try {
    await fs.access(configPath, fsSync.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Gets the absolute path for a config file
 */
export function resolveConfigPath(configPath: string): string {
  if (path.isAbsolute(configPath)) {
    return configPath;
  }
  return path.resolve(process.cwd(), configPath);
}

export interface TrustedConfigResolution {
  /** Canonical path of the trusted .vale.ini, when one is available. */
  path?: string;
  source: "VALE_CONFIG_PATH" | "working-directory" | "none";
  warning?: string;
}

async function toRealFile(candidate: string): Promise<string | undefined> {
  try {
    const real = await fs.realpath(candidate);
    return (await fs.stat(real)).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Picks the one configuration that every tool uses. VALE_CONFIG_PATH wins when
 * set. If it is set but invalid, there is no fallback, so the result has no
 * trusted path. Otherwise the .vale.ini in the working directory is used.
 * There is no upward search.
 */
export async function resolveTrustedConfig(
  envConfigPath: string | undefined,
  cwd: string = process.cwd()
): Promise<TrustedConfigResolution> {
  if (envConfigPath) {
    const real = await toRealFile(resolveConfigPath(envConfigPath));
    if (real) {
      return { path: real, source: "VALE_CONFIG_PATH" };
    }
    return {
      source: "none",
      warning: `VALE_CONFIG_PATH does not point to a readable file: ${envConfigPath}. No trusted configuration is active, and there is no fallback.`,
    };
  }

  const workingDirIni = await toRealFile(path.join(cwd, ".vale.ini"));
  if (workingDirIni) {
    return { path: workingDirIni, source: "working-directory" };
  }
  return {
    source: "none",
    warning: `No .vale.ini found in ${cwd}. Set VALE_CONFIG_PATH or start the server from a project directory that contains one.`,
  };
}

