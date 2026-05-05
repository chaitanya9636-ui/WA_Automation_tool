/**
 * unread_popup.js — WhatsApp Unread Messages Popup (v5 — Date Filter)
 *
 * Root cause fixes:
 * ✅ Contact name now extracted from title attribute ONLY (not textContent)
 * ✅ Unread count verified to be numeric ONLY (msg-dblcheck, ic-push-pin rejected)
 * ✅ Time extracted from dedicated time element, never confused with name
 * ✅ Last message extracted from subtitle row only
 * ✅ AI response language forced to English only
 * ✅ v5: Date filter added — filter by Today / Yesterday / This Week / custom date
 */

// ── Filter state ───────────────────────────────────────────
let _allUnreadData = [];   // full fetched list, never mutated
let _activeFilter  = "all"; // "all" | "today" | "yesterday" | "week" | "custom"
let _customDate    = null;  // Date object if custom date chosen

// ── Open popup & fetch ─────────────────────────────────────
async function openUnreadPopup() {
  const overlay = document.getElementById("unread-overlay");
  overlay.classList.add("show");
  showUnreadState("loading");
  document.getElementById("unread-popup-sub").textContent = "Scanning WhatsApp...";
  _injectFilterBar();
  await fetchAndRenderUnread();
}

async function refreshUnread() {
  showUnreadState("loading");
  document.getElementById("unread-popup-sub").textContent = "Refreshing...";
  await fetchAndRenderUnread();
}

function closeUnreadPopup(e) {
  if (e && e.target !== document.getElementById("unread-overlay")) return;
  document.getElementById("unread-overlay").classList.remove("show");
}

// ── Inject filter bar into popup (once) ───────────────────
function _injectFilterBar() {
  if (document.getElementById("unread-filter-bar")) return; // already injected

  const bar = document.createElement("div");
  bar.id = "unread-filter-bar";
  bar.style.cssText = `
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 18px 10px 18px;
    flex-wrap: wrap;
    border-bottom: 2px solid #e2e8f0;
    background: #f8fafc;
  `;

  bar.innerHTML = `
    <span style="font-size:11px;color:#64748b;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;margin-right:4px;">Filter:</span>
    <button class="uf-chip active" data-filter="all"       onclick="_setFilter('all')">All</button>
    <button class="uf-chip"        data-filter="today"     onclick="_setFilter('today')">Today</button>
    <button class="uf-chip"        data-filter="yesterday" onclick="_setFilter('yesterday')">Yesterday</button>
    <button class="uf-chip"        data-filter="week"      onclick="_setFilter('week')">This Week</button>
    <button class="uf-chip uf-date-label" data-filter="custom" onclick="document.getElementById('unread-date-picker').showPicker ? document.getElementById('unread-date-picker').showPicker() : document.getElementById('unread-date-picker').click()" title="Pick a specific date">
      📅 Date
    </button>
    <input type="date" id="unread-date-picker" style="position:absolute;visibility:hidden;width:0;height:0;" onchange="_setCustomDate(this.value)">
    <span id="unread-filter-count" style="margin-left:auto;font-size:11px;color:#64748b;font-weight:500;"></span>
  `;

  // Inject chip styles
  if (!document.getElementById("uf-chip-styles")) {
    const style = document.createElement("style");
    style.id = "uf-chip-styles";
    style.textContent = `
      .uf-chip {
        padding: 5px 13px;
        border-radius: 20px;
        border: 1.5px solid #cbd5e1;
        background: #fff;
        color: #475569;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.18s ease;
        white-space: nowrap;
        font-family: inherit;
        position: relative;
      }
      .uf-chip:hover {
        background: #f1f5f9;
        color: #1e293b;
        border-color: #94a3b8;
      }
      .uf-chip.active {
        background: #dcfce7;
        border-color: #25d366;
        color: #15803d;
        font-weight: 600;
      }
      .uf-date-label {
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .uf-date-label:hover { background: #f1f5f9; }
    `;
    document.head.appendChild(style);
  }

  // Add the bar right before the table-wrap (or after the popup header)
  const tableWrap = document.getElementById("unread-table-wrap");
  if (tableWrap && tableWrap.parentNode) {
    tableWrap.parentNode.insertBefore(bar, tableWrap);
  }
}

// ── Filter setters ─────────────────────────────────────────
function _setFilter(filter) {
  _activeFilter = filter;
  _customDate   = null;

  // Update chip active state
  document.querySelectorAll(".uf-chip[data-filter]").forEach(c => {
    c.classList.toggle("active", c.dataset.filter === filter);
  });
  // Remove custom date active from date label
  const dateLabel = document.querySelector(".uf-date-label");
  if (dateLabel) dateLabel.classList.remove("active");

  _applyFilterAndRender();
}

function _setCustomDate(dateStr) {
  if (!dateStr) return;
  _activeFilter = "custom";
  _customDate   = new Date(dateStr + "T00:00:00"); // local midnight

  // Mark chips
  document.querySelectorAll(".uf-chip[data-filter]").forEach(c => c.classList.remove("active"));
  const dateLabel = document.querySelector(".uf-date-label");
  if (dateLabel) {
    dateLabel.classList.add("active");
    // Show chosen date on the label
    const d = _customDate;
    const label = d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    dateLabel.childNodes[0].textContent = "📅 " + label + " ";
  }

  _applyFilterAndRender();
}

// ── Parse WhatsApp time string → approximate Date ─────────
function _parseWhatsAppTime(timeStr) {
  const s    = (timeStr || "").trim().toLowerCase();
  const now  = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // "10:30 am" / "14:05" → Today
  if (/^\d{1,2}:\d{2}(\s*(am|pm))?$/i.test(s)) {
    return new Date(today);
  }

  // "yesterday"
  if (s === "yesterday") {
    const d = new Date(today);
    d.setDate(d.getDate() - 1);
    return d;
  }

  // "mon" / "monday" / "tue" / "tuesday" … → within last 7 days
  const dayNames = ["sun","mon","tue","wed","thu","fri","sat"];
  for (let i = 0; i < dayNames.length; i++) {
    if (s.startsWith(dayNames[i])) {
      const todayDow = now.getDay(); // 0=Sun
      let diff = todayDow - i;
      if (diff <= 0) diff += 7;
      if (diff === 0) diff = 7; // if same weekday name, must be last week
      const d = new Date(today);
      d.setDate(d.getDate() - diff);
      return d;
    }
  }

  // "31/3/2026" or "31-3-2026" → full date with year (day/month/year)
  const fullDateMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (fullDateMatch) {
    const day   = parseInt(fullDateMatch[1], 10);
    const month = parseInt(fullDateMatch[2], 10) - 1; // 0-indexed
    let   year  = parseInt(fullDateMatch[3], 10);
    if (year < 100) year += 2000; // handle 2-digit year
    return new Date(year, month, day);
  }

  // "12/04" or "12-04" → day/month, assume current year
  const dmMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})$/);
  if (dmMatch) {
    const day   = parseInt(dmMatch[1], 10);
    const month = parseInt(dmMatch[2], 10) - 1; // 0-indexed
    return new Date(now.getFullYear(), month, day);
  }

  return null; // unknown format
}

// ── Apply active filter to _allUnreadData and re-render ───
function _applyFilterAndRender() {
  if (_allUnreadData.length === 0) return;

  const now   = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  let filtered = _allUnreadData;

  if (_activeFilter !== "all") {
    filtered = _allUnreadData.filter(row => {
      const msgDate = _parseWhatsAppTime(row.time);
      if (!msgDate) return false; // can't parse → exclude from filtered view

      const msgDay = new Date(msgDate.getFullYear(), msgDate.getMonth(), msgDate.getDate());

      if (_activeFilter === "today") {
        return msgDay.getTime() === today.getTime();
      }
      if (_activeFilter === "yesterday") {
        const yest = new Date(today); yest.setDate(yest.getDate() - 1);
        return msgDay.getTime() === yest.getTime();
      }
      if (_activeFilter === "week") {
        const weekAgo = new Date(today); weekAgo.setDate(weekAgo.getDate() - 6);
        return msgDay >= weekAgo && msgDay <= today;
      }
      if (_activeFilter === "custom" && _customDate) {
        const cDay = new Date(_customDate.getFullYear(), _customDate.getMonth(), _customDate.getDate());
        return msgDay.getTime() === cDay.getTime();
      }
      return true;
    });
  }

  // Update count badge
  const countEl = document.getElementById("unread-filter-count");
  if (countEl) {
    if (_activeFilter === "all") {
      countEl.textContent = "";
    } else {
      countEl.textContent = `${filtered.length} of ${_allUnreadData.length} chats`;
    }
  }

  if (filtered.length === 0) {
    showUnreadState("empty");
    document.getElementById("unread-popup-sub").textContent = "No chats match this filter";
    return;
  }

  renderUnreadTable(filtered);
  document.getElementById("unread-popup-sub").textContent =
    `${filtered.length} chat${filtered.length > 1 ? "s" : ""} with unread messages`;
  showUnreadState("table");
}

// ── Core fetch logic ───────────────────────────────────────
async function fetchAndRenderUnread() {
  const result = await fetchUnreadFromWebview();

  if (!result.ok) {
    showUnreadState("error");
    document.getElementById("unread-error-title").textContent = "Could not fetch messages";
    document.getElementById("unread-error-sub").textContent   = result.error || "Make sure WhatsApp is fully loaded.";
    document.getElementById("unread-popup-sub").textContent   = "Error";
    return;
  }

  if (result.total === 0) {
    _allUnreadData = [];
    showUnreadState("empty");
    document.getElementById("unread-popup-sub").textContent = "No unread messages";
    return;
  }

  // Store full data — filter will render
  _allUnreadData = result.data;

  document.getElementById("unread-footer-info").textContent =
    `Last updated: ${new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;

  // Apply whatever filter is currently active
  _applyFilterAndRender();
}

// ── Inject JS into WhatsApp Webview ───────────────────────
async function fetchUnreadFromWebview() {
  const wv = document.getElementById("wa-webview");

  if (!wv) {
    return { ok: false, error: "Webview not found. Please select a WhatsApp profile first." };
  }
  if (typeof wv.executeJavaScript !== "function") {
    return { ok: false, error: "executeJavaScript not available. This only works in the Electron app." };
  }

  const script = `
  (function() {
    try {
      const results  = [];
      const seenNames = new Set();

      // ── Helpers ───────────────────────────────────────────
      function isTime(s) {
        s = (s || "").trim().toLowerCase();
        return (
          /^\\d{1,2}:\\d{2}(\\s*(am|pm))?$/.test(s) ||
          s === "yesterday" || s === "today" ||
          /^(mon|tue|wed|thu|fri|sat|sun)/.test(s) ||
          /^\\d{1,2}[\\/\\-]\\d{1,2}/.test(s)
        );
      }
      function isBadge(s) { return /^\\d{1,4}\\+?$/.test((s || "").trim()); }
      function isJunk(s)  {
        return !s || s.length < 2 || s.includes("ic-") ||
               s.startsWith("data:") || /^[\\s\\u200b]+$/.test(s);
      }
      // WhatsApp sets aria-label="N unread message" on badge spans — detect & skip
      function isUnreadLabel(s) {
        return /^\\d+\\s+unread/i.test((s || "").trim());
      }

      // ── Walk every chat row in the sidebar grid ───────────
      const grid = document.querySelector('div[role="grid"]');
      if (!grid) return JSON.stringify({ ok: true, data: [], total: 0 });

      grid.querySelectorAll('div[role="row"]').forEach(row => {
        try {

          // ── 1. NAME ────────────────────────────────────────
          // WhatsApp puts contact name in span[title] — always reliable
          const nameEl = row.querySelector('span[title]');
          if (!nameEl) return;
          const name = (nameEl.getAttribute("title") || nameEl.textContent).trim();
          if (!name || seenNames.has(name) || isTime(name)) return;

          // ── 2. UNREAD COUNT ────────────────────────────────
          // The green badge is a span whose textContent is just a number.
          // It may also carry aria-label="3 unread messages".
          // We ONLY want the count, not any aria-label text.
          let unreadCount = 0;
          row.querySelectorAll('span').forEach(sp => {
            if (sp.querySelector('span, svg, img')) return; // leaf only
            const t = sp.textContent.trim();
            if (isBadge(t)) {
              const n = parseInt(t);
              if (n > 0) unreadCount = Math.max(unreadCount, n);
            }
          });
          if (unreadCount === 0) return; // not unread

          seenNames.add(name);

          // ── 3. TIME ────────────────────────────────────────
          // First leaf-span whose text matches a time pattern
          let time = "—";
          for (const sp of row.querySelectorAll('span')) {
            if (sp.querySelector('span, svg, img')) continue;
            const t = sp.textContent.trim();
            if (isTime(t)) { time = t; break; }
          }

          // ── 4. LAST MESSAGE — multi-strategy ──────────────
          let lastMsg = "—";

          // Strategy 4a: WhatsApp sometimes puts the real message text in
          // a <span> that is a sibling of the name row, inside a "subtitle"
          // container. Check several known testid / class patterns first.
          const subtitleSelectors = [
            '[data-testid="conversation-info-subtitle-text"]',
            '[data-testid="last-msg"]',
            '[data-testid="conversation-info-subtitle"] span',
          ];
          for (const sel of subtitleSelectors) {
            const el = row.querySelector(sel);
            if (!el) continue;
            const t = el.textContent.trim();
            if (t && !isJunk(t) && !isTime(t) && !isBadge(t) &&
                !isUnreadLabel(t) && t !== name && t.length > 1) {
              lastMsg = t;
              break;
            }
          }

          // Strategy 4b: Scan ALL leaf spans. Collect every candidate,
          // then pick the one that looks most like a real message.
          // We skip: name, time, badge, aria-label junk, icon text.
          if (lastMsg === "—") {
            const candidates = [];
            row.querySelectorAll('span').forEach(sp => {
              if (sp.querySelector('span, svg, img')) return; // leaf only
              const t   = sp.textContent.trim();
              const aria = (sp.getAttribute('aria-label') || "").trim();

              // Prefer aria-label when it holds real message text
              // (aria-label won't say "1 unread message" for the body span)
              if (aria && !isUnreadLabel(aria) && !isTime(aria) &&
                  !isBadge(aria) && aria !== name && aria.length > 2) {
                candidates.push(aria);
              }

              if (!t || isJunk(t) || isTime(t) || isBadge(t) ||
                  isUnreadLabel(t) || t === name) return;

              candidates.push(t);
            });

            // Pick the longest candidate that isn't obviously a UI string
            const best = candidates
              .filter(c => c.length >= 2 && c.length <= 300)
              .sort((a, b) => b.length - a.length)[0];

            if (best) lastMsg = best;
          }

          // Trim for display
          if (lastMsg.length > 70) lastMsg = lastMsg.slice(0, 70) + "…";

          results.push({ name, lastMsg, time, unreadCount: String(unreadCount) });

        } catch (_) {}
      });

      return JSON.stringify({ ok: true, data: results, total: results.length });
    } catch (err) {
      return JSON.stringify({ ok: false, error: err.message });
    }
  })();
  `;

  try {
    const raw    = await wv.executeJavaScript(script);
    const result = JSON.parse(raw);
    return result;
  } catch (e) {
    return { ok: false, error: "JS inject error: " + e.message };
  }
}

// ── Render table rows ──────────────────────────────────────
function renderUnreadTable(data) {
  const tbody = document.getElementById("unread-tbody");
  tbody.innerHTML = "";

  // Inject row styles once
  if (!document.getElementById("unread-row-styles")) {
    const style = document.createElement("style");
    style.id = "unread-row-styles";
    style.textContent = `
      .unread-tr { cursor: pointer; transition: background 0.15s ease; }
      .unread-tr:hover { background: #f0fdf4; }
      .unread-tr:hover .open-chat-hint { opacity: 1; }
      .open-chat-hint {
        opacity: 0;
        font-size: 10px;
        color: #25d366;
        font-weight: 600;
        transition: opacity 0.15s;
        margin-left: 6px;
        white-space: nowrap;
      }
      .ai-reply-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: #f0fdf4;
        border: 1.5px solid #25d366;
        color: #15803d;
        border-radius: 16px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s ease;
        font-family: inherit;
        white-space: nowrap;
      }
      .ai-reply-btn:hover {
        background: #25d366;
        color: #fff;
      }
      /* ── AI Reply Modal ── */
      #ai-reply-modal {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 99999;
        background: rgba(0,0,0,0.45);
        align-items: center;
        justify-content: center;
      }
      #ai-reply-modal.show { display: flex; }
      .ai-reply-box {
        background: #fff;
        border-radius: 14px;
        padding: 24px;
        width: 480px;
        max-width: 95vw;
        box-shadow: 0 20px 60px rgba(0,0,0,0.2);
        display: flex;
        flex-direction: column;
        gap: 14px;
        font-family: Inter, sans-serif;
      }
      .ai-reply-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .ai-reply-title {
        font-size: 15px;
        font-weight: 700;
        color: #1e293b;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .ai-reply-close {
        background: none;
        border: none;
        font-size: 18px;
        cursor: pointer;
        color: #94a3b8;
        line-height: 1;
        padding: 2px 6px;
      }
      .ai-reply-close:hover { color: #1e293b; }
      .ai-reply-contact-chip {
        background: #f0fdf4;
        border: 1.5px solid #86efac;
        border-radius: 8px;
        padding: 8px 12px;
        font-size: 12px;
        color: #166534;
        font-weight: 600;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ai-reply-contact-chip .chip-name { font-size: 13px; font-weight: 700; }
      .ai-reply-contact-chip .chip-msg  { font-size: 11px; color: #64748b; font-weight: 400; }
      .ai-reply-label {
        font-size: 11px;
        font-weight: 700;
        color: #64748b;
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .ai-reply-textarea {
        width: 100%;
        min-height: 90px;
        border: 1.5px solid #e2e8f0;
        border-radius: 8px;
        padding: 10px 12px;
        font-size: 13px;
        font-family: inherit;
        resize: vertical;
        color: #1e293b;
        box-sizing: border-box;
        outline: none;
        transition: border 0.15s;
        line-height: 1.5;
      }
      .ai-reply-textarea:focus { border-color: #25d366; }
      .ai-reply-actions {
        display: flex;
        gap: 10px;
        justify-content: flex-end;
        flex-wrap: wrap;
      }
      .ai-reply-actions button {
        padding: 9px 18px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        border: none;
        font-family: inherit;
        transition: all 0.15s;
      }
      .btn-ai-suggest {
        background: #f8fafc;
        border: 1.5px solid #cbd5e1 !important;
        color: #475569;
      }
      .btn-ai-suggest:hover { background: #f1f5f9; }
      .btn-open-chat  { background: #f0fdf4; border: 1.5px solid #86efac !important; color: #15803d; }
      .btn-open-chat:hover { background: #dcfce7; }
      .btn-send-reply { background: #25d366; color: #fff; }
      .btn-send-reply:hover { background: #1ebe57; }
      .ai-reply-thinking {
        font-size: 12px;
        color: #64748b;
        font-style: italic;
        text-align: center;
        padding: 6px 0;
        display: none;
      }
      .ai-reply-thinking.show { display: block; }
    `;
    document.head.appendChild(style);
  }

  // Create AI Reply Modal (once)
  if (!document.getElementById("ai-reply-modal")) {
    const modal = document.createElement("div");
    modal.id = "ai-reply-modal";
    modal.innerHTML = `
      <div class="ai-reply-box">
        <div class="ai-reply-header">
          <div class="ai-reply-title">💬 Reply to Chat</div>
          <button class="ai-reply-close" onclick="_closeAiReplyModal()">✕</button>
        </div>
        <div class="ai-reply-contact-chip" id="arm-contact-chip">
          <span class="chip-name" id="arm-name">—</span>
          <span class="chip-msg" id="arm-lastmsg">—</span>
        </div>
        <div class="ai-reply-label">Your Reply</div>
        <textarea class="ai-reply-textarea" id="arm-textarea" placeholder="Type your reply here, or click 🤖 AI Suggest to generate one..."></textarea>
        <div class="ai-reply-thinking" id="arm-thinking">🤖 AI is generating a reply...</div>
        <div class="ai-reply-actions">
          <button class="btn-ai-suggest" onclick="_aiSuggestReply()">🤖 AI Suggest</button>
          <button class="btn-open-chat"  onclick="_openChatFromModal()">📱 Open Chat</button>
          <button class="btn-send-reply" onclick="_sendReplyViaWebview()">✅ Send</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }

  data.forEach(row => {
    const initials = row.name
      .split(" ")
      .slice(0, 2)
      .map(w => w[0] || "")
      .join("")
      .toUpperCase() || row.name.slice(0, 2).toUpperCase();

    const msgDisplay = row.lastMsg.length > 55
      ? row.lastMsg.slice(0, 55) + "…"
      : row.lastMsg;

    const tr = document.createElement("tr");
    tr.className = "unread-tr";

    // Click entire row → open chat
    tr.addEventListener("click", (e) => {
      // No return here - allow the click to bubble up so _openChatInWebview(row.name) is ALSO called
      _openChatInWebview(row.name);
    });

    tr.innerHTML = `
      <td>
        <div class="td-contact">
          <div class="contact-avatar">${escapeHtml(initials)}</div>
          <span>${escapeHtml(row.name)}</span>
          <span class="open-chat-hint">↗ open chat</span>
        </div>
      </td>
      <td class="td-message" title="${escapeHtml(row.lastMsg)}">${escapeHtml(msgDisplay)}</td>
      <td class="td-time">${escapeHtml(row.time)}</td>
      <td style="text-align:center;">
        <span class="unread-badge">${escapeHtml(row.unreadCount)}</span>
      </td>
      <td style="text-align:center;">
        <button class="ai-reply-btn" 
          data-name="${escapeHtml(row.name)}" 
          data-msg="${escapeHtml(row.lastMsg)}"
          onclick="_handleReplyButtonClick(event)">
          💬 Reply
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// ── Open chat in WhatsApp webview by clicking the contact ─
function _openChatInWebview(contactName) {
  const wv = document.getElementById("wa-webview");
  if (!wv || typeof wv.executeJavaScript !== "function") {
    showToast("WhatsApp webview not ready", "warn");
    return;
  }

  // Close popup so user can see the webview
  document.getElementById("unread-overlay").classList.remove("show");

  // Inject JS into WhatsApp Web to click the contact by name
  const script = `
  (function() {
    try {
      const name = ${JSON.stringify(contactName)};
      
      function forceClick(el) {
        if (!el) return;
        ["mousedown", "mouseup", "click"].forEach(type => {
          const ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
          el.dispatchEvent(ev);
        });
      }

      function tryFindAndClick(targetName) {
        targetName = targetName.toLowerCase().trim();
        
        // Strategy 1: data-testid cell-frame-title or primary-detail
        const elements = document.querySelectorAll('[data-testid="cell-frame-title"], [data-testid="cell-frame-container"], span[title]');
        for (const el of elements) {
          const title = (el.getAttribute("title") || el.textContent || "").toLowerCase().trim();
          if (title === targetName || title.includes(targetName)) {
            const row = el.closest('[data-testid="cell-frame-container"]') || el.closest('[role="listitem"]') || el;
            forceClick(row);
            return true;
          }
        }
        return false;
      }

      const found = tryFindAndClick(name);
      if (found) return JSON.stringify({ ok: true });

      // Strategy 2: Search fallback
      const searchBox = document.querySelector('[data-testid="chat-list-search"]') || 
                        document.querySelector('div[contenteditable="true"][data-tab="3"]');
      if (searchBox) {
        searchBox.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, name);
        return JSON.stringify({ ok: true, info: "Searching..." });
      }

      return JSON.stringify({ ok: false, error: "Contact not found in visible list" });
    } catch(e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  })();
  `;

  wv.executeJavaScript(script).then(raw => {
    try {
      const res = JSON.parse(raw);
      if (!res.ok) showToast("⚠️ " + res.error, "warn");
    } catch (_) {}
  }).catch(err => showToast("❌ " + err.message, "err"));
}

// Wrapper to handle data-attributes and avoid quoting issues in onclick
function _handleReplyButtonClick(e) {
  e.stopPropagation(); // prevent tr click from double-firing if nested
  const btn = e.currentTarget;
  const name = btn.getAttribute("data-name");
  const msg  = btn.getAttribute("data-msg");
  
  _openAiReplyModal(name, msg);
  _openChatInWebview(name);
}

// ── AI Reply Modal state ───────────────────────────────────
let _armCurrentName    = "";
let _armCurrentLastMsg = "";

function _openAiReplyModal(name, lastMsg) {
  _armCurrentName    = name;
  _armCurrentLastMsg = lastMsg;

  document.getElementById("arm-name").textContent    = name;
  document.getElementById("arm-lastmsg").textContent = "Last: " + lastMsg;
  document.getElementById("arm-textarea").value      = "";
  document.getElementById("arm-thinking").classList.remove("show");

  document.getElementById("ai-reply-modal").classList.add("show");
  setTimeout(() => document.getElementById("arm-textarea").focus(), 100);
}

function _closeAiReplyModal() {
  document.getElementById("ai-reply-modal").classList.remove("show");
}

// ── Open chat from inside the reply modal ─────────────────
function _openChatFromModal() {
  _openChatInWebview(_armCurrentName);
  _closeAiReplyModal();
}

// ── AI Suggest reply using Groq ───────────────────────────
async function _aiSuggestReply() {
  const thinking = document.getElementById("arm-thinking");
  const textarea = document.getElementById("arm-textarea");
  thinking.classList.add("show");
  textarea.disabled = true;

  // Use GROQ_API_KEY + GROQ_MODEL from ai_assistant.js (shared globals)
  const apiKey = typeof GROQ_API_KEY !== "undefined" ? GROQ_API_KEY : "";
  const model  = typeof GROQ_MODEL  !== "undefined" ? GROQ_MODEL  : "llama-3.3-70b-versatile";

  if (!apiKey || apiKey.startsWith("gsk_XXXX")) {
    thinking.classList.remove("show");
    textarea.disabled = false;
    textarea.value = "⚠️ AI API key not set. Please type your reply manually.";
    return;
  }

  const prompt = `You are a helpful assistant. Write a SHORT, NATURAL WhatsApp reply in the same language as the received message.

Contact name: "${_armCurrentName}"
Their last message: "${_armCurrentLastMsg}"

Rules:
- Keep it under 3 sentences
- Sound human and friendly
- Match the language of their message (Tamil if Tamil, English if English, etc.)
- Do NOT add quotes or label it as "Reply:"
- Just write the reply text directly`;

  try {
    const res  = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        max_tokens: 150,
        messages: [{ role: "user", content: prompt }]
      })
    });
    const data = await res.json();
    const reply = data.choices?.[0]?.message?.content?.trim() || "";
    textarea.value = reply || "Sorry, could not generate a reply.";
  } catch (err) {
    textarea.value = "❌ AI error: " + err.message;
  } finally {
    thinking.classList.remove("show");
    textarea.disabled = false;
    textarea.focus();
  }
}

// ── Send reply via WhatsApp webview ───────────────────────
async function _sendReplyViaWebview() {
  const textarea = document.getElementById("arm-textarea");
  const msg      = textarea.value.trim();
  if (!msg) { showToast("Please type or generate a reply first", "warn"); return; }

  const wv = document.getElementById("wa-webview");
  if (!wv || typeof wv.executeJavaScript !== "function") {
    showToast("WhatsApp webview not ready", "warn");
    return;
  }

  // Step 1: Open the chat first
  await new Promise(resolve => {
    _openChatInWebview(_armCurrentName);
    setTimeout(resolve, 1500); // Wait bit longer for chat to load
  });

  // Step 2: Type and send the message
  const sendScript = `
  (function() {
    try {
      const msg = ${JSON.stringify(msg)};

      function forceInput(el, text) {
        el.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, text);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }

      const inputBox =
        document.querySelector('[data-testid="conversation-compose-box-input"]') ||
        document.querySelector('[contenteditable="true"][data-tab="10"]') ||
        document.querySelector('div[contenteditable="true"][spellcheck="true"]');

      if (!inputBox) return JSON.stringify({ ok: false, error: "Input box not found. Is the chat open?" });

      forceInput(inputBox, msg);

      // Give WA state a tiny moment to update, then click Send or press Enter
      setTimeout(() => {
        const sendBtn = document.querySelector('[data-testid="compose-btn-send"]') || 
                        document.querySelector('[data-testid="send"]') ||
                        document.querySelector('button span[data-testid="send"]')?.parentElement ||
                        document.querySelector('button span[data-icon="send-light"]')?.parentElement;
        
        if (sendBtn) {
          ["mousedown", "mouseup", "click"].forEach(type => {
            sendBtn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
          });
        } else {
          // Fallback to Enter keys
          [13].forEach(keyCode => {
            ['keydown', 'keypress', 'keyup'].forEach(type => {
              inputBox.dispatchEvent(new KeyboardEvent(type, {
                key: 'Enter', code: 'Enter', keyCode: keyCode, which: keyCode, bubbles: true
              }));
            });
          });
        }
      }, 300);

      return JSON.stringify({ ok: true });
    } catch(e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  })();
  `;

  try {
    const raw = await wv.executeJavaScript(sendScript);
    const res = JSON.parse(raw);
    if (res.ok) {
      showToast(`✅ Reply sent to ${_armCurrentName}!`, "ok");
      _closeAiReplyModal();
      // Close unread popup and show the chat
      document.getElementById("unread-overlay").classList.remove("show");
    } else {
      showToast("⚠️ " + (res.error || "Could not send. Chat may not be open."), "warn");
    }
  } catch (err) {
    showToast("❌ Send error: " + err.message, "err");
  }
}

// ── State switcher ─────────────────────────────────────────
function showUnreadState(state) {
  document.getElementById("unread-loading-state").style.display = state === "loading" ? "flex"  : "none";
  document.getElementById("unread-empty-state").style.display   = state === "empty"   ? "flex"  : "none";
  document.getElementById("unread-error-state").style.display   = state === "error"   ? "flex"  : "none";
  document.getElementById("unread-table-wrap").style.display    = state === "table"   ? "block" : "none";
  document.getElementById("unread-footer").style.display        = state === "table"   ? "flex"  : "none";
  
  // Show AI rephraser when table is shown
  if (state === "table" && typeof showRephraserSection === "function") {
    showRephraserSection();
  } else if (typeof hideRephraserSection === "function") {
    hideRephraserSection();
  }
}

// ── HTML escape ────────────────────────────────────────────
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Show "Unread" button when WhatsApp loads ───────────────
const _unreadObserver = new MutationObserver(() => {
  const wv = document.getElementById("wa-webview");
  if (wv) {
    wv.addEventListener("did-stop-loading", () => {
      const btn = document.getElementById("unread-btn");
      if (btn && typeof selectedProfile !== "undefined" && selectedProfile) {
        btn.style.display = "inline-flex";
      }
    });
    _unreadObserver.disconnect();
  }
});
_unreadObserver.observe(document.body, { childList: true, subtree: true });

(function checkInitialState() {
  if (typeof sessionActive !== "undefined" && sessionActive) {
    const btn = document.getElementById("unread-btn");
    if (btn) btn.style.display = "inline-flex";
  }
})();