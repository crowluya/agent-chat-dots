#!/usr/bin/env python3
"""Extract selected chi routes from a pinned router.go; not an authorization policy.

Usage: python3 scripts/extract-multica-routes.py /path/to/pinned-router.go
"""
import csv
import hashlib
import re
import sys
from pathlib import Path

PREFIXES = ("/auth/", "/ws", "/api/config", "/api/me", "/api/workspaces",
            "/api/chat/", "/api/agents", "/api/squads", "/api/labels",
            "/api/skills", "/api/projects", "/api/issues", "/api/comments/",
            "/api/issue-statuses", "/api/properties", "/api/autopilots",
            "/api/tasks/", "/api/attachments/", "/api/upload-file",
            "/api/dashboard/", "/api/runtimes", "/api/agent-task-snapshot",
            "/api/inbox", "/api/notification-preferences", "/api/pins")
ROUTER_SHA256 = "54b1c6ef548a0a6985f846f6894ae36702465818f613de480725524c74879dc4"

def extract(source):
    depth, stack, records = 0, [], []
    for number, line in enumerate(source.splitlines(), 1):
        while stack and depth < stack[-1][1]:
            stack.pop()
        route = re.search(r'r\.Route\("([^"]+)", func\(r chi\.Router\) \{', line)
        if route:
            prefix = (stack[-1][0] if stack else "") + route[1]
            stack.append((prefix, depth + 1))
        endpoint = re.search(r'\.(Get|Post|Put|Patch|Delete)\("([^"]+)", (?:h\.)?(\w+)', line)
        if endpoint:
            method, suffix, handler = endpoint.groups()
            path = (stack[-1][0] if stack else "") + ("" if suffix == "/" else suffix)
            if path.startswith(PREFIXES) and not path.startswith("/api/workspaces/{id}/plugins"):
                policy = "review-before-use"
                if method == "Get":
                    policy = "read-candidate"
                if "/table/" in path or path == "/api/issues/query" or "trigger-preview" in path or path == "/api/issues/preview-trigger":
                    policy = "query-candidate"
                if path.startswith("/auth/"):
                    policy = "auth-flow"
                if path.startswith("/api/runtimes") and method != "Get":
                    policy = "excluded-runtime-management"
                if path.endswith("/env") or "secret" in path or "rotate-" in path or "onboarding" in path:
                    policy = "excluded-from-v0.1"
                if path.endswith("/trigger") or path.endswith("/replay") or path.endswith("/rerun") or path.endswith("/cancel") or path.endswith("/messages") and method == "Post":
                    policy = "explicit-execution-or-cancellation"
                records.append(dict(method=method.upper(), path=path, handler=handler,
                                    source_line=number, evidence="source-confirmed-only", policy=policy))
        # Strip Go quoted strings and line comments before tracking structural braces.
        structural = re.sub(r'"(?:\\.|[^"\\])*"|`[^`]*`', '""', line).split("//", 1)[0]
        depth += structural.count("{") - structural.count("}")
    return records

if __name__ == "__main__":
    source = Path(sys.argv[1]).read_bytes()
    if hashlib.sha256(source).hexdigest() != ROUTER_SHA256:
        raise SystemExit("Input is not the locked c670e054 router.go; refusing to mislabel the inventory")
    records = extract(source.decode())
    target = Path(__file__).resolve().parents[1] / "docs/api/multica-v0.4.29-routes.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("w", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=list(records[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)
    print(f"{len(records)} routes written")
