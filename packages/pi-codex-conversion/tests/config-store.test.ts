import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	clearFolderCodexConversionConfig,
	getProjectCodexConversionConfigPath,
	hasFolderCodexConversionConfig,
	readEffectiveCodexConversionConfig,
	writeCodexConversionConfig,
} from "../src/adapter/activation/config-store.ts";
import { DEFAULT_CODEX_CONVERSION_CONFIG } from "../src/adapter/activation/config.ts";
import { buildAdapterSettings } from "../src/ui/settings/config-items-adapter.ts";

test("empty shortcut binding disables the shortcut instead of falling back to the default", () => {
	const root = mkdtempSync(join(tmpdir(), "pi-codex-config-shortcuts-"));
	try {
		const globalPath = join(root, "agent", "pi-codex-conversion.json");
		mkdirSync(join(root, "agent"), { recursive: true });
		writeFileSync(
			globalPath,
			JSON.stringify({
				ui: { backgroundShellToggleShortcut: "" },
			}),
			{ encoding: "utf8" },
		);

		// Explicit empty strings disable bindings, while untouched keys retain their defaults.
		const config = readEffectiveCodexConversionConfig({
			cwd: root,
			projectTrusted: true,
			globalConfigPath: globalPath,
		});
		assert.equal(config.ui.backgroundShellToggleShortcut, "");
		assert.equal(
			config.ui.backgroundShellPrevShortcut,
			DEFAULT_CODEX_CONVERSION_CONFIG.ui.backgroundShellPrevShortcut,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("elapsed notices default off and a saved project toggle can be cleared", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-codex-elapsed-config-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const options = {
		cwd: root,
		projectTrusted: true,
		globalConfigPath: join(root, "agent", "pi-codex-conversion.json"),
	};
	const config = readEffectiveCodexConversionConfig(options);
	assert.equal(config.prompt.elapsedTimeNotice, false);
	const setting = buildAdapterSettings(config, undefined).find(
		({ item }) => item.id === "elapsedTimeNotice",
	);
	assert.equal(setting?.item.currentValue, "off");
	const enabled = setting!.update!("on", config);
	const projectPath = getProjectCodexConversionConfigPath(root);

	assert.deepEqual(
		writeCodexConversionConfig(
			enabled,
			projectPath,
			true,
			options.globalConfigPath,
		),
		{ ok: true },
	);
	assert.equal(
		readEffectiveCodexConversionConfig(options).prompt.elapsedTimeNotice,
		true,
	);

	// A sparse project file with just this key is enough to activate the override.
	writeFileSync(
		projectPath,
		JSON.stringify({ prompt: { elapsedTimeNotice: true } }),
	);
	assert.equal(hasFolderCodexConversionConfig(root, true), true);
	assert.equal(
		readEffectiveCodexConversionConfig(options).prompt.elapsedTimeNotice,
		true,
	);
	assert.deepEqual(clearFolderCodexConversionConfig(root, true), { ok: true });
	assert.equal(
		readEffectiveCodexConversionConfig(options).prompt.elapsedTimeNotice,
		false,
	);
});
