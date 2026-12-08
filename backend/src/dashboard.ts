/**
 * Monitoring dashboard served at GET /dashboard. A single static page: it asks for ADMIN_KEY once
 * (kept in this browser's localStorage) and reads the /admin/* API. Post text comes from arbitrary
 * websites, so everything is rendered with textContent, never innerHTML.
 */
export const dashboardHtml = /* html */ `<!doctype html>
<html lang="en" translate="no">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<meta name="google" content="notranslate" />
<title>Comment AI Monitor</title>
<style>
  :root {
    --bg: #f6f7f9; --card: #fff; --text: #111827; --muted: #6b7280; --line: #e5e7eb;
    --accent: #4f46e5; --accent-soft: #eef2ff; --ok: #059669; --warn: #d97706; --err: #dc2626;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b0d12; --card: #141821; --text: #e5e7eb; --muted: #9ca3af; --line: #262b36;
      --accent: #818cf8; --accent-soft: #1e1b4b; --ok: #34d399; --warn: #fbbf24; --err: #f87171;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 system-ui, -apple-system, sans-serif; }
  header { display: flex; align-items: center; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--line); background: var(--card); position: sticky; top: 0; z-index: 2; }
  header h1 { font-size: 16px; margin: 0; flex: 1; }
  header .meta { color: var(--muted); font-size: 12px; }
  main { max-width: 1200px; margin: 0 auto; padding: 20px 16px 60px; }
  button, input, select { font: inherit; color: inherit; }
  button { border: 1px solid var(--line); background: var(--card); padding: 6px 12px; border-radius: 8px; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  input, select { border: 1px solid var(--line); background: var(--card); padding: 6px 10px; border-radius: 8px; min-width: 0; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; min-width: 0; }
  .card h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 12px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .tile .value { font-size: 28px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .tile .label { color: var(--muted); font-size: 12px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
  @media (max-width: 800px) { .grid2 { grid-template-columns: 1fr; } }
  @media (max-width: 600px) { header .meta { display: none; } header h1 { font-size: 15px; } .tile .value { font-size: 24px; } }
  .bar { display: grid; grid-template-columns: 90px 1fr 48px; align-items: center; gap: 8px; margin: 6px 0; }
  .bar .track { height: 10px; background: var(--accent-soft); border-radius: 5px; overflow: hidden; }
  .bar .fill { height: 100%; background: var(--accent); border-radius: 5px; }
  .bar .n { text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; }
  tbody tr.row { cursor: pointer; }
  tbody tr.row:hover { background: var(--accent-soft); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .snippet { max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pill { display: inline-block; white-space: nowrap; padding: 1px 8px; border-radius: 999px; font-size: 12px; border: 1px solid currentColor; }
  .s-ok { color: var(--ok); } .s-cached { color: var(--accent); } .s-limited { color: var(--warn); } .s-error { color: var(--err); }
  .detail td { background: var(--bg); }
  .detail pre { white-space: pre-wrap; word-break: break-word; margin: 4px 0 10px; font: inherit; }
  .detail .k { color: var(--muted); font-size: 12px; }
  .thumbs { display: flex; gap: 8px; flex-wrap: wrap; margin: 4px 0 10px; }
  .thumbs img { max-height: 120px; max-width: 200px; border-radius: 8px; border: 1px solid var(--line); object-fit: cover; }
  .detail ol { margin: 4px 0 10px; padding-left: 20px; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .filters input[type=search] { flex: 1 1 200px; }
  .scroll { overflow-x: auto; }
  /* Long tables scroll inside their card with the header row kept visible. */
  .scroll.tall { max-height: min(560px, 70vh); overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--line); }
  .scroll.short { max-height: min(320px, 50vh); overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--line); }
  .scroll.tall thead th, .scroll.short thead th { position: sticky; top: 0; z-index: 1; background: var(--card); box-shadow: inset 0 -1px 0 var(--line); }
  .muted { color: var(--muted); }
  .center { text-align: center; padding: 12px; }
  #login { max-width: 380px; margin: 80px auto; }
  #login input { width: 100%; margin: 8px 0 12px; }
  .err { color: var(--err); }
  .alerts { display: grid; gap: 8px; margin-bottom: 16px; }
  .alert { border: 1px solid var(--err); background: color-mix(in srgb, var(--err) 10%, var(--card)); color: var(--text); border-radius: 10px; padding: 10px 14px; }
  .alert.warn { border-color: var(--warn); background: color-mix(in srgb, var(--warn) 10%, var(--card)); }
  .s-available { color: var(--ok); } .s-daily, .s-invalid { color: var(--err); } .s-minute, .s-timeout { color: var(--warn); }
  .keyname { font-weight: 600; }
  .spark { display: flex; align-items: flex-end; gap: 2px; height: 28px; }
  .spark i { display: block; width: 8px; min-height: 2px; background: var(--accent); border-radius: 2px 2px 0 0; }
  .spark i.today { background: var(--ok); }
  .quota { height: 6px; background: var(--accent-soft); border-radius: 3px; overflow: hidden; margin-top: 4px; width: 120px; }
  .quota div { height: 100%; background: var(--accent); }
  .lasterr { max-width: 280px; font-size: 12px; }
</style>
</head>
<body>
<header>
  <h1>✨ Comment AI · Monitor</h1>
  <span class="meta" id="meta"></span>
  <button id="refresh" hidden>Refresh</button>
  <button id="logout" hidden>Log out</button>
</header>
<main>
  <form id="login" class="card" hidden>
    <h2>Admin key</h2>
    <div class="muted">Enter ADMIN_KEY from the backend's environment variables.</div>
    <input id="key" type="password" autocomplete="current-password" required />
    <button class="primary" type="submit">Open dashboard</button>
    <p class="err" id="loginErr"></p>
  </form>

  <div id="app" hidden>
    <div class="alerts" id="alerts"></div>
    <div class="tiles">
      <div class="card tile"><div class="value" id="tTotal">–</div><div class="label">Requests logged</div></div>
      <div class="card tile"><div class="value" id="tUsers">–</div><div class="label">Users</div></div>
      <div class="card tile"><div class="value" id="tOk">–</div><div class="label">Successful (incl. cached)</div></div>
      <div class="card tile"><div class="value" id="tErr">–</div><div class="label">Errors / limited</div></div>
      <div class="card tile"><div class="value" id="tKeys">–</div><div class="label">Gemini keys available</div></div>
    </div>

    <div class="grid2">
      <div class="card"><h2>Platforms</h2><div id="platforms"></div></div>
      <div class="card"><h2>Status</h2><div id="statuses"></div></div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h2>Gemini keys <span class="muted" style="text-transform:none;letter-spacing:0" id="keysDay"></span></h2>
      <div class="scroll"><table>
        <thead><tr><th>Key</th><th>Status</th><th>Used today</th><th>Limit hits today</th><th>Errors today</th><th>Last 7 days</th><th>Last error</th></tr></thead>
        <tbody id="keys"></tbody>
      </table></div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h2>Users</h2>
      <div class="scroll short"><table>
        <thead><tr><th>User ID</th><th>Requests</th><th>Last seen</th></tr></thead>
        <tbody id="users"></tbody>
      </table></div>
    </div>

    <div class="card">
      <h2>Requests</h2>
      <div class="filters">
        <input id="fUser" placeholder="User ID" class="mono" />
        <select id="fPlatform"><option value="">All platforms</option></select>
        <select id="fStatus"><option value="">All statuses</option><option>ok</option><option>cached</option><option>limited</option><option>error</option></select>
        <input id="fQ" type="search" placeholder="Search post text or URL" />
        <button id="clear">Clear</button>
      </div>
      <div class="scroll tall" id="reqScroll"><table>
        <thead><tr><th>Time</th><th>User</th><th>Platform</th><th>Status</th><th>Post</th></tr></thead>
        <tbody id="requests"></tbody>
      </table></div>
      <div class="center"><button id="more" hidden>Load more</button><span id="reqInfo" class="muted"></span></div>
    </div>
  </div>
</main>

<script>
(function () {
  var PLATFORMS = ["linkedin", "x", "facebook", "instagram", "reddit", "youtube", "other"];
  var store = {
    get: function () { try { return localStorage.getItem("cai-admin-key") || ""; } catch (e) { return ""; } },
    set: function (v) { try { v ? localStorage.setItem("cai-admin-key", v) : localStorage.removeItem("cai-admin-key"); } catch (e) {} },
  };
  var adminKey = store.get();
  var nextOffset = 0;
  var $ = function (id) { return document.getElementById(id); };

  function h(tag, props, children) {
    var el = document.createElement(tag);
    if (props) for (var k in props) {
      if (k === "text") el.textContent = props[k];
      else if (k === "class") el.className = props[k];
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), props[k]);
      else el.setAttribute(k, props[k]);
    }
    (children || []).forEach(function (c) { if (c) el.append(c); });
    return el;
  }

  function api(path) {
    return fetch(path, { headers: { Authorization: "Bearer " + adminKey } }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) { var e = new Error(data.error || "Request failed (" + res.status + ")"); e.status = res.status; throw e; }
        return data;
      });
    });
  }

  function ago(iso) {
    if (!iso) return "–";
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " hr ago";
    return new Date(iso).toLocaleDateString();
  }
  var short = function (id) { return id.length > 13 ? id.slice(0, 8) + "…" + id.slice(-4) : id; };

  function bars(target, counts, order) {
    var keys = order ? order.filter(function (k) { return counts[k]; }) : Object.keys(counts);
    var max = Math.max.apply(null, [1].concat(keys.map(function (k) { return counts[k]; })));
    target.replaceChildren.apply(target, keys.length ? keys.map(function (k) {
      return h("div", { class: "bar" }, [
        h("span", { text: k }),
        h("div", { class: "track" }, [h("div", { class: "fill", style: "width:" + (counts[k] / max) * 100 + "%" })]),
        h("span", { class: "n", text: String(counts[k]) }),
      ]);
    }) : [h("div", { class: "muted", text: "No data yet" })]);
  }

  function loadStats() {
    return Promise.all([api("/admin/stats"), api("/admin/users")]).then(function (r) {
      var stats = r[0], users = r[1].users, st = stats.statuses;
      $("meta").textContent = "store: " + stats.store + " · model: " + stats.model;
      $("tTotal").textContent = stats.totalRequests;
      $("tUsers").textContent = stats.users;
      $("tOk").textContent = (st.ok || 0) + (st.cached || 0);
      $("tErr").textContent = (st.error || 0) + (st.limited || 0);
      var avail = stats.geminiKeys.filter(function (k) { return k.available; }).length;
      $("tKeys").textContent = avail + " / " + stats.geminiKeys.length;
      bars($("platforms"), stats.platforms, PLATFORMS);
      bars($("statuses"), st, ["ok", "cached", "limited", "error"]);
      renderKeys(stats.geminiKeys);
      $("users").replaceChildren.apply($("users"), users.length ? users.map(function (u) {
        return h("tr", { class: "row", title: "Show this user's requests", onclick: function () { $("fUser").value = u.userId; loadRequests(true); $("requests").scrollIntoView({ behavior: "smooth" }); } }, [
          h("td", { class: "mono", text: u.userId }),
          h("td", { text: String(u.requests) }),
          h("td", { text: ago(u.lastSeen) }),
        ]);
      }) : [h("tr", {}, [h("td", { colspan: "3", class: "muted", text: "No users yet" })])]);
    });
  }

  var STATE_LABEL = { available: "available", daily: "daily limit reached", minute: "per-minute limit", invalid: "key rejected", timeout: "timed out" };
  function when(iso) {
    var d = new Date(iso), mins = Math.max(0, Math.round((d.getTime() - Date.now()) / 60000));
    var left = mins >= 60 ? Math.floor(mins / 60) + " hr " + (mins % 60) + " min" : mins + " min";
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + " (in " + left + ")";
  }
  function keyLabel(k) { return "Key " + (k.index + 1) + " (" + k.name + ", " + k.key + ")"; }

  function renderKeys(keys) {
    $("keysDay").textContent = "· today = Gemini quota day, resets at midnight Pacific (" + new Date(nextPacificMidnight()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + " your time)";
    var alerts = keys.filter(function (k) { return !k.available; }).map(function (k) {
      var msg = k.state === "daily"
        ? keyLabel(k) + " reached its daily Gemini limit at " + new Date(k.cooldownSince).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + (k.today.ok ? " after " + k.today.ok + " requests" : "") + ". It is skipped until it resets at " + when(k.cooldownUntil) + "."
        : k.state === "invalid"
        ? keyLabel(k) + " was rejected by Gemini (invalid or disabled key). Retrying at " + when(k.cooldownUntil) + "."
        : keyLabel(k) + " is paused (" + STATE_LABEL[k.state] + ") until " + when(k.cooldownUntil) + ".";
      return h("div", { class: "alert" + (k.state === "daily" || k.state === "invalid" ? "" : " warn"), text: "⚠ " + msg });
    });
    var avail = keys.filter(function (k) { return k.available; }).length;
    if (keys.length && !avail) alerts.unshift(h("div", { class: "alert", text: "⛔ All Gemini keys are limited: users are getting 'limit reached' errors right now." }));
    $("alerts").replaceChildren.apply($("alerts"), alerts);

    $("keys").replaceChildren.apply($("keys"), keys.length ? keys.map(function (k) {
      var max = Math.max.apply(null, [1].concat(k.last7Days.map(function (d) { return d.ok; })));
      var used = [h("div", { text: String(k.today.ok) + (k.dailyQuota ? " / " + k.dailyQuota : "") })];
      if (k.dailyQuota) used.push(h("div", { class: "quota" }, [h("div", { style: "width:" + Math.min(100, (k.today.ok / k.dailyQuota) * 100) + "%" })]));
      return h("tr", {}, [
        h("td", {}, [h("div", { class: "keyname", text: "Key " + (k.index + 1) }), h("div", { class: "muted mono", text: k.name + " · " + k.key })]),
        h("td", {}, [
          h("span", { class: "pill s-" + k.state, text: STATE_LABEL[k.state] || k.state }),
          !k.available && h("div", { class: "muted", style: "font-size:12px", text: "until " + when(k.cooldownUntil) }),
        ]),
        h("td", {}, used),
        h("td", { class: k.today.limited ? "s-limited" : "", text: String(k.today.limited) }),
        h("td", { class: k.today.error ? "s-error" : "", text: String(k.today.error) }),
        h("td", {}, [h("div", { class: "spark" }, k.last7Days.map(function (d, i) {
          return h("i", { class: i === k.last7Days.length - 1 ? "today" : "", title: d.day + ": " + d.ok + " requests", style: "height:" + Math.max(2, (d.ok / max) * 28) + "px" });
        }))]),
        h("td", { class: "lasterr" }, k.lastError ? [
          h("div", { class: "muted", text: ago(k.lastError.at) + (k.lastError.status ? " · " + k.lastError.status : "") }),
          h("div", { class: "snippet", title: k.lastError.message, text: k.lastError.message }),
        ] : [h("span", { class: "muted", text: "–" })]),
      ]);
    }) : [h("tr", {}, [h("td", { colspan: "7", class: "muted", text: "No Gemini keys configured" })])]);
  }

  function nextPacificMidnight() {
    var now = new Date();
    var pac = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
    var mid = new Date(pac); mid.setHours(24, 0, 0, 0);
    return now.getTime() + (mid.getTime() - pac.getTime());
  }

  function detailRow(r) {
    var parts = [
      h("div", { class: "k", text: "User ID" }), h("pre", { class: "mono", text: r.userId }),
      r.pageUrl && h("div", { class: "k", text: "Page" }),
      r.pageUrl && h("pre", {}, [h("a", { href: r.pageUrl, target: "_blank", rel: "noopener noreferrer", text: r.pageUrl })]),
      h("div", { class: "k", text: "Settings" }),
      h("pre", { text: "tone: " + r.tone + " · length: " + r.length + " · language: " + r.language + " · " + r.ms + " ms" + (r.instructions ? " · instructions: " + r.instructions : "") }),
      r.replyTo && h("div", { class: "k", text: "Replying to comment" }), r.replyTo && h("pre", { text: r.replyTo }),
      h("div", { class: "k", text: "Post text sent to AI" }), h("pre", { text: r.postText }),
      r.images && r.images.length && h("div", { class: "k", text: "Images sent to AI" }),
      r.images && r.images.length && h("div", { class: "thumbs" }, r.images.map(function (u) {
        return h("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, [h("img", { src: u, alt: "Post image", loading: "lazy", referrerpolicy: "no-referrer" })]);
      })),
      r.comments && h("div", { class: "k", text: "Comments returned" }),
      r.comments && h("ol", {}, r.comments.map(function (c) { return h("li", { text: c }); })),
      r.error && h("div", { class: "k", text: "Error" }), r.error && h("pre", { class: "err", text: r.error }),
    ];
    return h("tr", { class: "detail" }, [h("td", { colspan: "5" }, parts)]);
  }

  function requestRow(r) {
    var open = null;
    var row = h("tr", { class: "row", onclick: function () {
      if (open) { open.remove(); open = null; } else { open = detailRow(r); row.after(open); }
    } }, [
      h("td", { title: new Date(r.at).toLocaleString(), text: ago(r.at) }),
      h("td", { class: "mono", title: r.userId, text: short(r.userId) }),
      h("td", { text: r.platform }),
      h("td", {}, [h("span", { class: "pill s-" + r.status, text: r.status })]),
      h("td", { class: "snippet", text: r.postText.replace(/\\s+/g, " ") }),
    ]);
    return row;
  }

  function loadRequests(reset) {
    if (reset) { nextOffset = 0; $("requests").replaceChildren(); $("reqScroll").scrollTop = 0; }
    var q = new URLSearchParams({ limit: "50", offset: String(nextOffset) });
    if ($("fUser").value.trim()) q.set("userId", $("fUser").value.trim());
    if ($("fPlatform").value) q.set("platform", $("fPlatform").value);
    if ($("fStatus").value) q.set("status", $("fStatus").value);
    if ($("fQ").value.trim()) q.set("q", $("fQ").value.trim());
    $("reqInfo").textContent = "Loading…";
    return api("/admin/requests?" + q).then(function (data) {
      data.items.forEach(function (r) { $("requests").append(requestRow(r)); });
      nextOffset = data.nextOffset;
      $("more").hidden = data.nextOffset === null;
      var n = $("requests").querySelectorAll("tr.row").length;
      $("reqInfo").textContent = n ? "" : "No requests match";
    });
  }

  function showLogin(msg) {
    $("app").hidden = true; $("refresh").hidden = true; $("logout").hidden = true; $("login").hidden = false;
    $("loginErr").textContent = msg || "";
    $("meta").textContent = "";
  }

  function start() {
    $("login").hidden = true;
    return loadStats().then(function () {
      $("app").hidden = false; $("refresh").hidden = false; $("logout").hidden = false;
      // Keep key status fresh so a limit shows up without reloading.
      clearInterval(start.timer);
      start.timer = setInterval(function () { if (adminKey && !document.hidden) loadStats().catch(function () {}); }, 60000);
      return loadRequests(true);
    }).catch(function (e) {
      if (e.status === 401 || e.status === 503) { store.set(""); adminKey = ""; showLogin(e.message); }
      else showLogin("Couldn't load: " + e.message);
    });
  }

  PLATFORMS.forEach(function (p) { $("fPlatform").append(h("option", { value: p, text: p })); });
  $("login").addEventListener("submit", function (e) {
    e.preventDefault(); adminKey = $("key").value.trim(); store.set(adminKey); start();
  });
  $("logout").addEventListener("click", function () { store.set(""); adminKey = ""; showLogin(); });
  $("refresh").addEventListener("click", function () { loadStats(); loadRequests(true); });
  $("more").addEventListener("click", function () { loadRequests(false); });
  // Reaching the bottom of the requests list loads older ones.
  var loadingMore = false;
  $("reqScroll").addEventListener("scroll", function () {
    var el = $("reqScroll");
    if (loadingMore || $("more").hidden || el.scrollTop + el.clientHeight < el.scrollHeight - 40) return;
    loadingMore = true;
    loadRequests(false).finally(function () { loadingMore = false; });
  });
  $("clear").addEventListener("click", function () {
    $("fUser").value = ""; $("fPlatform").value = ""; $("fStatus").value = ""; $("fQ").value = ""; loadRequests(true);
  });
  var timer;
  ["fUser", "fQ"].forEach(function (id) { $(id).addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(function () { loadRequests(true); }, 300); }); });
  ["fPlatform", "fStatus"].forEach(function (id) { $(id).addEventListener("change", function () { loadRequests(true); }); });

  if (adminKey) start(); else showLogin();
})();
</script>
</body>
</html>`;
