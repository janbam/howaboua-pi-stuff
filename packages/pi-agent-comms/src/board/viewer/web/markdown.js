import { marked } from "/vendor/marked.js";
import DOMPurify from "/vendor/purify.js";
import { displayLabel } from "./session.js";

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;

export function node(tag, className, text) {
	const element = document.createElement(tag);
	if (className) element.className = className;
	if (text !== undefined) element.textContent = text;
	return element;
}

/** Format an ISO timestamp at minute precision for human display. */
export function formatMinuteDate(value) {
	if (!value) return "";
	const parsed = new Date(value);
	return Number.isNaN(parsed.getTime())
		? value
		: parsed.toLocaleString(undefined, {
				month: "short",
				day: "numeric",
				hour: "2-digit",
				minute: "2-digit",
			});
}

export function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function splitPath(path) {
	const idx = path.lastIndexOf("/");
	if (idx < 0) return { dir: "", file: path };
	return { dir: path.slice(0, idx + 1), file: path.slice(idx + 1) };
}

export function authorSpan(raw) {
	const span = node("span", "author", displayLabel(raw));
	span.title = raw;
	return span;
}

export function statusBadge(status) {
	const labels = {
		open: "Open",
		completed: "Completed",
		abandoned: "Abandoned",
	};
	return node(
		"span",
		`thread-status status-${status}`,
		labels[status] ?? status,
	);
}

/** Copy plain text to the clipboard and briefly confirm on the triggering button. */
export async function copyWithFeedback(text, button, defaultLabel) {
	try {
		await navigator.clipboard.writeText(text);
		button.textContent = "Copied";
	} catch {
		button.textContent = "Copy failed";
	}
	setTimeout(() => {
		if (button.isConnected) button.textContent = defaultLabel;
	}, 1400);
}

/**
 * Render sanitized Markdown into `container`, enhance `<pre>` blocks with
 * language headers + copy buttons, enforce safe external links and data-URI-only
 * images, and return discovered headings for the outline sidebar.
 */
export function renderMarkdownInto(container, markdownText) {
	const dirty = marked.parse(markdownText ?? "", { async: false });
	container.innerHTML = DOMPurify.sanitize(dirty, {
		ALLOWED_TAGS: [
			"p",
			"br",
			"hr",
			"strong",
			"em",
			"del",
			"blockquote",
			"pre",
			"code",
			"ul",
			"ol",
			"li",
			"h1",
			"h2",
			"h3",
			"h4",
			"h5",
			"h6",
			"a",
			"table",
			"thead",
			"tbody",
			"tr",
			"th",
			"td",
			"img",
			"input",
		],
		ALLOWED_ATTR: [
			"href",
			"title",
			"start",
			"colspan",
			"rowspan",
			"class",
			"src",
			"alt",
			"type",
			"checked",
			"disabled",
		],
		ALLOW_DATA_ATTR: false,
	});

	// Harden links so capability #view=<token> never leaks via relative navigation.
	for (const link of container.querySelectorAll("a")) {
		const href = link.getAttribute("href");
		if (!href || !/^(https?:|mailto:)/i.test(href)) {
			link.removeAttribute("href");
		} else {
			link.rel = "noopener noreferrer";
			link.target = "_blank";
		}
	}

	// Allow only safe inline base64 data-URI images; strip anything else.
	for (const img of container.querySelectorAll("img")) {
		const src = img.getAttribute("src") ?? "";
		if (!SAFE_DATA_IMAGE.test(src)) img.remove();
	}

	// Keep GFM task checkboxes strictly read-only.
	for (const input of container.querySelectorAll("input")) {
		if (input.getAttribute("type") !== "checkbox") {
			input.remove();
		} else {
			input.disabled = true;
		}
	}

	// Wrap every code block with a language label and Copy button.
	for (const pre of [...container.querySelectorAll("pre")]) {
		const code = pre.querySelector("code");
		const langClass = [...(code?.classList ?? [])].find((cls) =>
			cls.startsWith("language-"),
		);
		const lang = langClass ? langClass.slice(9) : "code";
		const rawCode = code?.textContent ?? pre.textContent ?? "";

		const wrapper = node("div", "code-block");
		const head = node("div", "code-block-head");
		head.append(node("span", "code-lang", lang));
		const copyBtn = node("button", "code-copy", "Copy");
		copyBtn.type = "button";
		copyBtn.onclick = () => void copyWithFeedback(rawCode, copyBtn, "Copy");
		head.append(copyBtn);

		pre.replaceWith(wrapper);
		wrapper.append(head, pre);
	}

	// Collect headings (h1-h4) for the sticky outline sidebar.
	const headings = [];
	for (const heading of container.querySelectorAll("h1, h2, h3, h4")) {
		const text = (heading.textContent ?? "").trim();
		if (!text) continue;
		const level = Number(heading.tagName.slice(1));
		headings.push({ level, text, element: heading });
	}
	return { headings };
}
