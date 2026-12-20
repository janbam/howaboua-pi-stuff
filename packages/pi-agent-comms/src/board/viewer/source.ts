import { isAbsolute } from "node:path";
import type {
	BranchNoteSnapshot,
	BranchSnapshot,
	ViewerTab,
	ViewSource,
} from "./contracts.ts";

// FORK_MOD: validate optional unified Notes + Board viewer fields in /api/open payload.
function optionalPath(
	fields: Record<string, unknown>,
	key: string,
): string | null | undefined {
	const value = fields[key];
	if (value === undefined || value === null) return value;
	if (
		typeof value !== "string" ||
		!value.length ||
		value.length > 4096 ||
		value.includes("\0") ||
		!isAbsolute(value)
	) {
		throw new Error(`Invalid viewer ${key}`);
	}
	return value;
}

function optionalString(
	fields: Record<string, unknown>,
	key: string,
	maxLength = 1024,
): string | null | undefined {
	const value = fields[key];
	if (value === undefined || value === null) return value;
	if (
		typeof value !== "string" ||
		value.length > maxLength ||
		value.includes("\0")
	) {
		throw new Error(`Invalid viewer ${key}`);
	}
	return value;
}

function parseBranchSnapshot(value: unknown): BranchSnapshot | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid viewer branchSnapshot");
	const record = value as Record<string, unknown>;
	const fileMtimeMs = record["fileMtimeMs"];
	const fileSize = record["fileSize"];
	if (
		fileMtimeMs !== null &&
		(typeof fileMtimeMs !== "number" || !Number.isFinite(fileMtimeMs))
	) {
		throw new Error("Invalid viewer branchSnapshot fileMtimeMs");
	}
	if (
		fileSize !== null &&
		(typeof fileSize !== "number" ||
			!Number.isSafeInteger(fileSize) ||
			fileSize < 0)
	) {
		throw new Error("Invalid viewer branchSnapshot fileSize");
	}
	const rawNotes = record["notes"];
	if (!Array.isArray(rawNotes) || rawNotes.length > 500)
		throw new Error("Invalid viewer branchSnapshot notes");
	const notes: BranchNoteSnapshot[] = rawNotes.map((item) => {
		if (!item || typeof item !== "object" || Array.isArray(item))
			throw new Error("Invalid viewer branch note");
		const note = item as Record<string, unknown>;
		const id = note["id"];
		const path = note["path"];
		const text = note["text"];
		const mode = note["mode"];
		const createdAt = note["createdAt"];
		const updatedAt = note["updatedAt"];
		if (
			typeof id !== "string" ||
			!id.length ||
			typeof path !== "string" ||
			!path.length ||
			typeof text !== "string" ||
			(mode !== "replace" && mode !== "append" && mode !== "delete") ||
			typeof createdAt !== "number" ||
			!Number.isFinite(createdAt) ||
			typeof updatedAt !== "number" ||
			!Number.isFinite(updatedAt)
		) {
			throw new Error("Invalid viewer branch note entry");
		}
		return { id, path, text, mode, createdAt, updatedAt };
	});
	return { fileMtimeMs, fileSize, notes };
}

/** Validate and normalize a `/api/open` viewer source payload. */
export function parseSource(value: unknown): ViewSource {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid viewer source");
	const fields = value as Record<string, unknown>;
	const required = (key: string) => {
		const field = fields[key];
		if (
			typeof field !== "string" ||
			!field.length ||
			field.length > 4096 ||
			field.includes("\0")
		)
			throw new Error(`Invalid viewer ${key}`);
		return field;
	};
	const folder = required("folder");
	const databasePath = required("databasePath");
	if (!isAbsolute(folder) || !isAbsolute(databasePath))
		throw new Error("Viewer source paths must be absolute");
	const sessionName = fields["sessionName"];
	if (sessionName !== null && typeof sessionName !== "string")
		throw new Error("Invalid viewer session name");

	const initialTabRaw = fields["initialTab"];
	let initialTab: ViewerTab | undefined;
	if (initialTabRaw !== undefined) {
		if (initialTabRaw !== "board" && initialTabRaw !== "notes")
			throw new Error("Invalid viewer initialTab");
		initialTab = initialTabRaw;
	}

	const notesDatabasePath = optionalPath(fields, "notesDatabasePath");
	const sessionFile = optionalPath(fields, "sessionFile");
	const initialNotePath = optionalString(fields, "initialNotePath", 1024);
	const initialNoteSessionId = optionalString(
		fields,
		"initialNoteSessionId",
		256,
	);
	const branchSnapshot =
		"branchSnapshot" in fields
			? parseBranchSnapshot(fields["branchSnapshot"])
			: undefined;

	return {
		sessionId: required("sessionId"),
		boardId: required("boardId"),
		sessionName,
		folder,
		databasePath,
		...(notesDatabasePath !== undefined ? { notesDatabasePath } : {}),
		...(sessionFile !== undefined ? { sessionFile } : {}),
		...(initialTab !== undefined ? { initialTab } : {}),
		...(initialNotePath !== undefined ? { initialNotePath } : {}),
		...(initialNoteSessionId !== undefined ? { initialNoteSessionId } : {}),
		...(branchSnapshot !== undefined ? { branchSnapshot } : {}),
	};
}
