import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { accessKey, loadConfig } from "./config.ts";
import type { ViewSource } from "./contracts.ts";
import { ensureViewerServer } from "./daemon.ts";
import { parseSource } from "./source.ts";

export type ViewerSource = (
	ctx: ExtensionContext,
	sessionName: string | undefined,
) => ViewSource | Promise<ViewSource>;

/** Notify the viewer URL and launch the configured browser opener when available. */
export async function openBoardUrl(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	url: string,
): Promise<void> {
	const config = await loadConfig();
	ctx.ui.notify(url, "info");
	if (config.openCommand) {
		const [command, ...commandArgs] = config.openCommand;
		if (!command) return;
		try {
			const result = await pi.exec(command, [...commandArgs, url], {
				timeout: 5_000,
			});
			if (result.code !== 0) throw new Error("Browser opener failed");
		} catch {
			ctx.ui.notify(
				"The viewer is ready, but the browser did not open. Open the link above.",
				"warning",
			);
		}
	}
}

/** Start (or reuse/upgrade) the unified Notes + Board viewer server and open a view link. */
export async function openCommsViewer(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	source: ViewerSource,
): Promise<void> {
	try {
		const view = parseSource(await source(ctx, pi.getSessionName()));
		const config = await loadConfig();
		const key = await accessKey();
		const origin = await ensureViewerServer(config, key);
		const response = await fetch(`${origin}/api/open`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(view),
			signal: AbortSignal.timeout(10_000),
		});
		const value: unknown = await response.json();
		if (
			!response.ok ||
			!value ||
			typeof value !== "object" ||
			!("url" in value) ||
			typeof value.url !== "string"
		) {
			throw new Error(
				value &&
					typeof value === "object" &&
					"error" in value &&
					typeof value.error === "string"
					? value.error
					: "Could not open the viewer",
			);
		}
		await openBoardUrl(pi, ctx, value.url);
	} catch (error) {
		ctx.ui.notify(
			`Comms viewer: ${error instanceof Error ? error.message : String(error)}`,
			"error",
		);
	}
}
