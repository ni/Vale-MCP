export declare const INTEGRITY_MANIFEST_NAME = "integrity.json";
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
export declare function defaultBuildDirectory(): string;
/**
 * Writes a manifest of SHA-256 hashes for every .js file under buildDir.
 * Called by scripts/write-integrity-manifest.mjs after tsc.
 */
export declare function writeIntegrityManifest(buildDir: string): Promise<IntegrityManifest>;
/** Compares build output with the manifest. Reports missing, changed, and unlisted files. */
export declare function verifyIntegrity(buildDir?: string): Promise<IntegrityResult>;
//# sourceMappingURL=integrity.d.ts.map