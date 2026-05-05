"use strict";

const LOCAL_API = window.CONFIG.LOCAL_API_URL;
const API = window.CONFIG.API_BASE_URL;

// 🔥 SCRAPE FUNCTION
function startScrape() {
  const sender = document.getElementById("sender").value.trim();
  const receiver = document.getElementById("receiver").value.trim();
  const status = document.getElementById("status-box");

  if (!sender || !receiver) {
    status.innerText = "❌ Enter sender & receiver";
    return;
  }

  status.innerText = "⏳ Scraping...";

  fetch(LOCAL_API + "/scrape-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sender, receiver })
  })
  .then(res => {
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return res.json();
  })
  .then(data => {
    if (data.error) {
      status.innerText = "❌ " + data.error;
    } else {
      status.innerText = "✅ Chat Scraped Successfully!";
      // ✅ FIX: Always use direct scrape result — never call loadChat()
      // loadChat() reads from DB which stores sender_number as text (shows phone number as message)
      if (data.chat && data.chat.length > 0) {
        renderChat(data.chat, sender);
      } else {
        document.getElementById("chat-box").innerHTML =
          "<div style='text-align:center;color:gray;padding:20px'>No messages found in this chat</div>";
      }
    }
  })
  .catch(err => {
    console.error("Scrape error:", err);
    status.innerText = "❌ " + (err.message || "Failed to connect local sender");
  });
}

// 🔥 RENDER WHATSAPP UI — FIXED
function renderChat(chat, mySenderNumber) {
  const box = document.getElementById("chat-box");
  box.innerHTML = "";

  if (!chat || !chat.length) {
    box.innerHTML = "<div style='text-align:center;color:gray;padding:20px'>No messages found</div>";
    return;
  }

  // ✅ Sort oldest→newest (WhatsApp style: top=old, bottom=new)
  const sorted = [...chat].sort((a, b) => {
    const ta = a.sent_at || a.time || a.timestamp || "";
    const tb = b.sent_at || b.time || b.timestamp || "";
    return ta > tb ? 1 : -1;
  });

  sorted.forEach((msg, idx) => {
    // ✅ FIX 1: Detect outgoing correctly
    const isYou =
      msg.sender === "You" ||
      msg.status === "sent" ||
      msg.from === "me" ||
      (mySenderNumber && msg.sender_number === mySenderNumber);

    // ✅ FIX 2: Extract ONLY message text — never fall back to sender/number fields
    const text = msg.message || msg.text || msg.content || msg.body || "(empty message)";

    // ✅ FIX 3: Format ISO timestamp → readable IST
    let timestamp = msg.sent_at || msg.time || msg.timestamp || "";
    if (timestamp && timestamp.includes("T")) {
      try {
        timestamp = new Date(timestamp).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "2-digit", month: "short", year: "numeric",
          hour: "2-digit", minute: "2-digit", hour12: true
        }) + " IST";
      } catch (e) { /* keep original */ }
    }

    const div = document.createElement("div");
    div.className = "wa-msg " + (isYou ? "you" : "user");
    div.innerHTML = `
      <div style="word-wrap:break-word;margin-bottom:4px;">${text}</div>
      <div class="wa-time">${timestamp}</div>
    `;
    box.appendChild(div);
  });

  box.scrollTop = box.scrollHeight;
}

// 🔥 CONFIG INIT
async function initScraper() {
  const token = localStorage.getItem("wa_token");
  try {
    await fetch(LOCAL_API + "/set-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ server_url: API, token: token })
    });
  } catch (e) {
    console.warn("set-config failed:", e);
  }
}

window.addEventListener("DOMContentLoaded", initScraper);