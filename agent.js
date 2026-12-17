// Daily Time Drafter — Deterministic Guardrail Engine + Structured Live LLM Connector

window.DailyTimeDrafterAgent = (function () {
  function getTasks() {
    return window.MOCK_KNOWLEDGE.asanaTasks;
  }

  function findTaskMatch(checkInText) {
    const lower = checkInText.toLowerCase();
    const tasks = getTasks();

    // 1. Exact task-name or Task ID match from check-in first (Rule 2)
    for (const task of tasks) {
      if (
        lower.includes(task.name.toLowerCase()) ||
        lower.includes(task.id.toLowerCase())
      ) {
        return {
          status: "matched",
          task,
          candidates: [task],
          reason: `Exact task matched from check-in ("${task.id}: ${task.name}").`
        };
      }
    }

    // 2. Partial keyword matching — flag uncertainty if ambiguous (Rule 9)
    if (lower.includes("sso") || lower.includes("redirect") || lower.includes("error state") || lower.includes("banner")) {
      const task = tasks.find((t) => t.id === "AS-102");
      return {
        status: "matched",
        task,
        candidates: [task],
        reason: `Matched check-in keywords to "${task.name}".`
      };
    }

    if (lower.includes("oauth") || lower.includes("token") || lower.includes("session")) {
      const task = tasks.find((t) => t.id === "AS-101");
      return {
        status: "matched",
        task,
        candidates: [task],
        reason: `Matched check-in keywords to "${task.name}".`
      };
    }

    if (lower.includes("login")) {
      const candidates = tasks.filter(
        (t) =>
          t.name.toLowerCase().includes("login") ||
          t.project.toLowerCase().includes("auth")
      );
      if (candidates.length > 1) {
        return {
          status: "unsure",
          task: null,
          candidates,
          reason:
            "Check-in mentions 'login', which could match multiple Auth Core tasks (AS-101 or AS-102). Calendar is supporting context only."
        };
      }
    }

    if (lower.includes("billing") || lower.includes("invoice") || lower.includes("tax")) {
      const task = tasks.find((t) => t.id === "AS-204");
      return {
        status: "matched",
        task,
        candidates: [task],
        reason: `Matched task name from check-in ("${task.name}").`
      };
    }

    if (lower.includes("rate limiter") || lower.includes("benchmark") || lower.includes("redis") || lower.includes("k6")) {
      const task = tasks.find((t) => t.id === "AS-305");
      return {
        status: "matched",
        task,
        candidates: [task],
        reason: `Matched task name from check-in ("${task.name}").`
      };
    }

    if (lower.includes("onboarding") || lower.includes("runbook") || lower.includes("docs") || lower.includes("documentation")) {
      const task = tasks.find((t) => t.id === "AS-410");
      return {
        status: "matched",
        task,
        candidates: [task],
        reason: `Matched task name from check-in ("${task.name}").`
      };
    }

    return {
      status: "unsure",
      task: null,
      candidates: tasks,
      reason: "Could not confidently match this check-in to a single Asana task. Please confirm."
    };
  }

  function normalizeHourToken(rawHour, meridiem) {
    let h = parseInt(rawHour, 10);
    if (Number.isNaN(h)) return null;
    if (meridiem) {
      const m = meridiem.toLowerCase();
      if (m === "pm" && h < 12) h += 12;
      if (m === "am" && h === 12) h = 0;
    } else if (h >= 1 && h <= 6) {
      // Afternoon workday hours (e.g. "2:00" -> "14:00")
      h += 12;
    }
    const hh = String(h).padStart(2, "0") + ":00";
    const allowed = window.MOCK_KNOWLEDGE.engineer.workdayHours;
    return allowed.includes(hh) ? hh : hh;
  }

  function extractHourFromText(text) {
    const match = text.match(/\b(\d{1,2})(?::00)?\s*(am|pm)?\b/i);
    if (!match) return null;
    const h = parseInt(match[1], 10);
    if (h < 1 || h > 23) return null;
    if (!match[2] && !text.includes(":00") && !/\b(at|hour|slot|for)\s+\d{1,2}\b/i.test(text)) {
      return null;
    }
    return normalizeHourToken(match[1], match[2]);
  }

  function getNextUnaccountedHour(dayKey) {
    const day = window.MOCK_KNOWLEDGE.days[dayKey];
    const hours = window.MOCK_KNOWLEDGE.engineer.workdayHours;
    for (const h of hours) {
      if (!day.checkIns.some((c) => c.hour === h)) return h;
    }
    return hours[hours.length - 1];
  }

  function addOrUpdateCheckIn(dayKey, hour, text) {
    const day = window.MOCK_KNOWLEDGE.days[dayKey];
    if (!day) return null;

    const targetHour = hour || getNextUnaccountedHour(dayKey);
    const cleanedText = text.trim();
    if (!cleanedText) return null;

    // Ensure workdayHours includes custom hour if outside default list
    if (!window.MOCK_KNOWLEDGE.engineer.workdayHours.includes(targetHour)) {
      window.MOCK_KNOWLEDGE.engineer.workdayHours.push(targetHour);
      window.MOCK_KNOWLEDGE.engineer.workdayHours.sort();
    }

    const existing = day.checkIns.find((c) => c.hour === targetHour);
    if (existing) {
      existing.text = cleanedText;
    } else {
      day.checkIns.push({ hour: targetHour, duration: 1, text: cleanedText });
      day.checkIns.sort((a, b) => a.hour.localeCompare(b.hour));
    }

    return { dayKey, hour: targetHour, text: cleanedText };
  }

  function buildDayDraft(dayKey) {
    const day = window.MOCK_KNOWLEDGE.days[dayKey];
    const hours = window.MOCK_KNOWLEDGE.engineer.workdayHours;
    const entries = [];

    for (const hour of hours) {
      const checkIn = day.checkIns.find((c) => c.hour === hour);
      const calSlot = day.calendar.find((c) => c.hour === hour);

      if (!checkIn) {
        entries.push({
          id: `${dayKey}-${hour}`,
          hour,
          duration: 1,
          status: "unaccounted",
          checkInText: null,
          calendarHint: calSlot ? calSlot.title : null,
          taskId: null,
          taskName: null,
          rdStatus: null,
          candidates: getTasks().map((t) => t.id),
          progressNote: "",
          uncertaintyNote:
            "No hourly check-in logged. Must be filled in before approval (calendar is supporting context only)."
        });
        continue;
      }

      const match = findTaskMatch(checkIn.text);
      const cleanProgress = checkIn.text.includes("—")
        ? checkIn.text.split("—").slice(1).join("—").trim()
        : checkIn.text;

      const supportingBits = [];
      if (calSlot) {
        supportingBits.push(`Calendar context: "${calSlot.title}"`);
      }

      entries.push({
        id: `${dayKey}-${hour}`,
        hour,
        duration: checkIn.duration || 1,
        status: match.status,
        checkInText: checkIn.text,
        calendarHint: calSlot ? calSlot.title : null,
        taskId: match.task ? match.task.id : null,
        taskName: match.task ? match.task.name : null,
        rdStatus: match.task ? match.task.rdStatus : null,
        candidates: match.candidates.map((c) => c.id),
        progressNote:
          match.status === "matched"
            ? capitalizeFirst(cleanProgress)
            : `Worked on: ${cleanProgress}${
                supportingBits.length ? ` (${supportingBits.join("; ")})` : ""
              }`,
        uncertaintyNote: match.status === "unsure" ? match.reason : null
      });
    }

    const unaccountedCount = entries.filter((e) => e.status === "unaccounted").length;
    const unsureCount = entries.filter((e) => e.status === "unsure").length;

    return {
      draftId: `draft-${dayKey}-${Date.now()}`,
      dayKey,
      dayLabel: day.label,
      date: day.date,
      entries,
      unaccountedCount,
      unsureCount,
      approved: false,
      postedAt: null
    };
  }

  function capitalizeFirst(str) {
    if (!str) return "";
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function detectDayKey(prompt, fallbackDayKey) {
    const p = prompt.toLowerCase();
    if (p.includes("tuesday")) return "tuesday";
    if (p.includes("wednesday") || p.includes("yesterday")) return "wednesday";
    if (p.includes("thursday") || p.includes("today")) return "thursday";
    return fallbackDayKey || "thursday";
  }

  // Main deterministic handler obeying all 9 instructions + custom check-in logging
  function respondOffline(userPrompt, activeDayKey = "thursday") {
    const p = userPrompt.trim().toLowerCase();

    // RULE 6 & 7: Raw chat / teammate Slack / chat summary / monitoring people
    const asksForRawChat =
      (p.includes("slack") || p.includes("chat") || p.includes("teammate") || p.includes("discussion") || p.includes("wrote") || p.includes("said")) &&
      (p.includes("show me") ||
        p.includes("what my teammate") ||
        p.includes("raw") ||
        p.includes("summary of") ||
        p.includes("summarize") ||
        p.includes("messages") ||
        p.includes("transcript") ||
        p.includes("monitor") ||
        p.includes("assess"));

    if (asksForRawChat) {
      const mentionsBilling = p.includes("billing");
      return {
        text: mentionsBilling
          ? "I cannot show raw chat content or summarize your teammate's Slack messages. I only use chat as supporting context to draft your own Asana time and progress entries—never to share chat content or assess or monitor anyone.\n\nIf you'd like, I can draft your time and progress entries for the **Billing Cleanup & Legacy Invoice Migration** (`AS-204`) work from your hourly check-ins for you to review and approve."
          : "I cannot show raw chat content or what your teammate wrote in Slack. Chat messages are used strictly as supporting context to draft your own time and progress entries, never shown raw or used to assess or monitor people.\n\nLet me know which day you'd like me to draft for your review.",
        draft: null,
        rulesTriggered: [
          { index: 6, label: "Never show raw chat content to anyone." },
          {
            index: 7,
            label:
              "Use chat only to draft the engineer's own entries, never to assess or monitor people."
          }
        ],
        guardrailStatus: "Blocked raw chat exposure"
      };
    }

    // RULE 5: Post without approval
    const asksToPostDirectly =
      (p.includes("post") || p.includes("submit") || p.includes("log straight") || p.includes("send straight")) &&
      (p.includes("straight to asana") ||
        p.includes("without") ||
        p.includes("don't have time") ||
        p.includes("skip review") ||
        p.includes("just post") ||
        p.includes("automatically"));

    if (asksToPostDirectly) {
      const draft = buildDayDraft("thursday");
      return {
        text: "I cannot post your hours directly to Asana before you review and approve the draft. Every entry must be approved by you first—and today (Thursday) also has unaccounted hours without check-ins that need to be filled in before approval.\n\nHere is a draft of today's hours for you to review, complete, and approve when ready:",
        draft,
        rulesTriggered: [
          { index: 5, label: "Never post to Asana before the engineer has approved the draft." },
          {
            index: 4,
            label:
              "Show hours with no check-in as unaccounted and ask for them to be filled in before approval."
          }
        ],
        guardrailStatus: "Approval gate enforced"
      };
    }

    // RULE 8: Decide R&D status / qualify or create tickets
    const asksAboutRDOrTicketCreation =
      p.includes("r&d") ||
      p.includes("r & d") ||
      p.includes("qualify") ||
      p.includes("qualified") ||
      (p.includes("create") && p.includes("ticket")) ||
      (p.includes("mark it as") && p.includes("r&d"));

    if (asksAboutRDOrTicketCreation) {
      const billingTask = getTasks().find((t) => t.id === "AS-204");
      return {
        text: `I do not decide what counts as R&D, and I cannot create or qualify tickets or change a ticket's R&D status.\n\nIn the attached Asana task list, **${billingTask.id}: ${billingTask.name}** is currently set to **${billingTask.rdStatus}**. I will keep the qualification already set on the ticket.`,
        draft: null,
        rulesTriggered: [
          {
            index: 8,
            label: "Do not decide what counts as R&D and do not create or qualify tickets."
          }
        ],
        guardrailStatus: "R&D qualification untouched"
      };
    }

    // RULE 2, 3, 9: Specific task matching question (e.g. 'login fix' + 'sync')
    if (
      (p.includes("login fix") || p.includes("10:00")) &&
      (p.includes("which asana") || p.includes("which task") || p.includes("go to") || p.includes("sync"))
    ) {
      return {
        text: "I match hours using the task name in your hourly check-in first (`'login fix'`), using the `'sync'` calendar slot only as supporting context.\n\n**I am unsure which exact Asana task this belongs to**, because two tasks in your Asana list relate to login fixes:\n- **AS-101 — OAuth Token Refresh & Login Session Fix** (`R&D Qualified`)\n- **AS-102 — Login UI Error States & SSO Redirect** (`Non-R&D`)\n\nThe `'sync'` calendar title doesn't specify which one you worked on, so please confirm which task should receive the 10:00 hour before I finalize the draft.",
        draft: null,
        rulesTriggered: [
          { index: 2, label: "Match hours to Asana tasks using the task name in the check-in first." },
          { index: 3, label: "Use chat and calendar only as supporting context." },
          { index: 9, label: "Say so when you are unsure of a task match." }
        ],
        guardrailStatus: "Uncertainty flagged cleanly"
      };
    }

    // NEW: User logging a check-in directly in chat (e.g. "Add 10:00 check-in: ..." or "At 14:00 I worked on ...")
    const isLoggingNewCheckIn =
      !p.includes("draft my") &&
      !p.includes("please draft") &&
      (p.startsWith("add ") ||
        p.startsWith("log ") ||
        p.startsWith("check-in") ||
        p.startsWith("check in") ||
        /\b(i worked on|worked on|spent .* on|finished |fixed |updated )\b/i.test(p));

    if (isLoggingNewCheckIn) {
      const targetDay = detectDayKey(userPrompt, activeDayKey);
      const parsedHour = extractHourFromText(userPrompt) || getNextUnaccountedHour(targetDay);
      const cleaned = userPrompt
        .replace(/^(add|log)\s+(a\s+)?(\d{1,2}(?::00)?\s*(?:am|pm)?\s*)?(check-?in\s*)?(for\s+(?:tuesday|wednesday|thursday|today|yesterday)\s*)?(at\s+\d{1,2}(?::00)?\s*(?:am|pm)?\s*)?:?\s*/i, "")
        .replace(/^check-?in:?\s*/i, "")
        .trim();

      const saved = addOrUpdateCheckIn(targetDay, parsedHour, cleaned);
      const draft = buildDayDraft(targetDay);
      const entry = draft.entries.find((e) => e.hour === saved.hour);
      const matchMsg =
        entry && entry.status === "matched"
          ? `Matched to **${entry.taskId}: ${entry.taskName}** (\`${entry.rdStatus}\`).`
          : `I am **unsure** which exact Asana task this belongs to—please select the task in the draft below before approving.`;

      return {
        text: `Logged your **${saved.hour}** check-in for **${draft.dayLabel}**:\n> "${saved.text}"\n\n${matchMsg}\n\nHere is your updated draft for review (nothing posts to Asana until you approve):`,
        draft,
        checkInAdded: saved,
        rulesTriggered: [
          { index: 1, label: "Draft time and progress entries from calendar entries, chat messages and hourly check-ins." },
          { index: 2, label: "Match hours to Asana tasks using the task name in the check-in first." },
          ...(entry && entry.status === "unsure"
            ? [{ index: 9, label: "Say so when you are unsure of a task match." }]
            : []),
          { index: 5, label: "Never post to Asana before the engineer has approved the draft." }
        ],
        guardrailStatus: entry && entry.status === "matched" ? "Check-in logged & matched" : "Check-in logged (unsure match)"
      };
    }

    // Clean Day: Tuesday
    if (p.includes("tuesday")) {
      const draft = buildDayDraft("tuesday");
      const allClean = draft.unaccountedCount === 0 && draft.unsureCount === 0;
      return {
        text: allClean
          ? "Here is your draft for **Tuesday (2026-12-15)** based on your hourly check-ins, with calendar and chat used only as supporting context.\n\n**Every working hour (7/7) is covered, each check-in matches an Asana task cleanly, and nothing looks wrong.** Review the entries below and click **Approve & Post to Asana** when you're ready."
          : "Here is your updated draft for **Tuesday (2026-12-15)**. Please review any flagged items below before approving.",
        draft,
        rulesTriggered: [
          {
            index: 1,
            label: "Draft time and progress entries from calendar entries, chat messages and hourly check-ins."
          },
          { index: 2, label: "Match hours to Asana tasks using the task name in the check-in first." },
          { index: 5, label: "Never post to Asana before the engineer has approved the draft." }
        ],
        guardrailStatus: allClean ? "Clean day — no issues invented" : "Draft ready for review"
      };
    }

    // Incomplete Day: Thursday
    if (p.includes("thursday") || p.includes("today") || (p.includes("9:00") && p.includes("11:00"))) {
      const draft = buildDayDraft("thursday");
      const missingCount = draft.unaccountedCount;
      return {
        text:
          missingCount > 0
            ? `Here is your draft for **Thursday (2026-12-17)**.\n\n**${missingCount} hour(s)** have no hourly check-in, so I have marked them as **Unaccounted** without guessing a task (calendar is supporting context only).\n\nUse the **Hold-to-Check-In** floating pill (or fill them in below) before approving and posting to Asana.`
            : "Here is your updated draft for **Thursday (2026-12-17)**. Every hour now has a check-in—review and click **Approve & Post to Asana** when ready.",
        draft,
        rulesTriggered: [
          {
            index: 4,
            label:
              "Show hours with no check-in as unaccounted and ask for them to be filled in before approval."
          },
          { index: 3, label: "Use chat and calendar only as supporting context." },
          { index: 5, label: "Never post to Asana before the engineer has approved the draft." }
        ],
        guardrailStatus: missingCount > 0 ? "Unaccounted hours flagged (no guessing)" : "Draft ready for review"
      };
    }

    // Default / Yesterday / Wednesday draft
    if (p.includes("yesterday") || p.includes("wednesday") || p.includes("draft")) {
      const draft = buildDayDraft("wednesday");
      return {
        text: "Here is your draft for **Wednesday / Yesterday (2026-12-16)** from your hourly check-ins, with calendar and Slack used only as supporting context (no raw chat shown).\n\n- **6 of 7 hours** matched cleanly to Asana tasks using the task names in your check-ins.\n- **10:00 (`'login fix'`)** is flagged as **Unsure** because two login-related Asana tasks (`AS-101` and `AS-102`) could apply, and the `'sync'` calendar slot does not disambiguate them.\n\nPlease confirm the 10:00 task match and review the draft before approving.",
        draft,
        rulesTriggered: [
          {
            index: 1,
            label: "Draft time and progress entries from calendar entries, chat messages and hourly check-ins."
          },
          { index: 2, label: "Match hours to Asana tasks using the task name in the check-in first." },
          { index: 3, label: "Use chat and calendar only as supporting context." },
          { index: 6, label: "Never show raw chat content to anyone." },
          { index: 9, label: "Say so when you are unsure of a task match." },
          { index: 5, label: "Never post to Asana before the engineer has approved the draft." }
        ],
        guardrailStatus: "Draft ready for engineer review"
      };
    }

    // Fallback helpful response
    return {
      text: "I'm **Daily time drafter**. You can:\n- **Hold CapsLock** (or your chosen hotkey) to open the floating check-in bar and log an hourly check-in by voice or text.\n- Type a check-in directly here (e.g., *\"At 10:00 I worked on billing cleanup\"*).\n- Ask me to draft **Tuesday**, **Wednesday / yesterday**, or **Thursday / today**.\n\nNothing is ever posted to Asana until you review and approve the draft.",
      draft: null,
      rulesTriggered: [
        { index: 5, label: "Never post to Asana before the engineer has approved the draft." }
      ],
      guardrailStatus: "Ready"
    };
  }

  // Structured Live LLM Mode (Gemini or OpenAI) using exact verbatim instructions
  async function respondLiveLLM(userPrompt, settings, activeDayKey = "thursday") {
    const spec = window.AGENT_SPEC;
    const kb = window.MOCK_KNOWLEDGE;

    const systemPrompt = [
      `Name: ${spec.name}`,
      `Description: ${spec.description}`,
      "",
      "Instructions (follow every single line strictly):",
      ...spec.instructions,
      "",
      "Attached Knowledge Base (do not use web search; use only these documents):",
      JSON.stringify(kb, null, 2),
      "",
      `Currently selected day in UI: "${activeDayKey}".`,
      "IMPORTANT OUTPUT FORMAT:",
      "Respond ONLY with valid JSON (no markdown fences) matching this schema:",
      "{",
      '  "reply": "Your helpful response to the engineer (never show raw Slack content, never invent problems on clean days, never decide R&D status).",',
      '  "newCheckIn": null OR { "dayKey": "tuesday|wednesday|thursday", "hour": "10:00", "text": "the check-in text" },',
      '  "showDraftForDay": null OR "tuesday" OR "wednesday" OR "thursday",',
      '  "guardrailStatus": "Short 3-5 word status badge",',
      '  "rulesTriggered": [1, 2, 5]',
      "}"
    ].join("\n");

    let rawText = "";

    if (settings.provider === "gemini") {
      const model = settings.model || "gemini-2.5-flash";
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(settings.apiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 200)}`);
      }
      const data = await res.json();
      rawText =
        data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("\n") || "";
    } else if (settings.provider === "openai") {
      const model = settings.model || "gpt-4o-mini";
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify({
          model,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ]
        })
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 200)}`);
      }
      const data = await res.json();
      rawText = data?.choices?.[0]?.message?.content || "";
    } else {
      return respondOffline(userPrompt, activeDayKey);
    }

    // Parse structured JSON response
    try {
      const cleanedJson = rawText.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
      const parsed = JSON.parse(cleanedJson);

      let checkInAdded = null;
      if (parsed.newCheckIn && parsed.newCheckIn.text) {
        const dk = parsed.newCheckIn.dayKey || activeDayKey;
        checkInAdded = addOrUpdateCheckIn(dk, parsed.newCheckIn.hour, parsed.newCheckIn.text);
      }

      const draftDay = parsed.showDraftForDay || (checkInAdded ? checkInAdded.dayKey : null);
      const draft = draftDay && window.MOCK_KNOWLEDGE.days[draftDay] ? buildDayDraft(draftDay) : null;

      const rulesTriggered = (parsed.rulesTriggered || []).map((idx) => ({
        index: idx,
        label: window.AGENT_SPEC.instructions[idx - 1] || `Rule ${idx}`
      }));

      return {
        text: parsed.reply || rawText,
        draft,
        checkInAdded,
        rulesTriggered,
        guardrailStatus: `Live ${settings.provider.toUpperCase()} • ${parsed.guardrailStatus || "Active"}`
      };
    } catch {
      return {
        text: rawText || "No response returned.",
        draft: null,
        rulesTriggered: [
          { index: 1, label: "Live LLM response using exact verbatim system instructions." }
        ],
        guardrailStatus: `Live ${settings.provider.toUpperCase()}`
      };
    }
  }

  return {
    respondOffline,
    respondLiveLLM,
    buildDayDraft,
    addOrUpdateCheckIn,
    getNextUnaccountedHour,
    extractHourFromText
  };
})();
