import test from "node:test";
import assert from "node:assert/strict";
import {
	createEventBus,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { DEFAULT_CODEX_CONVERSION_CONFIG } from "../src/adapter/activation/config.ts";
import { syncAdapter } from "../src/adapter/activation/activation.ts";
import {
	ALL_CODEX_ADAPTER_TOOL_NAMES,
	resolveAdapterRuntimePlan,
} from "../src/adapter/activation/runtime-plan.ts";
import type { AdapterState } from "../src/adapter/activation/state.ts";
import {
	readSessionAdapterEnabled,
	writeSessionAdapterEnabled,
} from "../src/adapter/activation/session-state.ts";

test("session adapter preferences restore the exact builtin tool surface across branch switches", () => {
	const original = ["read", "bash", "edit", "write"];
	let activeTools = [...original];
	const available = [...original, ...ALL_CODEX_ADAPTER_TOOL_NAMES];
	const sessionManager = SessionManager.inMemory(process.cwd());
	const pi = {
		events: createEventBus(),
		getActiveTools: () => activeTools,
		getAllTools: () => available.map((name) => ({ name })),
		setActiveTools: (names: string[]) => {
			activeTools = names;
		},
		appendEntry: (customType: string, data: unknown) =>
			sessionManager.appendCustomEntry(customType, data),
	};
	const state: AdapterState = {
		adapterEnabled: true,
		enabled: false,
		executionMode: "code",
		config: {
			...structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG),
			executionMode: "code",
			scope: { mode: "extras", modelOverrides: {} },
			tools: { ...DEFAULT_CODEX_CONVERSION_CONFIG.tools, applyPatchOnly: true },
		},
	};
	const ctx = {
		hasUI: false,
		model: {
			provider: "unlisted",
			api: "anthropic-messages",
			id: "claude-sonnet",
		},
		sessionManager,
	};
	assert.equal(readSessionAdapterEnabled(ctx as never), true);
	const enabledBranch = sessionManager.appendMessage({
		role: "user",
		content: "Start",
		timestamp: 1,
	});

	// The active set retains builtin selections for branch replay. The loadout hook hides edit/write.
	assert.deepEqual(syncAdapter(pi as never, ctx as never, state).toolNames, [
		"apply_patch",
	]);
	assert.deepEqual(activeTools, [...original, "apply_patch"]);
	writeSessionAdapterEnabled(pi as never, false);
	const disabledBranch = sessionManager.getLeafId()!;
	state.adapterEnabled = readSessionAdapterEnabled(ctx as never);
	assert.equal(state.adapterEnabled, false);
	assert.equal(syncAdapter(pi as never, ctx as never, state).kind, "inactive");
	assert.deepEqual(activeTools, original);

	writeSessionAdapterEnabled(pi as never, true);
	state.adapterEnabled = readSessionAdapterEnabled(ctx as never);
	assert.equal(state.adapterEnabled, true);
	assert.deepEqual(syncAdapter(pi as never, ctx as never, state).toolNames, [
		"apply_patch",
	]);

	// Navigation must read only the active branch, not the latest preference in all session entries.
	sessionManager.branch(disabledBranch);
	state.adapterEnabled = readSessionAdapterEnabled(ctx as never);
	assert.equal(state.adapterEnabled, false);
	assert.equal(syncAdapter(pi as never, ctx as never, state).kind, "inactive");
	assert.deepEqual(activeTools, original);
	sessionManager.branch(enabledBranch);
	state.adapterEnabled = readSessionAdapterEnabled(ctx as never);
	assert.equal(state.adapterEnabled, true);
	assert.deepEqual(syncAdapter(pi as never, ctx as never, state).toolNames, [
		"apply_patch",
	]);
	assert.deepEqual(activeTools, [...original, "apply_patch"]);
});

test("mixed provider scope gives Responses providers the adapter and other listed providers enabled extras", () => {
	const config = {
		...structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG),
		executionMode: "code" as const,
		scope: {
			mode: "codex-plus-extras" as const,
			modelOverrides: {},
			additionalProviders: ["responses-proxy", "opencode-go"],
		},
		tools: { ...DEFAULT_CODEX_CONVERSION_CONFIG.tools, applyPatchOnly: true },
	};

	// Full adapter qualification wins over standalone toggles for Codex and listed Responses providers.
	for (const model of [
		{
			provider: "openai-codex",
			api: "openai-codex-responses",
			id: "gpt-6-astra",
			baseUrl: "https://chatgpt.com/backend-api",
		},
		{
			provider: "responses-proxy",
			api: "openai-responses",
			id: "claude-sonnet",
		},
	]) {
		const plan = resolveAdapterRuntimePlan({ model } as never, config);
		assert.deepEqual(
			{ kind: plan.kind, tools: plan.toolNames },
			{ kind: "code", tools: ["exec", "wait"] },
		);
		assert.equal(
			resolveAdapterRuntimePlan({ model } as never, {
				...config,
				tools: { ...config.tools, applyPatchOnly: false },
			}).kind,
			"code",
		);
	}

	// Other listed protocols get prompt-neutral extras, never an accidental full adapter.
	const ctx = {
		model: {
			provider: "opencode-go",
			api: "anthropic-messages",
			id: "claude-sonnet",
		},
	} as never;
	const extras = resolveAdapterRuntimePlan(ctx, config);
	assert.deepEqual(
		{ kind: extras.kind, tools: extras.toolNames },
		{ kind: "inactive", tools: ["apply_patch"] },
	);
	assert.equal(
		resolveAdapterRuntimePlan(ctx, {
			...config,
			tools: { ...config.tools, applyPatchOnly: false },
		}).toolNames.length,
		0,
	);
	assert.equal(
		resolveAdapterRuntimePlan(
			{
				model: {
					provider: "unlisted",
					api: "anthropic-messages",
					id: "claude-sonnet",
				},
			} as never,
			config,
		).toolNames.length,
		0,
	);
});
