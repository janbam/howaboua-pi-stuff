import { randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import {
	DatabaseSync,
	type SQLInputValue,
	type SQLOutputValue,
	type StatementSync,
} from "node:sqlite";
import { caseFold } from "unicode-case-folding";
import type {
	BranchNoteSnapshot,
	BranchSnapshot,
	NoteDetail,
	NoteDiffResponse,
	NoteListItem,
	NoteRevisionSummary,
	NotesActivityResponse,
	NotesListResponse,
	NotesScope,
	NotesScopeCounts,
	NoteSessionSummary,
	NotesSessionsResponse,
	ViewSource,
} from "./contracts.ts";
import { computeLineDiff } from "./diff.ts";

type Row = Record<string, SQLOutputValue>;

const MAX_CACHED_STATEMENTS = 32;
const HEADER_READ_BYTES = 4096;
const FULL_INFO_SCAN_LIMIT = 128 * 1024;
const HEAD_SCAN_BYTES = 16 * 1024;
const TAIL_SCAN_BYTES = 64 * 1024;
const SESSION_INFO_NEEDLE = Buffer.from('"session_info"');
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_RECEIPT = "notes-compaction:note:v1";
const UNASSIGNED_FOLDER_FILTER = "__unassigned__";
const MAX_QUERY_LENGTH = 1000;

interface SessionFileMeta {
	mtimeMs: number;
	size: number;
	cwd: string | null;
	headerTimestampMs: number | null;
	sessionName: string | null;
}

interface ParsedBranchCache {
	filePath: string;
	mtimeMs: number;
	size: number;
	notes: BranchNoteSnapshot[];
}

interface ResolvedSession {
	id: string;
	filePath: string | null;
	folder: string | null;
	folderLabel: string | null;
	sessionName: string | null;
	label: string;
	updatedAtMs: number;
	isCurrent: boolean;
}

interface RawNoteRow {
	id: string;
	sessionId: string;
	path: string;
	text: string;
	mode: "replace" | "append" | "delete";
	createdAt: number;
	updatedAt: number;
}

/** Format an epoch millisecond timestamp to minute precision UTC ISO-8601. */
export function minuteIso(ms: number): string {
	const safe = Number.isFinite(ms) && ms > 0 ? ms : Date.now();
	return `${new Date(safe).toISOString().slice(0, 16)}Z`;
}

/** Parse an optional ISO-8601 filter bound into minute-precision UTC ISO. */
function parseOptionalMinuteIso(
	raw: string | null | undefined,
	label: string,
): string | null {
	const trimmed = raw?.trim() ?? "";
	if (!trimmed) return null;
	const parsed = Date.parse(trimmed);
	if (!Number.isFinite(parsed)) {
		throw new Error(`Invalid ${label} timestamp`);
	}
	// Format directly so valid epoch/pre-epoch bounds (e.g. 1970-01-01 in UTC+) don't fall back to Date.now().
	return `${new Date(parsed).toISOString().slice(0, 16)}Z`;
}

/** Convert a minute-precision ISO timestamp to UTC epoch minutes. */
function isoToEpochMinute(iso: string): number {
	return Math.floor(Date.parse(iso) / 60_000);
}

/** Compact human-readable folder label derived from an absolute path. */
export function compactFolderLabel(folder: string | null): string | null {
	if (!folder) return null;
	const name = basename(folder);
	return name || folder;
}

function shortDateLabel(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "Saved";
	return new Intl.DateTimeFormat("en-US", {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(ms));
}

function textField(row: Row, key: string): string {
	const value = row[key];
	if (typeof value !== "string")
		throw new Error(`Invalid notes archive field: ${key}`);
	return value;
}

function nullableTextField(row: Row, key: string): string | null {
	const value = row[key];
	if (value === null || value === undefined) return null;
	if (typeof value !== "string")
		throw new Error(`Invalid notes archive field: ${key}`);
	return value;
}

function numberField(row: Row, key: string): number {
	const value = row[key];
	if (typeof value !== "number" || !Number.isFinite(value))
		throw new Error(`Invalid notes archive number: ${key}`);
	return value;
}

function noteMode(value: string): "replace" | "append" | "delete" {
	if (value === "append" || value === "delete") return value;
	return "replace";
}

function readChunkBuffer(fd: number, offset: number, length: number): Buffer {
	const buf = Buffer.allocUnsafe(length);
	const bytesRead = readSync(fd, buf, 0, length, offset);
	return bytesRead === length ? buf : buf.subarray(0, bytesRead);
}

/** Extract the latest `session_info` name from a raw JSONL buffer slice. */
function extractSessionName(buf: Buffer): string | null {
	if (!buf.includes(SESSION_INFO_NEEDLE)) return null;
	let latest: string | null = null;
	const lines = buf.toString("utf8").split("\n");
	for (const line of lines) {
		if (!line.includes('"session_info"')) continue;
		try {
			const parsed = JSON.parse(line) as {
				type?: unknown;
				name?: unknown;
			};
			if (
				parsed.type === "session_info" &&
				typeof parsed.name === "string" &&
				parsed.name.trim()
			) {
				latest = parsed.name.trim();
			}
		} catch {
			// Skip partial boundary lines when scanning slices of large JSONL files.
		}
	}
	return latest;
}

/** Read session header `cwd` and latest `session_info.name` with bounded I/O. */
function inspectSessionFile(
	filePath: string,
	stat: { mtimeMs: number; size: number },
): SessionFileMeta {
	const fd = openSync(filePath, "r");
	try {
		const headLen = Math.min(stat.size, HEADER_READ_BYTES);
		const headBuf =
			headLen > 0 ? readChunkBuffer(fd, 0, headLen) : Buffer.alloc(0);
		const headText = headBuf.toString("utf8");
		const firstLineEnd = headText.indexOf("\n");
		const firstLine =
			firstLineEnd >= 0 ? headText.slice(0, firstLineEnd) : headText;

		let cwd: string | null = null;
		let headerTimestampMs: number | null = null;
		if (firstLine.trim()) {
			try {
				const header = JSON.parse(firstLine) as {
					type?: unknown;
					cwd?: unknown;
					timestamp?: unknown;
				};
				if (header.type === "session") {
					if (typeof header.cwd === "string" && header.cwd.trim()) {
						cwd = resolve(header.cwd.trim());
					}
					if (typeof header.timestamp === "string") {
						const parsed = Date.parse(header.timestamp);
						if (Number.isFinite(parsed)) headerTimestampMs = parsed;
					}
				}
			} catch {
				// Ignore malformed header line.
			}
		}

		// Scan full small files or head+tail slices of large files for session_info.
		let sessionName: string | null = null;
		if (stat.size <= FULL_INFO_SCAN_LIMIT) {
			const full =
				stat.size <= headLen ? headBuf : readChunkBuffer(fd, 0, stat.size);
			sessionName = extractSessionName(full);
		} else {
			const tailOffset = Math.max(0, stat.size - TAIL_SCAN_BYTES);
			const tailSlice = readChunkBuffer(fd, tailOffset, stat.size - tailOffset);
			sessionName = extractSessionName(tailSlice);
			if (!sessionName) {
				const headSlice = readChunkBuffer(
					fd,
					0,
					Math.min(stat.size, HEAD_SCAN_BYTES),
				);
				sessionName = extractSessionName(headSlice);
			}
		}

		return {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			cwd,
			headerTimestampMs,
			sessionName,
		};
	} finally {
		closeSync(fd);
	}
}

function relativeLegacyPath(path: string): string {
	const components = path.split("/");
	const boundary = components.indexOf("notes");
	return components[0] === "" && boundary > 1
		? components.slice(boundary + 1).join("/")
		: path;
}

function parseSnapshotNotes(
	data: unknown,
	entryId: string,
): BranchNoteSnapshot[] | undefined {
	if (
		!data ||
		typeof data !== "object" ||
		!("protocol" in data) ||
		(data as { protocol?: unknown }).protocol !== 1 ||
		!("files" in data) ||
		!Array.isArray((data as { files?: unknown }).files)
	) {
		return undefined;
	}
	const files = (data as { files: unknown[] }).files;
	const notes: BranchNoteSnapshot[] = [];
	for (const item of files) {
		if (!item || typeof item !== "object") continue;
		const file = item as Record<string, unknown>;
		if (typeof file["path"] !== "string" || typeof file["text"] !== "string")
			continue;
		notes.push({
			id: entryId,
			path: relativeLegacyPath(file["path"]),
			text: file["text"],
			mode: file["operation"] === "local_append_overlay" ? "append" : "replace",
			createdAt: typeof file["createdAt"] === "number" ? file["createdAt"] : 0,
			updatedAt: typeof file["updatedAt"] === "number" ? file["updatedAt"] : 0,
		});
	}
	return notes;
}

/**
 * Reconstruct active branch notes directly from a Pi session JSONL file.
 * Follows the parentId chain from the latest appended entry so sibling
 * branches never leak even when polled from the detached viewer server.
 */
function parseActiveBranchNotesFromFile(
	filePath: string,
	resolveRevision: (id: string) => BranchNoteSnapshot | undefined,
): BranchNoteSnapshot[] {
	const raw = readFileSync(filePath, "utf8");
	const byId = new Map<string, Record<string, unknown>>();
	let leafId: string | null = null;
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
			continue;
		const entry = parsed as Record<string, unknown>;
		if (typeof entry["id"] === "string" && entry["id"].length > 0) {
			byId.set(entry["id"], entry);
			leafId = entry["id"];
		}
	}
	if (!leafId) return [];

	// Walk parentId links from the latest leaf back to root.
	const chain: Record<string, unknown>[] = [];
	const seen = new Set<string>();
	let cursor: string | null = leafId;
	while (cursor && !seen.has(cursor)) {
		seen.add(cursor);
		const entry = byId.get(cursor);
		if (!entry) break;
		chain.push(entry);
		cursor = typeof entry["parentId"] === "string" ? entry["parentId"] : null;
	}
	chain.reverse();

	// Replay note receipts and legacy note entries along the active branch.
	const pending = new Map<
		string,
		{ kind: "resolved" | "receipt"; revision: BranchNoteSnapshot }
	>();
	for (const entry of chain) {
		const type = entry["type"];
		const entryId = typeof entry["id"] === "string" ? entry["id"] : "snapshot";
		if (
			type === "branch_summary" &&
			entry["details"] &&
			typeof entry["details"] === "object" &&
			"codexContextNoteHandoff" in (entry["details"] as Record<string, unknown>)
		) {
			const handoff = (entry["details"] as Record<string, unknown>)[
				"codexContextNoteHandoff"
			];
			for (const note of parseSnapshotNotes(handoff, entryId) ?? []) {
				pending.set(note.path, { kind: "resolved", revision: note });
			}
			continue;
		}
		if (type !== "custom") continue;
		const customType = entry["customType"];
		const data = entry["data"];
		if (customType === NOTE_RECEIPT) {
			if (!data || typeof data !== "object") continue;
			const record = data as Record<string, unknown>;
			if (record["protocol"] !== 1 || !record["revision"]) continue;
			const rev = record["revision"] as Record<string, unknown>;
			if (
				typeof rev["id"] !== "string" ||
				typeof rev["path"] !== "string" ||
				typeof rev["text"] !== "string" ||
				typeof rev["mode"] !== "string" ||
				typeof rev["createdAt"] !== "number" ||
				typeof rev["updatedAt"] !== "number"
			) {
				continue;
			}
			const revision: BranchNoteSnapshot = {
				id: rev["id"],
				path: rev["path"],
				text: rev["text"],
				mode: noteMode(rev["mode"]),
				createdAt: rev["createdAt"],
				updatedAt: rev["updatedAt"],
			};
			if (revision.mode === "delete") pending.delete(revision.path);
			else pending.set(revision.path, { kind: "receipt", revision });
		} else if (customType === "codex-context-note") {
			if (!data || typeof data !== "object") continue;
			const record = data as Record<string, unknown>;
			if (
				record["protocol"] !== 1 ||
				typeof record["path"] !== "string" ||
				typeof record["text"] !== "string" ||
				(record["action"] !== "write" && record["action"] !== "append")
			) {
				continue;
			}
			const path = relativeLegacyPath(record["path"]);
			const prevItem = pending.get(path);
			const prev = prevItem
				? prevItem.kind === "receipt"
					? (resolveRevision(prevItem.revision.id) ?? prevItem.revision)
					: prevItem.revision
				: undefined;
			const time =
				typeof record["timestamp"] === "number" ? record["timestamp"] : 0;
			pending.set(path, {
				kind: "resolved",
				revision: {
					id: entryId,
					path,
					text:
						record["action"] === "append"
							? (prev?.text ?? "") + record["text"]
							: record["text"],
					mode: "replace",
					createdAt: prev?.createdAt ?? time,
					updatedAt: time,
				},
			});
		} else if (customType === "codex-context-note-snapshot") {
			const snapshot = parseSnapshotNotes(data, entryId);
			if (!snapshot) continue;
			pending.clear();
			for (const note of snapshot) {
				pending.set(note.path, { kind: "resolved", revision: note });
			}
		}
	}

	const active: BranchNoteSnapshot[] = [];
	for (const item of pending.values()) {
		const revision =
			item.kind === "receipt"
				? (resolveRevision(item.revision.id) ?? item.revision)
				: item.revision;
		if (revision.mode !== "delete") active.push(revision);
	}
	return active;
}

/** Produce a clean ~200 character plain-text preview from Markdown note text. */
function extractPreview(markdown: string): string {
	const cleaned = markdown
		.replace(/```[\s\S]*?```/g, " [code] ")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^[#>*\-+=\s]+/gm, "")
		.replace(/[*_~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned.length > 200 ? `${cleaned.slice(0, 199).trimEnd()}…` : cleaned;
}

/** Split a query field into case-folded AND tokens. */
function tokenizeQuery(raw: string | null | undefined): string[] {
	const trimmed = raw?.trim() ?? "";
	if (!trimmed) return [];
	if (trimmed.length > MAX_QUERY_LENGTH) {
		throw new Error("Search query is too long");
	}
	return trimmed
		.split(/\s+/)
		.map((token) => caseFold(token))
		.filter((token) => token.length > 0);
}

/** Check whether a case-folded string contains every required token (AND). */
function matchesAllTokens(
	haystackFolded: string,
	tokens: readonly string[],
): boolean {
	for (const token of tokens) {
		if (!haystackFolded.includes(token)) return false;
	}
	return true;
}

/** Match multi-word AND content tokens and extract compact snippets around hits. */
function matchContentTokens(
	tokens: readonly string[],
	text: string,
): { matched: boolean; matchCount: number; snippets: string[] } {
	const textFolded = caseFold(text);
	const firstPositions: Array<{ index: number; len: number }> = [];
	// Fail fast if any required token is absent.
	for (const token of tokens) {
		const idx = textFolded.indexOf(token);
		if (idx < 0) return { matched: false, matchCount: 0, snippets: [] };
		firstPositions.push({ index: idx, len: token.length });
	}

	let count = 0;
	for (const token of tokens) {
		let searchFrom = 0;
		while (searchFrom < textFolded.length && count < 99) {
			const idx = textFolded.indexOf(token, searchFrom);
			if (idx < 0) break;
			count++;
			searchFrom = idx + Math.max(1, token.length);
		}
	}

	// Build up to two non-overlapping snippets anchored on earliest token hits.
	firstPositions.sort((a, b) => a.index - b.index);
	const snippets: string[] = [];
	let lastSnippetEnd = -1;
	for (const hit of firstPositions) {
		if (snippets.length >= 2) break;
		if (hit.index < lastSnippetEnd) continue;
		const clamped = Math.min(text.length, hit.index);
		const approxStart = Math.max(0, clamped - 65);
		const approxEnd = Math.min(text.length, clamped + hit.len + 75);
		const rawSlice = text
			.slice(approxStart, approxEnd)
			.replace(/\s+/g, " ")
			.trim();
		if (!rawSlice) continue;
		const prefix = approxStart > 0 ? "…" : "";
		const suffix = approxEnd < text.length ? "…" : "";
		snippets.push(`${prefix}${rawSlice}${suffix}`);
		lastSnippetEnd = approxEnd;
	}

	return { matched: true, matchCount: count, snippets };
}

/** Find case-insensitive matches and generate compact snippets around hits. */
function matchNote(
	queryFolded: string,
	note: {
		path: string;
		text: string;
		sessionLabel: string;
		folderLabel: string | null;
	},
): { matched: boolean; matchCount: number; snippets: string[] } {
	const pathFolded = caseFold(note.path);
	const labelFolded = caseFold(note.sessionLabel);
	const folderFolded = note.folderLabel ? caseFold(note.folderLabel) : "";
	const textFolded = caseFold(note.text);

	let count = 0;
	if (pathFolded.includes(queryFolded)) count++;
	if (labelFolded.includes(queryFolded)) count++;
	if (folderFolded && folderFolded.includes(queryFolded)) count++;

	const snippets: string[] = [];
	let searchFrom = 0;
	while (searchFrom < textFolded.length) {
		const index = textFolded.indexOf(queryFolded, searchFrom);
		if (index < 0) break;
		count++;
		if (snippets.length < 2) {
			// Map approximate position safely into original text (clamped to bounds).
			const approxStart = Math.max(0, Math.min(note.text.length, index) - 65);
			const approxEnd = Math.min(
				note.text.length,
				Math.min(note.text.length, index) + queryFolded.length + 75,
			);
			const rawSlice = note.text
				.slice(approxStart, approxEnd)
				.replace(/\s+/g, " ")
				.trim();
			const prefix = approxStart > 0 ? "…" : "";
			const suffix = approxEnd < note.text.length ? "…" : "";
			snippets.push(`${prefix}${rawSlice}${suffix}`);
		}
		searchFrom = index + Math.max(1, queryFolded.length);
		if (count >= 99) break;
	}

	return { matched: count > 0, matchCount: count, snippets };
}

/**
 * Shared read-only Notes archive used by both the detached web viewer server
 * and the interactive Pi TUI `/notes` viewer.
 *
 * Pure Node.js (`node:sqlite` + `node:fs`), zero Pi SDK imports.
 */
export class NotesArchive {
	private db: DatabaseSync | undefined;
	private readonly instanceId: string;
	private readonly stmtCache = new Map<string, StatementSync>();
	private readonly fileMetaCache = new Map<string, SessionFileMeta>();
	private branchCache: ParsedBranchCache | undefined;
	private collectedCache:
		| {
				key: string;
				value: {
					sessions: Map<string, ResolvedSession>;
					items: NoteListItem[];
					counts: NotesScopeCounts;
					sessionStats: Map<
						string,
						{ noteCount: number; revisionCount: number }
					>;
				};
		  }
		| undefined;
	private liveBranchNotes: BranchNoteSnapshot[] | null = null;
	private source: ViewSource;
	private snapshotEpoch = 0;

	constructor(source: ViewSource) {
		this.source = source;
		this.instanceId = randomBytes(6).toString("hex");
		this.tryOpen();
	}

	/** Refresh mutable live session metadata (branch snapshot, session name, file). */
	updateSource(patch: {
		sessionName?: string | null;
		sessionFile?: string | null;
		branchSnapshot?: BranchSnapshot | null;
	}): void {
		let changed = false;
		if (
			patch.sessionName !== undefined &&
			patch.sessionName !== this.source.sessionName
		) {
			this.source = { ...this.source, sessionName: patch.sessionName };
			changed = true;
		}
		if (
			patch.sessionFile !== undefined &&
			patch.sessionFile !== this.source.sessionFile
		) {
			this.source = { ...this.source, sessionFile: patch.sessionFile };
			this.branchCache = undefined;
			changed = true;
		}
		if (patch.branchSnapshot !== undefined) {
			this.source = { ...this.source, branchSnapshot: patch.branchSnapshot };
			changed = true;
		}
		if (changed) this.snapshotEpoch++;
	}

	/** Override current-session notes directly from Pi's live `collectNotes(...)`. */
	setLiveBranchNotes(notes: readonly BranchNoteSnapshot[] | null): void {
		this.liveBranchNotes = notes ? [...notes] : null;
		this.snapshotEpoch++;
	}

	/** Whether a local `notes.sqlite` database or live branch notes are available. */
	hasData(): boolean {
		this.ensureOpen();
		if (this.liveBranchNotes && this.liveBranchNotes.length > 0) return true;
		if (
			this.source.branchSnapshot &&
			this.source.branchSnapshot.notes.length > 0
		)
			return true;
		return Boolean(this.db);
	}

	private get dbPath(): string | null {
		return this.source.notesDatabasePath ?? null;
	}

	private ensureOpen(): void {
		const path = this.dbPath;
		if (!this.db && path && existsSync(path)) this.tryOpen();
	}

	private tryOpen(): void {
		const path = this.dbPath;
		if (this.db || !path) return;
		try {
			statSync(path);
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT")
				return;
			throw error;
		}
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			db.exec("PRAGMA busy_timeout=2000; PRAGMA query_only=ON");
			const version = db.prepare("PRAGMA user_version").get()?.["user_version"];
			// Treat a 0-byte or uninitialized DB as empty until NotesStore creates schema v1.
			if (version === 0) {
				db.close();
				return;
			}
			if (version !== 1) {
				throw new Error("Unsupported notes database version");
			}
			this.db = db;
		} catch (error) {
			db.close();
			throw error;
		}
	}

	private prepare(sql: string): StatementSync | undefined {
		this.ensureOpen();
		if (!this.db) return undefined;
		let stmt = this.stmtCache.get(sql);
		if (!stmt) {
			if (this.stmtCache.size >= MAX_CACHED_STATEMENTS) this.stmtCache.clear();
			stmt = this.db.prepare(sql);
			this.stmtCache.set(sql, stmt);
		}
		return stmt;
	}

	private all(sql: string, ...args: SQLInputValue[]): Row[] {
		return this.prepare(sql)?.all(...args) ?? [];
	}

	private get(sql: string, ...args: SQLInputValue[]): Row | undefined {
		return this.prepare(sql)?.get(...args) as Row | undefined;
	}

	/** Invalidation token covering SQLite mutations, session JSONL changes, and snapshots. */
	versionToken(): string {
		this.ensureOpen();
		let dbPart = "empty";
		if (this.db) {
			const dataVersion = Number(
				this.prepare("PRAGMA data_version")?.get()?.["data_version"] ?? 0,
			);
			const schemaVersion = Number(
				this.prepare("PRAGMA schema_version")?.get()?.["schema_version"] ?? 0,
			);
			dbPart = `${dataVersion}-${schemaVersion}`;
		}
		let filePart = "nofile";
		if (this.source.sessionFile) {
			try {
				const st = statSync(this.source.sessionFile);
				filePart = `${Math.trunc(st.mtimeMs)}-${st.size}`;
			} catch {
				filePart = "missing";
			}
		}
		return `${this.instanceId}-${dbPart}-${filePart}-${this.snapshotEpoch}`;
	}

	close(): void {
		this.stmtCache.clear();
		this.fileMetaCache.clear();
		this.branchCache = undefined;
		this.collectedCache = undefined;
		this.db?.close();
		this.db = undefined;
	}

	private readFileMeta(filePath: string | null): SessionFileMeta | null {
		if (!filePath) return null;
		let st: { mtimeMs: number; size: number };
		try {
			st = statSync(filePath);
		} catch {
			return null;
		}
		const cached = this.fileMetaCache.get(filePath);
		if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
			return cached;
		}
		try {
			const meta = inspectSessionFile(filePath, st);
			this.fileMetaCache.set(filePath, meta);
			return meta;
		} catch {
			return null;
		}
	}

	private buildSessionLabel(
		id: string,
		sessionName: string | null,
		folderLabel: string | null,
		updatedAtMs: number,
		isCurrent: boolean,
	): string {
		if (sessionName?.trim()) return sessionName.trim();
		if (isCurrent) return "Current session";
		if (!UUID_PATTERN.test(id)) return id;
		if (folderLabel) return `${folderLabel} · ${shortDateLabel(updatedAtMs)}`;
		return `Session ${id.slice(0, 8)}`;
	}

	private readRevisionById(id: string): BranchNoteSnapshot | undefined {
		const row = this.get(
			"SELECT id, path, text, mode, created_at, updated_at FROM notes WHERE id = ?",
			id,
		);
		if (!row) return undefined;
		return {
			id: textField(row, "id"),
			path: textField(row, "path"),
			text: textField(row, "text"),
			mode: noteMode(textField(row, "mode")),
			createdAt: numberField(row, "created_at"),
			updatedAt: numberField(row, "updated_at"),
		};
	}

	/** Resolve branch-accurate active notes for the current Pi session. */
	private resolveCurrentBranchNotes(): BranchNoteSnapshot[] {
		if (this.liveBranchNotes !== null) {
			return this.liveBranchNotes.filter((note) => note.mode !== "delete");
		}
		const snapshot = this.source.branchSnapshot ?? null;
		const sessionFile = this.source.sessionFile ?? null;
		if (sessionFile) {
			let st: { mtimeMs: number; size: number } | null = null;
			try {
				st = statSync(sessionFile);
			} catch {
				st = null;
			}
			// Keep the exact /tree branch snapshot while the session JSONL is unchanged.
			if (
				st &&
				snapshot &&
				snapshot.fileMtimeMs === st.mtimeMs &&
				snapshot.fileSize === st.size
			) {
				return snapshot.notes.filter((note) => note.mode !== "delete");
			}
			if (st) {
				if (
					this.branchCache &&
					this.branchCache.filePath === sessionFile &&
					this.branchCache.mtimeMs === st.mtimeMs &&
					this.branchCache.size === st.size
				) {
					return this.branchCache.notes;
				}
				try {
					const parsed = parseActiveBranchNotesFromFile(sessionFile, (id) =>
						this.readRevisionById(id),
					);
					this.branchCache = {
						filePath: sessionFile,
						mtimeMs: st.mtimeMs,
						size: st.size,
						notes: parsed,
					};
					return parsed;
				} catch {
					// Fall through to snapshot or SQLite if JSONL read fails.
				}
			}
		}
		if (snapshot) {
			return snapshot.notes.filter((note) => note.mode !== "delete");
		}

		// Last-resort fallback: latest SQLite revisions for currentSessionId.
		return this.latestSqliteNotesForSession(this.source.sessionId).filter(
			(note) => note.mode !== "delete",
		);
	}

	private latestSqliteNotesForSession(sessionId: string): RawNoteRow[] {
		const rows = this.all(
			`SELECT n.id, n.session_id, n.path, n.text, n.mode, n.created_at, n.updated_at
			FROM notes n
			WHERE n.session_id = ?
			ORDER BY n.updated_at DESC, n.rowid DESC`,
			sessionId,
		);
		const seen = new Set<string>();
		const latest: RawNoteRow[] = [];
		for (const row of rows) {
			const path = textField(row, "path");
			if (seen.has(path)) continue;
			seen.add(path);
			latest.push({
				id: textField(row, "id"),
				sessionId,
				path,
				text: textField(row, "text"),
				mode: noteMode(textField(row, "mode")),
				createdAt: numberField(row, "created_at"),
				updatedAt: numberField(row, "updated_at"),
			});
		}
		return latest;
	}

	/** Load all sessions from SQLite plus synthetic entry for the current session. */
	private resolveAllSessions(): Map<string, ResolvedSession> {
		const map = new Map<string, ResolvedSession>();
		const rows = this.all(
			"SELECT id, file_path, updated_at FROM sessions ORDER BY updated_at DESC",
		);
		for (const row of rows) {
			const id = textField(row, "id");
			const isCurrent = id === this.source.sessionId;
			const filePath =
				isCurrent && this.source.sessionFile
					? this.source.sessionFile
					: nullableTextField(row, "file_path");
			const updatedAtMs = numberField(row, "updated_at");
			const meta = this.readFileMeta(filePath);
			const folder = isCurrent
				? resolve(this.source.folder)
				: (meta?.cwd ?? null);
			const folderLabel = compactFolderLabel(folder);
			const sessionName = isCurrent
				? (this.source.sessionName ?? meta?.sessionName ?? null)
				: (meta?.sessionName ?? null);
			map.set(id, {
				id,
				filePath,
				folder,
				folderLabel,
				sessionName,
				label: this.buildSessionLabel(
					id,
					sessionName,
					folderLabel,
					updatedAtMs,
					isCurrent,
				),
				updatedAtMs,
				isCurrent,
			});
		}

		// Always ensure the current session is represented even before its first SQLite write.
		if (!map.has(this.source.sessionId)) {
			const folder = resolve(this.source.folder);
			const folderLabel = compactFolderLabel(folder);
			const meta = this.readFileMeta(this.source.sessionFile ?? null);
			const sessionName = this.source.sessionName ?? meta?.sessionName ?? null;
			const updatedAtMs = Date.now();
			map.set(this.source.sessionId, {
				id: this.source.sessionId,
				filePath: this.source.sessionFile ?? null,
				folder,
				folderLabel,
				sessionName,
				label: this.buildSessionLabel(
					this.source.sessionId,
					sessionName,
					folderLabel,
					updatedAtMs,
					true,
				),
				updatedAtMs,
				isCurrent: true,
			});
		}
		return map;
	}

	/**
	 * Build a map of raw session IDs (and `/<sessionId>` Board agent names)
	 * to human-readable labels so Board and Notes share identical naming.
	 */
	sessionLabelMap(extraIds?: Iterable<string>): Record<string, string> {
		const sessions = this.resolveAllSessions();
		const labels: Record<string, string> = {};
		for (const session of sessions.values()) {
			labels[session.id] = session.label;
			labels[`/${session.id}`] = session.label;
		}
		if (extraIds) {
			for (const rawId of extraIds) {
				if (!rawId || labels[rawId]) continue;
				const bare = rawId.startsWith("/") ? rawId.slice(1) : rawId;
				const known = sessions.get(bare);
				if (known) {
					labels[rawId] = known.label;
					continue;
				}
				// Format unknown raw UUIDs cleanly instead of showing 36-char hex noise.
				if (UUID_PATTERN.test(bare)) {
					labels[rawId] = `Session ${bare.slice(0, 8)}`;
				}
			}
		}
		return labels;
	}

	/**
	 * Gather latest notes per `(sessionId, path)` plus revision counts across all sessions,
	 * substituting branch-accurate notes for the current session.
	 */
	private collectAllNoteItems(includeDeleted: boolean): {
		sessions: Map<string, ResolvedSession>;
		items: NoteListItem[];
		counts: NotesScopeCounts;
		sessionStats: Map<string, { noteCount: number; revisionCount: number }>;
	} {
		const cacheKey = `${this.versionToken()}:${includeDeleted ? "1" : "0"}`;
		if (this.collectedCache?.key === cacheKey) {
			return this.collectedCache.value;
		}
		const sessions = this.resolveAllSessions();
		const currentFolder = resolve(this.source.folder);

		// Fetch revision counts for every (session_id, path) in one scan.
		const revCounts = new Map<string, number>();
		const sessionRevTotals = new Map<string, number>();
		const countRows = this.all(
			"SELECT session_id, path, COUNT(*) AS cnt FROM notes GROUP BY session_id, path",
		);
		for (const row of countRows) {
			const sid = textField(row, "session_id");
			const path = textField(row, "path");
			const cnt = numberField(row, "cnt");
			revCounts.set(`${sid}\0${path}`, cnt);
			sessionRevTotals.set(sid, (sessionRevTotals.get(sid) ?? 0) + cnt);
		}

		// Latest revision per (session_id, path) for non-current sessions without loading full bodies.
		const latestRows = this.all(
			`SELECT id, session_id, path, substr(text, 1, 600) AS preview_text,
				length(CAST(text AS BLOB)) AS bytes, mode, created_at, updated_at
			FROM (
				SELECT id, session_id, path, text, mode, created_at, updated_at,
					ROW_NUMBER() OVER (
						PARTITION BY session_id, path
						ORDER BY updated_at DESC, rowid DESC
					) AS rn
				FROM notes
				WHERE session_id <> ?
			)
			WHERE rn = 1
			ORDER BY updated_at DESC`,
			this.source.sessionId,
		);

		const items: NoteListItem[] = [];
		const seenHistorical = new Set<string>();
		const sessionStats = new Map<
			string,
			{ noteCount: number; revisionCount: number }
		>();
		for (const [sid, totalRevs] of sessionRevTotals) {
			sessionStats.set(sid, { noteCount: 0, revisionCount: totalRevs });
		}

		const bumpStat = (sid: string, deleted: boolean) => {
			const existing = sessionStats.get(sid) ?? {
				noteCount: 0,
				revisionCount: 0,
			};
			if (!deleted) existing.noteCount++;
			sessionStats.set(sid, existing);
		};

		// Current session: branch-accurate active notes.
		const currentSession = sessions.get(this.source.sessionId)!;
		const currentBranchNotes = this.resolveCurrentBranchNotes();
		const currentBranchPaths = new Set<string>();
		for (const note of currentBranchNotes) {
			currentBranchPaths.add(note.path);
			const revs = Math.max(
				1,
				revCounts.get(`${this.source.sessionId}\0${note.path}`) ?? 1,
			);
			bumpStat(this.source.sessionId, false);
			items.push({
				sessionId: this.source.sessionId,
				sessionLabel: currentSession.label,
				sessionName: currentSession.sessionName,
				folder: currentSession.folder,
				folderLabel: currentSession.folderLabel,
				path: note.path,
				canonicalPath: `/${this.source.sessionId}/notes/${note.path}`,
				revisionId: note.id,
				updatedAt: minuteIso(note.updatedAt),
				createdAt: minuteIso(note.createdAt),
				bytes: Buffer.byteLength(note.text, "utf8"),
				revisionCount: revs,
				deleted: false,
				preview: extractPreview(note.text),
			});
		}

		// Optionally include deleted current-session notes stored in SQLite.
		if (includeDeleted) {
			for (const note of this.latestSqliteNotesForSession(
				this.source.sessionId,
			)) {
				if (currentBranchPaths.has(note.path)) continue;
				const revs = Math.max(
					1,
					revCounts.get(`${this.source.sessionId}\0${note.path}`) ?? 1,
				);
				items.push({
					sessionId: this.source.sessionId,
					sessionLabel: currentSession.label,
					sessionName: currentSession.sessionName,
					folder: currentSession.folder,
					folderLabel: currentSession.folderLabel,
					path: note.path,
					canonicalPath: `/${this.source.sessionId}/notes/${note.path}`,
					revisionId: note.id,
					updatedAt: minuteIso(note.updatedAt),
					createdAt: minuteIso(note.createdAt),
					bytes: Buffer.byteLength(note.text, "utf8"),
					revisionCount: revs,
					deleted: true,
					preview:
						note.mode === "delete" ? "(deleted)" : extractPreview(note.text),
				});
			}
		}

		// Historical sessions from SQLite.
		for (const row of latestRows) {
			const sid = textField(row, "session_id");
			const path = textField(row, "path");
			const key = `${sid}\0${path}`;
			if (seenHistorical.has(key)) continue;
			seenHistorical.add(key);

			const mode = noteMode(textField(row, "mode"));
			const deleted = mode === "delete";
			bumpStat(sid, deleted);
			if (deleted && !includeDeleted) continue;

			const session = sessions.get(sid);
			const previewText = textField(row, "preview_text");
			const bytes = numberField(row, "bytes");
			const revs = Math.max(1, revCounts.get(key) ?? 1);
			items.push({
				sessionId: sid,
				sessionLabel: session?.label ?? `Session ${sid.slice(0, 8)}`,
				sessionName: session?.sessionName ?? null,
				folder: session?.folder ?? null,
				folderLabel: session?.folderLabel ?? null,
				path,
				canonicalPath: `/${sid}/notes/${path}`,
				revisionId: textField(row, "id"),
				updatedAt: minuteIso(numberField(row, "updated_at")),
				createdAt: minuteIso(numberField(row, "created_at")),
				bytes,
				revisionCount: revs,
				deleted,
				preview: deleted ? "(deleted)" : extractPreview(previewText),
			});
		}

		// Sort newest updated first, breaking ties by path.
		items.sort((a, b) => {
			if (a.updatedAt !== b.updatedAt)
				return b.updatedAt.localeCompare(a.updatedAt);
			return a.path.localeCompare(b.path);
		});

		// Compute scope counts across the collected items.
		const counts: NotesScopeCounts = { current: 0, folder: 0, all: 0 };
		for (const item of items) {
			counts.all++;
			if (item.sessionId === this.source.sessionId) {
				counts.current++;
				counts.folder++;
			} else {
				const session = sessions.get(item.sessionId);
				if (session?.folder && resolve(session.folder) === currentFolder) {
					counts.folder++;
				}
			}
		}

		const collected = { sessions, items, counts, sessionStats };
		this.collectedCache = { key: cacheKey, value: collected };
		return collected;
	}

	private matchesScope(
		session: ResolvedSession | undefined,
		scope: NotesScope,
		currentFolder: string,
	): boolean {
		if (scope === "all") return true;
		if (!session) return false;
		if (scope === "current") return session.id === this.source.sessionId;
		return (
			session.id === this.source.sessionId ||
			(session.folder !== null && resolve(session.folder) === currentFolder)
		);
	}

	/** List sessions visible in the requested scope along with scope note counts. */
	sessions(scope: NotesScope): NotesSessionsResponse {
		const currentFolder = resolve(this.source.folder);
		const { sessions, counts, sessionStats } = this.collectAllNoteItems(false);
		const summaries: NoteSessionSummary[] = [];
		for (const session of sessions.values()) {
			if (!this.matchesScope(session, scope, currentFolder)) continue;
			const stat = sessionStats.get(session.id) ?? {
				noteCount: 0,
				revisionCount: 0,
			};
			// Hide empty historical sessions unless it is the current session.
			if (!session.isCurrent && stat.noteCount === 0) continue;
			summaries.push({
				id: session.id,
				label: session.label,
				folder: session.folder,
				folderLabel: session.folderLabel,
				updatedAt: minuteIso(session.updatedAtMs),
				noteCount: stat.noteCount,
				revisionCount: stat.revisionCount,
				isCurrent: session.isCurrent,
			});
		}
		summaries.sort((a, b) => {
			if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
			return b.updatedAt.localeCompare(a.updatedAt);
		});
		return {
			scope,
			currentSessionId: this.source.sessionId,
			currentFolder,
			counts,
			sessions: summaries,
		};
	}

	/** Filter collected notes by scope and optional exact session/folder target. */
	private filterByScopeAndTarget(
		items: readonly NoteListItem[],
		sessions: ReadonlyMap<string, ResolvedSession>,
		options: {
			scope: NotesScope;
			sessionId?: string | null;
			folder?: string | null;
		},
	): NoteListItem[] {
		const currentFolder = resolve(this.source.folder);
		const folderFilter = options.folder?.trim() ?? "";
		const resolvedFolderFilter =
			folderFilter && folderFilter !== UNASSIGNED_FOLDER_FILTER
				? resolve(folderFilter)
				: null;

		return items.filter((item) => {
			const session = sessions.get(item.sessionId);
			if (!this.matchesScope(session, options.scope, currentFolder))
				return false;
			if (options.sessionId && item.sessionId !== options.sessionId)
				return false;
			if (folderFilter) {
				if (folderFilter === UNASSIGNED_FOLDER_FILTER) {
					if (item.folder !== null) return false;
				} else if (
					!item.folder ||
					resolve(item.folder) !== resolvedFolderFilter
				) {
					return false;
				}
			}
			return true;
		});
	}

	/** Apply path, project, legacy query, and AND content filters to scoped items. */
	private applyTextFilters(
		scopedItems: NoteListItem[],
		options: {
			query?: string | null;
			contentQuery?: string | null;
			pathQuery?: string | null;
			projectQuery?: string | null;
		},
	): {
		filtered: boolean;
		matched: NoteListItem[];
		textByKey: Map<string, string> | undefined;
	} {
		const query = options.query?.trim() ?? "";
		if (query.length > MAX_QUERY_LENGTH) {
			throw new Error("Search query is too long");
		}
		const queryFolded = query ? caseFold(query) : "";
		const contentTokens = tokenizeQuery(options.contentQuery);
		const pathTokens = tokenizeQuery(options.pathQuery);
		const projectTokens = tokenizeQuery(options.projectQuery);
		const hasTextFilters = Boolean(
			queryFolded ||
			contentTokens.length > 0 ||
			pathTokens.length > 0 ||
			projectTokens.length > 0,
		);
		if (!hasTextFilters) {
			return { filtered: false, matched: scopedItems, textByKey: undefined };
		}

		// Filter cheaply on path and project metadata before loading note bodies.
		const candidates = scopedItems.filter((item) => {
			if (
				pathTokens.length > 0 &&
				!matchesAllTokens(caseFold(item.path), pathTokens)
			) {
				return false;
			}
			if (projectTokens.length > 0) {
				const projectHaystack = item.folder
					? `${item.folderLabel ?? ""} ${item.folder}`
					: "unassigned";
				if (!matchesAllTokens(caseFold(projectHaystack), projectTokens)) {
					return false;
				}
			}
			return true;
		});

		// Load full note texts only when content search or legacy search needs them.
		if (!queryFolded && contentTokens.length === 0) {
			return { filtered: true, matched: candidates, textByKey: undefined };
		}
		const textByKey = this.loadFullTexts(candidates);
		const matched: NoteListItem[] = [];
		for (const item of candidates) {
			const fullText =
				textByKey.get(`${item.sessionId}\0${item.path}\0${item.revisionId}`) ??
				item.preview;
			let matchCount = 0;
			let snippets: string[] = [];
			if (queryFolded) {
				const m = matchNote(queryFolded, {
					path: item.path,
					text: fullText,
					sessionLabel: item.sessionLabel,
					folderLabel: item.folderLabel,
				});
				if (!m.matched) continue;
				matchCount += m.matchCount;
				snippets = m.snippets;
			}
			if (contentTokens.length > 0) {
				const m = matchContentTokens(contentTokens, fullText);
				if (!m.matched) continue;
				matchCount += m.matchCount;
				if (m.snippets.length > 0) snippets = m.snippets;
			}
			matched.push({
				...item,
				matchCount,
				...(snippets.length > 0 ? { snippets } : {}),
			});
		}
		return { filtered: true, matched, textByKey };
	}

	/**
	 * List and filter notes by scope, exact folder/session target, optional
	 * inclusive minute-precision timespan (`from`, `to`), and either legacy
	 * free-text `query` (TUI) or structured AND fields (`contentQuery`,
	 * `pathQuery`, `projectQuery`), with optional pagination and body hydration.
	 */
	list(options: {
		scope: NotesScope;
		sessionId?: string | null;
		folder?: string | null;
		query?: string | null;
		contentQuery?: string | null;
		pathQuery?: string | null;
		projectQuery?: string | null;
		from?: string | null;
		to?: string | null;
		includeDeleted?: boolean;
		includeBody?: boolean;
		limit?: number | null;
		offset?: number | null;
	}): NotesListResponse {
		const includeDeleted = Boolean(options.includeDeleted);
		const { sessions, items, counts } =
			this.collectAllNoteItems(includeDeleted);
		const fromIso = parseOptionalMinuteIso(options.from, "from");
		const toIso = parseOptionalMinuteIso(options.to, "to");

		// Narrow by scope/target and inclusive minute bounds before loading bodies.
		let scoped = this.filterByScopeAndTarget(items, sessions, options);
		if (fromIso || toIso) {
			scoped = scoped.filter((item) => {
				if (fromIso && item.updatedAt < fromIso) return false;
				if (toIso && item.updatedAt > toIso) return false;
				return true;
			});
		}

		const { matched, textByKey } = this.applyTextFilters(scoped, options);

		// Slice requested page before optional full-body hydration.
		const total = matched.length;
		const start =
			options.offset && options.offset > 0 ? Math.trunc(options.offset) : 0;
		const limit =
			options.limit && options.limit > 0 ? Math.trunc(options.limit) : null;
		let page =
			limit !== null
				? matched.slice(start, start + limit)
				: start > 0
					? matched.slice(start)
					: matched;
		const hasMore = start + page.length < total;

		if (options.includeBody && page.length > 0) {
			const texts = textByKey ?? this.loadFullTexts(page);
			page = page.map((item) => ({
				...item,
				text:
					texts.get(`${item.sessionId}\0${item.path}\0${item.revisionId}`) ??
					item.preview,
			}));
		}

		return {
			scope: options.scope,
			counts,
			notes: page,
			total,
			hasMore,
		};
	}

	/**
	 * Return epoch-minute timestamps for all notes in the active scope plus
	 * those matching active non-time filters, powering calendar dots and instant
	 * range counts without per-click round-trips.
	 */
	activity(options: {
		scope: NotesScope;
		sessionId?: string | null;
		folder?: string | null;
		query?: string | null;
		contentQuery?: string | null;
		pathQuery?: string | null;
		projectQuery?: string | null;
		includeDeleted?: boolean;
	}): NotesActivityResponse {
		const includeDeleted = Boolean(options.includeDeleted);
		const { sessions, items } = this.collectAllNoteItems(includeDeleted);
		const scoped = this.filterByScopeAndTarget(items, sessions, options);
		const allMinutes = scoped.map((item) => isoToEpochMinute(item.updatedAt));
		const { filtered, matched } = this.applyTextFilters(scoped, options);
		if (!filtered) {
			return { filtered: false, allMinutes };
		}
		return {
			filtered: true,
			allMinutes,
			matchingMinutes: matched.map((item) => isoToEpochMinute(item.updatedAt)),
		};
	}

	private loadFullTexts(items: readonly NoteListItem[]): Map<string, string> {
		const map = new Map<string, string>();
		for (const note of this.resolveCurrentBranchNotes()) {
			map.set(`${this.source.sessionId}\0${note.path}\0${note.id}`, note.text);
		}
		const missingIds: string[] = [];
		for (const item of items) {
			const key = `${item.sessionId}\0${item.path}\0${item.revisionId}`;
			if (!map.has(key)) missingIds.push(item.revisionId);
		}
		// Batch fetch by chunks of 200 to stay well under SQLite variable limits.
		for (let i = 0; i < missingIds.length; i += 200) {
			const chunk = missingIds.slice(i, i + 200);
			const placeholders = chunk.map(() => "?").join(",");
			const rows = this.all(
				`SELECT id, session_id, path, text FROM notes WHERE id IN (${placeholders})`,
				...chunk,
			);
			for (const row of rows) {
				const key = `${textField(row, "session_id")}\0${textField(row, "path")}\0${textField(row, "id")}`;
				map.set(key, textField(row, "text"));
			}
		}
		return map;
	}

	/** Load chronological revisions (v1..vN) for one `(sessionId, path)`. */
	private loadChronologicalRevisions(
		sessionId: string,
		path: string,
	): {
		revisions: Array<BranchNoteSnapshot & { version: number }>;
		activeRevisionId: string | null;
	} {
		const rows = this.all(
			`SELECT id, path, text, mode, created_at, updated_at
			FROM notes
			WHERE session_id = ? AND path = ?
			ORDER BY updated_at ASC, rowid ASC`,
			sessionId,
			path,
		);
		const list: BranchNoteSnapshot[] = rows.map((row) => ({
			id: textField(row, "id"),
			path: textField(row, "path"),
			text: textField(row, "text"),
			mode: noteMode(textField(row, "mode")),
			createdAt: numberField(row, "created_at"),
			updatedAt: numberField(row, "updated_at"),
		}));

		let activeRevisionId: string | null = list.at(-1)?.id ?? null;
		if (sessionId === this.source.sessionId) {
			const branchNote = this.resolveCurrentBranchNotes().find(
				(note) => note.path === path,
			);
			if (branchNote) {
				activeRevisionId = branchNote.id;
				if (!list.some((rev) => rev.id === branchNote.id)) {
					list.push(branchNote);
				}
			} else {
				// Absent from the active branch (deleted or sibling branch): never mark as current.
				activeRevisionId = null;
			}
		}

		return {
			revisions: list.map((rev, idx) => ({ ...rev, version: idx + 1 })),
			activeRevisionId,
		};
	}

	/** Read one note (at active/latest or specific revisionId) with full revision history. */
	read(
		sessionId: string,
		path: string,
		revisionId?: string | null,
	): NoteDetail {
		if (!sessionId || !path)
			throw new Error("Both sessionId and path are required");
		const sessions = this.resolveAllSessions();
		const session = sessions.get(sessionId);
		const { revisions, activeRevisionId } = this.loadChronologicalRevisions(
			sessionId,
			path,
		);
		if (!revisions.length) {
			throw new Error(`Note not found: ${path}`);
		}

		const targetId = revisionId || activeRevisionId || revisions.at(-1)!.id;
		const selected = revisions.find((rev) => rev.id === targetId);
		if (!selected) {
			throw new Error(`Revision not found: ${targetId}`);
		}

		const summaries: NoteRevisionSummary[] = [...revisions]
			.reverse()
			.map((rev) => ({
				id: rev.id,
				version: rev.version,
				mode: rev.mode,
				createdAt: minuteIso(rev.createdAt),
				updatedAt: minuteIso(rev.updatedAt),
				bytes: Buffer.byteLength(rev.text, "utf8"),
				isCurrent: rev.id === activeRevisionId,
			}));

		return {
			sessionId,
			sessionLabel: session?.label ?? `Session ${sessionId.slice(0, 8)}`,
			folder: session?.folder ?? null,
			folderLabel: session?.folderLabel ?? null,
			path,
			canonicalPath: `/${sessionId}/notes/${path}`,
			revisionId: selected.id,
			version: selected.version,
			mode: selected.mode,
			createdAt: minuteIso(selected.createdAt),
			updatedAt: minuteIso(selected.updatedAt),
			bytes: Buffer.byteLength(selected.text, "utf8"),
			text: selected.text,
			revisions: summaries,
		};
	}

	/** Compute a unified line diff between two revisions of a note (defaults to previous -> target). */
	diff(
		sessionId: string,
		path: string,
		fromRevisionId?: string | null,
		toRevisionId?: string | null,
	): NoteDiffResponse {
		if (!sessionId || !path)
			throw new Error("Both sessionId and path are required");
		const { revisions, activeRevisionId } = this.loadChronologicalRevisions(
			sessionId,
			path,
		);
		if (!revisions.length) throw new Error(`Note not found: ${path}`);

		const toId = toRevisionId || activeRevisionId || revisions.at(-1)!.id;
		const toIndex = revisions.findIndex((rev) => rev.id === toId);
		if (toIndex < 0) throw new Error(`Revision not found: ${toId}`);
		const toRev = revisions[toIndex]!;

		let fromRev: (BranchNoteSnapshot & { version: number }) | null = null;
		if (fromRevisionId) {
			const found = revisions.find((rev) => rev.id === fromRevisionId);
			if (!found) throw new Error(`Revision not found: ${fromRevisionId}`);
			fromRev = found;
		} else if (toIndex > 0) {
			fromRev = revisions[toIndex - 1]!;
		}

		const result = computeLineDiff(fromRev?.text ?? "", toRev.text);
		return {
			sessionId,
			path,
			fromRevisionId: fromRev?.id ?? null,
			fromVersion: fromRev?.version ?? null,
			toRevisionId: toRev.id,
			toVersion: toRev.version,
			additions: result.additions,
			deletions: result.deletions,
			hunks: result.hunks,
		};
	}
}
