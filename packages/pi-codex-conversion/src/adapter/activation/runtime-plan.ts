import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	isPreferredToolkitModel,
	isResponsesModel,
	supportsViewImageInputs,
} from "../prompt/model-support.ts";
import type { CodexConversionConfig } from "./config.ts";
import {
	executionModeIssue,
	isNotebookExecutionMode,
	type ExecutionMode,
} from "./execution-mode.ts";
import { getModelScopeOverride } from "./model-scope.ts";
import type { AdapterState } from "./state.ts";
import {
	APPLY_PATCH_TOOL_NAME,
	EXEC_TOOL_NAMES,
	NESTED_ADAPTER_TOOL_NAMES,
	TS_NOTEBOOK_TOOL_NAMES,
	VIEW_IMAGE_TOOL_NAME,
} from "./tool-set.ts";

type RuntimeContext = Pick<ExtensionContext, "model">;

interface RuntimePlanBase {
	ownedToolNames: string[];
}

export interface InactiveRuntimePlan extends RuntimePlanBase {
	kind: "inactive";
	missingToolNames?: string[];
	modeIssue?: string;
	/** Selected standalone tools, without the execution host or prompt conversion. */
	toolNames: string[];
	autoReasoning: false;
}

export interface ActiveRuntimePlan extends RuntimePlanBase {
	kind: ExecutionMode;
	toolNames: string[];
	nestedToolNames: string[];
	autoReasoning: boolean;
}

export type AdapterRuntimePlan = InactiveRuntimePlan | ActiveRuntimePlan;

export const ALL_CODEX_ADAPTER_TOOL_NAMES = [
	...NESTED_ADAPTER_TOOL_NAMES,
	...TS_NOTEBOOK_TOOL_NAMES,
];

export function resolveAdapterRuntimePlan(
	ctx: RuntimeContext,
	config: CodexConversionConfig,
	kind: ExecutionMode = config.executionMode,
): AdapterRuntimePlan {
	const { mode, modelOverrides, additionalProviders } = config.scope;
	const { model } = ctx;
	const mixed = mode === "codex-plus-extras";
	const codexAndConfigured = mode === "codex-and-configured";
	const listed =
		model && additionalProviders?.includes(model.provider.trim().toLowerCase());
	const preferred = isPreferredToolkitModel(model);
	const codexOrConfigured = preferred || (listed && isResponsesModel(model));
	// Legacy Codex and configured used standalone tools in place of conversion when either flag was set.
	const configuredStandalone =
		codexAndConfigured &&
		codexOrConfigured &&
		(config.tools.applyPatchOnly || config.tools.viewImageOnly);
	const override = model && getModelScopeOverride(modelOverrides, model);
	// Per-model Off suppresses the toolkit and standalone tools alike.
	const active =
		model &&
		(override ??
			(mode === "all" ||
				(mode === "automatic" && preferred) ||
				((mixed || codexAndConfigured) &&
					codexOrConfigured &&
					!configuredStandalone)));
	const base = { ownedToolNames: ALL_CODEX_ADAPTER_TOOL_NAMES };
	if (!active) {
		const standalone =
			model &&
			override !== false &&
			(mode === "extras" || (mixed && listed) || configuredStandalone);
		const toolNames: string[] = [];
		if (standalone) {
			if (config.tools.applyPatchOnly) toolNames.push(APPLY_PATCH_TOOL_NAME);
			if (
				config.tools.viewImageOnly &&
				(supportsViewImageInputs(model) || config.tools.viewImageFallback)
			)
				toolNames.push(VIEW_IMAGE_TOOL_NAME);
		}
		return { ...base, kind: "inactive", toolNames, autoReasoning: false };
	}
	// An unavailable execution runtime disables the whole toolkit, like missing tools.
	const modeIssue = executionModeIssue(kind);
	if (modeIssue)
		return {
			...base,
			kind: "inactive",
			toolNames: [],
			autoReasoning: false,
			modeIssue,
		};
	const supportsMidConvoEffort = Boolean(
		(model.compat as { supportsMidConvoEffort?: boolean } | undefined)
			?.supportsMidConvoEffort,
	);
	return {
		...base,
		kind,
		toolNames: [
			...(isNotebookExecutionMode(kind)
				? TS_NOTEBOOK_TOOL_NAMES
				: EXEC_TOOL_NAMES),
		],
		nestedToolNames: NESTED_ADAPTER_TOOL_NAMES,
		autoReasoning:
			config.tools.autoReasoning && model.reasoning && supportsMidConvoEffort,
	};
}

export function resolveAdapterRuntimePlanForState(
	ctx: RuntimeContext,
	state: Pick<
		AdapterState,
		"config" | "executionMode" | "availableToolNames" | "adapterEnabled"
	>,
): AdapterRuntimePlan {
	// The session switch suppresses the toolkit, including its standalone tools.
	if (state.adapterEnabled === false)
		return {
			ownedToolNames: ALL_CODEX_ADAPTER_TOOL_NAMES,
			kind: "inactive",
			toolNames: [],
			autoReasoning: false,
		};
	const plan = resolveAdapterRuntimePlan(
		ctx,
		state.config,
		state.executionMode,
	);
	const available = state.availableToolNames;
	if (!available || plan.kind === "inactive") return plan;
	const missingToolNames = plan.toolNames.filter(
		(name) => !available.includes(name),
	);
	return missingToolNames.length
		? {
				ownedToolNames: plan.ownedToolNames,
				kind: "inactive",
				toolNames: [],
				autoReasoning: false,
				missingToolNames,
			}
		: plan;
}

export function isAdapterRuntime(
	plan: AdapterRuntimePlan,
): plan is ActiveRuntimePlan {
	return plan.kind !== "inactive";
}
