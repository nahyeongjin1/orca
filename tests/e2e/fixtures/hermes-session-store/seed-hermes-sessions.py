#!/usr/bin/env python3
"""Seed synthetic Hermes conversations into a disposable HERMES_HOME through the real Hermes
session-store API (hermes_state.SessionDB), so a `hermes --tui --resume <id>` can render them
without any model provider call.

usage: HERMES_HOME=<disposable> ORCA_E2E_HERMES_AGENT_ROOT=<hermes-agent checkout> \
       python seed-hermes-sessions.py <cwd> <session_id> <marker> [<session_id> <marker> ...]
prints one `<session_id>\t<message_count>` line per seeded session.
"""
import os
import sys
from pathlib import Path

home = os.environ.get("HERMES_HOME", "").strip()
if not home or Path(home).resolve() == (Path.home() / ".hermes").resolve():
    sys.exit("refusing: HERMES_HOME must point at a disposable fixture home")
agent_root = os.environ.get("ORCA_E2E_HERMES_AGENT_ROOT", "").strip()
if not agent_root:
    sys.exit("ORCA_E2E_HERMES_AGENT_ROOT must point at the hermes-agent checkout")
sys.path.insert(0, agent_root)
os.makedirs(home, exist_ok=True)

from hermes_state import SessionDB  # noqa: E402  (real Hermes session store)

cwd = sys.argv[1]
pairs = sys.argv[2:]
if len(pairs) < 2 or len(pairs) % 2:
    sys.exit("usage: <cwd> <session_id> <marker> [<session_id> <marker> ...]")
db = SessionDB(db_path=Path(home) / "state.db")
try:
    for session_id, marker in zip(pairs[0::2], pairs[1::2]):
        db.create_session(session_id, "cli", model="fixture-model", cwd=cwd)
        db.append_message(session_id, "user", f"fixture user turn {marker}")
        db.append_message(session_id, "assistant", f"FIXTURE ASSISTANT REPLY {marker}", finish_reason="stop")
        db.end_session(session_id, "user_exit")
        print(f"{session_id}\t{len(db.get_messages(session_id))}")
finally:
    db.close()
