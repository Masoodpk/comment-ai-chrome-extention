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

const form = document.getElementById("form");
const status = document.getElementById("status");
// Note: form.elements["length"] is the element count, so look fields up by name attribute.
const field = (name) => form.querySelector(`[name="${name}"]`);

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(Object.keys(DEFAULTS))) };
  for (const [k, v] of Object.entries(s)) {
    const input = field(k);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = Boolean(v);
    else input.value = v;
  }
  if (s.accessKey) refreshUsage();
}

async function save() {
  const data = {};
  for (const k of Object.keys(DEFAULTS)) {
    const input = field(k);
    data[k] = input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) || 3 : input.value.trim();
  }
  data.apiUrl = data.apiUrl.replace(/\/$/, "");
  data.language ||= "auto";
  await chrome.storage.sync.set(data);
}

async function refreshUsage() {
  const res = await chrome.runtime.sendMessage({ type: "usage" });
  status.textContent = res.ok ? `Used ${res.data.used} of ${res.data.limit} today` : res.error;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  await save();
  status.textContent = "Saved";
  refreshUsage();
});

document.getElementById("test").addEventListener("click", async () => {
  await save();
  status.textContent = "Checking…";
  const health = await chrome.runtime.sendMessage({ type: "health" });
  if (!health.ok) return (status.textContent = `Can't reach backend: ${health.error}`);
  const usage = await chrome.runtime.sendMessage({ type: "usage" });
  status.textContent = usage.ok
    ? `Connected (${health.data.runtime}, ${health.data.store}). Used ${usage.data.used}/${usage.data.limit} today.`
    : `Backend is up, but: ${usage.error}`;
});

async function setupSiteToggle() {
  const toggle = document.getElementById("siteToggle");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = "";
  try { host = new URL(tab?.url || "").hostname; } catch {}
  if (!host) return (toggle.closest("label").style.display = "none");
  document.getElementById("siteName").textContent = host;
  const { disabledSites = [] } = await chrome.storage.sync.get("disabledSites");
  toggle.checked = !disabledSites.includes(host);
  toggle.addEventListener("change", async () => {
    const { disabledSites: list = [] } = await chrome.storage.sync.get("disabledSites");
    const next = toggle.checked ? list.filter((h) => h !== host) : [...new Set([...list, host])];
    await chrome.storage.sync.set({ disabledSites: next });
  });
}

load();
setupSiteToggle();
