/**
 * Daily Time Drafter — Single-Focus End-of-Day Asana Review Controller
 * Zero calendar/Slack scraping. Check-ins stay in localStorage until explicitly approved.
 */

(function () {
  const SAMPLE_TASKS = [
    { id: "sample-1", name: "API Rate Limiter Benchmark", project: "Platform", rdStatus: "R&D Qualified" },
    { id: "sample-2", name: "OAuth Token Refresh Fix", project: "Auth Core", rdStatus: "R&D Qualified" },
    { id: "sample-3", name: "Onboarding Runbook Update", project: "Engineering Ops", rdStatus: "Non-R&D" },
  ];

  const WORKDAY_HOURS = ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"];
  const STOP_WORDS = new Set([
    "the", "and", "for", "with", "from", "into", "that", "this", "have", "had",
    "on", "in", "to", "of", "at", "by", "up", "an", "as", "or", "is", "my", "we", "it",
    "am", "pm", "yesterday", "today", "worked", "working", "fixed", "updated", "sync", "hour", "task",
  ]);

  const state = {
    authenticated: false,
    asanaConfigured: false,
    llmProvider: null,
    previewMode: false,
    user: null,
    tasks: [],
    taskById: new Map(),
    taskByLabel: new Map(),
    taskLabelById: new Map(),
    taskIndex: [],
    loadingTasks: false,
    tasksError: null,
    date: todayIso(),
    rows: [], // { id, hour, duration, rawText, taskId, progressNote, status, uncertaintyNote, rdStatus }
    posted: [], // { hour, duration, taskId, taskName, progressNote, mode, postedAt }
    holdTimer: null,
  };

  function tokenize(text) {
    const out = new Set();
    const matches = (text || "").toLowerCase().match(/[a-z0-9]{2,}/g);
    if (!matches) return out;
    for (const w of matches) {
      if (!STOP_WORDS.has(w)) out.add(w);
    }
    return out;
  }

  function setTasks(tasks) {
    state.tasks = Array.isArray(tasks) ? tasks : [];
    state.taskById = new Map();
    state.taskByLabel = new Map();
    state.taskLabelById = new Map();

    const baseCounts = new Map();
    for (const t of state.tasks) {
      const doneTag = t.completed ? " [Done]" : "";
      const base = `${t.name || "Untitled task"} (${t.project || "Asana"})${doneTag}`;
      baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
    }

    state.taskIndex = state.tasks.map((t) => {
      const idStr = String(t.id ?? "");
      const doneTag = t.completed ? " [Done]" : "";
      const base = `${t.name || "Untitled task"} (${t.project || "Asana"})${doneTag}`;
      const label = (baseCounts.get(base) || 0) > 1 ? `${base} [${idStr.slice(-4)}]` : base;
      state.taskById.set(idStr, t);
      state.taskLabelById.set(idStr, label);
      state.taskByLabel.set(label.toLowerCase(), t);
      return {
        task: t,
        label,
        nameLower: (t.name || "").toLowerCase(),
        idLower: idStr.toLowerCase(),
        tokens: tokenize(`${t.name || ""} ${t.project || ""}`),
      };
    });

    const datalist = typeof document !== "undefined" ? $("asana-task-list") : null;
    if (datalist) {
      datalist.innerHTML = state.taskIndex
        .map((entry) => `<option value="${escapeHtml(entry.label)}"></option>`)
        .join("");
    }
  }

  const $ = (id) => document.getElementById(id);

  function isoOffsetDays(daysDelta) {
    const d = new Date();
    d.setDate(d.getDate() + daysDelta);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function todayIso() {
    return isoOffsetDays(0);
  }

  function to24Hour(hourNum, meridiem) {
    let h = Number(hourNum);
    if (Number.isNaN(h)) return null;
    if (meridiem) {
      const m = meridiem.toLowerCase();
      if (m === "pm" && h < 12) h += 12;
      if (m === "am" && h === 12) h = 0;
    } else if (h >= 1 && h <= 6) {
      h += 12;
    }
    return h;
  }

  function parseNaturalCheckIn(rawText, fallbackDate, fallbackHour, fallbackDuration) {
    const text = (rawText || "").trim();
    let targetDate = fallbackDate;
    let relativeDateUsed = null;

    if (/\byesterday\b/i.test(text)) {
      targetDate = isoOffsetDays(-1);
      relativeDateUsed = "yesterday";
    } else if (/\btoday\b/i.test(text)) {
      targetDate = isoOffsetDays(0);
      relativeDateUsed = "today";
    }

    let hour = fallbackHour;
    let duration = Number(fallbackDuration) || 1;
    let parsedRange = null;

    // Match ranges like: "from 2 to 3 PM", "1 to 2:30pm", "11am - 1pm", "14:00 to 15:30"
    const rangeRegex =
      /\b(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|–|—)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
    const m = text.match(rangeRegex);
    if (m) {
      const startRaw = Number(m[1]);
      const startMin = Number(m[2] || 0);
      let startMer = m[3] ? m[3].toLowerCase() : null;
      const endRaw = Number(m[4]);
      const endMin = Number(m[5] || 0);
      const endMer = m[6] ? m[6].toLowerCase() : null;

      // Inherit shared meridiem (e.g. "from 2 to 3 PM" -> both PM; "from 11 to 1 PM" -> 11 AM to 1 PM)
      if (!startMer && endMer) {
        if (endMer === "pm" && startRaw >= 8 && startRaw <= 11 && endRaw >= 1 && endRaw <= 6) {
          startMer = "am";
        } else {
          startMer = endMer;
        }
      }

      const startH = to24Hour(startRaw, startMer);
      const endH = to24Hour(endRaw, endMer || startMer);
      if (startH !== null && endH !== null) {
        const startTotal = startH * 60 + startMin;
        const endTotal = endH * 60 + endMin;
        if (endTotal > startTotal && endTotal - startTotal <= 12 * 60) {
          hour = `${String(startH).padStart(2, "0")}:${String(startMin).padStart(2, "0")}`;
          duration = Number(((endTotal - startTotal) / 60).toFixed(2));
          parsedRange = `${hour} (${duration}h)`;
        }
      }
    } else {
      // Match standalone durations like: "for 1 hr", "for 1.5 hours", "for 30 mins", "spent 2h"
      const durRegex = /\b(?:for|spent)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i;
      const dm = text.match(durRegex);
      if (dm) {
        const val = Number(dm[1]);
        const unit = dm[2].toLowerCase();
        if (!Number.isNaN(val) && val > 0) {
          const hrs = unit.startsWith("m") ? val / 60 : val;
          if (hrs >= 0.25 && hrs <= 12) {
            duration = Number(hrs.toFixed(2));
            parsedRange = `${duration}h`;
          }
        }
      }
    }

    return { date: targetDate, relativeDateUsed, hour, duration, parsedRange };
  }

  function escapeRegex(str) {
    return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Strips routing/time preamble (e.g. "I worked on Task 1 for 1 hr.") so the posted
   * Asana progress note contains only the concrete work accomplished (e.g. "Fixed 4 bugs").
   */
  function cleanProgressNote(rawText, matchedTask) {
    const original = (rawText || "").trim();
    if (!original) return "";

    let s = original;

    // 1. If there are multiple sentences/clauses separated by ". " / " — " / " - " / ": " / "; ",
    // check if the leading clause is purely routing ("I worked on Task 1 for 1 hr")
    const taskName = matchedTask && matchedTask.name ? matchedTask.name.trim() : "";
    const timeRangePattern =
      "(?:from\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?\\s*(?:to|-|–|—)\\s*\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?";
    const durPattern = "(?:for|spent)\\s+\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?|h|minutes?|mins?|m)\\.?";
    const datePattern = "(?:today|yesterday)";

    // Split leading routing sentence/clause when followed by actual work details
    const leadSepMatch = s.match(/^([^.!\n;—–:]+?)(?:\.\s+|\s*[—–:]\s+|\s+-\s+|;\s+)([\s\S]+)$/);
    if (leadSepMatch) {
      let lead = leadSepMatch[1].trim();
      const rest = leadSepMatch[2].trim();
      if (rest) {
        // Test if `lead` is just routing/time/task-name boilerplate
        let residual = lead;
        if (taskName) {
          residual = residual.replace(new RegExp(escapeRegex(taskName), "ig"), " ");
        }
        residual = residual
          .replace(new RegExp(timeRangePattern, "ig"), " ")
          .replace(new RegExp(durPattern, "ig"), " ")
          .replace(new RegExp(`\\b${datePattern}\\b`, "ig"), " ")
          .replace(/\b(?:i|we|was|were|have|had|worked|working|spent|logged|log|on|the|a|an|my|this|that|task|ticket|for|in|at|to|from)\b/gi, " ")
          .replace(/[^a-z0-9]/gi, "");
        if (residual.length === 0) {
          s = rest;
        }
      }
    }

    // 2. Also strip leading inline routing prefix when there is no punctuation separator
    // e.g. "Task 1 — fixed 4 bugs" or "I worked on Task 1 for 1 hr fixed 4 bugs"
    if (s === original && taskName) {
      const taskPrefixRe = new RegExp(
        `^(?:(?:i|we)\\s+)?(?:(?:worked|working|spent\\s+\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?|h|minutes?|mins?|m))\\s+)?(?:on\\s+)?${escapeRegex(
          taskName
        )}(?:\\s+(?:${timeRangePattern}|${durPattern}|${datePattern}))*\\s*(?:[.,;:\\-–—]+\\s*)?`,
        "i"
      );
      const stripped = s.replace(taskPrefixRe, "").trim();
      if (stripped.length >= 3) {
        s = stripped;
      }
    }

    // 3. Strip trailing standalone duration/date/range tags (e.g. "Fixed 4 bugs for 1 hr yesterday")
    const withoutTrailing = s
      .replace(new RegExp(`\\s*(?:,\\s*)?(?:${timeRangePattern}|${durPattern}|\\b${datePattern}\\b)\\s*\\.?$`, "i"), "")
      .trim();
    if (withoutTrailing.length >= 3) {
      s = withoutTrailing;
    }

    // Capitalize first letter if lowercase after stripping prefix
    if (s && /^[a-z]/.test(s)) {
      s = s.charAt(0).toUpperCase() + s.slice(1);
    }

    return s || original;
  }

  function storageKey(dateStr) {
    return `dtd_eod_rows_${dateStr}`;
  }

  function postedStorageKey(dateStr) {
    return `dtd_eod_posted_${dateStr}`;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showBanner(text, kind = "neutral") {
    const el = $("status-banner");
    if (!text) {
      el.classList.add("hidden");
      return;
    }
    el.textContent = text;
    el.className = `banner ${kind}`;
  }

  function saveRows() {
    try {
      localStorage.setItem(storageKey(state.date), JSON.stringify(state.rows));
      localStorage.setItem(postedStorageKey(state.date), JSON.stringify(state.posted));
    } catch {
      // Ignore storage quota errors
    }
  }

  function loadRows() {
    try {
      const raw = localStorage.getItem(storageKey(state.date));
      state.rows = raw ? JSON.parse(raw) : [];
      const rawPosted = localStorage.getItem(postedStorageKey(state.date));
      state.posted = rawPosted ? JSON.parse(rawPosted) : [];
    } catch {
      state.rows = [];
      state.posted = [];
    }
  }

  // ---- Dynamic Local Task Matching (Zero Hardcoded IDs, Pre-Indexed) ----
  function matchTask(text) {
    const lower = (text || "").toLowerCase().trim();
    if (!lower) {
      return { status: "unaccounted", task: null, uncertaintyNote: "No check-in entered." };
    }

    // 1. Exact task name or full Task ID match first (check ALL tasks so "Task 1 or Task 2" flags ambiguity!)
    const exactMatches = [];
    for (const entry of state.taskIndex) {
      if ((entry.nameLower && lower.includes(entry.nameLower)) || (entry.idLower.length >= 4 && lower.includes(entry.idLower))) {
        exactMatches.push(entry.task);
      }
    }
    if (exactMatches.length === 1) {
      return { status: "matched", task: exactMatches[0], uncertaintyNote: null };
    }
    if (exactMatches.length > 1) {
      const names = exactMatches.map((t) => t.name).join(" / ");
      return {
        status: "unsure",
        task: null,
        uncertaintyNote: `Check-in mentions multiple tasks (${names}). Please select one.`,
      };
    }

    // 2. Token-overlap matching across pre-tokenized task names & projects
    const tokens = tokenize(lower);
    if (tokens.size > 0) {
      const scored = [];
      for (const entry of state.taskIndex) {
        let score = 0;
        for (const tok of tokens) {
          if (entry.tokens.has(tok)) score += 1;
        }
        if (score > 0) scored.push({ task: entry.task, score });
      }
      scored.sort((a, b) => b.score - a.score);

      if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
        return { status: "matched", task: scored[0].task, uncertaintyNote: null };
      }
      if (scored.length > 1 && scored[0].score === scored[1].score) {
        const tiedNames = scored
          .filter((s) => s.score === scored[0].score)
          .map((s) => s.task.name)
          .join(" / ");
        return {
          status: "unsure",
          task: null,
          uncertaintyNote: `Could match multiple tasks (${tiedNames}). Please select one.`,
        };
      }
    }

    return {
      status: "unsure",
      task: null,
      uncertaintyNote: "Could not confidently match a single Asana task. Please pick one.",
    };
  }

  function addCheckIn(hour, duration, text) {
    const clean = text.trim();
    if (!clean) return;

    const parsed = parseNaturalCheckIn(clean, state.date, hour, duration);
    if (parsed.date !== state.date) {
      state.date = parsed.date;
      if ($("eod-date")) $("eod-date").value = state.date;
      loadRows();
    }

    const match = matchTask(clean);
    const cleanedNote = cleanProgressNote(clean, match.task);
    const sameHourCount = state.rows.filter((r) => r.hour === parsed.hour).length;
    const row = {
      id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      hour: parsed.hour,
      duration: parsed.duration,
      rawText: clean,
      taskId: match.task ? match.task.id : "",
      progressNote: cleanedNote,
      status: match.status,
      uncertaintyNote: match.uncertaintyNote,
      rdStatus: match.task ? match.task.rdStatus : "Unset on Ticket",
    };

    // Never silently overwrite an existing entry in the same hour slot (supports multiple tasks per hour)
    state.rows.push(row);
    state.rows.sort((a, b) => a.hour.localeCompare(b.hour));

    saveRows();
    if (parsed.relativeDateUsed || parsed.parsedRange || sameHourCount > 0) {
      const dateNote = parsed.relativeDateUsed ? ` for ${parsed.relativeDateUsed} (${state.date})` : "";
      const timeNote = parsed.parsedRange ? ` at ${parsed.parsedRange}` : ` at ${parsed.hour}`;
      const multiNote = sameHourCount > 0 ? " (added alongside existing entry in this slot)" : "";
      showBanner(`Logged check-in${timeNote}${dateNote}${multiNote}.`, "ok");
    }
    advanceNextHourSelect();
    render();
  }

  function advanceNextHourSelect() {
    const used = new Set(state.rows.map((r) => r.hour));
    const next = WORKDAY_HOURS.find((h) => !used.has(h));
    if (next && $("checkin-hour")) {
      $("checkin-hour").value = next;
    }
  }

  // ---- Render UI ----
  function render() {
    const active = state.authenticated || state.previewMode;
    $("connect-view").classList.toggle("hidden", active);
    $("eod-workspace").classList.toggle("hidden", !active);
    $("floating-dock").classList.toggle("hidden", !active);

    if ($("capsule-btn-label")) {
      $("capsule-btn-label").textContent = "Quick Check-In";
    }

    const connectBtn = $("btn-asana-connect");
    if (state.authenticated && state.user) {
      const first = (state.user.name || "Asana").split(" ")[0];
      connectBtn.textContent = `Asana: ${first} (Disconnect)`;
      connectBtn.className = "btn btn-secondary";
    } else {
      connectBtn.textContent = "Connect Asana";
      connectBtn.className = "btn btn-primary";
    }

    if (!active) return;

    $("tasks-loaded-sub").textContent = state.loadingTasks
      ? "Loading your assigned Asana tasks…"
      : state.tasksError
      ? state.tasksError
      : state.authenticated
      ? `Loaded ${state.tasks.length} Asana task(s) (open + completed in last 48h). Nothing posts until you click Approve.`
      : `Preview Mode (${state.tasks.length} sample tasks). Connect Asana above to post live.`;

    $("btn-ai-draft").classList.toggle("hidden", !state.llmProvider);

    const tbody = $("eod-rows");
    if (state.loadingTasks && state.rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6">
            <div class="empty-state" role="status" aria-live="polite">
              <div>Loading your incomplete Asana tasks…</div>
            </div>
          </td>
        </tr>`;
    } else if (state.rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6">
            <div class="empty-state">
              <div>
                No check-ins logged for <strong>${escapeHtml(state.date)}</strong> yet.
                Click below or hold <span class="kbd">CapsLock</span> to add one.
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:center;">
                <button type="button" class="btn btn-secondary" id="btn-empty-checkin">+ Log First Check-In</button>
                ${
                  state.tasksError
                    ? `<button type="button" class="btn btn-secondary" id="btn-retry-tasks">Retry Loading Tasks</button>`
                    : ""
                }
              </div>
            </div>
          </td>
        </tr>`;
      const emptyBtn = $("btn-empty-checkin");
      if (emptyBtn) emptyBtn.addEventListener("click", openCapsule);
      const retryBtn = $("btn-retry-tasks");
      if (retryBtn) retryBtn.addEventListener("click", loadSessionAndTasks);
    } else {
      tbody.innerHTML = state.rows
        .map((row, idx) => {
          const needsAttention = !row.taskId || !row.progressNote.trim() || row.status !== "matched";
          const selectedId = String(row.taskId || "");
          const selectedLabel = selectedId ? state.taskLabelById.get(selectedId) || "" : "";

          const statusBadge =
            row.status === "matched" && row.taskId
              ? `<span class="badge badge-ok">Ready</span>`
              : row.status === "unaccounted"
              ? `<span class="badge badge-warn">Unaccounted</span>`
              : `<span class="badge badge-warn">Needs match</span>`;

          const rdBadge =
            row.rdStatus && row.rdStatus !== "Unset on Ticket"
              ? `<div style="margin-top:4px;"><span class="badge badge-neutral">${escapeHtml(row.rdStatus)}</span></div>`
              : "";

          return `
            <tr class="${needsAttention ? "row-attention" : ""}">
              <td>
                <input type="time" value="${escapeHtml(row.hour)}" data-idx="${idx}" data-field="hour" aria-label="Start time for entry ${idx + 1}" style="width:94px;" />
              </td>
              <td>
                <input type="number" min="0.25" max="12" step="0.25" value="${Number(row.duration) || 1}" data-idx="${idx}" data-field="duration" aria-label="Duration in hours for ${escapeHtml(row.hour)}" style="width:68px;" />
              </td>
              <td>
                <input type="search" list="asana-task-list" value="${escapeHtml(selectedLabel)}" data-idx="${idx}" data-field="taskSearch" placeholder="Search Asana tasks…" autocomplete="off" aria-label="Search Asana task for ${escapeHtml(row.hour)}" />
                ${row.uncertaintyNote ? `<div class="hint">${escapeHtml(row.uncertaintyNote)}</div>` : ""}
              </td>
              <td>
                <input type="text" value="${escapeHtml(row.progressNote)}" data-idx="${idx}" data-field="progressNote" aria-label="Progress update for ${escapeHtml(row.hour)}" placeholder="Short progress update..." />
              </td>
              <td>
                ${statusBadge}
                ${rdBadge}
              </td>
              <td>
                <button type="button" class="btn btn-ghost" data-delete-idx="${idx}" title="Remove row" aria-label="Remove check-in for ${escapeHtml(row.hour)}">✕</button>
              </td>
            </tr>`;
        })
        .join("");
    }

    updateFooterState();
    renderPostedLog();
  }

  function renderPostedLog() {
    const sec = $("posted-section");
    if (!sec) return;
    if (!state.posted || state.posted.length === 0) {
      sec.classList.add("hidden");
      return;
    }
    sec.classList.remove("hidden");
    const total = state.posted.reduce((s, p) => s + (Number(p.duration) || 0), 0);
    if ($("posted-date-label")) $("posted-date-label").textContent = state.date;
    if ($("posted-total-badge")) $("posted-total-badge").textContent = `${Number(total.toFixed(2))}h posted`;
    $("posted-list").innerHTML = state.posted
      .map((p) => {
        const modeLabel =
          p.mode === "comment_fallback"
            ? "Task comment"
            : p.mode === "time_entry_only"
            ? "Time entry only"
            : "Time entry + comment";
        const asanaUrl = `https://app.asana.com/0/0/${encodeURIComponent(p.taskId)}`;
        return `
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; padding:10px 12px; border:1px solid #abefc6; background:#f6fef9; border-radius:9px;">
            <div>
              <div style="font-size:13px; font-weight:600;">
                ${escapeHtml(p.hour)} · ${Number(p.duration)}h ·
                <a href="${asanaUrl}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8; text-decoration:none;">
                  ${escapeHtml(p.taskName || p.taskId)} ↗
                </a>
              </div>
              <div style="font-size:12.5px; color:#344054; margin-top:2px;">${escapeHtml(p.progressNote)}</div>
            </div>
            <span class="badge badge-ok">${escapeHtml(modeLabel)}</span>
          </div>`;
      })
      .join("");
  }

  function updateFooterState() {
    const totalHours = state.rows.reduce((sum, r) => sum + (Number(r.duration) || 0), 0);
    const unresolved = state.rows.filter(
      (r) => !r.taskId || !r.progressNote.trim() || r.status !== "matched"
    ).length;

    if (state.rows.length === 0) {
      $("eod-summary").textContent = "0 check-ins logged.";
      $("btn-approve-post").disabled = true;
    } else if (unresolved > 0) {
      $("eod-summary").innerHTML = `<strong>${Number(totalHours.toFixed(2))}h</strong> across ${state.rows.length} entry(s) · <span style="color:#b54708;">${unresolved} need a task match or note before approval</span>`;
      $("btn-approve-post").disabled = true;
    } else {
      $("eod-summary").innerHTML = `<strong>${Number(totalHours.toFixed(2))}h</strong> across ${state.rows.length} entry(s) · Ready for approval.`;
      $("btn-approve-post").disabled = false;
    }
  }

  function resolveTaskFromInput(rawValue, allowSubstringFallback) {
    const clean = (rawValue || "").trim().toLowerCase();
    if (!clean) return null;
    const exact = state.taskByLabel.get(clean);
    if (exact) return exact;
    if (!allowSubstringFallback) return null;
    const matches = state.taskIndex.filter(
      (entry) => entry.label.toLowerCase().includes(clean) || entry.nameLower.includes(clean)
    );
    return matches.length === 1 ? matches[0].task : null;
  }

  function handleRowFieldEvent(e) {
    const el = e.target.closest("[data-idx][data-field]");
    if (!el) return;
    const idx = Number(el.dataset.idx);
    const field = el.dataset.field;
    const row = state.rows[idx];
    if (!row) return;

    if (field === "taskSearch") {
      const task = resolveTaskFromInput(el.value, e.type === "change");
      if (task) {
        row.taskId = task.id;
        row.rdStatus = task.rdStatus;
        row.status = "matched";
        row.uncertaintyNote = null;
        saveRows();
        render();
      } else if (e.type === "change" || !el.value.trim()) {
        row.taskId = "";
        row.rdStatus = "Unset on Ticket";
        row.status = "unsure";
        row.uncertaintyNote = el.value.trim()
          ? "No single task matched. Pick one from the dropdown."
          : "Please select an Asana task.";
        saveRows();
        if (e.type === "change") render();
        else updateFooterState();
      }
    } else if (field === "hour" && e.type === "change") {
      if (/^\d{2}:\d{2}$/.test(el.value)) {
        row.hour = el.value;
        state.rows.sort((a, b) => a.hour.localeCompare(b.hour));
        saveRows();
        render();
      }
    } else if (field === "duration" && e.type === "input") {
      row.duration = Math.max(0.25, Number(el.value) || 1);
      saveRows();
      updateFooterState();
    } else if (field === "progressNote" && e.type === "input") {
      row.progressNote = el.value;
      saveRows();
      updateFooterState();
    }
  }

  function handleRowClickEvent(e) {
    const btn = e.target.closest("[data-delete-idx]");
    if (!btn) return;
    state.rows.splice(Number(btn.dataset.deleteIdx), 1);
    saveRows();
    render();
  }

  // ---- Server Actions ----
  async function loadSessionAndTasks() {
    try {
      const meRes = await fetch("/api/me");
      if (!meRes.ok) return;
      const me = await meRes.json();
      state.asanaConfigured = Boolean(me.asanaConfigured);
      state.authenticated = Boolean(me.authenticated);
      state.llmProvider = me.llmProvider || null;
      state.user = me.user || null;

      if (state.authenticated) {
        state.loadingTasks = true;
        state.tasksError = null;
        render();
        const taskRes = await fetch("/api/asana/tasks");
        state.loadingTasks = false;
        if (taskRes.ok) {
          const taskData = await taskRes.json();
          setTasks(taskData.tasks);
          if (state.tasks.length === 0) {
            showBanner(
              "Connected to Asana, but you have no incomplete tasks assigned to you yet.",
              "warn"
            );
          }
        } else {
          state.tasksError = `Could not load Asana tasks (HTTP ${taskRes.status}).`;
          showBanner(`${state.tasksError} Try refreshing or reconnecting Asana.`, "err");
        }
      }
    } catch {
      state.loadingTasks = false;
      // Static file mode
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("asana") === "connected" && state.authenticated) {
      showBanner(`Connected to Asana as ${state.user?.name || "your account"}.`, "ok");
    } else if (params.get("asana_error")) {
      showBanner(`Asana connection error: ${params.get("asana_error")}`, "err");
    }

    render();
  }

  async function handleConnectClick() {
    if (state.authenticated) {
      await fetch("/auth/logout", { method: "POST" });
      state.authenticated = false;
      state.previewMode = false;
      state.user = null;
      setTasks([]);
      state.rows = [];
      state.posted = [];
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith("dtd_eod_")) {
            localStorage.removeItem(k);
          }
        }
      } catch {
        // Ignore storage errors
      }
      showBanner("Disconnected from Asana and cleared local session drafts.", "neutral");
      render();
      return;
    }
    if (!state.asanaConfigured) {
      showBanner("Asana OAuth is not configured on this server yet.", "warn");
      return;
    }
    window.location.href = "/auth/asana/login";
  }

  async function handleAiDraft() {
    if (state.rows.length === 0) {
      showBanner("Add at least one check-in first before running AI Auto-Draft.", "warn");
      return;
    }
    const btn = $("btn-ai-draft");
    btn.disabled = true;
    btn.textContent = "Drafting…";
    try {
      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tasks: state.tasks,
          checkIns: state.rows.map((r) => ({ hour: r.hour, duration: r.duration, text: r.rawText || r.progressNote })),
          workdayHours: state.rows.map((r) => r.hour),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showBanner(data.detail || "AI drafting failed.", "err");
        return;
      }

      const aiEntries = data.draft?.entries || [];
      for (const ai of aiEntries) {
        const row = state.rows.find((r) => r.hour === ai.hour);
        if (!row) continue;
        const matchedTask = state.taskById.get(String(ai.taskId));
        row.taskId = matchedTask ? matchedTask.id : "";
        row.rdStatus = matchedTask ? matchedTask.rdStatus : "Unset on Ticket";
        row.status = matchedTask && ai.status === "matched" ? "matched" : ai.status || "unsure";
        if (ai.progressNote) row.progressNote = ai.progressNote;
        row.uncertaintyNote = ai.uncertaintyNote || (matchedTask ? null : "Please confirm task match.");
      }
      saveRows();
      showBanner(data.draft?.summary || "Draft updated. Please review before approving.", "ok");
      render();
    } catch (err) {
      showBanner(`AI draft error: ${err.message}`, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Auto-Draft with AI";
    }
  }

  async function handleApproveAndPost() {
    if (!state.authenticated) {
      showBanner("You are in Preview Mode. Click Connect Asana to post these entries live.", "warn");
      return;
    }
    const btn = $("btn-approve-post");
    btn.disabled = true;
    btn.textContent = "Posting to Asana…";

    try {
      const postComments = $("chk-post-comments") ? $("chk-post-comments").checked : true;
      const res = await fetch("/api/asana/post-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approved: true,
          postComments,
          entries: state.rows.map((r) => ({
            date: state.date,
            hour: r.hour,
            duration: r.duration,
            taskId: r.taskId,
            progressNote: r.progressNote,
          })),
        }),
      });
      const data = await res.json();
      if (res.ok && data.postedCount > 0) {
        const fallbackCount = (data.results || []).filter((r) => r.mode === "comment_fallback").length;
        const timeOnlyCount = (data.results || []).filter((r) => r.mode === "time_entry_only").length;
        const modeNote =
          fallbackCount > 0
            ? ` (${fallbackCount} posted as task comment on Free/Starter plan)`
            : timeOnlyCount === data.postedCount
            ? " (native time entry only)"
            : " (native time entry + consolidated comment)";
        const postedAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

        // Remove ONLY the rows that actually succeeded; keep any failed rows so user can retry them
        const remainingRows = state.rows.slice();
        for (const r of data.results || []) {
          const matchIdx = remainingRows.findIndex(
            (row) => String(row.taskId) === String(r.taskId) && row.hour === r.hour
          );
          const orig = matchIdx >= 0 ? remainingRows.splice(matchIdx, 1)[0] : {};
          const taskObj = state.taskById.get(String(r.taskId));
          state.posted.push({
            hour: r.hour || orig.hour || "",
            duration: orig.duration || (r.durationMinutes ? r.durationMinutes / 60 : 1),
            taskId: r.taskId,
            taskName: taskObj ? taskObj.name : r.taskId,
            progressNote: orig.progressNote || "",
            mode: r.mode,
            postedAt,
          });
        }
        state.rows = remainingRows;
        saveRows();

        const errorCount = Array.isArray(data.errors) ? data.errors.length : 0;
        if (errorCount > 0) {
          showBanner(
            `Posted ${data.postedCount} entry(s)${modeNote}, but ${errorCount} failed and were kept in your draft to retry: ${data.errors[0]?.error || "Unknown error"}`,
            "warn"
          );
        } else {
          showBanner(`Approved & posted ${data.postedCount} entry(s) to Asana${modeNote} ✓`, "ok");
        }
        render();
      } else {
        showBanner(
          `Could not post to Asana: ${data.detail || (data.errors && data.errors[0]?.error) || "Unknown error"}`,
          "err"
        );
      }
    } catch (err) {
      showBanner(`Post error: ${err.message}`, "err");
    } finally {
      btn.textContent = "Approve & Post to Asana";
      updateFooterState();
    }
  }

  // ---- CapsLock Quick Check-in Shortcut & Bottom-Right Floating Capsule ----
  function openCapsule() {
    if (!state.authenticated && !state.previewMode) return;
    if ($("capsule-modal-title")) {
      $("capsule-modal-title").textContent = "Quick Check-In";
    }
    $("floating-dock").classList.add("hidden");
    $("capsule-modal").classList.remove("hidden");
    $("capsule-input").focus();
  }

  function closeCapsule() {
    $("capsule-modal").classList.add("hidden");
    $("capsule-input").value = "";
    if (state.authenticated || state.previewMode) {
      $("floating-dock").classList.remove("hidden");
    }
  }

  function initEvents() {
    $("btn-asana-connect").addEventListener("click", handleConnectClick);
    $("btn-hero-connect").addEventListener("click", handleConnectClick);
    $("btn-preview-sample").addEventListener("click", () => {
      state.previewMode = true;
      setTasks(SAMPLE_TASKS.slice());
      render();
    });

    const tbody = $("eod-rows");
    if (tbody) {
      tbody.addEventListener("input", handleRowFieldEvent);
      tbody.addEventListener("change", handleRowFieldEvent);
      tbody.addEventListener("click", handleRowClickEvent);
    }

    $("eod-date").value = state.date;
    $("eod-date").addEventListener("change", (e) => {
      state.date = e.target.value || todayIso();
      loadRows();
      advanceNextHourSelect();
      render();
    });

    $("checkin-hour").addEventListener("change", () => {
      if ($("capsule-modal-title")) {
        $("capsule-modal-title").textContent = "Quick Check-In";
      }
      if ($("capsule-btn-label")) {
        $("capsule-btn-label").textContent = "Quick Check-In";
      }
    });

    $("btn-ai-draft").addEventListener("click", handleAiDraft);
    $("btn-approve-post").addEventListener("click", handleApproveAndPost);
    $("btn-clear-day").addEventListener("click", () => {
      state.rows = [];
      saveRows();
      render();
    });

    $("btn-floating-capsule").addEventListener("click", openCapsule);
    $("btn-close-capsule").addEventListener("click", closeCapsule);
    $("capsule-form").addEventListener("submit", (e) => {
      e.preventDefault();
      addCheckIn($("checkin-hour").value, $("checkin-duration").value, $("capsule-input").value);
      closeCapsule();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeCapsule();
      if (e.key === "CapsLock" && !e.repeat && !state.holdTimer) {
        state.holdTimer = setTimeout(() => {
          state.holdTimer = null;
          openCapsule();
        }, 350);
      }
    });

    document.addEventListener("keyup", (e) => {
      if (e.key === "CapsLock" && state.holdTimer) {
        clearTimeout(state.holdTimer);
        state.holdTimer = null;
      }
    });
  }

  window.__EOD_HELPERS__ = {
    parseNaturalCheckIn,
    cleanProgressNote,
    matchTask,
    setTasks,
  };

  if (typeof document !== "undefined" && $("btn-asana-connect")) {
    loadRows();
    initEvents();
    advanceNextHourSelect();
    loadSessionAndTasks();
  }
})();
