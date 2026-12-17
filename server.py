#!/usr/bin/env python3
"""
Daily Time Drafter — Local Server + Live Notion API Integration
Zero external dependencies (Python standard library only).
"""

import json
import os
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8780

DEFAULT_TIME_LOG_DB_ID = "439ada86-58e6-8167-a733-ec5e3488f1c6"

TASK_PAGE_IDS = {
    "AS-101": "439ada86-58e6-8156-abce-ee86e6187957",
    "AS-102": "439ada86-58e6-8126-a4d3-d65feeba8a9d",
    "AS-204": "439ada86-58e6-81e9-aa9a-f77f04ef7078",
    "AS-305": "439ada86-58e6-81f8-a0f3-de86f5db14bf",
    "AS-410": "439ada86-58e6-810c-bf18-d8d088f189b9",
}


def notion_request(method, path, token, payload=None):
    url = f"https://api.notion.com/v1{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Notion-Version": "2022-06-28",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(raw)
        except Exception:
            err_json = {"message": raw}
        return e.code, err_json
    except Exception as e:
        return 500, {"message": str(e)}


class DrafterHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        try:
            super().log_message(format, *args)
        except OSError:
            pass

    def end_headers(self):
        # Disable browser caching so edits always show immediately
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        super().end_headers()

    def _send_json(self, status_code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        if self.path == "/api/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "hasEnvNotionToken": bool(os.environ.get("NOTION_TOKEN")),
                    "defaultDatabaseId": DEFAULT_TIME_LOG_DB_ID,
                },
            )
            return
        super().do_GET()

    def do_POST(self):
        if self.path == "/api/notion/test":
            body = self._read_json()
            token = (body.get("token") or os.environ.get("NOTION_TOKEN") or "").strip()
            db_id = (body.get("databaseId") or DEFAULT_TIME_LOG_DB_ID).strip()

            if not token:
                self._send_json(400, {"ok": False, "error": "Missing Notion integration token."})
                return

            status, data = notion_request("GET", f"/databases/{db_id}", token)
            if status == 200:
                title_parts = data.get("title", [])
                db_title = "".join(t.get("plain_text", "") for t in title_parts) or "Connected Database"
                self._send_json(200, {"ok": True, "databaseTitle": db_title})
            else:
                msg = data.get("message") or f"Notion API returned HTTP {status}"
                self._send_json(status, {"ok": False, "error": msg})
            return

        if self.path == "/api/notion/post-entries":
            body = self._read_json()
            token = (body.get("token") or os.environ.get("NOTION_TOKEN") or "").strip()
            db_id = (body.get("databaseId") or DEFAULT_TIME_LOG_DB_ID).strip()
            entries = body.get("entries") or []

            if not token:
                self._send_json(400, {"ok": False, "error": "Missing Notion integration token."})
                return
            if not entries:
                self._send_json(400, {"ok": False, "error": "No entries provided."})
                return

            created = []
            for entry in entries:
                date_str = entry.get("date") or "2026-12-16"
                hour = entry.get("hour") or "09:00"
                task_id = entry.get("taskId") or "TASK"
                rd_status = entry.get("rdStatus") or "Non-R&D"
                progress = entry.get("progressNote") or ""
                engineer = entry.get("engineer") or "Alex Rivera"
                duration = float(entry.get("duration") or 1)

                props = {
                    "Entry": {
                        "title": [{"text": {"content": f"{date_str} {hour} — {task_id}"}}]
                    },
                    "Date": {"date": {"start": date_str}},
                    "Hour Slot": {"rich_text": [{"text": {"content": hour}}]},
                    "Hours": {"number": duration},
                    "R&D Status (Ticket)": {"select": {"name": rd_status}},
                    "Progress Update": {"rich_text": [{"text": {"content": progress[:1900]}}]},
                    "Approval Status": {"select": {"name": "Approved & Posted"}},
                    "Engineer": {"rich_text": [{"text": {"content": engineer}}]},
                }

                related_page_id = TASK_PAGE_IDS.get(task_id)
                if related_page_id:
                    props["Asana Task"] = {"relation": [{"id": related_page_id}]}

                payload = {
                    "parent": {"database_id": db_id},
                    "properties": props,
                }
                status, data = notion_request("POST", "/pages", token, payload)
                if status not in (200, 201):
                    msg = data.get("message") or f"Notion API error (HTTP {status})"
                    self._send_json(
                        status,
                        {
                            "ok": False,
                            "error": msg,
                            "createdCount": len(created),
                        },
                    )
                    return

                created.append({"id": data.get("id"), "url": data.get("url")})

            self._send_json(200, {"ok": True, "createdCount": len(created), "pages": created})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), DrafterHandler)
    print(f"Daily Time Drafter server running at http://{HOST}:{PORT}")
    server.serve_forever()
