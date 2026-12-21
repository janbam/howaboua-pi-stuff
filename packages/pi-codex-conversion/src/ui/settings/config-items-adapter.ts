import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexConversionConfig } from "../../adapter/activation/config.ts";
import { editorCommand } from "./config-editor.ts";
import {
	getModelScopeOverride,
	normalizeModelScopeMode,
	withModelScopeOverride,
} from "../../adapter/activation/model-scope.ts";
import { type ConfigSetting, setting, toggle } from "./config-items-shared.ts";

export function buildAdapterSettings(
	config: CodexConversionConfig,
	model: ExtensionContext["model"],
): ConfigSetting[] {
	return [
		setting(
			{
				id: "modelScope",
				description:
					"Choose which models use Codex tools and prompts. Automatic covers Codex and GPT models.",
				label: "Model scope",
				currentValue: MODEL_SCOPE_LABELS[config.scope.mode],
				values: Object.values(MODEL_SCOPE_LABELS),
			},
			(value, current) => ({
				...current,
				scope: {
					...current.scope,
					mode:
						normalizeModelScopeMode(
							Object.entries(MODEL_SCOPE_LABELS).find(
								([, label]) => label === value,
							)?.[0],
						) ?? current.scope.mode,
				},
			}),
		),
		...(model ? [currentModelSetting(config, model)] : []),
		setting(
			{
				id: "appendSystemPromptFile",
				label: "Append CODEX_APPEND_SYSTEM.md",
				description:
					"Include the optional Codex prompt appendix from Pi's agent directory.",
				currentValue: config.prompt.appendSystemPromptFile ? "on" : "off",
				values: ["off", "on"],
			},
			(value, current) => ({
				...current,
				prompt: { ...current.prompt, appendSystemPromptFile: value === "on" },
			}),
		),
		setting(
			{
				id: "heavySystemPromptOverwrite",
				description:
					"Replace Pi's default system instructions with shorter Codex guidance. Keeps instructions from other extensions.",
				label: "Compact system prompt",
				currentValue: config.prompt.heavySystemPromptOverwrite ? "on" : "off",
				values: ["off", "on"],
			},
			(value, current) => ({
				...current,
				prompt: {
					...current.prompt,
					heavySystemPromptOverwrite: value === "on",
				},
			}),
		),
		setting(
			{
				id: "currentTimeReminderMinutes",
				label: "Current time reminders",
				description:
					"Add periodic UTC time stamps during active work. Never starts a turn on its own.",
				currentValue:
					config.prompt.currentTimeReminderMinutes === 0
						? "off"
						: `${config.prompt.currentTimeReminderMinutes} mins`,
				values: ["off", "30 mins", "60 mins"],
			},
			(value, current) => ({
				...current,
				prompt: {
					...current.prompt,
					currentTimeReminderMinutes:
						value === "30 mins" ? 30 : value === "60 mins" ? 60 : 0,
				},
			}),
		),
		// FORK_MOD: opt in to elapsed notices independently of periodic time reminders.
		toggle(
			"elapsedTimeNotice",
			"Elapsed time before prompts",
			config.prompt.elapsedTimeNotice,
			(elapsedTimeNotice, current) => ({
				...current,
				prompt: { ...current.prompt, elapsedTimeNotice },
			}),
			"Tell the model how long it has been since its last final response when a normal prompt arrives. Requires developer message support.",
		),
		{
			item: {
				id: "editConfig",
				description:
					"Open this scope's config file in your editor for advanced settings.",
				label: "Edit config",
				currentValue: editorCommand() ? "Open" : "Set $EDITOR",
				values: editorCommand() ? ["Open"] : [],
			},
			action: "edit-config",
		},
	];
}

export const MODEL_SCOPE_LABELS = {
	automatic: "Automatic (Codex and GPT)",
	all: "All providers",
	selected: "Selected models",
	"codex-and-configured": "Codex and configured",
	"codex-plus-extras": "Codex + Extra tools",
	extras: "Extra tools only",
} as const;

function currentModelSetting(
	config: CodexConversionConfig,
	{ provider, id }: NonNullable<ExtensionContext["model"]>,
): ConfigSetting {
	const model = { provider, id };
	const override = getModelScopeOverride(config.scope.modelOverrides, model);
	return setting(
		{
			id: "currentModelScope",
			label: "Current model",
			description: `Override model scope for ${provider}/${id}. Default follows model scope.`,
			currentValue:
				override === true ? "On" : override === false ? "Off" : "Default",
			values: ["Default", "On", "Off"],
		},
		(value, current) => ({
			...current,
			scope: {
				...current.scope,
				modelOverrides: withModelScopeOverride(
					current.scope.modelOverrides,
					model,
					value === "Default" ? null : value === "On",
				),
			},
		}),
	);
}
