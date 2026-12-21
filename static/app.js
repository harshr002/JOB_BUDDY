/* Job Search Tracker: front end (vanilla JS + Chart.js) */

const STATUSES = ["Applied", "Screening", "Interview", "Offer", "Rejected", "Ghosted", "Withdrawn"];
const MOCK_KINDS = ["Technical", "Coding", "System design", "Behavioral", "HR", "Case study", "Presentation"];
const MOCK_STATUSES = ["Scheduled", "Done", "Cancelled"];
const PALETTE = ["#6366f1", "#0ea5e9", "#f59e0b", "#10b981", "#ef4444", "#94a3b8", "#8b5cf6"];

const state = {
  user: null, tab: "dashboard", authMode: "login",
  apps: [], topics: [], sessions: [], mocks: [], settings: {}, stats: null,
  filter: { q: "", status: "" }, charts: [],
};

/* ---------- helpers ---------- */
const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));
const pad = (n) => String(n).padStart(2, "0");
function localISO(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function localNow() { const d = new Date(); return `${localISO(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
const todayStr = () => localISO();
function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
const fmtHours = (h) => `${Number(h || 0).toFixed(1)}h`;
const fmtMin = (m) => (m >= 60 ? `${(m / 60).toFixed(1)}h` : `${m} min`);
function fmtDateTime(s) {
  return new Date(s).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function fmtDay(s) { return new Date(s + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }); }
const bar = (pct) => `<div class="bar"><span style="width:${Math.max(0, Math.min(100, pct || 0))}%"></span></div>`;
const kpi = (label, value, sub = "") =>
  `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${esc(sub)}</div></div>`;
function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? esc(u) : "#"; }

function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (bad ? " bad" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add("hidden"), 2600);
}

async function api(path, { method = "GET", body } = {}) {
  const opts = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* non-JSON response */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

/* ---------- auth ---------- */
function showAuth() {
  $("#app").classList.add("hidden");
  $("#auth").classList.remove("hidden");
}

function updateAuthUI() {
  const login = state.authMode === "login";
  $("#authHint").textContent = login ? "Sign in to your tracker" : "Create your account (password min. 8 characters)";
  $("#authSubmit").textContent = login ? "Sign in" : "Create account";
  $("#authToggle").textContent = login ? "Create an account" : "I already have an account";
  $("#authError").textContent = "";
}

async function startApp() {
  $("#auth").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#whoami").textContent = state.user.username;
  await refresh();
}

async function logout() {
  try { await api("/api/logout", { method: "POST" }); } catch (_) { /* ignore */ }
  state.user = null;
  showAuth();
}

$("#authToggle").addEventListener("click", () => {
  state.authMode = state.authMode === "login" ? "register" : "login";
  updateAuthUI();
});

$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    state.user = await api(state.authMode === "login" ? "/api/login" : "/api/register", {
      method: "POST",
      body: { username: f.get("username"), password: f.get("password") },
    });
    e.target.reset();
    await startApp();
  } catch (err) {
    $("#authError").textContent = err.message;
  }
});

$("#logoutBtn").addEventListener("click", logout);

/* ---------- data + rendering ---------- */
async function refresh() {
  const [apps, topics, sessions, mocks, settings, stats] = await Promise.all([
    api("/api/applications"),
    api("/api/topics"),
    api("/api/study-sessions"),
    api("/api/mocks"),
    api("/api/settings"),
    api(`/api/stats?today=${todayStr()}&now=${localNow()}`),
  ]);
  Object.assign(state, { apps, topics, sessions, mocks, settings, stats });
  render();
}

async function afterChange(msg) {
  try {
    await refresh();
    if (msg) toast(msg);
  } catch (err) {
    toast(err.message, true);
  }
}

const RENDERERS = {
  dashboard: renderDashboard,
  applications: renderApplications,
  study: renderStudy,
  mocks: renderMocks,
  settings: renderSettings,
};

function render() {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
  destroyCharts();
  RENDERERS[state.tab]($("#view"));
  drawCharts();
}

$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest(".tab");
  if (!b) return;
  state.tab = b.dataset.tab;
  render();
});

/* ---------- dashboard ---------- */
function renderDashboard(view) {
  const s = state.stats, st = s.study, m = s.mocks, today = todayStr();
  const followUps = state.apps.filter((a) => a.status === "Applied" && daysBetween(a.applied_on, today) >= 10);
  const steps = state.apps
    .filter((a) => a.next_step_on && a.next_step_on >= today)
    .sort((a, b) => a.next_step_on.localeCompare(b.next_step_on));

  const todo = [];
  if (m.overdue) todo.push(`Update ${m.overdue} mock interview(s) that are past their time but still marked Scheduled.`);
  if (followUps.length) todo.push(`Follow up on ${followUps.length} application(s) with no reply after 10+ days.`);
  steps.slice(0, 3).forEach((a) => todo.push(`${a.next_step_on}: next step for ${a.company} (${a.role}).`));
  if (m.next) todo.push(`Prepare for your ${m.next.kind} mock on ${fmtDateTime(m.next.scheduled_at)}.`);
  if (st.today_minutes === 0) todo.push("Log today's study session. Even 20 minutes counts.");
  if (!todo.length) todo.push("You're all caught up. Apply to a new role or add a study session.");

  view.innerHTML = `
    <section class="kpis">
      ${kpi("Applied", s.applied, `Goal: ${s.applications_goal}`)}
      ${kpi("Responded", s.responded, `${s.response_rate}% response rate`)}
      ${kpi("Interviews", s.interviews, `${s.offers} offer(s) · ${s.rejected} rejected`)}
      ${kpi("Study done", fmtHours(st.done_hours), `${fmtHours(st.left_hours)} left of ${fmtHours(st.goal_hours)}`)}
      ${kpi("Mocks done", m.done, `${m.scheduled} scheduled${m.avg_score ? ` · avg ${m.avg_score}/10` : ""}`)}
      ${kpi("Study streak", `${st.streak_days} d`, `${fmtMin(st.today_minutes)} logged today`)}
    </section>

    <section class="grid2">
      <div class="card">
        <h3>Application goal</h3>
        ${bar(s.applications_goal_percent)}
        <p class="muted">${s.applied} of ${s.applications_goal} applications · ${s.avg_response_days ?? "–"} avg days to a reply</p>
        <h3>Study goal</h3>
        ${bar(st.percent)}
        <p class="muted">${fmtHours(st.done_hours)} done · ${fmtHours(st.left_hours)} left</p>
      </div>
      <div class="card">
        <h3>Next mock interview</h3>
        ${m.next
          ? `<div class="big">${esc(m.next.kind)}${m.next.company ? " · " + esc(m.next.company) : ""}</div>
             <div class="muted">${fmtDateTime(m.next.scheduled_at)}${m.next.interviewer ? " · with " + esc(m.next.interviewer) : ""}</div>`
          : `<p class="muted">Nothing scheduled yet. Book one in the Mock interviews tab.</p>`}
        <h3 style="margin-top:16px">To do now</h3>
        <ul class="todo">${todo.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      </div>
    </section>

    <section class="grid3">
      <div class="card"><h3>Applications per week</h3><canvas id="cWeek"></canvas></div>
      <div class="card"><h3>Status breakdown</h3><canvas id="cStatus"></canvas></div>
      <div class="card"><h3>Study hours, last 14 days</h3><canvas id="cStudy"></canvas></div>
    </section>

    <section class="grid2">
      <div class="card">
        <h3>Mock interview scores</h3>
        ${m.score_trend.length ? `<canvas id="cMock"></canvas>` : `<p class="muted">Scores show up after you mark a mock Done with a score.</p>`}
      </div>
      <div class="card">
        <h3>Upcoming mocks</h3>
        ${m.upcoming.length
          ? `<ul class="list">${m.upcoming.slice(0, 5).map((x) =>
              `<li><strong>${fmtDateTime(x.scheduled_at)}</strong> ${esc(x.kind)}${x.company ? " · " + esc(x.company) : ""}</li>`).join("")}</ul>`
          : `<p class="muted">No upcoming mocks.</p>`}
      </div>
    </section>`;
}

/* ---------- applications ---------- */
function filteredApps() {
  const q = state.filter.q.toLowerCase().trim();
  return state.apps.filter((a) =>
    (!state.filter.status || a.status === state.filter.status) &&
    (!q || `${a.company} ${a.role} ${a.location} ${a.source}`.toLowerCase().includes(q)));
}

function appRow(a) {
  const days = daysBetween(a.applied_on, todayStr());
  return `<tr>
    <td><strong>${esc(a.company)}</strong>${a.location ? `<div class="muted small">${esc(a.location)}</div>` : ""}</td>
    <td>${a.job_url ? `<a href="${safeUrl(a.job_url)}" target="_blank" rel="noopener">${esc(a.role)}</a>` : esc(a.role)}</td>
    <td>${esc(a.applied_on)}</td>
    <td>${days}</td>
    <td><select class="status-select" data-status-id="${a.id}">${STATUSES.map((s) => `<option ${s === a.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
    <td>${esc(a.next_step_on || "–")}</td>
    <td class="actions">
      <button class="btn small" data-action="edit-app" data-id="${a.id}">Edit</button>
      <button class="btn small danger" data-action="del-app" data-id="${a.id}">Delete</button>
    </td>
  </tr>`;
}

function renderApplications(view) {
  view.innerHTML = `
    <div class="toolbar">
      <h2>Applications <span class="muted">(${state.apps.length})</span></h2>
      <div class="toolbar-right">
        <input id="appSearch" type="search" placeholder="Search company, role…" value="${esc(state.filter.q)}">
        <select id="appStatusFilter">
          <option value="">All statuses</option>
          ${STATUSES.map((s) => `<option ${state.filter.status === s ? "selected" : ""}>${s}</option>`).join("")}
        </select>
        <button class="btn" data-action="export">Export CSV</button>
        <button class="btn primary" data-action="add-app">+ Add application</button>
      </div>
    </div>
    <div class="card table-wrap">
      <table>
        <thead><tr><th>Company</th><th>Role</th><th>Applied</th><th>Days ago</th><th>Status</th><th>Next step</th><th></th></tr></thead>
        <tbody id="appRows"></tbody>
      </table>
    </div>`;
  paintAppRows();
}

function paintAppRows() {
  const tb = $("#appRows");
  if (!tb) return;
  const rows = filteredApps();
  tb.innerHTML = rows.length
    ? rows.map(appRow).join("")
    : `<tr><td colspan="7" class="muted center">${state.apps.length ? "No matches." : "No applications yet. Click “+ Add application”."}</td></tr>`;
}

function appForm(a = null) {
  const isNew = !a;
  openForm({
    title: isNew ? "Add application" : `Edit: ${a.company}`,
    values: a || { applied_on: todayStr(), status: "Applied" },
    fields: [
      { name: "company", label: "Company", required: true },
      { name: "role", label: "Role / title", required: true },
      { name: "location", label: "Location", placeholder: "Remote, City…" },
      { name: "source", label: "Where you applied", placeholder: "LinkedIn, referral, company site…" },
      { name: "applied_on", label: "Applied on", type: "date", required: true },
      { name: "status", label: "Status", type: "select", options: STATUSES },
      { name: "responded_on", label: "Reply date", type: "date" },
      { name: "next_step_on", label: "Next step date", type: "date" },
      { name: "job_url", label: "Job link", type: "url", full: true, placeholder: "https://…" },
      { name: "salary", label: "Salary / range", placeholder: "e.g. 90k–110k" },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
    onSubmit: (d) => (isNew
      ? api("/api/applications", { method: "POST", body: d })
      : api(`/api/applications/${a.id}`, { method: "PUT", body: d })),
  });
}

/* ---------- study ---------- */
function topicForm(t = null) {
  const isNew = !t;
  openForm({
    title: isNew ? "Add study topic" : `Edit: ${t.name}`,
    values: t || { target_hours: 10 },
    fields: [
      { name: "name", label: "Topic", required: true, placeholder: "e.g. System design" },
      { name: "target_hours", label: "Target hours", type: "number", step: "0.5", min: 0, required: true },
    ],
    onSubmit: (d) => (isNew
      ? api("/api/topics", { method: "POST", body: d })
      : api(`/api/topics/${t.id}`, { method: "PUT", body: d })),
  });
}

function sessionForm() {
  openForm({
    title: "Log study session",
    values: { studied_on: todayStr(), minutes: 60 },
    fields: [
      { name: "topic_id", label: "Topic", type: "select", options: [["", "No topic"], ...state.topics.map((t) => [t.id, t.name])] },
      { name: "studied_on", label: "Date", type: "date", required: true },
      { name: "minutes", label: "Minutes", type: "number", min: 1, max: 1440, required: true },
      { name: "notes", label: "What you covered", type: "textarea", full: true },
    ],
    onSubmit: (d) => api("/api/study-sessions", { method: "POST", body: d }),
  });
}

function renderStudy(view) {
  const st = state.stats.study;
  const topicName = (id) => (state.topics.find((t) => t.id === id) || {}).name || "–";
  const recent = [...state.sessions]
    .sort((a, b) => b.studied_on.localeCompare(a.studied_on) || b.id - a.id)
    .slice(0, 30);

  view.innerHTML = `
    <div class="toolbar">
      <h2>Study</h2>
      <div class="toolbar-right">
        <button class="btn" data-action="add-topic">+ Topic</button>
        <button class="btn primary" data-action="log-study">+ Log session</button>
      </div>
    </div>
    <section class="kpis">
      ${kpi("Done", fmtHours(st.done_hours), `of ${fmtHours(st.goal_hours)} goal`)}
      ${kpi("Left to go", fmtHours(st.left_hours), `${st.percent}% complete`)}
      ${kpi("This week", fmtMin(st.week_minutes), "last 7 days")}
      ${kpi("Streak", `${st.streak_days} day(s)`, `${fmtMin(st.today_minutes)} logged today`)}
    </section>
    <section class="grid2">
      <div class="card">
        <h3>Topics</h3>
        ${st.topics.length
          ? st.topics.map((t) => `
            <div class="topic">
              <div class="row-between">
                <strong>${esc(t.name)}</strong>
                <span class="muted">${fmtHours(t.done_hours)} / ${fmtHours(t.target_hours)} · <b>${fmtHours(t.left_hours)} left</b></span>
              </div>
              ${bar(t.percent)}
              <div class="row-end">
                <button class="btn small" data-action="edit-topic" data-id="${t.id}">Edit</button>
                <button class="btn small danger" data-action="del-topic" data-id="${t.id}">Delete</button>
              </div>
            </div>`).join("")
          : `<p class="muted">Add topics (DSA, system design, SQL…) with target hours to see what's left.</p>`}
      </div>
      <div class="card">
        <h3>Hours per topic</h3>
        ${st.topics.length ? `<canvas id="cTopics"></canvas>` : `<p class="muted">The chart appears once you have topics.</p>`}
      </div>
    </section>
    <div class="card table-wrap">
      <h3>Recent sessions</h3>
      <table>
        <thead><tr><th>Date</th><th>Topic</th><th>Time</th><th>Covered</th><th></th></tr></thead>
        <tbody>${recent.length
          ? recent.map((s) => `<tr>
              <td>${esc(s.studied_on)}</td><td>${esc(topicName(s.topic_id))}</td><td>${fmtMin(s.minutes)}</td>
              <td>${esc(s.notes)}</td>
              <td class="actions"><button class="btn small danger" data-action="del-session" data-id="${s.id}">Delete</button></td>
            </tr>`).join("")
          : `<tr><td colspan="5" class="muted center">No sessions logged yet.</td></tr>`}</tbody>
      </table>
    </div>`;
}

/* ---------- mock interviews ---------- */
function mockForm(m = null) {
  const isNew = !m;
  openForm({
    title: isNew ? "Schedule mock interview" : "Update mock interview",
    values: m || { scheduled_at: `${todayStr()}T18:00`, kind: "Technical", status: "Scheduled" },
    fields: [
      { name: "scheduled_at", label: "Date & time", type: "datetime-local", required: true },
      { name: "kind", label: "Type", type: "select", options: MOCK_KINDS },
      { name: "company", label: "Company / practice", placeholder: "Target company or a practice partner" },
      { name: "interviewer", label: "Interviewer", placeholder: "Friend, coach, peer…" },
      { name: "status", label: "Status", type: "select", options: MOCK_STATUSES },
      { name: "score", label: "Score (1–10)", type: "number", min: 1, max: 10 },
      { name: "feedback", label: "Feedback received", type: "textarea", full: true },
      { name: "notes", label: "What to improve", type: "textarea", full: true },
    ],
    onSubmit: (d) => (isNew
      ? api("/api/mocks", { method: "POST", body: d })
      : api(`/api/mocks/${m.id}`, { method: "PUT", body: d })),
  });
}

function renderMocks(view) {
  const m = state.stats.mocks;
  const now = localNow();
  const all = [...state.mocks].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
  const actions = (x) => `
    ${x.status === "Scheduled" ? `<button class="btn small primary" data-action="done-mock" data-id="${x.id}">Mark done</button>` : ""}
    <button class="btn small" data-action="edit-mock" data-id="${x.id}">Edit</button>
    <button class="btn small danger" data-action="del-mock" data-id="${x.id}">Delete</button>`;

  view.innerHTML = `
    <div class="toolbar">
      <h2>Mock interviews</h2>
      <div class="toolbar-right"><button class="btn primary" data-action="add-mock">+ Schedule mock</button></div>
    </div>
    <section class="kpis">
      ${kpi("Done", m.done, `${m.scheduled} still scheduled`)}
      ${kpi("Average score", m.avg_score ?? "–", "out of 10")}
      ${kpi("Upcoming", m.upcoming.length, "booked ahead")}
      ${kpi("Needs update", m.overdue, "past time, still Scheduled")}
    </section>
    <section class="grid2">
      <div class="card">
        <h3>Upcoming schedule</h3>
        ${m.upcoming.length
          ? m.upcoming.map((x) => `
            <div class="upcoming">
              <div><strong>${fmtDateTime(x.scheduled_at)}</strong>
                <div class="muted">${esc(x.kind)}${x.company ? " · " + esc(x.company) : ""}${x.interviewer ? " · " + esc(x.interviewer) : ""}</div></div>
              <div class="actions">${actions(x)}</div>
            </div>`).join("")
          : `<p class="muted">Nothing scheduled. Click “+ Schedule mock”.</p>`}
      </div>
      <div class="card">
        <h3>Score trend</h3>
        ${m.score_trend.length ? `<canvas id="cMock"></canvas>` : `<p class="muted">Mark a mock done with a score to see your trend.</p>`}
      </div>
    </section>
    <div class="card table-wrap">
      <h3>All mocks</h3>
      <table>
        <thead><tr><th>When</th><th>Type</th><th>Company</th><th>Interviewer</th><th>Status</th><th>Score</th><th>Feedback</th><th></th></tr></thead>
        <tbody>${all.length
          ? all.map((x) => `<tr class="${x.status === "Scheduled" && x.scheduled_at < now ? "overdue" : ""}">
              <td>${fmtDateTime(x.scheduled_at)}</td><td>${esc(x.kind)}</td><td>${esc(x.company || "–")}</td>
              <td>${esc(x.interviewer || "–")}</td><td>${esc(x.status)}</td><td>${x.score ?? "–"}</td>
              <td class="clip">${esc(x.feedback || "")}</td>
              <td class="actions">${actions(x)}</td>
            </tr>`).join("")
          : `<tr><td colspan="8" class="muted center">No mock interviews yet.</td></tr>`}</tbody>
      </table>
    </div>`;
}

/* ---------- settings ---------- */
function renderSettings(view) {
  const s = state.settings;
  view.innerHTML = `
    <div class="toolbar"><h2>Settings</h2></div>
    <div class="grid2">
      <form id="goalsForm" class="card form-grid">
        <h3 class="full">Goals</h3>
        <label><span>Total study goal (hours)</span>
          <input name="study_goal_hours" type="number" min="0" step="1" value="${esc(s.study_goal_hours)}"></label>
        <label><span>Applications goal</span>
          <input name="applications_goal" type="number" min="0" step="1" value="${esc(s.applications_goal)}"></label>
        <div class="full"><button class="btn primary" type="submit">Save goals</button></div>
      </form>
      <form id="pwForm" class="card form-grid">
        <h3 class="full">Change password</h3>
        <label class="full"><span>Current password</span><input name="current_password" type="password" required></label>
        <label class="full"><span>New password (min. 8 characters)</span><input name="new_password" type="password" minlength="8" required></label>
        <div class="full"><button class="btn primary" type="submit">Update password</button></div>
      </form>
    </div>
    <div class="card">
      <h3>Your data</h3>
      <p class="muted">Download every application as a CSV file you can open in Excel or Google Sheets.</p>
      <div class="toolbar-right">
        <button class="btn" data-action="export">Download applications CSV</button>
        <button class="btn danger" data-action="logout">Log out</button>
      </div>
    </div>`;
}

/* ---------- charts ---------- */
function destroyCharts() {
  state.charts.forEach((c) => c.destroy());
  state.charts = [];
}

function drawCharts() {
  if (typeof Chart === "undefined") return; // Chart.js CDN unreachable: the rest of the app still works
  const s = state.stats;
  const grid = { color: "rgba(127,127,127,.15)" };
  const add = (id, cfg) => {
    const el = document.getElementById(id);
    if (el) state.charts.push(new Chart(el, cfg));
  };
  add("cWeek", {
    type: "bar",
    data: {
      labels: s.weekly_applications.map((w) => fmtDay(w.week)),
      datasets: [{ label: "Applications", data: s.weekly_applications.map((w) => w.count), backgroundColor: "#6366f1", borderRadius: 6 }],
    },
    options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid }, x: { grid: { display: false } } } },
  });
  add("cStatus", {
    type: "doughnut",
    data: { labels: STATUSES, datasets: [{ data: STATUSES.map((k) => s.status_counts[k] || 0), backgroundColor: PALETTE, borderWidth: 0 }] },
    options: { cutout: "60%", plugins: { legend: { position: "bottom" } } },
  });
  add("cStudy", {
    type: "bar",
    data: {
      labels: s.study.daily.map((d) => fmtDay(d.date)),
      datasets: [{ label: "Hours", data: s.study.daily.map((d) => d.hours), backgroundColor: "#10b981", borderRadius: 4 }],
    },
    options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid }, x: { grid: { display: false } } } },
  });
  add("cMock", {
    type: "line",
    data: {
      labels: s.mocks.score_trend.map((x) => fmtDay(x.date)),
      datasets: [{ label: "Score", data: s.mocks.score_trend.map((x) => x.score), borderColor: "#f59e0b", backgroundColor: "rgba(245,158,11,.2)", fill: true, tension: 0.3 }],
    },
    options: { plugins: { legend: { display: false } }, scales: { y: { min: 0, max: 10, grid }, x: { grid: { display: false } } } },
  });
  add("cTopics", {
    type: "bar",
    data: {
      labels: s.study.topics.map((t) => t.name),
      datasets: [
        { label: "Done (h)", data: s.study.topics.map((t) => t.done_hours), backgroundColor: "#10b981" },
        { label: "Left (h)", data: s.study.topics.map((t) => t.left_hours), backgroundColor: "rgba(148,163,184,.4)" },
      ],
    },
    options: {
      indexAxis: "y",
      scales: { x: { stacked: true, grid }, y: { stacked: true, grid: { display: false } } },
      plugins: { legend: { position: "bottom" } },
    },
  });
}

/* ---------- shared form modal ---------- */
let activeForm = null;

function fieldHtml(f, value) {
  const val = value ?? f.default ?? "";
  const req = f.required ? "required" : "";
  let input;
  if (f.type === "textarea") {
    input = `<textarea name="${f.name}" rows="3">${esc(val)}</textarea>`;
  } else if (f.type === "select") {
    input = `<select name="${f.name}">${f.options.map((o) => {
      const [ov, ol] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(ov)}" ${String(ov) === String(val) ? "selected" : ""}>${esc(ol)}</option>`;
    }).join("")}</select>`;
  } else {
    const attrs = [
      f.step ? `step="${f.step}"` : "",
      f.min !== undefined ? `min="${f.min}"` : "",
      f.max !== undefined ? `max="${f.max}"` : "",
      f.placeholder ? `placeholder="${esc(f.placeholder)}"` : "",
    ].join(" ");
    input = `<input name="${f.name}" type="${f.type || "text"}" value="${esc(val)}" ${attrs}>`;
  }
  return `<label class="${f.full ? "full" : ""}"><span>${esc(f.label)}${f.required ? " *" : ""}</span>${input.replace("<input ", `<input ${req} `).replace("<textarea ", `<textarea ${req} `)}</label>`;
}

function openForm({ title, fields, values = {}, onSubmit }) {
  activeForm = { fields, onSubmit };
  $("#modalTitle").textContent = title;
  $("#modalFields").innerHTML = fields.map((f) => fieldHtml(f, values[f.name])).join("");
  $("#modalError").textContent = "";
  $("#modal").classList.remove("hidden");
  const first = $("#modalFields input, #modalFields select, #modalFields textarea");
  if (first) first.focus();
}

function closeModal() {
  $("#modal").classList.add("hidden");
  activeForm = null;
}

$("#modalClose").addEventListener("click", closeModal);
$("#modalCancel").addEventListener("click", closeModal);
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });

$("#modalForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeForm) return;
  const body = {};
  for (const f of activeForm.fields) body[f.name] = e.target.elements[f.name].value;
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await activeForm.onSubmit(body);
    closeModal();
    await afterChange("Saved");
  } catch (err) {
    $("#modalError").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- clicks, changes and form submits inside the main view ---------- */
const view = $("#view");

view.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const act = btn.dataset.action;
  const id = Number(btn.dataset.id);
  const del = async (path, question) => {
    if (!confirm(question)) return;
    await api(path, { method: "DELETE" });
    await afterChange("Deleted");
  };
  try {
    switch (act) {
      case "add-app": return appForm();
      case "edit-app": return appForm(state.apps.find((a) => a.id === id));
      case "del-app": return await del(`/api/applications/${id}`, "Delete this application?");
      case "add-topic": return topicForm();
      case "edit-topic": return topicForm(state.topics.find((t) => t.id === id));
      case "del-topic": return await del(`/api/topics/${id}`, "Delete this topic? Its logged sessions stay, just unassigned.");
      case "log-study": return sessionForm();
      case "del-session": return await del(`/api/study-sessions/${id}`, "Delete this study session?");
      case "add-mock": return mockForm();
      case "edit-mock": return mockForm(state.mocks.find((m) => m.id === id));
      case "done-mock": return mockForm({ ...state.mocks.find((m) => m.id === id), status: "Done" });
      case "del-mock": return await del(`/api/mocks/${id}`, "Delete this mock interview?");
      case "export": window.location.href = "/api/export/applications.csv"; return;
      case "logout": return await logout();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

view.addEventListener("input", (e) => {
  if (e.target.id === "appSearch") {
    state.filter.q = e.target.value;
    paintAppRows();
  }
});

view.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "appStatusFilter") {
    state.filter.status = t.value;
    paintAppRows();
    return;
  }
  if (t.dataset.statusId) {
    try {
      await api(`/api/applications/${t.dataset.statusId}`, { method: "PUT", body: { status: t.value } });
      await afterChange(`Status set to ${t.value}`);
    } catch (err) {
      toast(err.message, true);
    }
  }
});

view.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  try {
    if (form.id === "goalsForm") {
      state.settings = await api("/api/settings", { method: "PUT", body: Object.fromEntries(new FormData(form)) });
      await afterChange("Goals saved");
    } else if (form.id === "pwForm") {
      await api("/api/password", { method: "POST", body: Object.fromEntries(new FormData(form)) });
      form.reset();
      toast("Password updated");
    }
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------- start ---------- */
(async function init() {
  updateAuthUI();
  let user = null;
  try { user = await api("/api/me"); } catch (_) { /* not logged in */ }
  if (user) {
    state.user = user;
    try { await startApp(); } catch (err) { toast(err.message, true); }
  } else {
    showAuth();
  }
})();
