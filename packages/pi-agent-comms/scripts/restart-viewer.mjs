import { accessKey, loadConfig } from "../src/board/viewer/config.ts";
import {
	expectedViewerBuildId,
	probeViewerServer,
	shutdownViewerServer,
	spawnViewerServer,
} from "../src/board/viewer/daemon.ts";

async function main() {
	const config = await loadConfig();
	const key = await accessKey();
	const origin = `http://127.0.0.1:${config.port}`;
	const expectedBuildId = expectedViewerBuildId();

	const existing = await probeViewerServer(origin, config, expectedBuildId);
	if (existing.state === "foreign") {
		throw new Error(existing.message);
	}
	if (existing.state === "timeout") {
		throw new Error(
			`Port ${config.port} timed out on /api/health; check running processes before restarting.`,
		);
	}

	let prevPid = null;
	let lastSource = null;
	if (existing.state === "ready" || existing.state === "stale") {
		prevPid = existing.health.pid;
		const pidHint =
			prevPid !== null
				? ` Stop it manually (\`kill ${prevPid}\`) and retry.`
				: "";
		if (existing.state === "stale" && !existing.canShutdown) {
			throw new Error(`${existing.reason}.${pidHint}`);
		}
		// Always force a full restart here rather than accepting the currently running daemon.
		const shutdown = await shutdownViewerServer(
			origin,
			config,
			key,
			expectedBuildId,
			false,
		);
		if (shutdown.outcome !== "stopped") {
			const detail =
				shutdown.outcome === "failed" && shutdown.status
					? ` (HTTP ${shutdown.status})`
					: "";
			throw new Error(
				`Could not shut down running viewer${prevPid !== null ? ` (PID ${prevPid})` : ""}${detail}.${pidHint}`,
			);
		}
		lastSource = shutdown.lastSource;
	}

	const fresh = await spawnViewerServer(origin, config, expectedBuildId);

	// Re-register the previous archive when available (in keyless mode open tabs keep working on refresh;
	// in keyed mode a new URL with a fresh token is printed below).
	let restoredUrl = null;
	let restoreWarning = null;
	if (lastSource) {
		const openRes = await fetch(`${origin}/api/open`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
				Connection: "close",
			},
			body: JSON.stringify(lastSource),
			signal: AbortSignal.timeout(10_000),
		});
		let opened = null;
		try {
			opened = await openRes.json();
		} catch {
			// Fall through to status-based error reporting.
		}
		if (openRes.ok && opened && typeof opened.url === "string") {
			restoredUrl = opened.url;
		} else {
			const reason =
				opened && typeof opened.error === "string"
					? opened.error
					: `HTTP ${openRes.status}`;
			restoreWarning = `Could not restore previous archive (${reason}); run /notes web or /board viewer in Pi.`;
		}
	}

	const action =
		prevPid !== null || existing.state !== "down" ? "Restarted" : "Started";
	const prevLabel = prevPid !== null ? ` (replaced PID ${prevPid})` : "";
	console.log(
		`${action} comms viewer on ${config.publicUrl} (PID ${fresh.pid}, build ${fresh.buildId ?? "unknown"})${prevLabel}`,
	);
	if (restoredUrl) {
		console.log(`Restored active archive: ${restoredUrl}`);
	} else if (restoreWarning) {
		console.warn(restoreWarning);
	} else {
		console.log(
			"No active archive was restored; run /notes web or /board viewer in Pi to attach a session.",
		);
	}
}

await main();
