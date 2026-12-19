import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { CommsFeature } from "../guidance.js";
import type { OpenSettings } from "../settings-navigation.js";
import { commsSettingsPath } from "../settings-file.js";
import type { NotesRuntime } from "./index.js";
import {
	admitSessionCleanup,
	previousCleanupFailure,
} from "./session-pruning-exit.mjs";
import { cleanupStatus } from "./session-pruning-state.mjs";
import {
	loadNotesSettings,
	modelIsActive,
	type NotesSettings,
	notesDataDir,
	writeSettings,
} from "./settings.js";
import type { NotesSettingsOwner } from "./settings-command.js";
import type { NotesStore } from "./store.js";

/** Dormant sessions need only settings; saved continuity still owns its history cuts. */
function hasSavedContinuity(ctx: ExtensionContext): boolean {
	return ctx.sessionManager.getEntries().some((entry) => {
		if (entry.type === "custom" || entry.type === "custom_message")
			return (
				entry.customType.startsWith("notes-compaction:") ||
				[
					"codex-context-agent",
					"codex-context-backend",
					"codex-context-note",
					"codex-context-note-snapshot",
					"codex-context-window",
					"codex-note-save-marker",
				].includes(entry.customType)
			);
		return (
			entry.type === "compaction" &&
			entry.details !== null &&
			typeof entry.details === "object" &&
			"pi-notes-compaction/window-checkpoint" in entry.details
		);
	});
}

export function createNotesFeature(
	pi: ExtensionAPI,
	openSettings?: OpenSettings,
): CommsFeature {
	let settings: NotesSettings | undefined;
	let runtime: NotesRuntime | undefined;
	let loading: Promise<NotesRuntime> | undefined;
	let store: NotesStore | undefined;
	let storage: Promise<NotesStore> | undefined;
	let closed = false;
	let staleOpening = false;
	let releaseCleanupOwner: (() => void) | undefined;
	const admit = async (ctx: ExtensionContext) => {
		if (releaseCleanupOwner) return !staleOpening;
		let reason: string | undefined;
		try {
			const claim = await admitSessionCleanup(
				ctx.sessionManager.getSessionFile(),
				ctx.sessionManager.getSessionId(),
				ctx.sessionManager.getHeader(),
			);
			releaseCleanupOwner = claim?.release;
			if (claim?.stale)
				reason =
					"This session was cleaned while Pi was opening it. Restart Pi to load its saved tree safely.";
		} catch (error) {
			reason = `Pi could not safely open this session: ${String(error)}. Resolve the problem and restart Pi.`;
		}
		if (!reason) return true;
		staleOpening = true;
		console.error(reason);
		ctx.ui.notify(reason, "error");
		if (ctx.mode === "rpc") {
			// RPC honours startup shutdown after attaching input. Returning lets it
			// reach that check before accepting normal commands.
			ctx.shutdown();
			return false;
		}
		if (ctx.mode === "tui") ctx.shutdown();
		else {
			// Released print/json mode installs graceful SIGTERM handling before
			// session_start, but does not bind the documented ctx.shutdown action.
			process.kill(process.pid, "SIGTERM");
		}
		// Do not finish binding or start an initial prompt/tree while exiting.
		await new Promise<never>(() => {});
	};
	const ensureStore = () =>
		(storage ??= (async () => {
			const { NotesStore } = await import("./store.js");
			if (closed) throw new Error("Session changed; reopen Notes settings");
			return (store = new NotesStore(join(notesDataDir(), "notes.sqlite")));
		})());
	const ensure = (ctx: ExtensionContext): Promise<NotesRuntime> => {
		if (loading) return loading;
		loading = (async () => {
			if (closed) throw new Error("Session changed; reopen Notes settings");
			const [{ createNotesRuntime }, openedStore] = await Promise.all([
				import("./index.js"),
				ensureStore(),
			]);
			if (closed) throw new Error("Session changed; reopen Notes settings");
			runtime = await createNotesRuntime(pi, openedStore);
			if (closed) throw new Error("Session changed; reopen Notes settings");
			await runtime.start(ctx, settings);
			return runtime;
		})();
		return loading;
	};
	const owner: NotesSettingsOwner = {
		get settings() {
			if (!settings)
				throw new Error(
					"Notes settings are unavailable; fix the settings file and reload Pi",
				);
			return settings;
		},
		get runtime() {
			return runtime;
		},
		async save(value, ctx) {
			if (runtime) runtime.activation.save(value, ctx);
			else writeSettings(value);
			settings = value;
			if (!runtime && modelIsActive(value, ctx.model)) await ensure(ctx);
		},
		start: ensure,
	};
	// FORK_MOD: launch unified web viewer (Notes tab) and TUI /notes viewer from Notes feature & settings.
	const openWebViewer = async (
		ctx: ExtensionCommandContext,
		deepLink?: { sessionId?: string; path?: string },
	) => {
		let storageMode: "local" | "server" = "local";
		try {
			storageMode = (settings ?? loadNotesSettings()).storage;
		} catch {
			storageMode = "local";
		}
		if (storageMode === "server") {
			const { resolvePiBoardServer } = await import("../board/config.js");
			const server = resolvePiBoardServer(ctx.sessionManager.getCwd());
			if (!server) {
				ctx.ui.notify(
					"Comms server is not configured. Run `agent-comms setup`.",
					"warning",
				);
				return;
			}
			const fragment = new URLSearchParams();
			if (server.token) fragment.set("view", server.token);
			fragment.set("tab", "notes");
			if (deepLink?.sessionId) fragment.set("ns", deepLink.sessionId);
			if (deepLink?.path) fragment.set("np", deepLink.path);
			const { openBoardUrl } = await import("../board/viewer/index.js");
			await openBoardUrl(pi, ctx, `${server.url}/#${fragment.toString()}`);
			return;
		}
		const [openedStore, { openCommsViewer }, { buildUnifiedViewerSource }] =
			await Promise.all([
				ensureStore(),
				import("../board/viewer/index.js"),
				import("../viewer-source.js"),
			]);
		await openCommsViewer(pi, ctx, (context, sessionName) =>
			buildUnifiedViewerSource(context, sessionName, {
				initialTab: "notes",
				notesStore: openedStore,
				...(deepLink?.sessionId
					? { initialNoteSessionId: deepLink.sessionId }
					: {}),
				...(deepLink?.path ? { initialNotePath: deepLink.path } : {}),
			}),
		);
	};
	const openTuiNotes = async (ctx: ExtensionCommandContext) => {
		let storageMode: "local" | "server" = "local";
		try {
			storageMode = (settings ?? loadNotesSettings()).storage;
		} catch {
			storageMode = "local";
		}
		const [
			openedStore,
			{ createNotesViewerDataSource, formatNonInteractiveNotes },
			{ openNotesViewer },
		] = await Promise.all([
			ensureStore(),
			import("./viewer-data.js"),
			import("./viewer-screen.js"),
		]);
		const data = createNotesViewerDataSource(
			ctx,
			openedStore,
			pi.getSessionName(),
			storageMode,
		);
		if (!ctx.hasUI) {
			try {
				ctx.ui.notify(formatNonInteractiveNotes(data), "info");
			} finally {
				data.close();
			}
			return;
		}
		let outcome: Awaited<ReturnType<typeof openNotesViewer>>;
		try {
			outcome = await openNotesViewer(ctx, data, {
				boardTab: Boolean(openSettings),
			});
		} finally {
			data.close();
		}
		if (outcome?.kind === "web") {
			await openWebViewer(ctx, outcome);
		} else if (outcome?.kind === "settings") {
			await routeSettings(ctx, outcome.tab);
		}
	};
	const open = async (
		ctx: ExtensionCommandContext,
		initial: "notes" | "roles" = "notes",
	) => {
		const [{ createNotesSettings }, openedStore] = await Promise.all([
			import("./settings-command.js"),
			ensureStore(),
		]);
		return createNotesSettings(
			owner,
			openedStore,
			commsSettingsPath(),
			Boolean(openSettings),
			{
				openNotesViewer: openTuiNotes,
				openWebViewer: (cmdCtx) => openWebViewer(cmdCtx),
			},
		)(ctx, initial);
	};
	const routeSettings: OpenSettings =
		openSettings ??
		(async (ctx) => {
			await open(ctx);
		});
	pi.on("session_start", async (_event, ctx) => {
		if (!(await admit(ctx))) return;
		const file = ctx.sessionManager.getSessionFile();
		if (file) {
			try {
				const error = previousCleanupFailure(
					cleanupStatus(file, notesDataDir()),
					ctx.sessionManager.getSessionId(),
				);
				if (error) ctx.ui.notify(error, "warning");
			} catch (error) {
				ctx.ui.notify(
					`Previous session cleanup status could not be read: ${String(error)}. Check Notes storage permissions and retry.`,
					"warning",
				);
			}
		}
		try {
			settings = loadNotesSettings();
			if (modelIsActive(settings, ctx.model) || hasSavedContinuity(ctx))
				await ensure(ctx);
		} catch (error) {
			ctx.ui.notify(
				`Notes continuity inactive: ${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		}
	});
	pi.on("agent_settled", async (_event, ctx) => {
		// A brand-new session has no JSONL file until its first persisted turn.
		await admit(ctx);
	});
	pi.on("model_select", async (_event, ctx) => {
		if (!runtime && settings && modelIsActive(settings, ctx.model))
			await ensure(ctx);
	});
	pi.on("session_shutdown", (event) => {
		closed = true;
		if (event.reason !== "quit") {
			releaseCleanupOwner?.();
			releaseCleanupOwner = undefined;
		}
		store?.close();
	});
	// FORK_MOD: /notes opens interactive TUI viewer; /notes web opens web viewer; /notes settings opens settings.
	pi.registerCommand("notes", {
		description:
			"Browse notes, open web viewer, settings, or storage [local|server]",
		getArgumentCompletions(prefix) {
			const options = [
				"web",
				"viewer",
				"settings",
				"storage",
				"storage local",
				"storage server",
			];
			return options
				.filter((option) => option.startsWith(prefix))
				.map((option) => ({ label: option, value: option }));
		},
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			const [subcommand, value] = trimmed.split(/\s+/);
			if (!trimmed) {
				await openTuiNotes(ctx);
				return;
			}
			if (subcommand === "settings" && value === undefined) {
				await routeSettings(ctx, "notes");
				return;
			}
			if (
				(subcommand === "web" || subcommand === "viewer") &&
				value === undefined
			) {
				await openWebViewer(ctx);
				return;
			}
			if (subcommand === "storage") {
				if (value === undefined && settings) {
					ctx.ui.notify(`Notes storage: ${settings.storage}`, "info");
					return;
				}
				if (value !== "local" && value !== "server") {
					ctx.ui.notify("Usage: /notes storage <local|server>", "warning");
					return;
				}
				const current = settings ?? loadNotesSettings();
				await owner.save({ ...current, storage: value }, ctx);
				ctx.ui.notify(`Notes storage set to ${value}.`, "info");
				return;
			}
			ctx.ui.notify(
				"Use /notes, /notes web, /notes settings, or /notes storage <local|server>.",
				"info",
			);
		},
	});
	pi.registerCommand("roles", {
		description: "View agent roles",
		handler: async (args, ctx) => {
			if (args.trim()) {
				ctx.ui.notify("Use /roles to view roles.", "info");
				return;
			}
			const next = await open(ctx, "roles");
			if (next) await routeSettings(ctx, next);
		},
	});
	return {
		enabled: () => runtime?.lifecycle.active ?? false,
		async openSettings(ctx) {
			return open(ctx);
		},
	};
}
