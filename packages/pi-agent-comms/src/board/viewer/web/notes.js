import {
	copyWithFeedback,
	formatBytes,
	formatMinuteDate,
	node,
	renderMarkdownInto,
	splitPath,
} from "./markdown.js";
import {
	$,
	api,
	appState,
	isNarrowViewport,
	run,
	same,
	syncHash,
} from "./session.js";

/** Create the Notes workspace controller (scopes, live search, reader, revisions, diff, outline). */
export function createNotesController() {
	const ns = appState.notes;
	let searchTimer = null;
	let renderedDetailKey = "";
	let renderedDetailText = "";
	let renderedDiffKey = "";
	let currentHeadings = [];

	function updateScopeButtons() {
		for (const btn of document.querySelectorAll(".scope-btn")) {
			const scope = btn.dataset.scope;
			btn.setAttribute("aria-selected", String(ns.scope === scope));
		}
		for (const [scope, count] of Object.entries(ns.counts)) {
			const el = document.querySelector(`[data-scope-count="${scope}"]`);
			if (el) el.textContent = String(count);
		}
		const tabBadge = $("tab-notes-count");
		if (tabBadge) {
			const count = ns.counts.current || ns.counts.folder || ns.counts.all;
			tabBadge.textContent = String(count);
			tabBadge.hidden = count === 0;
		}
	}

	function renderSessionFilter() {
		const wrap = $("notes-session-wrap");
		const select = $("notes-session-filter");
		if (ns.scope === "current" || ns.sessions.length <= 1) {
			wrap.hidden = true;
			return;
		}
		wrap.hidden = false;
		const options = [
			{ id: "", label: `All sessions (${ns.sessions.length})` },
			...ns.sessions.map((s) => ({
				id: s.id,
				label: `${s.label} (${s.noteCount})`,
			})),
		];
		const sig = JSON.stringify(options);
		if (select.dataset.options !== sig) {
			select.replaceChildren(
				...options.map((opt) => {
					const el = node("option", "", opt.label);
					el.value = opt.id;
					return el;
				}),
			);
			select.dataset.options = sig;
		}
		select.value = ns.sessionId;
	}

	function buildNoteItem(item) {
		const btn = node(
			"button",
			`note-item${item.deleted ? " is-deleted" : ""}`,
		);
		btn.type = "button";
		btn.role = "option";
		btn.dataset.sessionId = item.sessionId;
		btn.dataset.path = item.path;
		const selected =
			ns.selectedSessionId === item.sessionId && ns.selectedPath === item.path;
		btn.setAttribute("aria-selected", String(selected));

		const top = node("div", "note-item-top");
		const pathWrap = node("span", "note-item-path");
		const { dir, file } = splitPath(item.path);
		if (dir) pathWrap.append(node("span", "path-dir", dir));
		pathWrap.append(node("span", "path-file", file));
		pathWrap.title = item.path;
		top.append(pathWrap);

		if (item.deleted) {
			top.append(node("span", "deleted-badge", "deleted"));
		} else if (item.revisionCount > 1) {
			top.append(node("span", "rev-badge", `v${item.revisionCount}`));
		}
		btn.append(top);

		if (item.snippets && item.snippets.length > 0) {
			for (const snippet of item.snippets) {
				btn.append(node("div", "note-item-snippet", snippet));
			}
		} else if (item.preview) {
			btn.append(node("p", "note-item-preview", item.preview));
		}

		const foot = node("div", "note-item-foot");
		foot.append(node("span", "", formatMinuteDate(item.updatedAt)));
		foot.append(node("span", "", formatBytes(item.bytes)));
		if (item.matchCount) {
			foot.append(
				node(
					"span",
					"spacer",
					`${item.matchCount} ${item.matchCount === 1 ? "hit" : "hits"}`,
				),
			);
		}
		btn.append(foot);

		btn.onclick = () => {
			void run(() => openNote(item.sessionId, item.path, "", true));
		};
		return btn;
	}

	function renderList() {
		const container = $("notes-list");
		$("notes-total").textContent =
			`${ns.items.length} ${ns.items.length === 1 ? "note" : "notes"}`;

		if (!ns.items.length) {
			const msg = ns.query
				? `No notes match "${ns.query}".`
				: ns.scope === "current"
					? "No notes saved in this session yet."
					: "No notes found in this scope.";
			const empty = node("div", "empty", msg);
			container.replaceChildren(empty);
			return;
		}

		const elements = [];
		if (ns.scope === "current") {
			for (const item of ns.items) elements.push(buildNoteItem(item));
		} else {
			// Group items by session while preserving newest-first session order.
			const groups = new Map();
			for (const item of ns.items) {
				let group = groups.get(item.sessionId);
				if (!group) {
					group = {
						sessionId: item.sessionId,
						label: item.sessionLabel,
						folderLabel: item.folderLabel,
						items: [],
					};
					groups.set(item.sessionId, group);
				}
				group.items.push(item);
			}
			for (const group of groups.values()) {
				const header = node("div", "notes-group-header");
				const title = node("span", "notes-group-title", group.label);
				title.title = group.sessionId;
				const metaText =
					ns.scope === "all" &&
					group.folderLabel &&
					!group.label.includes(group.folderLabel)
						? `${group.folderLabel} · ${group.items.length}`
						: String(group.items.length);
				header.append(title, node("span", "notes-group-meta", metaText));
				elements.push(header);
				for (const item of group.items) elements.push(buildNoteItem(item));
			}
		}
		container.replaceChildren(...elements);
	}

	function renderEmptyReader() {
		$("notes-article").hidden = true;
		$("note-outline").hidden = true;
		const empty = $("notes-empty");
		empty.hidden = false;

		const heading = node(
			"h3",
			"",
			ns.scope === "current"
				? "No notes in the current session yet"
				: "Select a note to read",
		);
		const desc = node(
			"p",
			"",
			ns.scope === "current"
				? "Notes saved on this branch will appear here automatically."
				: "Pick a note from the list on the left, or press / to filter across sessions.",
		);
		const actions = node("div", "empty-actions");
		if (ns.scope === "current" && ns.counts.folder > 0) {
			const folderBtn = node(
				"button",
				"tool-btn accent-btn",
				`Browse this folder (${ns.counts.folder})`,
			);
			folderBtn.type = "button";
			folderBtn.onclick = () => void run(() => setScope("folder"));
			actions.append(folderBtn);
		}
		if (ns.scope !== "all" && ns.counts.all > ns.counts[ns.scope]) {
			const allBtn = node(
				"button",
				"tool-btn",
				`Browse all sessions (${ns.counts.all})`,
			);
			allBtn.type = "button";
			allBtn.onclick = () => void run(() => setScope("all"));
			actions.append(allBtn);
		}
		empty.replaceChildren(
			heading,
			desc,
			...(actions.childElementCount ? [actions] : []),
		);
	}

	function isOutlineVisible(wide) {
		if (ns.rawMode || ns.diffMode || currentHeadings.length < 2) return false;
		if (ns.outlineOpen !== null) return ns.outlineOpen;
		return wide && currentHeadings.length >= 3;
	}

	function renderOutline() {
		const outlineEl = $("note-outline");
		const toggleBtn = $("note-toggle-outline");
		const hasOutline =
			!ns.rawMode && !ns.diffMode && currentHeadings.length >= 2;
		const wide = matchMedia("(min-width: 1360px)").matches;
		const show = isOutlineVisible(wide);
		toggleBtn.hidden = !hasOutline;
		toggleBtn.setAttribute("aria-pressed", String(show));

		if (!hasOutline) {
			outlineEl.hidden = true;
			outlineEl.classList.remove("force-open");
			return;
		}
		outlineEl.hidden = !show;
		outlineEl.classList.toggle("force-open", !wide && show);
		if (!show) return;

		const list = $("note-outline-list");
		list.replaceChildren(
			...currentHeadings.map((h) => {
				const btn = node("button", `outline-link level-${h.level}`, h.text);
				btn.type = "button";
				btn.title = h.text;
				btn.onclick = () => {
					h.element.scrollIntoView({ behavior: "smooth", block: "start" });
					if (!wide) {
						ns.outlineOpen = false;
						renderOutline();
					}
				};
				return btn;
			}),
		);
	}

	function renderDiffView() {
		const diffEl = $("note-diff");
		const diff = ns.diff;
		if (!ns.diffMode || !diff) {
			diffEl.hidden = true;
			return;
		}
		diffEl.hidden = false;
		const key = `${diff.sessionId}\0${diff.path}\0${diff.fromRevisionId ?? ""}\0${diff.toRevisionId}\0${diff.additions}\0${diff.deletions}`;
		if (renderedDiffKey === key) return;
		renderedDiffKey = key;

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

		const parts = [summary];
		if (!diff.hunks.length) {
			parts.push(node("div", "empty", "No line differences between these revisions."));
		} else {
			for (const hunk of diff.hunks) {
				parts.push(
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
				parts.push(table);
			}
		}
		diffEl.replaceChildren(...parts);
	}

	function renderRevisionsDrawer(detail) {
		const drawer = $("note-revisions");
		const toggleBtn = $("note-toggle-revs");
		const total = detail.revisions.length;
		toggleBtn.textContent = `v${detail.version}/${total}`;
		toggleBtn.setAttribute("aria-expanded", String(ns.revisionsOpen));

		const activeRev = detail.revisions.find((r) => r.isCurrent);
		const viewingOlder = Boolean(activeRev && activeRev.id !== detail.revisionId);
		const olderBanner = $("note-older-banner");
		olderBanner.hidden = !viewingOlder;
		if (viewingOlder) {
			$("note-older-text").textContent =
				`Viewing older revision v${detail.version} of v${total} (${formatMinuteDate(detail.updatedAt)}).`;
		}

		drawer.hidden = !ns.revisionsOpen;
		if (!ns.revisionsOpen) return;

		$("note-revisions-summary").textContent =
			`${total} ${total === 1 ? "revision" : "revisions"}`;
		$("note-revisions-list").replaceChildren(
			...detail.revisions.map((rev) => {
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
					void run(() =>
						openNote(
							detail.sessionId,
							detail.path,
							rev.isCurrent ? "" : rev.id,
							false,
						),
					);
				};
				return btn;
			}),
		);
	}

	function renderDetail() {
		const detail = ns.detail;
		if (!detail) {
			renderEmptyReader();
			return;
		}
		$("notes-empty").hidden = true;
		$("notes-article").hidden = false;
		$("notes-mobile-title").textContent = detail.path;

		// Header path & metadata.
		const pathEl = $("note-path");
		const { dir, file } = splitPath(detail.path);
		pathEl.replaceChildren(
			...(dir ? [node("span", "path-dir", dir)] : []),
			node("span", "path-file", file),
		);

		const metaParts = [
			detail.sessionLabel,
			...(detail.folderLabel && !detail.sessionLabel.includes(detail.folderLabel)
				? [detail.folderLabel]
				: []),
			`Updated ${formatMinuteDate(detail.updatedAt)}`,
			formatBytes(detail.bytes),
			detail.mode === "delete" ? "Deleted revision" : `v${detail.version}`,
		];
		const metaEl = $("note-meta");
		const metaNodes = [];
		metaParts.forEach((part, idx) => {
			if (idx > 0) metaNodes.push(node("span", "meta-sep", "·"));
			metaNodes.push(node("span", "", part));
		});
		metaEl.replaceChildren(...metaNodes);

		$("note-toggle-raw").setAttribute("aria-pressed", String(ns.rawMode));
		$("note-toggle-diff").setAttribute("aria-pressed", String(ns.diffMode));
		renderRevisionsDrawer(detail);

		// Render body non-destructively so live polling never resets scroll/selection.
		const detailKey = `${detail.sessionId}\0${detail.path}\0${detail.revisionId}`;
		const proseEl = $("note-prose");
		const rawEl = $("note-raw");

		if (ns.diffMode) {
			proseEl.hidden = true;
			rawEl.hidden = true;
			renderDiffView();
		} else if (ns.rawMode) {
			$("note-diff").hidden = true;
			proseEl.hidden = true;
			rawEl.hidden = false;
			if (rawEl.textContent !== detail.text) rawEl.textContent = detail.text;
		} else {
			$("note-diff").hidden = true;
			rawEl.hidden = true;
			proseEl.hidden = false;
			if (
				renderedDetailKey !== detailKey ||
				renderedDetailText !== detail.text
			) {
				const rendered = renderMarkdownInto(proseEl, detail.text);
				currentHeadings = rendered.headings;
				renderedDetailKey = detailKey;
				renderedDetailText = detail.text;
			}
		}
		renderOutline();
	}

	async function loadDiffForCurrent() {
		if (!ns.detail) return;
		ns.diff = await api("/api/notes/diff", {
			sessionId: ns.detail.sessionId,
			path: ns.detail.path,
			to: ns.detail.revisionId,
		});
		renderedDiffKey = "";
	}

	async function openNote(
		sessionId,
		path,
		revisionId = "",
		fromUserClick = false,
	) {
		const prevKey = `${ns.selectedSessionId}\0${ns.selectedPath}\0${ns.selectedRevisionId}`;
		const detail = await api("/api/notes/read", {
			sessionId,
			path,
			revisionId,
		});
		ns.selectedSessionId = detail.sessionId;
		ns.selectedPath = detail.path;
		ns.selectedRevisionId = revisionId ? detail.revisionId : "";
		ns.detail = detail;
		ns.diff = null;
		if (ns.diffMode) await loadDiffForCurrent();

		// Update active highlight in list without rebuilding DOM.
		for (const el of $("notes-list").querySelectorAll(".note-item")) {
			el.setAttribute(
				"aria-selected",
				String(
					el.dataset.sessionId === detail.sessionId &&
						el.dataset.path === detail.path,
				),
			);
		}
		renderDetail();
		syncHash();

		const nextKey = `${ns.selectedSessionId}\0${ns.selectedPath}\0${ns.selectedRevisionId}`;
		if (prevKey !== nextKey) $("notes-scroll").scrollTop = 0;

		if (fromUserClick && isNarrowViewport()) {
			document.body.classList.add("notes-detail-open");
			$("notes-back").focus();
		}
	}

	async function loadNotesList(options = {}) {
		const { autoSelect = true, explicitHashTarget = false } = options;
		const [sessionsRes, listRes] = await Promise.all([
			api("/api/notes/sessions", { scope: ns.scope }),
			api("/api/notes/list", {
				scope: ns.scope,
				sessionId: ns.sessionId,
				q: ns.query,
				includeDeleted: ns.includeDeleted ? "true" : "",
			}),
		]);
		ns.sessions = sessionsRes.sessions;
		ns.counts = listRes.counts;
		ns.items = listRes.notes;
		updateScopeButtons();
		renderSessionFilter();
		renderList();

		if (!ns.items.length) {
			ns.detail = null;
			ns.diff = null;
			ns.selectedSessionId = "";
			ns.selectedPath = "";
			ns.selectedRevisionId = "";
			renderedDetailKey = "";
			renderEmptyReader();
			return;
		}

		// Preserve currently selected note if it is still visible; otherwise select first on desktop.
		const stillVisible = ns.items.find(
			(item) =>
				item.sessionId === ns.selectedSessionId &&
				item.path === ns.selectedPath,
		);
		if (stillVisible) {
			await openNote(
				stillVisible.sessionId,
				stillVisible.path,
				ns.selectedRevisionId,
				explicitHashTarget,
			);
		} else if (autoSelect) {
			const first = ns.items[0];
			// On narrow viewports, load data for desktop readiness without taking over the list!
			await openNote(first.sessionId, first.path, "", false);
		}
	}

	async function setScope(scope) {
		ns.scope = scope;
		ns.sessionId = "";
		document.body.classList.remove("notes-detail-open");
		syncHash();
		await loadNotesList({ autoSelect: true });
	}

	async function refresh(explicit = false) {
		const [sessionsRes, listRes] = await Promise.all([
			api("/api/notes/sessions", { scope: ns.scope }),
			api("/api/notes/list", {
				scope: ns.scope,
				sessionId: ns.sessionId,
				q: ns.query,
				includeDeleted: ns.includeDeleted ? "true" : "",
			}),
		]);
		const listChanged =
			explicit ||
			!same(sessionsRes.sessions, ns.sessions) ||
			!same(listRes.counts, ns.counts) ||
			!same(listRes.notes, ns.items);
		if (listChanged) {
			ns.sessions = sessionsRes.sessions;
			ns.counts = listRes.counts;
			ns.items = listRes.notes;
			updateScopeButtons();
			renderSessionFilter();
			renderList();
		}
		if (ns.selectedSessionId && ns.selectedPath) {
			const stillListed = ns.items.some(
				(item) =>
					item.sessionId === ns.selectedSessionId &&
					item.path === ns.selectedPath,
			);
			// If the note was deleted on the branch (and Show deleted is off), move off it.
			if (!stillListed && !ns.includeDeleted && !ns.query) {
				if (ns.items[0]) {
					await openNote(ns.items[0].sessionId, ns.items[0].path, "", false);
				} else {
					ns.detail = null;
					ns.selectedSessionId = "";
					ns.selectedPath = "";
					ns.selectedRevisionId = "";
					renderedDetailKey = "";
					renderedDetailText = "";
					renderEmptyReader();
					syncHash();
				}
				return;
			}
			try {
				const fresh = await api("/api/notes/read", {
					sessionId: ns.selectedSessionId,
					path: ns.selectedPath,
					revisionId: ns.selectedRevisionId,
				});
				if (explicit || !same(fresh, ns.detail)) {
					ns.detail = fresh;
					if (ns.diffMode) await loadDiffForCurrent();
					renderDetail();
				}
			} catch {
				// Note may have been deleted on the branch; fall back cleanly.
				if (ns.items[0]) {
					await openNote(ns.items[0].sessionId, ns.items[0].path, "", false);
				} else {
					ns.detail = null;
					renderEmptyReader();
				}
			}
		} else if (ns.items[0] && !isNarrowViewport()) {
			await openNote(ns.items[0].sessionId, ns.items[0].path, "", false);
		}
	}

	function stepSelection(delta) {
		if (!ns.items.length) return;
		const idx = ns.items.findIndex(
			(item) =>
				item.sessionId === ns.selectedSessionId &&
				item.path === ns.selectedPath,
		);
		const nextIdx =
			idx < 0
				? 0
				: Math.max(0, Math.min(ns.items.length - 1, idx + delta));
		const target = ns.items[nextIdx];
		if (!target) return;
		void run(() => openNote(target.sessionId, target.path, "", false));
		const activeEl = [...$("notes-list").querySelectorAll(".note-item")].find(
			(el) =>
				el.dataset.sessionId === target.sessionId &&
				el.dataset.path === target.path,
		);
		activeEl?.scrollIntoView({ block: "nearest" });
	}

	function toggleRaw() {
		ns.rawMode = !ns.rawMode;
		if (ns.rawMode) ns.diffMode = false;
		renderDetail();
	}

	function toggleDiff() {
		void run(async () => {
			ns.diffMode = !ns.diffMode;
			if (ns.diffMode) {
				ns.rawMode = false;
				await loadDiffForCurrent();
			}
			renderDetail();
		});
	}

	function toggleRevisions() {
		ns.revisionsOpen = !ns.revisionsOpen;
		renderDetail();
	}

	function wireEvents() {
		for (const btn of document.querySelectorAll(".scope-btn")) {
			btn.onclick = () => {
				const scope = btn.dataset.scope;
				if (scope && scope !== ns.scope) void run(() => setScope(scope));
			};
		}

		const searchInput = $("notes-search");
		const clearBtn = $("notes-search-clear");
		searchInput.oninput = () => {
			const val = searchInput.value.trim();
			clearBtn.hidden = !val;
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => {
				ns.query = val;
				void run(() => loadNotesList({ autoSelect: !isNarrowViewport() }));
			}, 120);
		};
		clearBtn.onclick = () => {
			searchInput.value = "";
			clearBtn.hidden = true;
			ns.query = "";
			searchInput.focus();
			void run(() => loadNotesList({ autoSelect: !isNarrowViewport() }));
		};

		$("notes-session-filter").onchange = () => {
			ns.sessionId = $("notes-session-filter").value;
			void run(() => loadNotesList({ autoSelect: !isNarrowViewport() }));
		};
		$("notes-show-deleted").onchange = () => {
			ns.includeDeleted = $("notes-show-deleted").checked;
			void run(() => loadNotesList({ autoSelect: !isNarrowViewport() }));
		};

		$("notes-back").onclick = () => {
			document.body.classList.remove("notes-detail-open");
		};
		$("note-copy-md").onclick = () => {
			if (ns.detail) {
				void copyWithFeedback(ns.detail.text, $("note-copy-md"), "Copy MD");
			}
		};
		$("note-copy-path").onclick = () => {
			if (ns.detail) {
				void copyWithFeedback(
					ns.detail.canonicalPath,
					$("note-copy-path"),
					"Path",
				);
			}
		};
		$("note-toggle-raw").onclick = toggleRaw;
		$("note-toggle-diff").onclick = toggleDiff;
		$("note-toggle-revs").onclick = toggleRevisions;
		$("note-toggle-outline").onclick = () => {
			const wide = matchMedia("(min-width: 1360px)").matches;
			ns.outlineOpen = !isOutlineVisible(wide);
			renderOutline();
		};
		$("note-latest-btn").onclick = () => {
			if (!ns.detail) return;
			void run(() => openNote(ns.detail.sessionId, ns.detail.path, "", false));
		};
	}

	async function init(hasExplicitHashNote) {
		wireEvents();
		const requestedSessionId = ns.selectedSessionId;
		const requestedPath = ns.selectedPath;
		const requestedRevisionId = ns.selectedRevisionId;
		// If URL deep-links to a note in another session, widen scope so it appears in the list.
		if (
			hasExplicitHashNote &&
			requestedSessionId &&
			appState.meta &&
			requestedSessionId !== appState.meta.context.sessionId &&
			ns.scope === "current"
		) {
			ns.scope = "all";
		}
		await loadNotesList({
			autoSelect: !hasExplicitHashNote,
			explicitHashTarget: hasExplicitHashNote,
		});
		// If an explicit deep-link target wasn't in the active list (e.g. a deleted note), open it directly.
		if (
			hasExplicitHashNote &&
			requestedSessionId &&
			requestedPath &&
			(ns.selectedSessionId !== requestedSessionId ||
				ns.selectedPath !== requestedPath)
		) {
			await openNote(
				requestedSessionId,
				requestedPath,
				requestedRevisionId,
				true,
			);
		}
	}

	return {
		init,
		refresh,
		stepSelection,
		toggleRaw,
		toggleDiff,
		toggleRevisions,
		focusSearch: () => $("notes-search").focus(),
	};
}
