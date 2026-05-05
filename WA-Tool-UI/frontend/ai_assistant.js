/**
 * ai_assistant.js — WA Tool AI Assistant (v4)
 * API: Groq (llama-3.3-70b-versatile)
 *
 * Fixes in v4:
 * ✅ Double-fetch bug fixed (was running fetchUnreadMessages twice)
 * ✅ unreadContext variable scoping bug fixed (let declared before if block)
 * ✅ thinkingId used before creation crash fixed (thinking bubble created first)
 * ✅ NEW: fetchLastMessagesFromOpenChat() — reads currently open chat messages
 * ✅ NEW: LAST_MSG_KEYWORDS — "last message", "what did they say" etc triggers it
 */

// ── PASTE YOUR GROQ API KEY HERE ──────────────────────────
const GROQ_API_KEY = "gsk_XXXX";
const GROQ_MODEL   = "llama-3.3-70b-versatile";
// ──────────────────────────────────────────────────────────

// ── State ─────────────────────────────────────────────────
let aiPanelOpen            = false;
let aiConversationHistory  = [];
let aiIsThinking           = false;
let lastFetchedUnread      = null;

// ── Keywords: unread messages from chat list ──────────────
const UNREAD_KEYWORDS = [
  "unread", "படிக்காத", "வந்த message", "வந்த messages",
  "new message", "new messages", "யாரு message", "யாரு message அனுப்பினா",
  "inbox", "pending", "எத்தனை message", "read pannala",
  "show unread", "get unread", "fetch unread", "check messages",
  "என்ன message", "என்ன வந்து இருக்கு", "வந்திருக்கு",
  "who messaged", "who message", "who sent", "யாரு send", "யாரு சென்ட்",
  "யாரு message பண்ணா", "யாரு பேசினா", "யாரு கிட்ட", "message வந்திருக்கா",
  "எனக்கு message", "எனக்கு யாரு", "யாரு எனக்கு",
  "recent chat", "any message", "got message",
  "messaged me", "pinged me", "texted me", "who texted",
  "check inbox", "any new", "enna vanduchu", "vanduchu", "வந்துச்சு"
];

// ── Keywords: last message from currently OPEN chat ───────
const LAST_MSG_KEYWORDS = [
  "last message", "latest message", "recent message",
  "என்ன சொன்னா", "என்ன சொன்னாங்க", "என்ன reply", "என்ன கேட்டா",
  "what did they say", "what did he say", "what did she say",
  "what was the last", "last chat message", "open chat message",
  "இந்த chat last", "இந்த chat message", "chat la என்ன",
  "what did they send", "last msg", "latest msg",
  "படிச்சியா", "padichiya", "what they sent", "reply என்ன"
];

// ── Keywords & pattern for specific contact last message ──
function isSpecificContactRequest(text) {
  // Matches: "name last message", "name last msg", "what did name say", etc.
  const patterns = [
    /(\w+)\s+(last|latest|recent)\s+(message|msg)/i,
    /(\w+)\s+last\s+(said|send|sent|replied|reply)/i,
    /what\s+did\s+(\w+)\s+(say|send|message|msg|tell|write)/i,
    /(\w+).*(last|recent|latest).*(message|msg)/i,
    /(\w+)\s+'s?\s+(last|recent)\s+(message|msg|chat)/i
  ];
  return patterns.some(p => p.test(text));
}

function extractContactName(text) {
  // Extract the contact name from queries like "Chaitanya last message"
  const patterns = [
    /(\w+)\s+(last|latest|recent)\s+(message|msg)/i,
    /(\w+)\s+last\s+(said|send|sent|replied|reply)/i,
    /what\s+did\s+(\w+)\s+(say|send|message|msg|tell|write)/i,
    /(\w+)\s+'s?\s+(last|recent)\s+(message|msg|chat)/i
  ];
  
  for (const pattern of patterns) {
    const m = text.match(pattern);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

function isUnreadRequest(text) {
  const lower = text.toLowerCase();
  return UNREAD_KEYWORDS.some(k => lower.includes(k.toLowerCase()));
}

function isLastMsgRequest(text) {
  const lower = text.toLowerCase();
  return LAST_MSG_KEYWORDS.some(k => lower.includes(k.toLowerCase()));
}

// ── Fetch unread messages from WhatsApp chat list ─────────
async function fetchUnreadMessages() {
  const wv = document.getElementById("wa-webview");
  if (!wv || typeof wv.executeJavaScript !== "function") {
    return { ok: false, error: "Webview not available — please select a WhatsApp profile first." };
  }

  const script = `
  (function() {
    try {
      const results   = [];
      const seenNames = new Set();

      function isNumericBadge(str) {
        return /^\\d+\\+?$/.test((str || "").trim());
      }
      function isTimestamp(str) {
        const s = (str || "").trim();
        return (
          /^\\d{1,2}:\\d{2}\\s*(am|pm)?$/i.test(s) ||
          /^(today|yesterday)$/i.test(s) ||
          /^(mon|tue|wed|thu|fri|sat|sun)(?:day)?$/i.test(s) ||
          /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ch|il|e|y|ust|ember|ober|ember)?\\b/i.test(s) ||
          /^\\d{1,2}[\\/-]\\d{1,2}(?:[\\/-]\\d{2,4})?$/.test(s)
        );
      }

      // Strategy A: data-testid
      document.querySelectorAll('[data-testid="cell-frame-container"]').forEach(pane => {
        try {
          const unreadEl = pane.querySelector('[data-testid="icon-unread-count"]');
          if (!unreadEl) return;
          const unreadText = unreadEl.textContent.trim();
          if (!isNumericBadge(unreadText)) return;

          const titleEl = pane.querySelector('[data-testid="cell-frame-title"] span');
          if (!titleEl) return;
          const name = (titleEl.getAttribute("title") || titleEl.textContent || "").trim();
          if (!name || seenNames.has(name)) return;
          seenNames.add(name);

          const timeEl = pane.querySelector('[data-testid="cell-frame-primary-detail"]');
          const time   = timeEl ? timeEl.textContent.trim() : "—";

          const subEl = pane.querySelector('[data-testid="cell-frame-secondary"]');
          let lastMsg = "—";

          if (subEl) {
            const spans = Array.from(subEl.querySelectorAll('span[dir="ltr"], span[dir="auto"]'));
            for (let i = spans.length - 1; i >= 0; i--) {
              const el = spans[i];
              let t = el.textContent.trim();
              if (t.endsWith("…") && el.getAttribute("title")) t = el.getAttribute("title").trim();
              if (
                t && t !== name && !isTimestamp(t) && !isNumericBadge(t) && t.length > 1 &&
                !t.toLowerCase().includes("typing") &&
                !t.toLowerCase().includes("recording") &&
                !t.toLowerCase().includes("unread") &&
                !t.toLowerCase().includes("message") &&
                !t.toLowerCase().includes("messages") &&
                !t.toLowerCase().includes("default-group") &&
                !t.toLowerCase().includes("group-refreshed") &&
                !t.match(/^\\d+\\s+unread/) &&
                !t.match(/^\\d+\\s+messages/)
              ) {
                lastMsg = t.length > 80 ? t.slice(0, 80) + "…" : t;
                break;
              }
            }
            if (lastMsg !== "—") {
              if (lastMsg.startsWith("You:")) lastMsg = lastMsg.replace("You:", "").trim();
              if (!lastMsg || lastMsg.length < 1) lastMsg = "—";
            }
            if (lastMsg === "—") {
              const raw = subEl.textContent.trim();
              const cleaned = raw.replace(/^[^\\w\\u0B80-\\u0BFF"'(]{1,3}/, "").trim();
              if (cleaned && cleaned !== name && !isTimestamp(cleaned)) {
                lastMsg = cleaned.length > 80 ? cleaned.slice(0, 80) + "…" : cleaned;
              }
            }
          }

          results.push({ name, lastMsg, time, unreadCount: unreadText });
        } catch (_) {}
      });

      // Strategy B: fallback
      if (results.length === 0) {
        document.querySelectorAll('[role="listitem"], [role="row"]').forEach(row => {
          try {
            let unreadCount = null;
            for (const sp of row.querySelectorAll('span')) {
              const txt = sp.textContent.trim();
              if (!isNumericBadge(txt)) continue;
              if (sp.querySelector('svg, img')) continue;
              unreadCount = txt; break;
            }
            if (!unreadCount) return;
            const nameEl = row.querySelector('span[title]');
            const name   = nameEl ? (nameEl.getAttribute("title") || nameEl.textContent).trim() : "";
            if (!name || seenNames.has(name) || isTimestamp(name)) return;
            seenNames.add(name);
            let time = "—";
            for (const sp of row.querySelectorAll('span')) {
              if (isTimestamp(sp.textContent.trim())) { time = sp.textContent.trim(); break; }
            }
            let lastMsg = "—";
            for (const sp of row.querySelectorAll('span')) {
              const t = sp.textContent.trim();
              if (!t || t === name || isTimestamp(t) || isNumericBadge(t) || t.length < 2) continue;
              lastMsg = t.length > 80 ? t.slice(0, 80) + "…" : t; break;
            }
            results.push({ name, lastMsg, time, unreadCount });
          } catch (_) {}
        });
      }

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
    return { ok: false, error: "JS inject failed: " + e.message };
  }
}

// ── NEW: Fetch last messages from currently OPEN chat ─────
async function fetchLastMessagesFromOpenChat() {
  const wv = document.getElementById("wa-webview");
  if (!wv || typeof wv.executeJavaScript !== "function") {
    return { ok: false, error: "Webview not available — please select a WhatsApp profile first." };
  }

  const script = `
  (function() {
    try {
      // ── Get contact/group name from chat header ──
      let contactName = "Unknown";
      const headerSelectors = [
        'header [data-testid="conversation-info-header-chat-title"] span',
        'header ._ao3e span[title]',
        'header span[title]',
        '[data-testid="conversation-info-header"] span',
        'div[class*="header"] span[title]'
      ];
      
      for (const sel of headerSelectors) {
        const el = document.querySelector(sel);
        if (el) {
          contactName = el.getAttribute("title") || el.textContent.trim();
          if (contactName && contactName !== "Unknown") break;
        }
      }

      // ── Collect messages - IMPROVED STRATEGY ──
      const messages = [];

      // Strategy 1: Find message container (usually a div with role or class containing "message")
      const messageContainers = document.querySelectorAll(
        '[data-id],' +
        'div[class*="message"],' +
        'div[role="row"],' +
        'li[class*="message"],' +
        '.message,' +
        'div[data-testid*="msg"]'
      );

      const uniqueMessages = new Set();

      messageContainers.forEach(container => {
        try {
          // Get text - multiple strategies
          let text = null;
          let time = "—";
          let isOut = false;

          // Text extraction strategies
          const textSelectors = [
            'span.selectable-text',
            'span[dir="ltr"]',
            'span[dir="auto"]',
            'div[data-testid="msg-text"]',
            'div.message-text',
            'p'
          ];

          for (const sel of textSelectors) {
            const el = container.querySelector(sel);
            if (el) {
              text = el.textContent.trim();
              if (text && text.length > 0) break;
            }
          }

          if (!text || text.length < 1) return;
          
          // Skip if too short or system message
          if (text.length < 2 || text.includes("typing") || text.includes("recording")) return;

          // Direction detection
          const isOutgoing = 
            !!container.querySelector('[data-testid="msg-dblcheck"]') ||
            !!container.querySelector('[data-testid="msg-check"]') ||
            container.className.includes("message-out") ||
            container.getAttribute("data-id")?.includes("true_");
          
          isOut = isOutgoing;

          // Time extraction
          const timeSelectors = [
            '[data-testid="msg-meta"] span',
            'span[class*="time"]',
            'div[class*="time"]',
            'span._ao3e'
          ];

          for (const sel of timeSelectors) {
            const el = container.querySelector(sel);
            if (el) {
              time = el.textContent.trim();
              if (time && time !== "—") break;
            }
          }

          const msgKey = text + "|" + time + "|" + isOut; // Deduplicate
          if (uniqueMessages.has(msgKey)) return;
          uniqueMessages.add(msgKey);

          messages.push({
            sender:    isOut ? "You" : contactName,
            text:      text.length > 300 ? text.slice(0, 300) + "…" : text,
            time:      time || "—",
            direction: isOut ? "out" : "in"
          });
        } catch (_) {}
      });

      // Strategy 2: If still nothing, try raw span collection
      if (messages.length === 0) {
        const allSpans = document.querySelectorAll('span.selectable-text');
        allSpans.forEach(span => {
          const text = span.textContent.trim();
          if (!text || text.length < 2) return;
          
          const messageRow = span.closest('[data-id]') || span.closest('[class*="message"]') || span.closest('div[class]');
          if (!messageRow) return;
          
          const isOut = !!messageRow.querySelector('[data-testid="msg-dblcheck"]') || 
                        messageRow.className.includes("message-out");
          
          messages.push({
            sender: isOut ? "You" : contactName,
            text: text.length > 300 ? text.slice(0, 300) + "…" : text,
            time: "—",
            direction: isOut ? "out" : "in"
          });
        });
      }

      // Return only last 10 messages
      const lastMessages = messages.slice(-10);

      return JSON.stringify({
        ok:          true,
        contactName,
        messages:    lastMessages,
        total:       lastMessages.length
      });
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
    return { ok: false, error: "JS inject failed: " + e.message };
  }
}

// ── Format unread data for AI ─────────────────────────────
function formatUnreadForContext(data) {
  if (!data)            return "UNREAD MESSAGES: Could not fetch.";
  if (!data.ok)         return `UNREAD MESSAGES: Fetch failed — ${data.error}`;
  if (data.total === 0) return "UNREAD MESSAGES: No unread messages found in WhatsApp currently.";

  const lines = data.data.map((m, i) =>
    `${i + 1}. Contact: "${m.name}" | Unread: ${m.unreadCount} | Last message: "${m.lastMsg}" | Time: ${m.time}`
  ).join("\n");

  return `UNREAD MESSAGES (${data.total} chat(s) with unread messages):\n${lines}`;
}

// ── Format open-chat messages for AI ─────────────────────
function formatLastMsgForContext(data) {
  if (!data)    return "OPEN CHAT MESSAGES: Could not fetch.";
  if (!data.ok) return `OPEN CHAT MESSAGES: Fetch failed — ${data.error}`;
  if (!data.messages || data.messages.length === 0)
    return `OPEN CHAT with "${data.contactName || "Unknown"}": No messages found. The chat may be empty or a chat may not be open yet.`;

  const lines = data.messages.map((m, i) =>
    `${i + 1}. [${m.time}] ${m.sender}: "${m.text}"`
  ).join("\n");

  return `CURRENTLY OPEN CHAT with "${data.contactName}" — Last ${data.total} message(s):\n${lines}`;
}

// ── NEW: Search & open specific contact chat ──────────────
async function searchAndOpenContactChat(contactName) {
  const wv = document.getElementById("wa-webview");
  if (!wv || typeof wv.executeJavaScript !== "function") {
    return { ok: false, error: "Webview not available — please select a WhatsApp profile first." };
  }

  const script = `
  (async function() {
    try {
      const searchTerm = "${contactName}".toLowerCase();
      
      // Strategy 1: Look through visible chat list and scroll to find contact
      const chatListContainer = document.querySelector(
        '[data-testid="chat-list"],' +
        'div[class*="chat-list"],' +
        'div[role="region"],' +
        '.x1iyjqo2'
      );
      
      if (chatListContainer) {
        // Scroll to top first
        chatListContainer.scrollTop = 0;
        await new Promise(r => setTimeout(r, 300));
        
        // Try to find the chat in visible items
        for (let attempt = 0; attempt < 5; attempt++) {
          const chatItems = chatListContainer.querySelectorAll(
            '[data-testid="cell-frame-container"],' +
            '[class*="chat-item"],' +
            '[role="option"]'
          );
          
          // Search through items
          for (const item of chatItems) {
            const titleEl = item.querySelector('span[title], span[class*="title"]');
            if (titleEl) {
              const itemTitle = (titleEl.getAttribute('title') || titleEl.textContent || '').toLowerCase();
              if (itemTitle.includes(searchTerm)) {
                item.click();
                await new Promise(r => setTimeout(r, 600));
                return JSON.stringify({ ok: true, message: "Chat found and opened" });
              }
            }
          }
          
          // Scroll down to reveal more chats
          chatListContainer.scrollTop += 300;
          await new Promise(r => setTimeout(r, 400));
        }
      }
      
      // Strategy 2: Try the search box approach
      let searchBox = document.querySelector(
        'input[placeholder*="Search"],' +
        'input[placeholder*="search"],' +
        '[data-testid="search-input"],' +
        'input[aria-label*="Search"]'
      );
      
      // If no search box visible, try clicking search button first
      if (!searchBox || searchBox.offsetParent === null) {
        const searchBtn = document.querySelector(
          'button[aria-label*="Search"],' +
          'button[title*="Search"],' +
          'button svg[viewBox="0 0 24 24"]'
        );
        if (searchBtn) {
          searchBtn.click();
          await new Promise(r => setTimeout(r, 400));
          searchBox = document.querySelector(
            'input[placeholder*="Search"],' +
            'input[placeholder*="search"],' +
            '[data-testid="search-input"]'
          );
        }
      }
      
      if (searchBox && searchBox.offsetParent !== null) {
        // Clear and search
        searchBox.value = "";
        searchBox.focus();
        await new Promise(r => setTimeout(r, 100));
        
        searchBox.value = "${contactName}";
        searchBox.dispatchEvent(new Event("input", { bubbles: true }));
        searchBox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        
        await new Promise(r => setTimeout(r, 1000));
        
        // Click first result
        const results = document.querySelectorAll(
          '[role="option"],' +
          '[class*="result"]'
        );
        
        if (results.length > 0) {
          results[0].click();
          await new Promise(r => setTimeout(r, 600));
          
          // Clear search
          searchBox.value = "";
          searchBox.dispatchEvent(new Event("input", { bubbles: true }));
          
          return JSON.stringify({ ok: true, message: "Chat opened via search" });
        }
      }
      
      return JSON.stringify({ 
        ok: false, 
        error: "Chat not found. Make sure the contact has an existing chat or try opening it manually first." 
      });
    } catch (err) {
      return JSON.stringify({ ok: false, error: "Error: " + err.message });
    }
  })();
  `;

  try {
    const raw    = await wv.executeJavaScript(script);
    const result = JSON.parse(raw);
    return result;
  } catch (e) {
    return { ok: false, error: "JS inject failed: " + e.message };
  }
}

// ── NEW: Fetch specific contact's last message ────────────
async function fetchSpecificContactLastMessage(contactName) {
  // First, try to open the contact's chat
  const openResult = await searchAndOpenContactChat(contactName);
  
  // Wait a bit regardless of success (maybe it opened but didn't report properly)
  await new Promise(r => setTimeout(r, 1500));
  
  // Try to fetch messages from whatever chat is now open
  const chatData = await fetchLastMessagesFromOpenChat();
  
  // If fetch was successful, check if it's the right contact
  if (chatData.ok && chatData.messages && chatData.messages.length > 0) {
    // Optionally verify it's the right contact (case-insensitive check)
    if (chatData.contactName.toLowerCase().includes(contactName.toLowerCase()) ||
        contactName.toLowerCase().includes(chatData.contactName.toLowerCase())) {
      // It's the right contact, extract last message
      let lastMessage = null;
      for (let i = chatData.messages.length - 1; i >= 0; i--) {
        if (chatData.messages[i].sender !== "You") {
          lastMessage = chatData.messages[i];
          break;
        }
      }

      if (!lastMessage) {
        lastMessage = chatData.messages[chatData.messages.length - 1];
      }

      return {
        ok: true,
        contactName: contactName,
        lastMessage: lastMessage.text,
        sender: lastMessage.sender,
        time: lastMessage.time,
        allMessages: chatData.messages
      };
    }
  }
  
  // If we couldn't get the right chat, provide helpful error
  if (!openResult.ok) {
    return { 
      ok: false, 
      contactName: contactName,
      error: openResult.error || "Could not locate or open the contact's chat"
    };
  }
  
  if (!chatData.ok) {
    return { 
      ok: false, 
      contactName: contactName,
      error: chatData.error || "No messages found in chat"
    };
  }
  
  return { 
    ok: false, 
    contactName: contactName,
    error: "Could not fetch messages from contact"
  };
}

// ── Format specific contact message for AI ────────────────
function formatSpecificContactForContext(data) {
  if (!data)    return "CONTACT MESSAGE: Could not fetch.";
  if (!data.ok) {
    // Provide helpful fallback instructions
    return `CONTACT MESSAGE: ${data.error}

MANUAL WORKAROUND:
Please try this approach:
1. Click on "${data.contactName || "the contact"}'s" chat manually in WhatsApp (left panel)
2. Wait for the chat to fully load (2-3 seconds)
3. Then ask me again: "What is the last message?" or "What did they say?"
4. I can then read the messages from the open chat directly!`;
  }
  
  // Build context with the contact's last message highlighted
  const lastMsgContext = `
SPECIFIC CONTACT MESSAGE:
Contact: "${data.contactName}"
Last message from them: "${data.lastMessage}"
Time: ${data.time}
Sender: ${data.sender}

Recent conversation (last messages):
${data.allMessages?.map((m, i) => `${i + 1}. [${m.time}] ${m.sender}: "${m.text}"`).join("\n") || "N/A"}`;

  return lastMsgContext;
}

// ── System prompt ─────────────────────────────────────────
function buildSystemPrompt(extraContext = "") {
  const profile   = typeof selectedProfile !== "undefined" ? selectedProfile : null;
  const active    = typeof sessionActive   !== "undefined" ? sessionActive   : false;
  const statusBar = document.getElementById("status-bar")?.textContent || "";
  const localChip = document.getElementById("local-status-chip")?.textContent || "";

  return `You are a helpful AI assistant embedded inside "WA Tool" — a WhatsApp bulk messaging and management desktop app built with Electron + Python.

CURRENT PAGE CONTEXT:
- Page: WhatsApp Manual Chat page
- Selected Profile: ${profile ? "+" + profile : "None (no profile selected)"}
- Session Active: ${active ? "Yes" : "No"}
- Local Sender Status: ${localChip}
- Current Status Bar: "${statusBar}"
${extraContext ? "\n" + extraContext : ""}

ABOUT WA TOOL:
- Desktop Electron app for WhatsApp automation
- Pages: Sender Tool (bulk messages), Excel Builder, Scraper, Manual Chat, History
- Python FastAPI backend on port 8980
- local_sender.py on port 57891 — handles Chrome/Selenium
- Profiles = saved WhatsApp sessions (one per phone number)
- Manual Chat embeds WhatsApp Web in an Electron webview
- Messages logged to MongoDB

STRICT LANGUAGE RULE:
- ALWAYS respond in ENGLISH only, no matter what language the user writes in.
- Do NOT use Tamil, Hindi, or any other language in your response.
- Even if the user writes in Tamil, your reply must be 100% in English.

INSTRUCTIONS:
- If UNREAD MESSAGES data is provided above, list every contact clearly with their name, last message, time, and unread count.
- If OPEN CHAT data is provided above, show the last messages clearly with sender name and text.
- If CONTACT MESSAGE data is provided with a MANUAL WORKAROUND section, that means the automatic search failed. Present the manual steps clearly and encouragingly.
- If the user asks "last message" / "what did they say" / "recent message", use the OPEN CHAT data or CONTACT MESSAGE data.
- If the user asks "who messaged me" / "unread", use the UNREAD MESSAGES data.
- If a specific contact request fails (MANUAL WORKAROUND provided), acknowledge and guide the user through the manual steps clearly.
- Be concise and practical — this is a side panel.
- For technical issues, give clear step-by-step help.
- Use emojis sparingly.
- ALWAYS use ONLY the data provided above. DO NOT fabricate or assume message content.`;
}

// ── Toggle / open / close panel ──────────────────────────
function toggleAIPanel() {
  aiPanelOpen ? closeAIPanel() : openAIPanel();
}

function openAIPanel() {
  document.getElementById("ai-panel").classList.add("open");
  document.getElementById("ai-overlay").classList.add("show");
  aiPanelOpen = true;
  updateAIContextBar();
  document.getElementById("ai-input").focus();
}

function closeAIPanel() {
  document.getElementById("ai-panel").classList.remove("open");
  document.getElementById("ai-overlay").classList.remove("show");
  aiPanelOpen = false;
}

function updateAIContextBar() {
  const txt     = document.getElementById("ai-context-text");
  const bar     = document.getElementById("ai-context-bar");
  const profile = typeof selectedProfile !== "undefined" ? selectedProfile : null;
  if (profile) {
    txt.textContent = `Context: +${profile} active — can read WhatsApp`;
    bar.style.color = "#16a34a";
  } else {
    txt.textContent = "No profile selected — general WA Tool help";
    bar.style.color = "#6366f1";
  }
}

function askSuggestion(text) {
  document.getElementById("ai-input").value = text;
  sendAIMessage();
}

// ── Main send function ────────────────────────────────────
async function sendAIMessage() {
  if (aiIsThinking) return;

  if (!GROQ_API_KEY || GROQ_API_KEY.startsWith("gsk_XXXX")) {
    appendAIMessage("bot", "❌ Groq API key not set! Please add your key in ai_assistant.js (GROQ_API_KEY). Get it at: console.groq.com/keys");
    return;
  }

  const input = document.getElementById("ai-input");
  const text  = input.value.trim();
  if (!text) return;

  input.value = "";
  autoResize(input);
  appendAIMessage("user", text);

  aiIsThinking = true;
  document.getElementById("ai-send-btn").disabled = true;

  // ── Step 1: Create thinking bubble FIRST (fixes crash bug) ──
  const thinkingId = appendAIThinking("Thinking...");

  // ── Step 2: Fetch data based on what user asked ──────────
  let extraContext = "";

  if (isUnreadRequest(text)) {
    // Clear conversation history so AI won't confuse old data
    aiConversationHistory = [];

    updateThinkingText(thinkingId, "📱 Reading WhatsApp unread messages...");
    const unreadData = await fetchUnreadMessages();

    // Filter by contact if user said "from X"
    const nameMatch = text.toLowerCase().match(/from (.+)/);
    if (nameMatch && unreadData.ok && unreadData.data) {
      const searchName  = nameMatch[1].trim();
      unreadData.data   = unreadData.data.filter(m => m.name.toLowerCase().includes(searchName));
      unreadData.total  = unreadData.data.length;
    }

    lastFetchedUnread = unreadData;
    extraContext      = formatUnreadForContext(unreadData);
    updateThinkingText(thinkingId, "🤖 Thinking...");

  } else if (isSpecificContactRequest(text)) {
    // NEW: Fetch last message from specific contact like "Chaitanya last message"
    aiConversationHistory = [];
    
    const contactName = extractContactName(text);
    if (contactName) {
      updateThinkingText(thinkingId, `🔍 Searching for ${contactName}...`);
      const contactData = await fetchSpecificContactLastMessage(contactName);
      extraContext = formatSpecificContactForContext(contactData);
      updateThinkingText(thinkingId, "🤖 Thinking...");
    } else {
      updateThinkingText(thinkingId, "❌ Could not extract contact name");
    }

  } else if (isLastMsgRequest(text)) {
    updateThinkingText(thinkingId, "💬 Reading open chat messages...");
    const chatData = await fetchLastMessagesFromOpenChat();
    extraContext   = formatLastMsgForContext(chatData);
    updateThinkingText(thinkingId, "🤖 Thinking...");
  }

  // ── Step 3: Add user message to history ─────────────────
  aiConversationHistory.push({ role: "user", content: text });

  const systemPrompt = buildSystemPrompt(extraContext);

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model:      GROQ_MODEL,
        max_tokens: 1000,
        messages: [
          { role: "system", content: systemPrompt },
          ...aiConversationHistory
        ]
      })
    });

    const data = await response.json();
    removeThinkingBubble(thinkingId);

    if (data.choices && data.choices[0]?.message?.content) {
      const reply = data.choices[0].message.content;
      appendAIMessage("bot", reply);
      aiConversationHistory.push({ role: "assistant", content: reply });
      if (aiConversationHistory.length > 20) {
        aiConversationHistory = aiConversationHistory.slice(-20);
      }
    } else if (data.error) {
      appendAIMessage("bot", `❌ Groq API Error: ${data.error.message || JSON.stringify(data.error)}`);
    } else {
      appendAIMessage("bot", "❌ No response received. Please try again.");
    }

  } catch (err) {
    removeThinkingBubble(thinkingId);
    appendAIMessage("bot", `❌ Connection error: ${err.message}`);
  } finally {
    aiIsThinking = false;
    document.getElementById("ai-send-btn").disabled = false;
    document.getElementById("ai-input").focus();
  }
}

// ── UI helpers ────────────────────────────────────────────
function appendAIMessage(role, text) {
  const container = document.getElementById("ai-messages");
  if (role === "user") {
    document.getElementById("ai-suggestions").style.display = "none";
  }
  const now    = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  const msgDiv = document.createElement("div");
  msgDiv.className = `ai-msg ${role}`;

  const bubble = document.createElement("div");
  bubble.className = "ai-bubble";
  bubble.innerHTML = formatAIText(text);

  const timeDiv = document.createElement("div");
  timeDiv.className   = "ai-msg-time";
  timeDiv.textContent = now;

  msgDiv.appendChild(bubble);
  msgDiv.appendChild(timeDiv);
  container.appendChild(msgDiv);
  container.scrollTop = container.scrollHeight;
  return msgDiv;
}

function appendAIThinking(msg = "Thinking...") {
  const id        = "thinking-" + Date.now();
  const container = document.getElementById("ai-messages");
  const msgDiv    = document.createElement("div");
  msgDiv.className = "ai-msg bot";
  msgDiv.id        = id;

  const bubble = document.createElement("div");
  bubble.className   = "ai-bubble thinking";
  bubble.textContent = msg;

  msgDiv.appendChild(bubble);
  container.appendChild(msgDiv);
  container.scrollTop = container.scrollHeight;
  return id;
}

function updateThinkingText(id, text) {
  const el = document.getElementById(id);
  if (el) {
    const b = el.querySelector(".ai-bubble");
    if (b) b.textContent = text;
  }
}

function removeThinkingBubble(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

function formatAIText(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code style='background:#f1f5f9;padding:1px 5px;border-radius:4px;font-size:12px;font-family:monospace;'>$1</code>")
    .replace(/\n/g, "<br>");
}

function autoResize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 100) + "px";
}

// ── Hook into profile select / close ─────────────────────
const _origSelectProfile = typeof selectProfile === "function" ? selectProfile : null;
if (_origSelectProfile) {
  window.selectProfile = async function(number) {
    await _origSelectProfile(number);
    if (aiPanelOpen) updateAIContextBar();
  };
}

const _origCloseSession = typeof closeSession === "function" ? closeSession : null;
if (_origCloseSession) {
  window.closeSession = function() {
    _origCloseSession();
    lastFetchedUnread = null;
    if (aiPanelOpen) updateAIContextBar();
  };
}

// ══════════════════════════════════════════════════════════
// ── AI REPHRASER FOR UNREAD POPUP (NEW) ──────────────────
// ══════════════════════════════════════════════════════════

let rephraseIsGenerating = false;

// Show/hide rephraser section based on unread table visibility
function showRephraserSection() {
  const table = document.getElementById("unread-table");
  const section = document.getElementById("ai-rephraser-section");
  if (table && table.offsetParent !== null) {
    section.classList.add("show");
  }
}

function hideRephraserSection() {
  document.getElementById("ai-rephraser-section").classList.remove("show");
}

// Check if user typed something
function onRephraserInputChange() {
  const input = document.getElementById("rephrase-input");
  const btn = document.getElementById("rephrase-generate-btn");
  const text = input.value.trim();
  
  // Enable button if text length > 5
  btn.disabled = text.length < 5;
}

// Generate professional rephrases using Groq AI
async function generateRephrases() {
  if (rephraseIsGenerating) return;
  
  const input = document.getElementById("rephrase-input");
  const text = input.value.trim();
  
  if (text.length < 5) {
    alert("Please type at least 5 characters");
    return;
  }

  rephraseIsGenerating = true;
  const btn = document.getElementById("rephrase-generate-btn");
  btn.disabled = true;
  btn.textContent = "✦ Generating...";

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        max_tokens: 500,
        messages: [
          {
            role: "system",
            content: `You are a professional WhatsApp message writer. The user will give you a casual message. You must:
1. Provide 3-4 professional, polite versions of the message
2. Keep each version under 100 characters
3. Return ONLY the messages, one per line, NO numbering or extra text
4. Make variations that are: formal, friendly-professional, and concise
5. Use ENGLISH only, no other languages`
          },
          {
            role: "user",
            content: `Rephrase professionally: "${text}"`
          }
        ]
      })
    });

    const data = await response.json();
    
    if (data.choices && data.choices[0]?.message?.content) {
      const suggestions = data.choices[0].message.content
        .split("\n")
        .map(s => s.replace(/^\d+\.\s*/, "").trim())
        .filter(s => s && s.length > 0);
      
      displayRephrases(suggestions);
    } else if (data.error) {
      alert("❌ AI Error: " + (data.error.message || "Unknown error"));
    }
  } catch (err) {
    alert("❌ Failed to generate rephrases: " + err.message);
  } finally {
    rephraseIsGenerating = false;
    btn.disabled = false;
    btn.textContent = "✦ Rephrase";
  }
}

// Display the suggestion chips
function displayRephrases(suggestions) {
  const container = document.getElementById("rephrase-suggestions-container");
  const chipsDiv = document.getElementById("rephrase-chips");
  
  chipsDiv.innerHTML = "";
  
  suggestions.forEach(suggestion => {
    const chip = document.createElement("div");
    chip.className = "rephrase-chip";
    chip.textContent = suggestion;
    chip.title = suggestion;
    chip.onclick = () => {
      document.getElementById("rephrase-input").value = suggestion;
      onRephraserInputChange();
    };
    chipsDiv.appendChild(chip);
  });
  
  container.style.display = "flex";
}

// Clear rephraser
function clearRephrase() {
  document.getElementById("rephrase-input").value = "";
  document.getElementById("rephrase-suggestions-container").style.display = "none";
  onRephraserInputChange();
}