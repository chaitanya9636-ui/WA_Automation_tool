import re

with open("local_sender.py", "r", encoding="utf-8") as f:
    text = f.read()

# 1. Reverse state block
state_block = """# ── Pause / Stop flags ────────────────────────────────────
_PAUSE_REQUESTED = False
_STOP_REQUESTED  = False
_IS_SENDING      = False
_SERVER_LOGS     = []

def _emit_log(obj):
    global _SERVER_LOGS
    _SERVER_LOGS.append(obj)
"""
text = text.replace(state_block, "# ── Pause / Stop flags ────────────────────────────────────\n_PAUSE_REQUESTED = False\n_STOP_REQUESTED  = False")

# 2. Reverse sender_state
state_endpoint = """
@app.route("/sender-state", methods=["GET"])
def sender_state():
    global _SERVER_LOGS, _IS_SENDING
    logs = list(_SERVER_LOGS)
    _SERVER_LOGS.clear()
    return jsonify({
        "is_sending": _IS_SENDING,
        "logs": logs
    })
"""
text = text.replace(state_endpoint + "\n# ══════════════════════════════════════════════════════════\n#  PAUSE / STOP", "# ══════════════════════════════════════════════════════════\n#  PAUSE / STOP")

# 3. Reverse route def
new_route = """@app.route("/start-sender", methods=["POST"])
def start_sender():
    global _IS_SENDING, _SERVER_LOGS, _PAUSE_REQUESTED, _STOP_REQUESTED
    
    if _IS_SENDING:
        return jsonify({"error": "Already sending"}), 400
"""
old_route = """@app.route("/run-sender-stream", methods=["POST"])
def run_sender_stream():"""
text = text.replace(new_route, old_route)

# 4. Reverse ChromeDriver block
new_cd = """    if not CHROMEDRIVER:
        _emit_log({"type": "log", "text": "❌ chromedriver.exe not found!", "cls": "err"})
        _emit_log({"type": "done", "total": 0, "sent": 0, "skipped": 0})
        return jsonify({"ok": True})"""
old_cd = """    if not CHROMEDRIVER:
        def error_stream():
            yield _emit({"type": "log", "text": "❌ chromedriver.exe not found!", "cls": "err"})
            yield _emit({"type": "log", "text": "   Place chromedriver.exe next to local_sender.exe and restart."})
            yield _emit({"type": "done", "total": 0, "sent": 0, "skipped": 0})
        return Response(stream_with_context(error_stream()), content_type="application/x-ndjson")"""
text = text.replace(new_cd, old_cd)

# 5. Reverse clear logs call
text = text.replace("    _PAUSE_REQUESTED = False\n    _STOP_REQUESTED  = False\n    _SERVER_LOGS.clear()\n", "    _PAUSE_REQUESTED = False\n    _STOP_REQUESTED  = False\n")

# 6. Reverse bg_worker back to generate
text = text.replace("def _bg_worker():\n        global _PAUSE_REQUESTED, _STOP_REQUESTED, _IS_SENDING\n        _IS_SENDING = True", "def generate():\n        global _PAUSE_REQUESTED, _STOP_REQUESTED")

# 7. Reverse yield replacements
text = text.replace("_emit_log({", "yield _emit({")
text = text.replace("_emit_log(", "yield _emit(")

# 8. Reverse end block
new_end_block = """        yield _emit({"type": "done", "total": total_sent + total_skipped, "sent": total_sent, "skipped": total_skipped})
        _IS_SENDING = False

    threading.Thread(target=_bg_worker, daemon=True).start()
    return jsonify({"ok": True})"""
old_end_block = """        yield _emit({"type": "done", "total": total_sent + total_skipped, "sent": total_sent, "skipped": total_skipped})

    return Response(stream_with_context(generate()), content_type="application/x-ndjson")"""
text = text.replace(new_end_block, old_end_block)

# 9. Restore _emit function
text = text.replace("def _is_past_cutoff(", """def _emit(obj):
    return json.dumps(obj, ensure_ascii=False) + "\\n"


def _is_past_cutoff(""")

# 10. Remove threading
text = text.replace("import time\nimport threading\n", "import time\n")

with open("local_sender.py", "w", encoding="utf-8") as f:
    f.write(text)

print("Backend un-refactored.")
