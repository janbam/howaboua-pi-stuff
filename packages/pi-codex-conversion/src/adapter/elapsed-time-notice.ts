import { randomUUID } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	SessionEntry,
	SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import {
	CODEX_ELAPSED_TIME_NOTICE_ID,
	CODEX_ELAPSED_TIME_NOTICE_TYPE,
} from "@howaboua/pi-codex-wire/developer-history";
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
	isEnabled: () => boolean,
): void {
	let awaitingUserKickoff = false;

	// Pi prepares fresh user runs here. Steering and follow-ups drained by a
	// continuing run never pass this boundary, even when they start a retry.
	pi.on("before_agent_start", (event) => {
		awaitingUserKickoff = event.messageType === "user";
	});
	pi.on("agent_settled", () => {
		awaitingUserKickoff = false;
	});
	pi.on("session_start", () => {
		awaitingUserKickoff = false;
	});
	pi.on("message_end", ({ message }, ctx) => {
		if (message.role !== "user" || !awaitingUserKickoff) return;
		awaitingUserKickoff = false;
		if (!isEnabled()) return;

		// Use the latest successful final on this branch, even if it has been compacted.
		const previousFinal = ctx.sessionManager
			.getBranch()
			.findLast(isSuccessfulFinal);
		if (!previousFinal) return;
		// A retry may replace the message timestamp while keeping the original
		// stream clock. Persistence bounds the finish and covers missing duration.
		const { timestamp, durationMs } = previousFinal.message;
		const persistedAt = Date.parse(previousFinal.timestamp);
		const streamedEnd = timestamp + (durationMs ?? Number.NaN);
		const finishedAt =
			Number.isFinite(streamedEnd) && streamedEnd <= persistedAt
				? streamedEnd
				: persistedAt;
		if (!Number.isFinite(finishedAt)) return;

		// Pi persists the returned user message after this hook. Share its notice
		// ID so a branch that keeps only the notice cannot pair it with another prompt.
		const id = randomUUID();
		pi.appendEntry(CODEX_ELAPSED_TIME_NOTICE_TYPE, {
			protocol: 1,
			id,
			content: `[${formatElapsedTime(Date.now() - finishedAt)} since your last response]`,
		} satisfies CodexDeveloperMessageDetails & { content: string });
		const linkedPrompt = { ...message, [CODEX_ELAPSED_TIME_NOTICE_ID]: id };
		return { message: linkedPrompt };
	});
}
