"use strict";

// ── AUTH GUARD ────────────────────────────────────────────
const WA_TOKEN = localStorage.getItem("wa_token");
const WA_USER = localStorage.getItem("wa_user");
if (!WA_TOKEN) window.location.href = "login.html";

const _cfg = (typeof window !== "undefined" && window.CONFIG) || {};
const LOCAL_API = _cfg.LOCAL_API_URL || "http://127.0.0.1:57891";

// ── State ─────────────────────────────────────────────────
let selectedProfile = null;
let sessionActive = false;

// ── Electron check ────────────────────────────────────────
const isElectron = typeof window !== "undefined" &&
  window.navigator.userAgent.toLowerCase().includes("electron");

// ── ON LOAD ───────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", async () => {
  if (!isElectron) {
    document.getElementById("electron-notice").style.display = "block";
  }
  await checkLocalSender();
  await loadProfiles();
});

// ── LOCAL SENDER HEALTH ───────────────────────────────────
async function checkLocalSender() {
  const chip = document.getElementById("local-status-chip");
  try {
    const res = await fetch(LOCAL_API + "/ping", { signal: AbortSignal.timeout(3000) });
    const data = await res.json();
    if (data.ok) {
      chip.textContent = "✅ Local sender ready";
      chip.style.color = "#69db7c";
    }
  } catch {
    chip.textContent = "⚠️ Local sender offline";
    chip.style.color = "#ff6b6b";
  }
}

// ── LOAD PROFILES ─────────────────────────────────────────
async function loadProfiles() {
  const list = document.getElementById("profile-list");
  try {
    const res = await fetch(LOCAL_API + "/list-profiles");
    const data = await res.json();
    const profiles = data.profiles || [];

    if (profiles.length === 0) {
      list.innerHTML = `<div class="no-profiles">No saved profiles yet.<br>Add a number below to get started.</div>`;
      return;
    }

    list.innerHTML = profiles.map(p => `
      <div class="profile-item" id="profile-${p.number}" onclick="selectProfile('${p.number}')">
        <div class="profile-avatar">${p.number.slice(-2)}</div>
        <div class="profile-info">
          <div class="profile-number">${formatNumber(p.number)}</div>
          <div class="profile-hint">Saved profile</div>
        </div>
        <div class="status-dot" id="dot-${p.number}"></div>
      </div>
    `).join("");

  } catch {
    list.innerHTML = `<div class="no-profiles" style="color:var(--red);">❌ Could not connect to local sender.</div>`;
  }
}

function formatNumber(num) {
  if (num.length === 12 && num.startsWith("91")) {
    return `+91 ${num.slice(2, 7)} ${num.slice(7)}`;
  }
  return `+${num}`;
}

// ── SELECT PROFILE ────────────────────────────────────────
async function selectProfile(number) {
  if (selectedProfile === number && sessionActive) {
    showToast("This profile is already active!", "info");
    return;
  }

  // UI update
  document.querySelectorAll(".profile-item").forEach(el => {
    el.classList.remove("active", "loading");
  });
  const el = document.getElementById(`profile-${number}`);
  if (el) { el.classList.add("active", "loading"); }

  const dot = document.getElementById(`dot-${number}`);
  if (dot) { dot.className = "status-dot loading-dot"; }

  selectedProfile = number;
  sessionActive = false;

  document.getElementById("wv-title").innerHTML = `
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d="M14 10c0 .667-.333 1.333-1 2l1 3-3-1c-.667.333-1.333.5-2 .5H4c-2 0-3-1-3-3V5c0-2 1-3 3-3h8c2 0 3 1 3 3v5z" stroke="white" stroke-width="1.3"/>
    </svg>
    ${formatNumber(number)}`;
  document.getElementById("wv-sub").textContent = "Opening WhatsApp...";
  setStatus("⏳ Loading profile...", "");

  // Load WhatsApp — recreate the webview element
  loadWhatsAppInWebview(number);

  if (el) el.classList.remove("loading");
  sessionActive = true;
  if (dot) { dot.className = "status-dot online"; }
  document.getElementById("wv-sub").textContent = "Scan QR to login automatically";
  showToast("✅ WhatsApp is opening here!", "ok");
}

// ── LOAD WHATSAPP IN WEBVIEW ──────────────────────────────
// KEY FIX: In Electron webview, partition cannot be changed once set.
// So on every profile switch we destroy the webview element and
// recreate it fresh. This ensures the correct partition is set.
function loadWhatsAppInWebview(number) {
  const wrap = document.getElementById("webview-wrap");

  showLoading("Opening WhatsApp Web...");

  if (!isElectron) {
    hideLoading();
    setStatus("⚠️ WhatsApp can only be embedded in the Electron app. iframes are blocked in browsers.", "warn");
    document.getElementById("wv-placeholder").style.display = "flex";
    document.getElementById("wv-placeholder").querySelector(".wv-placeholder-title").textContent = "Use the Electron app";
    document.getElementById("wv-placeholder").querySelector(".wv-placeholder-sub").textContent = "WhatsApp iframe cannot be embedded in a browser. Please open in the Electron app.";
    return;
  }

  // Step 1: Remove old webview completely so partition can be reset
  const oldWv = document.getElementById("wa-webview");
  if (oldWv) {
    oldWv.setAttribute("src", "about:blank");
    oldWv.remove();
  }

  // Step 2: Create a brand-new webview element with the correct partition
  const wv = document.createElement("webview");
  wv.id = "wa-webview";
  wv.setAttribute("partition", `persist:wa_${number}`);  // unique session per number
  wv.setAttribute("src", "https://web.whatsapp.com");
  wv.setAttribute("useragent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36");
  wv.setAttribute("allowpopups", "");
  wv.setAttribute("webpreferences", "contextIsolation=false");
  wv.style.cssText = "width:100%;height:100%;border:none;display:flex;";

  // Step 3: Attach all event listeners to the new webview
  wv.addEventListener("did-start-loading", () => {
    showLoading("Loading WhatsApp...");
  });

  wv.addEventListener("did-stop-loading", () => {
    hideLoading();
    if (selectedProfile) {
      wv.style.display = "flex";
      wv.style.position = "absolute";
      wv.style.top = "0";
      wv.style.left = "0";
      wv.style.right = "0";
      wv.style.bottom = "0";
      document.getElementById("wv-placeholder").style.display = "none";
      document.getElementById("receiver-bar").style.display = "flex";
      document.getElementById("close-btn").style.display = "inline-block";
      document.getElementById("online-badge").style.display = "flex";
      const _unreadBtn = document.getElementById("unread-btn");
      if (_unreadBtn) _unreadBtn.style.display = "inline-flex";
      setStatus("✅ WhatsApp ready — chat directly or enter a number below to open a specific chat", "ok");
    }
  });

  wv.addEventListener("did-fail-load", (e) => {
    hideLoading();
    setStatus("❌ Load failed: " + (e.errorDescription || "Unknown error"), "err");
  });

  wv.addEventListener("page-title-updated", (e) => {
    if (e.title && e.title.toLowerCase().includes("whatsapp")) {
      const titleEl = document.getElementById("wv-title");
      if (titleEl && titleEl.childNodes[1]) {
        titleEl.childNodes[1].textContent = " " + (selectedProfile ? formatNumber(selectedProfile) : "WhatsApp");
      }
    }
  });

  // Step 4: Add to DOM before placeholder/loading divs
  const placeholder = document.getElementById("wv-placeholder");
  wrap.insertBefore(wv, placeholder);
}

// ── GO TO SPECIFIC CHAT ───────────────────────────────────
function goToChat() {
  const receiver = document.getElementById("receiver-input").value.trim().replace(/[^0-9]/g, "");
  if (!receiver || receiver.length < 10) {
    showToast("Please enter a valid receiver number", "warn");
    return;
  }
  const wv = document.getElementById("wa-webview");
  if (!wv || !sessionActive) {
    showToast("Please select a profile first", "warn");
    return;
  }

  showLoading(`Opening chat with ${receiver}...`);
  wv.setAttribute("src", `https://web.whatsapp.com/send?phone=${receiver}`);
  setStatus(`💬 Opening chat: +${receiver}`, "");
}

// ── LOGIN NEW NUMBER ──────────────────────────────────────
async function loginNewNumber() {
  const input = document.getElementById("new-number-input");
  const number = input.value.trim().replace(/[^0-9]/g, "");
  if (!number || number.length < 10) {
    showToast("Please enter a valid phone number with country code", "warn");
    return;
  }
  input.value = "";

  showToast(`${formatNumber(number)} — Opening QR scan page...`, "info");

  // Inject into profile list temporarily
  const list = document.getElementById("profile-list");
  const existing = document.getElementById(`profile-${number}`);
  if (!existing) {
    const div = document.createElement("div");
    div.className = "profile-item";
    div.id = `profile-${number}`;
    div.onclick = () => selectProfile(number);
    div.innerHTML = `
      <div class="profile-avatar">${number.slice(-2)}</div>
      <div class="profile-info">
        <div class="profile-number">${formatNumber(number)}</div>
        <div class="profile-hint">New — scan QR to login</div>
      </div>
      <div class="status-dot" id="dot-${number}"></div>
    `;
    list.prepend(div);
  }

  await selectProfile(number);
  // Refresh profile list after QR scan completes (profile folder created)
  setTimeout(loadProfiles, 15000);
}

// ── CLOSE SESSION ─────────────────────────────────────────
function closeSession() {
  // Destroy the webview entirely to free the session
  const wv = document.getElementById("wa-webview");
  if (wv) {
    wv.setAttribute("src", "about:blank");
    wv.remove();
  }

  const dot = document.getElementById(`dot-${selectedProfile}`);
  if (dot) dot.className = "status-dot";

  document.querySelectorAll(".profile-item").forEach(el => el.classList.remove("active"));

  selectedProfile = null;
  sessionActive = false;

  document.getElementById("wv-placeholder").style.display = "flex";
  document.getElementById("receiver-bar").style.display = "none";
  document.getElementById("close-btn").style.display = "none";
  document.getElementById("online-badge").style.display = "none";
  const _ub = document.getElementById("unread-btn"); if (_ub) _ub.style.display = "none";
  document.getElementById("wv-title").innerHTML = `
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d="M14 10c0 .667-.333 1.333-1 2l1 3-3-1c-.667.333-1.333.5-2 .5H4c-2 0-3-1-3-3V5c0-2 1-3 3-3h8c2 0 3 1 3 3v5z" stroke="white" stroke-width="1.3"/>
    </svg>
    Select a Profile`;
  document.getElementById("wv-sub").textContent = "Click your number in the left panel";
  setStatus("💡 Select a profile from the left panel", "");
  showToast("Session closed.", "info");
}

// ── UI HELPERS ────────────────────────────────────────────
function showLoading(text) {
  const ld = document.getElementById("wv-loading");
  document.getElementById("loading-text").textContent = text || "Loading...";
  ld.style.display = "flex";
}
function hideLoading() {
  document.getElementById("wv-loading").style.display = "none";
}
function setStatus(text, type) {
  const bar = document.getElementById("status-bar");
  bar.textContent = text;
  bar.className = "status-bar" + (type ? " " + type : "");
}

let _toast_timer = null;
function showToast(msg, type = "info") {
  const t = document.getElementById("toast");
  const colors = {
    ok: { bg: "#e8f5e9", color: "#2e7d32", border: "#a5d6a7" },
    err: { bg: "#ffebee", color: "#c62828", border: "#ef9a9a" },
    warn: { bg: "#fffde7", color: "#f57f17", border: "#ffe082" },
    info: { bg: "#e3f2fd", color: "#1565c0", border: "#90caf9" },
  };
  const c = colors[type] || colors.info;
  t.style.cssText = `
    display:block;position:fixed;bottom:24px;right:24px;z-index:9999;
    background:${c.bg};color:${c.color};border:1.5px solid ${c.border};
    border-radius:8px;padding:11px 18px;font-size:13px;font-weight:500;
    box-shadow:0 4px 12px rgba(0,0,0,0.12);font-family:Inter,sans-serif;
    max-width:320px;line-height:1.4;
  `;
  t.textContent = msg;
  if (_toast_timer) clearTimeout(_toast_timer);
  _toast_timer = setTimeout(() => { t.style.display = "none"; }, 3500);
}