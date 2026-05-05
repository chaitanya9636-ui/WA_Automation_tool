"use strict";

// ── AUTH GUARD ────────────────────────────────────────────
const WA_TOKEN = localStorage.getItem("wa_token");
const WA_USER = localStorage.getItem("wa_user");
if (!WA_TOKEN) {
  window.location.href = "login.html";
}

function logout() {
  localStorage.removeItem("wa_token");
  localStorage.removeItem("wa_user");
  window.location.href = "login.html";
}

// ── CONFIG ────────────────────────────────────────────────
// REMOTE = Your server (Auth, History, AI)
// LOCAL  = local sender running on the client machine (WhatsApp sending)
const _cfg = (typeof window !== "undefined" && window.CONFIG) || {};
const REMOTE_API = _cfg.API_BASE_URL || "";
const LOCAL_API = _cfg.LOCAL_API_URL || "http://127.0.0.1:57891";

// State
let uploadedFile = null;
let parsedRows = [];
let isSending = false;
let isPaused = false;
let completed = false;
let pauseRequested = false;
let stopRequested = false;
let activeReader = null;
let isResuming = false;
let pollInterval = null;

// ── ON PAGE LOAD ──────────────────────────────────────────
window.addEventListener("DOMContentLoaded", async () => {
  injectUserChip();
  await checkLocalSenderStatus();
  await configureLocalSender();

  checkCheckpoint();
  // Check if a job is already running in the background
  checkExistingRun();
});

async function checkExistingRun() {
  try {
    const res = await fetch(LOCAL_API + "/sender-state?full=true");
    if (!res.ok) return;
    const data = await res.json();
    if (data.is_sending) {
      isSending = true;
      document.getElementById("progress-card").style.display = "block";
      setStopBtnState("sending");
      showStatusChip("Sending...", "info");

      const pauseBtn = document.getElementById("pause-btn");
      pauseBtn.style.display = "inline-flex";

      updateProgress(data.current, data.total);

      // ✅ Restore full log history
      if (data.logs && data.logs.length > 0) {
        clearLogs();
        for (const msg of data.logs) {
          if (msg.type === "log") appendLog(msg.text);
          else if (msg.type === "checkpoint") appendLog(`⚡ Resuming from row ${msg.start_index} of ${msg.total}`, "info");
        }
      }

      startStatusPolling();
    }
  } catch (e) { console.error("Check existing run failed", e); }
}


// ── CHECK LOCAL SENDER ────────────────────────────────────
async function checkLocalSenderStatus() {
  try {
    const res = await fetch(LOCAL_API + "/ping", { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      showStatusChip("Ready ✓", "ok");
      removeSenderWarning();
      return true;
    }
  } catch (e) { /* not running */ }
  showStatusChip("⚠️ Local sender offline", "error");
  showSenderWarning();
  return false;
}

// ── CONFIGURE LOCAL SENDER ────────────────────────────────
// Sends the remote server URL + token to local_sender.exe
async function configureLocalSender() {
  const token = localStorage.getItem("wa_token") || "";
  await fetch(LOCAL_API + "/set-config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      server_url: REMOTE_API,
      token: token
    })
  });
}

function showSenderWarning() {
  if (document.getElementById("local-sender-warning")) return;
  const banner = document.createElement("div");
  banner.id = "local-sender-warning";
  banner.style.cssText = "margin:16px 24px;padding:16px 20px;background:#fff3cd;border:1.5px solid #f59e0b;border-radius:10px;font-size:13px;color:#92400e;line-height:1.8;font-family:Inter,sans-serif;";
  banner.innerHTML = `
    <strong>⚠️ WA Tool Local Sender is not running on this PC!</strong><br>
    <strong>Steps:</strong><br>
    1️⃣ Double-click <code style="background:#fef3c7;padding:2px 6px;border-radius:4px;">local_sender.exe</code><br>
    2️⃣ A black CMD window will open — <strong>do not close it</strong><br>
    3️⃣ Click the Retry button below<br><br>
    <button onclick="retryLocalSender()" style="padding:7px 18px;background:#f59e0b;color:#fff;border:none;border-radius:6px;font-weight:600;cursor:pointer;font-size:13px;">
      🔄 Retry Connection
    </button>
  `;
  const main = document.querySelector("main");
  if (main) main.insertBefore(banner, main.firstChild);
}

function removeSenderWarning() {
  const el = document.getElementById("local-sender-warning");
  if (el) el.remove();
}

async function retryLocalSender() {
  showStatusChip("Checking...", "info");
  const ok = await checkLocalSenderStatus();
  if (ok) {
    toast("✅ Local sender connected!", "ok");
    try {
      await configureLocalSender();
      checkCheckpoint();
    } catch (e) {
      // Local sender not running yet — it'll be ready in a few seconds
      console.warn("Local sender config: will retry later", e.message);
    }
  }
}

// ── USER CHIP IN TOPBAR ───────────────────────────────────
function injectUserChip() {
  const chipEl = document.getElementById("sender-status-chip");
  if (!chipEl) return;
  const rightEl = chipEl.parentElement;
  if (!rightEl) return;

  const userChip = document.createElement("span");
  userChip.className = "topbar-file-chip";
  userChip.style.color = "rgba(255,255,255,0.7)";
  userChip.textContent = "👤 " + (WA_USER || "User");

  const logoutBtn = document.createElement("button");
  logoutBtn.textContent = "Logout →";
  logoutBtn.style.cssText = `
    padding:5px 12px;
    border:1.5px solid rgba(255,255,255,0.25);
    border-radius:6px;
    background:rgba(255,255,255,0.08);
    font-family:'Inter',sans-serif;
    font-size:12px;
    font-weight:600;
    color:rgba(255,255,255,0.7);
    cursor:pointer;
  `;
  logoutBtn.onmouseover = () => logoutBtn.style.background = "rgba(255,255,255,0.18)";
  logoutBtn.onmouseout = () => logoutBtn.style.background = "rgba(255,255,255,0.08)";
  logoutBtn.onclick = logout;

  rightEl.insertBefore(logoutBtn, chipEl);
  rightEl.insertBefore(userChip, logoutBtn);
}

// ── CHECKPOINT ────────────────────────────────────────────
// Checkpoint is LOCAL (stored in client APPDATA)
async function checkCheckpoint() {
  try {
    const res = await fetch(LOCAL_API + "/checkpoint-status");
    const data = await res.json();
    if (data.exists) {
      document.getElementById("checkpoint-row").textContent = data.resume_from;
      document.getElementById("checkpoint-banner").style.display = "block";
    }
  } catch { /* local sender not started yet — silent */ }
}

async function clearCheckpoint() {
  try {
    await fetch(LOCAL_API + "/checkpoint", { method: "DELETE" });
    document.getElementById("checkpoint-banner").style.display = "none";
    toast("✅ Checkpoint cleared — will start from beginning", "ok");
  } catch (err) {
    toast("Failed to clear checkpoint: " + err.message, "error");
  }
}

// ── EXPANDER ──────────────────────────────────────────────
function toggleExpander() {
  const body = document.getElementById("expander-body");
  const arrow = document.getElementById("expander-arrow");
  const open = body.style.display !== "none";
  body.style.display = open ? "none" : "block";
  arrow.style.transform = open ? "" : "rotate(180deg)";
}

// ── DROP ZONE ─────────────────────────────────────────────
function onDrop(e) {
  e.preventDefault();
  document.getElementById("dropzone").classList.remove("over");
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
}

function onFileSelect(e) {
  const file = e.target.files[0];
  if (file) handleFile(file);
}

// ── FILE HANDLING ─────────────────────────────────────────
// Excel upload → LOCAL sender (parse on client machine)
async function handleFile(file) {
  if (!file.name.endsWith(".xlsx")) {
    toast("Please upload a .xlsx file", "error");
    return;
  }
  // ✅ Block upload if local sender not running
  const senderOk = await checkLocalSenderStatus();
  if (!senderOk) {
    toast("❌ local_sender.exe is not running — please start it first!", "error");
    return;
  }
  uploadedFile = file;

  const formData = new FormData();
  formData.append("file", file);

  try {
    showStatusChip("Parsing file...", "info");

    // ✅ Upload to LOCAL sender (not remote server)
    const res = await fetch(LOCAL_API + "/upload-excel", {
      method: "POST",
      body: formData
    });

    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    parsedRows = data.rows;
    await renderPreview(data.columns, data.rows, file.name);
    showStatusChip("File loaded ✓", "ok");
    toast(`✅ File loaded: ${data.rows.length} rows found`, "ok");
    isResuming = false;
    // await waitBeforeSending(10);
    // await startSending();
  } catch (err) {
    toast("Failed to parse file: " + err.message, "error");
    showStatusChip("Parse failed", "error");
  }
}

// ── RENDER PREVIEW TABLE ──────────────────────────────────
async function renderPreview(columns, rows, filename) {
  document.getElementById("file-name-chip").textContent = filename;
  document.getElementById("preview-row-count").textContent = rows.length + " rows";

  const thead = document.getElementById("preview-thead");
  thead.innerHTML = "<tr>" + columns.map(c => `<th>${c}</th>`).join("") + "</tr>";

  const tbody = document.getElementById("preview-tbody");
  tbody.innerHTML = rows.slice(0, 10).map((r, rowIndex) =>
    "<tr>" + columns.map((c, colIndex) => {
      const isMsg = c.toLowerCase().includes("message") || c.toLowerCase().includes("msg");
      let rawVal = String(r[c] ?? "");

      // 👇 ADD THIS LINE (exactly here)
      if (c.toLowerCase().includes("message")) {
        rawVal = applyDynamicVariables(rawVal, r);
      }

      const val = esc(rawVal);

      if (isMsg && rawVal.length > 100) {
        const messageId = `tbl_msg_${rowIndex}_${colIndex}`;
        return `
          <td id="${messageId}" style="min-width:260px;white-space:pre-wrap;word-break:break-word;line-height:1.5;">
            <span class="log-message-short">${esc(rawVal.substring(0, 100))}...</span>
            <span class="log-message-full" style="display:none;">${val}</span>
            <button class="show-more-btn" onclick="toggleMessage('${messageId}')">Show more</button>
          </td>`;
      }

      const isPath = c.toLowerCase().includes("attachment") || c.toLowerCase().includes("path") || c.toLowerCase().includes("file");
      const style = isMsg
        ? "min-width:260px;white-space:pre-wrap;word-break:break-word;line-height:1.5;"
        : isPath
          ? "min-width:200px;max-width:320px;white-space:pre-wrap;word-break:break-all;line-height:1.5;font-size:12px;"
          : "max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      return `<td style="${style}">${val}</td>`;
    }).join("") + "</tr>"
  ).join("");

  await renderProfileBanners(rows);

  document.getElementById("preview-card").style.display = "block";
  document.getElementById("upload-card").style.display = "none";
}

async function renderProfileBanners(rows) {
  const bannersEl = document.getElementById("profile-banners");
  bannersEl.innerHTML = "";

  const senderNums = [...new Set(rows.map(r => normalize(String(r["sender_number"] ?? ""))))].filter(Boolean);
  if (!senderNums.length) return;

  let hasProfile = [];
  let noProfile = senderNums;

  try {
    // ✅ Check LOCAL profile folders (not server)
    const res = await fetch(LOCAL_API + "/profile-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ numbers: senderNums })
    });
    if (res.ok) {
      const d = await res.json();
      hasProfile = d.has_profile || [];
      noProfile = d.no_profile || [];
    }
  } catch { /* silent — fallback: treat all as new */ }

  if (hasProfile.length)
    bannersEl.innerHTML += `<div class="profile-banner ok">
      ✅ <strong>Auto-login ready</strong> — Chrome profile exists on this machine (no QR needed):
      <strong style="margin-left:6px">${hasProfile.map(n => "+" + n).join(", ")}</strong>
    </div>`;

  if (noProfile.length)
    bannersEl.innerHTML += `<div class="profile-banner warn">
      🆕 <strong>New number(s)</strong> — QR scan required once:
      <strong style="margin-left:6px">${noProfile.map(n => "+" + n).join(", ")}</strong>
      <span style="font-weight:400;margin-left:8px;color:var(--amber);">
        (Profile will be saved on this machine after first login)
      </span>
    </div>`;
}

// ── PAUSE / RESUME ────────────────────────────────────────
async function togglePause() {
  const btn = document.getElementById("pause-btn");

  if (isPaused) {
    isPaused = false;
    pauseRequested = false;
    stopRequested = false;
    isResuming = true;
    isSending = true;

    btn.textContent = "⏸️ Pause";
    btn.disabled = false;
    btn.style.background = "#fffbeb";
    btn.style.borderColor = "#f59e0b";
    btn.style.color = "#b45309";

    appendLog("", "muted");
    appendLog("▶️  Resuming batch...", "info");
    showStatusChip("Sending...", "info");
    setStopBtnState("sending");

    // ✅ FIX: Just signal the backend to unpause — do NOT re-call /run-sender-stream
    // The background thread is still alive, waiting on _PAUSE_REQUESTED flag
    try {
      await fetch(LOCAL_API + "/resume-sender", { method: "POST" });
      startStatusPolling(); // resume polling if it was stopped
    } catch (err) {
      toast("Could not reach local sender: " + err.message, "error");
      isPaused = true;
      isSending = false;
      btn.textContent = "▶️ Resume";
    }

  } else if (!pauseRequested) {
    pauseRequested = true;
    btn.textContent = "⏳ Pausing after current row...";
    btn.disabled = true;
    showStatusChip("Pausing...", "info");
    try {
      // ✅ Pause command → LOCAL sender
      await fetch(LOCAL_API + "/pause-sender", { method: "POST" });
    } catch (err) {
      toast("Could not reach local sender: " + err.message, "error");
      pauseRequested = false;
      btn.textContent = "⏸️ Pause";
      btn.disabled = false;
      showStatusChip("Sending...", "info");
    }
  }
}

function showPausedState(resumeFrom, sent, skipped) {
  isPaused = true;
  pauseRequested = false;
  isSending = false;
  isResuming = false;

  const btn = document.getElementById("pause-btn");
  btn.textContent = "▶️ Resume";
  btn.disabled = false;
  btn.style.background = "#e8f5e9";
  btn.style.borderColor = "#2e7d32";
  btn.style.color = "#2e7d32";

  setStopBtnState("paused");
  showStatusChip("Paused ⏸️", "info");
  toast(`⏸️ Paused! ✅ ${sent} sent so far. Click ▶️ Resume to continue.`, "");

  document.getElementById("checkpoint-row").textContent = resumeFrom;
  document.getElementById("checkpoint-banner").style.display = "block";
}

function showTimeStopState(resumeFrom, sent, skipped, timeStr) {
  isPaused = false; pauseRequested = false; isSending = false; isResuming = false;
  document.getElementById("pause-btn").style.display = "none";
  setStopBtnState("done");
  showStatusChip("Time Limit Reached 🕔", "info");
  document.getElementById("checkpoint-row").textContent = resumeFrom;
  document.getElementById("checkpoint-banner").style.display = "block";
  toast(`🕔 Time limit reached — ✅ ${sent} sent today. Resume tomorrow!`, "");

  const progressCard = document.getElementById("progress-card");
  const oldBtn = document.getElementById("send-another-btn");
  if (oldBtn) oldBtn.remove();

  const btnRow = document.createElement("div");
  btnRow.id = "send-another-btn";
  btnRow.style.cssText = "padding:16px 20px;border-top:1px solid var(--border);background:#fffde7;border-radius:0 0 12px 12px;";
  btnRow.innerHTML = `
    <div style="font-size:14px;font-weight:700;color:#f57f17;">🕔 Daily Sending Limit Reached — ${timeStr}</div>
    <div style="font-size:12.5px;color:#795548;margin-top:6px;">
      ✅ Sent today: <strong>${sent}</strong> &nbsp;|&nbsp;
      🚫 Skipped: <strong>${skipped}</strong> &nbsp;|&nbsp;
      📌 Resuming from row: <strong>${resumeFrom + 1}</strong>
    </div>`;
  progressCard.appendChild(btnRow);
}

// ── STOP ──────────────────────────────────────────────────
async function stopSending() {
  if (!isSending && !isPaused) return;
  const confirmed = confirm("⛔ Stop Sending?\n\nAll messages sent so far have been saved.\nTo send again, please upload the file once more.");
  if (!confirmed) return;

  stopRequested = true;
  if (activeReader) { try { activeReader.cancel(); } catch { } activeReader = null; }

  // ✅ Stop command → LOCAL sender
  try { await fetch(LOCAL_API + "/stop-sender", { method: "POST" }); } catch { }
  try { await fetch(LOCAL_API + "/pause-sender", { method: "POST" }); } catch { }

  if (isPaused) {
    try { await fetch(LOCAL_API + "/checkpoint", { method: "DELETE" }); } catch { }
  }

  appendLog("", "muted");
  appendLog("⛔ Sending stopped by user.", "err");
  showStatusChip("Stopped ⛔", "error");
  toast("⛔ Sending stopped!", "error");

  isSending = false; isPaused = false; pauseRequested = false;
  isResuming = false; stopRequested = false;

  document.getElementById("pause-btn").style.display = "none";
  setStopBtnState("done");

  const progressCard = document.getElementById("progress-card");
  const oldRow = document.getElementById("send-another-btn");
  if (oldRow) oldRow.remove();

  const btnRow = document.createElement("div");
  btnRow.id = "send-another-btn";
  btnRow.style.cssText = "padding:16px 20px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;";
  btnRow.innerHTML = `
    <div style="font-size:13px;color:#c62828;font-weight:600;">⛔ Sending was stopped manually.</div>
    <button class="btn-primary" onclick="resetSender()">📤 Send Another Batch</button>`;
  progressCard.appendChild(btnRow);
}

function setStopBtnState(state) {
  const btn = document.getElementById("stop-btn");
  if (!btn) return;
  btn.style.display = (state === "sending" || state === "paused") ? "inline-flex" : "none";
}

// ── COUNTDOWN BEFORE SEND ─────────────────────────────────
function waitBeforeSending(seconds) {
  return new Promise(resolve => {
    let remaining = seconds;
    showStatusChip(`Starting in ${remaining}s...`, "info");
    toast(`⏳ Sending will start in ${remaining} seconds...`, "");
    const tick = setInterval(() => {
      remaining--;
      if (remaining <= 0) { clearInterval(tick); showStatusChip("Starting...", "info"); resolve(); }
      else showStatusChip(`Starting in ${remaining}s...`, "info");
    }, 1000);
  });
}

// ── START SENDING ─────────────────────────────────────────
async function startSending() {
  if (!uploadedFile || isSending) return;
  isSending = true; pauseRequested = false; stopRequested = false;

  const startBtn = document.getElementById("start-sending-btn");
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.style.opacity = "0.6";
    startBtn.innerHTML = "⏳ Sending...";
  }

  // Make sure local sender has the latest token (in case it changed)
  await configureLocalSender();

  document.getElementById("progress-card").style.display = "block";

  const pauseBtn = document.getElementById("pause-btn");
  pauseBtn.style.display = "inline-flex";
  pauseBtn.textContent = "⏸️ Pause";
  pauseBtn.disabled = false;
  pauseBtn.style.background = "#fffbeb";
  pauseBtn.style.borderColor = "#f59e0b";
  pauseBtn.style.color = "#b45309";

  setStopBtnState("sending");

  if (!isResuming) {
    clearLogs();
    updateProgress(0, parsedRows.length);
  }

  showStatusChip("Sending...", "info");

  const formData = new FormData();
  formData.append("file", uploadedFile);
  formData.append("username", WA_USER || "");
  formData.append("cutoff_time", document.getElementById("cutoff-time")?.value || "17:00");
  formData.append("message_delay", document.getElementById("message-delay")?.value || "15");
  formData.append("row_gap_delay", document.getElementById("row-gap-delay")?.value || "90");
  formData.append("load_timeout", document.getElementById("load-timeout")?.value || "30");
  formData.append(
  "show_chrome",
  document.getElementById("showChrome").checked
);

  try {
    const res = await fetch(LOCAL_API + "/run-sender-stream", {
      method: "POST",
      body: formData
    });

    if (!res.ok) {
      const errText = await res.text();
      appendLog("❌ Error: " + errText, "err");
      isSending = false;
      showStatusChip("Error", "error");
      pauseBtn.style.display = "none";
      setStopBtnState("done");

      // Re-enable start button on error
      const startBtn = document.getElementById("start-sending-btn");
      if (startBtn) {
        startBtn.disabled = false;
        startBtn.style.opacity = "1";
        startBtn.innerHTML = "🚀 Start Sending";
      }
      return;
    }

    const data = await res.json();
    appendLog("🚀 " + data.message, "info");
    startStatusPolling();

  } catch (err) {
    appendLog("❌ Connection error: " + err.message, "err");
    isSending = false;

    // Re-enable start button on error
    const startBtn = document.getElementById("start-sending-btn");
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.style.opacity = "1";
      startBtn.innerHTML = "🚀 Start Sending";
    }
  }
} // end startSending

function startStatusPolling() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(pollState, 1500);
}

async function pollState() {
  try {
    const res = await fetch(LOCAL_API + "/sender-state");
    if (!res.ok) return;
    const data = await res.json();

    if (data.logs && data.logs.length > 0) {
      for (const msg of data.logs) {
        if (msg.type === "log") { appendLog(msg.text); }
        else if (msg.type === "progress") { updateProgress(msg.current, msg.total); }
        else if (msg.type === "checkpoint") { appendLog(`⚡ Resuming from row ${msg.start_index} of ${msg.total}`, "info"); }
        else if (msg.type === "paused") { updateProgress(msg.sent + msg.skipped, data.logs.length || 100); showPausedState(msg.resume_from, msg.sent, msg.skipped); }
        else if (msg.type === "time_stop") { updateProgress(msg.sent + msg.skipped, data.logs.length || 100); showTimeStopState(msg.resume_from, msg.sent, msg.skipped, msg.time_str); }
        else if (msg.type === "done") {
          const sent = msg.sent !== undefined ? msg.sent : msg.total;
          const skipped = msg.skipped !== undefined ? msg.skipped : 0;
          updateProgress(msg.total, msg.total);
          appendLog(`🎉 All done! ✅ Sent: ${sent}  🚫 Skipped: ${skipped}  📦 Total: ${msg.total}`, "ok");
          document.getElementById("pause-btn").style.display = "none";
          setStopBtnState("done");
          showSuccess(sent, skipped, msg.total);

          clearInterval(pollInterval);
          pollInterval = null;
          isSending = false;
        }
      }
    }

    if (!data.is_sending && (!data.logs || data.logs.length === 0)) {
      clearInterval(pollInterval);
      pollInterval = null;
      if (isSending) {
        isSending = false;
        showStatusChip("Ready", "");
        document.getElementById("pause-btn").style.display = "none";
        setStopBtnState("done");
      }
    }

  } catch (e) {
    // poll error — silent
  }
}

// ── PROGRESS ──────────────────────────────────────────────
function updateProgress(current, total) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  document.getElementById("progress-fill").style.width = pct + "%";
  document.getElementById("progress-label").textContent = current + " / " + total;
  document.getElementById("progress-pct").textContent = pct + "%";
}

// ── LOGS WITH SHOW MORE FUNCTIONALITY ──────────────────────────────────────────────────
// This function replaces the old appendLog function with Show More support
function appendLog(text, type) {
  const box = document.getElementById("log-box");
  let cls = "";
  if (type === "ok" || text.includes("✅") || text.includes("🎉")) cls = "log-ok";
  else if (type === "err" || text.includes("❌") || text.includes("⛔")) cls = "log-err";
  else if (type === "warn" || text.includes("🆕") || text.includes("⚠")) cls = "log-warn";
  else if (type === "info" || text.includes("📱") || text.includes("📲") ||
    text.includes("🔐") || text.includes("⚡") || text.includes("▶️") ||
    text.includes("⏸️") || text.includes("⏳")) cls = "log-info";
  else if (type === "muted" || text.trim() === "") cls = "log-muted";

  const line = document.createElement("div");
  line.className = cls;

  // Check if message is longer than 100 characters for Show More feature
  const shouldTruncate = text.length > 100;
  const messageId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

  if (shouldTruncate) {
    const shortText = text.substring(0, 100) + '... ';
    const fullText = text;

    line.innerHTML = `
      <span class="log-message-short">${escapeHtml(shortText)}</span>
      <span class="log-message-full" style="display:none;">${escapeHtml(fullText)}</span>
      <button class="show-more-btn" onclick="toggleMessage('${messageId}')" style="
        background: none;
        border: none;
        color: #3b82f6;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        margin-left: 8px;
        padding: 2px 6px;
        border-radius: 4px;
        text-decoration: underline;
      ">Show more</button>
    `;
    line.id = messageId;
  } else {
    line.textContent = text;
  }

  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

// Helper function to escape HTML
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Global function to toggle message visibility
window.toggleMessage = function (messageId) {
  const messageDiv = document.getElementById(messageId);
  if (!messageDiv) return;

  const shortSpan = messageDiv.querySelector('.log-message-short');
  const fullSpan = messageDiv.querySelector('.log-message-full');
  const button = messageDiv.querySelector('.show-more-btn');

  if (shortSpan.style.display === 'none') {
    // Currently showing full message, switch to short
    shortSpan.style.display = 'inline';
    fullSpan.style.display = 'none';
    button.textContent = 'Show more';
  } else {
    // Currently showing short message, switch to full
    shortSpan.style.display = 'none';
    fullSpan.style.display = 'inline';
    button.textContent = 'Show less';
  }
}

function clearLogs() {
  document.getElementById("log-box").innerHTML = "";
}

// ── SUCCESS ───────────────────────────────────────────────
function showSuccess(sent, skipped, total) {
  completed = true;
  showStatusChip("Completed ✓", "ok");
  toast(`🎉 Batch completed! ✅ ${sent} sent, 🚫 ${skipped} skipped`, "ok");
  document.getElementById("checkpoint-banner").style.display = "none";

  const progressCard = document.getElementById("progress-card");
  const oldBtn = document.getElementById("send-another-btn");
  if (oldBtn) oldBtn.remove();

  const btnRow = document.createElement("div");
  btnRow.id = "send-another-btn";
  btnRow.style.cssText = "padding:16px 20px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;";
  btnRow.innerHTML = `
    <div style="display:flex;gap:16px;font-size:13px;font-weight:600;">
      <span style="color:#2e7d32;">✅ Sent: ${sent}</span>
      <span style="color:#c62828;">🚫 Skipped: ${skipped}</span>
      <span style="color:#697386;">📦 Total: ${total}</span>
    </div>
    <button class="btn-primary" onclick="resetSender()">📤 Send Another Batch</button>`;
  progressCard.appendChild(btnRow);
}

function resetSender() {
  uploadedFile = null; parsedRows = []; isSending = false; isPaused = false;
  pauseRequested = false; stopRequested = false; completed = false;
  isResuming = false; activeReader = null;

  document.getElementById("preview-card").style.display = "none";
  document.getElementById("progress-card").style.display = "none";
  document.getElementById("upload-card").style.display = "block";
  document.getElementById("file-input").value = "";

  const startBtn = document.getElementById("start-sending-btn");
  if (startBtn) {
    startBtn.disabled = false;
    startBtn.style.opacity = "1";
    startBtn.innerHTML = "🚀 Start Sending";
  }

  const oldBtn = document.getElementById("send-another-btn");
  if (oldBtn) oldBtn.remove();

  const pauseBtn = document.getElementById("pause-btn");
  pauseBtn.style.display = "none"; pauseBtn.textContent = "⏸️ Pause";
  pauseBtn.disabled = false;

  setStopBtnState("done");
  clearLogs(); updateProgress(0, 0); showStatusChip("Ready", "");
  checkCheckpoint();
}

// ── STATUS CHIP ───────────────────────────────────────────
function showStatusChip(text, type) {
  const chip = document.getElementById("sender-status-chip");
  chip.textContent = text;
  chip.style.color = type === "ok" ? "rgba(69,200,100,0.9)"
    : type === "error" ? "rgba(255,100,100,0.9)"
      : type === "info" ? "rgba(116,192,252,0.9)"
        : "rgba(255,255,255,0.5)";
}

// ── NORMALIZE ─────────────────────────────────────────────
function normalize(num) {
  num = String(num).trim().replace(/[+\s-]/g, "");
  if (num.startsWith("91") && num.length === 12) num = num.slice(-10);
  return num;
}

// ── HELPERS ───────────────────────────────────────────────
function handleUnauth() {
  localStorage.removeItem("wa_token");
  localStorage.removeItem("wa_user");
  window.location.href = "login.html";
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function toast(msg, type = "") {
  const el = document.getElementById("toast");
  el.textContent = msg; el.className = `show ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = ""; }, 3500);
}

function applyDynamicVariables(template, row) {
  return template.replace(/{(.*?)}/g, (match, key) => {
    key = key.trim();
    return row[key] !== undefined ? row[key] : "";
  });
}