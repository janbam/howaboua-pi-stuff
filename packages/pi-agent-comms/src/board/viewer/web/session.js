export const $ = (id) => document.getElementById(id);
export const initialHash = new URLSearchParams(location.hash.slice(1));
const token = initialHash.get("view") ?? "";

const THEME_KEY = "pi-comms-viewer-theme";
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const appState = {
	tab: initialHash.get("tab") === "board" ? "board" : "notes",
	meta: null,
	sessionLabels: {},
	notes: {
		scope: parseScope(initialHash.get("scope")),
		sessionId: "",
		query: "",
		includeDeleted: false,
		sessions: [],
		counts: { current: 0, folder: 0, all: 0 },
		items: [],
		selectedSessionId: initialHash.get("ns") ?? "",
		selectedPath: initialHash.get("np") ?? "",
		selectedRevisionId: initialHash.get("rev") ?? "",
		detail: null,
		diff: null,
		rawMode: false,
		diffMode: false,
		revisionsOpen: false,
		outlineOpen: null,
	},
	board: {
		initialized: false,
		changed: false,
		index: null,
		board: "",
		channel: "",
		author: "",
		query: "",
		searchFull: false,
		full: false,
		thread: "",
		detail: null,
		page: null,
		conversation: null,
		firstPage: null,
		firstConversation: null,
		threadPages: 1,
		replyPages: 1,
	},
};

function parseScope(value) {
	if (value === "folder" || value === "all") return value;
	return "current";
}

let queue = Promise.resolve();
export let busy = 0;

export function run(action) {
	busy++;
	queue = queue.then(async () => {
		try {
			await action();
			$("status").textContent = "";
		} catch (error) {
			$("status").textContent =
				error instanceof Error ? error.message : String(error);
		} finally {
			busy--;
		}
	});
	return queue;
}

const etagCache = new Map();
const MAX_ETAG_ENTRIES = 96;

function rememberEtag(key, etag, data) {
	if (etagCache.has(key)) etagCache.delete(key);
	else if (etagCache.size >= MAX_ETAG_ENTRIES) {
		const oldest = etagCache.keys().next().value;
		if (oldest !== undefined) etagCache.delete(oldest);
	}
	etagCache.set(key, { etag, data });
}

/** Fetch viewer data with per-URL weak ETag caching. */
export async function api(path, params = {}) {
	const url = new URL(path, location.origin);
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== null && value !== "") {
			url.searchParams.set(key, String(value));
		}
	}
	const cacheKey = url.href;
	const cached = etagCache.get(cacheKey);
	// FORK_MOD: omit the header when the link carries no viewer key.
	const headers = token ? { Authorization: `Bearer ${token}` } : {};
	if (cached) headers["If-None-Match"] = cached.etag;
	const response = await fetch(url, {
		headers,
		cache: "no-store",
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 304 && cached) return cached.data;
	const data = await response.json();
	if (!response.ok) {
		if (response.status === 401) $("live").checked = false;
		throw new Error(
			typeof data.error === "string"
				? data.error
				: `Request failed (${response.status}).`,
		);
	}
	const etag = response.headers.get("etag");
	if (etag) rememberEtag(cacheKey, etag, data);
	return data;
}

export function isNarrowViewport() {
	return matchMedia("(max-width: 860px)").matches;
}

/** Build a deep-link hash preserving the capability token and both tab states. */
export function buildHashUrl(overrides = {}) {
	const params = new URLSearchParams();
	if (token) params.set("view", token);
	const tab = overrides.tab ?? appState.tab;
	params.set("tab", tab);

	const scope = overrides.scope ?? appState.notes.scope;
	if (scope && scope !== "current") params.set("scope", scope);
	const ns = overrides.ns ?? appState.notes.selectedSessionId;
	const np = overrides.np ?? appState.notes.selectedPath;
	const rev = overrides.rev ?? appState.notes.selectedRevisionId;
	if (ns && np) {
		params.set("ns", ns);
		params.set("np", np);
		if (rev) params.set("rev", rev);
	}

	const board = overrides.board ?? appState.board.board;
	const thread = overrides.thread ?? appState.board.thread;
	if (board) params.set("board", board);
	if (thread) params.set("thread", thread);
	return `#${params.toString()}`;
}

export function syncHash(overrides = {}) {
	history.replaceState(null, "", buildHashUrl(overrides));
}

export function same(a, b) {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function syncRefreshButton() {
	const btn = $("refresh");
	const showPending = appState.tab === "board" && appState.board.changed;
	btn.textContent = showPending ? "New activity · Refresh" : "Refresh";
	btn.classList.toggle("has-updates", showPending);
}

export function setBoardChanged(value) {
	appState.board.changed = value;
	syncRefreshButton();
}

/** Resolve any raw session ID or `/<sessionId>` Board agent to a human label. */
export function displayLabel(raw) {
	if (!raw) return "";
	const known = appState.sessionLabels[raw];
	if (known) return known;
	const bare = raw.startsWith("/") ? raw.slice(1) : raw;
	if (appState.sessionLabels[bare]) return appState.sessionLabels[bare];
	const tail = raw.split("/").filter(Boolean).at(-1) || raw;
	if (appState.sessionLabels[tail]) return appState.sessionLabels[tail];
	const stripped = tail.replace(
		/-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
		"",
	);
	if (UUID_PATTERN.test(stripped)) return `Session ${stripped.slice(0, 8)}`;
	return stripped;
}

/** Initialize and toggle Light / Dark / System theme with localStorage persistence. */
export function initTheme() {
	const saved = localStorage.getItem(THEME_KEY);
	const theme = saved === "light" || saved === "dark" ? saved : "system";
	applyTheme(theme, false);
	matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
		if ((document.documentElement.dataset.theme || "system") === "system") {
			applyTheme("system", false);
		}
	});
}

function resolvedTheme(theme) {
	if (theme === "light" || theme === "dark") return theme;
	return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme, persist = true) {
	const effective = resolvedTheme(theme);
	document.documentElement.dataset.theme = theme;
	document.documentElement.dataset.resolvedTheme = effective;
	if (persist) localStorage.setItem(THEME_KEY, theme);
	const btn = $("toggle-theme");
	if (btn) {
		btn.textContent = effective === "dark" ? "Light" : "Dark";
		btn.title = `Switch to ${effective === "dark" ? "Light" : "Dark"} theme (t)`;
	}
}

export function toggleTheme() {
	const current = document.documentElement.dataset.theme || "system";
	const next = resolvedTheme(current) === "dark" ? "light" : "dark";
	applyTheme(next, true);
}
