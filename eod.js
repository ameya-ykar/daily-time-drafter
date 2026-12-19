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

  const state = {
    authenticated: false,
    asanaConfigured: false,
    llmProvider: null,
    previewMode: false,
    user: null,
    tasks: [],
    date: todayIso(),
    rows: [], // { id, hour, duration, rawText, taskId, progressNote, status, uncertaintyNote, rdStatus }
    holdTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function storageKey(dateStr) {
    return `dtd_eod_rows_${dateStr}`;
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
    } catch {
      // Ignore storage quota errors
    }
  }

  function loadRows() {
    try {
      const raw = localStorage.getItem(storageKey(state.date));
      state.rows = raw ? JSON.parse(raw) : [];
    } catch {
      state.rows = [];
    }
  }

  // ---- Dynamic Local Task Matching (Zero Hardcoded IDs) ----
  function matchTask(text) {
    const lower = (text || "").toLowerCase().trim();
    if (!lower) {
      return { status: "unaccounted", task: null, uncertaintyNote: "No check-in entered." };
    }

    // 1. Exact task name or ID match first
    for (const t of state.tasks) {
      if (lower.includes((t.name || "").toLowerCase()) || lower.includes(String(t.id).toLowerCase())) {
        return { status: "matched", task: t, uncertaintyNote: null };
      }
    }

    // 2. Token-overlap matching across task names & projects
    const stopWords = new Set([
      "the", "and", "for", "with", "from", "into", "that", "this",
      "worked", "working", "fixed", "updated", "sync", "hour", "today",
    ]);
    const tokens = new Set((lower.match(/[a-z0-9]{2,}/g) || []).filter((w) => !stopWords.has(w)));
    if (tokens.size > 0) {
      const scored = state.tasks
        .map((t) => {
          const hay = `${t.name || ""} ${t.project || ""}`.toLowerCase();
          const tTokens = new Set((hay.match(/[a-z0-9]{2,}/g) || []).filter((w) => !stopWords.has(w)));
          let score = 0;
          for (const tok of tokens) {
            if (tTokens.has(tok)) score += 1;
          }
          return { task: t, score };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score);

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
    const match = matchTask(clean);
    const existingIdx = state.rows.findIndex((r) => r.hour === hour);
    const row = {
      id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      hour,
      duration: Number(duration) || 1,
      rawText: clean,
      taskId: match.task ? match.task.id : "",
      progressNote: clean,
      status: match.status,
      uncertaintyNote: match.uncertaintyNote,
      rdStatus: match.task ? match.task.rdStatus : "Unset on Ticket",
    };

    if (existingIdx >= 0) {
      state.rows[existingIdx] = row;
    } else {
      state.rows.push(row);
      state.rows.sort((a, b) => a.hour.localeCompare(b.hour));
    }

    saveRows();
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

    const nextHour = $("checkin-hour") ? $("checkin-hour").value : "09:00";
    if ($("capsule-btn-label")) {
      $("capsule-btn-label").textContent = `Check-In (${nextHour})`;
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

    $("tasks-loaded-sub").textContent = state.authenticated
      ? `Loaded ${state.tasks.length} incomplete Asana task(s). Nothing posts until you click Approve.`
      : `Preview Mode (${state.tasks.length} sample tasks). Connect Asana above to post live.`;

    $("btn-ai-draft").classList.toggle("hidden", !state.llmProvider);

    const tbody = $("eod-rows");
    if (state.rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center; padding:32px; color:#667085;">
            No check-ins logged for <strong>${escapeHtml(state.date)}</strong> yet. Click the capsule in the bottom-right or hold <span class="kbd">CapsLock</span> to add one.
          </td>
        </tr>`;
    } else {
      tbody.innerHTML = state.rows
        .map((row, idx) => {
          const needsAttention = !row.taskId || !row.progressNote.trim() || row.status !== "matched";
          const taskOptions = [
            `<option value="">— Select Asana task —</option>`,
            ...state.tasks.map(
              (t) =>
                `<option value="${escapeHtml(t.id)}" ${t.id === row.taskId ? "selected" : ""}>${escapeHtml(
                  t.name
                )} (${escapeHtml(t.project)})</option>`
            ),
          ].join("");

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
              <td><strong>${escapeHtml(row.hour)}</strong></td>
              <td>
                <input type="number" min="0.25" max="12" step="0.25" value="${row.duration}" data-idx="${idx}" data-field="duration" style="width:68px;" />
              </td>
              <td>
                <select data-idx="${idx}" data-field="taskId">${taskOptions}</select>
                ${row.uncertaintyNote ? `<div class="hint">${escapeHtml(row.uncertaintyNote)}</div>` : ""}
              </td>
              <td>
                <input type="text" value="${escapeHtml(row.progressNote)}" data-idx="${idx}" data-field="progressNote" placeholder="Short progress update..." />
              </td>
              <td>
                ${statusBadge}
                ${rdBadge}
              </td>
              <td>
                <button type="button" class="btn btn-ghost" data-delete-idx="${idx}" title="Remove row">✕</button>
              </td>
            </tr>`;
        })
        .join("");

      bindRowListeners();
    }

    updateFooterState();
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

  function bindRowListeners() {
    document.querySelectorAll("[data-idx][data-field]").forEach((el) => {
      const idx = Number(el.dataset.idx);
      const field = el.dataset.field;
      const ev = el.tagName === "SELECT" ? "change" : "input";

      el.addEventListener(ev, () => {
        const row = state.rows[idx];
        if (!row) return;

        if (field === "taskId") {
          const task = state.tasks.find((t) => String(t.id) === el.value);
          row.taskId = task ? task.id : "";
          row.rdStatus = task ? task.rdStatus : "Unset on Ticket";
          row.status = task ? "matched" : "unsure";
          row.uncertaintyNote = task ? null : "Please select an Asana task.";
          saveRows();
          render();
        } else if (field === "duration") {
          row.duration = Math.max(0.25, Number(el.value) || 1);
          saveRows();
          updateFooterState();
        } else if (field === "progressNote") {
          row.progressNote = el.value;
          saveRows();
          updateFooterState();
        }
      });
    });

    document.querySelectorAll("[data-delete-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.rows.splice(Number(btn.dataset.deleteIdx), 1);
        saveRows();
        render();
      });
    });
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
        const taskRes = await fetch("/api/asana/tasks");
        if (taskRes.ok) {
          const taskData = await taskRes.json();
          state.tasks = Array.isArray(taskData.tasks) ? taskData.tasks : [];
          if (state.tasks.length === 0) {
            showBanner(
              "Connected to Asana, but you have no incomplete tasks assigned to you yet.",
              "warn"
            );
          }
        }
      }
    } catch {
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
      state.tasks = [];
      showBanner("Disconnected from Asana.", "neutral");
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
        const matchedTask = state.tasks.find((t) => String(t.id) === String(ai.taskId));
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
      const res = await fetch("/api/asana/post-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approved: true,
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
        const modeNote =
          fallbackCount > 0
            ? ` (${fallbackCount} posted as task comment on Free/Starter plan)`
            : " (native time entry + progress comment)";
        showBanner(`Approved & posted ${data.postedCount} entry(s) to Asana${modeNote} ✓`, "ok");
        state.rows = [];
        saveRows();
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
    const hour = $("checkin-hour") ? $("checkin-hour").value : "09:00";
    if ($("capsule-modal-title")) {
      $("capsule-modal-title").textContent = `Quick Check-In — ${hour} slot`;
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
      state.tasks = SAMPLE_TASKS.slice();
      render();
    });

    $("eod-date").value = state.date;
    $("eod-date").addEventListener("change", (e) => {
      state.date = e.target.value || todayIso();
      loadRows();
      advanceNextHourSelect();
      render();
    });

    $("checkin-hour").addEventListener("change", (e) => {
      if ($("capsule-modal-title")) {
        $("capsule-modal-title").textContent = `Quick Check-In — ${e.target.value} slot`;
      }
      if ($("capsule-btn-label")) {
        $("capsule-btn-label").textContent = `Check-In (${e.target.value})`;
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

  loadRows();
  initEvents();
  advanceNextHourSelect();
  loadSessionAndTasks();
})();
