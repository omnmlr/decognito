"""Check only this test fixture's persisted event. Never emit row contents or IDs."""
import json
import sqlite3
import sys
from pathlib import Path

event_id, marker = json.load(sys.stdin)
db = Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
with sqlite3.connect(db, uri=True) as conn:
    conn.execute("PRAGMA query_only=ON")
    rows = conn.execute(
        "SELECT json FROM event_json WHERE event_id = ?", (event_id,)
    ).fetchall()
assert len(rows) == 1, "expected exactly one persisted test event"
entry = json.loads(rows[0][0])
assert entry["type"] == "m.room.encrypted"
assert entry["content"]["algorithm"] == "m.megolm.v1.aes-sha2"
assert entry["content"]["ciphertext"] and marker not in rows[0][0]
print("verified")
