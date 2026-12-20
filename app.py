"""
Daily Time Drafter — Production Backend for Asana App Directory
FastAPI + Asana OAuth 2.0 + Server-side AI Drafting + Zero-Database Privacy Design.

Run locally:
    uvicorn app:app --reload --port 8000
"""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

BASE_DIR = Path(__file__).resolve().parent

ASANA_AUTH_URL = "https://app.asana.com/-/oauth_authorize"
ASANA_TOKEN_URL = "https://app.asana.com/-/oauth_token"
ASANA_API_BASE = "https://app.asana.com/api/1.0"
DEFAULT_ASANA_OAUTH_SCOPES = (
    "users:read workspaces:read projects:read tasks:read tasks:write stories:write time_tracking_entries:read custom_fields:read"
)

SESSION_COOKIE_NAME = "dtd_session"
OAUTH_STATE_COOKIE = "dtd_oauth_state"
SESSION_MAX_AGE = 60 * 60 * 24 * 14  # 14 days

# Explicit allowlist so source code, .env files, and server secrets are never served publicly
PUBLIC_FILES = {
    "index.html",
    "demo.html",
    "eod.js",
    "styles.css",
    "app.js",
    "agent.js",
    "data.js",
    "wispr-v1.html",
    "privacy.html",
    "support.html",
    "asana_screencast.mp4",
    "daily_time_drafter_demo.mp4",
    "daily_time_drafter_walkthrough.mp4",
}

app = FastAPI(title="Daily Time Drafter API", docs_url=None, redoc_url=None)


# ---------------------------------------------------------------------------
# Configuration & Session Helpers
# ---------------------------------------------------------------------------

def get_secret() -> str:
    secret = os.environ.get("SESSION_SECRET", "").strip()
    if not secret:
        # Local dev fallback only; Render/production always sets SESSION_SECRET
        secret = "dev-only-insecure-secret-change-me"
    return secret


def serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(get_secret(), salt="daily-time-drafter-v1")


def asana_configured() -> bool:
    return bool(
        os.environ.get("ASANA_CLIENT_ID", "").strip()
        and os.environ.get("ASANA_CLIENT_SECRET", "").strip()
    )


def llm_provider() -> str | None:
    preferred = os.environ.get("LLM_PROVIDER", "gemini").strip().lower()
    if preferred == "openai" and os.environ.get("OPENAI_API_KEY", "").strip():
        return "openai"
    if preferred == "gemini" and os.environ.get("GEMINI_API_KEY", "").strip():
        return "gemini"
    if os.environ.get("GEMINI_API_KEY", "").strip():
        return "gemini"
    if os.environ.get("OPENAI_API_KEY", "").strip():
        return "openai"
    return None


def get_redirect_uri(request: Request) -> str:
    configured = os.environ.get("ASANA_REDIRECT_URI", "").strip()
    if configured:
        return configured
    # Automatically derive redirect URI for local dev or reverse proxies
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host", request.url.netloc)
    return f"{proto}://{host}/auth/asana/callback"


def is_secure_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    return proto == "https"


def read_session(request: Request) -> dict[str, Any] | None:
    raw = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw:
        return None
    try:
        return serializer().loads(raw, max_age=SESSION_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None


def write_session_cookie(response: JSONResponse | RedirectResponse, request: Request, data: dict[str, Any]) -> None:
    token = serializer().dumps(data)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_MAX_AGE,
        httponly=True,
        secure=is_secure_request(request),
        samesite="lax",
        path="/",
    )


async def refresh_asana_token(session: dict[str, Any]) -> dict[str, Any] | None:
    refresh_tok = session.get("refresh_token")
    if not refresh_tok or not asana_configured():
        return None
    payload = {
        "grant_type": "refresh_token",
        "client_id": os.environ["ASANA_CLIENT_ID"].strip(),
        "client_secret": os.environ["ASANA_CLIENT_SECRET"].strip(),
        "refresh_token": refresh_tok,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(ASANA_TOKEN_URL, data=payload)
    if resp.status_code != 200:
        return None
    body = resp.json()
    session["access_token"] = body["access_token"]
    if body.get("refresh_token"):
        session["refresh_token"] = body["refresh_token"]
    session["expires_at"] = int(time.time()) + int(body.get("expires_in", 3600))
    return session


async def asana_request(
    session: dict[str, Any],
    method: str,
    path: str,
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any], dict[str, Any]]:
    """
    Calls the Asana REST API using the signed-in user's personal OAuth token.
    Automatically refreshes the token once if expired.
    """
    refreshed = False
    if session.get("expires_at") and time.time() > session["expires_at"] - 60:
        new_session = await refresh_asana_token(session)
        if new_session:
            session = new_session
            refreshed = True

    url = f"{ASANA_API_BASE}{path}"
    headers = {
        "Authorization": f"Bearer {session['access_token']}",
        "Accept": "application/json",
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.request(method, url, headers=headers, params=params, json=json_body)
        if resp.status_code == 401 and not refreshed:
            new_session = await refresh_asana_token(session)
            if new_session:
                session = new_session
                headers["Authorization"] = f"Bearer {session['access_token']}"
                resp = await client.request(method, url, headers=headers, params=params, json=json_body)

    try:
        data = resp.json()
    except Exception:
        data = {"errors": [{"message": resp.text or f"HTTP {resp.status_code}"}]}
    return resp.status_code, data, session


def extract_rd_status(custom_fields: list[dict[str, Any]] | None) -> str:
    """
    Strictly READ-ONLY: inherits any R&D qualification custom field already set
    on the Asana ticket. Never invents or classifies R&D status.
    """
    for field in custom_fields or []:
        name = (field.get("name") or "").lower()
        if "r&d" in name or "rnd" in name or "research" in name or "tax" in name:
            val = (field.get("display_value") or "").strip()
            if val:
                return val
    return "Unset on Ticket"


# ---------------------------------------------------------------------------
# Health & Auth Routes
# ---------------------------------------------------------------------------

@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "asanaConfigured": asana_configured(),
        "llmProvider": llm_provider(),
    }


@app.get("/auth/asana/login")
async def asana_login(request: Request):
    if not asana_configured():
        return RedirectResponse(url="/?asana_error=not_configured", status_code=302)

    state = secrets.token_urlsafe(24)
    params = {
        "client_id": os.environ["ASANA_CLIENT_ID"].strip(),
        "redirect_uri": get_redirect_uri(request),
        "response_type": "code",
        "state": state,
    }
    oauth_scopes = os.environ.get("ASANA_OAUTH_SCOPES", DEFAULT_ASANA_OAUTH_SCOPES).strip()
    if oauth_scopes:
        params["scope"] = oauth_scopes
    resp = RedirectResponse(url=f"{ASANA_AUTH_URL}?{urlencode(params)}", status_code=302)
    signed_state = serializer().dumps({"state": state})
    resp.set_cookie(
        key=OAUTH_STATE_COOKIE,
        value=signed_state,
        max_age=600,
        httponly=True,
        secure=is_secure_request(request),
        samesite="lax",
        path="/",
    )
    return resp


@app.get("/auth/asana/callback")
async def asana_callback(request: Request, code: str | None = None, state: str | None = None, error: str | None = None):
    if error:
        return RedirectResponse(url=f"/?asana_error={error}", status_code=302)
    if not code or not state:
        return RedirectResponse(url="/?asana_error=missing_code", status_code=302)

    raw_state = request.cookies.get(OAUTH_STATE_COOKIE)
    if not raw_state:
        return RedirectResponse(url="/?asana_error=state_expired", status_code=302)
    try:
        expected = serializer().loads(raw_state, max_age=600).get("state")
    except (BadSignature, SignatureExpired):
        return RedirectResponse(url="/?asana_error=state_invalid", status_code=302)

    if not secrets.compare_digest(state, expected or ""):
        return RedirectResponse(url="/?asana_error=state_mismatch", status_code=302)

    token_payload = {
        "grant_type": "authorization_code",
        "client_id": os.environ["ASANA_CLIENT_ID"].strip(),
        "client_secret": os.environ["ASANA_CLIENT_SECRET"].strip(),
        "redirect_uri": get_redirect_uri(request),
        "code": code,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        token_resp = await client.post(ASANA_TOKEN_URL, data=token_payload)

    if token_resp.status_code != 200:
        return RedirectResponse(url="/?asana_error=token_exchange_failed", status_code=302)

    body = token_resp.json()
    user_data = body.get("data") or {}
    session_data = {
        "access_token": body["access_token"],
        "refresh_token": body.get("refresh_token"),
        "expires_at": int(time.time()) + int(body.get("expires_in", 3600)),
        "user": {
            "gid": user_data.get("gid"),
            "name": user_data.get("name") or "Asana User",
            "email": user_data.get("email") or "",
        },
    }

    resp = RedirectResponse(url="/?asana=connected", status_code=302)
    resp.delete_cookie(OAUTH_STATE_COOKIE, path="/")
    write_session_cookie(resp, request, session_data)
    return resp


@app.post("/auth/logout")
async def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return resp


@app.get("/api/me")
async def get_me(request: Request):
    session = read_session(request)
    if not session:
        return {
            "authenticated": False,
            "asanaConfigured": asana_configured(),
            "llmProvider": llm_provider(),
        }
    return {
        "authenticated": True,
        "user": session.get("user", {}),
        "asanaConfigured": asana_configured(),
        "llmProvider": llm_provider(),
    }


# ---------------------------------------------------------------------------
# Asana Tasks & Approval-Gated Posting
# ---------------------------------------------------------------------------

@app.get("/api/asana/tasks")
async def list_asana_tasks(request: Request):
    session = read_session(request)
    if not session:
        raise HTTPException(status_code=401, detail="Not connected to Asana.")

    status, me_data, session = await asana_request(
        session, "GET", "/users/me", params={"opt_fields": "gid,name,email,workspaces.gid,workspaces.name"}
    )
    if status != 200:
        raise HTTPException(status_code=status, detail="Could not read Asana user profile.")

    workspaces = (me_data.get("data") or {}).get("workspaces") or []
    tasks_out: list[dict[str, Any]] = []

    for ws in workspaces[:3]:  # Guardrail: keep request fast even for users in many workspaces
        ws_gid = ws.get("gid")
        ws_name = ws.get("name") or "Workspace"
        opt_field_sets = [
            "gid,name,notes,projects.name,custom_fields.name,custom_fields.display_value",
            "gid,name,notes,projects.name",
            "gid,name,notes",
        ]
        t_status, t_data = 0, {}
        for fields in opt_field_sets:
            t_status, t_data, session = await asana_request(
                session,
                "GET",
                "/tasks",
                params={
                    "assignee": "me",
                    "workspace": ws_gid,
                    "completed_since": "now",
                    "limit": 100,
                    "opt_fields": fields,
                },
            )
            if t_status == 200 or t_status != 403:
                break
        if t_status != 200:
            continue
        for t in t_data.get("data") or []:
            projects = t.get("projects") or []
            project_name = projects[0].get("name") if projects else ws_name
            tasks_out.append(
                {
                    "id": t["gid"],
                    "gid": t["gid"],
                    "name": t.get("name") or "Untitled task",
                    "project": project_name,
                    "rdStatus": extract_rd_status(t.get("custom_fields")),
                    "status": "In Progress",
                    "notes": (t.get("notes") or "")[:300],
                }
            )

    resp = JSONResponse(
        {
            "ok": True,
            "workspaces": [{"gid": w.get("gid"), "name": w.get("name")} for w in workspaces],
            "tasks": tasks_out,
        }
    )
    write_session_cookie(resp, request, session)
    return resp


@app.post("/api/asana/post-entries")
async def post_asana_entries(request: Request):
    session = read_session(request)
    if not session:
        raise HTTPException(status_code=401, detail="Not connected to Asana.")

    body = await request.json()

    # HARD GUARDRAIL (Rule 5): Never post to Asana before explicit engineer approval
    if body.get("approved") is not True:
        raise HTTPException(
            status_code=400,
            detail="Blocked by guardrail: explicit engineer approval (approved: true) is required before posting to Asana.",
        )

    entries = body.get("entries") or []
    if not entries:
        raise HTTPException(status_code=400, detail="No entries provided.")

    results: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []

    for entry in entries:
        task_gid = str(entry.get("taskId") or entry.get("taskGid") or "").strip()
        if not task_gid:
            errors.append({"hour": entry.get("hour"), "error": "Missing Asana task ID."})
            continue

        duration_hrs = float(entry.get("duration") or 1)
        duration_minutes = max(1, int(round(duration_hrs * 60)))
        entered_on = (entry.get("date") or "").strip()
        hour = (entry.get("hour") or "").strip()
        progress_note = (entry.get("progressNote") or "").strip()
        if not progress_note:
            errors.append({"taskId": task_gid, "error": "Missing progress note."})
            continue

        # 1. Try native Asana Time Tracking Entry (Advanced / Enterprise workspaces)
        time_payload: dict[str, Any] = {
            "data": {
                "duration_minutes": duration_minutes,
                "description": f"[{hour}] {progress_note}" if hour else progress_note,
            }
        }
        if entered_on:
            time_payload["data"]["entered_on"] = entered_on

        t_status, t_data, session = await asana_request(
            session, "POST", f"/tasks/{task_gid}/time_tracking_entries", json_body=time_payload
        )
        # If Asana rejects `description` (HTTP 400 or 402 Timesheets & Budgets add-on),
        # retry with core Advanced/Enterprise fields only (duration_minutes + entered_on)
        if t_status in (400, 402):
            minimal_payload: dict[str, Any] = {"data": {"duration_minutes": duration_minutes}}
            if entered_on:
                minimal_payload["data"]["entered_on"] = entered_on
            t_status, t_data, session = await asana_request(
                session, "POST", f"/tasks/{task_gid}/time_tracking_entries", json_body=minimal_payload
            )

        time_entry_error = None
        if t_status not in (200, 201):
            time_entry_error = ((t_data.get("errors") or [{}])[0]).get("message") or f"HTTP {t_status}"

        # 2. Always post concise progress comment so the narrative is visible on the task
        comment_text = f"Daily Time Drafter ({entered_on} {hour} — {duration_hrs:g}h):\n{progress_note}".strip()
        if t_status not in (200, 201):
            # Fallback for Free/Starter Asana plans or missing time_tracking write scope
            mode = "comment_fallback"
        else:
            mode = "time_entry_and_comment"

        c_status, c_data, session = await asana_request(
            session, "POST", f"/tasks/{task_gid}/stories", json_body={"data": {"text": comment_text}}
        )

        if mode == "time_entry_and_comment" or c_status in (200, 201):
            results.append(
                {
                    "taskId": task_gid,
                    "hour": hour,
                    "durationMinutes": duration_minutes,
                    "mode": mode,
                    "timeEntryStatus": t_status,
                    "timeEntryError": time_entry_error,
                }
            )
        else:
            err_msg = ((c_data.get("errors") or [{}])[0]).get("message") or f"HTTP {c_status}"
            errors.append({"taskId": task_gid, "hour": hour, "error": err_msg})

    resp = JSONResponse(
        {
            "ok": len(results) > 0 and len(errors) == 0,
            "postedCount": len(results),
            "results": results,
            "errors": errors,
        },
        status_code=200 if results else 502,
    )
    write_session_cookie(resp, request, session)
    return resp


# ---------------------------------------------------------------------------
# Optional Server-Side AI Drafting (No user API key needed)
# ---------------------------------------------------------------------------

DRAFT_SYSTEM_PROMPT = """You are Daily Time Drafter, an anti-surveillance time-entry assistant for engineers.
Follow ALL rules strictly:
1. Match each check-in to an Asana task from the provided task list using the check-in text FIRST.
2. Never guess a task when there is no check-in (mark status "unaccounted").
3. If a check-in is ambiguous or mentions multiple tasks, mark status "unsure" and explain why.
4. Never decide or modify R&D qualification — always preserve the ticket's existing rdStatus verbatim.
5. Never expose raw chat messages or evaluate/monitor people.
6. Return ONLY valid JSON with this shape:
{
  "summary": "short 1-2 sentence summary",
  "entries": [
    {
      "hour": "09:00",
      "duration": 1,
      "status": "matched" | "unsure" | "unaccounted",
      "taskId": "exact task id or null",
      "progressNote": "concise engineer-ready progress note",
      "uncertaintyNote": "string or null"
    }
  ]
}"""


@app.post("/api/draft")
async def draft_with_server_llm(request: Request):
    provider = llm_provider()
    if not provider:
        raise HTTPException(
            status_code=503,
            detail="No server LLM key configured. Use Rule-Based Demo mode or add GEMINI_API_KEY / OPENAI_API_KEY.",
        )

    body = await request.json()
    tasks = body.get("tasks") or []
    check_ins = body.get("checkIns") or []
    calendar = body.get("calendar") or []
    workday_hours = body.get("workdayHours") or ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"]

    user_prompt = json.dumps(
        {
            "workdayHours": workday_hours,
            "checkIns": check_ins,
            "calendarSupportingContext": calendar,
            "asanaTasks": [
                {"id": t.get("id"), "name": t.get("name"), "project": t.get("project"), "rdStatus": t.get("rdStatus")}
                for t in tasks
            ],
        },
        indent=2,
    )

    async with httpx.AsyncClient(timeout=30.0) as client:
        if provider == "gemini":
            key = os.environ["GEMINI_API_KEY"].strip()
            model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip()
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
            payload = {
                "system_instruction": {"parts": [{"text": DRAFT_SYSTEM_PROMPT}]},
                "contents": [{"parts": [{"text": user_prompt}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
            }
            resp = await client.post(url, json=payload)
            if resp.status_code != 200:
                raise HTTPException(status_code=502, detail=f"Gemini API error ({resp.status_code}).")
            text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
        else:
            key = os.environ["OPENAI_API_KEY"].strip()
            model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini").strip()
            url = "https://api.openai.com/v1/chat/completions"
            payload = {
                "model": model,
                "temperature": 0.1,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": DRAFT_SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
            }
            resp = await client.post(url, headers={"Authorization": f"Bearer {key}"}, json=payload)
            if resp.status_code != 200:
                raise HTTPException(status_code=502, detail=f"OpenAI API error ({resp.status_code}).")
            text = resp.json()["choices"][0]["message"]["content"]

    try:
        parsed = json.loads(text)
    except Exception:
        raise HTTPException(status_code=502, detail="LLM did not return valid JSON.")

    return {"ok": True, "provider": provider, "draft": parsed}


# ---------------------------------------------------------------------------
# Static Frontend Allowlist (Never exposes source code or secrets)
# ---------------------------------------------------------------------------

@app.get("/")
async def root():
    return FileResponse(BASE_DIR / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/{filename:path}")
async def serve_public_file(filename: str):
    if filename in PUBLIC_FILES:
        file_path = BASE_DIR / filename
        if file_path.is_file():
            headers = {"Cache-Control": "no-store"} if filename.endswith((".html", ".js", ".css")) else None
            return FileResponse(file_path, headers=headers)
    raise HTTPException(status_code=404, detail="Not found")
