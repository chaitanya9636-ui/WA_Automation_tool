"""
server_main.py — FastAPI: Auth + History + Excel Builder + AI
Run: uvicorn server_main:app --reload --port 8980

NOTE: Selenium/WhatsApp sending code is REMOVED from server.
      Sending now happens on the CLIENT machine (local_sender.py in Electron exe).
      This server only handles: Auth, History DB, Excel Builder, AI features.
"""

from fastapi import FastAPI, Query, UploadFile, File, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from dotenv import load_dotenv
import pandas as pd
import groq
import io
import json
import os
import sys
from fastapi import Request
from db import (
    get_stats, get_all_history,
    get_history_by_sender, get_history_by_receiver,
    get_conversation, get_unique_senders,
    get_unique_receivers, get_receivers_of_sender,
    get_unique_sender_profiles,
    save_excel_build, get_excel_builds,
    log_message
)
from auth import get_mysql, hash_password, verify_password, create_token, get_current_user
from db import create_conversation_if_not_exists
load_dotenv()


def _require(key: str) -> str:
    val = os.getenv(key)
    if not val:
        print(f"[FATAL] .env-la '{key}' set pannala — server start agadhu!", flush=True)
        sys.exit(1)
    return val


GROQ_API_KEY = _require("GROQ_API_KEY")
GROQ_MODEL   = _require("GROQ_MODEL")

REQUIRED_COLS = [
    "s_no", "sender_profile", "sender_number",
    "receiver_number", "name", "company", "brand", "message"
]

app = FastAPI(title="WhatsApp API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ══════════════════════════════════════════════════════════
#  AUTH — REGISTER / LOGIN
# ══════════════════════════════════════════════════════════

class AuthRequest(BaseModel):
    username: str
    password: str


@app.post("/register")
def register(req: AuthRequest):
    db  = get_mysql()
    cur = db.cursor()
    try:
        cur.execute("SELECT id FROM users WHERE username=%s", (req.username,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="Username already exists")
        cur.execute(
            "INSERT INTO users (username, password) VALUES (%s, %s)",
            (req.username, req.password)
        )
        db.commit()
        return {"ok": True, "message": "User created successfully"}
    finally:
        cur.close()
        db.close()


@app.post("/login")
def login(req: AuthRequest):
    db  = get_mysql()
    cur = db.cursor()
    try:
        cur.execute("SELECT password FROM users WHERE username=%s", (req.username,))
        row = cur.fetchone()
        if not row or not verify_password(req.password, row[0]):
            raise HTTPException(status_code=401, detail="Invalid username or password")
        token = create_token(req.username)
        return {"token": token, "username": req.username}
    finally:
        cur.close()
        db.close()


# ══════════════════════════════════════════════════════════
#  HISTORY ENDPOINTS  (protected — requires valid JWT)
# ══════════════════════════════════════════════════════════

@app.get("/stats")
def stats(username: str = Depends(get_current_user)):
    return get_stats(username=username)


@app.get("/senders")
def senders(username: str = Depends(get_current_user)):
    return {"senders": get_unique_senders(username=username)}


@app.get("/sender-profiles")
def sender_profiles(username: str = Depends(get_current_user)):
    return {"profiles": get_unique_sender_profiles(username=username)}


@app.get("/receivers")
def receivers(username: str = Depends(get_current_user)):
    return {"receivers": get_unique_receivers(username=username)}


@app.get("/receivers/{sender_number}")
def receivers_of_sender(sender_number: str, username: str = Depends(get_current_user)):
    return {"sender": sender_number, "receivers": get_receivers_of_sender(sender_number, username=username)}


@app.get("/history")
def all_history(limit: int = Query(500, le=1000), username: str = Depends(get_current_user)):
    docs = get_all_history(limit, username=username)
    return {"messages": docs, "count": len(docs)}


@app.get("/history/sender/{sender_number}")
def history_by_sender(sender_number: str, limit: int = Query(500, le=1000), username: str = Depends(get_current_user)):
    docs = get_history_by_sender(sender_number, limit, username=username)
    return {"sender": sender_number, "messages": docs, "count": len(docs)}


@app.get("/history/receiver/{receiver_number}")
def history_by_receiver(receiver_number: str, limit: int = Query(500, le=1000), username: str = Depends(get_current_user)):
    docs = get_history_by_receiver(receiver_number, limit, username=username)
    return {"receiver": receiver_number, "messages": docs, "count": len(docs)}


@app.get("/history/conversation/{sender_number}/{receiver_number}")
def conversation(sender_number: str, receiver_number: str, limit: int = Query(500, le=1000), username: str = Depends(get_current_user)):
    docs = get_conversation(sender_number, receiver_number, limit, username=username)
    return {"sender": sender_number, "receiver": receiver_number, "messages": docs, "count": len(docs)}


# ══════════════════════════════════════════════════════════
#  LOG MESSAGE — Called by CLIENT after each send
#  (This is new — client sends result here to save in DB)
# ══════════════════════════════════════════════════════════


from db import append_conversation_messages   # 🔥 ADD THIS IMPORT

@app.post("/log-message")
async def log_message_endpoint(request: Request, username: str = Depends(get_current_user)):
    data = await request.json()

    # ✅ attach username
    data["username"] = username

    # 🔥 FIX: ONLY save to messages if NOT conversation
    if data.get("type") != "conversation":
        log_message(data)

    # 🔥 ONLY save scraper chats to conversations
    if data.get("type") == "conversation":
        append_conversation_messages(
            data.get("sender_number"),
            data.get("receiver_number"),
            username,
            data.get("chat", [])
        )

    return {"ok": True}
# ══════════════════════════════════════════════════════════
#  EXCEL BUILDER — UPLOAD  (protected)
# ══════════════════════════════════════════════════════════

from fastapi import UploadFile, File, HTTPException, Depends
import pandas as pd
import io

from db import create_conversation_if_not_exists   # ✅ IMPORTANT import
from auth import get_current_user                  # already irukum

@app.post("/upload-excel")
async def upload_excel(file: UploadFile = File(...), username: str = Depends(get_current_user)):
    try:
        # ✅ Read Excel
        contents = await file.read()
        df = pd.read_excel(io.BytesIO(contents))

        # ✅ Clean columns
        df.columns = [str(c).strip() for c in df.columns]
        df = df.fillna("")

        # 🔥 STEP: Create conversations immediately
        for row in df.to_dict(orient="records"):
            sender = str(row.get("sender_number", "")).strip()
            receiver = str(row.get("receiver_number", "")).strip()

            if sender and receiver:
                create_conversation_if_not_exists(sender, receiver, username)

        # ✅ Return same response (DO NOT BREAK FRONTEND)
        return {
            "columns": list(df.columns),
            "rows": df.to_dict(orient="records"),
            "filename": file.filename
        }

    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


# ══════════════════════════════════════════════════════════
#  AI — GENERATE SINGLE MESSAGE
# ══════════════════════════════════════════════════════════

class AIMessageRequest(BaseModel):
    prompt:      str
    name:        str  = ""
    company:     str  = ""
    brand:       str  = ""
    use_name:    bool = True
    use_company: bool = True
    use_brand:   bool = True


@app.post("/ai-message")
async def ai_message(req: AIMessageRequest, username: str = Depends(get_current_user)):
    if not GROQ_API_KEY:
        raise HTTPException(status_code=500, detail="GROQ_API_KEY not set in .env")

    client = groq.Groq(api_key=GROQ_API_KEY)

    selected_placeholders = []
    placeholder_info = []
    context_parts = []

    if req.use_name and req.name:
        selected_placeholders.append("{name}")
        placeholder_info.append(f"Customer Name: {req.name} (this will replace {{name}})")
        context_parts.append(f"Customer name: {req.name}")

    if req.use_company and req.company:
        selected_placeholders.append("{company}")
        placeholder_info.append(f"Company: {req.company} (this will replace {{company}})")
        context_parts.append(f"Company: {req.company}")

    if req.use_brand and req.brand:
        selected_placeholders.append("{brand}")
        placeholder_info.append(f"Brand: {req.brand} (this will replace {{brand}})")
        context_parts.append(f"Brand: {req.brand}")

    context_str = "\n".join(context_parts) if context_parts else "No details provided."

    if selected_placeholders:
        placeholder_list = ", ".join(selected_placeholders)
        system_prompt = f"""You are a WhatsApp message writer for sales and marketing.
Use ONLY these placeholders: {placeholder_list}
Keep it short (2-4 sentences), friendly and professional.
Return ONLY the message text — no quotes, no explanation."""
    else:
        system_prompt = """You are a WhatsApp message writer for sales and marketing.
Do NOT use ANY placeholders. Write a complete, natural message.
Keep it short (2-4 sentences), friendly and professional.
Return ONLY the message text — no quotes, no explanation."""

    user_msg = f"Context: {context_str}\n\nUser's request: {req.prompt}"

    try:
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user",   "content": user_msg},
            ],
            temperature=0.7,
            max_tokens=300,
        )
        message = response.choices[0].message.content.strip().strip('"\'')
        return {"message": message}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ══════════════════════════════════════════════════════════
#  AI — SUGGEST FROM RECEIVER HISTORY
# ══════════════════════════════════════════════════════════

class SuggestRequest(BaseModel):
    receiver_number: str
    name:        str  = ""
    company:     str  = ""
    brand:       str  = ""
    use_name:    bool = True
    use_company: bool = True
    use_brand:   bool = True


@app.post("/ai-suggest")
async def ai_suggest(req: SuggestRequest, username: str = Depends(get_current_user)):
    if not GROQ_API_KEY:
        raise HTTPException(status_code=500, detail="GROQ_API_KEY not set in .env")

    past = get_history_by_receiver(req.receiver_number, limit=5, username=username)
    if not past:
        raise HTTPException(status_code=404, detail="No previous messages found for " + req.receiver_number)

    active_ph = []
    if req.use_name    and req.name:    active_ph.append("{name}")
    if req.use_company and req.company: active_ph.append("{company}")
    if req.use_brand   and req.brand:   active_ph.append("{brand}")

    placeholder_rule = ("Use ONLY these placeholders: " + ", ".join(active_ph)) if active_ph else "Do NOT use any placeholders."

    history_lines = [f"[{i+1}] {m.get('sent_at','')}:  {m.get('message','')}" for i, m in enumerate(past)]
    history_text  = "\n".join(history_lines)

    client = groq.Groq(api_key=GROQ_API_KEY)
    system_prompt = (
        "You are a WhatsApp sales follow-up message writer.\n"
        "Analyse previous messages and suggest the next natural follow-up.\n"
        "Keep it short (2-3 sentences), friendly, conversational.\n"
        f"{placeholder_rule}\n"
        "Return ONLY the message text — no quotes, no explanation."
    )
    user_msg = f"Previous messages:\n{history_text}\n\nSuggest the next follow-up WhatsApp message."

    try:
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user",   "content": user_msg},
            ],
            temperature=0.7,
            max_tokens=300,
        )
        message = response.choices[0].message.content.strip().strip('"\'')
        return {
            "message":      message,
            "based_on":     len(past),
            "last_message": past[0].get("message", "") if past else "",
            "last_sent_at": past[0].get("sent_at",  "") if past else "",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ══════════════════════════════════════════════════════════
#  EXCEL BUILDER — DOWNLOAD / SAVE
# ══════════════════════════════════════════════════════════

class DownloadRequest(BaseModel):
    rows:     list[dict]
    filename: str = "whatsapp_template.xlsx"


@app.post("/download-excel")
def download_excel(req: DownloadRequest, username: str = Depends(get_current_user)):
    try:
        df    = pd.DataFrame(req.rows)
        cols  = [c for c in REQUIRED_COLS if c in df.columns]
        extra = [c for c in df.columns if c not in REQUIRED_COLS]
        df    = df[cols + extra]
        buf   = io.BytesIO()
        with pd.ExcelWriter(buf, engine="openpyxl") as writer:
            df.to_excel(writer, index=False, sheet_name="Sheet1")
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{req.filename}"'}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class SaveBuildRequest(BaseModel):
    rows:     list[dict]
    filename: str = "whatsapp_template.xlsx"


@app.post("/save-build")
def save_build(req: SaveBuildRequest, username: str = Depends(get_current_user)):
    try:
        save_excel_build(req.filename, req.rows, username=username)
        return {"status": "ok", "saved": len(req.rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/save-and-download")
def save_and_download(req: SaveBuildRequest, username: str = Depends(get_current_user)):
    try:
        save_excel_build(req.filename, req.rows, username=username)
    except Exception as e:
        raise HTTPException(status_code=500, detail="DB save failed: " + str(e))
    try:
        df    = pd.DataFrame(req.rows)
        cols  = [c for c in REQUIRED_COLS if c in df.columns]
        extra = [c for c in df.columns if c not in REQUIRED_COLS]
        df    = df[cols + extra]
        buf   = io.BytesIO()
        with pd.ExcelWriter(buf, engine="openpyxl") as writer:
            df.to_excel(writer, index=False, sheet_name="Sheet1")
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{req.filename}"'}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/excel-history")
def excel_history(limit: int = Query(100, le=500), username: str = Depends(get_current_user)):
    builds = get_excel_builds(limit, username=username)
    return {"builds": builds, "count": len(builds)}


