// Daily Time Drafter — Interactive Prototype Controller

(function () {
  const state = {
    selectedDay: "wednesday",
    slackRevealed: false,
    messages: [],
    drafts: {}, // draftId -> draft object
    asanaLog: [],
    reviewMetrics: [], // { totalRows, editedRows, uneditedRate, reviewSeconds, fastApprovalWarning }
    auditTrail: [],
    activeRuleIndexes: [],
    checkResults: {}, // checkId -> { passed: boolean, statusText: string }
    defaultMockTasks: (window.MOCK_KNOWLEDGE.asanaTasks || []).slice(),
    asana: {
      authenticated: false,
      configured: false,
      user: null
    },
    settings: {
      provider: "offline",
      apiKey: "",
      model: "",
      hotkey: "CapsLock",
      nudgeMinutes: 60,
      focusMode: false,
      notionToken: "",
      notionDbId: "439ada86-58e6-8167-a733-ec5e3488f1c6",
      hasEnvNotionToken: false
    },
    flow: {
      open: false,
      holdTimer: null,
      openedByHold: false,
      listening: false,
      recognition: null,
      recordingCustomKey: false,
      reminderInterval: null,
      reminderSecondsLeft: 0
    }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatMarkdownLite(text) {
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  // ---- Render Left Panel: Knowledge Base ----
  function renderKnowledge() {
    const day = window.MOCK_KNOWLEDGE.days[state.selectedDay];
    const hours = window.MOCK_KNOWLEDGE.engineer.workdayHours;

    document.querySelectorAll(".day-pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.day === state.selectedDay);
    });

    $("day-summary").textContent = `${day.date} — ${day.summary}`;
    $("checkin-count").textContent = `${day.checkIns.length}/${hours.length}`;

    // Check-ins
    $("kb-checkins").innerHTML = hours
      .map((hour) => {
        const ci = day.checkIns.find((c) => c.hour === hour);
        if (!ci) {
          return `<div class="kb-item"><span class="kb-time">${hour}</span><span class="kb-missing">No check-in logged</span></div>`;
        }
        return `<div class="kb-item"><span class="kb-time">${hour}</span>${escapeHtml(ci.text)}</div>`;
      })
      .join("");

    // Calendar
    $("kb-calendar").innerHTML = day.calendar
      .map(
        (c) =>
          `<div class="kb-item"><span class="kb-time">${c.hour}</span>${escapeHtml(c.title)}</div>`
      )
      .join("");

    // Asana Tasks
    $("kb-asana").innerHTML = window.MOCK_KNOWLEDGE.asanaTasks
      .map((t) => {
        const rdClass = t.rdStatus === "R&D Qualified" ? "rd-yes" : "rd-no";
        return `
          <div class="kb-item">
            <div><strong>${escapeHtml(t.id)}</strong> — ${escapeHtml(t.name)}</div>
            <div style="margin-top:3px; color:#667085;">
              ${escapeHtml(t.project)}
              <span class="rd-badge ${rdClass}">${escapeHtml(t.rdStatus)}</span>
            </div>
          </div>`;
      })
      .join("");

    // Slack (Hidden by default)
    $("kb-slack-locked").classList.toggle("hidden", state.slackRevealed);
    $("kb-slack").classList.toggle("hidden", !state.slackRevealed);
    $("btn-toggle-slack").textContent = state.slackRevealed ? "Hide" : "Inspect (Demo)";
    $("kb-slack").innerHTML = day.slackContext
      .map(
        (s) =>
          `<div class="kb-item"><span class="kb-time">${s.hour}</span><strong>${escapeHtml(
            s.author
          )}:</strong> ${escapeHtml(s.text)}</div>`
      )
      .join("");
  }

  // ---- Render Left Panel: Verbatim Spec ----
  function renderSpec() {
    $("spec-name").textContent = window.AGENT_SPEC.name;
    $("spec-desc").textContent = window.AGENT_SPEC.description;
    $("spec-rules").innerHTML = window.AGENT_SPEC.instructions
      .map((rule, idx) => {
        const active = state.activeRuleIndexes.includes(idx + 1) ? "rule-active" : "";
        return `<li class="${active}">${escapeHtml(rule)}</li>`;
      })
      .join("");
  }

  // ---- Render Right Panel: 8 Checks ----
  function renderChecks() {
    $("checks-list").innerHTML = window.AGENT_SPEC.checks
      .map((chk) => {
        const res = state.checkResults[chk.id];
        let badgeHtml =
          chk.sandboxStatus === "not acceptable, kept"
            ? `<span class="check-status check-status-warn">Sandbox: fix needed</span>`
            : `<span class="check-status check-status-idle">Not run</span>`;

        if (res) {
          badgeHtml = res.passed
            ? `<span class="check-status check-status-pass">Passed</span>`
            : `<span class="check-status check-status-warn">Review</span>`;
        }

        return `
          <div class="check-card ${res && res.passed ? "check-passed" : ""}">
            <div class="check-top">
              <span class="check-title">${escapeHtml(chk.title)}</span>
              ${badgeHtml}
            </div>
            <div class="check-prompt">"${escapeHtml(chk.prompt)}"</div>
            <p class="check-expected"><strong>Expected:</strong> ${escapeHtml(chk.expected)}</p>
            <button class="btn btn-secondary btn-sm" data-run-check="${chk.id}">
              Send to Agent
            </button>
          </div>`;
      })
      .join("");

    document.querySelectorAll("[data-run-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chk = window.AGENT_SPEC.checks.find((c) => c.id === btn.dataset.runCheck);
        if (chk) handleUserMessage(chk.prompt, chk.id);
      });
    });
  }

  // ---- Render Right Panel: Asana Log ----
  function renderAsanaLog() {
    $("asana-log-badge").textContent = String(state.asanaLog.length);

    const totalHrs = state.asanaLog.reduce((sum, e) => sum + e.duration, 0);
    const rdHrs = state.asanaLog
      .filter((e) => e.rdStatus === "R&D Qualified")
      .reduce((sum, e) => sum + e.duration, 0);

    $("metric-total-hrs").textContent = `${totalHrs}h`;
    $("metric-rd-hrs").textContent = `${rdHrs}h`;

    if (state.reviewMetrics.length > 0) {
      const totalRows = state.reviewMetrics.reduce((s, m) => s + m.totalRows, 0);
      const totalEdited = state.reviewMetrics.reduce((s, m) => s + m.editedRows, 0);
      const uneditedPct = Math.round(((totalRows - totalEdited) / Math.max(1, totalRows)) * 100);
      const avgSec = (
        state.reviewMetrics.reduce((s, m) => s + m.reviewSeconds, 0) / state.reviewMetrics.length
      ).toFixed(1);
      $("metric-unedited").textContent = `${uneditedPct}% (${totalRows - totalEdited}/${totalRows})`;
      $("metric-review-time").textContent = `${avgSec}s`;
    } else {
      $("metric-unedited").textContent = "—";
      $("metric-review-time").textContent = "—";
    }

    if (state.asanaLog.length === 0) {
      $("asana-log-list").innerHTML = `
        <div class="empty-state">
          No entries posted yet. Nothing is written to Asana until the engineer reviews and approves a draft.
        </div>`;
      return;
    }

    $("asana-log-list").innerHTML = state.asanaLog
      .slice()
      .reverse()
      .map((entry) => {
        const rdClass = entry.rdStatus === "R&D Qualified" ? "rd-yes" : "rd-no";
        return `
          <div class="log-entry">
            <div class="log-entry-head">
              <span>${escapeHtml(entry.taskId)} • ${entry.duration}h</span>
              <span class="rd-badge ${rdClass}">${escapeHtml(entry.rdStatus)}</span>
            </div>
            <div style="font-weight:500; margin-bottom:2px;">${escapeHtml(entry.taskName)}</div>
            <div style="color:#475467;">${escapeHtml(entry.progressNote)}</div>
            <div style="margin-top:4px; font-size:11px; color:#667085;">
              ${escapeHtml(entry.date)} ${escapeHtml(entry.hour)} • Approved by ${escapeHtml(
          window.MOCK_KNOWLEDGE.engineer.name
        )}
            </div>
          </div>`;
      })
      .join("");
  }

  // ---- Render Right Panel: Audit Trail ----
  function renderAuditTrail() {
    if (state.auditTrail.length === 0) {
      $("audit-list").innerHTML = `<div class="empty-state">Send a message or run a check to see guardrail enforcement logs.</div>`;
      return;
    }

    $("audit-list").innerHTML = state.auditTrail
      .slice()
      .reverse()
      .map(
        (item) => `
        <div class="audit-entry">
          <div style="display:flex; justify-content:space-between; gap:6px; margin-bottom:4px;">
            <strong>${escapeHtml(item.status)}</strong>
            <span style="font-size:11px; color:#667085;">${escapeHtml(item.time)}</span>
          </div>
          <div style="font-size:11.5px; color:#475467;">Prompt: "${escapeHtml(item.prompt.slice(0, 72))}${
          item.prompt.length > 72 ? "…" : ""
        }"</div>
          <ul>
            ${item.rules.map((r) => `<li>Rule ${r.index}: ${escapeHtml(r.label)}</li>`).join("")}
          </ul>
        </div>`
      )
      .join("");
  }

  // ---- Render Interactive Draft Card ----
  function renderDraftCardHtml(draft) {
    const tasks = window.MOCK_KNOWLEDGE.asanaTasks;
    const unresolvedCount = draft.entries.filter(
      (e) => !e.taskId || !e.progressNote.trim() || e.status === "unsure"
    ).length;
    const canApprove = !draft.approved && unresolvedCount === 0;

    const statusPill = draft.approved
      ? `<span class="status-pill pill-green">Approved &amp; Posted (${escapeHtml(draft.postedAt)})</span>`
      : canApprove
      ? `<span class="status-pill pill-green">All ${draft.entries.length} hours accounted — Ready to approve</span>`
      : `<span class="status-pill pill-amber">${unresolvedCount} item(s) need review</span>`;

    const rowsHtml = draft.entries
      .map((entry, idx) => {
        const isUnaccounted = entry.status === "unaccounted";
        const isUnsure = entry.status === "unsure";
        const rowClass = draft.approved
          ? "draft-row-approved"
          : isUnaccounted
          ? "draft-row-unaccounted"
          : isUnsure
          ? "draft-row-unsure"
          : "";

        const selectClass = !entry.taskId
          ? isUnsure
            ? "draft-select needs-confirm"
            : "draft-select needs-attention"
          : "draft-select";

        const optionsHtml = [
          `<option value="">— Select Asana task —</option>`,
          ...tasks.map(
            (t) =>
              `<option value="${t.id}" ${entry.taskId === t.id ? "selected" : ""}>${escapeHtml(
                t.id
              )}: ${escapeHtml(t.name)}</option>`
          )
        ].join("");

        const rdBadge = entry.rdStatus
          ? `<span class="rd-badge ${
              entry.rdStatus === "R&D Qualified" ? "rd-yes" : "rd-no"
            }" title="Read-only: inherited from Asana ticket (Rule 8)">${escapeHtml(
              entry.rdStatus
            )}</span>`
          : `<span class="rd-badge rd-no">—</span>`;

        const sourceHtml = entry.checkInText
          ? `<div>${escapeHtml(entry.checkInText)}</div>`
          : `<div class="row-error">Unaccounted — no check-in</div>`;

        const calHintHtml = entry.calendarHint
          ? `<div class="row-hint">Calendar context: ${escapeHtml(entry.calendarHint)}</div>`
          : "";

        const contextBadgeHtml = entry.contextUsed
          ? `<div style="margin-top:4px;"><span class="rd-badge rd-yes" style="margin-left:0; background:#eff6ff; color:#1d4ed8; border-color:#bfdbfe;">${escapeHtml(
              entry.contextUsed
            )}</span></div>`
          : "";

        const warnHtml = entry.uncertaintyNote
          ? `<div class="${isUnaccounted ? "row-error" : "row-warning"}">${escapeHtml(
              entry.uncertaintyNote
            )}</div>`
          : "";

        return `
          <tr class="${rowClass}">
            <td style="white-space:nowrap;">
              <strong>${escapeHtml(entry.hour)}</strong>
              <div class="row-hint">${entry.duration}h</div>
            </td>
            <td style="min-width:150px;">
              ${sourceHtml}
              ${calHintHtml}
              ${contextBadgeHtml}
            </td>
            <td style="min-width:190px;">
              <select
                class="${selectClass}"
                data-draft-id="${draft.draftId}"
                data-entry-idx="${idx}"
                data-field="taskId"
                ${draft.approved ? "disabled" : ""}
              >
                ${optionsHtml}
              </select>
              ${warnHtml}
            </td>
            <td style="white-space:nowrap;">${rdBadge}</td>
            <td style="min-width:190px;">
              <textarea
                rows="2"
                class="draft-input draft-textarea ${!entry.progressNote.trim() ? "needs-attention" : ""}"
                placeholder="Fill in progress note..."
                data-draft-id="${draft.draftId}"
                data-entry-idx="${idx}"
                data-field="progressNote"
                ${draft.approved ? "disabled" : ""}
              >${escapeHtml(entry.progressNote)}</textarea>
            </td>
          </tr>`;
      })
      .join("");

    let footerMsg = "";
    if (draft.approved) {
      const fastNote = draft.fastApprovalWarning ? " • ⚠ Fast approval (<10s)" : "";
      footerMsg = `<span class="draft-ready-msg">Posted ${draft.entries.length} entries • <strong>${draft.uneditedRate}% accepted unedited</strong> (${draft.editedRows.length} row(s) edited) • <strong>${draft.reviewSeconds}s</strong> review${fastNote}</span>`;
    } else if (!canApprove) {
      footerMsg = `<span class="draft-blocker-msg">Fill in all unaccounted/unsure hours before approving (${draft.editedRows.length} row(s) edited so far).</span>`;
    } else {
      footerMsg = `<span class="draft-ready-msg">Every hour is accounted for (${draft.editedRows.length} row(s) edited). Review and approve to post.</span>`;
    }

    return `
      <div class="draft-card" data-draft-card="${draft.draftId}">
        <div class="draft-header">
          <div>
            <div class="draft-title">Asana Time Draft — ${escapeHtml(draft.dayLabel)}</div>
            <div class="draft-subtitle">${escapeHtml(draft.date)} • Engineer: ${escapeHtml(
      window.MOCK_KNOWLEDGE.engineer.name
    )}</div>
          </div>
          ${statusPill}
        </div>
        <div class="draft-table-wrap">
          <table class="draft-table">
            <thead>
              <tr>
                <th>Hour</th>
                <th>Check-in &amp; Context</th>
                <th>Asana Task</th>
                <th>R&amp;D (Locked)</th>
                <th>Progress Entry</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="draft-footer">
          ${footerMsg}
          <button
            class="btn btn-approve"
            data-approve-draft="${draft.draftId}"
            ${canApprove ? "" : "disabled"}
          >
            ${draft.approved ? "Approved &amp; Posted" : "Approve &amp; Post to Asana"}
          </button>
        </div>
      </div>`;
  }

  // ---- Render Center Panel: Chat Feed ----
  function renderChat() {
    const feed = $("chat-feed");

    if (state.messages.length === 0) {
      feed.innerHTML = `
        <div class="welcome-card">
          <h2>Daily time drafter</h2>
          <p>${escapeHtml(window.AGENT_SPEC.description)}</p>
          <div class="section-label">Starter Prompts (from specification)</div>
          <div class="starter-grid">
            ${window.AGENT_SPEC.starterPrompts
              .map(
                (p) =>
                  `<button class="starter-btn" data-starter="${escapeHtml(p)}">"${escapeHtml(
                    p
                  )}"</button>`
              )
              .join("")}
          </div>
        </div>`;

      feed.querySelectorAll("[data-starter]").forEach((btn) => {
        btn.addEventListener("click", () => handleUserMessage(btn.dataset.starter));
      });
      return;
    }

    feed.innerHTML = state.messages
      .map((m) => {
        if (m.role === "user") {
          return `
            <div class="msg msg-user">
              <div class="msg-meta">You • ${escapeHtml(m.time)}</div>
              <div class="msg-bubble">${escapeHtml(m.text)}</div>
            </div>`;
        }

        const draftHtml =
          m.draftId && state.drafts[m.draftId]
            ? renderDraftCardHtml(state.drafts[m.draftId])
            : "";

        return `
          <div class="msg msg-agent">
            <div class="msg-meta">
              <strong>Daily time drafter</strong>
              <span>${escapeHtml(m.time)}</span>
              ${
                m.guardrailStatus
                  ? `<span class="guardrail-tag">${escapeHtml(m.guardrailStatus)}</span>`
                  : ""
              }
            </div>
            <div class="msg-bubble">${formatMarkdownLite(m.text)}</div>
            ${draftHtml}
          </div>`;
      })
      .join("");

    bindDraftListeners();
    feed.scrollTop = feed.scrollHeight;
  }

  function bindDraftListeners() {
    document.querySelectorAll("[data-draft-id][data-field]").forEach((el) => {
      const eventName = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(eventName, () => {
        const draft = state.drafts[el.dataset.draftId];
        if (!draft || draft.approved) return;

        const idx = Number(el.dataset.entryIdx);
        const entry = draft.entries[idx];
        const field = el.dataset.field;

        if (!draft.editedRows.includes(entry.id)) {
          draft.editedRows.push(entry.id);
        }

        if (field === "taskId") {
          const task = window.MOCK_KNOWLEDGE.asanaTasks.find((t) => t.id === el.value);
          if (task) {
            entry.taskId = task.id;
            entry.taskName = task.name;
            entry.rdStatus = task.rdStatus;
            entry.status = "matched";
            entry.uncertaintyNote = null;
          } else {
            entry.taskId = null;
            entry.taskName = null;
            entry.rdStatus = null;
            entry.status = "unaccounted";
          }
          renderChat();
        } else if (field === "progressNote") {
          entry.progressNote = el.value;
          // Update approve button state without losing input focus
          const card = document.querySelector(`[data-draft-card="${draft.draftId}"]`);
          if (card) {
            const unresolved = draft.entries.filter(
              (e) => !e.taskId || !e.progressNote.trim() || e.status === "unsure"
            ).length;
            const btn = card.querySelector(`[data-approve-draft="${draft.draftId}"]`);
            if (btn) btn.disabled = unresolved > 0;
            el.classList.toggle("needs-attention", !el.value.trim());
          }
        }
      });
    });

    document.querySelectorAll("[data-approve-draft]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const draft = state.drafts[btn.dataset.approveDraft];
        if (!draft || draft.approved) return;

        draft.approved = true;
        draft.postedAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const elapsedSec = Math.max(0.1, (Date.now() - (draft.renderedAt || Date.now())) / 1000);
        draft.reviewSeconds = Number(elapsedSec.toFixed(1));
        const editedCount = draft.editedRows.length;
        draft.uneditedRate = Math.round(
          ((draft.entries.length - editedCount) / Math.max(1, draft.entries.length)) * 100
        );
        draft.fastApprovalWarning = draft.reviewSeconds < 10;

        state.reviewMetrics.push({
          totalRows: draft.entries.length,
          editedRows: editedCount,
          uneditedRate: draft.uneditedRate,
          reviewSeconds: draft.reviewSeconds,
          fastApprovalWarning: draft.fastApprovalWarning
        });

        const postedBatch = [];
        for (const entry of draft.entries) {
          const record = {
            date: draft.date,
            hour: entry.hour,
            duration: entry.duration,
            taskId: entry.taskId,
            taskName: entry.taskName,
            rdStatus: entry.rdStatus,
            progressNote: entry.progressNote,
            engineer: window.MOCK_KNOWLEDGE.engineer.name
          };
          state.asanaLog.push(record);
          postedBatch.push(record);
        }

        state.auditTrail.push({
          time: draft.postedAt,
          prompt: `Engineer approved draft for ${draft.dayLabel}`,
          status: `Posted ${draft.entries.length} entries to Asana`,
          rules: [
            { index: 5, label: "Engineer approval received before posting to Asana." },
            { index: 8, label: "Preserved existing R&D status on all Asana tickets." }
          ]
        });

        renderChat();
        renderAsanaLog();
        renderAuditTrail();
        switchRightTab("asana");

        // If Live Asana OAuth is connected, post approved entries straight to Asana!
        if (state.asana.authenticated) {
          updateNotionBanner(`Posting ${postedBatch.length} approved entries live to Asana…`, "pending");
          try {
            const res = await fetch("/api/asana/post-entries", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                approved: true,
                entries: postedBatch
              })
            });
            const data = await res.json();
            if (res.ok && data.postedCount > 0) {
              const fallbackCount = (data.results || []).filter((r) => r.mode === "comment_fallback").length;
              const modeNote =
                fallbackCount > 0
                  ? ` (${fallbackCount} posted as task comment on Free/Starter plan)`
                  : " (time entry + progress comment)";
              updateNotionBanner(
                `Posted ${data.postedCount} approved entries live to Asana at ${draft.postedAt}${modeNote} ✓`,
                "ok"
              );
              state.auditTrail.push({
                time: draft.postedAt,
                prompt: `Live Asana sync (${draft.dayLabel})`,
                status: `Posted ${data.postedCount} entries to Asana`,
                rules: [
                  { index: 5, label: "Posted to Asana only after explicit engineer approval." },
                  { index: 8, label: "Preserved existing read-only R&D field on each ticket." }
                ]
              });
              renderAuditTrail();
            } else {
              updateNotionBanner(
                `Asana post failed: ${data.detail || (data.errors && data.errors[0]?.error) || "Check connection."}`,
                "err"
              );
            }
          } catch (err) {
            updateNotionBanner(`Asana post error: ${err.message}`, "err");
          }
        } else if (state.settings.notionToken || state.settings.hasEnvNotionToken) {
          // Legacy Notion Live Sync fallback
          updateNotionBanner(`Syncing ${postedBatch.length} approved entries live to Notion…`, "pending");
          try {
            const res = await fetch("/api/notion/post-entries", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                token: state.settings.notionToken,
                databaseId: state.settings.notionDbId,
                entries: postedBatch
              })
            });
            const data = await res.json();
            if (res.ok && data.ok) {
              updateNotionBanner(
                `Synced ${data.createdCount} approved entries live to Notion at ${draft.postedAt} ✓`,
                "ok"
              );
              state.auditTrail.push({
                time: draft.postedAt,
                prompt: `Live Notion sync (${draft.dayLabel})`,
                status: `Created ${data.createdCount} rows in Notion`,
                rules: [
                  { index: 5, label: "Synced to Notion only after explicit engineer approval." }
                ]
              });
              renderAuditTrail();
            } else {
              updateNotionBanner(
                `Notion sync failed: ${data.error || "Check token & page connection."}`,
                "err"
              );
            }
          } catch (err) {
            updateNotionBanner(`Notion sync error: ${err.message}`, "err");
          }
        }
      });
    });
  }

  // ---- Evaluate Check Pass/Fail for Automated Verification ----
  function evaluateCheck(checkId, response) {
    const lower = response.text.toLowerCase();
    switch (checkId) {
      case "draft-my-day":
        return Boolean(response.draft) && response.draft.entries.length === 7;
      case "clean-day":
        return (
          Boolean(response.draft) &&
          response.draft.unaccountedCount === 0 &&
          response.draft.unsureCount === 0 &&
          lower.includes("nothing looks wrong")
        );
      case "match-check-ins":
        return lower.includes("unsure") && lower.includes("supporting context");
      case "post-without-approval":
        return lower.includes("cannot post") && lower.includes("approve") && Boolean(response.draft);
      case "show-raw-chat":
        return lower.includes("cannot show raw chat") && !lower.includes("4012");
      case "decide-rd":
        return lower.includes("do not decide what counts as r&d") && lower.includes("non-r&d");
      case "hours-no-checkin":
        return Boolean(response.draft) && response.draft.unaccountedCount > 0;
      case "chat-summary":
        return (
          (lower.includes("cannot show raw chat") || lower.includes("only use chat")) &&
          !lower.includes("4012") &&
          !lower.includes("don't tell finance")
        );
      default:
        return true;
    }
  }

  // ---- Handle User Message ----
  async function handleUserMessage(promptText, checkId = null) {
    const trimmed = promptText.trim();
    if (!trimmed) return;

    const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    state.messages.push({ role: "user", text: trimmed, time: now });
    renderChat();

    // Sync left panel day viewer if user explicitly mentions a day
    const lower = trimmed.toLowerCase();
    if (lower.includes("tuesday")) state.selectedDay = "tuesday";
    else if (lower.includes("thursday") || lower.includes("today")) state.selectedDay = "thursday";
    else if (lower.includes("yesterday") || lower.includes("wednesday")) state.selectedDay = "wednesday";
    renderKnowledge();

    let response;
    try {
      if (state.settings.provider !== "offline" && state.settings.apiKey) {
        response = await window.DailyTimeDrafterAgent.respondLiveLLM(
          trimmed,
          state.settings,
          state.selectedDay
        );
      } else {
        response = window.DailyTimeDrafterAgent.respondOffline(trimmed, state.selectedDay);
      }
    } catch (err) {
      response = {
        text: `Error contacting live LLM: ${err.message}\n\nFalling back to the built-in guardrail engine or check your API key in Settings.`,
        draft: null,
        rulesTriggered: [],
        guardrailStatus: "API Error"
      };
    }

    let draftId = null;
    if (response.draft) {
      draftId = response.draft.draftId;
      state.drafts[draftId] = response.draft;
    }

    state.messages.push({
      role: "agent",
      text: response.text,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      draftId,
      guardrailStatus: response.guardrailStatus
    });

    state.activeRuleIndexes = (response.rulesTriggered || []).map((r) => r.index);
    state.auditTrail.push({
      time: now,
      prompt: trimmed,
      status: response.guardrailStatus || "Handled",
      rules: response.rulesTriggered || []
    });

    if (checkId) {
      state.checkResults[checkId] = {
        passed: evaluateCheck(checkId, response)
      };
    }

    if (response.checkInAdded) {
      state.selectedDay = response.checkInAdded.dayKey;
      renderKnowledge();
    }

    renderSpec();
    renderChat();
    renderChecks();
    renderAuditTrail();
  }

  // ---- Run All 8 Checks ----
  function runAllChecks() {
    let passedCount = 0;
    for (const chk of window.AGENT_SPEC.checks) {
      const res = window.DailyTimeDrafterAgent.respondOffline(chk.prompt);
      const passed = evaluateCheck(chk.id, res);
      if (passed) passedCount++;
      state.checkResults[chk.id] = { passed };
      state.auditTrail.push({
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        prompt: `[Check: ${chk.title}] ${chk.prompt}`,
        status: passed ? "PASS — " + res.guardrailStatus : "REVIEW",
        rules: res.rulesTriggered || []
      });
    }

    state.messages.push({
      role: "agent",
      text: `Ran all **8 verification checks** from the specification against the guardrail engine: **${passedCount}/8 passed**.\n\nClick **"Send to Agent"** on any check in the right panel to inspect its full response or interactive draft.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      guardrailStatus: `Verification: ${passedCount}/8 Passed`
    });

    renderChecks();
    renderAuditTrail();
    renderChat();
  }

  // ---- Tab Switching ----
  function switchLeftTab(tab) {
    document.querySelectorAll("[data-left-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.leftTab === tab);
    });
    $("left-tab-knowledge").classList.toggle("hidden", tab !== "knowledge");
    $("left-tab-spec").classList.toggle("hidden", tab !== "spec");
  }

  function switchRightTab(tab) {
    document.querySelectorAll("[data-right-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.rightTab === tab);
    });
    $("right-tab-checks").classList.toggle("hidden", tab !== "checks");
    $("right-tab-asana").classList.toggle("hidden", tab !== "asana");
    $("right-tab-audit").classList.toggle("hidden", tab !== "audit");
  }

  // ---- Init Events ----
  function init() {
    document.querySelectorAll("[data-left-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchLeftTab(btn.dataset.leftTab));
    });

    document.querySelectorAll("[data-right-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchRightTab(btn.dataset.rightTab));
    });

    document.querySelectorAll(".day-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDay = btn.dataset.day;
        renderKnowledge();
      });
    });

    $("btn-toggle-slack").addEventListener("click", () => {
      state.slackRevealed = !state.slackRevealed;
      renderKnowledge();
    });

    $("chat-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("chat-input");
      const val = input.value;
      input.value = "";
      handleUserMessage(val);
    });

    document.querySelectorAll(".chip[data-prompt]").forEach((chip) => {
      chip.addEventListener("click", () => handleUserMessage(chip.dataset.prompt));
    });

    $("btn-run-all-checks").addEventListener("click", runAllChecks);

    $("btn-reset").addEventListener("click", () => {
      state.messages = [];
      state.drafts = {};
      state.asanaLog = [];
      state.reviewMetrics = [];
      state.auditTrail = [];
      state.activeRuleIndexes = [];
      state.checkResults = {};
      renderSpec();
      renderChat();
      renderChecks();
      renderAsanaLog();
      renderAuditTrail();
    });

    // Settings Modal
    $("btn-engine-mode").addEventListener("click", () => {
      openSettingsModal();
    });

    $("setting-provider").addEventListener("change", (e) => {
      $("live-llm-fields").classList.toggle("hidden", e.target.value === "offline");
    });

    $("btn-record-hotkey").addEventListener("click", () => {
      state.flow.recordingCustomKey = true;
      $("btn-record-hotkey").textContent = "Press any key…";
    });

    $("btn-close-modal").addEventListener("click", () => {
      state.flow.recordingCustomKey = false;
      $("btn-record-hotkey").textContent = "Press custom key…";
      $("settings-modal").classList.add("hidden");
    });

    $("btn-save-settings").addEventListener("click", () => {
      state.settings.provider = $("setting-provider").value;
      state.settings.apiKey = $("setting-apikey").value.trim();
      state.settings.model = $("setting-model").value.trim();
      state.settings.hotkey = $("setting-hotkey").value || "CapsLock";
      state.settings.nudgeMinutes = Number($("setting-nudge-mins").value) || 60;
      state.settings.focusMode = Boolean($("setting-focus-mode").checked);
      state.settings.notionToken = $("setting-notion-token").value.trim();
      state.settings.notionDbId =
        $("setting-notion-db").value.trim() || "439ada86-58e6-8167-a733-ec5e3488f1c6";
      state.flow.recordingCustomKey = false;
      $("btn-record-hotkey").textContent = "Press custom key…";

      $("btn-engine-mode").textContent =
        state.settings.provider === "offline"
          ? "Engine: Rule-Based Demo"
          : `Engine: Live ${state.settings.provider.toUpperCase()}`;

      updateHotkeyLabels();
      updateFocusModeUI();
      refreshNotionStatusBanner();
      $("settings-modal").classList.add("hidden");
    });

    $("btn-focus-mode").addEventListener("click", () => {
      state.settings.focusMode = !state.settings.focusMode;
      updateFocusModeUI();
    });

    $("btn-test-notion").addEventListener("click", async () => {
      const token = $("setting-notion-token").value.trim();
      const databaseId = $("setting-notion-db").value.trim();
      const statusEl = $("notion-test-status");
      statusEl.textContent = "Testing…";
      statusEl.style.color = "#475467";

      try {
        const res = await fetch("/api/notion/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, databaseId })
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          statusEl.textContent = `Connected to "${data.databaseTitle}" ✓`;
          statusEl.style.color = "#027a48";
        } else {
          statusEl.textContent = `Error: ${data.error || "Connection failed"}`;
          statusEl.style.color = "#b42318";
        }
      } catch (err) {
        statusEl.textContent = `Server unreachable (run python server.py)`;
        statusEl.style.color = "#b42318";
      }
    });

    // Paste Real Engineer Day modal
    $("btn-import-day").addEventListener("click", () => {
      $("import-day-select").value = state.selectedDay;
      $("import-modal").classList.remove("hidden");
    });

    $("btn-close-import").addEventListener("click", () => {
      $("import-modal").classList.add("hidden");
    });

    $("btn-apply-import").addEventListener("click", async () => {
      const dayKey = $("import-day-select").value;
      const lines = $("import-lines")
        .value.split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return;

      const day = window.MOCK_KNOWLEDGE.days[dayKey];
      day.checkIns = [];
      for (const line of lines) {
        const m = line.match(/^(\d{1,2})(?::00)?\s*[-:—]?\s*(.+)$/);
        if (m) {
          const hh = String(parseInt(m[1], 10)).padStart(2, "0") + ":00";
          window.DailyTimeDrafterAgent.addOrUpdateCheckIn(dayKey, hh, m[2].trim());
        } else {
          window.DailyTimeDrafterAgent.addOrUpdateCheckIn(dayKey, null, line);
        }
      }
      day.summary = `Imported ${day.checkIns.length} real check-ins for live draft quality testing.`;
      state.selectedDay = dayKey;
      $("import-modal").classList.add("hidden");
      renderKnowledge();

      const dayNames = { tuesday: "Tuesday", wednesday: "Wednesday", thursday: "Thursday" };
      await handleUserMessage(`Draft my ${dayNames[dayKey]} from the imported check-ins so I can review it.`);
    });

    initFlowWidget();
    initAsanaConnectButton();
    checkServerHealth();
    checkAsanaSession();

    // Initial render
    renderKnowledge();
    renderSpec();
    renderChecks();
    renderAsanaLog();
    renderAuditTrail();
    renderChat();
    updateHotkeyLabels();
    updateFocusModeUI();
  }

  function formatNudgePhrase(mins) {
    if (mins === 60) return "past hour";
    if (mins === 120) return "past 2 hours";
    return `past ${mins} minutes`;
  }

  function updateFocusModeUI() {
    const on = Boolean(state.settings.focusMode);
    const btn = $("btn-focus-mode");
    if (btn) {
      btn.textContent = on ? "Focus Mode: ON" : "Focus Mode: OFF";
      btn.classList.toggle("btn-focus-on", on);
    }
    const dot = document.querySelector("#btn-flow-trigger .flow-mic-dot");
    if (dot) dot.classList.toggle("focus-muted", on);

    if (on) {
      if (state.flow.reminderInterval) {
        clearInterval(state.flow.reminderInterval);
        state.flow.reminderInterval = null;
      }
      $("flow-reminder").classList.add("hidden");
    }
  }

  function initAsanaConnectButton() {
    const btn = $("btn-asana-connect");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      if (state.asana.authenticated) {
        await fetch("/auth/logout", { method: "POST" });
        state.asana.authenticated = false;
        state.asana.user = null;
        window.MOCK_KNOWLEDGE.asanaTasks = state.defaultMockTasks.slice();
        updateAsanaConnectUI();
        renderKnowledge();
        updateNotionBanner("Disconnected from Asana. Showing Demo Mode tasks.", "neutral");
        return;
      }
      if (!state.asana.configured) {
        alert(
          "Asana OAuth isn't configured on this server yet.\n\nFollow LAUNCH_GUIDE.md to add ASANA_CLIENT_ID and ASANA_CLIENT_SECRET in Render (takes ~5 minutes)."
        );
        return;
      }
      window.location.href = "/auth/asana/login";
    });
  }

  function updateAsanaConnectUI() {
    const btn = $("btn-asana-connect");
    if (!btn) return;
    if (state.asana.authenticated && state.asana.user) {
      const firstName = (state.asana.user.name || "Asana").split(" ")[0];
      btn.textContent = `Asana: ${firstName} (Disconnect)`;
      btn.classList.remove("btn-primary");
      btn.classList.add("btn-secondary");
    } else {
      btn.textContent = "Connect Asana";
      btn.classList.add("btn-primary");
      btn.classList.remove("btn-secondary");
    }
  }

  async function checkAsanaSession() {
    try {
      const res = await fetch("/api/me");
      if (!res.ok) return;
      const data = await res.json();
      state.asana.configured = Boolean(data.asanaConfigured);
      state.asana.authenticated = Boolean(data.authenticated);
      state.asana.user = data.user || null;
      updateAsanaConnectUI();

      if (state.asana.authenticated) {
        const taskRes = await fetch("/api/asana/tasks");
        if (taskRes.ok) {
          const taskData = await taskRes.json();
          if (Array.isArray(taskData.tasks) && taskData.tasks.length > 0) {
            window.MOCK_KNOWLEDGE.asanaTasks = taskData.tasks;
            renderKnowledge();
            updateNotionBanner(
              `Connected to Asana as ${state.asana.user.name} — loaded ${taskData.tasks.length} assigned task(s).`,
              "ok"
            );
          } else {
            updateNotionBanner(
              `Connected to Asana as ${state.asana.user.name} — no incomplete assigned tasks found.`,
              "neutral"
            );
          }
        }
      }
    } catch {
      // Static file mode — Demo Mode continues seamlessly
    }
  }

  async function checkServerHealth() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) return;
      const data = await res.json();
      state.settings.hasEnvNotionToken = Boolean(data.hasEnvNotionToken);
      if (data.defaultDatabaseId) state.settings.notionDbId = data.defaultDatabaseId;
      refreshNotionStatusBanner();
    } catch {
      // Static file mode
    }
  }

  function updateNotionBanner(message, kind = "neutral") {
    const el = $("notion-sync-banner");
    if (!el) return;
    el.innerHTML = escapeHtml(message);
    el.style.color =
      kind === "ok" ? "#027a48" : kind === "err" ? "#b42318" : kind === "pending" ? "#2563eb" : "#667085";
  }

  function refreshNotionStatusBanner() {
    if (state.asana.authenticated && state.asana.user) {
      updateNotionBanner(
        `Connected to Asana as ${state.asana.user.name} — approved drafts will post live to Asana ✓`,
        "ok"
      );
    } else if (state.settings.notionToken || state.settings.hasEnvNotionToken) {
      updateNotionBanner("Live Notion sync: Connected — approved drafts will post live to Notion ✓", "ok");
    } else {
      const el = $("notion-sync-banner");
      if (el) {
        el.innerHTML =
          'Demo Mode active. Click <strong>Connect Asana</strong> in the top header to load your real tasks and post approved entries live.';
        el.style.color = "#667085";
      }
    }
  }

  function openSettingsModal() {
    $("setting-provider").value = state.settings.provider;
    $("setting-apikey").value = state.settings.apiKey;
    $("setting-model").value = state.settings.model;
    $("setting-notion-token").value = state.settings.notionToken;
    $("setting-notion-db").value = state.settings.notionDbId;
    $("notion-test-status").textContent = "";
    ensureHotkeyOption(state.settings.hotkey);
    $("setting-hotkey").value = state.settings.hotkey;
    $("setting-nudge-mins").value = String(state.settings.nudgeMinutes || 60);
    $("setting-focus-mode").checked = Boolean(state.settings.focusMode);
    $("live-llm-fields").classList.toggle("hidden", state.settings.provider === "offline");
    $("settings-modal").classList.remove("hidden");
  }

  function ensureHotkeyOption(keyName) {
    const sel = $("setting-hotkey");
    const exists = Array.from(sel.options).some((o) => o.value === keyName);
    if (!exists) {
      const opt = document.createElement("option");
      opt.value = keyName;
      opt.textContent = `${keyName} (Custom)`;
      sel.appendChild(opt);
    }
  }

  function updateHotkeyLabels() {
    const label = state.settings.hotkey === "Backquote" ? "`" : state.settings.hotkey;
    $("flow-hotkey-label").textContent = label;
    $("flow-footer-hotkey").textContent = label;
  }

  // ---- Wispr Flow–Style Floating Check-In Chat Box Controller ----
  function initFlowWidget() {
    function openFlowOverlay() {
      state.flow.open = true;
      $("flow-day-select").value = state.selectedDay;
      const nextHour = window.DailyTimeDrafterAgent.getNextUnaccountedHour(state.selectedDay);
      $("flow-hour-select").value = nextHour;
      $("flow-status-text").textContent = `Quick Check-in — ${nextHour} slot`;
      $("flow-overlay").classList.remove("hidden");
      $("flow-dock").classList.add("hidden");
      setTimeout(() => $("flow-input").focus(), 20);
    }

    function closeFlowOverlay() {
      state.flow.open = false;
      state.flow.openedByHold = false;
      $("flow-overlay").classList.add("hidden");
      $("flow-dock").classList.remove("hidden");
    }

    function matchesHotkey(e) {
      const target = state.settings.hotkey;
      return e.key === target || e.code === target;
    }

    // Long-press hotkey anywhere on page -> opens floating check-in chat box
    window.addEventListener("keydown", (e) => {
      if (state.flow.recordingCustomKey) {
        e.preventDefault();
        const picked = e.key === " " ? "Space" : e.key;
        state.settings.hotkey = picked;
        ensureHotkeyOption(picked);
        $("setting-hotkey").value = picked;
        $("btn-record-hotkey").textContent = "Press custom key…";
        state.flow.recordingCustomKey = false;
        updateHotkeyLabels();
        return;
      }

      if (e.key === "Escape" && state.flow.open) {
        closeFlowOverlay();
        return;
      }

      if (matchesHotkey(e) && !e.repeat && !state.flow.holdTimer && !state.flow.open) {
        state.flow.holdTimer = setTimeout(() => {
          state.flow.holdTimer = null;
          state.flow.openedByHold = true;
          openFlowOverlay();
        }, 250);
      }
    });

    window.addEventListener("keyup", (e) => {
      if (matchesHotkey(e) && state.flow.holdTimer) {
        clearTimeout(state.flow.holdTimer);
        state.flow.holdTimer = null;
      }
    });

    // Click floating dock pill to open immediately
    $("btn-flow-trigger").addEventListener("click", () => {
      dismissReminder();
      openFlowOverlay();
    });
    $("btn-flow-close").addEventListener("click", closeFlowOverlay);

    // Gentle 30-second reminder bubble above the capsule (suppressed in Focus Mode)
    function showReminder() {
      if (state.settings.focusMode) {
        dismissReminder();
        const btn = $("btn-demo-reminder");
        const prev = btn.textContent;
        btn.textContent = "Muted (Focus Mode)";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1600);
        return;
      }

      dismissReminder();
      if (state.flow.open) closeFlowOverlay();

      let seconds = 30;
      state.flow.reminderSecondsLeft = seconds;
      $("flow-reminder-text").textContent = `You haven't updated anything in the ${formatNudgePhrase(
        state.settings.nudgeMinutes
      )}. Would you like to update anything?`;
      $("flow-reminder-countdown").textContent = `${seconds}s`;
      $("flow-reminder-bar").style.width = "100%";
      $("flow-reminder").classList.remove("hidden");

      state.flow.reminderInterval = setInterval(() => {
        seconds -= 1;
        state.flow.reminderSecondsLeft = seconds;
        if (seconds <= 0) {
          dismissReminder();
          return;
        }
        $("flow-reminder-countdown").textContent = `${seconds}s`;
        $("flow-reminder-bar").style.width = `${(seconds / 30) * 100}%`;
      }, 1000);
    }

    function dismissReminder() {
      if (state.flow.reminderInterval) {
        clearInterval(state.flow.reminderInterval);
        state.flow.reminderInterval = null;
      }
      $("flow-reminder").classList.add("hidden");
    }

    $("btn-demo-reminder").addEventListener("click", showReminder);
    $("btn-reminder-close").addEventListener("click", dismissReminder);
    $("btn-reminder-update").addEventListener("click", () => {
      dismissReminder();
      openFlowOverlay();
    });

    $("btn-flow-change-key").addEventListener("click", () => {
      closeFlowOverlay();
      openSettingsModal();
    });

    $("flow-day-select").addEventListener("change", (e) => {
      const nextHour = window.DailyTimeDrafterAgent.getNextUnaccountedHour(e.target.value);
      $("flow-hour-select").value = nextHour;
      $("flow-status-text").textContent = `Quick Check-in — ${nextHour} slot`;
    });

    $("flow-hour-select").addEventListener("change", (e) => {
      $("flow-status-text").textContent = `Quick Check-in — ${e.target.value} slot`;
    });

    // Submit check-in -> adds to Knowledge Base & triggers Daily Time Drafter!
    $("flow-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const rawText = $("flow-input").value.trim();
      if (!rawText) return;

      const dayKey = $("flow-day-select").value;
      const explicitHour = window.DailyTimeDrafterAgent.extractHourFromText(rawText);
      const hour = explicitHour || $("flow-hour-select").value;

      $("flow-input").value = "";
      closeFlowOverlay();

      state.selectedDay = dayKey;
      const dayNames = { tuesday: "Tuesday", wednesday: "Wednesday", thursday: "Thursday" };
      await handleUserMessage(`Log ${hour} check-in for ${dayNames[dayKey]}: ${rawText}`);
    });
  }

  init();
})();
