import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Compute a deterministic content fingerprint for the compiled viewer server
 * modules in `viewerDir`. Used by `GET /api/health` and `ensureServer()` to
 * detect and replace stale background viewer daemons automatically.
 */
export function viewerBuildId(viewerDir: string): string | null {
	let entries: string[];
	try {
		entries = readdirSync(viewerDir)
			.filter((name) => name.endsWith(".js"))
			.sort();
	} catch {
		return null;
	}
	if (!entries.length) return null;

	const hash = createHash("sha256");
	for (const name of entries) {
		hash.update(name);
		hash.update("\0");
		try {
			hash.update(readFileSync(join(viewerDir, name)));
		} catch {
			return null;
		}
		hash.update("\0");
	}
	return hash.digest("hex").slice(0, 16);
}
