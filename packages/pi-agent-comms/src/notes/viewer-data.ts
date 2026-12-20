import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { caseFold } from "unicode-case-folding";
import type {
	NoteDetail,
	NoteDiffResponse,
	NoteListItem,
	NotesListResponse,
	NotesScope,
	ViewSource,
} from "../board/viewer/contracts.js";
import { computeLineDiff } from "../board/viewer/diff.js";
import {
	compactFolderLabel,
	minuteIso,
	NotesArchive,
} from "../board/viewer/notes-archive.js";
import { buildUnifiedViewerSource } from "../viewer-source.js";
import { collectNotes } from "./notes.js";
import { executeServerNotes } from "./server-notes.js";
import { type NotesStorageMode, notesDataDir } from "./settings.js";
import type { NotesStore } from "./store.js";

const SERVER_SESSION_PREFIX = "server:";

/** Read-only data bridge backing the interactive Pi TUI `/notes` viewer. */
export interface NotesViewerDataSource {
	readonly storage: NotesStorageMode;
	readonly folderLabel: string;
	readonly currentSessionId: string;
	list(scope: NotesScope, query: string): NotesListResponse;
	read(sessionId: string, path: string, revisionId?: string): NoteDetail;
	diff(
		sessionId: string,
		path: string,
		toRevisionId?: string,
	): NoteDiffResponse;
	serverStatus(): { loading: boolean; error: string | null; count: number };
	ensureServerArchive(onUpdate: () => void): void;
	fetchServerNote(sessionId: string, path: string, onUpdate: () => void): void;
	close(): void;
}

interface ServerNoteEntry {
	sessionId: string;
	agent: string;
	path: string;
	updatedAt: string;
	bytes: number;
	preview: string;
	text?: string;
}

function parseServerListEntries(
	raw: Record<string, unknown>,
	ownAgent: string,
): ServerNoteEntry[] {
	const results = raw["results"];
	if (!Array.isArray(results)) return [];
	const entries: ServerNoteEntry[] = [];
	for (const item of results) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as Record<string, unknown>;
		const rawPath = typeof rec["path"] === "string" ? rec["path"] : "";
		if (!rawPath) continue;
		const agent =
			typeof rec["agent"] === "string" && rec["agent"]
				? rec["agent"]
				: rawPath.split("/notes/")[0] || "server";
		// Current branch owns its own notes locally; keep server list for other agents.
		if (agent === ownAgent) continue;
		const relPath = rawPath.includes("/notes/")
			? rawPath.slice(rawPath.indexOf("/notes/") + "/notes/".length)
			: rawPath;
		if (!relPath) continue;
		const updatedAt =
			typeof rec["updated_at"] === "string"
				? rec["updated_at"]
				: minuteIso(Date.now());
		const bytes =
			typeof rec["bytes"] === "number" && Number.isFinite(rec["bytes"])
				? rec["bytes"]
				: 0;
		const preview =
			typeof rec["snippet"] === "string"
				? rec["snippet"]
				: typeof rec["preview"] === "string"
					? rec["preview"]
					: "";
		entries.push({
			sessionId: `${SERVER_SESSION_PREFIX}${agent}`,
			agent,
			path: relPath,
			updatedAt,
			bytes,
			preview,
		});
	}
	return entries;
}

/**
 * Create a live TUI notes data source combining branch-accurate `collectNotes`,
 * the shared local `NotesArchive`, and optional async server-archive loading.
 */
export function createNotesViewerDataSource(
	ctx: ExtensionContext,
	store: NotesStore,
	sessionName: string | undefined,
	storage: NotesStorageMode,
): NotesViewerDataSource {
	let viewSource: ViewSource;
	try {
		viewSource = buildUnifiedViewerSource(ctx, sessionName, {
			initialTab: "notes",
			notesStore: store,
		});
	} catch {
		const sessionId = ctx.sessionManager.getSessionId();
		const folder = ctx.sessionManager.getCwd();
		viewSource = {
			sessionId,
			sessionName: sessionName ?? null,
			boardId: sessionId,
			folder,
			databasePath: join(folder, ".pi", "agent-message-board.sqlite"),
			notesDatabasePath: join(notesDataDir(), "notes.sqlite"),
			sessionFile: ctx.sessionManager.getSessionFile() ?? null,
			initialTab: "notes",
		};
	}

	const archive = new NotesArchive(viewSource);
	// Feed live selected-branch notes directly so TUI matches Pi's in-memory branch 1:1.
	const liveBranch = [
		...collectNotes(store, ctx.sessionManager.getBranch()).values(),
	];
	archive.setLiveBranchNotes(liveBranch);

	const ownAgent = `/${viewSource.sessionId}`;
	const folderLabel =
		compactFolderLabel(viewSource.folder) ?? viewSource.folder;

	let serverEntries: ServerNoteEntry[] = [];
	let serverLoaded = false;
	let serverLoading = false;
	let serverError: string | null = null;
	const pendingServerReads = new Set<string>();
	const serverContentCache = new Map<string, string>();
	let closed = false;

	function serverKey(sessionId: string, path: string): string {
		return `${sessionId}\0${path}`;
	}

	function toServerListItem(entry: ServerNoteEntry): NoteListItem {
		const cachedText = serverContentCache.get(
			serverKey(entry.sessionId, entry.path),
		);
		return {
			sessionId: entry.sessionId,
			sessionLabel: `Server · ${entry.agent.replace(/^\//, "")}`,
			sessionName: null,
			folder: null,
			folderLabel: "server",
			path: entry.path,
			canonicalPath: `${entry.agent}/notes/${entry.path}`,
			revisionId: "server-latest",
			updatedAt: entry.updatedAt,
			createdAt: entry.updatedAt,
			bytes: cachedText ? Buffer.byteLength(cachedText, "utf8") : entry.bytes,
			revisionCount: 1,
			deleted: false,
			preview: entry.preview,
		};
	}

	return {
		storage,
		folderLabel,
		currentSessionId: viewSource.sessionId,

		serverStatus() {
			return {
				loading: serverLoading,
				error: serverError,
				count: serverEntries.length,
			};
		},

		ensureServerArchive(onUpdate) {
			if (storage !== "server" || serverLoaded || serverLoading || closed)
				return;
			serverLoading = true;
			serverError = null;
			// Page through comms server list using its closed schema (agent?, cursor?).
			void (async () => {
				const collected: ServerNoteEntry[] = [];
				let cursor: string | undefined;
				for (let page = 0; page < 10; page++) {
					if (closed) return;
					const req: Record<string, unknown> = cursor
						? { action: "list", cursor }
						: { action: "list" };
					const raw = await executeServerNotes(ctx, ownAgent, req);
					collected.push(...parseServerListEntries(raw, ownAgent));
					if (
						raw["has_more"] === true &&
						typeof raw["next_cursor"] === "string" &&
						raw["next_cursor"].length > 0
					) {
						cursor = raw["next_cursor"];
					} else {
						break;
					}
				}
				if (closed) return;
				serverEntries = collected;
				serverLoaded = true;
			})()
				.catch((error: unknown) => {
					if (closed) return;
					serverError = error instanceof Error ? error.message : String(error);
				})
				.finally(() => {
					serverLoading = false;
					if (!closed) onUpdate();
				});
		},

		fetchServerNote(sessionId, path, onUpdate) {
			if (!sessionId.startsWith(SERVER_SESSION_PREFIX) || closed) return;
			const key = serverKey(sessionId, path);
			if (serverContentCache.has(key) || pendingServerReads.has(key)) return;
			const agent = sessionId.slice(SERVER_SESSION_PREFIX.length);
			pendingServerReads.add(key);
			void (async () => {
				const chunks: string[] = [];
				let cursor: string | undefined;
				for (let page = 0; page < 20; page++) {
					if (closed) return;
					const req: Record<string, unknown> = cursor
						? { action: "read", path: `${agent}/notes/${path}`, cursor }
						: { action: "read", path: `${agent}/notes/${path}` };
					const raw = await executeServerNotes(ctx, ownAgent, req);
					const piece =
						typeof raw["content"] === "string"
							? raw["content"]
							: typeof raw["text"] === "string"
								? raw["text"]
								: chunks.length === 0
									? JSON.stringify(raw, null, 2)
									: "";
					chunks.push(piece);
					if (
						raw["has_more"] === true &&
						typeof raw["next_cursor"] === "string" &&
						raw["next_cursor"].length > 0
					) {
						cursor = raw["next_cursor"];
					} else {
						break;
					}
				}
				if (closed) return;
				serverContentCache.set(key, chunks.join(""));
			})()
				.catch((error: unknown) => {
					if (closed) return;
					serverContentCache.set(
						key,
						`Could not load server note: ${error instanceof Error ? error.message : String(error)}`,
					);
				})
				.finally(() => {
					pendingServerReads.delete(key);
					if (!closed) onUpdate();
				});
		},

		list(scope, query) {
			const local = archive.list({ scope, query });
			if (storage !== "server" || scope !== "all" || !serverEntries.length) {
				return {
					...local,
					counts: {
						...local.counts,
						all: local.counts.all + serverEntries.length,
					},
				};
			}
			const q = query.trim() ? caseFold(query.trim()) : "";
			const remoteItems = serverEntries.map(toServerListItem).filter((item) => {
				if (!q) return true;
				return (
					caseFold(item.path).includes(q) ||
					caseFold(item.sessionLabel).includes(q) ||
					caseFold(item.preview).includes(q)
				);
			});
			const merged = [...local.notes, ...remoteItems].sort((a, b) =>
				b.updatedAt.localeCompare(a.updatedAt),
			);
			return {
				scope,
				counts: {
					...local.counts,
					all: local.counts.all + serverEntries.length,
				},
				notes: merged,
				total: merged.length,
			};
		},

		read(sessionId, path, revisionId) {
			if (sessionId.startsWith(SERVER_SESSION_PREFIX)) {
				const agent = sessionId.slice(SERVER_SESSION_PREFIX.length);
				const entry = serverEntries.find(
					(e) => e.sessionId === sessionId && e.path === path,
				);
				const text =
					serverContentCache.get(serverKey(sessionId, path)) ??
					"Loading note from comms server…";
				const updatedAt = entry?.updatedAt ?? minuteIso(Date.now());
				const bytes = Buffer.byteLength(text, "utf8");
				return {
					sessionId,
					sessionLabel: `Server · ${agent.replace(/^\//, "")}`,
					folder: null,
					folderLabel: "server",
					path,
					canonicalPath: `${agent}/notes/${path}`,
					revisionId: "server-latest",
					version: 1,
					mode: "replace",
					createdAt: updatedAt,
					updatedAt,
					bytes,
					text,
					revisions: [
						{
							id: "server-latest",
							version: 1,
							mode: "replace",
							createdAt: updatedAt,
							updatedAt,
							bytes,
							isCurrent: true,
						},
					],
				};
			}
			return archive.read(sessionId, path, revisionId);
		},

		diff(sessionId, path, toRevisionId) {
			if (sessionId.startsWith(SERVER_SESSION_PREFIX)) {
				const detail = this.read(sessionId, path);
				const res = computeLineDiff("", detail.text);
				return {
					sessionId,
					path,
					fromRevisionId: null,
					fromVersion: null,
					toRevisionId: detail.revisionId,
					toVersion: 1,
					additions: res.additions,
					deletions: res.deletions,
					hunks: res.hunks,
				};
			}
			return archive.diff(sessionId, path, undefined, toRevisionId);
		},

		close() {
			closed = true;
			archive.close();
		},
	};
}

/** Concise plain-text summary when `/notes` is invoked in non-interactive mode. */
export function formatNonInteractiveNotes(data: NotesViewerDataSource): string {
	const current = data.list("current", "");
	if (!current.notes.length) {
		return `No notes in the current session (${current.counts.folder} in ${data.folderLabel}, ${current.counts.all} across all sessions). Run /notes in interactive Pi to browse.`;
	}
	const lines = [
		`Current session notes (${current.notes.length}):`,
		...current.notes.map(
			(note) =>
				`  • ${note.path} (v${note.revisionCount}, ${note.updatedAt.slice(0, 16).replace("T", " ")})`,
		),
	];
	return lines.join("\n");
}
