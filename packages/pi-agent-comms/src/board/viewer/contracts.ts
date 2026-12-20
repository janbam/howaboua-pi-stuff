import type { DiffHunk } from "./diff.ts";

// FORK_MOD: extended viewer contracts for unified Notes + Board viewer (pi-comms-viewer/2).
export type ViewerTab = "board" | "notes";
export type NotesScope = "current" | "folder" | "all";

export interface BranchNoteSnapshot {
	id: string;
	path: string;
	text: string;
	mode: "replace" | "append" | "delete";
	createdAt: number;
	updatedAt: number;
}

export interface BranchSnapshot {
	fileMtimeMs: number | null;
	fileSize: number | null;
	notes: BranchNoteSnapshot[];
}

interface ViewContext {
	sessionId: string;
	sessionName: string | null;
	boardId: string;
	folder: string;
}

export interface ViewSource extends ViewContext {
	databasePath: string;
	notesDatabasePath?: string | null;
	sessionFile?: string | null;
	initialTab?: ViewerTab;
	initialNotePath?: string | null;
	initialNoteSessionId?: string | null;
	branchSnapshot?: BranchSnapshot | null;
}

export interface BoardSummary {
	id: string;
	rootSessionId: string;
	createdAt: string | null;
	lastActivity: string | null;
	channels: number;
	posts: number;
	agents: number;
}

export interface BoardIndex {
	context: ViewContext;
	boards: BoardSummary[];
}

interface Channel {
	name: string;
	author: string;
	createdAt: string;
	posts: number;
	threads: number;
	lastActivity: string | null;
}

interface Agent {
	name: string;
	posts: number;
	lastActivity: string;
}

interface Subscription {
	target: string;
	agent: string;
	enabled: boolean;
}

export interface BoardDetail {
	board: BoardSummary;
	channels: Channel[];
	agents: Agent[];
	subscriptions: Subscription[];
}

interface ThreadSummary {
	status: ThreadStatus;
	summarized: boolean;
	id: string;
	channel: string;
	author: string;
	preview: string;
	createdAt: string;
	lastActivity: string;
	replies: number;
}

export interface ThreadPage {
	threads: ThreadSummary[];
	nextCursor: string | null;
}

export interface Post {
	id: string;
	channel: string;
	author: string;
	createdAt: string;
	text: string;
}

export interface ThreadDetail {
	status: ThreadStatus;
	summary: DiscussionSummary | null;
	root: Post | null;
	replies: Post[];
	nextCursor: string | null;
}

export type ThreadStatus = "open" | "completed" | "abandoned";

export interface DiscussionSummary {
	text: string;
	createdAt: string;
	throughMessageId: string;
	hasNewerPosts: boolean;
	provider: string;
	model: string;
	reasoning: string;
}

export interface NotesScopeCounts {
	current: number;
	folder: number;
	all: number;
}

export interface NoteSessionSummary {
	id: string;
	label: string;
	folder: string | null;
	folderLabel: string | null;
	updatedAt: string;
	noteCount: number;
	revisionCount: number;
	isCurrent: boolean;
}

export interface NotesSessionsResponse {
	scope: NotesScope;
	currentSessionId: string;
	currentFolder: string;
	counts: NotesScopeCounts;
	sessions: NoteSessionSummary[];
}

export interface NoteListItem {
	sessionId: string;
	sessionLabel: string;
	sessionName: string | null;
	folder: string | null;
	folderLabel: string | null;
	path: string;
	canonicalPath: string;
	revisionId: string;
	updatedAt: string;
	createdAt: string;
	bytes: number;
	revisionCount: number;
	deleted: boolean;
	preview: string;
	text?: string;
	snippets?: string[];
	matchCount?: number;
}

export interface NotesListResponse {
	scope: NotesScope;
	counts: NotesScopeCounts;
	notes: NoteListItem[];
	total: number;
	hasMore?: boolean;
}

/** Minute-resolution activity buckets for calendar dots and live range counts. */
export interface NotesActivityResponse {
	filtered: boolean;
	allMinutes: number[];
	matchingMinutes?: number[];
}

export interface NoteRevisionSummary {
	id: string;
	version: number;
	mode: "replace" | "append" | "delete";
	createdAt: string;
	updatedAt: string;
	bytes: number;
	isCurrent: boolean;
}

export interface NoteDetail {
	sessionId: string;
	sessionLabel: string;
	folder: string | null;
	folderLabel: string | null;
	path: string;
	canonicalPath: string;
	revisionId: string;
	version: number;
	mode: "replace" | "append" | "delete";
	createdAt: string;
	updatedAt: string;
	bytes: number;
	text: string;
	revisions: NoteRevisionSummary[];
}

export interface NoteDiffResponse {
	sessionId: string;
	path: string;
	fromRevisionId: string | null;
	fromVersion: number | null;
	toRevisionId: string;
	toVersion: number;
	additions: number;
	deletions: number;
	hunks: DiffHunk[];
}

export interface ViewerMeta {
	context: ViewContext;
	folderLabel: string;
	hasBoard: boolean;
	hasNotes: boolean;
	sessionLabels: Record<string, string>;
}
