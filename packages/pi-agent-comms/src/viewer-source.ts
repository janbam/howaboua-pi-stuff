import { statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { binding } from "./board/identity.js";
import type {
	BranchSnapshot,
	ViewerTab,
	ViewSource,
} from "./board/viewer/contracts.js";
import { collectNotes } from "./notes/notes.js";
import { notesDataDir } from "./notes/settings.js";
import { NotesStore } from "./notes/store.js";

/** Options for constructing a unified Notes + Board viewer source. */
export interface UnifiedViewerSourceOptions {
	initialTab: ViewerTab;
	initialNoteSessionId?: string | null;
	initialNotePath?: string | null;
	notesStore?: NotesStore;
}

/**
 * Snapshot the active branch's notes alongside the session JSONL's mtime/size
 * so the detached viewer server honours `/tree` selections immediately while
 * still noticing subsequent writes via live polling.
 */
function captureBranchSnapshot(
	ctx: ExtensionContext,
	store: NotesStore,
	sessionFile: string | null,
): BranchSnapshot {
	let fileMtimeMs: number | null = null;
	let fileSize: number | null = null;
	if (sessionFile) {
		try {
			const st = statSync(sessionFile);
			fileMtimeMs = st.mtimeMs;
			fileSize = st.size;
		} catch {
			// New sessions have no JSONL file until the first persisted entry.
		}
	}
	const active = collectNotes(store, ctx.sessionManager.getBranch());
	return {
		fileMtimeMs,
		fileSize,
		notes: [...active.values()].map((note) => ({
			id: note.id,
			path: note.path,
			text: note.text,
			mode: note.mode,
			createdAt: note.createdAt,
			updatedAt: note.updatedAt,
		})),
	};
}

/**
 * Build a unified `ViewSource` carrying both Board and Notes archive paths plus
 * a branch-accurate snapshot of the current session's notes.
 */
export function buildUnifiedViewerSource(
	ctx: ExtensionContext,
	sessionName: string | undefined,
	options: UnifiedViewerSourceOptions,
): ViewSource {
	const own = binding(ctx);
	if (options.initialTab === "board" && own.upstream) {
		throw new Error(
			"Open /board in the owning root session to view this shared board",
		);
	}
	const notesDatabasePath = join(notesDataDir(), "notes.sqlite");
	const sessionFile = ctx.sessionManager.getSessionFile() ?? null;

	// Reuse the caller's NotesStore when available, or open a short-lived handle
	// (read-only access never creates notes.sqlite).
	const ownedStore = options.notesStore
		? null
		: new NotesStore(notesDatabasePath);
	const store = options.notesStore ?? ownedStore!;
	let branchSnapshot: BranchSnapshot | null = null;
	try {
		branchSnapshot = captureBranchSnapshot(ctx, store, sessionFile);
	} finally {
		ownedStore?.close();
	}

	return {
		sessionId: own.sessionId,
		sessionName: sessionName ?? null,
		boardId: own.boardId,
		folder: own.ownerFolder,
		databasePath: own.databasePath,
		notesDatabasePath,
		sessionFile,
		initialTab: options.initialTab,
		...(options.initialNoteSessionId
			? { initialNoteSessionId: options.initialNoteSessionId }
			: {}),
		...(options.initialNotePath
			? { initialNotePath: options.initialNotePath }
			: {}),
		branchSnapshot,
	};
}
