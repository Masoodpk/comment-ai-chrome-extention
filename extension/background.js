// Service worker: talks to the Hono backend so API keys never touch page scripts.

const DEFAULTS = {
  apiUrl: "http://localhost:3000",
  accessKey: "",
  tone: "friendly",
  length: "short",
  language: "auto",
  variants: 3,
  emojis: false,
  instructions: "",
};

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(Object.keys(DEFAULTS))) };
}

// Random ID per install so the backend's monitoring API can tell users apart.
async function getUserId() {
  let { userId } = await chrome.storage.local.get("userId");
  if (!userId) {
    userId = crypto.randomUUID();
    await chrome.storage.local.set({ userId });
  }
  return userId;
}

async function api(path, { method = "GET", body } = {}) {
  const s = await getSettings();
  if (!s.accessKey) throw new Error("Add your access key in the Comment AI popup first.");
  const res = await fetch(s.apiUrl.replace(/\/$/, "") + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${s.accessKey}`,
      "X-User-Id": await getUserId(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function generate(payload) {
  const s = await getSettings();
  const body = {
    tone: s.tone,
    length: s.length,
    language: s.language,
    variants: Number(s.variants) || 3,
    emojis: Boolean(s.emojis),
    instructions: s.instructions || undefined,
    ...payload,
  };
  const { fresh, ...rest } = body;
  return api(`/api/generate${fresh ? "?fresh=1" : ""}`, { method: "POST", body: rest });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handlers = {
    generate: () => generate(msg.payload),
    usage: () => api("/api/usage"),
    health: async () => {
      const s = await getSettings();
      const res = await fetch(s.apiUrl.replace(/\/$/, "") + "/health");
      return res.json();
    },
  };
  const handler = handlers[msg.type];
  if (!handler) return false;
  handler()
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true; // keep the channel open for the async response
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "comment-ai-selection",
    title: "Write a comment about this with Comment AI",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "comment-ai-selection" || !tab?.id) return;
  const message = { type: "comment-ai:selection", text: info.selectionText };
  try {
    await chrome.tabs.sendMessage(tab.id, message);
  } catch {
    // Not one of the built-in sites: inject the content script on demand (activeTab).
    await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    await chrome.tabs.sendMessage(tab.id, message);
  }
});
