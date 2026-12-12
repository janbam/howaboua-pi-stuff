import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readCodexAppendSystemPrompt } from "../src/prompt/append-system-prompt.ts";
import {
	prepareCodexSystemPrompt,
	type PiSystemPromptOptions,
} from "../src/prompt/build-system-prompt.ts";

test("the user-owned Codex appendix stays last without rewriting its source file", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pi-codex-appendix-"));
	const appendixPath = join(directory, "CODEX_APPEND_SYSTEM.md");
	await writeFile(appendixPath, "  Personal Codex tail.\n", { mode: 0o600 });
	try {
		const appendix = readCodexAppendSystemPrompt(directory);
		assert.equal(appendix, "Personal Codex tail.");
		const options: PiSystemPromptOptions = {
			selectedTools: ["exec_command"],
			hiddenTools: [],
			toolSnippets: {},
			toolGuidelines: {},
			promptGuidelines: [],
			appendSystemPrompt: "",
			sections: { extension_context: "Keep extension section" },
			cwd: directory,
			contextFiles: [],
			skills: [],
		};

		// Conversion places the normalized appendix after every generated and extension section.
		prepareCodexSystemPrompt(options, {
			shell: "/bin/bash",
			codexAppendSystemPrompt: appendix,
		});
		assert.equal(Object.keys(options.sections!).at(-1), "codex_append_system");
		assert.equal(
			options.sections!["codex_append_system"],
			"Personal Codex tail.",
		);

		// Repeated preparation replaces or removes the tail instead of stacking it.
		prepareCodexSystemPrompt(options, {
			shell: "/bin/bash",
			codexAppendSystemPrompt: "Replacement Codex tail.",
		});
		assert.equal(Object.keys(options.sections!).at(-1), "codex_append_system");
		assert.equal(
			options.sections!["codex_append_system"],
			"Replacement Codex tail.",
		);
		prepareCodexSystemPrompt(options, { shell: "/bin/bash" });
		assert.equal("codex_append_system" in options.sections!, false);

		// A forced prompt carries the appendix as its final opaque section too.
		const forced: PiSystemPromptOptions = {
			...options,
			sections: {},
			forceSystemPrompt: "Forced by an earlier extension",
		};
		prepareCodexSystemPrompt(forced, {
			shell: "/bin/bash",
			codexAppendSystemPrompt: appendix,
		});
		assert.ok(
			forced.forceSystemPrompt!.endsWith(
				"<codex_append_system>\nPersonal Codex tail.\n</codex_append_system>",
			),
		);
		assert.equal(
			readCodexAppendSystemPrompt(join(directory, "missing")),
			undefined,
		);
		assert.equal(
			await readFile(appendixPath, "utf8"),
			"  Personal Codex tail.\n",
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
