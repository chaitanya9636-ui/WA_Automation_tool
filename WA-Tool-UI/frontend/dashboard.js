"use strict";

const API = window.CONFIG.API_BASE_URL;

// ── AUTH GUARD ────────────────────────────────────────────
const WA_TOKEN = localStorage.getItem("wa_token");
const WA_USER  = localStorage.getItem("wa_user");
if (!WA_TOKEN) window.location.href = "login.html";

function logout() {
  localStorage.removeItem("wa_token");
  localStorage.removeItem("wa_user");
  window.location.href = "login.html";
}

// ── FIXED SYSTEM COLUMNS ──────────────────────────────────
const FIXED_HEAD = [
  { key: "sent_at",         label: "Date"     },
  { key: "sender_number",   label: "Sender"   },
  { key: "receiver_number", label: "Receiver" },
];
const FIXED_TAIL = [
  { key: "status",          label: "Status"   },
  { key: "message",         label: "Message"  },
  { key: "excel_filename",  label: "File"     },
];
const SYSTEM_KEYS = new Set([
  "_id","username","sent_at","sender_number","receiver_number",
  "status","message","excel_filename"
]);

// ── STATE ─────────────────────────────────────────────────
let historyData    = [];
let fileGroups     = {};       // { "Book1.xlsx": [rows…], … }
let fileColMap     = {};       // { "Book1.xlsx": [{key,label}…], "__all__": […] }
let selectedFile   = "__all__";
let activeCols     = [];
let hSortKey       = "sent_at";
let hSortAsc       = false;
let hMode          = "all";
let dateMode       = "daily";
let dateFrom       = null;
let dateTo         = null;
let currentPage    = 1;
const PAGE_SIZE    = 15;

// ── INIT ──────────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", async () => {
  injectUserChip();
  initDateFilter();
  await loadStats();
  await loadSenders();
  await fetchHistory();
});

// ── USER CHIP ─────────────────────────────────────────────
function injectUserChip() {
  const metaEl = document.getElementById("header-meta");
  if (!metaEl) return;
  metaEl.outerHTML = `
    <span class="topbar-file-chip" id="header-meta" style="color:rgba(255,255,255,0.7);">
      👤 ${WA_USER || "User"}
    </span>
    <button onclick="logout()" style="
      padding:5px 12px;border:1.5px solid rgba(255,255,255,0.25);
      border-radius:6px;background:rgba(255,255,255,0.08);
      font-family:'Inter',sans-serif;font-size:12px;font-weight:600;
      color:rgba(255,255,255,0.7);cursor:pointer;transition:all 0.14s;"
      onmouseover="this.style.background='rgba(255,255,255,0.18)'"
      onmouseout="this.style.background='rgba(255,255,255,0.08)'">
      Logout →
    </button>`;
}

// ── DATE FILTER ───────────────────────────────────────────
function initDateFilter() {
  const today = todayStr();
  document.getElementById("daily-input").value   = today;
  document.getElementById("weekly-input").value  = toWeekStr(new Date());
  document.getElementById("monthly-input").value = toMonthStr(new Date());
  onDateModeChange();
}

function onDateModeChange() {
  dateMode = document.getElementById("date-mode-select").value;
  document.getElementById("daily-panel").style.display   = dateMode === "daily"   ? "flex" : "none";
  document.getElementById("weekly-panel").style.display  = dateMode === "weekly"  ? "flex" : "none";
  document.getElementById("monthly-panel").style.display = dateMode === "monthly" ? "flex" : "none";
  applyDateFilter();
}

function applyDateFilter() {
  dateMode = document.getElementById("date-mode-select").value;
  if (dateMode === "all") {
    dateFrom = null; dateTo = null;
    document.getElementById("date-label").textContent = "All messages";
  } else if (dateMode === "daily") {
    const val = document.getElementById("daily-input").value;
    if (!val) { dateFrom = null; dateTo = null; return; }
    dateFrom = new Date(val + "T00:00:00");
    dateTo   = new Date(val + "T23:59:59");
    document.getElementById("date-label").textContent =
      "📅 " + dateFrom.toLocaleDateString("en-IN", { weekday:"long", day:"2-digit", month:"long", year:"numeric" });
  } else if (dateMode === "weekly") {
    const val = document.getElementById("weekly-input").value;
    if (!val) { dateFrom = null; dateTo = null; return; }
    const { from, to } = weekRangeFromISO(val);
    dateFrom = from; dateTo = to;
    const fmt = d => d.toLocaleDateString("en-IN", { day:"2-digit", month:"short", year:"numeric" });
    document.getElementById("date-label").textContent = "📅 Week: " + fmt(from) + " → " + fmt(to);
  } else if (dateMode === "monthly") {
    const val = document.getElementById("monthly-input").value;
    if (!val) { dateFrom = null; dateTo = null; return; }
    const [yr, mo] = val.split("-").map(Number);
    dateFrom = new Date(yr, mo - 1, 1, 0, 0, 0);
    dateTo   = new Date(yr, mo, 0, 23, 59, 59);
    document.getElementById("date-label").textContent =
      "📅 " + dateFrom.toLocaleDateString("en-IN", { month:"long", year:"numeric" });
  }
  currentPage = 1;
  renderHistoryTable();
}

// ── DATE HELPERS ──────────────────────────────────────────
function todayStr() { return new Date().toISOString().slice(0, 10); }

function toWeekStr(d) {
  const jan4  = new Date(d.getFullYear(), 0, 4);
  const week1 = new Date(jan4);
  week1.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7));
  const week = Math.floor((d - week1) / 604800000) + 1;
  return `${d.getFullYear()}-W${String(week).padStart(2,"0")}`;
}
function toMonthStr(d) { return d.toISOString().slice(0, 7); }

function weekRangeFromISO(weekStr) {
  const [yr, wPart] = weekStr.split("-W");
  const year = parseInt(yr), week = parseInt(wPart);
  const jan4   = new Date(year, 0, 4);
  const monday = new Date(jan4);
  monday.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  monday.setHours(0,0,0,0); sunday.setHours(23,59,59,999);
  return { from: monday, to: sunday };
}

function parseBackendDate(raw) {
  if (!raw || raw === "—") return null;
  const cleaned = raw.replace(/\s*IST\s*$/i, "").trim();
  const m = cleaned.match(/(\d{1,2})\s+(\w+)\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (m) {
    let [, day, mon, yr, hr, min, ampm] = m;
    hr = parseInt(hr); min = parseInt(min);
    if (ampm.toUpperCase() === "PM" && hr !== 12) hr += 12;
    if (ampm.toUpperCase() === "AM" && hr === 12) hr = 0;
    const istMs = new Date(`${mon} ${day}, ${yr} ${String(hr).padStart(2,"0")}:${String(min).padStart(2,"0")}:00 UTC`).getTime();
    return new Date(istMs - (5.5 * 3600000));
  }
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? null : d;
}

function rowMatchesDate(row) {
  if (!dateFrom && !dateTo) return true;
  const d = parseBackendDate(row.sent_at);
  if (!d) return false;
  if (dateFrom && d < dateFrom) return false;
  if (dateTo   && d > dateTo)   return false;
  return true;
}

// ── FILE GROUP & COLUMN DETECTION ────────────────────────
function buildFileGroups(rows) {
  const groups  = {};
  const colSets = {};

  for (const row of rows) {
    const file = row.excel_filename || "__unknown__";
    if (!groups[file])  { groups[file] = []; colSets[file] = new Map(); }
    groups[file].push(row);
    for (const k of Object.keys(row)) {
      if (!SYSTEM_KEYS.has(k) && !colSets[file].has(k))
        colSets[file].set(k, toLabel(k));
    }
  }

  const colMap = {};
  for (const file of Object.keys(groups))
    colMap[file] = [...colSets[file].entries()].map(([key, label]) => ({ key, label }));

  // __all__ = union, deduped, in per-file order
  const allSeen = new Map();
  for (const file of Object.keys(colMap))
    for (const col of colMap[file])
      if (!allSeen.has(col.key)) allSeen.set(col.key, col.label);
  colMap["__all__"] = [...allSeen.entries()].map(([key, label]) => ({ key, label }));

  return { groups, colMap };
}

function toLabel(key) {
  return key
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, c => c.toUpperCase());
}

function buildActiveCols(customCols) {
  return [...FIXED_HEAD, ...customCols, ...FIXED_TAIL];
}

// ── FILE FILTER DROPDOWN ──────────────────────────────────
function renderFileDropdown() {
  const wrap = document.getElementById("file-filter-wrap");
  const sel  = document.getElementById("sel-file-type");
  if (!wrap || !sel) return;

  const files = Object.keys(fileGroups);
  if (files.length <= 1) { wrap.style.display = "none"; return; }

  wrap.style.display = "";
  sel.innerHTML = `<option value="__all__">📂 All Files (${historyData.length} rows)</option>`;
  for (const file of files) {
    const opt = document.createElement("option");
    opt.value = file;
    opt.textContent = `📄 ${file} (${fileGroups[file].length} rows)`;
    sel.appendChild(opt);
  }
  sel.value = selectedFile;
}

function onFileFilterChange() {
  selectedFile = document.getElementById("sel-file-type").value;
  currentPage  = 1;
  activeCols   = buildActiveCols(fileColMap[selectedFile] || fileColMap["__all__"] || []);
  renderTableHeaders();
  renderHistoryTable();
}

// ── STATS ─────────────────────────────────────────────────
async function loadStats() {
  try {
    const d = await apiFetch("/stats");
    document.getElementById("s-total").textContent     = d.total;
    document.getElementById("s-sent").textContent      = d.sent;
    document.getElementById("s-failed").textContent    = d.failed;
    document.getElementById("s-skipped").textContent   = d.skipped ?? 0;
    document.getElementById("s-senders").textContent   = d.senders;
    document.getElementById("s-receivers").textContent = d.receivers;
  } catch {
    toast("Cannot connect to API — is the backend running?", "error");
  }
}

function updateFilteredStats(rows) {
  document.getElementById("s-total").textContent     = rows.length;
  document.getElementById("s-sent").textContent      = rows.filter(r => r.status === "sent").length;
  document.getElementById("s-failed").textContent    = rows.filter(r => r.status === "failed").length;
  document.getElementById("s-skipped").textContent   = rows.filter(r => r.status === "skipped").length;
  document.getElementById("s-senders").textContent   = new Set(rows.map(r => r.sender_number).filter(Boolean)).size;
  document.getElementById("s-receivers").textContent = new Set(rows.map(r => r.receiver_number).filter(Boolean)).size;
}

// ── SENDERS DROPDOWN ──────────────────────────────────────
async function loadSenders() {
  try {
    const d = await apiFetch("/senders");
    const sel = document.getElementById("sel-sender");
    sel.innerHTML = '<option value="">— select —</option>';
    d.senders.forEach(s => addOpt(sel, s));
  } catch { /* silent */ }
}

async function onSenderChange() {
  const sender = document.getElementById("sel-sender").value;
  const sel    = document.getElementById("sel-receiver");
  sel.innerHTML = '<option value="">— select —</option>';
  if (!sender) return;
  try {
    const d = await apiFetch(`/receivers/${sender}`);
    d.receivers.forEach(r => addOpt(sel, r));
  } catch { /* silent */ }
}

// ── VIEW MODE ─────────────────────────────────────────────
function setHistoryMode(mode, btn) {
  hMode = mode;
  document.querySelectorAll(".view-tabs .view-tab").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  document.getElementById("fg-sender").style.display   = (mode === "sender"   || mode === "conversation") ? "" : "none";
  document.getElementById("fg-receiver").style.display = (mode === "receiver" || mode === "conversation") ? "" : "none";
}

// ── FETCH ─────────────────────────────────────────────────
async function fetchHistory() {
  showLoading();
  try {
    const sender   = document.getElementById("sel-sender")?.value   || "";
    const receiver = document.getElementById("sel-receiver")?.value || "";
    let url = "/history";
    if (hMode === "sender"       && sender)            url = `/history/sender/${sender}`;
    if (hMode === "receiver"     && receiver)           url = `/history/receiver/${receiver}`;
    if (hMode === "conversation" && sender && receiver) url = `/history/conversation/${sender}/${receiver}`;

    const d    = await apiFetch(url);
    historyData = d.messages || [];

    const built  = buildFileGroups(historyData);
    fileGroups   = built.groups;
    fileColMap   = built.colMap;
    selectedFile = "__all__";
    activeCols   = buildActiveCols(fileColMap["__all__"] || []);

    currentPage = 1;
    renderFileDropdown();
    renderTableHeaders();
    renderHistoryTable();
    await loadStats();
  } catch {
    showEmpty("Cannot reach backend. Make sure it is running on port 8980.");
  }
}

// ── COLUMN BADGE ──────────────────────────────────────────
function updateColBadge() {
  const badge    = document.getElementById("col-badge");
  const badgeTxt = document.getElementById("col-badge-text");
  if (!badge) return;
  const customCols = fileColMap[selectedFile] || fileColMap["__all__"] || [];
  const fileCount  = Object.keys(fileGroups).length;
  if (customCols.length > 0) {
    const fileLabel = selectedFile === "__all__"
      ? `${fileCount} file type${fileCount > 1 ? "s" : ""}`
      : selectedFile;
    badgeTxt.textContent = `${customCols.length} custom col${customCols.length > 1 ? "s" : ""} · ${fileLabel}`;
    badge.style.display = "";
  } else {
    badge.style.display = "none";
  }
}

// ── RENDER TABLE HEADERS ──────────────────────────────────
function renderTableHeaders() {
  const thead = document.getElementById("h-tbl-head");
  if (!thead) return;
  thead.innerHTML = "<tr>" + activeCols.map(col => {
    const isCustom   = !SYSTEM_KEYS.has(col.key);
    const sortable   = col.key !== "message";
    return `<th ${sortable ? `onclick="sortHistory('${col.key}')"` : ""}
               data-col="${col.key}"
               ${isCustom ? 'class="th-custom"' : ""}>
      ${isCustom ? "✦ " : ""}${col.label}${sortable ? ' <span class="sa">↕</span>' : ""}
    </th>`;
  }).join("") + "</tr>";
  updateColBadge();
}

// ── SORT ──────────────────────────────────────────────────
function sortHistory(key) {
  hSortAsc = hSortKey === key ? !hSortAsc : (key !== "sent_at");
  hSortKey = key;
  currentPage = 1;
  document.querySelectorAll("thead th").forEach(th =>
    th.classList.toggle("sorted", th.dataset.col === key));
  renderHistoryTable();
}

// ── GET ACTIVE ROWS ───────────────────────────────────────
function getActiveRows() {
  if (selectedFile === "__all__") return historyData;
  return historyData.filter(r => r.excel_filename === selectedFile);
}

// ── RENDER TABLE ──────────────────────────────────────────
function renderHistoryTable() {
  const q = document.getElementById("h-search").value.toLowerCase().trim();

  let rows = getActiveRows().filter(r => {
    if (!rowMatchesDate(r)) return false;
    if (!q) return true;
    return Object.values(r).some(v => String(v ?? "").toLowerCase().includes(q));
  });

  rows.sort((a, b) => {
    if (hSortKey === "sent_at") {
      const va = parseBackendDate(a.sent_at)?.getTime() ?? 0;
      const vb = parseBackendDate(b.sent_at)?.getTime() ?? 0;
      return hSortAsc ? va - vb : vb - va;
    }
    const va = String(a[hSortKey] ?? "").toLowerCase();
    const vb = String(b[hSortKey] ?? "").toLowerCase();
    return hSortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
  });

  updateFilteredStats(rows);

  const totalRows  = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const start    = (currentPage - 1) * PAGE_SIZE;
  const pageRows = rows.slice(start, start + PAGE_SIZE);

  document.getElementById("h-row-count").textContent = `${totalRows} rows`;
  const colspan = activeCols.length || 6;

  if (!totalRows) {
    document.getElementById("h-tbl-body").innerHTML =
      `<tr><td colspan="${colspan}"><div class="empty-state">No messages found for the selected filter.</div></td></tr>`;
    renderPagination(0, 0, 0);
    return;
  }

  document.getElementById("h-tbl-body").innerHTML = pageRows.map(r => {
    const cells = activeCols.map(col => {
      const val = r[col.key];
      const str = val != null ? String(val) : "";

      if (col.key === "sent_at")
        return `<td style="white-space:nowrap;color:var(--t3);font-size:12px">${str || "—"}</td>`;
      if (col.key === "sender_number" || col.key === "receiver_number")
        return `<td><span class="number-chip">${str || "—"}</span></td>`;
      if (col.key === "status") {
        const pill = r.status === "sent" ? "pill-sent" : r.status === "skipped" ? "pill-skipped" : "pill-failed";
        return `<td><span class="pill ${pill}">${str || "—"}</span></td>`;
      }
      if (col.key === "message")
        return `<td class="msg-cell" title="${esc(str)}">${esc(str) || "—"}</td>`;
      if (col.key === "excel_filename")
        return `<td style="color:var(--t3);font-size:11px">${esc(str) || "—"}</td>`;

      // Custom column
      return str
        ? `<td class="td-custom">${esc(str)}</td>`
        : `<td class="td-empty">—</td>`;
    }).join("");
    return `<tr>${cells}</tr>`;
  }).join("");

  renderPagination(currentPage, totalPages, totalRows);
}

// ── PAGINATION ────────────────────────────────────────────
function renderPagination(page, totalPages, totalRows) {
  let el = document.getElementById("pagination-bar");
  if (!el) {
    el = document.createElement("div");
    el.id = "pagination-bar";
    document.querySelector(".table-outer").parentNode
      .insertBefore(el, document.querySelector(".table-outer").nextSibling);
  }
  if (totalPages <= 1) { el.innerHTML = ""; return; }

  const start = (page - 1) * PAGE_SIZE + 1;
  const end   = Math.min(page * PAGE_SIZE, totalRows);
  const ws    = Math.max(1, page - 2);
  const we    = Math.min(totalPages, page + 2);

  let btns = "";
  if (ws > 1) { btns += pgBtn(1, page); if (ws > 2) btns += `<span class="pg-ellipsis">…</span>`; }
  for (let i = ws; i <= we; i++) btns += pgBtn(i, page);
  if (we < totalPages) { if (we < totalPages - 1) btns += `<span class="pg-ellipsis">…</span>`; btns += pgBtn(totalPages, page); }

  el.innerHTML = `
    <div class="pagination-wrap">
      <span class="pg-info">Showing <strong>${start}–${end}</strong> of <strong>${totalRows}</strong> messages</span>
      <div class="pg-controls">
        <button class="pg-btn pg-nav" onclick="goToPage(${page-1})" ${page===1?"disabled":""}>‹ Prev</button>
        ${btns}
        <button class="pg-btn pg-nav" onclick="goToPage(${page+1})" ${page===totalPages?"disabled":""}>Next ›</button>
      </div>
    </div>`;
}

function pgBtn(i, active) {
  return `<button class="pg-btn ${i===active?"pg-active":""}" onclick="goToPage(${i})">${i}</button>`;
}

function goToPage(page) {
  const q = document.getElementById("h-search").value.toLowerCase().trim();
  const total = getActiveRows().filter(r => {
    if (!rowMatchesDate(r)) return false;
    if (!q) return true;
    return Object.values(r).some(v => String(v ?? "").toLowerCase().includes(q));
  }).length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page < 1 || page > totalPages) return;
  currentPage = page;
  renderHistoryTable();
  document.querySelector(".table-outer")?.scrollIntoView({ behavior:"smooth", block:"nearest" });
}

// ── EXPORT CSV ────────────────────────────────────────────
function exportHistoryCSV() {
  const q = document.getElementById("h-search").value.toLowerCase().trim();
  let rows = getActiveRows().filter(r => {
    if (!rowMatchesDate(r)) return false;
    if (!q) return true;
    return Object.values(r).some(v => String(v ?? "").toLowerCase().includes(q));
  });
  if (!rows.length) { toast("No data to export", "error"); return; }

  rows.sort((a, b) => {
    if (hSortKey === "sent_at") {
      return (hSortAsc ? 1 : -1) *
        ((parseBackendDate(a.sent_at)?.getTime() ?? 0) - (parseBackendDate(b.sent_at)?.getTime() ?? 0));
    }
    return (hSortAsc ? 1 : -1) *
      String(a[hSortKey] ?? "").toLowerCase().localeCompare(String(b[hSortKey] ?? "").toLowerCase());
  });

  const exportCols = activeCols.map(c => c.key);
  const csv = [
    activeCols.map(c => `"${c.label}"`).join(","),
    ...rows.map(r => exportCols.map(k => `"${String(r[k] ?? "").replace(/"/g,'""')}"`).join(","))
  ].join("\n");

  const filePart = selectedFile === "__all__" ? "all" : selectedFile.replace(/\.[^.]+$/, "");
  const a = document.createElement("a");
  a.href     = "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
  a.download = `wa_history_${filePart}_${Date.now()}.csv`;
  a.click();
  toast(`Exported ${rows.length} rows · ${activeCols.length} columns ✓`, "ok");
}

// ── HELPERS ───────────────────────────────────────────────
async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}), "Authorization": "Bearer " + WA_TOKEN };
  const res = await fetch(API + path, { ...options, headers });
  if (res.status === 401) {
    localStorage.removeItem("wa_token");
    localStorage.removeItem("wa_user");
    window.location.href = "login.html";
    throw new Error("Unauthorized");
  }
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

function addOpt(sel, val) {
  const o = document.createElement("option");
  o.value = o.textContent = val;
  sel.appendChild(o);
}

function showLoading() {
  const colspan = activeCols.length || 6;
  document.getElementById("h-tbl-body").innerHTML = `
    <tr><td colspan="${colspan}">
      <div class="empty-state">
        <div style="width:26px;height:26px;border:2px solid var(--border);
             border-top-color:var(--blue);border-radius:50%;
             animation:spin 0.7s linear infinite;margin:0 auto 10px"></div>
        Loading...
      </div>
    </td></tr>`;
  const el = document.getElementById("pagination-bar");
  if (el) el.innerHTML = "";
}

function showEmpty(msg) {
  const colspan = activeCols.length || 6;
  document.getElementById("h-tbl-body").innerHTML =
    `<tr><td colspan="${colspan}"><div class="empty-state">${msg}</div></td></tr>`;
  const el = document.getElementById("pagination-bar");
  if (el) el.innerHTML = "";
}

function esc(s) {
  return String(s)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function toast(msg, type = "") {
  const el = document.getElementById("toast");
  el.textContent = msg; el.className = `show ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = ""; }, 3000);
}