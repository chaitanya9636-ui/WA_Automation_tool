"""
db.py — MongoDB connection + all query functions
ALL values come strictly from .env — no fallbacks, no hardcoding.
If any required key is missing in .env, server will refuse to start.
"""

from pymongo import MongoClient, DESCENDING
from datetime import datetime, timezone, timedelta
from dotenv import load_dotenv
import os
import sys

IST = timezone(timedelta(hours=5, minutes=30))

load_dotenv()


def _require(key: str) -> str:
    """Read env var — crash immediately if missing."""
    val = os.getenv(key)
    if not val:
        print(f"[FATAL] .env-la '{key}' set pannala — server start agadhu!", flush=True)
        sys.exit(1)
    return val


MONGO_URI = _require("MONGO_URI")
MONGO_DB  = _require("MONGO_DB")

_client = None
_db     = None


def get_db():
    global _client, _db
    if _db is None:
        _client = MongoClient(MONGO_URI)
        _db     = _client[MONGO_DB]
        _db.messages.create_index([("username",        1), ("sent_at", DESCENDING)])
        _db.messages.create_index([("sender_number",   1), ("sent_at", DESCENDING)])
        _db.messages.create_index([("receiver_number", 1), ("sent_at", DESCENDING)])
        _db.messages.create_index([("sender_number",   1), ("receiver_number", 1), ("sent_at", DESCENDING)])
    return _db


# ── helpers ───────────────────────────────────────────────
def _serialize(docs):
    result = []
    for doc in docs:
        doc.pop("_id", None)
        if "sent_at" in doc and isinstance(doc["sent_at"], datetime):
            dt_utc = doc["sent_at"].replace(tzinfo=timezone.utc) if doc["sent_at"].tzinfo is None else doc["sent_at"]
            dt_ist = dt_utc.astimezone(IST)
            doc["sent_at"] = dt_ist.strftime("%d %b %Y %I:%M %p IST")
        result.append(doc)
    return result


# ── write ─────────────────────────────────────────────────
def log_message(data: dict):
    data["sent_at"] = datetime.now(timezone.utc)
    get_db().messages.insert_one(data)
    


# ── read: stats ───────────────────────────────────────────
def get_stats(username=""):
    db = get_db()
    q  = {"username": username} if username else {}
    return {
        "total":     db.messages.count_documents(q),
        "sent":      db.messages.count_documents({**q, "status": "sent"}),
        "failed":    db.messages.count_documents({**q, "status": "failed"}),
        "skipped":   db.messages.count_documents({**q, "status": "skipped"}),
        "senders":   len(db.messages.distinct("sender_number",   q)),
        "receivers": len(db.messages.distinct("receiver_number", q)),
    }


# ── read: history ─────────────────────────────────────────
def get_all_history(limit=500, username=""):
    db = get_db()
    q  = {"username": username} if username else {}
    return _serialize(list(
        db.messages.find(q, {"_id": 0}).sort("sent_at", DESCENDING).limit(limit)
    ))

def get_history_by_sender(sender_number, limit=500, username=""):
    db = get_db()
    q  = {"sender_number": sender_number}
    if username:
        q["username"] = username
    return _serialize(list(
        db.messages.find(q, {"_id": 0}).sort("sent_at", DESCENDING).limit(limit)
    ))

def get_history_by_receiver(receiver_number, limit=500, username=""):
    db = get_db()
    q  = {"receiver_number": receiver_number}
    if username:
        q["username"] = username
    return _serialize(list(
        db.messages.find(q, {"_id": 0}).sort("sent_at", DESCENDING).limit(limit)
    ))

def get_conversation(sender_number, receiver_number, limit=500, username=""):
    db = get_db()
    
    # Try to get from conversations collection first (from scraper)
    conv_id = f"{username}_{sender_number}_{receiver_number}"
    conv = db.conversations.find_one({"conversation_id": conv_id}, {"_id": 0})
    
    if conv and conv.get("chat"):
        # Return sorted messages from conversations collection
        chat_data = conv.get("chat", [])
        # Make sure each message has the required fields
        for msg in chat_data:
            if "sender_number" not in msg:
                msg["sender_number"] = sender_number if msg.get("sender") == "You" else receiver_number
            if "receiver_number" not in msg:
                msg["receiver_number"] = receiver_number if msg.get("sender") == "You" else sender_number
        return _serialize(sorted(chat_data, key=lambda x: x.get("sent_at", ""), reverse=True)[:limit])
    
    # Fallback to messages collection (for compatibility)
    q  = {"sender_number": sender_number, "receiver_number": receiver_number}
    if username:
        q["username"] = username
    return _serialize(list(
        db.messages.find(q, {"_id": 0}).sort("sent_at", DESCENDING).limit(limit)
    ))


# ── read: dropdowns ───────────────────────────────────────
def get_unique_senders(username=""):
    q = {"username": username} if username else {}

    data = get_db().messages.distinct("sender_number", q)

    # 🔥 convert everything to string
    data = [str(x) for x in data if x]

    return sorted(data)

def get_unique_receivers(username=""):
    q = {"username": username} if username else {}

    data = get_db().messages.distinct("receiver_number", q)

    data = [str(x) for x in data if x]

    return sorted(data)

def get_receivers_of_sender(sender_number, username=""):
    q = {"sender_number": sender_number}
    if username:
        q["username"] = username
    return sorted(get_db().messages.distinct("receiver_number", q))

def get_unique_sender_profiles(username=""):
    q = {"username": username} if username else {}
    return sorted(get_db().messages.distinct("sender_profile", q))


# ── excel builds collection ───────────────────────────────
def save_excel_build(filename, rows, username=""):
    get_db().excel_builds.insert_one({
        "username":   username,
        "filename":   filename,
        "rows":       rows,
        "row_count":  len(rows),
        "created_at": datetime.now(timezone.utc),
    })

def get_excel_builds(limit=100, username=""):
    db = get_db()
    q  = {"username": username} if username else {}
    docs = list(
        db.excel_builds.find(q, {"_id": 0})
                       .sort("created_at", DESCENDING)
                       .limit(limit)
    )
    for doc in docs:
        if "created_at" in doc and isinstance(doc["created_at"], datetime):
            dt_utc = doc["created_at"].replace(tzinfo=timezone.utc) if doc["created_at"].tzinfo is None else doc["created_at"]
            dt_ist = dt_utc.astimezone(IST)
            doc["created_at"] = dt_ist.strftime("%d %b %Y %I:%M %p IST")
    return docs



def create_conversation_if_not_exists(sender, receiver, username):
    db = get_db()

    conv_id = f"{username}_{sender}_{receiver}"

    db.conversations.update_one(
        {"conversation_id": conv_id},
        {
            "$setOnInsert": {
                "conversation_id": conv_id,
                "sender_number": sender,
                "receiver_number": receiver,
                "username": username,
                "chat": []
            }
        },
        upsert=True
    )


def append_conversation_messages(sender, receiver, username, chat_data):
    db = get_db()

    conv_id = f"{username}_{sender}_{receiver}"

    db.conversations.update_one(
        {"conversation_id": conv_id},
        {
            "$push": {
                "chat": {"$each": chat_data}
            }
        },
        upsert=True
    )