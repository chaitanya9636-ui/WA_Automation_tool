"use strict";

const API = window.CONFIG.API_BASE_URL;

const state = {
  rows: [],
  filename: "whatsapp_template.xlsx",
  msgMode: "ai",
  senderNumbers: [],
  receiverNumbers: [],
};

let overlayEl = null;

// Helper to get auth token
function getAuthToken() {
  const token = localStorage.getItem("wa_token");
  if (!token) {
    window.location.href = "/login.html";
    throw new Error("Not authenticated");
  }
  return token;
}

// Wrapper for fetch with auth
async function authFetch(url, options = {}) {
  const token = getAuthToken();
  const headers = {
    ...options.headers,
    "Authorization": `Bearer ${token}`
  };

  const response = await fetch(url, { ...options, headers });
  if (response.status === 401) {
    localStorage.removeItem("wa_token");
    window.location.href = "/login.html";
    throw new Error("Session expired. Please login again.");
  }
  return response;
}

// Wrapper for POST with auth
async function apiPost(path, body) {
  const res = await authFetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.detail || "Request failed");
  }
  return res.json();
}

// Wrapper for GET with auth
async function apiGet(path) {
  const res = await authFetch(API + path);
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.detail || "Request failed");
  }
  return res.json();
}

// ══════════════════════════════════════════════════════════
//  INIT
// ══════════════════════════════════════════════════════════
window.addEventListener("DOMContentLoaded", async () => {
  // Check if authenticated
  if (!localStorage.getItem("wa_token")) {
    window.location.href = "/login.html";
    return;
  }

  try {
    await loadFromDB();
    populateDropdowns();
    renderTable();
  } catch (e) {
    console.warn("Init error:", e.message);
    toast(e.message, "error");
  }
});

async function loadFromDB() {
  try {
    const sData = await apiGet("/senders");
    const rData = await apiGet("/receivers");

    const clean = v => String(v || "").replace(/\.0+$/, "").trim();
    (sData.senders || []).map(clean).filter(Boolean).forEach(v => {
      if (!state.senderNumbers.includes(v)) state.senderNumbers.push(v);
    });
    (rData.receivers || []).map(clean).filter(Boolean).forEach(v => {
      if (!state.receiverNumbers.includes(v)) state.receiverNumbers.push(v);
    });
  } catch (e) {
    console.warn("DB load skipped:", e.message);
    throw e;
  }
}

// ══════════════════════════════════════════════════════════
//  SOURCE
// ══════════════════════════════════════════════════════════
function onSourceChange() {
  const src = document.querySelector('input[name="source"]:checked').value;
  document.getElementById("upload-area").style.display = src === "existing" ? "" : "none";
  if (src === "new") {
    state.rows = []; state.filename = "whatsapp_template.xlsx";
    document.getElementById("file-label").textContent = "New file";
    renderTable();
  }
}

// ══════════════════════════════════════════════════════════
//  FILE UPLOAD
// ══════════════════════════════════════════════════════════
function onDrop(e) {
  e.preventDefault();
  document.getElementById("dropzone").classList.remove("over");
  const f = e.dataTransfer.files[0];
  if (f) uploadFile(f);
}

function onFileSelect(e) {
  const f = e.target.files[0];
  if (f) uploadFile(f);
}

async function uploadFile(file) {
  showOverlay("Reading Excel...");
  try {
    const form = new FormData();
    form.append("file", file);

    const token = getAuthToken();
    const res = await fetch(`${API}/upload-excel`, {
      method: "POST",
      body: form,
      headers: {
        "Authorization": "Bearer " + token
      }
    });

    if (res.status === 401) {
      localStorage.removeItem("wa_token");
      window.location.href = "/login.html";
      throw new Error("Session expired");
    }

    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();

    state.filename = data.filename || file.name;
    state.rows = data.rows || [];

    document.getElementById("file-label").textContent =
      `📄 ${state.filename} — ${state.rows.length} rows loaded`;

    populateDropdowns();
    renderTable();

  } catch (e) {
    toast("Upload failed: " + e.message, "error");
  } finally {
    hideOverlay();
  }
}

// ══════════════════════════════════════════════════════════
//  DROPDOWNS
// ══════════════════════════════════════════════════════════
function populateDropdowns() {
  buildDropdown("sender-num-sel", "sender-num-new", "sender-num-input", state.senderNumbers);
  buildDropdown("receiver-num-sel", "receiver-num-new", "receiver-num-input", state.receiverNumbers);
}

function buildDropdown(selId, newDivId, inputId, items) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = "— select —";
  sel.appendChild(blank);

  items.forEach(v => {
    const o = document.createElement("option");
    o.value = o.textContent = String(v);
    sel.appendChild(o);
  });

  const add = document.createElement("option");
  add.value = "__new__";
  add.textContent = "＋ Add new...";
  sel.appendChild(add);

  if (prev && prev !== "__new__") sel.value = prev;
}

function onSenderNumSel() {
  const sel = document.getElementById("sender-num-sel");
  const div = document.getElementById("sender-num-new");
  if (div) div.style.display = sel.value === "__new__" ? "" : "none";
  if (sel.value === "__new__") document.getElementById("sender-num-input").focus();
}

function onReceiverNumSel() {
  const sel = document.getElementById("receiver-num-sel");
  const div = document.getElementById("receiver-num-new");
  if (div) div.style.display = sel.value === "__new__" ? "" : "none";
  if (sel.value === "__new__") document.getElementById("receiver-num-input").focus();
  checkReceiverHistory(sel.value);
}

async function checkReceiverHistory(receiverNum) {
  const bar = document.getElementById("suggest-bar");
  const meta = document.getElementById("suggest-meta");
  const panel = document.getElementById("suggestion-panel");

  if (!receiverNum || receiverNum === "__new__") {
    if (bar) bar.style.display = "none";
    if (panel) panel.style.display = "none";
    return;
  }

  try {
    const data = await apiGet(`/history/receiver/${receiverNum}?limit=5`);
    const count = data.count || 0;
    if (count > 0 && meta) {
      meta.textContent = `${count} past message${count > 1 ? "s" : ""}`;
      if (bar) bar.style.display = "flex";
    } else if (bar) {
      bar.style.display = "none";
    }
  } catch (e) {
    if (bar) bar.style.display = "none";
  }
}

function getDropdownValue(selId, inputId) {
  const sel = document.getElementById(selId);
  const input = document.getElementById(inputId);
  return (sel.value === "__new__" || sel.value === "")
    ? (input ? input.value.trim() : "")
    : sel.value;
}

// ══════════════════════════════════════════════════════════
//  MESSAGE MODE
// ══════════════════════════════════════════════════════════
function setMsgMode(mode, btn) {
  state.msgMode = mode;
  document.querySelectorAll(".msg-tab").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");

  const aiPanel = document.getElementById("msg-ai-panel");
  const manualPanel = document.getElementById("msg-manual-panel");
  if (aiPanel) aiPanel.style.display = mode === "ai" ? "" : "none";
  if (manualPanel) manualPanel.style.display = mode === "manual" ? "" : "none";
}

function insertPlaceholder(ph) {
  const ta = document.getElementById("msg-manual");
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + ph + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + ph.length;
  ta.focus();
}

// ══════════════════════════════════════════════════════════
//  GROQ API KEY MANAGEMENT
// ══════════════════════════════════════════════════════════

// ── Per-user storage keys: user1 and user2 never share Groq keys
function _groqKeyName() { return "wa_groq_api_key__" + (localStorage.getItem("wa_user") || "default"); }
function _groqModelName() { return "wa_groq_model__" + (localStorage.getItem("wa_user") || "default"); }

function getGroqKey() { return localStorage.getItem(_groqKeyName()) || ""; }
function getGroqModel() { return localStorage.getItem(_groqModelName()) || "llama-3.3-70b-versatile"; }

function openAISettings() {
  const modal = document.getElementById("ai-settings-modal");
  if (!modal) return;
  // Load saved values
  const savedKey = getGroqKey();
  const inp = document.getElementById("groq-api-key-input");
  const mdl = document.getElementById("groq-model-select");
  if (inp) inp.value = savedKey;
  if (mdl) mdl.value = getGroqModel();
  // Show which user's key this is
  const usernameLabel = document.getElementById("ai-modal-username");
  if (usernameLabel) usernameLabel.textContent = (localStorage.getItem("wa_user") || "this user");
  // Reset status
  const statusBar = document.getElementById("groq-status-bar");
  if (statusBar) statusBar.style.display = "none";
  const val = document.getElementById("groq-key-validation");
  if (val) val.style.display = "none";
  modal.style.display = "flex";
}

function closeAISettings() {
  const modal = document.getElementById("ai-settings-modal");
  if (modal) modal.style.display = "none";
}

function closeAISettingsOutside(event) {
  const modal = document.getElementById("ai-settings-modal");
  if (event.target === modal) closeAISettings();
}

function toggleKeyVisibility() {
  const inp = document.getElementById("groq-api-key-input");
  const icon = document.getElementById("eye-icon");
  if (!inp) return;
  const isPass = inp.type === "password";
  inp.type = isPass ? "text" : "password";
  if (icon) {
    icon.innerHTML = isPass
      ? `<path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.4"/><line x1="2" y1="2" x2="14" y2="14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`
      : `<path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.5" stroke="currentColor" stroke-width="1.4"/>`;
  }
}

function onGroqKeyInput() {
  const inp = document.getElementById("groq-api-key-input");
  const val = document.getElementById("groq-key-validation");
  if (!inp || !val) return;
  const key = inp.value.trim();
  if (!key) { val.style.display = "none"; return; }
  if (key.startsWith("gsk_") && key.length > 20) {
    val.style.cssText = "font-size:11.5px;display:block;color:#2e7d32;";
    val.textContent = "✓ Valid Groq key format";
  } else {
    val.style.cssText = "font-size:11.5px;display:block;color:#c62828;";
    val.textContent = "⚠ Key should start with gsk_ — check console.groq.com";
  }
}

function saveGroqKey() {
  const inp = document.getElementById("groq-api-key-input");
  const mdl = document.getElementById("groq-model-select");
  const key = inp ? inp.value.trim() : "";
  if (!key) { toast("Please enter the API key", "error"); return; }
  localStorage.setItem(_groqKeyName(), key);
  localStorage.setItem(_groqModelName(), mdl ? mdl.value : "llama-3.3-70b-versatile");
  updateAISettingsBtn();
  toast("✅ Groq API key saved!", "ok");
  closeAISettings();
}

function clearGroqKey() {
  localStorage.removeItem(_groqKeyName());
  localStorage.removeItem(_groqModelName());
  const inp = document.getElementById("groq-api-key-input");
  if (inp) inp.value = "";
  updateAISettingsBtn();
  const statusBar = document.getElementById("groq-status-bar");
  if (statusBar) statusBar.style.display = "none";
  toast("🗑 Groq API key cleared", "");
}

async function testGroqKey() {
  const inp = document.getElementById("groq-api-key-input");
  const mdl = document.getElementById("groq-model-select");
  const key = inp ? inp.value.trim() : "";
  const model = mdl ? mdl.value : "llama3-8b-8192";
  const btn = document.getElementById("groq-test-btn");
  const statusBar = document.getElementById("groq-status-bar");

  if (!key) { toast("Please enter the API key", "error"); return; }

  if (btn) { btn.disabled = true; btn.textContent = "Testing..."; }
  if (statusBar) { statusBar.style.display = "none"; }

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + key
      },
      body: JSON.stringify({
        model: model,
        messages: [{ role: "user", content: "Say OK" }],
        max_tokens: 5
      })
    });

    if (res.ok) {
      statusBar.style.cssText = "display:block;padding:10px 14px;border-radius:8px;font-size:12.5px;font-weight:500;background:#e8f5e9;border:1.5px solid #a5d6a7;color:#2e7d32;";
      statusBar.textContent = "✅ Connection successful! Key is valid.";
    } else {
      const err = await res.json().catch(() => ({}));
      statusBar.style.cssText = "display:block;padding:10px 14px;border-radius:8px;font-size:12.5px;font-weight:500;background:#ffebee;border:1.5px solid #ef9a9a;color:#c62828;";
      statusBar.textContent = "❌ " + (err.error?.message || "Invalid API key");
    }
  } catch (e) {
    statusBar.style.cssText = "display:block;padding:10px 14px;border-radius:8px;font-size:12.5px;font-weight:500;background:#fff3e0;border:1.5px solid #ffcc02;color:#e65100;";
    statusBar.textContent = "⚠ Network error: " + e.message;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "✨ Test Connection"; }
  }
}

function updateAISettingsBtn() {
  const btn = document.getElementById("ai-key-status");
  if (!btn) return;
  const key = getGroqKey();
  if (key) {
    btn.textContent = "AI Key ✓";
    const parent = document.getElementById("ai-settings-btn");
    if (parent) {
      parent.style.background = "rgba(46,125,50,0.2)";
      parent.style.borderColor = "rgba(46,125,50,0.4)";
      parent.style.color = "#69db7c";
    }
  } else {
    btn.textContent = "AI Settings";
    const parent = document.getElementById("ai-settings-btn");
    if (parent) {
      parent.style.background = "rgba(251,191,36,0.15)";
      parent.style.borderColor = "rgba(251,191,36,0.35)";
      parent.style.color = "#fbbf24";
    }
  }
}

// ── Call on page load
window.addEventListener("DOMContentLoaded", () => {
  updateAISettingsBtn();
}, { once: false });

// ══════════════════════════════════════════════════════════
//  GROQ DIRECT API CALL (Frontend → Groq, no server needed)
// ══════════════════════════════════════════════════════════
async function generateWithGroq(prompt, name, company, brand, useName, useCompany, useBrand) {
  const key = getGroqKey();
  const model = getGroqModel();

  const placeholderInstructions = [];
  if (useName) placeholderInstructions.push("Use the literal text {name} as a placeholder where the person's name should appear");
  if (useCompany) placeholderInstructions.push("Use the literal text {company} as a placeholder where the company name should appear");
  if (useBrand) placeholderInstructions.push("Use the literal text {brand} as a placeholder where the brand name should appear");

  const systemPrompt = `You are an expert WhatsApp business message writer. Write short, natural, professional WhatsApp messages in the SAME language the user writes in (Tamil if Tamil, English if English).
${placeholderInstructions.length > 0 ? "\nPLACEHOLDER RULES:\n" + placeholderInstructions.join("\n") + "\n\nIMPORTANT: Use ONLY these exact placeholders. Do not substitute real values." : "Do not use any placeholders — write the message with actual values if provided."}
Keep messages concise (2-5 sentences). No subject lines. Output ONLY the message text, nothing else.`;

  const userMsg = `Write a WhatsApp message for: ${prompt}
${name ? "Person name: " + name : ""}
${company ? "Company: " + company : ""}
${brand ? "Brand: " + brand : ""}`.trim();

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + key
    },
    body: JSON.stringify({
      model: model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMsg }
      ],
      max_tokens: 400,
      temperature: 0.7
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || "Groq API error " + res.status);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || "";
}

// ══════════════════════════════════════════════════════════
//  AI GENERATE MESSAGE (UPDATED - ONLY SELECTED PLACEHOLDERS)
// ══════════════════════════════════════════════════════════
async function generateMessage() {
  const prompt = document.getElementById("ai-prompt").value.trim();
  if (!prompt) { toast("Please enter a prompt", "error"); return; }

  const useName = document.getElementById("use-name").checked;
  const useCompany = document.getElementById("use-company").checked;
  const useBrand = document.getElementById("use-brand").checked;

  const name = document.getElementById("f-name").value.trim();
  const company = document.getElementById("f-company").value.trim();
  const brand = document.getElementById("f-brand").value.trim();

  // Validate: if placeholder is selected, value must exist
  if (useName && !name) {
    toast("❌ Name is required when {name} placeholder is selected", "error");
    return;
  }
  if (useCompany && !company) {
    toast("❌ Company is required when {company} placeholder is selected", "error");
    return;
  }
  if (useBrand && !brand) {
    toast("❌ Brand is required when {brand} placeholder is selected", "error");
    return;
  }

  const btn = document.getElementById("gen-btn");
  const txt = document.getElementById("gen-txt");
  if (btn) btn.disabled = true;
  if (txt) txt.textContent = "Generating...";

  // Show which placeholders will be used
  const activePlaceholders = [];
  if (useName) activePlaceholders.push("{name}");
  if (useCompany) activePlaceholders.push("{company}");
  if (useBrand) activePlaceholders.push("{brand}");

  const placeholderMsg = activePlaceholders.length > 0
    ? `Using placeholders: ${activePlaceholders.join(", ")}`
    : "No placeholders will be used";

  showOverlay(`AI is writing message... ${placeholderMsg}`);

  try {
    let message = "";
    const groqKey = getGroqKey();

    if (groqKey) {
      // ✅ If Groq API key exists — call Groq directly (bypasses server)
      message = await generateWithGroq(prompt, name, company, brand, useName, useCompany, useBrand);
    } else {
      // ✅ If no Groq key — use server-side AI call
      const data = await apiPost("/ai-message", {
        prompt,
        name,
        company,
        brand,
        use_name: useName,
        use_company: useCompany,
        use_brand: useBrand
      });
      message = data.message || "";
    }

    const data = { message };

    const preview = document.getElementById("msg-preview");
    const wrap = document.getElementById("msg-preview-wrap");

    if (preview) {
      preview.value = data.message || "";

      // Update placeholder info display
      const msgPreviewBar = document.querySelector(".msg-preview-bar");
      if (msgPreviewBar) {
        // Remove existing tag
        const existingTag = msgPreviewBar.querySelector(".placeholder-info");
        if (existingTag) existingTag.remove();

        // Add new tag showing which placeholders are active
        if (activePlaceholders.length > 0) {
          const infoTag = document.createElement("span");
          infoTag.className = "msg-preview-tag placeholder-info";
          infoTag.style.background = "#e8eaf6";
          infoTag.style.color = "#283593";
          infoTag.style.marginLeft = "8px";
          infoTag.innerHTML = `🔖 ${activePlaceholders.join(", ")}`;
          msgPreviewBar.appendChild(infoTag);
        } else {
          const noPhTag = document.createElement("span");
          noPhTag.className = "msg-preview-tag placeholder-info";
          noPhTag.style.background = "#f5f5f5";
          noPhTag.style.color = "#666";
          noPhTag.style.marginLeft = "8px";
          noPhTag.innerHTML = `📝 No placeholders`;
          msgPreviewBar.appendChild(noPhTag);
        }
      }

      // Show preview of how message will look with actual values (for reference)
      let previewWithValues = data.message || "";
      if (useName && name) previewWithValues = previewWithValues.replace(/{name}/g, `[${name}]`);
      if (useCompany && company) previewWithValues = previewWithValues.replace(/{company}/g, `[${company}]`);
      if (useBrand && brand) previewWithValues = previewWithValues.replace(/{brand}/g, `[${brand}]`);

      // Add a small tooltip to show preview
      preview.title = `Preview with values:\n${previewWithValues}`;
    }

    if (wrap) wrap.style.display = "";

    const successMsg = activePlaceholders.length > 0
      ? `✓ Message generated with ${activePlaceholders.join(", ")}`
      : "✓ Message generated (no placeholders)";
    toast(successMsg, "ok");

  } catch (e) {
    toast("Error: " + e.message, "error");
  } finally {
    if (btn) btn.disabled = false;
    if (txt) txt.textContent = "Generate ✦";
    hideOverlay();
  }
}

// ══════════════════════════════════════════════════════════
//  ADD ROW TO TABLE
// ══════════════════════════════════════════════════════════
function addRowToTable() {
  const senderProfile = document.getElementById("f-sender-profile").value.trim();
  const senderNumber = getDropdownValue("sender-num-sel", "sender-num-input");
  const receiverNumber = getDropdownValue("receiver-num-sel", "receiver-num-input");
  const name = document.getElementById("f-name").value.trim();
  const company = document.getElementById("f-company").value.trim();
  const brand = document.getElementById("f-brand").value.trim();

  let message = "";
  if (state.msgMode === "ai") {
    message = document.getElementById("msg-preview").value.trim();
  } else {
    message = document.getElementById("msg-manual").value.trim();
  }

  if (!senderNumber) { toast("Sender Number required", "error"); return; }
  if (!receiverNumber) { toast("Receiver Number required", "error"); return; }
  if (!name) { toast("Name required", "error"); return; }
  if (!message) { toast("Message required", "error"); return; }

  state.rows.push({
    s_no: state.rows.length + 1,
    sender_profile: senderProfile,
    sender_number: senderNumber,
    receiver_number: receiverNumber,
    name, company, brand, message
  });

  if (senderNumber && !state.senderNumbers.includes(senderNumber))
    state.senderNumbers.push(senderNumber);
  if (receiverNumber && !state.receiverNumbers.includes(receiverNumber))
    state.receiverNumbers.push(receiverNumber);

  populateDropdowns();
  renderTable();
  resetForm();
  toast("Row added ✓", "ok");
}

function resetForm() {
  const fields = ["f-sender-profile", "f-name", "f-company", "f-brand", "ai-prompt"];
  fields.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });

  ["sender-num-sel", "receiver-num-sel"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });

  ["sender-num-new", "receiver-num-new"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });

  ["sender-num-input", "receiver-num-input"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });

  const previewWrap = document.getElementById("msg-preview-wrap");
  const msgPreview = document.getElementById("msg-preview");
  const msgManual = document.getElementById("msg-manual");

  if (msgPreview) msgPreview.value = "";
  if (previewWrap) previewWrap.style.display = "none";
  if (msgManual) msgManual.value = "";

  const suggestBar = document.getElementById("suggest-bar");
  const suggestPanel = document.getElementById("suggestion-panel");
  if (suggestBar) suggestBar.style.display = "none";
  if (suggestPanel) suggestPanel.style.display = "none";

  _suggestedMessage = "";
}

// ══════════════════════════════════════════════════════════
//  TABLE RENDER
// ══════════════════════════════════════════════════════════
function renderTable() {
  const body = document.getElementById("tbl-body");
  const countPill = document.getElementById("row-count-pill");

  if (countPill) countPill.textContent = `${state.rows.length} rows`;

  if (!body) return;

  if (!state.rows.length) {
    body.innerHTML = `<tr><td colspan="9"><div class="empty-state">No rows yet — fill the form above and click Add to Table</div></td></tr>`;
    return;
  }

  body.innerHTML = state.rows.map((row, idx) => `
    <tr>
      <td style="color:var(--muted)">${row.s_no}</td>
      <td class="cell-edit" onclick="editCell(this,${idx},'sender_profile')">${esc(row.sender_profile || '—')}</td>
      <td><span class="num-chip">${esc(String(row.sender_number || '—'))}</span></td>
      <td><span class="num-chip">${esc(String(row.receiver_number || '—'))}</span></td>
      <td class="cell-edit" onclick="editCell(this,${idx},'name')">${esc(row.name || '—')}</td>
      <td class="cell-edit" onclick="editCell(this,${idx},'company')" style="color:var(--muted)">${esc(row.company || '—')}</td>
      <td class="cell-edit" onclick="editCell(this,${idx},'brand')" style="color:var(--muted)">${esc(row.brand || '—')}</td>
      <td class="cell-msg" title="${esc(row.message || '')}">${esc(row.message || '—')}</td>
      <td><button class="del-row-btn" onclick="deleteRow(${idx})">✕</button></td>
    </tr>
  `).join("");
}

function editCell(td, idx, col) {
  if (td.querySelector("input,textarea")) return;
  const cur = String(state.rows[idx][col] ?? "");
  const isMsg = col === "message";
  td.innerHTML = isMsg ?
    `<textarea autofocus rows="2">${esc(cur)}</textarea>` :
    `<input type="text" value="${esc(cur)}" autofocus/>`;
  const inp = td.querySelector("input,textarea");
  if (inp) inp.focus();
  if (!isMsg && inp) inp.setSelectionRange(inp.value.length, inp.value.length);

  const commit = () => {
    state.rows[idx][col] = inp.value;
    renderTable();
  };
  if (inp) {
    inp.addEventListener("blur", commit);
    inp.addEventListener("keydown", e => {
      if (e.key === "Enter" && !isMsg) { e.preventDefault(); commit(); }
      if (e.key === "Escape") renderTable();
    });
  }
}

function deleteRow(idx) {
  state.rows.splice(idx, 1);
  state.rows.forEach((r, i) => { r.s_no = i + 1; });
  renderTable();
}

// ══════════════════════════════════════════════════════════
//  SUGGEST MESSAGE
// ══════════════════════════════════════════════════════════
let _suggestedMessage = "";

async function suggestMessage() {
  const receiverNum = getDropdownValue("receiver-num-sel", "receiver-num-input");
  if (!receiverNum) { toast("Select a receiver number first", "error"); return; }

  const useName = document.getElementById("use-name").checked;
  const useCompany = document.getElementById("use-company").checked;
  const useBrand = document.getElementById("use-brand").checked;
  const name = useName ? document.getElementById("f-name").value.trim() : "";
  const company = useCompany ? document.getElementById("f-company").value.trim() : "";
  const brand = useBrand ? document.getElementById("f-brand").value.trim() : "";

  const btn = document.getElementById("suggest-btn");
  const txt = document.getElementById("suggest-btn-txt");
  if (btn) btn.disabled = true;
  if (txt) txt.textContent = "Analysing...";
  showOverlay("Analysing previous messages...");

  try {
    const groqKey = getGroqKey();

    if (groqKey) {
      // ✅ If Groq key exists — fetch history from server, generate with Groq
      let histData = { messages: [], count: 0 };
      try {
        histData = await apiGet(`/history/receiver/${receiverNum}?limit=5`);
      } catch (e) { /* history fetch fail ok */ }

      const lastMsg = (histData.messages || [])[0];
      const lastMsgText = lastMsg ? (lastMsg.message || lastMsg.text || "") : "";
      const lastSentAt = lastMsg ? (lastMsg.sent_at || lastMsg.date || "") : "";
      const count = histData.count || (histData.messages || []).length;

      const contextPrompt = lastMsgText
        ? `Previous message sent to this customer (${lastSentAt}): "${lastMsgText}"\n\nWrite a smart follow-up WhatsApp message.`
        : "Write a follow-up WhatsApp message for this customer.";

      const suggestedText = await generateWithGroq(
        contextPrompt, name, company, brand, useName, useCompany, useBrand
      );

      _suggestedMessage = suggestedText;

      const context = document.getElementById("suggestion-context");
      if (context) context.textContent = count > 0 ? `Based on ${count} previous message${count > 1 ? "s" : ""}` : "Fresh suggestion";

      const lastWrap = document.getElementById("suggestion-last-msg");
      if (lastMsgText && lastWrap) {
        lastWrap.innerHTML = `<span style="opacity:0.6">Last sent (${esc(lastSentAt)}):</span><br>${esc(lastMsgText)}`;
        lastWrap.style.display = "";
      } else if (lastWrap) {
        lastWrap.style.display = "none";
      }

    } else {
      // ✅ If no Groq key — use server AI
      const data = await apiPost("/ai-suggest", {
        receiver_number: receiverNum,
        name, company, brand,
        use_name: useName, use_company: useCompany, use_brand: useBrand
      });

      _suggestedMessage = data.message || "";

      const context = document.getElementById("suggestion-context");
      if (context) context.textContent = `Based on ${data.based_on} previous message${data.based_on > 1 ? "s" : ""}`;

      const lastWrap = document.getElementById("suggestion-last-msg");
      if (data.last_message && lastWrap) {
        lastWrap.innerHTML = `<span style="opacity:0.6">Last sent (${esc(data.last_sent_at)}):</span><br>${esc(data.last_message)}`;
        lastWrap.style.display = "";
      } else if (lastWrap) {
        lastWrap.style.display = "none";
      }
    }

    const suggestionText = document.getElementById("suggestion-text");
    const suggestionPanel = document.getElementById("suggestion-panel");

    if (suggestionText) suggestionText.textContent = _suggestedMessage;
    if (suggestionPanel) suggestionPanel.style.display = "";

    if (suggestionPanel) suggestionPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    toast("Suggestion ready ✦", "ok");

  } catch (e) {
    const msg = e.message.includes("No previous") ? e.message : "Error: " + e.message;
    toast(msg, "error");
  } finally {
    if (btn) btn.disabled = false;
    if (txt) txt.textContent = "✦ Suggest Message";
    hideOverlay();
  }
}

function useSuggestion() {
  if (!_suggestedMessage) return;
  const aiTab = document.querySelector('.msg-tab');
  setMsgMode("ai", aiTab);
  const msgPreview = document.getElementById("msg-preview");
  const previewWrap = document.getElementById("msg-preview-wrap");
  const suggestionPanel = document.getElementById("suggestion-panel");

  if (msgPreview) msgPreview.value = _suggestedMessage;
  if (previewWrap) previewWrap.style.display = "";
  if (suggestionPanel) suggestionPanel.style.display = "none";
  if (msgPreview) msgPreview.scrollIntoView({ behavior: "smooth", block: "nearest" });
  toast("Message added ✓", "ok");
}

function closeSuggestion() {
  const panel = document.getElementById("suggestion-panel");
  if (panel) panel.style.display = "none";
  _suggestedMessage = "";
}

// ══════════════════════════════════════════════════════════
//  SAVE / SAVE & DOWNLOAD / CANCEL
// ══════════════════════════════════════════════════════════
async function saveBuild() {
  if (!state.rows.length) { toast("No rows to save", "error"); return; }
  showOverlay("Saving to DB...");
  try {
    const count = state.rows.length;
    await apiPost("/save-build", { rows: state.rows, filename: state.filename });
    state.rows = [];
    renderTable();
    resetForm();
    toast(`Saved ${count} rows to DB ✓`, "ok");
  } catch (e) {
    toast("Save failed: " + e.message, "error");
  } finally {
    hideOverlay();
  }
}

async function saveAndDownload() {
  if (!state.rows.length) { toast("No rows to save", "error"); return; }
  showOverlay("Saving & downloading...");
  try {
    const token = getAuthToken();
    const res = await fetch(`${API}/save-and-download`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token
      },
      body: JSON.stringify({ rows: state.rows, filename: state.filename })
    });

    if (res.status === 401) {
      localStorage.removeItem("wa_token");
      window.location.href = "/login.html";
      throw new Error("Session expired");
    }

    if (!res.ok) throw new Error("Failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.filename;
    a.click();
    URL.revokeObjectURL(url);
    state.rows = [];
    renderTable();
    resetForm();
    toast("Saved to DB & downloaded ✓", "ok");
  } catch (e) {
    toast("Error: " + e.message, "error");
  } finally {
    hideOverlay();
  }
}

function cancelBuild() {
  if (!state.rows.length) return;
  showConfirm(
    "Cancel & delete?",
    `This will delete all ${state.rows.length} unsaved rows. Are you sure?`,
    () => { state.rows = []; renderTable(); toast("Cleared", "warn"); }
  );
}

// ══════════════════════════════════════════════════════════
//  EXCEL HISTORY MODAL
// ══════════════════════════════════════════════════════════
async function openExcelHistory() {
  const modal = document.getElementById("history-modal");
  const body = document.getElementById("history-modal-body");

  if (!modal || !body) return;
  modal.style.display = "flex";
  body.innerHTML = `<div class="empty-state"><div style="width:26px;height:26px;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:rot 0.7s linear infinite;margin:0 auto 10px"></div>Loading...</div>`;

  try {
    const data = await apiGet("/excel-history");
    const builds = data.builds || [];

    if (!builds.length) {
      body.innerHTML = `<div class="empty-state">No saved builds yet</div>`;
      return;
    }

    window._excelBuilds = builds;

    body.innerHTML = builds.map((b, i) => `
      <div class="build-item" id="build-item-${i}">
        <div class="build-info">
          <div class="build-filename">📄 ${esc(b.filename)}</div>
          <div class="build-meta">${b.row_count} rows &nbsp;·&nbsp; ${b.created_at}</div>
        </div>
        <div class="build-actions">
          <button class="build-view-btn" onclick="toggleBuildView(${i})">👁 View</button>
          <button class="build-dl-btn" onclick="downloadBuild(${i})">⬇ Download</button>
        </div>
      </div>
      <div class="build-rows-wrap" id="build-rows-${i}" style="display:none">
        <div class="build-rows-inner">
          <table class="build-rows-table">
            <thead>
              <th>s_no</th><th>sender_profile</th><th>sender_number</th>
              <th>receiver_number</th><th>name</th><th>company</th><th>brand</th><th>message</th>
            </thead>
            <tbody>
              ${(b.rows || []).map((r, ri) => `
                <tr>
                  <td>${esc(String(r.s_no || ''))}</td>
                  <td>${esc(String(r.sender_profile || ''))}</td>
                  <td><span class="num-chip">${esc(String(r.sender_number || ''))}</span></td>
                  <td><span class="num-chip">${esc(String(r.receiver_number || ''))}</span></td>
                  <td>${esc(String(r.name || ''))}</td>
                  <td style="color:var(--muted)">${esc(String(r.company || ''))}</td>
                  <td style="color:var(--muted)">${esc(String(r.brand || ''))}</td>
                  <td class="msg-expand-cell" onclick="toggleMsgExpand(this)">
                    <div class="msg-short">${esc(String(r.message || ''))}</div>
                    <div class="msg-full" style="display:none">${esc(String(r.message || ''))}</div>
                    <span class="msg-toggle-hint">▼ show full</span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `).join("");
  } catch (e) {
    body.innerHTML = `<div class="empty-state">Error: ${e.message}</div>`;
  }
}

async function downloadBuild(idx) {
  const build = window._excelBuilds?.[idx];
  if (!build) return;
  showOverlay("Building Excel...");
  try {
    const token = getAuthToken();
    const res = await fetch(`${API}/download-excel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token
      },
      body: JSON.stringify({ rows: build.rows, filename: build.filename })
    });

    if (res.status === 401) {
      localStorage.removeItem("wa_token");
      window.location.href = "/login.html";
      throw new Error("Session expired");
    }

    if (!res.ok) throw new Error("Download failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = build.filename;
    a.click();
    URL.revokeObjectURL(url);
    toast("Downloaded ✓", "ok");
  } catch (e) {
    toast("Error: " + e.message, "error");
  } finally {
    hideOverlay();
  }
}

function toggleMsgExpand(td) {
  const short = td.querySelector(".msg-short");
  const full = td.querySelector(".msg-full");
  const hint = td.querySelector(".msg-toggle-hint");
  if (!short || !full || !hint) return;
  const isOpen = full.style.display !== "none";
  short.style.display = isOpen ? "" : "none";
  full.style.display = isOpen ? "none" : "";
  hint.textContent = isOpen ? "▼ show full" : "▲ hide";
}

function toggleBuildView(idx) {
  const wrap = document.getElementById(`build-rows-${idx}`);
  const btn = document.querySelector(`#build-item-${idx} .build-view-btn`);
  if (!wrap) return;
  const isOpen = wrap.style.display !== "none";
  wrap.style.display = isOpen ? "none" : "";
  if (btn) btn.textContent = isOpen ? "👁 View" : "▲ Hide";
}

function closeExcelHistory(e) {
  const modal = document.getElementById("history-modal");
  if (!modal) return;
  if (!e || e.target === modal) {
    modal.style.display = "none";
  }
}

// ══════════════════════════════════════════════════════════
//  CONFIRM MODAL
// ══════════════════════════════════════════════════════════
let _confirmCb = null;

function showConfirm(title, msg, onYes) {
  const confirmTitle = document.getElementById("confirm-title");
  const confirmMsg = document.getElementById("confirm-msg");
  const confirmModal = document.getElementById("confirm-modal");

  if (confirmTitle) confirmTitle.textContent = title;
  if (confirmMsg) confirmMsg.textContent = msg;
  _confirmCb = onYes;
  if (confirmModal) confirmModal.style.display = "flex";
}

function closeConfirm() {
  const modal = document.getElementById("confirm-modal");
  if (modal) modal.style.display = "none";
  _confirmCb = null;
}

// ══════════════════════════════════════════════════════════
//  HELPERS
// ══════════════════════════════════════════════════════════
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function showOverlay(msg = "Loading...") {
  hideOverlay();
  overlayEl = document.createElement("div");
  overlayEl.className = "overlay";
  overlayEl.innerHTML = `<div class="spin"></div><p>${msg}</p>`;
  document.body.appendChild(overlayEl);
}

function hideOverlay() {
  if (overlayEl) overlayEl.remove();
  overlayEl = null;
}

function toast(msg, type = "") {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.className = `show ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = ""; }, 3000);
}

// Setup event listeners
document.addEventListener("DOMContentLoaded", () => {
  const confirmYesBtn = document.getElementById("confirm-yes-btn");
  if (confirmYesBtn) {
    confirmYesBtn.addEventListener("click", () => {
      if (_confirmCb) _confirmCb();
      closeConfirm();
    });
  }
});