import { randomUUID } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
	SessionEntry,
	SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { CODEX_ELAPSED_TIME_NOTICE_TYPE } from "@howaboua/pi-codex-wire/developer-history";
import type { CodexDeveloperMessageDetails } from "../developer-messages.ts";

/** Format a wall-clock gap with at most two units and no fractional values. */
function formatElapsedTime(milliseconds: number): string {
	const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
	const minutes = Math.floor(seconds / 60);
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);
	if (days) return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
	if (hours) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
	if (minutes) return `${minutes}m`;
	return `${seconds}s`;
}

/** A completed assistant response with no tools or recovery still due. */
function isSuccessfulFinal(
	entry: SessionEntry,
): entry is SessionMessageEntry & { message: AssistantMessage } {
	return (
		entry.type === "message" &&
		entry.message.role === "assistant" &&
		entry.message.stopReason === "stop" &&
		!entry.message.content.some((block) => block.type === "toolCall")
	);
}

/** Record each enabled normal user turn's gap as durable developer history. */
export function registerElapsedTimeNotice(
	pi: ExtensionAPI,
	isEnabled: (ctx: ExtensionContext) => boolean,
): void {
	let midWork = false;

	// Track delivered messages using pi-reply's classification, including during retries.
	pi.on("agent_settled", () => {
		midWork = false;
	});
	pi.on("session_start", () => {
		midWork = false;
	});
	pi.on("message_end", ({ message }, ctx) => {
		if (message.role === "assistant") {
			if (message.stopReason === "error" || message.stopReason === "aborted")
				return;
			midWork = message.content.some((block) => block.type === "toolCall");
			return;
		}
		if (message.role !== "user" || midWork || !isEnabled(ctx)) return;

		// Use the latest successful final on this branch, even if it has been compacted.
		const previousFinal = ctx.sessionManager
			.getBranch()
			.findLast(isSuccessfulFinal);
		if (!previousFinal) return;
		// Pi measures streamed duration from request start. Older responses and
		// deferred results may only have the session entry's persistence time.
		const { timestamp, durationMs } = previousFinal.message;
		const finishedAt =
			durationMs === undefined
				? Date.parse(previousFinal.timestamp)
				: timestamp + durationMs;
		if (!Number.isFinite(finishedAt)) return;

		// Pi persists the user message after this hook. Append storage-only history
		// here so normal projection and replay place the notice before that message.
		pi.appendEntry(CODEX_ELAPSED_TIME_NOTICE_TYPE, {
			protocol: 1,
			id: randomUUID(),
			content: `[${formatElapsedTime(Date.now() - finishedAt)} since your last response]`,
		} satisfies CodexDeveloperMessageDetails & { content: string });
	});
}
