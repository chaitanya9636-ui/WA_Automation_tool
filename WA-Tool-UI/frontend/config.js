/**
 * config.js
 * 
 * TWO separate APIs:
 *  - REMOTE_API  → Your server (Auth, History, AI, Excel Builder)
 *  - LOCAL_API   → local_sender.exe running on the client machine (WhatsApp sending)
 * 
 * When distributing the exe to clients, only update REMOTE_API.
 * LOCAL_API is always localhost:57891 — do not change.
 */
window.CONFIG = {
  // ✅ Your server URL — update this when distributing to clients
  API_BASE_URL: "https://watool-test.wyzmindz.com",
  // API_BASE_URL: "https://verified-exclusively-remark-edinburgh.trycloudflare.com",

  // ✅ Local sender — always localhost, never change this
  LOCAL_API_URL: "http://127.0.0.1:57891",
};