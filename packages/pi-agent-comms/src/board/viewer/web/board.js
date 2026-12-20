import {
	authorSpan,
	formatMinuteDate,
	node,
	renderMarkdownInto,
	statusBadge,
} from "./markdown.js";
import {
	$,
	api,
	appState,
	buildHashUrl,
	displayLabel,
	initialHash,
	isNarrowViewport,
	run,
	same,
	setBoardChanged,
	syncHash,
} from "./session.js";

/** Split raw thread preview into a crisp 1-line title lead and 2-line body excerpt. */
function splitPreview(raw) {
	const lines = (raw ?? "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (!lines.length) return { title: "(empty post)", excerpt: "" };
	const cleanTitle = lines[0]
		.replace(/^[#>*\-+`\s]+/, "")
		.replace(/[*_`]+/g, "")
		.trim();
	const rest = lines
		.slice(1)
		.join(" ")
		.replace(/[#>*`]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return { title: cleanTitle || lines[0], excerpt: rest };
}

function renderPostCard(post, summary = false) {
	const article = node("article", "post");
	const header = node("header", "post-header");
	const time = node("time", "", formatMinuteDate(post.createdAt));
	time.dateTime = post.createdAt;
	header.append(
		summary ? node("strong", "", "Summary") : authorSpan(post.author),
		time,
	);
	const body = node("div", "prose");
	renderMarkdownInto(body, post.text);
	article.append(header, body);
	return article;
}

/** Create the upgraded Board workspace controller. */
export function createBoardController() {
	const bs = appState.board;
	let searchTimer = null;

	function threadParams() {
		return {
			boardId: bs.board,
			channel: bs.channel,
			author: bs.author,
			q: bs.query,
			full: bs.searchFull ? "true" : "",
		};
	}

	function updateBoardBadge() {
		const badge = $("tab-board-count");
		if (!badge || !bs.detail) return;
		const posts = bs.detail.board.posts;
		badge.textContent = String(posts);
		badge.hidden = posts === 0;
	}

	function renderBoardMeta() {
		const detail = bs.detail;
		if (!detail) return;
		updateBoardBadge();

		// Show folder basename + activity stats, never repeating "Current session" twice.
		const folder = appState.meta?.folderLabel ?? "";
		const postLabel = detail.board.posts === 1 ? "post" : "posts";
		const stats = `${detail.board.channels} ch · ${detail.board.posts} ${postLabel}`;
		$("session").textContent = folder ? `${folder} · ${stats}` : stats;
		$("session").title = appState.meta?.context.folder ?? "";

		const channels = [
			{ name: "", label: "All activity" },
			...detail.channels.map((ch) => ({
				name: ch.name,
				label: ch.name,
				posts: ch.posts,
			})),
		];
		$("channels").replaceChildren(
			...channels.map((channel) => {
				const button = node("button", "", channel.label);
				button.type = "button";
				button.dataset.channel = channel.name;
				button.setAttribute(
					"aria-current",
					String(bs.channel === channel.name),
				);
				if (channel.posts !== undefined) {
					button.append(node("small", "", String(channel.posts)));
				}
				button.onclick = () => {
					void run(async () => {
						bs.channel = channel.name;
						await loadList(false);
						renderBoardMeta();
					});
				};
				return button;
			}),
		);

		// Populate Agent dropdown with human labels without clobbering focused control.
		const options = [
			{ name: "", label: "All agents" },
			...detail.agents.map((agent) => ({
				name: agent.name,
				label: displayLabel(agent.name),
			})),
		];
		const sig = JSON.stringify(options);
		if ($("author").dataset.options !== sig) {
			$("author").replaceChildren(
				...options.map((opt) => {
					const el = node("option", "", opt.label);
					el.value = opt.name;
					el.title = opt.name;
					return el;
				}),
			);
			$("author").dataset.options = sig;
		}
		$("author").value = bs.author;

		const watching = detail.subscriptions.filter((sub) => sub.enabled);
		$("subscriptions").replaceChildren(
			...watching.map((sub) => {
				const line = node("p");
				line.append(
					authorSpan(sub.agent),
					document.createTextNode(` watches ${sub.target}`),
				);
				return line;
			}),
		);
		$("watching").hidden = !watching.length;
	}

	function renderThreads() {
		$("list-title").textContent = bs.channel || "All activity";
		const listEl = $("threads");
		if (!bs.page || !bs.page.threads.length) {
			listEl.replaceChildren(
				node(
					"p",
					"empty",
					bs.query || bs.author ? "No matching threads." : "No posts yet.",
				),
			);
			$("more-threads").hidden = true;
			return;
		}

		listEl.replaceChildren(
			...bs.page.threads.map((thread) => {
				const link = node("a", "thread");
				link.href = buildHashUrl({ tab: "board", thread: thread.id });
				link.dataset.thread = thread.id;
				link.setAttribute("aria-current", String(thread.id === bs.thread));

				const meta = node("div", "thread-meta");
				meta.append(
					authorSpan(thread.author),
					node("span", "", formatMinuteDate(thread.lastActivity)),
				);

				const { title, excerpt } = splitPreview(thread.preview);
				const foot = node("div", "thread-foot");
				foot.append(
					statusBadge(thread.status),
					node("span", "", thread.channel),
					node(
						"span",
						"",
						`${thread.replies} ${thread.replies === 1 ? "reply" : "replies"}`,
					),
				);
				if (thread.summarized) foot.append(node("span", "", "Summary"));

				link.append(
					meta,
					node("p", "thread-title", title),
					...(excerpt ? [node("p", "thread-excerpt", excerpt)] : []),
					foot,
				);
				link.onclick = (event) => {
					if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
						return;
					event.preventDefault();
					void run(() => openThread(thread.id, false, true));
				};
				return link;
			}),
		);
		$("more-threads").hidden = !bs.page.nextCursor;
	}

	function renderConversation() {
		const conv = bs.conversation;
		const headEl = $("board-conv-head");
		if (!conv) {
			headEl.hidden = true;
			$("posts").replaceChildren(
				node("div", "empty", "Select a thread to read the conversation."),
			);
			$("more-replies").hidden = true;
			return;
		}
		headEl.hidden = false;
		const summary = conv.summary;
		const channelName =
			conv.root?.channel ??
			bs.page?.threads.find((t) => t.id === bs.thread)?.channel ??
			"";
		$("thread-status").replaceChildren(statusBadge(conv.status));
		$("thread-channel").textContent = channelName ? `#${channelName}` : "";
		$("board-mobile-title").textContent = channelName
			? `#${channelName}`
			: "Conversation";
		$("discussion-mode").hidden = !summary;
		$("full-discussion").checked = bs.full;

		const snapshot = $("summary-snapshot");
		snapshot.hidden = !summary;
		snapshot.textContent = summary
			? `Summary saved ${formatMinuteDate(summary.createdAt)} · ${summary.provider}/${summary.model} · ${summary.reasoning}`
			: "";
		if (summary?.hasNewerPosts) {
			snapshot.prepend(node("strong", "", "New replies after this summary. "));
		}

		$("posts").replaceChildren(
			...(conv.root
				? [renderPostCard(conv.root, false)]
				: summary
					? [renderPostCard(summary, true)]
					: []),
			...conv.replies.map((post) => renderPostCard(post, false)),
		);
		$("more-replies").hidden = !conv.nextCursor;
	}

	function clearConversation() {
		bs.thread = "";
		bs.conversation = null;
		bs.firstConversation = null;
		bs.replyPages = 1;
		document.body.classList.remove("board-detail-open");
		renderConversation();
		syncHash();
	}

	async function openThread(id, full = false, fromUserClick = false) {
		const conversation = await api("/api/thread", {
			boardId: bs.board,
			id,
			full: full ? "true" : "",
		});
		const changedThread = bs.thread !== id || bs.full !== full;
		bs.full = full;
		bs.thread = id;
		bs.conversation = conversation;
		bs.firstConversation = conversation;
		bs.replyPages = 1;
		renderConversation();
		for (const link of $("threads").querySelectorAll("a")) {
			link.setAttribute("aria-current", String(link.dataset.thread === id));
		}
		syncHash();
		if (changedThread) $("board-conv-scroll").scrollTop = 0;

		if (fromUserClick && isNarrowViewport()) {
			document.body.classList.add("board-detail-open");
			$("back").focus();
		}
	}

	async function loadList(openFirstOnNarrow = false) {
		const page = await api("/api/threads", threadParams());
		bs.page = page;
		bs.firstPage = page;
		bs.threadPages = 1;
		clearConversation();
		renderThreads();
		$("threads").scrollTop = 0;
		setBoardChanged(false);
		// Auto-select first thread on desktop; never trap narrow viewports in detail view.
		if (page.threads[0] && (!isNarrowViewport() || openFirstOnNarrow)) {
			await openThread(page.threads[0].id, false, openFirstOnNarrow);
		}
	}

	async function loadBoard(id) {
		const detail = await api("/api/board", { boardId: id });
		bs.board = id;
		bs.detail = detail;
		bs.channel = "";
		bs.author = "";
		renderBoardMeta();
		await loadList(false);
	}

	async function refresh(explicit = false) {
		if (!bs.initialized || !bs.board) return;
		const params = threadParams();
		const [detail, page, conversation] = await Promise.all([
			api("/api/board", { boardId: bs.board }),
			api("/api/threads", params),
			bs.thread
				? api("/api/thread", {
						boardId: bs.board,
						id: bs.thread,
						full: bs.full ? "true" : "",
					})
				: Promise.resolve(null),
		]);
		if (!explicit && (bs.threadPages > 1 || bs.replyPages > 1)) {
			if (
				!same(detail, bs.detail) ||
				!same(page, bs.firstPage) ||
				!same(conversation, bs.firstConversation)
			) {
				setBoardChanged(true);
			}
			return;
		}
		if (explicit || !same(detail, bs.detail)) {
			bs.detail = detail;
			renderBoardMeta();
		}
		if (explicit || !same(page, bs.page)) {
			bs.page = page;
			renderThreads();
		}
		if (conversation && (explicit || !same(conversation, bs.conversation))) {
			bs.conversation = conversation;
			renderConversation();
		}
		bs.threadPages = 1;
		bs.replyPages = 1;
		bs.firstPage = page;
		bs.firstConversation = conversation;
		setBoardChanged(false);
	}

	async function moreThreads() {
		if (!bs.page?.nextCursor) return;
		const page = await api("/api/threads", {
			...threadParams(),
			cursor: bs.page.nextCursor,
		});
		if (bs.threadPages === 1) bs.firstPage = bs.page;
		bs.page = {
			threads: [
				...bs.page.threads,
				...page.threads.filter(
					(t) => !bs.page.threads.some((old) => old.id === t.id),
				),
			],
			nextCursor: page.nextCursor,
		};
		bs.threadPages++;
		renderThreads();
	}

	async function moreReplies() {
		if (!bs.conversation?.nextCursor) return;
		const page = await api("/api/thread", {
			boardId: bs.board,
			id: bs.thread,
			full: bs.full ? "true" : "",
			cursor: bs.conversation.nextCursor,
		});
		if (bs.replyPages === 1) bs.firstConversation = bs.conversation;
		const replies = page.replies.filter(
			(post) => !bs.conversation.replies.some((old) => old.id === post.id),
		);
		bs.conversation = {
			...bs.conversation,
			replies: [...bs.conversation.replies, ...replies],
			nextCursor: page.nextCursor,
		};
		bs.replyPages++;
		$("posts").append(...replies.map((post) => renderPostCard(post, false)));
		$("more-replies").hidden = !page.nextCursor;
	}

	function stepSelection(delta) {
		const threads = bs.page?.threads ?? [];
		if (!threads.length) return;
		const idx = threads.findIndex((t) => t.id === bs.thread);
		const nextIdx =
			idx < 0 ? 0 : Math.max(0, Math.min(threads.length - 1, idx + delta));
		const target = threads[nextIdx];
		if (!target) return;
		void run(() => openThread(target.id, false, false));
		const el = [...$("threads").querySelectorAll("a")].find(
			(link) => link.dataset.thread === target.id,
		);
		el?.scrollIntoView({ block: "nearest" });
	}

	function wireEvents() {
		$("boards").onchange = () => void run(() => loadBoard($("boards").value));
		$("author").onchange = () =>
			void run(async () => {
				bs.author = $("author").value;
				await loadList(false);
			});

		const searchInput = $("search");
		const clearBtn = $("board-search-clear");
		$("search-form").onsubmit = (event) => {
			event.preventDefault();
			clearTimeout(searchTimer);
			bs.query = searchInput.value.trim();
			bs.searchFull = $("search-full").checked;
			void run(() => loadList(false));
		};
		searchInput.oninput = () => {
			const val = searchInput.value.trim();
			clearBtn.hidden = !val;
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => {
				bs.query = val;
				void run(() => loadList(false));
			}, 160);
		};
		clearBtn.onclick = () => {
			searchInput.value = "";
			clearBtn.hidden = true;
			bs.query = "";
			searchInput.focus();
			void run(() => loadList(false));
		};
		$("search-full").onchange = () =>
			void run(async () => {
				bs.searchFull = $("search-full").checked;
				await loadList(false);
			});
		$("full-discussion").onchange = () =>
			void run(() => openThread(bs.thread, $("full-discussion").checked, false));
		$("back").onclick = () => {
			document.body.classList.remove("board-detail-open");
			const selected = [...$("threads").querySelectorAll("a")].find(
				(link) => link.dataset.thread === bs.thread,
			);
			(selected || $("search")).focus();
		};
		$("more-threads").onclick = () => void run(moreThreads);
		$("more-replies").onclick = () => void run(moreReplies);
	}

	async function init() {
		if (bs.initialized) return;
		wireEvents();
		const index = await api("/api/boards");
		bs.index = index;
		$("boards").replaceChildren(
			...index.boards.map((board) => {
				const isCurrent = board.id === index.context.boardId;
				const humanName = isCurrent
					? index.context.sessionName || "Current session"
					: displayLabel(board.rootSessionId) ||
						(board.createdAt ? formatMinuteDate(board.createdAt) : "Saved board");
				const suffix =
					!isCurrent && board.posts > 0 ? ` (${board.posts})` : "";
				const option = node("option", "", `${humanName}${suffix}`);
				option.value = board.id;
				option.title = `${board.id} · root ${board.rootSessionId}`;
				return option;
			}),
		);
		const requestedBoard = initialHash.get("board");
		const boardId = index.boards.some((item) => item.id === requestedBoard)
			? requestedBoard
			: index.context.boardId;
		$("boards").value = boardId;
		bs.initialized = true;
		await loadBoard(boardId);
		const requestedThread = initialHash.get("thread");
		if (requestedThread) {
			await openThread(requestedThread, false, true);
		}
	}

	return {
		init,
		refresh,
		stepSelection,
		focusSearch: () => $("search").focus(),
	};
}
