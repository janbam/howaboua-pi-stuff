import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import {
	SessionManager,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CODEX_ELAPSED_TIME_NOTICE_TYPE } from "@howaboua/pi-codex-wire/developer-history";
import {
	getChronologicalDeveloperNotice,
	projectCodexDeveloperHistory,
} from "../src/adapter/developer-history.ts";
import { registerElapsedTimeNotice } from "../src/adapter/elapsed-time-notice.ts";

/** Drive the real session journal in Pi's order: message_end, then appendMessage. */
function noticeHarness(
	sessionManager = SessionManager.inMemory(),
	enabled = true,
) {
	const handlers = new Map<
		string,
		(event: unknown, ctx: ExtensionContext) => void
	>();
	const ctx = { sessionManager } as ExtensionContext;
	const pi = {
		on: (
			name: string,
			handler: (event: unknown, ctx: ExtensionContext) => void,
		) => {
			handlers.set(name, handler);
		},
		appendEntry: (type: string, data: unknown) => {
			sessionManager.appendCustomEntry(type, data);
		},
	} as unknown as ExtensionAPI;
	registerElapsedTimeNotice(pi, () => enabled);
	return {
		deliver(message: UserMessage | AssistantMessage) {
			handlers.get("message_end")!({ message }, ctx);
			return sessionManager.appendMessage(message);
		},
		settle() {
			handlers.get("agent_settled")!({ type: "agent_settled" }, ctx);
		},
		notices() {
			return sessionManager
				.getBranch()
				.filter(
					(entry): entry is Extract<typeof entry, { type: "custom" }> =>
						entry.type === "custom" &&
						entry.customType === CODEX_ELAPSED_TIME_NOTICE_TYPE,
				);
		},
	};
}

/** Build a finalized assistant message with a request start time distinct from its end. */
function assistant(
	stopReason: AssistantMessage["stopReason"],
	timestamp = 0,
): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-responses",
		provider: "openai",
		model: "test",
		content:
			stopReason === "toolUse"
				? [{ type: "toolCall", id: "call_1", name: "test", arguments: {} }]
				: [{ type: "text", text: stopReason }],
		stopReason,
		timestamp,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

test("the first prompt and later prompts with elapsed notices disabled add no entry", () => {
	for (const enabled of [false, true]) {
		const harness = noticeHarness(SessionManager.inMemory(), enabled);
		harness.deliver({ role: "user", content: "First prompt", timestamp: 0 });
		assert.equal(harness.notices().length, 0);
		if (!enabled) {
			harness.deliver(assistant("stop"));
			harness.settle();
			harness.deliver({ role: "user", content: "New prompt", timestamp: 1 });
			assert.equal(harness.notices().length, 0);
		}
	}
});

test("failed attempts preserve mid-turn state until settlement, while a final clears it immediately", (t) => {
	const session = SessionManager.inMemory();
	const harness = noticeHarness(session);
	const finalId = harness.deliver(assistant("stop"));
	const finish = Date.parse(session.getEntry(finalId)!.timestamp);
	t.mock.method(Date, "now", () => finish + 45_000);
	harness.settle();
	harness.deliver({ role: "user", content: "Run start", timestamp: 1 });
	harness.deliver(assistant("toolUse"));
	harness.deliver(assistant("error"));
	harness.deliver({
		role: "user",
		content: "Steer while retrying",
		timestamp: 2,
	});
	harness.deliver(assistant("aborted"));
	harness.deliver({
		role: "user",
		content: "Steer before settling",
		timestamp: 3,
	});
	assert.equal(harness.notices().length, 1);

	harness.settle();
	harness.deliver({
		role: "user",
		content: "Prompt after abort",
		timestamp: 4,
	});
	assert.equal(harness.notices().length, 2);
	const fallback = harness.notices()[1];
	assert.ok(fallback);
	assert.equal(
		(fallback.data as { content: string }).content,
		"[45s since your last response]",
	);

	harness.deliver(assistant("toolUse"));
	harness.deliver(assistant("stop"));
	harness.deliver({
		role: "user",
		content: "Follow-up after final",
		timestamp: 5,
	});
	assert.equal(harness.notices().length, 3);
});

test("response duration fixes the gap before the prompt and replay keeps both together", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "pi-elapsed-notice-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const session = SessionManager.create(directory, directory);
	const harness = noticeHarness(session);
	const start = 1_000_000;
	harness.deliver({ ...assistant("stop", start), durationMs: 120_000 });
	harness.deliver(assistant("toolUse"));
	harness.deliver(assistant("aborted"));
	harness.settle();
	const now = t.mock.method(Date, "now", () => start + (2 * 60 + 16) * 60_000);
	const prompt = {
		role: "user",
		content: "Back again",
		timestamp: Date.now(),
	} as const;
	const promptId = harness.deliver(prompt);
	const [notice] = harness.notices();
	assert.ok(notice);
	assert.equal(session.getEntry(promptId)?.parentId, notice.id);

	const project = (manager: SessionManager) =>
		projectCodexDeveloperHistory(
			manager.getBranch(),
			manager.buildSessionContext().messages,
		);
	const messages = project(session);
	const developer = messages.at(-2);
	assert.ok(developer?.role === "custom");
	assert.deepEqual(getChronologicalDeveloperNotice(developer), {
		id: (notice.data as { id: string }).id,
		content: "[2h 14m since your last response]",
	});
	assert.deepEqual(messages.at(-1), prompt);
	assert.deepEqual(
		projectCodexDeveloperHistory(session.getBranch(), messages),
		messages,
	);

	// A compaction retaining the prompt's boundary retains its storage-only notice.
	now.mock.mockImplementation(() => start + 10 * 86_400_000);
	session.appendCompaction("Earlier work", notice.id, 100);
	const resumed = SessionManager.open(session.getSessionFile()!, directory);
	assert.deepEqual(project(resumed).slice(-2), messages.slice(-2));
	assert.equal(noticeHarness(resumed).notices().length, 1);
	noticeHarness(resumed).deliver({
		role: "user",
		content: "Resumed prompt",
		timestamp: Date.now(),
	});
	assert.equal(
		(project(resumed).at(-2) as { content: string }).content,
		"[9d 23h since your last response]",
	);
});
