(() => {
  if (window.__commentAiLoaded) return;
  window.__commentAiLoaded = true;

  const host = location.hostname;
  const PLATFORM =
    host.includes("linkedin") ? "linkedin"
    : host === "x.com" || host.includes("twitter") ? "x"
    : host.includes("facebook") ? "facebook"
    : host.includes("instagram") ? "instagram"
    : host.includes("reddit") ? "reddit"
    : host.includes("youtube") ? "youtube"
    : "other";

  // Closest "post" container for each site. Falls back to walking up the DOM.
  const POST_SELECTORS = {
    linkedin: ".feed-shared-update-v2, .fie-impression-container, article, [data-urn]",
    x: "article[data-testid='tweet']",
    facebook: "[role='article']",
    instagram: "article",
    reddit: "shreddit-post, shreddit-comment, [data-testid='post-container']",
    youtube: "ytd-comment-thread-renderer, ytd-watch-metadata",
    other: "article, [itemprop='articleBody'], .post, .entry-content, main",
  };

  // Never run on email, chat or document editors: this extension is for comments only.
  const BLOCKED_HOSTS = [
    /(^|\.)mail\.google\.com$/, /(^|\.)outlook\.(live|office|office365)\.com$/, /(^|\.)mail\.yahoo\.com$/,
    /(^|\.)proton\.me$/, /(^|\.)mail\./, /(^|\.)web\.whatsapp\.com$/, /(^|\.)messenger\.com$/,
    /(^|\.)web\.telegram\.org$/, /(^|\.)slack\.com$/, /(^|\.)discord\.com$/, /(^|\.)teams\.microsoft\.com$/,
    /(^|\.)docs\.google\.com$/, /(^|\.)notion\.so$/, /(^|\.)chatgpt\.com$/, /(^|\.)claude\.ai$/, /(^|\.)gemini\.google\.com$/,
  ];
  if (BLOCKED_HOSTS.some((re) => re.test(host))) return;

  // Words that mark a text box as a comment/reply box, and words that rule it out.
  const COMMENT_WORDS = /\b(comments?|commenting|reply|replies|replying|respond|response|discussion|discuss|leave a|add a|join the conversation|your thoughts|what do you think|post your reply|answer)\b/i;
  const NOT_COMMENT_WORDS = /\b(e-?mail|subject|recipients?|to:|cc|bcc|password|search|address|phone|username|login|sign in|direct message|chat|compose|message body|new message|dm)\b/i;

  function describe(node) {
    if (!(node instanceof Element)) return "";
    return [
      node.getAttribute("placeholder"), node.getAttribute("aria-label"), node.getAttribute("aria-placeholder"),
      node.getAttribute("data-placeholder"), node.getAttribute("name"), node.id,
      typeof node.className === "string" ? node.className : "", node.getAttribute("data-testid"),
    ].filter(Boolean).join(" ").replace(/[-_]/g, " ");
  }

  function isCommentBox(field) {
    // Signals on the field itself (placeholder, label...) are the strongest.
    const own = describe(field);
    const label = field.id ? document.querySelector(`label[for="${CSS.escape(field.id)}"]`)?.innerText || "" : "";
    const fieldText = `${own} ${label}`;
    if (NOT_COMMENT_WORDS.test(fieldText)) return false;
    if (COMMENT_WORDS.test(fieldText)) return true;
    // Placeholder text drawn by editors in a sibling element (LinkedIn, Draft.js, Lexical...)
    const placeholderEl = field.parentElement?.querySelector("[class*='placeholder' i], [data-placeholder]");
    if (placeholderEl && COMMENT_WORDS.test(`${placeholderEl.innerText} ${describe(placeholderEl)}`)) return true;
    // Then look at a few ancestors (comment widgets, forms, Disqus/WordPress ids like #respond, #commentform).
    let el = field.parentElement;
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const d = describe(el);
      if (NOT_COMMENT_WORDS.test(d)) return false;
      if (COMMENT_WORDS.test(d)) return true;
    }
    // Finally the submit button of the surrounding form.
    const form = field.closest("form");
    const submit = form?.querySelector("button[type='submit'], input[type='submit'], button:not([type])");
    const submitText = submit ? `${submit.innerText || ""} ${submit.value || ""} ${describe(submit)}` : "";
    return /\b(comment|reply|respond|post comment|submit comment)\b/i.test(submitText);
  }

  const TONES = ["friendly", "professional", "supportive", "funny", "insightful", "curious", "witty", "disagree"];
  const MAX_CONTEXT = 4000;

  let activeField = null;
  let button = null;
  let panel = null;

  // ---------- editable field detection ----------
  function editableFrom(el) {
    if (!(el instanceof Element)) return null;
    const field = el.closest("textarea, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only'], [role='textbox']");
    if (!field || field.closest(".cai-panel")) return null;
    return field;
  }

  function fieldText(field) {
    return ("value" in field ? field.value : field.innerText) || "";
  }

  // ---------- floating button ----------
  function showButton(field) {
    activeField = field;
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "cai-fab";
      button.title = "Write a comment with Comment AI";
      button.textContent = "✨ AI";
      button.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the field
      button.addEventListener("click", () => openPanel({ field: activeField }));
      document.body.appendChild(button);
    }
    positionButton();
    button.style.display = "block";
  }

  function positionButton() {
    if (!button || !activeField || !activeField.isConnected) return;
    const r = activeField.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return hideButton();
    // Fixed to the viewport, so it tracks the box whichever element scrolls. Hidden when the box is off screen.
    const visible = r.bottom > 0 && r.top < window.innerHeight;
    button.style.visibility = visible ? "visible" : "hidden";
    button.style.top = `${r.bottom - 30}px`;
    button.style.left = `${r.right - 64}px`;
  }

  function reposition() {
    positionButton();
    positionPanel();
  }

  function hideButton() {
    if (button) button.style.display = "none";
  }

  let siteDisabled = false;
  chrome.storage.sync.get("disabledSites").then(({ disabledSites = [] }) => (siteDisabled = disabledSites.includes(host)));
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.disabledSites) {
      siteDisabled = (changes.disabledSites.newValue || []).includes(host);
      if (siteDisabled) hideButton();
    }
  });

  document.addEventListener("focusin", (e) => {
    if (siteDisabled) return;
    const field = editableFrom(e.target);
    if (field && isCommentBox(field)) showButton(field);
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      if (!editableFrom(document.activeElement) && !panel) hideButton();
    }, 150);
  });
  // Capture phase catches scrolling inside inner containers too (LinkedIn, YouTube), not just the window.
  document.addEventListener("scroll", reposition, { capture: true, passive: true });
  window.addEventListener("resize", reposition);
  // The box can also move without a scroll (comments loading above it, the box growing as you type).
  setInterval(() => button?.style.display === "block" && reposition(), 500);

  // ---------- context extraction ----------
  // Comment items and their text, per site (LinkedIn, Facebook, Reddit, X, generic blogs).
  const COMMENT_ITEM_SELECTORS = [
    "article.comments-comment-entity", ".comments-comment-item", ".comments-comment-entity",
    "shreddit-comment", "[data-testid='comment']", "li.comment", ".comment-body", "[itemprop='comment']",
  ].join(", ");
  const COMMENT_BODY_SELECTORS = ".comments-comment-item__main-content, .update-components-text, [slot='comment'], .comment-content, [itemprop='text']";
  const COMMENTS_START = /^(Most relevant|Most recent|Newest|Oldest|Top comments|All comments|Load more comments|(See|View) (\d+ )?(more|previous) (comments|replies))$/i;
  // Lines that are page chrome, not post content.
  const NOISE = /^(Feed post|Like|Reply|Share|Repost|Send|Comment|Follow|Following|Connect|Translate|See (more|translation)|…\s?more|\.\.\.\s?more|Show translation|Author|Verified Profile|Premium Profile|Promoted|Edited|Visible to anyone on or off LinkedIn|•?\s*(1st|2nd|3rd\+?|Following)|\d+[smhdwy]o?\s*•?(\s*Edited\s*•?)?|\d+[KkMm]?( (reactions?|comments?|reposts?|likes?))?)$/i;
  const stripInvisible = (line) => line.replace(/[\u200b\u200c\u200d\ufeff]/g, "");
  const isNoise = (line) => NOISE.test(stripInvisible(line).trim());

  function clean(text) {
    return text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+/g, " ").trim().slice(0, MAX_CONTEXT);
  }

  // The post's own images (photos, posters, screenshots), largest first. Skips avatars, logos,
  // emojis, icons and anything in the comment section. YouTube is a video, so it has none.
  const NOT_POST_IMAGE = /avatar|profile|logo|emoji|icon|actor|entity-?photo|presence|badge|reaction|thumbnail-author/i;
  const USELESS_ALT = /^(no alternative text|image|photo|picture|graphical user interface|undefined)/i;
  function extractImages(container, commentEls) {
    if (!container || PLATFORM === "youtube") return [];
    const seen = new Set();
    const area = (img) => {
      const r = img.getBoundingClientRect();
      return r.width * r.height;
    };
    return [...container.querySelectorAll("img")]
      .filter((img) => {
        const src = img.currentSrc || img.src;
        if (!/^https:\/\//.test(src) || seen.has(src)) return false;
        if (commentEls.some((c) => c.contains(img))) return false;
        const r = img.getBoundingClientRect();
        if (r.width < 160 || r.height < 120) return false;
        const hint = `${typeof img.className === "string" ? img.className : ""} ${img.alt} ${img.parentElement?.className || ""}`;
        if (NOT_POST_IMAGE.test(hint)) return false;
        seen.add(src);
        return true;
      })
      .sort((a, b) => area(b) - area(a))
      .slice(0, 2)
      .map((img) => {
        const alt = (img.alt || "").trim();
        return { url: img.currentSrc || img.src, alt: alt && !USELESS_ALT.test(alt) ? alt.slice(0, 500) : undefined };
      });
  }

  function findPostContainer(field) {
    const sel = POST_SELECTORS[PLATFORM];
    let el = field.closest(sel);
    if (el) return el;
    // X reply boxes and some modals sit outside the post: use the nearest post above the field.
    const all = [...document.querySelectorAll(sel)].filter(
      (p) => p.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    if (all.length) return all[all.length - 1];
    // Generic fallback: walk up until the container holds a meaningful amount of text.
    el = field.parentElement;
    const own = fieldText(field).length;
    for (let i = 0; el && i < 15; i++, el = el.parentElement) {
      if ((el.innerText || "").length - own > 120) return el;
    }
    return null;
  }

  function extractContext(field) {
    const selection = window.getSelection()?.toString().trim();
    if (selection && selection.length > 10) return { postText: clean(selection) };

    if (PLATFORM === "youtube") {
      const title = document.querySelector("ytd-watch-metadata h1, h1.title")?.innerText || document.title;
      const desc = document.querySelector("ytd-watch-metadata #description, #description-inline-expander")?.innerText || "";
      const parentComment = field?.closest("ytd-comment-thread-renderer")?.querySelector("#content-text")?.innerText;
      return {
        postText: clean(`Video title: ${title}\n\n${desc}`),
        replyTo: parentComment ? clean(parentComment) : undefined,
      };
    }

    const container = field ? findPostContainer(field) : null;
    if (!container) return { postText: clean(document.title) };
    let text = container.innerText || "";
    const typed = field ? fieldText(field).trim() : "";
    if (typed) text = text.replace(typed, "");

    // Other people's comments sit inside the same container. They must not be read as the post,
    // or the AI echoes them; they are sent separately so the new comment doesn't repeat them.
    const commentEls = [...container.querySelectorAll(COMMENT_ITEM_SELECTORS)].filter(
      (c) => !c.parentElement?.closest(COMMENT_ITEM_SELECTORS),
    );
    const existing = [];
    for (const c of commentEls) {
      const full = c.innerText || "";
      if (full) text = text.replace(full, "");
      const body = (c.querySelector(COMMENT_BODY_SELECTORS)?.innerText || full).trim();
      if (body && existing.length < 6) existing.push(clean(body).slice(0, 400));
    }
    // Text fallback when the site's markup is unknown: everything after "Most relevant",
    // "See 16 more comments"... is the comment section.
    const lines = text.split("\n");
    const cut = lines.findIndex((l) => COMMENTS_START.test(l.trim()));
    if (cut > 0) {
      const tail = clean(lines.slice(cut + 1).filter((l) => !isNoise(l)).join("\n"));
      if (!existing.length && tail) existing.push(tail.slice(0, 1000));
      lines.length = cut;
    }

    // Replying to a comment: answer that comment, with the post as background.
    const parent = field?.closest(COMMENT_ITEM_SELECTORS);
    const replyTo = parent ? clean((parent.querySelector(COMMENT_BODY_SELECTORS)?.innerText || parent.innerText || "").replace(typed, "")) : undefined;

    const images = extractImages(container, commentEls);
    return {
      images: images.length ? images : undefined,
      postText: clean(lines.map(stripInvisible).filter((l) => !isNoise(l)).join("\n")),
      replyTo: replyTo || undefined,
      existingComments: existing.length ? existing : undefined,
    };
  }

  // ---------- inserting text ----------
  function insertText(field, text) {
    if (!field || !field.isConnected) return false;
    field.focus();
    if ("value" in field) {
      const proto = field.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(field, (field.value ? field.value + " " : "") + text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    // contenteditable (LinkedIn, X, Facebook...): execCommand keeps React/Draft editors in sync.
    const range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    if (document.execCommand("insertText", false, text)) return true;
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }));
    return true;
  }

  // ---------- panel ----------
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c) node.append(c);
    return node;
  }

  function closePanel() {
    panel?.remove();
    panel = null;
    panelField = null;
  }

  // Keep the panel next to its comment box and inside the window; the options list scrolls inside it.
  let panelField = null;
  function positionPanel() {
    if (!panel) return;
    const r = panelField?.isConnected ? panelField.getBoundingClientRect() : null;
    const vh = window.innerHeight;
    const width = Math.min(360, window.innerWidth - 16);
    panel.style.width = `${width}px`;
    if (!r) {
      panel.style.top = "80px";
      panel.style.right = "24px";
      panel.style.left = "auto";
      panel.style.maxHeight = `${vh - 96}px`;
      return;
    }
    const below = vh - r.bottom - 16;
    const above = r.top - 16;
    const wanted = Math.min(560, vh - 16);
    let top, maxHeight;
    if (below >= Math.min(wanted, 320) || below >= above) {
      top = Math.max(8, r.bottom + 8);
      maxHeight = vh - top - 8;
    } else {
      maxHeight = Math.min(wanted, above);
      top = Math.max(8, r.top - 8 - Math.min(maxHeight, panel.scrollHeight));
    }
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, r.left))}px`;
    panel.style.right = "auto";
    panel.style.maxHeight = `${Math.max(200, maxHeight)}px`;
  }

  async function openPanel({ field = null, text = null } = {}) {
    closePanel();
    const ctx = text ? { postText: clean(text) } : extractContext(field);

    const toneSelect = el("select", { class: "cai-select" }, ...TONES.map((t) => el("option", { value: t }, t)));
    chrome.storage.sync.get("tone").then(({ tone }) => tone && (toneSelect.value = tone));
    const extra = el("input", { class: "cai-input", type: "text", placeholder: "Optional: angle, e.g. \"mention my own experience\"" });
    const list = el("div", { class: "cai-list", "aria-live": "polite" });
    const status = el("div", { class: "cai-status", role: "status" });
    const contextPreview = el("details", { class: "cai-context" },
      el("summary", {}, ctx.images?.length
        ? `Post text sent to AI · 🖼 ${ctx.images.length} image${ctx.images.length > 1 ? "s" : ""} included`
        : "Post text sent to AI"),
      el("textarea", { class: "cai-context-text", rows: "4" }, ctx.postText));
    // Nothing is generated until the user clicks, so opening the panel never spends quota.
    // The first click may use a cached result; later clicks ask for new comments.
    let hasResults = false;
    const genBtn = el("button", { class: "cai-btn cai-primary cai-gen", onclick: () => run(hasResults) });

    // The button says what it will do next: busy while writing, "New comments" once there are results.
    const setButton = (state) => {
      genBtn.disabled = state === "busy";
      toneSelect.disabled = state === "busy";
      genBtn.replaceChildren(
        ...(state === "busy" ? [el("span", { class: "cai-spinner", "aria-hidden": "true" }), "Writing…"]
          : state === "retry" ? ["Try again"]
          : state === "idle" ? ["✨ Write comments"]
          : ["↻ New comments"]),
      );
      genBtn.title = state === "done" ? "Write 3 different comments with the tone and angle above" : "";
    };

    const showLoading = () => {
      status.replaceChildren(el("span", { class: "cai-dot" }), "Reading the post and writing 3 comments…");
      status.className = "cai-status cai-busy";
      list.replaceChildren(...[0, 1, 2].map(() =>
        el("div", { class: "cai-item cai-skeleton", "aria-hidden": "true" },
          el("div", { class: "cai-line" }), el("div", { class: "cai-line" }), el("div", { class: "cai-line cai-short" }))));
    };

    const showStatus = (text, kind = "") => {
      status.className = `cai-status ${kind}`;
      status.textContent = text;
    };

    // Only the latest run may fill the list, so overlapping clicks never stack extra options.
    let runId = 0;
    const run = async (fresh = false) => {
      setButton("busy");
      const result = await runInner(fresh).catch(() => {
        showStatus("Couldn't reach Comment AI. Reload the page and try again.", "cai-error");
        list.replaceChildren();
        return "retry";
      });
      if (!panel) return;
      if (result === "done") hasResults = true;
      if (result !== "stale") setButton(result);
      positionPanel();
    };
    const runInner = async (fresh = false) => {
      const current = ++runId;
      const postText = contextPreview.querySelector("textarea").value.trim();
      if (!postText) {
        list.replaceChildren();
        showStatus("Couldn't find the post text. Select it on the page or paste it above.", "cai-error");
        contextPreview.open = true;
        return "retry";
      }
      showLoading();
      positionPanel();
      const res = await chrome.runtime.sendMessage({
        type: "generate",
        payload: {
          postText,
          replyTo: ctx.replyTo,
          existingComments: ctx.existingComments,
          images: ctx.images,
          platform: PLATFORM,
          pageUrl: location.origin + location.pathname,
          tone: toneSelect.value,
          instructions: extra.value.trim() || undefined,
          fresh,
        },
      });
      if (!panel || current !== runId) return "stale";
      if (!res?.ok) {
        list.replaceChildren();
        showStatus(res?.error || "Something went wrong.", "cai-error");
        return "retry";
      }
      const comments = res.data.comments.slice(0, 3);
      const left = res.data.remaining != null ? ` · ${res.data.remaining} left today` : "";
      showStatus(`✓ Pick one · click the text to edit it${left}`, "cai-ready");
      list.replaceChildren();
      comments.forEach((comment, i) => {
        const body = el("div", { class: "cai-text", contenteditable: "true", title: "Click to edit" }, comment);
        list.append(
          el("div", { class: "cai-item cai-in", style: `animation-delay:${i * 60}ms` },
            body,
            el("div", { class: "cai-actions" },
              field && el("button", {
                class: "cai-btn cai-primary",
                onclick: () => {
                  insertText(field, body.innerText.trim());
                  closePanel();
                },
              }, "Insert"),
              el("button", {
                class: "cai-btn",
                onclick: async (e) => {
                  await navigator.clipboard.writeText(body.innerText.trim());
                  e.target.textContent = "Copied ✓";
                  setTimeout(() => e.target.isConnected && (e.target.textContent = "Copy"), 1500);
                },
              }, "Copy"),
            ),
          ),
        );
      });
      return "done";
    };

    // Enter in the angle box counts as a click on the button.
    extra.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !genBtn.disabled) {
        e.preventDefault();
        genBtn.click();
      }
    });

    panel = el("div", { class: "cai-panel" },
      el("div", { class: "cai-header" },
        el("strong", {}, "✨ Comment AI"),
        el("button", { class: "cai-close", title: "Close", onclick: closePanel }, "×")),
      el("div", { class: "cai-row" }, toneSelect, genBtn),
      extra,
      contextPreview,
      status,
      list,
    );
    panel.addEventListener("mousedown", (e) => e.stopPropagation());
    document.body.appendChild(panel);

    panelField = field;
    positionPanel();
    setButton("idle");
    showStatus("Pick a tone, add an angle if you like, then click Write comments.");
    genBtn.focus();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePanel();
    // Alt+C opens the panel for the focused field
    if (e.altKey && e.key.toLowerCase() === "c") {
      const field = editableFrom(document.activeElement);
      if (field && !siteDisabled && isCommentBox(field)) {
        e.preventDefault();
        openPanel({ field });
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "comment-ai:selection") openPanel({ field: editableFrom(document.activeElement) || activeField, text: msg.text });
  });
})();
