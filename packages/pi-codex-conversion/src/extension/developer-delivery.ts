import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerDeveloperMessageHost } from "@howaboua/pi-codex-wire/developer-delivery";
import { supportsResponsesDeveloperRole } from "@howaboua/pi-codex-wire/developer-carriers"; // FORK_MOD: respect the route's developer role opt-out.
import {
	isAdapterRuntime,
	resolveAdapterRuntimePlanForState,
} from "../adapter/activation/runtime-plan.ts";
import type { AdapterState } from "../adapter/activation/state.ts";

export function toolkitDeveloperMessagesActive(
	ctx: Pick<ExtensionContext, "model">,
	state: AdapterState,
): boolean {
	return (
		isAdapterRuntime(resolveAdapterRuntimePlanForState(ctx, state)) &&
		supportsResponsesDeveloperRole(ctx.model) // FORK_MOD: respect the route's developer role opt-out.
	);
}

export function registerToolkitDeveloperMessageBroker(
	pi: ExtensionAPI,
	state: AdapterState,
): void {
	registerDeveloperMessageHost(pi, {
		kind: "toolkit",
		isActive: (ctx) => toolkitDeveloperMessagesActive(ctx, state),
	});
}
