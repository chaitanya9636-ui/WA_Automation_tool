import re

with open("frontend/sender.js", "r", encoding="utf-8") as f:
    text = f.read()

# Remove the reconnect logic!
text = re.sub(r"""  checkCheckpoint\(\);.*?\}\);""", "  checkCheckpoint();\n});", text, flags=re.DOTALL)

# Revert startSending
new_fetch = r"""    // ✅ Sending → LOCAL sender \(Chrome opens on THIS machine\)\n    const res = await fetch\(LOCAL_API \+ "/start-sender".*?\n\}\n"""

old_fetch_start = """    // ✅ Sending → LOCAL sender (Chrome opens on THIS machine)
    const res = await fetch(LOCAL_API + "/run-sender-stream", {
      method: "POST",
      body: formData
    });

    if (!res.ok) {
      appendLog("❌ Local sender error: " + (await res.text()), "err");
      appendLog("Make sure WA Tool is running (check system tray)", "info");
      isSending = false;
      showStatusChip("Error", "error");
      pauseBtn.style.display = "none";
      setStopBtnState("done");
      return;
    }

    const reader  = res.body.getReader();
    activeReader  = reader;
    const decoder = new TextDecoder();
    let buffer    = "";

    while (true) {
      if (stopRequested) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if      (msg.type === "log")        { appendLog(msg.text); }
          else if (msg.type === "progress")   { updateProgress(msg.current, msg.total); }
          else if (msg.type === "checkpoint") { appendLog(`⚡ Resuming from row ${msg.start_index} of ${msg.total}`, "info"); }
          else if (msg.type === "paused")     { updateProgress(msg.sent + msg.skipped, parsedRows.length); showPausedState(msg.resume_from, msg.sent, msg.skipped); }
          else if (msg.type === "time_stop")  { updateProgress(msg.sent + msg.skipped, parsedRows.length); showTimeStopState(msg.resume_from, msg.sent, msg.skipped, msg.time_str); }
          else if (msg.type === "done") {
            const sent    = msg.sent    !== undefined ? msg.sent    : msg.total;
            const skipped = msg.skipped !== undefined ? msg.skipped : 0;
            updateProgress(msg.total, msg.total);
            appendLog(`🎉 All done! ✅ Sent: ${sent}  🚫 Skipped: ${skipped}  📦 Total: ${msg.total}`, "ok");
            pauseBtn.style.display = "none";
            setStopBtnState("done");
            showSuccess(sent, skipped, msg.total);
          }
        } catch { appendLog(line); }
      }
    }

  } catch (err) {
    if (!stopRequested) {
      appendLog("❌ Connection error: " + err.message, "err");
      appendLog("Local sender not running — please restart WA Tool", "info");
    }
  } finally {
    activeReader = null; isSending = false; isResuming = false;
    if (!completed && !isPaused && !stopRequested) {
      showStatusChip("Ready", "");
      document.getElementById("pause-btn").style.display = "none";
      setStopBtnState("done");
    }
  }"""

text = re.sub(new_fetch, old_fetch_start, text, flags=re.DOTALL)


# Write back
with open("frontend/sender.js", "w", encoding="utf-8") as f:
    f.write(text)

print("Frontend un-refactored.")
