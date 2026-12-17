import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveFastModeServiceTier } from "../adapter/activation/fast-mode.ts";
import { resolveProviderPolicy } from "../adapter/provider-policy.ts";
import type { ProviderState } from "../adapter/state.ts";
import { fetchCodexUsageStatus } from "../codex-usage/client.ts";
import { formatResetShort } from "../codex-usage/format.ts";
import type { CodexUsageWindow } from "../codex-usage/payload.ts";
import { codexUltrafastCostMultiplier } from "../providers/openai-codex/usage.ts";

const STATUS_KEY = "codex-provider";

export function createCodexProviderStatus(state: ProviderState) {
	let generation = 0;
	let tick: ReturnType<typeof setTimeout> | undefined;
	const clear = (ctx: ExtensionContext) => {
		clearTimeout(tick);
		generation++;
		if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, undefined);
	};
	return {
		clear,
		async refresh(ctx: ExtensionContext): Promise<void> {
			clearTimeout(tick);
			const current = ++generation;
			if (!ctx.hasUI) return;
			const policy = resolveProviderPolicy(ctx, state.config);
			if (!state.config.ui.statusLine || !policy.verbosityOverride) {
				ctx.ui.setStatus(STATUS_KEY, undefined);
				return;
			}
			const { openai } = state.config;
			const usage = policy.codexTransport
				? await fetchCodexUsageStatus(ctx)
				: undefined;
			if (generation !== current) return;
			const fast = policy.serviceTierOverride
				? resolveFastModeServiceTier(openai.fast, ctx.model?.id)
				: undefined;
			const labels = [
				policy.configuredResponsesModel ? "configured model" : undefined,
				fast === "priority" ? "fast" : fast,
				fast === "ultrafast" &&
				codexUltrafastCostMultiplier(ctx.model?.id) === undefined
					? "base cost estimate"
					: undefined,
				policy.codexTransport && openai.daybreak ? "Daybreak" : undefined,
			];
			const render = () => {
				let counting = false;
				// FORK_MOD: compact quota without "left"; the reset countdown shrinks to a short suffix.
				const quota = (label: string, window: CodexUsageWindow | undefined) => {
					if (window?.usedPercent === undefined) return;
					const left = 100 - Math.max(0, Math.min(100, window.usedPercent));
					const text = `${label}: ${Math.round(left)}%`;
					if (!window.resetsAt || window.resetsAt * 1000 <= Date.now())
						return text;
					counting = true;
					return `${text} ↻${formatResetShort(window.resetsAt)}`;
				};
				const parts = [
					...labels,
					quota("5h", usage?.fiveHour),
					quota("weekly", usage?.weekly),
				]
					.filter(Boolean)
					.join(" • ");
				const { theme } = ctx.ui;
				// FORK_MOD: reserve footer space for live signals and quota. Settings expose compaction and verbosity.
				ctx.ui.setStatus(
					STATUS_KEY,
					theme.fg("accent", "Codex") +
						(parts ? theme.fg("dim", ` • ${parts}`) : ""),
				);
				// Re-render while a reset countdown is visible so it stays current.
				if (counting) tick = setTimeout(render, 60_000).unref();
			};
			render();
		},
	};
}
