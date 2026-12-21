import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CODEX_ELAPSED_TIME_NOTICE_TYPE } from "@howaboua/pi-codex-wire/developer-history";
import {
	getChronologicalDeveloperNotice,
	projectCodexDeveloperHistory,
} from "../src/adapter/developer-history.ts";
import { registerElapsedTimeNotice } from "../src/adapter/elapsed-time-notice.ts";
import registerCodexConversion from "../src/index.ts";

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

test(
	"the first normal Anthropic prompt after reload starts with the elapsed notice block",
	{ timeout: 15_000 },
	async (t) => {
		const directory = mkdtempSync(join(tmpdir(), "pi-elapsed-notice-reload-"));
		const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
		process.env["PI_CODING_AGENT_DIR"] = directory;
		t.after(() => {
			if (previousAgentDir === undefined)
				delete process.env["PI_CODING_AGENT_DIR"];
			else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
			rmSync(directory, { recursive: true, force: true });
		});

		// Capture the real Anthropic request locally, with no external inference or credentials.
		const requests: { messages: { role: string; content: unknown }[] }[] = [];
		const server = createServer((request, response) => {
			request.setEncoding("utf8");
			let body = "";
			request.on("data", (chunk: string) => {
				body += chunk;
			});
			request.on("end", () => {
				requests.push(JSON.parse(body) as (typeof requests)[number]);
				response.writeHead(400, { "content-type": "application/json" });
				response.end(
					JSON.stringify({
						type: "error",
						error: {
							type: "invalid_request_error",
							message: "Local request captured",
						},
					}),
				);
			});
		});
		t.after(() => {
			server.close();
			server.closeAllConnections();
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const providerId = "local-anthropic";
		const modelId = "claude-opus-5-5";
		const modelsPath = join(directory, "models.json");
		writeFileSync(
			modelsPath,
			JSON.stringify({
				providers: {
					[providerId]: {
						api: "anthropic-messages",
						apiKey: "local-test",
						baseUrl: `http://127.0.0.1:${address.port}`,
						models: [
							{
								id: modelId,
								name: modelId,
								input: ["text"],
								contextWindow: 200_000,
								maxTokens: 4_000,
							},
						],
					},
				},
			}),
		);
		writeFileSync(
			join(directory, "pi-codex-conversion.json"),
			JSON.stringify({
				settingsVersion: 1,
				executionMode: "code",
				prompt: {
					elapsedTimeNotice: true,
					currentTimeReminderMinutes: 30,
					appendSystemPromptFile: false,
				},
			}),
		);
		const settingsManager = SettingsManager.inMemory();
		settingsManager.setRetryEnabled(false);
		settingsManager.setCompactionEnabled(false);
		settingsManager.setCacheWarmingMode("off");
		const modelRuntime = await ModelRuntime.create({
			modelsPath,
			authPath: join(directory, "auth.json"),
			modelsStorePath: join(directory, "models-store.json"),
			refreshOnCreate: false,
		});
		const model = modelRuntime.getModel(providerId, modelId);
		assert.ok(model?.api === "anthropic-messages");

		// Resume a saved final after steering and settlement metadata on the same branch.
		const journal = SessionManager.create(directory, directory);
		const now = Date.now();
		const clock = t.mock.method(Date, "now", () => now);
		journal.appendMessage({
			role: "user",
			content: "Earlier prompt",
			timestamp: now - 630_000,
		});
		journal.appendCustomEntry("pi-reply-injected", {
			timestamp: now - 628_000,
		});
		journal.appendMessage({
			role: "user",
			content: "Steering",
			timestamp: now - 628_000,
		});
		journal.appendMessage({
			...assistant("stop", now - 610_000),
			api: model.api,
			provider: model.provider,
			model: model.id,
			durationMs: 5_000,
		});
		journal.appendCustomEntry("notes-compaction:settled:v1");
		const resourceLoader = new DefaultResourceLoader({
			cwd: directory,
			agentDir: directory,
			settingsManager,
			extensionFactories: [registerCodexConversion],
			noExtensions: true,
			noSkills: true,
			noContextFiles: true,
		});
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: directory,
			agentDir: directory,
			sessionManager: journal,
			resourceLoader,
			settingsManager,
			modelRuntime,
			model,
		});
		t.after(() => session.dispose());
		await session.bindExtensions({});
		await session.reload();
		const humanText = "Normal prompt after reload";
		await session.prompt(humanText);

		// The journal stores the notice separately and the request adds exactly one leading block.
		const entries = journal.getBranch();
		const noticeIndex = entries.findIndex(
			(entry) =>
				entry.type === "custom" &&
				entry.customType === CODEX_ELAPSED_TIME_NOTICE_TYPE,
		);
		assert.ok(noticeIndex >= 0);
		const prompt = entries[noticeIndex + 1];
		assert.ok(prompt?.type === "message" && prompt.message.role === "user");
		assert.deepEqual(prompt.message.content, [
			{ type: "text", text: humanText },
		]);
		assert.equal(requests.length, 1);
		const messages = requests[0]!.messages;
		const promptIndex = messages.findIndex((message) =>
			JSON.stringify(message.content).includes(humanText),
		);
		assert.ok(promptIndex > 0);
		const requestPrompt = messages[promptIndex];
		assert.ok(requestPrompt?.role === "user");
		const humanContent = requestPrompt.content;
		assert.ok(Array.isArray(humanContent));
		assert.equal(humanContent.length, 2);
		assert.deepEqual(humanContent[0], {
			type: "text",
			text: "<system-notification>10m since your last response</system-notification>\n\n",
		});
		assert.equal(humanContent[1].text, humanText);
		assert.equal(
			messages.filter(({ content }) =>
				JSON.stringify(content).includes("<system-notification>"),
			).length,
			1,
		);

		// Moving the clock changes the next gap while the first notice stays byte-identical.
		clock.mock.mockImplementation(() => now + 60_000);
		await session.prompt("Another prompt");
		assert.equal(requests.length, 2);
		const replayContent = requests[1]!.messages[promptIndex]?.content;
		assert.ok(Array.isArray(replayContent));
		assert.deepEqual(replayContent[0], humanContent[0]);
		assert.equal(replayContent[1].text, humanText);
	},
);
