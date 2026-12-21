import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isCodexDeveloperMessageDetails } from "./developer-delivery/contract.js";

export const CODEX_CONTEXT_BRIEFING_TYPE = "codex-context-briefing";
export const CODEX_CURRENT_TIME_REMINDER_TYPE = "codex-current-time-reminder";
// FORK_MOD: storage-only notice appended immediately before an incoming user message.
export const CODEX_ELAPSED_TIME_NOTICE_TYPE = "codex-elapsed-time-notice";
/** FORK_MOD: persisted user-message field linking it to its original notice ID. */
export const CODEX_ELAPSED_TIME_NOTICE_ID = "codexElapsedTimeNoticeId";
export const CODEX_TOOLKIT_UPDATE_TYPE = "codex-toolkit-update";
export const CODEX_BINDING_STATUS_TYPES = {
	ts: "codex-notebook-status",
	vm: "vm-binding-status",
} as const;

const CONTENT_ENTRY_TYPES = new Set<string>([
	CODEX_CONTEXT_BRIEFING_TYPE,
	CODEX_ELAPSED_TIME_NOTICE_TYPE, // FORK_MOD: project elapsed notices through the shared replay path.
	CODEX_TOOLKIT_UPDATE_TYPE,
	CODEX_BINDING_STATUS_TYPES.ts,
	CODEX_BINDING_STATUS_TYPES.vm,
]);

export function isChronologicalDeveloperEntryType(customType: string): boolean {
	return (
		customType === CODEX_CURRENT_TIME_REMINDER_TYPE ||
		CONTENT_ENTRY_TYPES.has(customType)
	);
}

/** Read the notice ID Pi stored on a prompt, regardless of context edits to its content. */
function promptElapsedTimeNoticeId(message: AgentMessage): string | undefined {
	if (message.role !== "user" || !(CODEX_ELAPSED_TIME_NOTICE_ID in message))
		return undefined;
	const id = message[CODEX_ELAPSED_TIME_NOTICE_ID];
	return typeof id === "string" ? id : undefined;
}

/** FORK_MOD: exclude notices whose prompts were dropped by branching, a history cut, or a context edit. */
export function filterOrphanedElapsedTimeNotices(
	messages: readonly AgentMessage[],
): AgentMessage[] {
	const promptIds = new Set(messages.map(promptElapsedTimeNoticeId));
	return messages.filter(
		(message) =>
			message.role !== "custom" ||
			message.customType !== CODEX_ELAPSED_TIME_NOTICE_TYPE ||
			(isCodexDeveloperMessageDetails(message.details) &&
				promptIds.has(message.details.id)),
	);
}

/** FORK_MOD: put each fallback notice inside its original prompt for this request. */
export function projectElapsedTimeNoticeFallback(
	messages: readonly AgentMessage[],
): AgentMessage[] {
	const projected: AgentMessage[] = [];
	const notices = new Map<string, string>();
	for (const message of messages) {
		// Consume notice entries here. Only the matching later prompt can use one.
		if (
			message.role === "custom" &&
			message.customType === CODEX_ELAPSED_TIME_NOTICE_TYPE
		) {
			if (
				isCodexDeveloperMessageDetails(message.details) &&
				typeof message.content === "string"
			)
				notices.set(message.details.id, message.content);
			continue;
		}
		const id = promptElapsedTimeNoticeId(message);
		const notice = id === undefined ? undefined : notices.get(id);
		if (message.role !== "user" || id === undefined || notice === undefined) {
			projected.push(message);
			continue;
		}
		notices.delete(id);

		// Preserve the original blocks and use one user item so Anthropic adds no separator.
		const content =
			typeof message.content === "string"
				? [{ type: "text" as const, text: message.content }]
				: message.content;
		const text = notice.replace(/^\[(.*)\]$/, "$1");
		projected.push({
			...message,
			content: [
				{
					type: "text",
					text: `<system-notification>${text}</system-notification>\n\n`,
				},
				...content,
			],
		});
	}
	return projected;
}

export function formatUtcMinute(date: Date): string {
	return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Project persisted chronological developer custom entries into virtual custom messages
 * using only their minimal wire envelope (`{ protocol: 1, id, content }` or `{ protocol: 1, id, time }`).
 * Callers keep any richer entry-specific fields opaque on `details`.
 */
export function projectChronologicalDeveloperEntry(
	entry: SessionEntry,
): SessionEntry {
	if (entry.type !== "custom") return entry;
	if (entry.customType === CODEX_CURRENT_TIME_REMINDER_TYPE) {
		const data: unknown = entry.data;
		if (
			!isCodexDeveloperMessageDetails(data) ||
			!("time" in data) ||
			typeof data.time !== "number" ||
			!Number.isFinite(data.time) ||
			Number.isNaN(new Date(data.time).getTime())
		)
			throw new Error("Malformed persisted current time reminder");
		const utc = formatUtcMinute(new Date(data.time));
		return {
			...entry,
			type: "custom_message",
			display: false,
			details: data,
			content: `<current_time_reminder>\n${utc}\n</current_time_reminder>`,
		};
	}
	if (!CONTENT_ENTRY_TYPES.has(entry.customType)) return entry;
	const data: unknown = entry.data;
	if (
		!isCodexDeveloperMessageDetails(data) ||
		!("content" in data) ||
		typeof data.content !== "string" ||
		(entry.customType !== CODEX_TOOLKIT_UPDATE_TYPE && !data.content.trim())
	)
		throw new Error(`Malformed persisted ${entry.customType} entry`);
	return {
		...entry,
		type: "custom_message",
		display: false,
		details: data,
		content: data.content,
	};
}

export type SessionContextBuilder = (
	entries: SessionEntry[],
	leafId?: string | null,
	byId?: Map<string, SessionEntry>,
) => { messages: AgentMessage[] };

export interface ProjectDeveloperHistoryOptions {
	buildSessionContext: SessionContextBuilder;
	extraEntryTypes?: ReadonlySet<string> | undefined;
	projectExtraEntry?: ((entry: SessionEntry) => SessionEntry) | undefined;
	retireBeforeCompaction?:
		| {
				customType: string;
				getId: (data: unknown) => string;
		  }
		| undefined;
}

/** Rehydrate virtual bookkeeping only in model context; leave Pi's tree and stored entries intact. */
export function projectDeveloperHistory(
	entries: readonly SessionEntry[],
	options: ProjectDeveloperHistoryOptions,
	messages?: readonly AgentMessage[],
	leafId?: string | null,
): AgentMessage[] {
	const {
		buildSessionContext,
		extraEntryTypes,
		projectExtraEntry,
		retireBeforeCompaction,
	} = options;
	const isVirtualCustomType = (customType: string) =>
		isChronologicalDeveloperEntryType(customType) ||
		Boolean(extraEntryTypes?.has(customType));
	const isVirtualMessage = (
		message: AgentMessage,
	): message is Extract<AgentMessage, { role: "custom" }> =>
		message.role === "custom" && isVirtualCustomType(message.customType);

	const retired = new Set<string>();
	const survives = (message: AgentMessage) =>
		!retireBeforeCompaction ||
		message.role !== "custom" ||
		message.customType !== retireBeforeCompaction.customType ||
		!retired.has(retireBeforeCompaction.getId(message.details));

	if (
		messages &&
		!entries.some(
			(entry) =>
				(entry.type === "custom" && isVirtualCustomType(entry.customType)) ||
				(retireBeforeCompaction !== undefined &&
					entry.type === "custom_message" &&
					entry.customType === retireBeforeCompaction.customType),
		)
	)
		return messages.filter(survives);

	const byId = new Map<string, SessionEntry>();
	for (const entry of entries) byId.set(entry.id, entry);
	if (retireBeforeCompaction) {
		let ancestor =
			leafId === null ? undefined : leafId ? byId.get(leafId) : entries.at(-1);
		let compacted = false;
		while (ancestor) {
			if (ancestor.type === "compaction") compacted = true;
			if (
				compacted &&
				(ancestor.type === "custom" || ancestor.type === "custom_message") &&
				ancestor.customType === retireBeforeCompaction.customType
			)
				retired.add(
					retireBeforeCompaction.getId(
						ancestor.type === "custom" ? ancestor.data : ancestor.details,
					),
				);
			ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
		}
	}

	messages = messages?.filter(survives);
	const virtualIds = new Set<string>();
	const projectedEntries = entries.map((entry): SessionEntry => {
		const projected =
			projectExtraEntry &&
			entry.type === "custom" &&
			extraEntryTypes?.has(entry.customType)
				? projectExtraEntry(entry)
				: projectChronologicalDeveloperEntry(entry);
		byId.set(projected.id, projected);
		if (
			projected !== entry &&
			projected.type === "custom_message" &&
			isCodexDeveloperMessageDetails(projected.details) &&
			!retired.has(projected.details.id)
		)
			virtualIds.add(projected.details.id);
		return projected;
	});
	if (messages && virtualIds.size === 0) return [...messages];

	const reconstructed = buildSessionContext(
		projectedEntries,
		leafId,
		byId,
	).messages.filter(survives);
	const headSystemIndex = reconstructed.findIndex(
		(message) => message.role === "system",
	);
	if (
		headSystemIndex > 0 &&
		reconstructed.slice(0, headSystemIndex).every(isVirtualMessage)
	) {
		reconstructed.unshift(...reconstructed.splice(headSystemIndex, 1));
	}
	if (!messages) return filterOrphanedElapsedTimeNotices(reconstructed); // FORK_MOD: validate against the selected branch.

	const messageKey = (message: AgentMessage): string =>
		JSON.stringify([
			message.role,
			message.timestamp,
			message.role === "custom"
				? isVirtualMessage(message) &&
					isCodexDeveloperMessageDetails(message.details)
					? message.details.id
					: message.customType
				: message.role === "toolResult"
					? message.toolCallId
					: undefined,
		]);

	const positions = new Map<string, number[]>();
	messages.forEach((message, index) => {
		const key = messageKey(message);
		const indices = positions.get(key) ?? [];
		indices.push(index);
		positions.set(key, indices);
	});
	const insertions = new Map<number, AgentMessage[]>();
	let pending: AgentMessage[] = [];
	const firstConversation = reconstructed.find(
		(message) => message.role !== "system" && !isVirtualMessage(message),
	);
	let anchorSurvives =
		!firstConversation || positions.has(messageKey(firstConversation));
	const leadingSystem = messages[0]?.role === "system";
	const insertPending = (index: number) => {
		if (!pending.length) return;
		const position = leadingSystem && index === 0 ? 1 : index;
		insertions.set(position, [...(insertions.get(position) ?? []), ...pending]);
		pending = [];
	};
	let last = -1;
	for (const message of reconstructed) {
		const index = positions.get(messageKey(message))?.shift();
		if (index !== undefined) {
			insertPending(index);
			last = index;
			if (message.role !== "system" && !isVirtualMessage(message))
				anchorSurvives = true;
		} else if (
			isVirtualMessage(message) &&
			isCodexDeveloperMessageDetails(message.details) &&
			virtualIds.has(message.details.id)
		) {
			if (anchorSurvives) pending.push(message);
		} else if (message.role !== "system") {
			anchorSurvives = false;
			pending = [];
		}
	}
	insertPending(last + 1);
	const result: AgentMessage[] = [];
	for (let index = 0; index < messages.length; index++) {
		const inserted = insertions.get(index);
		if (inserted) for (const message of inserted) result.push(message);
		result.push(messages[index]!);
	}
	for (const message of insertions.get(messages.length) ?? [])
		result.push(message);
	return filterOrphanedElapsedTimeNotices(result); // FORK_MOD: also validate against the live context cut.
}
