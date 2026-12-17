# Daily Time Drafter

An interactive prototype for **anti-surveillance, auto-drafted Asana time & R&D updates** for engineering teams.

**Live Demo:** https://ameya-ykar.github.io/daily-time-drafter/

## Key Features
- **Wispr Flow–Style Floating Check-In Box:** Long-press `CapsLock` (or any custom hotkey) anywhere on the page to pop up a lightweight, text-only check-in bar that auto-selects the next unaccounted hour.
- **Gentle 30-Second Reminder:** Click **Demo Reminder** in the header to preview the translucent hourly nudge above the floating capsule.
- **9 Strict Guardrails:**
  - Matches hours to Asana tasks using check-in names first; uses calendar & Slack only as supporting context.
  - Flags hours with no check-in as **Unaccounted** without guessing.
  - Enforces an explicit **engineer approval gate** before anything posts to Asana.
  - Never exposes raw Slack/chat messages or assesses/monitors people.
  - Never decides R&D tax qualification—inherits the locked status already set on each Asana ticket.
  - Explicitly flags uncertainty when a check-in could match multiple tasks.
- **Automated 8-Check Verification Suite:** Run all 8 specification checks in one click and inspect the live Guardrail Audit Trail.
- **Optional Live LLM & Notion Sync:** Connect a Gemini or OpenAI API key in **Settings**, or run `python server.py` locally to push approved drafts live into a Notion database replicating Asana.

## Run Locally (with Notion Live Sync)
```bash
python server.py
```
Then open `http://127.0.0.1:8780` in your browser.
