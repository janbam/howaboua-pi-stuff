import {
	copyWithFeedback,
	formatBytes,
	formatMinuteDate,
	node,
	renderMarkdownInto,
	splitPath,
} from "./markdown.js";
import { $, api, appState, displayLabel, run, same, syncHash } from "./session.js";
import {
	createTimespanPicker,
	formatTimespanLabel,
} from "./timespan-picker.js";

const UNASSIGNED_FOLDER = "__unassigned__";
const PAGE_SIZE = 25;
const SOFT_CAP_THRESHOLD_PX = 560;

/** Quote a shell argument when it contains whitespace or shell syntax. */
function shellQuote(value) {
	return value && !/[^\w./-]/.test(value)
		? value
		: `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Create the Notes workspace controller supporting three views:
 * - `all`: chronological full-content stream across all projects
 * - `projects`: alphabetical collapsible projects with truncated click-to-expand notes
 * - `current`: focused view targeting a chosen project (cwd) or session
 */
export function createNotesController() {
	const ns = appState.notes;
	let filterTimer = null;
	let allSessionsCache = [];
	let lastFetchSignature = "";
	let kbdFocusIndex = -1;
	/** Filters and server offset for the All Notes results currently on screen. */
	let allNotesPage = null;
	let nextPageQueued = false;
	const loadMoreBtn = $("notes-load-more");
	const allNotesEndObserver = new IntersectionObserver(
		(entries) => {
			if (entries.at(-1)?.isIntersecting) requestNextAllNotesPage();
		},
		{ root: $("notes-scroll") },
	);

	// Per-note interactive UI state preserved across refreshes.
	const cardStates = new Map();
	// Expanded project keys in Projects view (when no search filters are active).
	const expandedProjects = new Set();
	// Manually collapsed project keys while search filters are active.
	const collapsedWhileFiltering = new Set();

	function noteKey(sessionId, path) {
		return `${sessionId}\0${path}`;
	}

	function getCardState(sessionId, path) {
		const key = noteKey(sessionId, path);
		let state = cardStates.get(key);
		if (!state) {
			state = {
				expandedInProjects: false,
				expandedInCurrent: null,
				expandedFull: false,
				rawMode: false,
				diffMode: false,
				revisionsOpen: false,
				selectedRevisionId: "",
				hydratedText: null,
				hydratedRevisionId: "",
				detail: null,
				detailRevisionId: "",
				diff: null,
			};
			cardStates.set(key, state);
		}
		return state;
	}

	function hasActiveTimespan() {
		return Boolean(ns.filters.from || ns.filters.to);
	}

	function hasActiveFilters() {
		return Boolean(
			ns.filters.content ||
				ns.filters.path ||
				ns.filters.project ||
				hasActiveTimespan(),
		);
	}

	function launchingTarget() {
		const ctx = appState.meta?.context;
		if (!ctx) return { kind: "session", sessionId: "", label: "Current session" };
		return {
			kind: "session",
			sessionId: ctx.sessionId,
			label: ctx.sessionName || "Current session",
			folder: ctx.folder ?? null,
			folderLabel: appState.meta?.folderLabel ?? null,
		};
	}

	function ensureCurrentTarget() {
		if (!ns.currentTarget) {
			ns.currentTarget = launchingTarget();
			return;
		}
		// Hydrate label when restored from a minimal URL hash.
		if (!ns.currentTarget.label) {
			if (ns.currentTarget.kind === "project") {
				ns.currentTarget.label = folderBaseLabel(ns.currentTarget.folder);
			} else if (ns.currentTarget.kind === "session") {
				const known = allSessionsCache.find(
					(s) => s.id === ns.currentTarget.sessionId,
				);
				ns.currentTarget.label =
					known?.label ||
					displayLabel(ns.currentTarget.sessionId) ||
					"Current session";
				if (known) {
					ns.currentTarget.folder = known.folder;
					ns.currentTarget.folderLabel = known.folderLabel;
				}
			}
		}
	}

	function folderBaseLabel(folder) {
		if (!folder || folder === UNASSIGNED_FOLDER) return "Unassigned";
		const trimmed = folder.replace(/\/+$/, "");
		const idx = trimmed.lastIndexOf("/");
		return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
	}

	/** Produce a parent/base disambiguator when multiple distinct cwds share a basename. */
	function disambiguatedProjectLabel(folder, duplicateBasenames) {
		if (!folder || folder === UNASSIGNED_FOLDER) return "Unassigned";
		const base = folderBaseLabel(folder);
		if (!duplicateBasenames.has(base)) return base;
		const parts = folder.replace(/\/+$/, "").split("/").filter(Boolean);
		return parts.length >= 2 ? `${parts.at(-2)}/${parts.at(-1)}` : base;
	}

	function sessionDisplayChip(item) {
		if (item.sessionName) return item.sessionName;
		if (item.sessionId === appState.meta?.context?.sessionId) {
			return "Current session";
		}
		// Avoid repeating the project name inside the session chip when no custom name exists.
		const idx = item.sessionLabel.indexOf(" · ");
		if (idx >= 0) return `Session · ${item.sessionLabel.slice(idx + 3)}`;
		return item.sessionLabel;
	}

	function updateModeButtons() {
		for (const btn of document.querySelectorAll(".mode-btn")) {
			btn.setAttribute("aria-selected", String(btn.dataset.mode === ns.mode));
		}
		const countAll = document.querySelector('[data-mode-count="all"]');
		if (countAll) countAll.textContent = String(ns.counts.all);
		const countProjects = document.querySelector(
			'[data-mode-count="projects"]',
		);
		if (countProjects) countProjects.textContent = String(ns.counts.projects);
		const countCurrent = document.querySelector('[data-mode-count="current"]');
		if (countCurrent) countCurrent.textContent = String(ns.counts.current);

		const tabBadge = $("tab-notes-count");
		if (tabBadge) {
			tabBadge.textContent = String(ns.counts.all);
			tabBadge.hidden = ns.counts.all === 0;
		}
	}

	function updateToolbarControls(visibleProjectGroups = []) {
		const sortGroup = $("projects-sort-group");
		const toggleAllBtn = $("notes-toggle-all");
		sortGroup.hidden = ns.mode !== "projects";
		for (const btn of sortGroup.querySelectorAll(".mini-seg-btn")) {
			btn.setAttribute(
				"aria-pressed",
				String(btn.dataset.sort === ns.projectsSort),
			);
		}

		if (ns.mode === "projects" && visibleProjectGroups.length > 0) {
			const allExpanded = visibleProjectGroups.every((g) =>
				isProjectExpanded(g.key),
			);
			toggleAllBtn.hidden = false;
			toggleAllBtn.textContent = allExpanded ? "Collapse all" : "Expand all";
		} else if (ns.mode === "current" && ns.currentItems.length > 1) {
			const anyExpanded = ns.currentItems.some((item) =>
				isNoteExpandedInCurrent(item),
			);
			toggleAllBtn.hidden = false;
			toggleAllBtn.textContent = anyExpanded ? "Collapse all" : "Expand all";
		} else {
			toggleAllBtn.hidden = true;
		}

		$("notes-filters-clear").hidden = !hasActiveFilters();
	}

	function syncTimespanTriggerUi() {
		const btn = $("notes-filter-time-btn");
		const chipRow = $("notes-timespan-chip-row");
		const chipBtn = $("notes-timespan-chip");
		const active = hasActiveTimespan();
		const label = formatTimespanLabel(ns.filters.from, ns.filters.to);
		btn.classList.toggle("is-active", active);
		btn.setAttribute("aria-expanded", String(timespanPicker.isOpen()));
		btn.title = active
			? `Timespan: ${label} (d)`
			: "Filter by date & time (d)";
		// Show the removable range summary chip when active and the drawer is closed.
		chipRow.hidden = !active || timespanPicker.isOpen();
		if (active) chipBtn.textContent = label;
	}

	function syncFilterInputsFromState() {
		const map = [
			["notes-filter-content", "notes-filter-content-clear", ns.filters.content],
			["notes-filter-path", "notes-filter-path-clear", ns.filters.path],
			["notes-filter-project", "notes-filter-project-clear", ns.filters.project],
		];
		for (const [inputId, clearId, value] of map) {
			const input = $(inputId);
			if (input.value !== value) input.value = value;
			$(clearId).hidden = !value;
		}
		syncTimespanTriggerUi();
		$("notes-filters-clear").hidden = !hasActiveFilters();
	}

	function isProjectExpanded(projectKey) {
		if (hasActiveFilters()) return !collapsedWhileFiltering.has(projectKey);
		return expandedProjects.has(projectKey);
	}

	function setProjectExpanded(projectKey, open) {
		if (hasActiveFilters()) {
			if (open) collapsedWhileFiltering.delete(projectKey);
			else collapsedWhileFiltering.add(projectKey);
		} else {
			if (open) expandedProjects.add(projectKey);
			else expandedProjects.delete(projectKey);
		}
	}

	function isNoteExpandedInCurrent(item) {
		const state = getCardState(item.sessionId, item.path);
		if (state.expandedInCurrent !== null) return state.expandedInCurrent;
		return !ns.currentCompact;
	}

	async function ensureNoteDetail(item, revisionId = "") {
		const state = getCardState(item.sessionId, item.path);
		const wantRev = revisionId || state.selectedRevisionId || "";
		if (
			state.detail &&
			state.detailRevisionId === item.revisionId &&
			(wantRev ? state.detail.revisionId === wantRev : true)
		) {
			return state.detail;
		}
		const detail = await api("/api/notes/read", {
			sessionId: item.sessionId,
			path: item.path,
			revisionId: wantRev,
		});
		state.detail = detail;
		state.detailRevisionId = item.revisionId;
		state.hydratedText = detail.text;
		state.hydratedRevisionId = item.revisionId;
		state.selectedRevisionId = wantRev ? detail.revisionId : "";
		return detail;
	}

	/** Resolve full body text from detail, hydrated project cache, or list payload. */
	function resolvedCardText(item, state) {
		if (state.detail) return state.detail.text;
		if (
			state.hydratedText !== null &&
			state.hydratedRevisionId === item.revisionId
		) {
			return state.hydratedText;
		}
		return item.text;
	}

	async function ensureNoteDiff(item) {
		const state = getCardState(item.sessionId, item.path);
		const detail = await ensureNoteDetail(item, state.selectedRevisionId);
		const targetRevId = detail.revisionId;
		if (state.diff && state.diff.toRevisionId === targetRevId) {
			return state.diff;
		}
		state.diff = await api("/api/notes/diff", {
			sessionId: item.sessionId,
			path: item.path,
			to: targetRevId,
		});
		return state.diff;
	}

	async function focusCurrentProject(folder, label) {
		const normalized = folder || UNASSIGNED_FOLDER;
		ns.currentTarget = {
			kind: "project",
			folder: normalized,
			label: label || folderBaseLabel(normalized),
		};
		ns.currentCompact = false;
		ns.mode = "current";
		resetCurrentCardOverrides();
		syncHash();
		$("notes-scroll").scrollTop = 0;
		await loadActiveMode(true);
	}

	async function focusCurrentSession(sessionId, sessionLabel, folder, folderLabel) {
		ns.currentTarget = {
			kind: "session",
			sessionId,
			label: sessionLabel || displayLabel(sessionId),
			folder: folder ?? null,
			folderLabel: folderLabel ?? null,
		};
		ns.currentCompact = false;
		ns.mode = "current";
		resetCurrentCardOverrides();
		syncHash();
		$("notes-scroll").scrollTop = 0;
		await loadActiveMode(true);
	}

	function resetCurrentCardOverrides() {
		for (const state of cardStates.values()) {
			state.expandedInCurrent = null;
		}
	}

	function buildDiffElement(diff) {
		const diffEl = node("div", "note-diff");
		const summary = node("div", "diff-summary");
		const label = diff.fromVersion
			? `Comparing v${diff.fromVersion} → v${diff.toVersion}`
			: `Initial revision v${diff.toVersion} (all lines added)`;
		summary.append(node("span", "", label));
		const counts = node("span", "diff-counts");
		counts.append(
			node("span", "diff-add-count", `+${diff.additions}`),
			node("span", "diff-del-count", `-${diff.deletions}`),
		);
		summary.append(counts);
		diffEl.append(summary);

		if (!diff.hunks.length) {
			diffEl.append(
				node("div", "empty", "No line differences between these revisions."),
			);
			return diffEl;
		}

		for (const hunk of diff.hunks) {
			diffEl.append(
				node(
					"div",
					"diff-hunk-head",
					`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
				),
			);
			const table = node("div", "diff-table");
			for (const line of hunk.lines) {
				const row = node("div", `diff-line kind-${line.kind}`);
				row.append(
					node("span", "diff-ln", line.oldLine ? String(line.oldLine) : ""),
					node("span", "diff-ln", line.newLine ? String(line.newLine) : ""),
					node(
						"span",
						"diff-sigil",
						line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ",
					),
					node("span", "diff-text", line.text),
				);
				table.append(row);
			}
			diffEl.append(table);
		}
		return diffEl;
	}

	function buildRevisionsDrawer(item, state, onCardMutate) {
		const detail = state.detail;
		if (!state.revisionsOpen || !detail) return null;

		const drawer = node("section", "revisions-drawer");
		drawer.setAttribute("aria-label", "Note revisions");
		const total = detail.revisions.length;
		const head = node("div", "revisions-head");
		head.append(
			node("strong", "", "Revisions"),
			node(
				"span",
				"muted-count",
				`${total} ${total === 1 ? "revision" : "revisions"}`,
			),
		);
		drawer.append(head);

		const list = node("div", "revisions-list");
		for (const rev of detail.revisions) {
			const btn = node("button", "rev-row");
			btn.type = "button";
			btn.setAttribute("aria-current", String(rev.id === detail.revisionId));
			btn.append(
				node("span", "rev-version", `v${rev.version}`),
				node("span", "", formatMinuteDate(rev.updatedAt)),
				node("span", "muted-count", formatBytes(rev.bytes)),
			);
			if (rev.mode === "delete") {
				btn.append(node("span", "deleted-badge", "deleted"));
			} else if (rev.isCurrent) {
				btn.append(node("span", "rev-tag", "current"));
			}
			btn.onclick = () => {
				void run(async () => {
					state.selectedRevisionId = rev.isCurrent ? "" : rev.id;
					state.detail = null;
					state.diff = null;
					await ensureNoteDetail(item, state.selectedRevisionId);
					if (state.diffMode) await ensureNoteDiff(item);
					onCardMutate();
				});
			};
			list.append(btn);
		}
		drawer.append(list);
		return drawer;
	}

	/**
	 * Build a full inline editorial note card used in All Notes, Current (full),
	 * and expanded rows inside Projects.
	 */
	function buildNoteCard(item, options = {}) {
		const {
			showProjectPill = true,
			allowSoftCap = true,
			collapsibleHeader = false,
			onCollapse = null,
		} = options;

		const state = getCardState(item.sessionId, item.path);
		const key = noteKey(item.sessionId, item.path);
		const isHighlighted = ns.highlightNoteKey === key;

		const card = node(
			"article",
			`note-card focus-target${item.deleted ? " is-deleted" : ""}${isHighlighted ? " is-highlighted" : ""}`,
		);
		card.dataset.noteKey = key;

		const rerenderCard = () => {
			if (!card.isConnected) return;
			const next = buildNoteCard(item, options);
			card.replaceWith(next);
		};

		// Card Header
		const header = node("header", "note-card-head");
		const topRow = node("div", "note-card-top");
		const titleCluster = node("div", "note-card-title-cluster");

		if (collapsibleHeader) {
			const collapseBtn = node("button", "note-collapse-btn", "▾");
			collapseBtn.type = "button";
			collapseBtn.title = "Collapse note";
			collapseBtn.setAttribute("aria-expanded", "true");
			collapseBtn.onclick = () => onCollapse?.();
			titleCluster.append(collapseBtn);
		}

		if (showProjectPill) {
			const projLabel = item.folderLabel ?? "Unassigned";
			const projBtn = node("button", "project-pill", projLabel);
			projBtn.type = "button";
			projBtn.title = item.folder
				? `Focus project ${item.folder} in Selection`
				: "Focus Unassigned notes in Selection";
			projBtn.onclick = (event) => {
				event.stopPropagation();
				void run(() => focusCurrentProject(item.folder, projLabel));
			};
			titleCluster.append(projBtn);
		}

		const pathHeading = node("h3", "note-card-path");
		const { dir, file } = splitPath(item.path);
		if (dir) pathHeading.append(node("span", "path-dir", dir));
		pathHeading.append(node("span", "path-file", file));
		pathHeading.title = item.path;
		if (collapsibleHeader) {
			pathHeading.classList.add("is-clickable");
			pathHeading.onclick = () => onCollapse?.();
		}
		titleCluster.append(pathHeading);

		const activeVersion = state.detail?.version ?? item.revisionCount;
		const totalRevs = state.detail?.revisions.length ?? item.revisionCount;
		const isLatestVersion = state.detail
			? Boolean(
					state.detail.revisions.find((r) => r.id === state.detail.revisionId)
						?.isCurrent,
				) || activeVersion === totalRevs
			: true;
		if (totalRevs > 1) {
			const revLabel = isLatestVersion
				? `v${activeVersion}`
				: `v${activeVersion}/${totalRevs}`;
			const revBtn = node("button", "rev-pill-btn", revLabel);
			revBtn.type = "button";
			revBtn.setAttribute("aria-expanded", String(state.revisionsOpen));
			revBtn.title = "Toggle revision history";
			revBtn.onclick = () => {
				void run(async () => {
					state.revisionsOpen = !state.revisionsOpen;
					if (state.revisionsOpen) await ensureNoteDetail(item);
					rerenderCard();
				});
			};
			titleCluster.append(revBtn);
		}

		if (item.deleted) {
			titleCluster.append(node("span", "deleted-badge", "deleted"));
		}

		// Top-right action toolbar placed beside project/path/version on the header top row.
		const toolbar = node("div", "note-toolbar");
		const resolvedText = resolvedCardText(item, state);
		const activeText = resolvedText ?? "";

		const copyMdBtn = node("button", "tool-btn", "Copy MD");
		copyMdBtn.type = "button";
		copyMdBtn.title = "Copy raw Markdown";
		copyMdBtn.onclick = () => {
			void run(async () => {
				const text =
					resolvedCardText(item, state) ?? (await ensureNoteDetail(item)).text;
				await copyWithFeedback(text, copyMdBtn, "Copy MD");
			});
		};

		const copyPathBtn = node("button", "tool-btn", "Path");
		copyPathBtn.type = "button";
		copyPathBtn.title = `Copy canonical path (${item.canonicalPath})`;
		copyPathBtn.onclick = () => {
			void copyWithFeedback(item.canonicalPath, copyPathBtn, "Path");
		};

		const rawBtn = node("button", "tool-btn", "Raw");
		rawBtn.type = "button";
		rawBtn.setAttribute("aria-pressed", String(state.rawMode));
		rawBtn.title = "Toggle Raw Markdown";
		rawBtn.onclick = () => {
			void run(async () => {
				state.rawMode = !state.rawMode;
				if (state.rawMode) {
					state.diffMode = false;
					if (resolvedCardText(item, state) === undefined) {
						await ensureNoteDetail(item);
					}
				}
				rerenderCard();
			});
		};

		const diffBtn = node("button", "tool-btn", "Diff");
		diffBtn.type = "button";
		diffBtn.setAttribute("aria-pressed", String(state.diffMode));
		diffBtn.title = "Compare with previous revision";
		diffBtn.onclick = () => {
			void run(async () => {
				state.diffMode = !state.diffMode;
				if (state.diffMode) {
					state.rawMode = false;
					await ensureNoteDiff(item);
				}
				rerenderCard();
			});
		};

		// Use the card's source session even when the viewer was opened elsewhere.
		const resumeBtn = node("button", "tool-btn", "Resume");
		resumeBtn.type = "button";
		resumeBtn.disabled = !item.folder;
		resumeBtn.title = item.folder
			? "Copy command to resume this Pi session"
			: "Session folder unavailable";
		if (item.folder) {
			resumeBtn.onclick = () => {
				const command = `cd ${shellQuote(item.folder)} && pi --session ${shellQuote(item.sessionId)}`;
				void copyWithFeedback(command, resumeBtn, "Resume");
			};
		}

		toolbar.append(copyMdBtn, copyPathBtn, rawBtn, diffBtn, resumeBtn);
		topRow.append(titleCluster, toolbar);
		header.append(topRow);

		// Second row: session/date metadata
		const metaRow = node("div", "note-card-meta-row");
		const metaStrip = node("div", "note-meta-strip");
		const sessionBtn = node("button", "meta-link-btn", sessionDisplayChip(item));
		sessionBtn.type = "button";
		sessionBtn.title = `Focus session ${item.sessionLabel} (${item.sessionId}) in Selection`;
		sessionBtn.onclick = (event) => {
			event.stopPropagation();
			void run(() =>
				focusCurrentSession(
					item.sessionId,
					item.sessionLabel,
					item.folder,
					item.folderLabel,
				),
			);
		};
		metaStrip.append(sessionBtn);

		const metaParts = [
			`Updated ${formatMinuteDate(state.detail?.updatedAt ?? item.updatedAt)}`,
			formatBytes(state.detail?.bytes ?? item.bytes),
			...(item.matchCount
				? [`${item.matchCount} ${item.matchCount === 1 ? "hit" : "hits"}`]
				: []),
		];
		for (const part of metaParts) {
			metaStrip.append(node("span", "meta-sep", "·"), node("span", "", part));
		}

		metaRow.append(metaStrip);
		header.append(metaRow);
		card.append(header);

		// Older revision banner if viewing a historical revision
		if (state.detail) {
			const activeRev = state.detail.revisions.find((r) => r.isCurrent);
			const viewingOlder = Boolean(
				activeRev && activeRev.id !== state.detail.revisionId,
			);
			if (viewingOlder) {
				const banner = node("div", "older-rev-banner");
				banner.append(
					node(
						"span",
						"",
						`Viewing older revision v${state.detail.version} of v${state.detail.revisions.length} (${formatMinuteDate(state.detail.updatedAt)}).`,
					),
				);
				const latestBtn = node(
					"button",
					"tool-btn accent-btn",
					"Return to latest",
				);
				latestBtn.type = "button";
				latestBtn.onclick = () => {
					void run(async () => {
						state.selectedRevisionId = "";
						state.detail = null;
						state.diff = null;
						await ensureNoteDetail(item, "");
						if (state.diffMode) await ensureNoteDiff(item);
						rerenderCard();
					});
				};
				banner.append(latestBtn);
				card.append(banner);
			}
		}

		// Inline revisions drawer
		const revDrawer = buildRevisionsDrawer(item, state, rerenderCard);
		if (revDrawer) card.append(revDrawer);

		// Body surface (diff | raw | loading | deleted | rendered prose)
		const isDeletedRevision = state.detail
			? state.detail.mode === "delete"
			: item.deleted;
		if (state.diffMode && state.diff) {
			card.append(buildDiffElement(state.diff));
		} else if (resolvedText === undefined) {
			card.append(node("div", "note-loading", "Loading note…"));
		} else if (state.rawMode) {
			const pre = node("pre", "note-raw", activeText);
			card.append(pre);
		} else if (isDeletedRevision && !activeText) {
			card.append(
				node("div", "note-deleted-body", "This note was deleted in this revision."),
			);
		} else {
			const bodyWrap = node("div", "note-body-wrap");
			const proseEl = node("div", "prose note-card-prose");
			renderMarkdownInto(proseEl, activeText);
			bodyWrap.append(proseEl);

			if (allowSoftCap) {
				const fade = node("div", "note-clamp-fade");
				const toggleBar = node("div", "note-clamp-bar");
				toggleBar.hidden = true;
				const expandBtn = node(
					"button",
					"tool-btn clamp-toggle-btn",
					`Show full note (${formatBytes(state.detail?.bytes ?? item.bytes)})`,
				);
				expandBtn.type = "button";
				expandBtn.onclick = () => {
					state.expandedFull = !state.expandedFull;
					bodyWrap.classList.toggle("is-clamped", !state.expandedFull);
					expandBtn.textContent = state.expandedFull
						? "Collapse tall note"
						: `Show full note (${formatBytes(state.detail?.bytes ?? item.bytes)})`;
					if (!state.expandedFull) {
						card.scrollIntoView({ block: "nearest", behavior: "smooth" });
					}
				};
				toggleBar.append(expandBtn);
				bodyWrap.append(fade);
				card.append(bodyWrap, toggleBar);

				// Measure rendered height on next frame so only truly tall notes get clamped.
				requestAnimationFrame(() => {
					if (!proseEl.isConnected) return;
					if (proseEl.scrollHeight > SOFT_CAP_THRESHOLD_PX) {
						toggleBar.hidden = false;
						bodyWrap.classList.toggle("is-clamped", !state.expandedFull);
						expandBtn.textContent = state.expandedFull
							? "Collapse tall note"
							: `Show full note (${formatBytes(state.detail?.bytes ?? item.bytes)})`;
					}
				});
			} else {
				card.append(bodyWrap);
			}
		}

		return card;
	}

	/** Build a compact truncated note row (click to expand inline). */
	function buildTruncatedNoteRow(item, options = {}) {
		const { showProjectPill = false, onExpand } = options;
		const row = node(
			"div",
			`note-compact-row focus-target${item.deleted ? " is-deleted" : ""}`,
		);
		row.dataset.noteKey = noteKey(item.sessionId, item.path);

		const head = node("div", "note-compact-head");
		const toggleBtn = node("button", "note-compact-trigger");
		toggleBtn.type = "button";
		toggleBtn.setAttribute("aria-expanded", "false");
		toggleBtn.append(node("span", "chevron", "▸"));

		if (showProjectPill) {
			const projLabel = item.folderLabel ?? "Unassigned";
			const projBtn = node("span", "project-pill-inline", projLabel);
			toggleBtn.append(projBtn);
		}

		const pathWrap = node("span", "note-compact-path");
		const { dir, file } = splitPath(item.path);
		if (dir) pathWrap.append(node("span", "path-dir", dir));
		pathWrap.append(node("span", "path-file", file));
		pathWrap.title = item.path;
		toggleBtn.append(pathWrap);

		if (item.deleted) {
			toggleBtn.append(node("span", "deleted-badge", "deleted"));
		} else if (item.revisionCount > 1) {
			toggleBtn.append(node("span", "rev-badge", `v${item.revisionCount}`));
		}

		toggleBtn.onclick = () => onExpand();
		head.append(toggleBtn);

		const rightMeta = node("div", "note-compact-meta");
		const sessionBtn = node("button", "meta-link-btn", sessionDisplayChip(item));
		sessionBtn.type = "button";
		sessionBtn.title = `Focus session ${item.sessionLabel} in Selection`;
		sessionBtn.onclick = (event) => {
			event.stopPropagation();
			void run(() =>
				focusCurrentSession(
					item.sessionId,
					item.sessionLabel,
					item.folder,
					item.folderLabel,
				),
			);
		};
		rightMeta.append(
			sessionBtn,
			node("span", "meta-sep", "·"),
			node("span", "", formatMinuteDate(item.updatedAt)),
			node("span", "meta-sep", "·"),
			node("span", "", formatBytes(item.bytes)),
		);
		if (item.matchCount) {
			rightMeta.append(
				node("span", "meta-sep", "·"),
				node(
					"span",
					"match-pill",
					`${item.matchCount} ${item.matchCount === 1 ? "hit" : "hits"}`,
				),
			);
		}
		head.append(rightMeta);
		row.append(head);

		// Truncated preview or content search snippets
		const previewArea = node("div", "note-compact-preview-wrap");
		previewArea.onclick = () => onExpand();
		if (item.snippets && item.snippets.length > 0) {
			for (const snippet of item.snippets) {
				previewArea.append(node("div", "note-item-snippet", snippet));
			}
		} else if (item.preview) {
			previewArea.append(node("p", "note-compact-preview", item.preview));
		}
		row.append(previewArea);
		return row;
	}

	/** Group filtered notes by exact Pi session cwd (no git/parent dir climbing). */
	function buildProjectGroups(items) {
		const map = new Map();
		for (const item of items) {
			const key = item.folder ?? UNASSIGNED_FOLDER;
			let group = map.get(key);
			if (!group) {
				group = {
					key,
					folder: item.folder,
					baseLabel: folderBaseLabel(item.folder),
					displayLabel: folderBaseLabel(item.folder),
					items: [],
					sessionIds: new Set(),
					latestUpdatedAt: item.updatedAt,
				};
				map.set(key, group);
			}
			group.items.push(item);
			group.sessionIds.add(item.sessionId);
			if (item.updatedAt > group.latestUpdatedAt) {
				group.latestUpdatedAt = item.updatedAt;
			}
		}

		// Disambiguate projects that share the same basename from different paths.
		const baseCounts = new Map();
		for (const group of map.values()) {
			if (!group.folder) continue;
			baseCounts.set(group.baseLabel, (baseCounts.get(group.baseLabel) ?? 0) + 1);
		}
		const duplicates = new Set(
			[...baseCounts.entries()]
				.filter(([, count]) => count > 1)
				.map(([base]) => base),
		);
		for (const group of map.values()) {
			group.displayLabel = disambiguatedProjectLabel(group.folder, duplicates);
		}

		const groups = [...map.values()];
		if (ns.projectsSort === "recent") {
			groups.sort((a, b) => {
				if (a.latestUpdatedAt !== b.latestUpdatedAt) {
					return b.latestUpdatedAt.localeCompare(a.latestUpdatedAt);
				}
				return a.displayLabel.localeCompare(b.displayLabel, undefined, {
					sensitivity: "base",
				});
			});
		} else {
			// Alphabetical A-Z with Unassigned always placed at the end.
			groups.sort((a, b) => {
				const aUn = a.key === UNASSIGNED_FOLDER;
				const bUn = b.key === UNASSIGNED_FOLDER;
				if (aUn !== bUn) return aUn ? 1 : -1;
				const cmp = a.displayLabel.localeCompare(b.displayLabel, undefined, {
					sensitivity: "base",
				});
				if (cmp !== 0) return cmp;
				return (a.folder ?? "").localeCompare(b.folder ?? "");
			});
		}
		return groups;
	}

	/** Keep manual loading available and check whether the new end is visible. */
	function updateAllNotesPagination() {
		allNotesEndObserver.unobserve(loadMoreBtn);
		loadMoreBtn.hidden = !ns.allHasMore;
		if (loadMoreBtn.hidden) return;
		loadMoreBtn.textContent = `Load more notes (${ns.allItems.length} of ${ns.allTotal})`;
		allNotesEndObserver.observe(loadMoreBtn);
	}

	function renderAllNotesView() {
		const content = $("notes-content");
		$("current-focus-bar").hidden = true;
		updateToolbarControls();

		const totalLabel = hasActiveFilters()
			? `${ns.allTotal} matching`
			: `${ns.allTotal} ${ns.allTotal === 1 ? "note" : "notes"}`;
		$("notes-total").textContent = totalLabel;

		if (!ns.allItems.length) {
			loadMoreBtn.hidden = true;
			content.replaceChildren(buildEmptyState());
			return;
		}

		const stream = node("div", "notes-stream");
		for (const item of ns.allItems) {
			stream.append(
				buildNoteCard(item, {
					showProjectPill: true,
					allowSoftCap: true,
				}),
			);
		}
		content.replaceChildren(stream);

		updateAllNotesPagination();
	}

	function renderProjectsView() {
		const content = $("notes-content");
		$("notes-load-more").hidden = true;
		$("current-focus-bar").hidden = true;

		const groups = buildProjectGroups(ns.projectItems);
		updateToolbarControls(groups);

		const noteTotal = ns.projectItems.length;
		$("notes-total").textContent =
			`${groups.length} ${groups.length === 1 ? "project" : "projects"} · ${noteTotal} ${noteTotal === 1 ? "note" : "notes"}`;

		if (!groups.length) {
			content.replaceChildren(buildEmptyState());
			return;
		}

		const list = node("div", "projects-list");
		for (const group of groups) {
			const expanded = isProjectExpanded(group.key);
			const card = node(
				"section",
				`project-group${expanded ? " is-expanded" : ""}`,
			);
			card.dataset.projectKey = group.key;

			// Project accordion header
			const header = node("div", "project-group-head focus-target");
			const trigger = node("button", "project-group-trigger");
			trigger.type = "button";
			trigger.setAttribute("aria-expanded", String(expanded));

			trigger.append(node("span", "chevron", expanded ? "▾" : "▸"));
			const titleWrap = node("div", "project-title-wrap");
			titleWrap.append(node("span", "project-name", group.displayLabel));
			if (group.folder) {
				const pathEl = node("span", "project-dir", group.folder);
				pathEl.title = group.folder;
				titleWrap.append(pathEl);
			} else {
				titleWrap.append(
					node("span", "project-dir", "Session file unavailable"),
				);
			}
			trigger.append(titleWrap);

			const stats = node("div", "project-stats");
			const nNotes = group.items.length;
			const nSess = group.sessionIds.size;
			stats.append(
				node("span", "project-stat-count", `${nNotes} ${nNotes === 1 ? "note" : "notes"}`),
				node("span", "meta-sep", "·"),
				node("span", "", `${nSess} ${nSess === 1 ? "session" : "sessions"}`),
				node("span", "meta-sep", "·"),
				node("span", "", formatMinuteDate(group.latestUpdatedAt)),
			);
			trigger.append(stats);

			trigger.onclick = () => {
				setProjectExpanded(group.key, !isProjectExpanded(group.key));
				renderProjectsView();
			};
			header.append(trigger);

			const focusBtn = node("button", "tool-btn project-focus-btn", "Selection →");
			focusBtn.type = "button";
			focusBtn.title = `Open ${group.displayLabel} in Selection view`;
			focusBtn.onclick = (event) => {
				event.stopPropagation();
				void run(() => focusCurrentProject(group.folder, group.displayLabel));
			};
			header.append(focusBtn);
			card.append(header);

			if (expanded) {
				const body = node("div", "project-group-body");

				// Per-project note expand/collapse sub-bar when > 1 note, kept synced dynamically.
				let toggleNotesBtn = null;
				const areAllProjectNotesExpanded = () =>
					group.items.every(
						(item) => getCardState(item.sessionId, item.path).expandedInProjects,
					);
				const syncProjectNotesBtn = () => {
					if (!toggleNotesBtn) return;
					toggleNotesBtn.textContent = areAllProjectNotesExpanded()
						? "Collapse project notes"
						: "Expand project notes";
				};

				if (group.items.length > 1) {
					const subBar = node("div", "project-subbar");
					toggleNotesBtn = node("button", "meta-link-btn", "");
					toggleNotesBtn.type = "button";
					syncProjectNotesBtn();
					toggleNotesBtn.onclick = () => {
						void run(async () => {
							const expandNext = !areAllProjectNotesExpanded();
							if (expandNext) {
								// Batch-hydrate all note bodies in this project with one request.
								const missingBody = group.items.some(
									(item) =>
										resolvedCardText(
											item,
											getCardState(item.sessionId, item.path),
										) === undefined,
								);
								if (missingBody) {
									const res = await api("/api/notes/list", {
										scope: "all",
										folder: group.key,
										...sharedFilterParams(),
										includeBody: "true",
									});
									for (const hydrated of res.notes) {
										const st = getCardState(hydrated.sessionId, hydrated.path);
										st.hydratedText = hydrated.text ?? "";
										st.hydratedRevisionId = hydrated.revisionId;
									}
								}
							}
							for (const item of group.items) {
								getCardState(item.sessionId, item.path).expandedInProjects =
									expandNext;
							}
							renderProjectsView();
						});
					};
					subBar.append(toggleNotesBtn);
					body.append(subBar);
				}

				const notesWrap = node("div", "project-notes-list");
				for (const item of group.items) {
					const state = getCardState(item.sessionId, item.path);
					const slot = node("div", "project-note-slot");

					const mountSlot = () => {
						slot.replaceChildren();
						if (state.expandedInProjects) {
							slot.append(
								buildNoteCard(item, {
									showProjectPill: false,
									allowSoftCap: false,
									collapsibleHeader: true,
									onCollapse: () => {
										state.expandedInProjects = false;
										mountSlot();
										syncProjectNotesBtn();
									},
								}),
							);
						} else {
							slot.append(
								buildTruncatedNoteRow(item, {
									showProjectPill: false,
									onExpand: () => {
										state.expandedInProjects = true;
										mountSlot();
										syncProjectNotesBtn();
										if (resolvedCardText(item, state) === undefined) {
											void run(async () => {
												await ensureNoteDetail(item);
												if (state.expandedInProjects && slot.isConnected) {
													mountSlot();
												}
											});
										}
									},
								}),
							);
						}
					};
					mountSlot();
					notesWrap.append(slot);
				}

				body.append(notesWrap);
				card.append(body);
			}

			list.append(card);
		}
		content.replaceChildren(list);
	}

	function renderCurrentFocusBar() {
		ensureCurrentTarget();
		const target = ns.currentTarget;
		const bar = $("current-focus-bar");
		bar.hidden = false;

		const left = node("div", "current-focus-info");
		const kindBadge = node(
			"span",
			"focus-kind-badge",
			target.kind === "project" ? "Project" : "Session",
		);
		const title = node("strong", "focus-title", target.label);
		left.append(kindBadge, title);

		if (target.kind === "project") {
			const dirText =
				target.folder === UNASSIGNED_FOLDER
					? "Session file unavailable"
					: target.folder;
			const dirEl = node("span", "focus-sub", dirText);
			dirEl.title = dirText;
			left.append(dirEl);
		} else if (target.folder) {
			const projBtn = node(
				"button",
				"project-pill",
				target.folderLabel || folderBaseLabel(target.folder),
			);
			projBtn.type = "button";
			projBtn.title = `Switch Selection to whole project ${target.folder}`;
			projBtn.onclick = () => {
				void run(() =>
					focusCurrentProject(
						target.folder,
						target.folderLabel || folderBaseLabel(target.folder),
					),
				);
			};
			left.append(projBtn);
		}

		const actions = node("div", "current-focus-actions");
		const launching = launchingTarget();
		const isLaunchingSession =
			target.kind === "session" && target.sessionId === launching.sessionId;
		if (!isLaunchingSession && launching.sessionId) {
			const resetBtn = node(
				"button",
				"tool-btn",
				"Reset to launching session",
			);
			resetBtn.type = "button";
			resetBtn.onclick = () => {
				void run(() =>
					focusCurrentSession(
						launching.sessionId,
						launching.label,
						launching.folder,
						launching.folderLabel,
					),
				);
			};
			actions.append(resetBtn);
		}

		bar.replaceChildren(left, actions);
	}

	function renderCurrentView() {
		const content = $("notes-content");
		$("notes-load-more").hidden = true;
		renderCurrentFocusBar();
		updateToolbarControls();

		const total = ns.currentTotal;
		$("notes-total").textContent = hasActiveFilters()
			? `${total} matching`
			: `${total} ${total === 1 ? "note" : "notes"}`;

		if (!ns.currentItems.length) {
			content.replaceChildren(buildEmptyState());
			return;
		}

		const stream = node("div", "notes-stream");
		for (const item of ns.currentItems) {
			const state = getCardState(item.sessionId, item.path);
			const slot = node("div", "current-note-slot");

			const mountSlot = () => {
				slot.replaceChildren();
				const expanded = isNoteExpandedInCurrent(item);
				if (expanded) {
					slot.append(
						buildNoteCard(item, {
							showProjectPill: ns.currentTarget?.kind === "session",
							allowSoftCap: true,
							collapsibleHeader: ns.currentItems.length > 1,
							onCollapse: () => {
								state.expandedInCurrent = false;
								mountSlot();
								updateToolbarControls();
							},
						}),
					);
				} else {
					slot.append(
						buildTruncatedNoteRow(item, {
							showProjectPill: ns.currentTarget?.kind === "session",
							onExpand: () => {
								state.expandedInCurrent = true;
								mountSlot();
								updateToolbarControls();
							},
						}),
					);
				}
			};
			mountSlot();
			stream.append(slot);
		}
		content.replaceChildren(stream);

		// Scroll deep-linked note into view once if present.
		if (ns.highlightNoteKey) {
			const targetEl = content.querySelector(
				`[data-note-key="${CSS.escape(ns.highlightNoteKey)}"]`,
			);
			if (targetEl) {
				targetEl.scrollIntoView({ block: "start", behavior: "smooth" });
				ns.highlightNoteKey = "";
			}
		}
	}

	function buildEmptyState() {
		const panel = node("div", "empty-panel");
		if (hasActiveFilters()) {
			panel.append(
				node("h3", "", "No notes match the active filters"),
				node(
					"p",
					"",
					"Every word in Content, Path, and Project plus the active timespan must match (AND). Try relaxing one of the filters.",
				),
			);
			const actions = node("div", "empty-actions");
			const clearBtn = node("button", "tool-btn accent-btn", "Clear filters");
			clearBtn.type = "button";
			clearBtn.onclick = () => clearAllFilters();
			actions.append(clearBtn);
			panel.append(actions);
			return panel;
		}

		if (ns.mode === "current") {
			const target = ns.currentTarget;
			const isLaunching =
				target?.kind === "session" &&
				target.sessionId === appState.meta?.context?.sessionId;
			panel.append(
				node(
					"h3",
					"",
					isLaunching
						? "No notes in the launching session yet"
						: `No notes in ${target?.label || "this selection"}`,
				),
				node(
					"p",
					"",
					"Click any project or session in All Notes or Projects to focus it here.",
				),
			);
			const actions = node("div", "empty-actions");
			if (ns.counts.all > 0) {
				const allBtn = node(
					"button",
					"tool-btn accent-btn",
					`Browse All Notes (${ns.counts.all})`,
				);
				allBtn.type = "button";
				allBtn.onclick = () => void run(() => setMode("all"));
				actions.append(allBtn);
			}
			if (isLaunching && appState.meta?.context?.folder) {
				const projBtn = node(
					"button",
					"tool-btn",
					`View project ${appState.meta.folderLabel}`,
				);
				projBtn.type = "button";
				projBtn.onclick = () =>
					void run(() =>
						focusCurrentProject(
							appState.meta.context.folder,
							appState.meta.folderLabel,
						),
					);
				actions.append(projBtn);
			}
			panel.append(actions);
			return panel;
		}

		panel.append(
			node("h3", "", "No notes saved yet"),
			node(
				"p",
				"",
				"Notes saved by Pi sessions will appear here automatically.",
			),
		);
		return panel;
	}

	function sharedFilterParams() {
		return {
			content: ns.filters.content,
			path: ns.filters.path,
			project: ns.filters.project,
			from: ns.filters.from,
			to: ns.filters.to,
			includeDeleted: ns.includeDeleted ? "true" : "",
		};
	}

	/** Fetch activity timestamps for the active scope + non-time filters to power calendar dots and counts. */
	async function refreshTimespanActivity() {
		if (!timespanPicker.isOpen()) return;
		const scopeParams =
			ns.mode === "current" ? currentTargetParams() : { scope: "all" };
		const activity = await api("/api/notes/activity", {
			...scopeParams,
			content: ns.filters.content,
			path: ns.filters.path,
			project: ns.filters.project,
			includeDeleted: ns.includeDeleted ? "true" : "",
		});
		timespanPicker.setActivity(activity);
	}

	function currentTargetParams() {
		ensureCurrentTarget();
		if (ns.currentTarget.kind === "project") {
			return { scope: "all", folder: ns.currentTarget.folder };
		}
		return { scope: "all", sessionId: ns.currentTarget.sessionId };
	}

	async function loadMetaCounts() {
		const sessionsRes = await api("/api/notes/sessions", { scope: "all" });
		allSessionsCache = sessionsRes.sessions;
		ensureCurrentTarget();

		if (ns.includeDeleted) {
			// Include deleted notes consistently across all three tab counts.
			const allRes = await api("/api/notes/list", {
				scope: "all",
				includeDeleted: "true",
			});
			const projectKeys = new Set();
			let currentTargetNotes = 0;
			for (const item of allRes.notes) {
				const key = item.folder ?? UNASSIGNED_FOLDER;
				projectKeys.add(key);
				if (ns.currentTarget.kind === "project") {
					if (key === ns.currentTarget.folder) currentTargetNotes++;
				} else if (item.sessionId === ns.currentTarget.sessionId) {
					currentTargetNotes++;
				}
			}
			ns.counts.all = allRes.total;
			ns.counts.projects = projectKeys.size;
			ns.counts.current = currentTargetNotes;
			return;
		}

		const projectKeys = new Set();
		let currentTargetNotes = 0;
		for (const sess of sessionsRes.sessions) {
			if (sess.noteCount > 0) {
				projectKeys.add(sess.folder ?? UNASSIGNED_FOLDER);
			}
			if (ns.currentTarget.kind === "project") {
				const key = sess.folder ?? UNASSIGNED_FOLDER;
				if (key === ns.currentTarget.folder) {
					currentTargetNotes += sess.noteCount;
				}
			} else if (sess.id === ns.currentTarget.sessionId) {
				currentTargetNotes = sess.noteCount;
			}
		}

		ns.counts.all = sessionsRes.counts.all;
		ns.counts.projects = projectKeys.size;
		ns.counts.current = currentTargetNotes;
	}

	/** Fetch `count` items for All Notes in safe server-bounded chunks (handles >500 notes). */
	async function fetchAllNotesRange(filterParams, targetCount) {
		const collected = [];
		let offset = 0;
		let total = 0;
		let hasMore = false;
		const chunkMax = 250;
		while (offset < targetCount) {
			const limit = Math.min(chunkMax, targetCount - offset);
			const res = await api("/api/notes/list", {
				scope: "all",
				...filterParams,
				includeBody: "true",
				limit,
				offset,
			});
			total = res.total;
			hasMore = Boolean(res.hasMore);
			collected.push(...res.notes);
			if (!res.hasMore || res.notes.length === 0) break;
			offset += res.notes.length;
		}
		return { notes: collected, total, hasMore };
	}

	/** Share one queued page load between scrolling and clicking Load more. */
	function requestNextAllNotesPage() {
		if (nextPageQueued) return;
		nextPageQueued = true;
		void run(async () => {
			try {
				await loadMoreAllNotes();
			} finally {
				nextPageQueued = false;
			}
		});
	}

	/** Append a page from the same query as the cards already on screen. */
	async function loadMoreAllNotes() {
		const page = allNotesPage;
		if (
			appState.tab !== "notes" ||
			ns.mode !== "all" ||
			!ns.allHasMore ||
			!page ||
			!same(page.filterParams, sharedFilterParams())
		) {
			return;
		}
		const res = await api("/api/notes/list", {
			scope: "all",
			...page.filterParams,
			includeBody: "true",
			limit: PAGE_SIZE,
			offset: page.offset,
		});
		const seen = new Set(
			ns.allItems.map((item) => noteKey(item.sessionId, item.path)),
		);
		const fresh = res.notes.filter(
			(item) => !seen.has(noteKey(item.sessionId, item.path)),
		);
		await refreshOpenCards(fresh);

		// Filters can change while the request is in flight. Let their reload replace the stream.
		if (!same(page.filterParams, sharedFilterParams())) return;

		// A live archive can repeat cards across pages. Advance by rows read from the server.
		page.offset += res.notes.length;
		ns.allItems = [...ns.allItems, ...fresh];
		ns.allLimit = Math.max(ns.allLimit, ns.allItems.length);
		ns.allTotal = res.total;
		ns.allHasMore = Boolean(res.hasMore && res.notes.length);
		lastFetchSignature = JSON.stringify({
			mode: "all",
			counts: ns.counts,
			total: ns.allTotal,
			hasMore: ns.allHasMore,
			notes: ns.allItems,
		});

		const stream = $("notes-content").querySelector(".notes-stream");
		if (stream) {
			for (const item of fresh) {
				stream.append(
					buildNoteCard(item, {
						showProjectPill: true,
						allowSoftCap: true,
					}),
				);
			}
			updateAllNotesPagination();
		} else {
			renderAllNotesView();
		}
	}

	async function loadActiveMode(forceRender = false) {
		await loadMetaCounts();
		const filterParams = sharedFilterParams();
		if (timespanPicker.isOpen()) {
			await refreshTimespanActivity();
		}

		if (ns.mode === "all") {
			const res = await fetchAllNotesRange(filterParams, ns.allLimit);
			const sig = JSON.stringify({
				mode: "all",
				counts: ns.counts,
				total: res.total,
				hasMore: res.hasMore,
				notes: res.notes,
			});
			if (!forceRender && sig === lastFetchSignature) return;
			lastFetchSignature = sig;
			allNotesPage = { filterParams, offset: res.notes.length };
			ns.allItems = res.notes;
			ns.allTotal = res.total;
			ns.allHasMore = res.hasMore;
			await refreshOpenCards(res.notes);
			updateModeButtons();
			renderAllNotesView();
			return;
		}

		if (ns.mode === "projects") {
			const res = await api("/api/notes/list", {
				scope: "all",
				...filterParams,
			});
			const sig = JSON.stringify({
				mode: "projects",
				counts: ns.counts,
				notes: res.notes,
			});
			if (!forceRender && sig === lastFetchSignature) return;
			lastFetchSignature = sig;
			ns.projectItems = res.notes;
			await refreshOpenCards(res.notes);
			updateModeButtons();
			renderProjectsView();
			return;
		}

		// Current focused view
		const res = await api("/api/notes/list", {
			...currentTargetParams(),
			...filterParams,
			includeBody: "true",
		});
		const sig = JSON.stringify({
			mode: "current",
			target: ns.currentTarget,
			counts: ns.counts,
			total: res.total,
			notes: res.notes,
		});
		if (!forceRender && sig === lastFetchSignature) return;
		lastFetchSignature = sig;
		ns.currentItems = res.notes;
		ns.currentTotal = res.total;
		await refreshOpenCards(res.notes);
		updateModeButtons();
		renderCurrentView();
	}

	/**
	 * Invalidate cached NoteDetail/Diff/hydrated body when a note receives a new
	 * revision on live refresh, and immediately re-hydrate any card that currently
	 * displays that state so expanded notes, revisions, and diffs stay intact.
	 */
	async function refreshOpenCards(items) {
		const rehydrate = [];
		for (const item of items) {
			const state = cardStates.get(noteKey(item.sessionId, item.path));
			if (!state) continue;
			const staleDetail =
				state.detail && state.detailRevisionId !== item.revisionId;
			const staleBody =
				state.hydratedText !== null &&
				state.hydratedRevisionId !== item.revisionId;
			if (staleDetail) {
				state.detail = null;
				state.diff = null;
			}
			if (staleBody) {
				state.hydratedText = null;
				state.hydratedRevisionId = "";
			}

			const needsDetail =
				state.revisionsOpen ||
				state.diffMode ||
				Boolean(state.selectedRevisionId) ||
				(ns.mode === "projects" &&
					state.expandedInProjects &&
					resolvedCardText(item, state) === undefined);
			if (needsDetail && (!state.detail || (state.diffMode && !state.diff))) {
				rehydrate.push({ item, state });
			}
		}

		if (!rehydrate.length) return;
		await Promise.allSettled(
			rehydrate.map(async ({ item, state }) => {
				try {
					await ensureNoteDetail(item, state.selectedRevisionId);
					if (state.diffMode) await ensureNoteDiff(item);
				} catch {
					// If a pinned historical revision disappeared, fall back cleanly to latest.
					state.selectedRevisionId = "";
					state.revisionsOpen = false;
					state.diffMode = false;
					state.detail = null;
					state.diff = null;
				}
			}),
		);
	}

	async function setMode(mode) {
		if (mode === ns.mode) return;
		ns.mode = mode;
		kbdFocusIndex = -1;
		syncHash();
		$("notes-scroll").scrollTop = 0;
		await loadActiveMode(true);
	}

	const timespanPicker = createTimespanPicker({
		container: $("notes-timespan-drawer"),
		onChange: ({ from, to }) => {
			ns.filters.from = from;
			ns.filters.to = to;
			syncTimespanTriggerUi();
			$("notes-filters-clear").hidden = !hasActiveFilters();
			scheduleFilterReload(75);
		},
		onClose: () => {
			syncTimespanTriggerUi();
		},
	});

	function scheduleFilterReload(delayMs = 140) {
		clearTimeout(filterTimer);
		filterTimer = setTimeout(() => {
			ns.allLimit = PAGE_SIZE;
			collapsedWhileFiltering.clear();
			syncHash();
			void run(() => loadActiveMode(true));
		}, delayMs);
	}

	function clearAllFilters() {
		clearTimeout(filterTimer);
		ns.filters.content = "";
		ns.filters.path = "";
		ns.filters.project = "";
		ns.filters.from = "";
		ns.filters.to = "";
		ns.allLimit = PAGE_SIZE;
		collapsedWhileFiltering.clear();
		timespanPicker.syncFromExternal("", "");
		syncFilterInputsFromState();
		syncHash();
		void run(() => loadActiveMode(true));
	}

	function toggleTimespanPicker(forceOpen) {
		const next =
			forceOpen !== undefined ? Boolean(forceOpen) : !timespanPicker.isOpen();
		if (next) {
			timespanPicker.syncFromExternal(ns.filters.from, ns.filters.to);
		}
		timespanPicker.setOpen(next);
		syncTimespanTriggerUi();
		if (next) {
			void run(() => refreshTimespanActivity());
		}
	}

	function stepFocus(delta) {
		const targets = [...$("notes-content").querySelectorAll(".focus-target")];
		if (!targets.length) return;
		for (const el of targets) el.classList.remove("is-kbd-focused");
		kbdFocusIndex =
			kbdFocusIndex < 0
				? delta > 0
					? 0
					: targets.length - 1
				: Math.max(0, Math.min(targets.length - 1, kbdFocusIndex + delta));
		const active = targets[kbdFocusIndex];
		if (!active) return;
		active.classList.add("is-kbd-focused");
		active.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}

	function wireEvents() {
		for (const btn of document.querySelectorAll(".mode-btn")) {
			btn.onclick = () => {
				const mode = btn.dataset.mode;
				if (mode) void run(() => setMode(mode));
			};
		}

		for (const btn of $("projects-sort-group").querySelectorAll(".mini-seg-btn")) {
			btn.onclick = () => {
				const sort = btn.dataset.sort;
				if (!sort || sort === ns.projectsSort) return;
				ns.projectsSort = sort;
				renderProjectsView();
			};
		}

		$("notes-toggle-all").onclick = () => {
			if (ns.mode === "projects") {
				const groups = buildProjectGroups(ns.projectItems);
				const allExpanded = groups.every((g) => isProjectExpanded(g.key));
				for (const g of groups) setProjectExpanded(g.key, !allExpanded);
				renderProjectsView();
			} else if (ns.mode === "current") {
				const anyExpanded = ns.currentItems.some((item) =>
					isNoteExpandedInCurrent(item),
				);
				ns.currentCompact = anyExpanded;
				resetCurrentCardOverrides();
				renderCurrentView();
			}
		};

		$("notes-show-deleted").onchange = () => {
			ns.includeDeleted = $("notes-show-deleted").checked;
			ns.allLimit = PAGE_SIZE;
			void run(() => loadActiveMode(true));
		};

		loadMoreBtn.onclick = requestNextAllNotesPage;

		const filterSpecs = [
			["notes-filter-content", "notes-filter-content-clear", "content"],
			["notes-filter-path", "notes-filter-path-clear", "path"],
			["notes-filter-project", "notes-filter-project-clear", "project"],
		];
		for (const [inputId, clearId, field] of filterSpecs) {
			const input = $(inputId);
			const clearBtn = $(clearId);
			input.oninput = () => {
				const val = input.value.trim();
				ns.filters[field] = val;
				clearBtn.hidden = !val;
				$("notes-filters-clear").hidden = !hasActiveFilters();
				scheduleFilterReload();
			};
			clearBtn.onclick = () => {
				input.value = "";
				ns.filters[field] = "";
				clearBtn.hidden = true;
				$("notes-filters-clear").hidden = !hasActiveFilters();
				input.focus();
				scheduleFilterReload();
			};
		}
		$("notes-filters-clear").onclick = () => clearAllFilters();
		$("notes-filter-time-btn").onclick = () => toggleTimespanPicker();
		$("notes-timespan-chip").onclick = () => toggleTimespanPicker(true);
		$("notes-timespan-chip-clear").onclick = () => {
			ns.filters.from = "";
			ns.filters.to = "";
			timespanPicker.syncFromExternal("", "");
			syncFilterInputsFromState();
			scheduleFilterReload(0);
		};
	}

	async function init() {
		wireEvents();
		timespanPicker.syncFromExternal(ns.filters.from, ns.filters.to);
		syncFilterInputsFromState();
		await loadActiveMode(true);
	}

	async function refresh(explicit = false) {
		if (explicit) lastFetchSignature = "";
		await loadActiveMode(explicit);
	}

	return {
		init,
		refresh,
		stepFocus,
		focusSearch: () => $("notes-filter-content").focus(),
		toggleTimespan: () => toggleTimespanPicker(),
		closeTimespan: () => {
			if (!timespanPicker.isOpen()) return false;
			toggleTimespanPicker(false);
			return true;
		},
	};
}
