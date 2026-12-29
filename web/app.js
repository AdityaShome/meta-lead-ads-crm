"use strict";
const { url: API, key: KEY } = window.CRM_CONFIG;
const STAGES = ["New", "Contacted", "Site visit", "Won", "Lost"];
const REFRESH_MS = 4000;
const CHECK_LATE_MS = 35 * 60 * 1000; // the missed-lead check runs every 15 minutes
const HOUR = 3600 * 1000;

const $ = (id) => document.getElementById(id);
const state = { session: loadSession(), leads: [], chats: [], messages: [], selected: null, route: null, drafts: {} };

/* ---------- Supabase ---------- */

function loadSession() {
  try { return JSON.parse(sessionStorage.getItem("crm")); } catch { return null; }
}
function saveSession(session) {
  state.session = session;
  try { session ? sessionStorage.setItem("crm", JSON.stringify(session)) : sessionStorage.removeItem("crm"); } catch { /* stays in memory */ }
}
async function signIn(grant, body) {
  const res = await fetch(`${API}/auth/v1/token?grant_type=${grant}`, {
    method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (res.status >= 500) throw new Error("Sign-in is not available right now");
  if (!res.ok) { saveSession(null); throw new Error("Email or password is wrong"); }
  const s = await res.json();
  saveSession({ access: s.access_token, refresh: s.refresh_token, until: Date.now() + (s.expires_in - 60) * 1000 });
}
let refreshing = null; // a refresh token works once, so parallel calls share one refresh
async function api(path, options = {}) {
  if (Date.now() > state.session.until) {
    refreshing ??= signIn("refresh_token", { refresh_token: state.session.refresh }).finally(() => { refreshing = null; });
    await refreshing;
  }
  const res = await fetch(API + path, {
    ...options,
    headers: { apikey: KEY, Authorization: `Bearer ${state.session.access}`, "Content-Type": "application/json" },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!res.ok) throw new Error(data?.error ?? data?.message ?? `Request failed (${res.status})`);
  return data;
}

/* ---------- Helpers ---------- */

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
const istFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true,
});
const ist = (time) => istFormat.format(new Date(time));
const label = (key) => key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const stepName = (kind) => (kind === "fetch_lead" ? "Fetch lead" : "Alert salesperson");

/* ---------- Leads ---------- */

function renderLeads() {
  const q = $("search").value.trim().toLowerCase();
  const shown = state.leads.filter((l) =>
    [l.full_name, l.phone, l.phone_raw, l.preferred_location, l.budget].some((v) => v?.toLowerCase().includes(q) || !q));
  if ($("rows").contains(document.activeElement) && document.activeElement.tagName === "SELECT") return; // don't close an open menu
  const focused = document.activeElement?.dataset?.lead;
  $("rows").replaceChildren(...shown.map(leadRow));
  if (focused) $("rows").querySelector(`button[data-lead="${focused}"]`)?.focus();
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = q ? "No lead matches this search." : "No leads yet. New ones appear here by themselves.";
}
function leadRow(lead) {
  const name = el("button", { className: "name", textContent: lead.full_name ?? "No name" });
  name.dataset.lead = lead.id;
  const stage = el("select", { ariaLabel: `Stage for ${lead.full_name ?? "lead"}` },
    ...STAGES.map((s) => el("option", { value: s, textContent: s, selected: s === lead.stage })));
  stage.onclick = (e) => e.stopPropagation();
  stage.onchange = () => changeStage(lead, stage);
  const row = el("tr", { className: lead.id === state.selected?.id ? "selected" : "" },
    el("td", {}, name, lead.is_repeat_contact ? el("span", { className: "tag", textContent: "Repeat" }) : null),
    el("td", {}, lead.phone ?? el("span", { className: "tag bad", title: lead.phone_raw ?? "", textContent: "Check number" })),
    el("td", {}, lead.budget ?? "-"),
    el("td", {}, lead.preferred_location ?? "-"),
    el("td", {}, lead.form_name),
    el("td", {}, ist(lead.submitted_at)),
    el("td", {}, stage));
  row.onclick = () => openLead(lead);
  return row;
}
async function changeStage(lead, select) {
  const before = lead.stage;
  lead.stage = select.value;
  select.blur();
  try {
    await api(`/rest/v1/leads?id=eq.${lead.id}`, { method: "PATCH", body: JSON.stringify({ stage: lead.stage }) });
  } catch (e) {
    lead.stage = before;
    $("connection").textContent = `Stage not saved: ${e.message}`;
  }
  renderLeads();
}

/* ---------- Conversation ---------- */

// A route is one way to reach a lead: WhatsApp by phone number, or one Telegram or Instagram chat.
const CHANNEL_NAMES = { whatsapp: "WhatsApp", telegram: "Telegram", instagram: "Instagram" };
const chatTitle = (chat) => chat.display_name ?? `${CHANNEL_NAMES[chat.channel]} user`;

function routesOf(lead) {
  const chats = state.chats.filter((c) => c.lead_id === lead.id || (c.phone && c.phone === lead.phone));
  return [
    ...(lead.phone ? [{ key: "whatsapp", channel: "whatsapp" }] : []),
    ...chats.map((chat) => ({ key: `chat-${chat.id}`, channel: chat.channel, chat })),
  ];
}
const draftKey = () => state.route?.chat ? state.route.key : `lead-${state.selected?.id}`; // a chat keeps its draft when it is linked
function keepDraft() { if (!$("chat").hidden) state.drafts[draftKey()] = $("text").value; }

/** Opens a lead's conversation. Without a route it picks the chat with the newest message, or else WhatsApp. */
async function openLead(lead, route) {
  const routes = routesOf(lead);
  const newest = routes.filter((r) => r.chat).sort((a, b) => new Date(b.chat.last_message_at) - new Date(a.chat.last_message_at))[0];
  await openChat(lead, route ?? newest ?? routes[0] ?? null);
}
async function openChat(lead, route) {
  keepDraft();
  state.selected = lead;
  state.route = route;
  state.messages = [];
  $("text").value = state.drafts[draftKey()] ?? "";
  $("send-error").textContent = "";
  $("chat").hidden = false;
  $("chat-name").textContent = lead ? lead.full_name ?? "No name" : chatTitle(route.chat);
  $("chat-phone").textContent = !lead ? route.chat.phone ?? `${CHANNEL_NAMES[route.channel]}, not linked to a lead`
    : lead.phone ?? `${lead.phone_raw ?? "No phone"} (not a valid number)`;
  $("answers-box").hidden = !lead;
  $("answers").replaceChildren(...Object.entries(lead?.answers ?? {}).flatMap(([k, v]) =>
    [el("dt", { textContent: label(k) }), el("dd", { textContent: v || "-" })]));
  renderRoutes();
  renderLinker();
  renderLeads();
  renderChat();
  await loadMessages().catch(showOffline);
}
function closeChat() {
  keepDraft();
  state.selected = state.route = null;
  $("chat").hidden = true;
  renderLeads();
}
function renderRoutes() {
  const routes = state.selected ? routesOf(state.selected) : [];
  $("routes").hidden = !routes.length;
  $("routes").replaceChildren(...routes.map((r) => {
    const button = el("button", {
      textContent: CHANNEL_NAMES[r.channel], title: r.chat ? chatTitle(r.chat) : state.selected.phone,
      onclick: () => openChat(state.selected, r),
    });
    button.setAttribute("aria-pressed", r.key === state.route?.key);
    return button;
  }));
}

/** Not linked: choose the lead. Linked by staff: allow undoing it. Linked by phone number: nothing to do. */
function renderLinker() {
  const chat = state.route?.chat;
  $("linker").hidden = !chat || !!state.selected;
  $("unlink").hidden = !chat || !state.selected || !!chat.phone;
  if ($("linker").hidden) return;
  $("link-lead").replaceChildren(el("option", { value: "", textContent: "Choose the lead" }),
    ...state.leads.map((l) => el("option", {
      value: l.id, textContent: [l.full_name ?? "No name", l.phone ?? l.phone_raw, l.preferred_location].filter(Boolean).join(", "),
    })));
}
async function linkChat(leadId) {
  const { route } = state;
  $("send-error").textContent = "";
  try {
    await api("/rest/v1/rpc/link_chat", { method: "POST", body: JSON.stringify({ p_chat_id: route.chat.id, p_lead_id: leadId }) });
  } catch (e) {
    $("send-error").textContent = `Link not saved: ${e.message}`;
    return;
  }
  await refresh();
  if (state.route !== route) return; // another chat was opened meanwhile
  const chat = state.chats.find((c) => c.id === route.chat.id) ?? route.chat;
  const lead = state.leads.find((l) => l.id === leadId) ?? null;
  await openChat(lead, { ...route, chat });
}
function renderUnlinked() {
  const chats = state.chats.filter((c) => !c.lead_id);
  $("unlinked").hidden = !chats.length;
  $("unlinked-chats").replaceChildren(...chats.map((chat) => el("button", {
    textContent: `${chatTitle(chat)} (${CHANNEL_NAMES[chat.channel]}, ${ist(chat.last_message_at)})`,
    onclick: () => openChat(null, { key: `chat-${chat.id}`, channel: chat.channel, chat }),
  })));
}

async function loadMessages() {
  const { route, selected: lead } = state;
  if (!route) return;
  const filter = route.chat ? `chat_id=eq.${route.chat.id}` : `channel=eq.whatsapp&phone=eq.${encodeURIComponent(lead.phone)}`;
  const rows = await api(`/rest/v1/messages?${filter}&order=created_at.desc&limit=200`);
  if (state.route !== route) return; // another chat was opened meanwhile
  const messages = rows.reverse();
  if (JSON.stringify(messages) === JSON.stringify(state.messages)) return renderWindow();
  state.messages = messages;
  renderChat();
}
function renderChat() {
  $("messages").replaceChildren(...(state.messages.length
    ? state.messages.map(bubble)
    : [el("p", { className: "muted", textContent: state.route ? "No messages yet." : "This lead can't be messaged." })]));
  $("messages").scrollTop = $("messages").scrollHeight;
  renderWindow();
}
function bubble(m) {
  const out = m.direction === "out";
  const retry = m.status === "failed" ? el("button", { textContent: "Retry", onclick: () => send(m.kind, m.body, m.id) }) : null;
  return el("div", { className: `msg ${out ? "out" : ""} ${m.status}` }, m.body,
    el("small", { textContent: ist(m.created_at) + (out ? `, ${m.status}` : "") }),
    m.error ? el("small", { className: "error", textContent: m.error }) : null, retry);
}
/** WhatsApp and Instagram allow free text for 24 hours after the lead's last message. Telegram has no limit. */
function renderWindow() {
  const channel = state.route?.channel;
  const last = state.messages.findLast((m) => m.direction === "in");
  const left = last ? new Date(last.created_at).getTime() + 24 * HOUR - Date.now() : 0;
  const open = channel === "telegram" || left > 0;
  $("composer").hidden = !channel || !open;
  $("template").hidden = channel !== "whatsapp" || open;
  $("text").placeholder = `Write a message on ${CHANNEL_NAMES[channel] ?? ""}`;
  $("window").textContent = !channel ? ""
    : channel === "telegram" ? "You can reply at any time."
    : open ? `Free replies open for ${left > HOUR ? Math.floor(left / HOUR) + " h" : Math.ceil(left / 60000) + " min"} more.`
    : channel === "whatsapp" ? "Send the template first. Free replies open once the lead answers."
    : "The 24-hour reply window is closed. You can reply once the lead writes again.";
}
async function send(kind, body, id = crypto.randomUUID()) {
  const { route, selected: lead } = state;
  $("send").disabled = $("template").disabled = true;
  $("send-error").textContent = "";
  try {
    await api("/functions/v1/send-message", {
      method: "POST",
      body: JSON.stringify({ id, channel: route.channel, lead_id: lead?.id, chat_id: route.chat?.id, kind, body }),
    });
    return true;
  } catch (e) {
    if (state.route === route) $("send-error").textContent = e.message;
    return false;
  } finally {
    $("send").disabled = $("template").disabled = false;
    await loadMessages().catch(showOffline);
  }
}

/* ---------- Health ---------- */

async function loadHealth() {
  const [jobs, failures, runs] = await Promise.all([
    api("/rest/v1/jobs?status=neq.done&order=created_at.desc&limit=100"),
    api("/rest/v1/job_failures?order=failed_at.desc&limit=50"),
    api("/rest/v1/reconcile_runs?finished_at=not.is.null&order=id.desc&limit=1"),
  ]);
  const problems = jobs.filter((j) => j.last_error).length;
  $("problems").hidden = !problems;
  $("problems").textContent = problems;
  const run = runs[0];
  const late = !run || Date.now() - new Date(run.finished_at) > CHECK_LATE_MS;
  $("last-run").className = late || run.error ? "error" : "";
  $("last-run").textContent = !run ? "Has not run yet."
    : `Last run ${ist(run.finished_at)} IST: ${run.forms_checked} forms, ${run.leads_seen} leads in Meta, ${run.missing_found} missing and queued.`
      + (run.error ? ` Error: ${run.error}` : "") + (late ? " This check is late." : "");
  $("jobs").replaceChildren(...(jobs.length ? jobs.map((j) => el("tr", {},
    el("td", {}, stepName(j.kind)), el("td", {}, j.key), el("td", {}, j.status), el("td", {}, String(j.attempts)),
    el("td", {}, j.status === "pending" ? ist(j.next_run_at) : "-"), el("td", { className: "wrap" }, j.last_error ?? "-"),
    el("td", {}, j.status === "processing" ? null : el("button", { textContent: "Retry now", onclick: () => retryJob(j.id) }))))
    : [emptyRow(7, "Nothing is waiting.")]));
  $("failures").replaceChildren(...(failures.length ? failures.map((f) => el("tr", {},
    el("td", {}, ist(f.failed_at)), el("td", {}, stepName(f.kind)), el("td", {}, f.key), el("td", {}, String(f.attempt)),
    el("td", { className: "wrap" }, f.error))) : [emptyRow(5, "No failures logged.")]));
}
const emptyRow = (span, text) => el("tr", {}, el("td", { colSpan: span, className: "muted", textContent: text }));
async function retryJob(id) {
  await api("/rest/v1/rpc/retry_job", { method: "POST", body: JSON.stringify({ p_job_id: id }) }).catch(showOffline);
  await refresh();
}

/* ---------- Page ---------- */

function showOffline(e) { $("connection").textContent = `Not updating: ${e.message}`; }

async function refresh() {
  if (!state.session) return showLogin();
  try {
    const [leads, chats] = await Promise.all([
      api("/rest/v1/leads?order=submitted_at.desc&limit=500"),
      api("/rest/v1/chats?order=last_message_at.desc&limit=500"),
      loadHealth(), loadMessages(),
    ]);
    if (JSON.stringify(chats) !== JSON.stringify(state.chats)) { state.chats = chats; renderUnlinked(); renderRoutes(); }
    if (JSON.stringify(leads) !== JSON.stringify(state.leads)) { state.leads = leads; renderLeads(); }
    $("empty").hidden || renderLeads();
    $("connection").textContent = "";
  } catch (e) {
    state.session ? showOffline(e) : showLogin();
  }
}
function showLogin() { $("app").hidden = true; $("login").hidden = false; }
async function start() {
  if (!state.session) return showLogin();
  $("login").hidden = true;
  $("app").hidden = false;
  renderLeads();
  await refresh();
}

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target, error = form.querySelector(".error");
  error.textContent = "";
  try {
    await signIn("password", { email: form.email.value, password: form.password.value });
    form.reset();
    await start();
  } catch (err) { error.textContent = err.message; }
};
$("signout").onclick = () => { saveSession(null); location.reload(); };
$("search").oninput = renderLeads;
$("close").onclick = closeChat;
$("linker").onsubmit = (e) => { e.preventDefault(); if ($("link-lead").value) linkChat(Number($("link-lead").value)); };
$("unlink").onclick = () => linkChat(null);
$("template").onclick = () => send("template", "");
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("text").value.trim(), { route } = state;
  if (!text || $("send").disabled) return;
  $("text").value = "";
  // A failed message stays in the chat with a Retry button. If it was never saved, give the text back.
  if (!(await send("text", text)) && state.route === route && !$("text").value
      && !state.messages.some((m) => m.status === "failed" && m.body === text)) $("text").value = text;
};
$("text").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); } };
for (const tab of document.querySelectorAll("nav button")) {
  tab.onclick = () => {
    for (const t of document.querySelectorAll("nav button")) t === tab ? t.setAttribute("aria-current", "page") : t.removeAttribute("aria-current");
    for (const v of ["leads", "health"]) $(v).hidden = v !== tab.dataset.view;
  };
}
(async function loop() {
  if (!document.hidden && state.session && !$("app").hidden) await refresh();
  setTimeout(loop, REFRESH_MS);
})();
start();
