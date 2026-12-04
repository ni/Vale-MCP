// NI-ONLY: writes build/integrity.json after tsc. Run through `npm run build`.
import * as path from "path";
import { fileURLToPath } from "url";
import { writeIntegrityManifest } from "../build/integrity.js";

const buildDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "build");
const manifest = await writeIntegrityManifest(buildDir);
console.log(`Wrote build/integrity.json for ${Object.keys(manifest.files).length} files.`);
