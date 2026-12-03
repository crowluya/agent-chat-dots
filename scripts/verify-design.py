#!/usr/bin/env python3
"""Verify prototype integrity, local documentation links, lock and route inventory."""
import csv
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import unquote

root=Path(__file__).resolve().parents[1]
lock=json.loads((root/"backend-lock.json").read_text())
assert lock["version"]=="v0.4.29"
assert lock["sourceCommit"]=="c670e05490fa261f223852122cb25a2c30f3e64b"
assert lock["imageDigest"].endswith("sha256:d7a11917ee768aabc2cab34e89b6897de1c45b321ca44a6c5e5e33e223276f66")
manifest=json.loads((root/"docs/prototypes/manifest.json").read_text())
assert len(manifest["files"])==17
for item in manifest["files"]:
    path=root/"docs/prototypes"/item["filename"]
    assert hashlib.sha256(path.read_bytes()).hexdigest()==item["sha256"],str(path)
assert len(list((root/"docs/prototypes/wechat").glob("*.png")))==3
style_manifest=json.loads((root/"docs/prototypes/wechat/manifest.json").read_text())
for item in style_manifest["files"]:
    path=root/"docs/prototypes/wechat"/item["filename"]
    assert hashlib.sha256(path.read_bytes()).hexdigest()==item["sha256"],str(path)
assert not (root/"docs/prototypes/superseded").exists()
rows=list(csv.DictReader((root/"docs/api/multica-v0.4.29-routes.csv").open()))
keys={(r["method"],r["path"]) for r in rows}
assert len(keys)==len(rows)
for key in [("GET","/api/config"),("POST","/auth/verify-code"),("GET","/api/me"),
            ("GET","/api/chat/sessions"),("POST","/api/chat/sessions/{sessionId}/messages"),
            ("POST","/api/issues/table/facets"),("GET","/api/issues/{id}/timeline"),
            ("GET","/api/workspaces/{id}/mcp-servers"),("GET","/api/runtimes/{runtimeId}/usage"),
            ("GET","/api/dashboard/usage/daily"),("GET","/api/autopilots/{id}/runs"),("GET","/ws")]:
    assert key in keys,key
assert ("POST","/api/auth/refresh") not in keys
assert ("GET","/api/runtimes/{runtimeId}") not in keys
for doc in root.rglob("*.md"):
    text=doc.read_text()
    for target in re.findall(r'\]\(([^\s)]+)\)',text):
        if "://" in target or target.startswith("#"):continue
        path=(doc.parent/unquote(target.split("#")[0])).resolve()
        assert path.exists(),f"Broken local link in {doc.name}: {target}"
for path in list(root.rglob("*.md"))+list(root.rglob("*.json"))+list(root.rglob("*.ts"))+list(root.rglob("*.py")):
    content=path.read_text()
    assert not re.search(r'gh[pousr]_[A-Za-z0-9_]{24,}|github_pat_[A-Za-z0-9_]{24,}|mat_[A-Za-z0-9_-]{30,}',content),f"Possible secret: {path}"
print(f"PASS: 17 prototype hashes, 3 style images, {len(rows)} unique source routes, version lock, local links and secret-pattern scan")
