"""Optional per-company curated read intents. Never turn model prose into commands."""
from __future__ import annotations

import json
import os
from pathlib import Path
from uuid import uuid4

from .desktop_read import propose_read
from .journal import digest


def _read_policy(company, role):
    filename = os.getenv("FACTOR_CHAT_READ_POLICY")
    if not filename:
        return [], None
    path = Path(filename)
    if not path.is_absolute() or path.is_symlink() or path.stat().st_size > 256*1024:
        raise ValueError("invalid policy path")
    data = json.loads(path.read_text("utf-8"))
    if set(data) != {"revision", "companies"} or not isinstance(data["revision"], str) or not data["revision"]:
        raise ValueError("invalid policy")
    company_entries = data["companies"].get(company, [])
    if not isinstance(company_entries, list) or len(company_entries) > 128:
        raise ValueError("invalid company policy")
    entries = []
    for entry in company_entries:
        if (set(entry) != {"question", "server", "tool", "roles", "arguments", "schema"}
                or not all(isinstance(entry[k], str) and 0 < len(entry[k]) <= 128
                           for k in ("question", "server", "tool"))
                or not isinstance(entry["roles"], list) or not entry["roles"]
                or not set(entry["roles"]) <= {"VIEW", "USER", "ADMIN"}):
            raise ValueError("invalid policy entry")
        if role in entry["roles"]:
            entries.append(entry)
    return entries, digest([data["revision"], company, role, entries])


def policy(company, role):
    try:
        return _read_policy(company, role)
    except (TypeError, KeyError, OSError, ValueError, RecursionError, AttributeError):
        return [], None


def suggest(company, role, question):
    entries, revision = policy(company, role)
    matches = [e for e in entries if e["question"] == question.strip()]
    if not revision or len(matches) != 1:
        return None
    item, call_id = matches[0], str(uuid4())
    try:
        server, tool = item["server"], item["tool"]
        # Native and Python sign exactly the same bytes for these JSON types.
        if any(type(x) not in (bool, str, int) for x in item["arguments"].values()):
            return None
        proposal = propose_read(permitted_reads={(server, tool): item["schema"]}, server=server,
                                tool=tool, arguments=item["arguments"], call_id=call_id)
        return proposal["payload"], revision
    except (TypeError, ValueError, PermissionError, AttributeError):
        return None
