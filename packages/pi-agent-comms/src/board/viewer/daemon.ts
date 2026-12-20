import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { viewerBuildId } from "./build-id.ts";
import { stateDirectory, type ViewerConfig } from "./config.ts";

// FORK_MOD: unified Notes + Board viewer protocol v2 with build-fingerprint auto-restart.
const VIEWER_PROTOCOL = "pi-comms-viewer/2";
const COMMS_VIEWER_PREFIX = "pi-comms-viewer/";
const LEGACY_BOARD_VIEWER_PREFIX = "pi-board-viewer/";
const SERVER_ENTRY = fileURLToPath(
	new URL("../../../dist/viewer/server.js", import.meta.url),
);

interface ViewerHealth {
	protocol: string;
	buildId: string | null;
	host: string | null;
	publicUrl: string | null;
	requireKey: boolean | null;
	pid: number | null;
}

type ServerProbe =
	| { state: "down" }
	| { state: "timeout" }
	| { state: "ready"; health: ViewerHealth }
	| { state: "foreign"; message: string }
	| {
			state: "stale";
			health: ViewerHealth;
			canShutdown: boolean;
			reason: string;
	  };

function isTimeoutError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "TimeoutError" || error.name === "AbortError")
	);
}

/** Return the deterministic build fingerprint for the compiled `dist/viewer/*.js` modules. */
export function expectedViewerBuildId(): string | null {
	return viewerBuildId(dirname(SERVER_ENTRY));
}

/** Inspect any listener on the configured viewer loopback port without mutating it. */
export async function probeViewerServer(
	origin: string,
	config: ViewerConfig,
	expectedBuildId: string | null,
	timeoutMs = 700,
): Promise<ServerProbe> {
	let response: Response;
	try {
		response = await fetch(`${origin}/api/health`, {
			headers: { Connection: "close" },
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		// Do not confuse an overloaded event-loop timeout with a closed port.
		if (isTimeoutError(error)) return { state: "timeout" };
		return { state: "down" };
	}

	let value: unknown;
	try {
		value = await response.json();
	} catch {
		return {
			state: "foreign",
			message:
				"The viewer port is occupied by another application; change the viewer port",
		};
	}
	if (!response.ok || !value || typeof value !== "object") {
		return {
			state: "foreign",
			message:
				"The viewer port is occupied by another application or viewer version",
		};
	}

	const record = value as Record<string, unknown>;
	const protocol =
		typeof record["protocol"] === "string" ? record["protocol"] : "";
	const isCommsViewer = protocol.startsWith(COMMS_VIEWER_PREFIX);
	const isLegacyViewer = protocol.startsWith(LEGACY_BOARD_VIEWER_PREFIX);
	// Never send shutdown requests or owner keys to unrelated services (including other pi-* daemons).
	if (!isCommsViewer && !isLegacyViewer) {
		return {
			state: "foreign",
			message:
				"The viewer port is occupied by another application or viewer version",
		};
	}

	const health: ViewerHealth = {
		protocol,
		buildId: typeof record["buildId"] === "string" ? record["buildId"] : null,
		host: typeof record["host"] === "string" ? record["host"] : null,
		publicUrl:
			typeof record["publicUrl"] === "string" ? record["publicUrl"] : null,
		requireKey:
			typeof record["requireKey"] === "boolean" ? record["requireKey"] : null,
		pid:
			typeof record["pid"] === "number" && Number.isFinite(record["pid"])
				? record["pid"]
				: null,
	};

	if (protocol !== VIEWER_PROTOCOL) {
		return {
			state: "stale",
			health,
			canShutdown: isCommsViewer,
			reason: `An older viewer server (${protocol}${health.pid !== null ? `, PID ${health.pid}` : ""}) is running on port ${config.port}`,
		};
	}
	if (
		health.host !== config.host ||
		health.publicUrl !== config.publicUrl ||
		// FORK_MOD: older daemons cannot honor the configured viewer key policy.
		health.requireKey !== config.requireKey
	) {
		return {
			state: "stale",
			health,
			canShutdown: true,
			reason: `Viewer configuration changed${health.pid !== null ? ` (PID ${health.pid})` : ""}`,
		};
	}
	if (expectedBuildId && health.buildId !== expectedBuildId) {
		return {
			state: "stale",
			health,
			canShutdown: true,
			reason: `A newer viewer build is available${health.pid !== null ? ` (replacing PID ${health.pid})` : ""}`,
		};
	}
	return { state: "ready", health };
}

type ShutdownResult =
	| { outcome: "stopped"; lastSource: unknown }
	| { outcome: "already-ready"; health: ViewerHealth }
	| { outcome: "failed"; status?: number };

/**
 * Request graceful shutdown of a running `pi-comms-viewer/*` daemon and wait
 * until the port closes (or a concurrent caller brings up a ready replacement).
 */
export async function shutdownViewerServer(
	origin: string,
	config: ViewerConfig,
	key: string,
	expectedBuildId: string | null,
	allowAlreadyReady = true,
): Promise<ShutdownResult> {
	let lastSource: unknown = null;
	try {
		const response = await fetch(`${origin}/api/shutdown`, {
			method: "POST",
			headers: { Authorization: `Bearer ${key}`, Connection: "close" },
			signal: AbortSignal.timeout(3_000),
		});
		if (!response.ok) return { outcome: "failed", status: response.status };
		try {
			const payload: unknown = await response.json();
			if (
				payload &&
				typeof payload === "object" &&
				"lastSource" in payload &&
				payload.lastSource
			) {
				lastSource = payload.lastSource;
			}
		} catch {
			// Pre-patch daemons may close the socket right after flushing; keep waiting for exit.
		}
	} catch {
		// Pre-patch daemons or concurrent shutdowns can reset the socket right as they exit;
		// fall through to probe the port instead of failing prematurely.
	}

	for (let attempt = 0; attempt < 40; attempt++) {
		const probe = await probeViewerServer(origin, config, expectedBuildId, 500);
		if (probe.state === "down") {
			return { outcome: "stopped", lastSource };
		}
		if (allowAlreadyReady && probe.state === "ready") {
			return { outcome: "already-ready", health: probe.health };
		}
		await new Promise((resolve) => setTimeout(resolve, 75));
	}
	return { outcome: "failed" };
}

/** Spawn a detached viewer server from `dist/viewer/server.js` and wait until it reports ready. */
export async function spawnViewerServer(
	origin: string,
	config: ViewerConfig,
	expectedBuildId: string | null,
): Promise<ViewerHealth> {
	const logPath = join(stateDirectory(), "server.log");
	const log = openSync(logPath, "a", 0o600);
	let failure: Error | undefined;
	try {
		const child = spawn(process.execPath, [SERVER_ENTRY], {
			detached: true,
			stdio: ["ignore", log, log],
			windowsHide: true,
		});
		child.once("error", (error) => {
			failure = error;
		});
		child.unref();
	} finally {
		closeSync(log);
	}
	for (let attempt = 0; attempt < 30; attempt++) {
		if (failure) throw failure;
		const next = await probeViewerServer(origin, config, expectedBuildId);
		if (next.state === "ready") return next.health;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`Comms viewer did not start. Check ${logPath}`);
}

/** Ensure an up-to-date local viewer daemon is listening, replacing stale instances automatically. */
export async function ensureViewerServer(
	config: ViewerConfig,
	key: string,
): Promise<string> {
	const origin = `http://127.0.0.1:${config.port}`;
	const expectedBuildId = expectedViewerBuildId();
	const probe = await probeViewerServer(origin, config, expectedBuildId);
	if (probe.state === "ready") return origin;
	if (probe.state === "foreign") throw new Error(probe.message);
	if (probe.state === "timeout") {
		throw new Error(
			`Comms viewer on port ${config.port} did not respond in time; retry or restart it`,
		);
	}

	if (probe.state === "stale") {
		const hint =
			probe.health.pid !== null
				? ` Stop it (\`kill ${probe.health.pid}\`) and retry.`
				: " Restart the viewer server and retry.";
		if (!probe.canShutdown) {
			throw new Error(`${probe.reason}.${hint}`);
		}
		const shutdown = await shutdownViewerServer(
			origin,
			config,
			key,
			expectedBuildId,
			true,
		);
		if (shutdown.outcome === "already-ready") return origin;
		if (shutdown.outcome === "failed") {
			throw new Error(`${probe.reason}.${hint}`);
		}
	}

	await spawnViewerServer(origin, config, expectedBuildId);
	return origin;
}
