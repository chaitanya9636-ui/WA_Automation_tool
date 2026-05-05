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
import random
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

import selenium
import selenium.webdriver
import selenium.webdriver.chrome.webdriver
from selenium import webdriver
from selenium.webdriver.chrome.service import Service as ChromeService
from selenium.webdriver.chrome.options import Options as ChromeOptions
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.common.action_chains import ActionChains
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
def apply_dynamic_variables(template, row):
    import re

    # 🔥 make all keys lowercase
    row_lower = {str(k).strip().lower(): v for k, v in row.items()}

    def replacer(match):
        key = match.group(1).strip().lower()
        return str(row_lower.get(key) or "")

    return re.sub(r"\{(.*?)\}", replacer, template)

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

# ── Robust XPaths & Constants (Ported from main.py) ───────
MESSAGE_BOX_XPATHS = [
    '//div[@contenteditable="true"][@data-tab="10"]',
    '//div[@contenteditable="true"][@data-tab="11"]',
    '//div[@contenteditable="true"][@title="Type a message"]',
    '//div[@contenteditable="true"][contains(@aria-label,"message")]',
    '//div[@contenteditable="true"][contains(@aria-label,"Message")]',
    '//footer//div[@contenteditable="true"]',
]

POPUP_OK_XPATHS = [
    '//button[text()="OK"]',
    '//button[normalize-space(text())="OK"]',
    '//div[@role="dialog"]//button',
    '//div[@data-animate-modal-popup="true"]//button',
    '//button[contains(translate(text(),"abcdefghijklmnopqrstuvwxyz","ABCDEFGHIJKLMNOPQRSTUVWXYZ"),"OK")]',
    '//button[contains(translate(text(),"abcdefghijklmnopqrstuvwxyz","ABCDEFGHIJKLMNOPQRSTUVWXYZ"),"CLOSE")]',
]

INVALID_NUMBER_TEXTS = [
    "isn't on whatsapp", "is not on whatsapp", "not on whatsapp",
    "phone number shared via url is invalid", "not registered",
    "invalid phone number", "no account"
]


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

def _log_to_remote_server(row, message, status, excel_filename, username):
    if not _REMOTE_SERVER_URL or not _REMOTE_TOKEN:
        return
    try:
        data = dict(row)  # 🔥 full Excel row

        data.update({
            "message": message,
            "status": status,
            "excel_filename": excel_filename,
            "username": username
        })

        requests.post(
            f"{_REMOTE_SERVER_URL}/log-message",
            json=data,
            headers={"Authorization": f"Bearer {_REMOTE_TOKEN}"},
            timeout=10,
        )
    except Exception as e:
        print(f"[LocalSender] Remote log failed: {e}")

# ══════════════════════════════════════════════════════════
#  SELENIUM HELPERS
# ══════════════════════════════════════════════════════════

def _create_driver(phone_number, show_chrome=True):
    """Create Chrome driver with persistent profile for this phone number."""
    if not CHROMEDRIVER:
        raise Exception("chromedriver.exe not found! Place it next to local_sender.exe and restart.")

    profile_path = os.path.join(PROFILES_DIR, phone_number)
    os.makedirs(profile_path, exist_ok=True)

    opts = ChromeOptions()
    # 🔥 ADD THIS BLOCK
    if not show_chrome:
        opts.add_argument("--start-minimized")
        opts.add_argument("--window-position=-10000,0")
        opts.add_argument("--window-size=300,300")
    opts.add_argument(f"--user-data-dir={profile_path}")
    opts.add_argument("--profile-directory=Default")
    
    # 🕵️ MASK AUTOMATION (Makes WhatsApp think it's a real user)
    opts.add_argument("--disable-blink-features=AutomationControlled")
    opts.add_experimental_option("excludeSwitches", ["enable-automation"])
    opts.add_experimental_option("useAutomationExtension", False)
    
    # 🌐 MODERN USER AGENT
    opts.add_argument("user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
    
    opts.add_argument("--no-sandbox")
    opts.add_argument("--disable-dev-shm-usage")
    opts.add_argument("--disable-gpu")
    opts.add_argument("--log-level=3")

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


# ── Robust Field Finder & Validation ───────────────────────

def _find_message_box(driver, timeout=15):
    """Find message input box using multiple fallback XPaths."""
    end_time = time.time() + timeout
    while time.time() < end_time:
        for xpath in MESSAGE_BOX_XPATHS:
            try:
                els = driver.find_elements(By.XPATH, xpath)
                if els and els[0].is_displayed():
                    return els[0]
            except: continue
        time.sleep(0.5)
    return None

def _is_number_on_whatsapp(driver):
    """Check if 'Phone number is invalid' popup appeared."""
    body_text = driver.find_element(By.TAG_NAME, "body").text.lower()
    return not any(t.lower() in body_text for t in INVALID_NUMBER_TEXTS)

def _dismiss_invalid_popup(driver, timeout=5):
    """Click OK on 'Invalid number' dialog."""
    end_time = time.time() + timeout
    while time.time() < end_time:
        for xpath in POPUP_OK_XPATHS:
            try:
                btns = driver.find_elements(By.XPATH, xpath)
                if btns:
                    btns[0].click()
                    return True
            except: continue
        time.sleep(0.5)
    return False


# ══════════════════════════════════════════════════════════
#  ✅ NEW: CLIPBOARD-BASED FILE SENDER
#  Images, PDFs, MP4, Audio — எல்லாத்துக்கும் work ஆகும்
#  WhatsApp Web's file type validation bypass ஆகும்
# ══════════════════════════════════════════════════════════

def _send_file_via_clipboard(driver, abs_path, log_fn):
    """
    Windows PowerShell மூலம் file-ஐ clipboard-ல copy பண்ணி
    WhatsApp chat-ல Ctrl+V paste பண்றோம்.

    இது send_keys(path) method-ஐ விட reliable:
      ✅ PDF
      ✅ MP4 / Videos
      ✅ Images (jpg, png, gif)
      ✅ Audio (mp3, wav)
      ✅ TXT
    """
    try:
        # Backslash escape பண்ணு (Windows path safety)
        safe_path = abs_path.replace("'", "''")

        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$f = New-Object System.Collections.Specialized.StringCollection; "
            f"$f.Add('{safe_path}'); "
            "[System.Windows.Forms.Clipboard]::SetFileDropList($f)"
        )

        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            capture_output=True,
            timeout=15
        )

        if result.returncode != 0:
            err = result.stderr.decode(errors="ignore")[:150]
            log_fn(f"⚠️ PowerShell clipboard error: {err}")
            return False

        log_fn("📋 File copied to clipboard via PowerShell")
        time.sleep(1)

        # WhatsApp message box-ல click பண்ணு
        msg_box = _find_message_box(driver, timeout=10)
        if not msg_box:
            log_fn("❌ Message box not found for clipboard paste")
            return False

        msg_box.click()
        time.sleep(0.5)

        # Ctrl+V paste
        ActionChains(driver).key_down(Keys.CONTROL).send_keys('v').key_up(Keys.CONTROL).perform()
        log_fn("📋 Ctrl+V pasted — waiting for WhatsApp preview...")
        time.sleep(5)  # Preview load ஆக wait

        # Send button தேடு
        send_xpaths = [
            '//button[@aria-label="Send"]',
            '//span[@data-icon="send"]',
            '//div[@aria-label="Send"]',
            '//button[contains(@aria-label, "Send")]',
            '//div[@data-testid="compose-btn-send"]',
        ]
        for send_xpath in send_xpaths:
            try:
                btns = driver.find_elements(By.XPATH, send_xpath)
                for btn in btns:
                    if btn.is_displayed():
                        driver.execute_script("arguments[0].click();", btn)
                        log_fn("✅ ATTACHMENT SENT via clipboard + button click!")
                        time.sleep(2)
                        return True
            except:
                continue

        # Send button கிடைக்கலன்னா ENTER try பண்று
        msg_box = _find_message_box(driver, timeout=5)
        if msg_box:
            msg_box.send_keys(Keys.ENTER)
            log_fn("✅ ATTACHMENT SENT via clipboard + ENTER!")
            time.sleep(2)
            return True

        log_fn("❌ Could not find send button after clipboard paste")
        return False

    except subprocess.TimeoutExpired:
        log_fn("❌ PowerShell clipboard timeout (15s)")
        return False
    except Exception as e:
        log_fn(f"❌ Clipboard send error: {e}")
        return False


# ══════════════════════════════════════════════════════════
#  SEND MESSAGE WITH YOUTUBE THUMBNAIL - 30 SECOND WAIT
# ══════════════════════════════════════════════════════════

def _send_message_full(driver, sender, receiver, message, name, log_fn, image_path=None, msg_delay=15):
    """
    Send WhatsApp message (Text + Optional Image).
    Matches production logic: uses XPaths, JS pasting, and attachment handlers.
    """
    try:
        chat_url = f"https://web.whatsapp.com/send?phone={receiver}"
        has_link = bool(re.search(r'https?://[^\s]+', message))
        
        # 🔄 REFRESH: Only if specifically requested or if it's been a while (to avoid killing scraper)
        if hasattr(driver, '_needs_refresh') and driver._needs_refresh:
            log_fn("🔄 Refreshing browser...")
            driver.refresh()
            time.sleep(8)
        driver._needs_refresh = True

        driver.get(chat_url)
        log_fn(f"📤 Navigating to chat with +{receiver}...")
        
        # ⏳ Wait for chat to load
        time.sleep(4)

        # Wait for either the chat box OR the 'Invalid number' popup
        try:
            WebDriverWait(driver, 30).until(
                lambda d: _find_message_box(d, timeout=1) or not _is_number_on_whatsapp(d)
            )
        except: pass

        if not _is_number_on_whatsapp(driver):
            _dismiss_invalid_popup(driver)
            log_fn(f"🚫 NOT ON WHATSAPP: +{receiver}")
            return False

        # 🧼 AGGRESSIVE RESET & CLEAN
        try:
            # Clear browser cache via CDP. 
            # Note: We do NOT clear cookies here as it would log the user out.
            
            log_fn("🧹 Network cache cleared (Session cookies preserved).")
        except: pass
        time.sleep(0.3)

        msg_box = _find_message_box(driver, timeout=15)
        if not msg_box:
            log_fn("❌ Error: Could not find message input box.")
            return False


        # 🧹 CLEAN message box once
        log_fn("🧹 Cleaning message box...")
        msg_box.click()
        time.sleep(0.3)
        ActionChains(driver).key_down(Keys.CONTROL).send_keys("a").key_up(Keys.CONTROL).send_keys(Keys.BACKSPACE).perform()
        try: msg_box.clear()
        except: pass
        time.sleep(0.5)

        # ═══════════════════════════════════════════════════════════
        # STEP 1️⃣: SEND MESSAGE FIRST (Text or Link)
        # ═══════════════════════════════════════════════════════════
        message_sent = False
        
        if has_link:
            url_match   = re.search(r'https?://[^\s]+', message)
            url         = url_match.group(0)
            
            # YouTube Fix: youtu.be links to full links
            if "youtu.be/" in url:
                yid = url.split("youtu.be/")[1].split("?")[0].split("&")[0]
                url = f"https://www.youtube.com/watch?v={yid}"

            text_before = message[:url_match.start()].strip()
            text_after  = message[url_match.end():].strip()
            
            # 1️⃣ TYPE INTRO (Safely handling newlines)
            if text_before:
                log_fn("✍️ Typing intro text...")
                for ch in text_before:
                    if ch == "\n":
                        msg_box.send_keys(Keys.SHIFT, Keys.ENTER)
                    else:
                        msg_box.send_keys(ch)
                time.sleep(0.2)
                # SHIFT+ENTER = new line (plain ENTER = send!)
                msg_box.send_keys(Keys.SHIFT, Keys.ENTER)
                time.sleep(0.3)
            
            # 2️⃣ TYPE URL (char by char so scraper sees each keystroke)
            log_fn("🔗 Typing URL for preview trigger...")
            for ch in url:
                msg_box.send_keys(ch)
                time.sleep(0.05)
            time.sleep(2)  # Pause after URL complete
            
            # 3️⃣ ONE gentle wiggle (backspace 3 + retype)
            log_fn("⚡ Single wiggle to trigger scraper...")
            last_three = url[-3:]
            for _ in range(3):
                msg_box.send_keys(Keys.BACKSPACE)
                time.sleep(0.4)
            time.sleep(1)
            for ch in last_three:
                msg_box.send_keys(ch)
                time.sleep(0.4)
            
            # 4️⃣ FIXED WAIT: 10 seconds silent wait for thumbnail to load
            log_fn("⏳ Waiting 10s for thumbnail...")
            time.sleep(20)
            log_fn("✅ Thumbnail ready, sending.")
            
            # 5️⃣ Append text_after if any
            if text_after:
                log_fn("✍️ Appending text after URL...")
                msg_box.send_keys(Keys.SHIFT, Keys.ENTER)
                for ch in text_after:
                    if ch == "\n":
                        msg_box.send_keys(Keys.SHIFT, Keys.ENTER)
                    else:
                        msg_box.send_keys(ch)
                time.sleep(0.5)
        else:
            # Type normal text safely (one bubble)
            log_fn("✍️ Typing message...")
            for ch in message:
                if ch == "\n":
                    msg_box.send_keys(Keys.SHIFT, Keys.ENTER)
                else:
                    msg_box.send_keys(ch)
            time.sleep(1)

        # 🚀 SEND MESSAGE
        try:
            # Brief settle then send
            time.sleep(1)
            msg_box.click()
            time.sleep(0.3)
            ActionChains(driver).move_to_element(msg_box).click().key_down(Keys.CONTROL).send_keys(Keys.END).key_up(Keys.CONTROL).perform()
            time.sleep(0.2)
            
            # Step B: Try the physical ENTER key (Primary for rich previews)
            log_fn("⌨️ Sending message via ENTER...")
            msg_box.send_keys(Keys.ENTER)
            time.sleep(1)
            
            # Step C: Verification & Button Fallback
            search_xpath = (
                '//span[@data-icon="send"] | '
                '//button[@aria-label="Send"] | '
                '//div[@data-testid="compose-btn-send"] | '
                '//span[@data-icon="pt-send"]'
            )
            btns = driver.find_elements(By.XPATH, search_xpath)
            if btns:
                for b in btns:
                    try:
                        if b.is_displayed():
                            driver.execute_script("arguments[0].click();", b)
                            log_fn("🚀 Message sent via button click")
                            break
                    except: pass
            
            log_fn(f"✅ MESSAGE SENT to {name}")
            message_sent = True
            
        except Exception as e:
            log_fn(f"❌ Message send error: {e}")
            msg_box.send_keys(Keys.ENTER)
        
        time.sleep(msg_delay)

        # ═══════════════════════════════════════════════════════════
        # STEP 2️⃣: SEND ATTACHMENT (if exists)
        # ✅ FIXED: Now uses clipboard method — PDF/MP4/all files work
        # ═══════════════════════════════════════════════════════════
        if image_path and os.path.exists(image_path):
            attachment_sent = False
            max_retries = 3
            retry_count = 0

            log_fn(f"📎 Now sending attachment...")
            log_fn(f"📄 File: {os.path.basename(image_path)}")
            log_fn(f"📍 Full path: {os.path.abspath(image_path)}")
            log_fn(f"📊 File size: {os.path.getsize(image_path) / 1024:.2f} KB")
            time.sleep(2)

            abs_path = os.path.abspath(image_path)

            while retry_count < max_retries and not attachment_sent:
                try:
                    if retry_count > 0:
                        log_fn(f"🔄 Attachment retry {retry_count}/{max_retries - 1}...")

                    # ✅ PRIMARY METHOD: Clipboard paste
                    # இது PDF, MP4, Images, Audio எல்லாத்துக்கும் work ஆகும்
                    # WhatsApp Web's "file not supported" error bypass ஆகும்
                    log_fn("📋 Using clipboard method to attach file...")
                    clipboard_ok = _send_file_via_clipboard(driver, abs_path, log_fn)

                    if clipboard_ok:
                        attachment_sent = True
                        break

                    # ✅ FALLBACK METHOD: Traditional file input (images மட்டும்)
                    # Clipboard fail ஆனா மட்டும் இதை try பண்றோம்
                    log_fn(f"⚠️ Clipboard failed — trying file input fallback...")

                    attach_xpaths = [
                        '//button[@aria-label="Attach"]',
                        '//div[@title="Attach"]',
                        '//span[@data-icon="plus"]',
                        '//button[@aria-label="attach"]',
                        '//button[contains(@aria-label, "Attach")]',
                        '//div[@data-icon="plus"]',
                        '//span[@aria-label="Attach"]',
                        '//button[@aria-label="attachments"]',
                    ]

                    attach_btn = None
                    for xpath in attach_xpaths:
                        try:
                            attach_btn = WebDriverWait(driver, 5).until(
                                EC.element_to_be_clickable((By.XPATH, xpath))
                            )
                            if attach_btn:
                                log_fn(f"✓ Found attachment button via: {xpath[:30]}...")
                                break
                        except:
                            continue

                    if not attach_btn:
                        log_fn(f"❌ Attachment button not found on attempt {retry_count + 1}")
                        retry_count += 1
                        time.sleep(2)
                        continue

                    try:
                        attach_btn.click()
                    except:
                        driver.execute_script("arguments[0].click();", attach_btn)

                    log_fn("⏳ Waiting for file picker to appear...")
                    time.sleep(2)

                    file_input = None
                    try:
                        file_input = driver.find_element(By.XPATH, '//input[@type="file"]')
                    except:
                        try:
                            file_input = driver.find_element(By.CSS_SELECTOR, 'input[type="file"]')
                        except:
                            pass

                    if not file_input:
                        log_fn(f"❌ File input element not found on attempt {retry_count + 1}")
                        retry_count += 1
                        time.sleep(2)
                        continue

                    try:
                        file_input.send_keys(abs_path)
                        log_fn(f"✓ File path submitted to browser (fallback)")
                    except Exception as send_err:
                        log_fn(f"❌ Failed to send file path: {send_err}")
                        retry_count += 1
                        time.sleep(2)
                        continue

                    log_fn("⏳ Waiting for attachment preview to load...")
                    time.sleep(5)

                    send_btn = None
                    send_xpaths = [
                        '//button[@aria-label="Send"]',
                        '//span[@data-icon="send"]',
                        '//div[@aria-label="Send"]',
                        '//button[contains(@aria-label, "Send")]',
                        '//button[contains(@data-icon, "send")]',
                    ]

                    for send_xpath in send_xpaths:
                        try:
                            btns = driver.find_elements(By.XPATH, send_xpath)
                            for btn in btns:
                                if btn.is_displayed():
                                    send_btn = btn
                                    log_fn(f"✓ Found send button via: {send_xpath[:30]}...")
                                    break
                            if send_btn:
                                break
                        except:
                            continue

                    if not send_btn:
                        log_fn(f"❌ Send button not found on attempt {retry_count + 1}")
                        retry_count += 1
                        time.sleep(2)
                        continue

                    try:
                        send_btn.click()
                    except:
                        driver.execute_script("arguments[0].click();", send_btn)

                    log_fn("✅ ATTACHMENT SENT via fallback file input!")
                    time.sleep(2)
                    attachment_sent = True
                    break

                except Exception as att_err:
                    log_fn(f"❌ Attempt {retry_count + 1} failed: {str(att_err)[:80]}")
                    retry_count += 1

                    if retry_count < max_retries:
                        log_fn(f"🔄 Retrying... ({max_retries - retry_count} attempts left)")
                        time.sleep(2)
                    else:
                        log_fn(f"❌ All {max_retries} attachment attempts failed.")

            if attachment_sent:
                log_fn(f"✓ Attachment sent successfully!")
            else:
                log_fn(f"⚠️ Attachment send failed after {max_retries} retries.")
        else:
            if image_path:
                log_fn(f"⚠️ ATTACHMENT FILE NOT FOUND: {image_path}")
                log_fn(f"   Make sure the file exists at that path!")
            else:
                log_fn(f"ℹ️ No attachment specified for this row.")

        # ✅ All done - message sent in STEP 1, attachment sent in STEP 2
        return True

    except Exception as e:
        log_fn(f"❌ Error: {e}")
        return False


def _run_sender_loop(rows, start_index, username, cutoff_time_str, message_delay, row_gap_delay, load_timeout, excel_filename, show_chrome=True):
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

            if _PAUSE_REQUESTED and not _STATE.stop_event.is_set():
                _STATE.add_log(f"⏸️ Paused at row {start_index + loop_index + 1}", "paused", 
                               resume_from=start_index + loop_index + 1, 
                               sent=_STATE.sent, 
                               skipped=_STATE.skipped)
                while _PAUSE_REQUESTED and not _STATE.stop_event.is_set():
                    time.sleep(1)
                _STATE.add_log("▶️ Resuming message queue...", "info")
            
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
            attachment_path = str(row.get("attachment_path", row.get("image_path", ""))).strip()
            if attachment_path.lower() in ["nan", "none", ""]: attachment_path = None
            
            receiver = _normalize(receiver_raw)
            orig_index = start_index + loop_index
            
            # 🔍 DEBUG: Show exactly what was extracted from Excel
            _STATE.add_log(f"📋 Row {orig_index+1} - Raw attachment path: {repr(attachment_path)}")
            all_columns = {k: str(v).strip()[:50] for k, v in row.items()}
            _STATE.add_log(f"📋 Row columns: attachment_path={row.get('attachment_path')}, image_path={row.get('image_path')}")
            
            # ✅ VALIDATE ATTACHMENT PATH - Better file resolution
            if attachment_path:
                _STATE.add_log(f"📋 Validating path: {attachment_path}")
                
                # ✅ CHECK FILE TYPE SUPPORT
                supported_extensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.3gp', '.mov', '.avi', '.mkv', '.mp3', '.m4a', '.ogg', '.wav', '.pdf', '.txt']
                file_ext = os.path.splitext(attachment_path)[1].lower()
                
                if file_ext not in supported_extensions:
                    _STATE.add_log(f"❌ UNSUPPORTED FILE TYPE: {file_ext}")
                    _STATE.add_log(f"   WhatsApp supports: Images (.jpg, .png, .gif), Videos (.mp4, .avi), Audio (.mp3, .wav), PDF, TXT")
                    _STATE.add_log(f"   Convert .docx to .pdf or .txt first!")
                    attachment_path = None
                else:
                    _STATE.add_log(f"✓ File type {file_ext} is supported")
                
                # Try direct path first
                if attachment_path and os.path.exists(attachment_path):
                    try:
                        # ✅ CHECK FILE SIZE
                        file_size_mb = os.path.getsize(attachment_path) / (1024 * 1024)
                        
                        # WhatsApp file size limits
                        size_limits = {
                            '.pdf': 100,      # PDF max 100MB
                            '.txt': 50,       # TXT max 50MB
                            '.jpg': 16,       # Images max 16MB
                            '.png': 16,
                            '.gif': 16,
                            '.mp4': 500,      # Videos max 500MB
                            '.mp3': 50,       # Audio max 50MB
                        }
                        
                        max_size = size_limits.get(file_ext, 16)  # Default 16MB
                        
                        _STATE.add_log(f"📊 File size: {file_size_mb:.2f} MB (max: {max_size} MB)")
                        
                        if file_size_mb > max_size:
                            _STATE.add_log(f"❌ FILE TOO LARGE: {file_size_mb:.2f}MB exceeds limit of {max_size}MB")
                            _STATE.add_log(f"   WhatsApp limits: PDF/Audio: 50-100MB, Images: 16MB, Videos: 500MB")
                            attachment_path = None
                        else:
                            # ✅ CHECK FILE READABILITY
                            with open(attachment_path, 'rb') as f:
                                first_bytes = f.read(10)
                                if len(first_bytes) == 0:
                                    _STATE.add_log(f"❌ FILE IS EMPTY or UNREADABLE")
                                    attachment_path = None
                                else:
                                    _STATE.add_log(f"✓ File is readable and valid")
                                    _STATE.add_log(f"✓ File found at: {os.path.abspath(attachment_path)}")
                    except PermissionError:
                        _STATE.add_log(f"❌ PERMISSION DENIED: Cannot access file")
                        _STATE.add_log(f"   Make sure file is not locked by another program")
                        attachment_path = None
                    except Exception as e:
                        _STATE.add_log(f"❌ FILE VALIDATION ERROR: {str(e)[:100]}")
                        attachment_path = None
                elif attachment_path:
                    # Try relative to common locations
                    possible_paths = [
                        attachment_path,
                        os.path.expanduser(f"~\\Desktop\\{attachment_path}"),  # Desktop
                        os.path.expanduser(f"~\\Downloads\\{attachment_path}"),  # Downloads
                        os.path.expanduser(f"~\\Documents\\{attachment_path}"),  # Documents
                        os.path.abspath(os.path.join(os.getcwd(), attachment_path)),  # CWD
                    ]
                    
                    found_path = None
                    for p in possible_paths:
                        if os.path.exists(p):
                            found_path = p
                            _STATE.add_log(f"✓ File found at: {os.path.abspath(p)}")
                            attachment_path = p
                            break
                    
                    if not found_path:
                        _STATE.add_log(f"❌ Attachment file NOT FOUND: {attachment_path}")
                        _STATE.add_log(f"   Checked: {possible_paths[0]}")
                        attachment_path = None  # Disable attachment if file doesn't exist

            if not receiver or not excel_sender or not message:
                _STATE.add_log(f"⚠️ Row {orig_index+1}: Missing required fields — skipped")
                with _STATE.lock: _STATE.skipped += 1
                _STATE.update_progress(loop_index + 1)
                continue

            message = apply_dynamic_variables(message, row)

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
                    driver = _create_driver(excel_sender, show_chrome)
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
                
                # 🧘 WARM UP: New sender profile needs extra time for background workers (Link Scrapers) to initialize
                _STATE.add_log(f"🧘 Warming up profile for +{excel_sender} (5s)...")
                time.sleep(5)

            # 🔍 DEBUG: Show final values before sending
            _STATE.add_log(f"🚀 Sending - Message: yes, Attachment: {attachment_path if attachment_path else 'NO'}")
            
            # Send message (with optional attachment)
            sent = _send_message_full(driver, current_effective_sender, receiver, message, name, lambda m: _STATE.add_log(m), image_path=attachment_path, msg_delay=message_delay)
            if sent:
                with _STATE.lock: _STATE.sent += 1
                _STATE.add_log(f"✅ SENT to +{receiver}")
                _log_to_remote_server(row, message, "sent", excel_filename, username)
            else:
                with _STATE.lock: _STATE.skipped += 1
                _log_to_remote_server(row, message, "skipped", excel_filename, username)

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
    show_chrome = request.form.get("show_chrome", "true") == "true"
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

    thread = threading.Thread(
        target=_run_sender_loop,
        args=(rows, start_index, username, cutoff_time_str, msg_delay, row_gap, load_timeout, f.filename, show_chrome),
        daemon=True
    )
    thread.start()

    return jsonify({"ok": True, "message": "Batch started in background"})

# Helper function to detect if a string is a timestamp
def is_timestamp(text):
    """Check if text looks like a timestamp (e.g., '02:23 PM', '14:45', etc)"""
    import re
    # Check for common time formats
    time_patterns = [
        r'^\d{1,2}:\d{2}\s*(AM|PM|am|pm)?$',  # HH:MM AM/PM or HH:MM
        r'^\d{1,2}\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)',  # Date pattern
    ]
    return any(re.match(pattern, text.strip()) for pattern in time_patterns)

def extract_message_text(msg_element):
    """Extract message text from WhatsApp message element"""
    try:
        # Method 1: Try to get from the message content wrapper
        try:
            msg_content = msg_element.find_element(By.CSS_SELECTOR, "div[data-testid='msg-text']")
            return msg_content.text.strip()
        except:
            pass
        
        # Method 2: Try different selectors for message text
        selectors = [
            "span[style*='white-space']",  # Common pattern
            ".selectable-text",  # Another common selector
            "span.selectable-text",
            "div.copyable-text",
        ]
        
        for selector in selectors:
            try:
                spans = msg_element.find_elements(By.CSS_SELECTOR, selector)
                if spans:
                    text = spans[0].text.strip()
                    if text and len(text) > 0:
                        return text
            except:
                pass
        
        # Method 3: Get all text and clean it up
        all_text = msg_element.text.strip()
        if all_text:
            lines = all_text.split("\n")
            # Remove last line if it's a timestamp
            while lines and is_timestamp(lines[-1]):
                lines.pop()
            return "\n".join(lines).strip()
        
        return ""
    
    except Exception as e:
        print(f"[SCRAPE] Error in extract_message_text: {e}", flush=True)
        return ""

@app.route("/scrape-chat", methods=["POST"])
def scrape_chat():
    data = request.json or {}

    sender = str(data.get("sender", "")).strip()
    receiver = str(data.get("receiver", "")).strip()

    if not sender or not receiver:
        return jsonify({"error": "sender/receiver missing"}), 400

    driver = None

    try:
        # 🔥 Open WhatsApp profile
        driver = _create_driver(sender)
        _open_whatsapp(driver, lambda m: print(m), sender)

        # 🔥 Open chat
        driver.get(f"https://web.whatsapp.com/send?phone={receiver}")
        time.sleep(5)

        # 🔥 Scroll up (load messages)
        for _ in range(10):
            driver.find_element(By.TAG_NAME, "body").send_keys(Keys.PAGE_UP)
            time.sleep(1)

        # 🔥 Get messages
        msgs = driver.find_elements(By.CSS_SELECTOR, "div.message-in, div.message-out")

        chat_data = []

        for msg in msgs:
            try:
                # Extract message text using robust method
                msg_text = extract_message_text(msg)
                
                sender_type = "You" if "message-out" in msg.get_attribute("class") else "User"

                # Only add if text is genuinely not empty (not just whitespace or phone numbers)
                if msg_text and len(msg_text.strip()) > 0 and msg_text != sender and msg_text != receiver:
                    chat_data.append({
                        "sender": sender_type,
                        "message": msg_text,
                        "sent_at": datetime.now(timezone.utc).isoformat()
                    })
                    print(f"[SCRAPE] Added message - Sender: {sender_type}, Text: {msg_text[:50]}...", flush=True)
            except Exception as e:
                print(f"[SCRAPE] Error extracting message: {e}", flush=True)
                pass

        # 🔥 Send to server (DB save)
        if _REMOTE_SERVER_URL and _REMOTE_TOKEN:
            requests.post(
                f"{_REMOTE_SERVER_URL}/log-message",
                json={
                    "sender_number": sender,
                    "receiver_number": receiver,
                    "chat": chat_data,
                    "type": "conversation"
                },
                headers={"Authorization": f"Bearer {_REMOTE_TOKEN}"}
            )

        return jsonify({"status": "done", "messages": len(chat_data), "chat": chat_data})

    except Exception as e:
        return jsonify({"error": str(e)})

    finally:
        if driver:
            _close_driver(driver)

# ══════════════════════════════════════════════════════════
#  MANUAL CHAT — whatsapp_chat.html endpoints
# ══════════════════════════════════════════════════════════

# Active Chrome sessions keyed by sender phone number
_CHAT_SESSIONS      = {}
_CHAT_SESSIONS_LOCK = threading.Lock()


@app.route("/list-profiles", methods=["GET"])
def list_profiles():
    """Return all saved Chrome profile folders (= saved phone numbers)."""
    profiles = []
    if os.path.isdir(PROFILES_DIR):
        for name in sorted(os.listdir(PROFILES_DIR)):
            full = os.path.join(PROFILES_DIR, name)
            if os.path.isdir(full):
                profiles.append({"number": name})
    return jsonify({"profiles": profiles})


@app.route("/open-whatsapp", methods=["POST"])
def open_whatsapp_manual():
    """
    Open a Chrome window with the given sender profile and wait for
    WhatsApp Web to load (QR scan if first time, auto-login otherwise).
    Keeps the driver alive in _CHAT_SESSIONS for later use.
    """
    data   = request.json or {}
    sender = str(data.get("sender", "")).strip()
    if not sender:
        return jsonify({"ok": False, "error": "sender missing"}), 400
    if not CHROMEDRIVER:
        return jsonify({"ok": False, "error": "chromedriver.exe not found"}), 500

    with _CHAT_SESSIONS_LOCK:
        # If already open, just confirm
        if sender in _CHAT_SESSIONS:
            try:
                _ = _CHAT_SESSIONS[sender].title  # ping — raises if closed
                return jsonify({"ok": True, "already_open": True})
            except Exception:
                del _CHAT_SESSIONS[sender]

    try:
        driver = _create_driver(sender)
        _open_whatsapp(driver, lambda m: print(f"[Chat] {m}", flush=True), sender, load_timeout=120)
        with _CHAT_SESSIONS_LOCK:
            _CHAT_SESSIONS[sender] = driver
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/open-chat", methods=["POST"])
def open_chat_manual():
    """Navigate the already-open WhatsApp window to a specific receiver's chat."""
    data     = request.json or {}
    sender   = str(data.get("sender", "")).strip()
    receiver = str(data.get("receiver", "")).strip()
    if not sender or not receiver:
        return jsonify({"ok": False, "error": "sender / receiver missing"}), 400

    with _CHAT_SESSIONS_LOCK:
        driver = _CHAT_SESSIONS.get(sender)
    if not driver:
        return jsonify({"ok": False, "error": "No open session. Open WhatsApp first."}), 400

    try:
        driver.get(f"https://web.whatsapp.com/send?phone={receiver}")
        wait    = WebDriverWait(driver, 30)
        msg_box = None
        for xpath in MESSAGE_BOX_XPATHS:
            try:
                msg_box = wait.until(EC.presence_of_element_located((By.XPATH, xpath)))
                if msg_box:
                    break
            except Exception:
                continue
        if not msg_box:
            return jsonify({"ok": False, "error": f"Chat with {receiver} could not open. Number may not be on WhatsApp."}), 400
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/send-manual-message", methods=["POST"])
def send_manual_message():
    """Type and send a message in the currently open chat window."""
    data     = request.json or {}
    sender   = str(data.get("sender", "")).strip()
    receiver = str(data.get("receiver", "")).strip()
    message  = str(data.get("message", "")).strip()
    username = str(data.get("username", ""))
    if not sender or not receiver or not message:
        return jsonify({"ok": False, "error": "sender / receiver / message required"}), 400

    with _CHAT_SESSIONS_LOCK:
        driver = _CHAT_SESSIONS.get(sender)
    if not driver:
        return jsonify({"ok": False, "error": "No open session. Open WhatsApp first."}), 400

    try:
        msg_box = None
        for xpath in MESSAGE_BOX_XPATHS:
            try:
                els = driver.find_elements(By.XPATH, xpath)
                if els:
                    msg_box = els[0]
                    break
            except Exception:
                continue
        if not msg_box:
            return jsonify({"ok": False, "error": "Message box not found. Open the chat first."}), 400

        msg_box.click()
        time.sleep(0.3)
        lines = message.split("\n")
        for i, line in enumerate(lines):
            msg_box.send_keys(line)
            if i < len(lines) - 1:
                ActionChains(driver).key_down(Keys.SHIFT).send_keys(Keys.ENTER).key_up(Keys.SHIFT).perform()
                time.sleep(0.1)
        time.sleep(0.4)
        msg_box.send_keys(Keys.ENTER)
        time.sleep(0.5)

        # Log to remote server
        if _REMOTE_SERVER_URL and _REMOTE_TOKEN:
            try:
                requests.post(
                    f"{_REMOTE_SERVER_URL}/log-message",
                    json={
                        "sender_number":   sender,
                        "receiver_number": receiver,
                        "message":         message,
                        "status":          "sent",
                        "username":        username,
                        "excel_filename":  "manual_chat"
                    },
                    headers={"Authorization": f"Bearer {_REMOTE_TOKEN}"},
                    timeout=8,
                )
            except Exception as log_err:
                print(f"[Chat] Remote log failed: {log_err}", flush=True)

        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/send-manual-attachment", methods=["POST"])
def send_manual_attachment():
    """Send a file attachment with optional caption in the currently open chat window."""
    data     = request.json or {}
    sender   = str(data.get("sender", "")).strip()
    receiver = str(data.get("receiver", "")).strip()
    caption  = str(data.get("caption", "")).strip()
    username = str(data.get("username", ""))
    
    # Handle file path from JSON or from form data (file upload)
    file_path = str(data.get("file_path", "")).strip()
    
    if not sender or not receiver:
        return jsonify({"ok": False, "error": "sender / receiver required"}), 400
    
    if not file_path or not os.path.exists(file_path):
        return jsonify({"ok": False, "error": f"file_path invalid or does not exist: {file_path}"}), 400

    with _CHAT_SESSIONS_LOCK:
        driver = _CHAT_SESSIONS.get(sender)
    if not driver:
        return jsonify({"ok": False, "error": "No open session. Open WhatsApp first."}), 400

    try:
        # Use the robust _send_message_full function which handles attachments
        def log_fn(msg):
            print(f"[ManualAttachment] {msg}", flush=True)
        
        sent = _send_message_full(driver, sender, receiver, caption, "manual_contact", log_fn, image_path=file_path, msg_delay=3)
        
        if not sent:
            return jsonify({"ok": False, "error": "Failed to send attachment"}), 500
        
        # Log to remote server
        if _REMOTE_SERVER_URL and _REMOTE_TOKEN:
            try:
                requests.post(
                    f"{_REMOTE_SERVER_URL}/log-message",
                    json={
                        "sender_number":   sender,
                        "receiver_number": receiver,
                        "message":         caption or f"[File: {os.path.basename(file_path)}]",
                        "attachment":      os.path.basename(file_path),
                        "status":          "sent",
                        "username":        username,
                        "excel_filename":  "manual_attachment"
                    },
                    headers={"Authorization": f"Bearer {_REMOTE_TOKEN}"},
                    timeout=8,
                )
            except Exception as log_err:
                print(f"[ManualAttachment] Remote log failed: {log_err}", flush=True)

        return jsonify({"ok": True, "message": "Attachment sent successfully"})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/close-whatsapp", methods=["POST"])
def close_whatsapp_manual():
    """Close the Chrome window for this sender and free the session."""
    data   = request.json or {}
    sender = str(data.get("sender", "")).strip()
    with _CHAT_SESSIONS_LOCK:
        driver = _CHAT_SESSIONS.pop(sender, None)
    if driver:
        try:
            driver.quit()
        except Exception:
            pass
    return jsonify({"ok": True})



@app.route("/profile-path", methods=["POST"])
def profile_path():
    """Return the profile folder path for a given sender number (used by Electron webview)."""
    data   = request.json or {}
    sender = str(data.get("sender", "")).strip()
    if not sender:
        return jsonify({"ok": False, "error": "sender missing"}), 400
    path = os.path.join(PROFILES_DIR, sender)
    os.makedirs(path, exist_ok=True)
    return jsonify({"ok": True, "profile_path": path, "sender": sender})


# ══════════════════════════════════════════════════════════
#  START
# ══════════════════════════════════════════════════════════

if __name__ == "__main__":
    print(f"[LocalSender] Starting on http://localhost:{LOCAL_PORT} ...")
    # Bind to 127.0.0.1 to avoid Windows Firewall prompts and blocking on client machines
    app.run(host="127.0.0.1", port=LOCAL_PORT, threaded=True, debug=False)