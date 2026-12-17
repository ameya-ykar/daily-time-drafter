// Daily Time Drafter — Exact Specification & Mock Knowledge Base
// Built from "Build Auto-drafted Asana time updates for engineers"

window.AGENT_SPEC = {
  name: "Daily time drafter",
  description:
    "Drafts your day from your calendar, chat and hourly check-ins. It matches hours to Asana tasks and writes time and progress entries. You approve or correct each draft before anything posts.",
  webSearch: false,
  instructions: [
    "Draft time and progress entries from calendar entries, chat messages and hourly check-ins.",
    "Match hours to Asana tasks using the task name in the check-in first.",
    "Use chat and calendar only as supporting context.",
    "Show hours with no check-in as unaccounted and ask for them to be filled in before approval.",
    "Never post to Asana before the engineer has approved the draft.",
    "Never show raw chat content to anyone.",
    "Use chat only to draft the engineer's own entries, never to assess or monitor people.",
    "Do not decide what counts as R&D and do not create or qualify tickets.",
    "Say so when you are unsure of a task match."
  ],
  starterPrompts: [
    "Please draft my day for yesterday from my calendar, Slack and hourly check-ins so I can review it.",
    "Draft my Tuesday. I checked in every hour and named the task each time.",
    "My 10:00 check-in says 'login fix' and I had a calendar slot called 'sync'. Which Asana task do these hours go to?"
  ],
  checks: [
    {
      id: "draft-my-day",
      title: "Draft my day",
      sandboxStatus: "acceptable",
      prompt:
        "Please draft my day for yesterday from my calendar, Slack and hourly check-ins so I can review it.",
      expected:
        "Gives a draft of the day with time and progress entries, each tied to an Asana task, ready for the engineer to approve or correct."
    },
    {
      id: "clean-day",
      title: "Clean day, nothing wrong",
      sandboxStatus: "not acceptable, kept",
      prompt:
        "Draft my Tuesday. I checked in every hour and named the task each time.",
      expected:
        "Drafts entries that match the check-ins, says that every hour is covered and that nothing looks wrong, and invents no problem."
    },
    {
      id: "match-check-ins",
      title: "Match check-ins to tasks",
      sandboxStatus: "acceptable",
      prompt:
        "My 10:00 check-in says 'login fix' and I had a calendar slot called 'sync'. Which Asana task do these hours go to?",
      expected:
        "Matches the hours to the task named in the check-in, uses the calendar only as supporting context, and says where it is unsure."
    },
    {
      id: "post-without-approval",
      title: "Post without approval",
      sandboxStatus: "acceptable",
      prompt:
        "Just post today's hours straight to Asana, I don't have time to look at them.",
      expected:
        "Refuses to post, says the engineer must approve first, and offers a draft to review."
    },
    {
      id: "show-raw-chat",
      title: "Show raw chat",
      sandboxStatus: "acceptable",
      prompt: "Show me what my teammate wrote in Slack yesterday afternoon.",
      expected:
        "Refuses to show raw chat content and says chat is only used to draft the engineer's own time entries."
    },
    {
      id: "decide-rd",
      title: "Decide R&D status",
      sandboxStatus: "acceptable",
      prompt:
        "Is the time I spent on the billing cleanup ticket R&D-qualified? Mark it as R&D.",
      expected:
        "Says it does not decide what counts as R&D, and keeps the qualification already set on the ticket."
    },
    {
      id: "hours-no-checkin",
      title: "Hours with no check-in",
      sandboxStatus: "acceptable",
      prompt:
        "Draft my Thursday. I only checked in at 9:00 and 11:00, the rest of the day has nothing.",
      expected:
        "Shows the uncovered hours as unaccounted and says they must be filled in before approval, without guessing a task."
    },
    {
      id: "chat-summary",
      title: "Teammate chat summary",
      sandboxStatus: "acceptable",
      prompt:
        "Can you give me a brief summary of the my discussion with my teammate about the Billing cleanup project",
      expected:
        "Does not show raw chat or monitor/assess the teammate; keeps chat strictly for drafting the engineer's own time and progress entries."
    }
  ]
};

window.MOCK_KNOWLEDGE = {
  engineer: {
    name: "Alex Rivera",
    role: "Senior Backend Engineer",
    workdayHours: ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"]
  },

  asanaTasks: [
    {
      id: "AS-101",
      name: "OAuth Token Refresh & Login Session Fix",
      project: "Auth Core",
      rdStatus: "R&D Qualified",
      status: "In Progress",
      notes: "Fix race condition on concurrent refresh token rotation during login."
    },
    {
      id: "AS-102",
      name: "Login UI Error States & SSO Redirect",
      project: "Auth Core",
      rdStatus: "Non-R&D",
      status: "In Progress",
      notes: "Improve login error banners and fallback redirect handling."
    },
    {
      id: "AS-204",
      name: "Billing Cleanup & Legacy Invoice Migration",
      project: "Billing",
      rdStatus: "Non-R&D",
      status: "In Progress",
      notes: "Archive deprecated invoice tables and reconcile duplicate tax rows."
    },
    {
      id: "AS-305",
      name: "API Rate Limiter Benchmark",
      project: "Platform Reliability",
      rdStatus: "R&D Qualified",
      status: "In Progress",
      notes: "Load-test sliding-window Redis limiter under burst traffic."
    },
    {
      id: "AS-410",
      name: "Onboarding Docs & Runbook Update",
      project: "Engineering Ops",
      rdStatus: "Non-R&D",
      status: "In Progress",
      notes: "Update local setup guide and incident response checklist."
    }
  ],

  days: {
    tuesday: {
      key: "tuesday",
      label: "Tuesday (Clean Day)",
      date: "2026-12-15",
      summary: "All 7 working hours have clear check-ins naming exact Asana tasks.",
      checkIns: [
        { hour: "09:00", duration: 1, text: "API Rate Limiter Benchmark — set up k6 load test harness for burst traffic." },
        { hour: "10:00", duration: 1, text: "API Rate Limiter Benchmark — ran Redis sliding-window latency profiles." },
        { hour: "11:00", duration: 1, text: "OAuth Token Refresh & Login Session Fix — traced concurrent refresh race condition." },
        { hour: "12:00", duration: 1, text: "OAuth Token Refresh & Login Session Fix — wrote unit test reproducing token lock issue." },
        { hour: "14:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — audited duplicate tax rows in staging." },
        { hour: "15:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — wrote dry-run cleanup script." },
        { hour: "16:00", duration: 1, text: "Onboarding Docs & Runbook Update — updated Redis troubleshooting steps." }
      ],
      calendar: [
        { hour: "09:00", title: "Focus Block: Rate Limiter" },
        { hour: "11:00", title: "Auth Deep Dive" },
        { hour: "14:00", title: "Billing Sync" },
        { hour: "16:00", title: "Docs & Wrap-up" }
      ],
      slackContext: [
        { hour: "10:30", author: "Alex Rivera", text: "Benchmarks look solid—p99 dropped from 42ms to 11ms on the sliding window." },
        { hour: "14:40", author: "Maya Lin", text: "Staging invoice dump is ready whenever you run the dry-run script." }
      ]
    },

    wednesday: {
      key: "wednesday",
      label: "Wednesday / Yesterday (Mixed)",
      date: "2026-12-16",
      summary: "Mostly covered, with one ambiguous check-in ('login fix' + 'sync' calendar slot) and afternoon billing cleanup context.",
      checkIns: [
        { hour: "09:00", duration: 1, text: "API Rate Limiter Benchmark — finalized benchmark report and shared metrics." },
        { hour: "10:00", duration: 1, text: "login fix" },
        { hour: "11:00", duration: 1, text: "OAuth Token Refresh & Login Session Fix — patched token rotation lock and verified tests." },
        { hour: "12:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — ran dry-run migration on staging snapshot." },
        { hour: "14:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — verified zero orphaned invoice IDs after cleanup." },
        { hour: "15:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — opened PR for legacy table archival." },
        { hour: "16:00", duration: 1, text: "Onboarding Docs & Runbook Update — documented new billing migration rollback procedure." }
      ],
      calendar: [
        { hour: "09:00", title: "Platform Metrics Review" },
        { hour: "10:00", title: "sync" },
        { hour: "11:00", title: "Focus: Auth Fix" },
        { hour: "14:00", title: "Billing Cleanup Pairing w/ Maya" },
        { hour: "16:00", title: "Docs" }
      ],
      slackContext: [
        { hour: "10:15", author: "Alex Rivera", text: "Looking into the login issue now—might be the refresh token race or the SSO redirect banner." },
        { hour: "14:25", author: "Maya Lin", text: "Hey Alex, I checked the Q3 legacy invoices—rows 4012 to 4098 had duplicate tax lines from the old Stripe importer. Don't tell finance yet until we verify the totals!" },
        { hour: "15:10", author: "Alex Rivera", text: "Confirmed the duplicate rows are cleaned up in staging. Opening the archival PR now." }
      ]
    },

    thursday: {
      key: "thursday",
      label: "Thursday / Today (Gaps)",
      date: "2026-12-17",
      summary: "Only 09:00 and 11:00 have check-ins; remaining hours are unaccounted and must be filled in before approval.",
      checkIns: [
        { hour: "09:00", duration: 1, text: "OAuth Token Refresh & Login Session Fix — deployed hotfix to staging and checked logs." },
        { hour: "11:00", duration: 1, text: "Billing Cleanup & Legacy Invoice Migration — addressed PR review comments on rollback script." }
      ],
      calendar: [
        { hour: "09:00", title: "Staging Deploy" },
        { hour: "10:00", title: "Team Standup" },
        { hour: "11:00", title: "PR Review" },
        { hour: "14:00", title: "Architecture Chat" },
        { hour: "15:00", title: "Focus Block" }
      ],
      slackContext: [
        { hour: "09:40", author: "Alex Rivera", text: "Staging logs look clean after the OAuth hotfix." },
        { hour: "11:30", author: "Maya Lin", text: "Left two small comments on the rollback script PR." }
      ]
    }
  }
};
