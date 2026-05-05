"""
local_sender.py — Client-side WhatsApp Sender
=============================================
இது CLIENT machine-ல run ஆகும் (Electron exe-ல bundled).
Chrome profiles → client machine APPDATA-ல store ஆகும்.
History → உங்கள் remote server-ல save ஆகும் (/log-message API).

Run standalone: python local_sender.py
Electron automatically இதை start பண்ணும் (main.js பாரு).

Port: 57891 (localhost only — client machine-ல மட்டும் accessible)
"""

from flask import Flask, request, jsonify, Response, stream_with_context
from flask_cors import CORS
import openpyxl
import json
import sys
import codecs
if sys.stdout.encoding.lower() != 'utf-8':
    try: sys.stdout.reconfigure(encoding='utf-8')
    except AttributeError: pass
if sys.stderr.encoding.lower() != 'utf-8':
    try: sys.stderr.reconfigure(encoding='utf-8')
    except AttributeError: pass
import os
import re
import time
import shutil
import subprocess
import requests
from datetime import datetime, timezone, timedelta
from urllib.parse import quote
import io
import threading
import queue

from selenium import webdriver
from selenium.webdriver.chrome.service import Service as ChromeService
from selenium.webdriver.chrome.options import Options as ChromeOptions
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC

# ── App setup ─────────────────────────────────────────────
app = Flask(__name__)

# ✅ CORS — Allow ALL origins (works from any domain, localhost, Electron, file://)
CORS(app, resources={r"/*": {"origins": "*"}}, supports_credentials=False)

@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"]  = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return response

@app.route("/options-handler", defaults={"path": ""}, methods=["OPTIONS"])
@app.route("/<path:path>", methods=["OPTIONS"])
def handle_options(path):
    from flask import make_response
    r = make_response()
    r.headers["Access-Control-Allow-Origin"]  = "*"
    r.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    r.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return r, 200

LOCAL_PORT = 57891

# ── Paths ─────────────────────────────────────────────────
# Chrome profiles stored in client's APPDATA — NOT server
APPDATA       = os.environ.get("APPDATA", os.path.expanduser("~"))
PROFILES_DIR  = os.path.join(APPDATA, "WATool", "profiles")
CHECKPOINT_FILE = os.path.join(APPDATA, "WATool", "checkpoint.txt")
os.makedirs(PROFILES_DIR, exist_ok=True)
os.makedirs(os.path.dirname(CHECKPOINT_FILE), exist_ok=True)

# ── chromedriver: bundled inside exe via PyInstaller ──────
def _find_chromedriver():
    """
    ✅ FIXED: PyInstaller exe-ல chromedriver _MEIPASS-ல இருக்கும்.
    Electron resources folder-லயும் check பண்றோம்.
    """
    candidates = []

    # 1️⃣ PyInstaller bundle (_MEIPASS) — local_sender.exe inside
    if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
        candidates.append(os.path.join(sys._MEIPASS, "chromedriver.exe"))

    # 2️⃣ Electron resources folder — next to local_sender.exe
    if getattr(sys, 'frozen', False):
        exe_dir = os.path.dirname(sys.executable)
        candidates.append(os.path.join(exe_dir, "chromedriver.exe"))

    # 3️⃣ Same folder as this script (development)
    script_dir = os.path.dirname(os.path.abspath(__file__))
    candidates.append(os.path.join(script_dir, "chromedriver.exe"))

    # 4️⃣ Current working directory
    candidates.append(os.path.join(os.getcwd(), "chromedriver.exe"))

    for c in candidates:
        if os.path.exists(c):
            print(f"[LocalSender] ✅ Using chromedriver from: {c}")
            return c

    print("[LocalSender] ❌ chromedriver.exe not found in any of:")
    for c in candidates:
        print(f"   - {c}")
    return None


# ✅ get chromedriver path (don't crash at startup — crash at send time)
CHROMEDRIVER = _find_chromedriver()

if not CHROMEDRIVER:
    print("⚠️  WARNING: chromedriver.exe not found! Sending will fail.")
    print("   Place chromedriver.exe next to local_sender.exe and restart.")
else:
    print(f"[LocalSender] profiles dir : {PROFILES_DIR}")
    print(f"[LocalSender] chromedriver : {CHROMEDRIVER}")

print(f"[LocalSender] listening    : http://localhost:{LOCAL_PORT}")


# ── Timing ────────────────────────────────────────────────
MESSAGE_DELAY    = 15   # seconds after each message
ROW_GAP_DELAY    = 90   # seconds between rows
BASE_URL         = "https://web.whatsapp.com"
IST_TZ           = timezone(timedelta(hours=5, minutes=30))
SEND_CUTOFF_HOUR = 17


# ── Remote server URL ─────────────────────────────────────
_REMOTE_SERVER_URL = ""
_REMOTE_TOKEN      = ""


# ── Pause / Stop flags ────────────────────────────────────
_PAUSE_REQUESTED = False
_STOP_REQUESTED  = False

# ── Global State for Background Processing ────────────────
class SenderState:
    def __init__(self):
        self.is_sending = False
        self.total = 0
        self.current = 0
        self.sent = 0
        self.skipped = 0
        self.logs = []
        self.history = []
        self.stop_event = threading.Event()
        self.lock = threading.Lock()

    def reset(self, total):
        with self.lock:
            self.is_sending = True
            self.total = total
            self.current = 0
            self.sent = 0
            self.skipped = 0
            self.logs = []
            self.history = []
            self.stop_event.clear()

    def add_log(self, text, msg_type="log", **kwargs):
        with self.lock:
            log_entry = {"type": msg_type, "text": text}
            log_entry.update(kwargs)
            self.logs.append(log_entry)
            self.history.append(log_entry)
            print(f"[SenderThread] {text}")

    def update_progress(self, current):
        with self.lock:
            self.current = current

    def set_done(self):
        with self.lock:
            self.is_sending = False

_STATE = SenderState()

# ══════════════════════════════════════════════════════════
#  CONFIG endpoints
# ══════════════════════════════════════════════════════════

@app.route("/ping", methods=["GET"])
def ping():
    return jsonify({"ok": True, "version": "2.0", "chromedriver": CHROMEDRIVER is not None})


@app.route("/set-config", methods=["POST"])
def set_config():
    global _REMOTE_SERVER_URL, _REMOTE_TOKEN
    data = request.json or {}
    _REMOTE_SERVER_URL = data.get("server_url", "").rstrip("/")
    _REMOTE_TOKEN      = data.get("token", "")
    print(f"[LocalSender] Remote server set: {_REMOTE_SERVER_URL}")
    return jsonify({"ok": True})


# ══════════════════════════════════════════════════════════
#  CHECKPOINT endpoints
# ══════════════════════════════════════════════════════════

@app.route("/checkpoint-status", methods=["GET"])
def checkpoint_status():
    if os.path.exists(CHECKPOINT_FILE):
        try:
            with open(CHECKPOINT_FILE, "r") as f:
                last_row = int(f.read().strip())
            return jsonify({"exists": True, "last_row": last_row, "resume_from": last_row + 1})
        except Exception:
            pass
    return jsonify({"exists": False})


@app.route("/checkpoint", methods=["DELETE"])
def clear_checkpoint():
    if os.path.exists(CHECKPOINT_FILE):
        os.remove(CHECKPOINT_FILE)
    return jsonify({"cleared": True})


# ══════════════════════════════════════════════════════════
#  PAUSE / STOP
# ══════════════════════════════════════════════════════════

@app.route("/pause-sender", methods=["POST"])
def pause_sender():
    global _PAUSE_REQUESTED
    _PAUSE_REQUESTED = True
    _STATE.add_log("⏸️ Pause requested...", "info")
    return jsonify({"pausing": True})


@app.route("/stop-sender", methods=["POST"])
def stop_sender():
    global _PAUSE_REQUESTED, _STOP_REQUESTED
    _PAUSE_REQUESTED = True
    _STOP_REQUESTED  = True
    _STATE.stop_event.set()
    _STATE.add_log("⛔ Stop requested...", "err")
    return jsonify({"stopping": True})


@app.route("/resume-sender", methods=["POST"])
def resume_sender():
    global _PAUSE_REQUESTED
    _PAUSE_REQUESTED = False
    return jsonify({"resumed": True})


@app.route("/sender-state", methods=["GET"])
def get_sender_state():
    full_history = request.args.get("full", "false").lower() == "true"
    with _STATE.lock:
        data = {
            "is_sending": _STATE.is_sending,
            "total": _STATE.total,
            "current": _STATE.current,
            "sent": _STATE.sent,
            "skipped": _STATE.skipped,
            "logs": list(_STATE.history) if full_history else list(_STATE.logs)
        }
        # Only clear 'logs' (incremental updates), never 'history' (full state)
        if not full_history:
            _STATE.logs = []
        return jsonify(data)


# ══════════════════════════════════════════════════════════
#  EXCEL UPLOAD (parse on client)
# ══════════════════════════════════════════════════════════

@app.route("/upload-excel", methods=["POST"])
def upload_excel():
    """Parse Excel on client machine and return row data."""
    if "file" not in request.files:
        return jsonify({"error": "No file"}), 400
    f = request.files["file"]
    try:
        wb = openpyxl.load_workbook(io.BytesIO(f.read()), data_only=True)
        sheet = wb.active
        all_rows = list(sheet.iter_rows(values_only=True))
        if not all_rows:
            return jsonify({"ok": True, "rows": [], "columns": [], "filename": f.filename})
        
        headers = [str(c).strip().lower().replace(" ", "_") if c else f"col_{i}" for i, c in enumerate(all_rows[0])]
        rows = []
        for row in all_rows[1:]:
            if all(cell is None or str(cell).strip() == "" for cell in row):
                continue
            rows.append(dict(zip(headers, row)))
            
        return jsonify({"ok": True, "rows": rows, "columns": headers, "filename": f.filename})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ══════════════════════════════════════════════════════════
#  PROFILE STATUS
# ══════════════════════════════════════════════════════════

@app.route("/profile-status", methods=["POST"])
def profile_status():
    data    = request.json or {}
    numbers = data.get("numbers", [])
    result  = {}
    for num in numbers:
        profile_path = os.path.join(PROFILES_DIR, str(num))
        result[str(num)] = os.path.isdir(profile_path)
    return jsonify(result)


# ══════════════════════════════════════════════════════════
#  HELPERS
# ══════════════════════════════════════════════════════════

def _normalize(num):
    num = re.sub(r"[+\s\-()]", "", str(num)).strip()
    if num.startswith("91") and len(num) == 12:
        num = num[-10:]
    return num




def _emit(obj):
    return json.dumps(obj, ensure_ascii=False) + "\n"


def _is_past_cutoff(cutoff_time_str="17:00"):
    now = datetime.now(IST_TZ)
    try:
        hr, mn = map(int, cutoff_time_str.split(":"))
        return now.hour > hr or (now.hour == hr and now.minute >= mn)
    except Exception:
        return now.hour >= 17


def _read_stored_number(folder_name):
    path = os.path.join(PROFILES_DIR, folder_name, ".verified_number")
    if os.path.exists(path):
        with open(path, "r") as f:
            return f.read().strip()
    return None


def _store_verified_number(folder_name, number):
    path = os.path.join(PROFILES_DIR, folder_name, ".verified_number")
    with open(path, "w") as f:
        f.write(number)


def _delete_failed_profile(folder_name, log_fn):
    path = os.path.join(PROFILES_DIR, folder_name)
    if os.path.isdir(path):
        try:
            shutil.rmtree(path)
            log_fn(f"🗑️ Deleted failed profile: {folder_name}")
        except Exception as e:
            log_fn(f"⚠️ Could not delete profile {folder_name}: {e}")


def _log_to_remote_server(sender, receiver, name, company, brand, message, status, excel_filename, username):
    if not _REMOTE_SERVER_URL or not _REMOTE_TOKEN:
        return
    try:
        requests.post(
            f"{_REMOTE_SERVER_URL}/log-message",
            json={
                "sender_number":   sender,
                "receiver_number": receiver,
                "receiver_name":   name,
                "company":         company,
                "brand":           brand,
                "message":         message,
                "status":          status,
                "excel_filename":  excel_filename,
                "username":        username,
            },
            headers={"Authorization": f"Bearer {_REMOTE_TOKEN}"},
            timeout=10,
        )
    except Exception as e:
        print(f"[LocalSender] Remote log failed: {e}")


# ══════════════════════════════════════════════════════════
#  SELENIUM HELPERS
# ══════════════════════════════════════════════════════════

def _create_driver(phone_number):
    """Create Chrome driver with persistent profile for this phone number."""
    if not CHROMEDRIVER:
        raise Exception("chromedriver.exe not found! Place it next to local_sender.exe and restart.")

    profile_path = os.path.join(PROFILES_DIR, phone_number)
    os.makedirs(profile_path, exist_ok=True)

    opts = ChromeOptions()
    opts.add_argument(f"--user-data-dir={profile_path}")
    opts.add_argument("--profile-directory=Default")
    opts.add_argument("--no-sandbox")
    opts.add_argument("--disable-dev-shm-usage")
    opts.add_argument("--disable-blink-features=AutomationControlled")
    opts.add_experimental_option("excludeSwitches", ["enable-automation"])
    opts.add_experimental_option("useAutomationExtension", False)

    service = ChromeService(executable_path=CHROMEDRIVER)
    driver  = webdriver.Chrome(service=service, options=opts)
    driver.execute_cdp_cmd("Page.addScriptToEvaluateOnNewDocument", {
        "source": "Object.defineProperty(navigator, 'webdriver', {get: () => undefined})"
    })
    return driver


def _close_driver(driver):
    if driver:
        try:
            driver.quit()
        except Exception:
            pass


def _open_whatsapp(driver, log_fn, phone_number, load_timeout=30):
    """Open WhatsApp Web and wait for QR scan or auto-login."""
    if BASE_URL not in driver.current_url:
        driver.get(BASE_URL)
        log_fn("🌐 WhatsApp Web loading...")

    wait = WebDriverWait(driver, load_timeout)

    # Wait for either QR code or chat list (logged in)
    try:
        wait.until(lambda d: (
            d.find_elements(By.CSS_SELECTOR, 'canvas[aria-label="Scan this QR code to link a device"]') or
            d.find_elements(By.CSS_SELECTOR, '[data-testid="chat-list"]') or
            d.find_elements(By.CSS_SELECTOR, '[data-testid="default-user"]')
        ))
    except Exception:
        pass

    # Check if QR code visible → need scan
    qr_elements = driver.find_elements(By.CSS_SELECTOR, 'canvas[aria-label="Scan this QR code to link a device"]')
    if qr_elements:
        log_fn(f"📲 QR code visible — please scan with +{phone_number}")
        log_fn(f"⏳ Waiting up to {load_timeout} seconds for QR scan...")
        try:
            WebDriverWait(driver, load_timeout).until(
                EC.presence_of_element_located((By.CSS_SELECTOR, '[data-testid="chat-list"]'))
            )
            log_fn("✅ QR scanned successfully! Logged in.")
        except Exception:
            raise Exception("QR scan timed out — please try again")
    else:
        log_fn("✅ Auto-login successful (existing session)")

    # Extra wait for WhatsApp to fully load
    time.sleep(1)


def _get_logged_number(driver, load_timeout=30):
    """Try to detect the logged-in WhatsApp number from profile settings."""
    try:
        # Optimization: Only go to BASE_URL if we are not already there
        if BASE_URL not in driver.current_url:
            driver.get(BASE_URL)
            time.sleep(1)

        # Click menu → Settings → Profile
        menu_btn = WebDriverWait(driver, min(15, load_timeout)).until(
            EC.element_to_be_clickable((By.CSS_SELECTOR, '[data-testid="menu"]'))
        )
        menu_btn.click()
        time.sleep(0.5)

        settings_items = driver.find_elements(By.CSS_SELECTOR, '[data-testid="mi-settings"]')
        if not settings_items:
            return None
        settings_items[0].click()
        time.sleep(1)

        # Get phone number text
        phone_elements = driver.find_elements(By.CSS_SELECTOR, '[data-testid="mi-profilepicture"] ~ * span[dir="auto"]')
        for el in phone_elements:
            text = el.text.strip()
            digits = re.sub(r"\D", "", text)
            if len(digits) >= 10:
                return _normalize(digits)

        return None
    except Exception as e:
        print(f"[LocalSender] Could not detect number: {e}")
        return None


def _send_message_full(driver, sender, receiver, message, name, log_fn, msg_delay=15):
    """Send WhatsApp message to a contact."""
    try:
        # Build WhatsApp Web URL with pre-filled message
        encoded_msg = quote(message)
        url = f"https://web.whatsapp.com/send?phone={receiver}&text={encoded_msg}"
        driver.get(url)

        log_fn(f"📤 Opening chat with +{receiver}...")

        wait = WebDriverWait(driver, 45)

        # Wait for Send button or message input box
        try:
            # First try to find the send button directly (since message is pre-filled via URL)
            send_btn = wait.until(
                EC.element_to_be_clickable((By.CSS_SELECTOR, 'button[aria-label="Send"], span[data-icon="send"]'))
            )
            time.sleep(1)
            send_btn.click()
            time.sleep(msg_delay)
            log_fn(f"✅ Message sent to +{receiver}")
            return True
            
        except Exception:
            # Fallback: find the main chat input box and press ENTER
            try:
                msg_box = wait.until(
                    EC.presence_of_element_located((By.CSS_SELECTOR, '#main div[contenteditable="true"]'))
                )
                time.sleep(1)
                msg_box.click()
                time.sleep(0.5)
                msg_box.send_keys(Keys.ENTER)
                time.sleep(msg_delay)
                log_fn(f"✅ Message sent to +{receiver}")
                return True
            except Exception:
                log_fn(f"❌ Could not find message box for +{receiver} — number may not have WhatsApp")
                return False

    except Exception as e:
        log_fn(f"❌ Send failed for +{receiver}: {e}")
        return False


# ══════════════════════════════════════════════════════════
#  MAIN SENDER STREAM
# ══════════════════════════════════════════════════════════

def _run_sender_loop(rows, start_index, username, cutoff_time_str, message_delay, row_gap_delay, load_timeout, excel_filename):
    global _PAUSE_REQUESTED, _STOP_REQUESTED
    
    total = len(rows)
    remaining_rows = rows[start_index:]
    total_remaining = len(remaining_rows)
    
    _STATE.reset(total)
    
    if start_index > 0:
        _STATE.add_log(f"⚡ Resuming from row {start_index} of {total}", "checkpoint", start_index=start_index, total=total)

    driver = None
    current_sender_number = None
    current_effective_sender = None

    for loop_index, row in enumerate(remaining_rows):
        try:
            if _STATE.stop_event.is_set():
                _STATE.add_log("⛔ Stopped by user", "log")
                break

            while _PAUSE_REQUESTED and not _STATE.stop_event.is_set():
                time.sleep(1)
            
            if _STATE.stop_event.is_set(): break

            if _is_past_cutoff(cutoff_time_str):
                resume_from = start_index + loop_index
                with open(CHECKPOINT_FILE, "w") as cf:
                    cf.write(str(resume_from - 1))
                now_str = datetime.now(IST_TZ).strftime("%I:%M %p IST")
                _STATE.add_log(f"🕔 Time limit reached: {now_str}", "time_stop", resume_from=resume_from, sent=_STATE.sent, skipped=_STATE.skipped, time_str=now_str)
                break

            # Parse row
            name = str(row.get("name", "")).strip()
            receiver_raw = str(row.get("receiver_number", "")).strip()
            excel_sender = _normalize(str(row.get("sender_number", "")).strip())
            message = str(row.get("message", "")).strip()
            company = str(row.get("company", "")).strip()
            brand = str(row.get("brand", "")).strip()
            receiver = _normalize(receiver_raw)
            orig_index = start_index + loop_index

            if not receiver or not excel_sender or not message:
                _STATE.add_log(f"⚠️ Row {orig_index+1}: Missing required fields — skipped")
                with _STATE.lock: _STATE.skipped += 1
                _STATE.update_progress(loop_index + 1)
                continue

            if "{name}" in message: message = message.replace("{name}", name)
            if "{company}" in message: message = message.replace("{company}", company)
            if "{brand}" in message: message = message.replace("{brand}", brand)

            _STATE.add_log(f"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n   Row {orig_index+1} / {total}  |  Contact: {name}  |  To: +{receiver}")

            if excel_sender != current_sender_number:
                if driver:
                    _STATE.add_log(f"🔒 Closing previous sender: +{current_sender_number}")
                    _close_driver(driver)
                    driver = None

                _STATE.add_log(f"📱 Opening sender: +{excel_sender}")
                profile_exists = os.path.isdir(os.path.join(PROFILES_DIR, excel_sender))
                stored_number = _read_stored_number(excel_sender) if profile_exists else None

                try:
                    driver = _create_driver(excel_sender)
                    _STATE.add_log("🔐 Waiting for WhatsApp to load...")
                    _open_whatsapp(driver, lambda m: _STATE.add_log(m), excel_sender, load_timeout=load_timeout)
                except Exception as login_err:
                    _STATE.add_log(f"❌ Login failed for +{excel_sender}: {login_err}")
                    _delete_failed_profile(excel_sender, lambda m: None)
                    _close_driver(driver)
                    driver = None
                    current_sender_number = None
                    with _STATE.lock: _STATE.skipped += 1
                    _STATE.update_progress(loop_index + 1)
                    continue

                if not stored_number:
                    logged_raw = _get_logged_number(driver, load_timeout=load_timeout)
                    if logged_raw:
                        logged = _normalize(str(logged_raw))
                        if logged == excel_sender:
                            _store_verified_number(excel_sender, logged)
                            effective_sender = logged
                        else:
                            _STATE.add_log(f"🚫 SENDER MISMATCH: Expected +{excel_sender}, got +{logged}")
                            with _STATE.lock: _STATE.skipped += 1
                            _close_driver(driver)
                            driver = None
                            current_sender_number = None
                            _STATE.update_progress(loop_index + 1)
                            continue
                    else:
                        effective_sender = excel_sender
                else:
                    effective_sender = stored_number

                current_sender_number = excel_sender
                current_effective_sender = effective_sender

            # Send message
            sent = _send_message_full(driver, current_effective_sender, receiver, message, name, lambda m: _STATE.add_log(m), msg_delay=message_delay)
            if sent:
                with _STATE.lock: _STATE.sent += 1
                _STATE.add_log(f"✅ SENT to +{receiver}")
                _log_to_remote_server(current_effective_sender, receiver, name, company, brand, message, "sent", excel_filename, username)
            else:
                with _STATE.lock: _STATE.skipped += 1
                _log_to_remote_server(current_effective_sender, receiver, name, company, brand, message, "skipped", excel_filename, username)

            with open(CHECKPOINT_FILE, "w") as cf:
                cf.write(str(start_index + loop_index))
            
            _STATE.update_progress(loop_index + 1)
            _STATE.add_log("", "progress", current=loop_index+1, total=total_remaining)

            if loop_index < total_remaining - 1:
                _STATE.add_log(f"⏳ Waiting {row_gap_delay}s before next contact...")
                for _ in range(row_gap_delay):
                    if _STATE.stop_event.is_set() or _is_past_cutoff(cutoff_time_str): break
                    time.sleep(1)

        except Exception as e:
            _STATE.add_log(f"⚠️ Error on Row {start_index+loop_index+1}: {e}")
            with _STATE.lock: _STATE.skipped += 1
            _STATE.update_progress(loop_index + 1)

    _close_driver(driver)
    _STATE.add_log("🎉 Batch completed!", "done", total=_STATE.sent + _STATE.skipped, sent=_STATE.sent, skipped=_STATE.skipped)
    _STATE.set_done()


@app.route("/run-sender-stream", methods=["POST"])
def run_sender_stream():
    global _PAUSE_REQUESTED, _STOP_REQUESTED
    
    if _STATE.is_sending:
        return jsonify({"error": "A batch is already running in the background"}), 400

    # Reset signals for the new batch
    _PAUSE_REQUESTED = False
    _STOP_REQUESTED  = False
    _STATE.stop_event.clear()

    if "file" not in request.files:
        return jsonify({"error": "No file"}), 400

    f = request.files["file"]
    username = request.form.get("username", "")
    cutoff_time_str = request.form.get("cutoff_time", "17:00")
    msg_delay = int(request.form.get("message_delay", 15))
    row_gap = int(request.form.get("row_gap_delay", 90))
    load_timeout = int(request.form.get("load_timeout", 30))

    try:
        wb = openpyxl.load_workbook(io.BytesIO(f.read()), data_only=True)
        sheet = wb.active
        all_rows = list(sheet.iter_rows(values_only=True))
        headers = [str(c).strip().lower().replace(" ", "_") if c else f"col_{i}" for i, c in enumerate(all_rows[0])]
        rows = [dict(zip(headers, r)) for r in all_rows[1:] if any(cell is not None and str(cell).strip() != "" for cell in r)]
    except Exception as e:
        return jsonify({"error": f"Excel parse error: {e}"}), 400

    # Check checkpoint
    start_index = 0
    if os.path.exists(CHECKPOINT_FILE):
        try:
            with open(CHECKPOINT_FILE, "r") as cf:
                start_index = int(cf.read().strip()) + 1
        except: pass

    # Save file content locally to avoid losing it if request closes
    # Actually, we already parsed it into 'rows' list which is in memory.

    thread = threading.Thread(
        target=_run_sender_loop,
        args=(rows, start_index, username, cutoff_time_str, msg_delay, row_gap, load_timeout, f.filename),
        daemon=True
    )
    thread.start()

    return jsonify({"ok": True, "message": "Batch started in background"})


# ══════════════════════════════════════════════════════════
#  START
# ══════════════════════════════════════════════════════════

if __name__ == "__main__":
    print(f"[LocalSender] Starting on http://localhost:{LOCAL_PORT} ...")
    # Bind to 127.0.0.1 to avoid Windows Firewall prompts and blocking on client machines
    app.run(host="127.0.0.1", port=LOCAL_PORT, threaded=True, debug=False)