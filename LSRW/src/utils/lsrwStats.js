/** LSRW stats derived from real user activity (history, practice attempts, Interview profile). */

export const PRACTICE_GRID_TOTAL = 36; // 4 skills × 3 levels × 3 tests
export const BADGE_TOTAL = 12; // 4 skills × 3 difficulties

const BADGE_DEFS = [
  { skill: "Listening", difficulty: "Easy" },
  { skill: "Listening", difficulty: "Medium" },
  { skill: "Listening", difficulty: "Hard" },
  { skill: "Speaking", difficulty: "Easy" },
  { skill: "Speaking", difficulty: "Medium" },
  { skill: "Speaking", difficulty: "Hard" },
  { skill: "Reading", difficulty: "Easy" },
  { skill: "Reading", difficulty: "Medium" },
  { skill: "Reading", difficulty: "Hard" },
  { skill: "Writing", difficulty: "Easy" },
  { skill: "Writing", difficulty: "Medium" },
  { skill: "Writing", difficulty: "Hard" },
];

export function isBadgeUnlocked(skill, difficulty, attemptsData) {
  const idPrefix = skill.charAt(0);
  const levelPrefix = difficulty.charAt(0);
  const t1 = attemptsData[`${idPrefix}_${levelPrefix}_01`] || 0;
  const t2 = attemptsData[`${idPrefix}_${levelPrefix}_02`] || 0;
  const t3 = attemptsData[`${idPrefix}_${levelPrefix}_03`] || 0;
  return t1 >= 1 && t2 >= 1 && t3 >= 1;
}

export function countUnlockedBadges(attemptsData = {}) {
  return BADGE_DEFS.filter((b) =>
    isBadgeUnlocked(b.skill, b.difficulty, attemptsData)
  ).length;
}

export function countPracticeCompleted(attemptsData = {}) {
  return Object.values(attemptsData).filter((n) => Number(n) >= 1).length;
}

export function loadPracticeAttempts() {
  try {
    const saved = localStorage.getItem("lsrw_practice_attempts");
    return saved ? JSON.parse(saved) : {};
  } catch {
    return {};
  }
}

export function computeTotalPoints(history = []) {
  return (history || []).reduce(
    (acc, curr) => acc + Math.round((curr.overallScore || 0) * 10),
    0
  );
}

/** Consecutive calendar days with assessment activity (history + optional extra dates). */
export function computeActivityStreak(history = []) {
  const daySet = new Set();
  for (const record of history || []) {
    const raw = record?.studentInfo?.date || record?.date;
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    daySet.add(d.toISOString().slice(0, 10));
  }

  if (daySet.size === 0) return 0;

  const sorted = [...daySet].sort();
  let best = 1;
  let current = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = new Date(sorted[i - 1]);
    const cur = new Date(sorted[i]);
    const diffDays = Math.round((cur - prev) / (1000 * 60 * 60 * 24));
    if (diffDays === 1) {
      current += 1;
      best = Math.max(best, current);
    } else if (diffDays > 1) {
      current = 1;
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const last = sorted[sorted.length - 1];
  const daysSinceLast = Math.round(
    (new Date(today) - new Date(last)) / (1000 * 60 * 60 * 24)
  );
  if (daysSinceLast > 1) return 0;
  return current;
}

export function profileCompletionPercent(interviewUser) {
  if (!interviewUser) return 0;
  const fields = [
    interviewUser.name,
    interviewUser.email,
    interviewUser.phone,
    interviewUser.college_name,
    interviewUser.branch,
    interviewUser.domain,
    interviewUser.year,
    interviewUser.register_no,
    interviewUser.photo,
  ];
  const filled = fields.filter((f) => f != null && String(f).trim() !== "").length;
  return Math.round((filled / fields.length) * 100);
}

export function displayName(user, userName) {
  if (user?.name) return user.name;
  if (user?.firstName) {
    return `${user.firstName}${user.lastName ? ` ${user.lastName}` : ""}`.trim();
  }
  return userName || "Candidate";
}

export function planLabel(planId) {
  const id = Number(planId);
  const map = {
    1: "Mock Starter",
    2: "ATS Pro",
    3: "Proctor Elite",
    4: "Ultimate",
  };
  return map[id] || "Interview.AI Learner";
}

/** Map API row (with report JSON) into history report shape. */
export function reportFromApiAttempt(row) {
  if (!row) return null;
  let report = row.report;
  if (typeof report === "string") {
    try {
      report = JSON.parse(report);
    } catch {
      report = null;
    }
  }
  if (report?.sectionScores) {
    if (!report.studentInfo) {
      report.studentInfo = {
        name: row.user_name || "Candidate",
        attemptId: row.attempt_id,
        date: row.created_at,
      };
    }
    return report;
  }
  const sectionScores =
    typeof row.section_scores === "string"
      ? JSON.parse(row.section_scores)
      : row.section_scores || {};
  return {
    studentInfo: {
      name: row.user_name || "Candidate",
      attemptId: row.attempt_id,
      date: row.created_at,
    },
    sectionScores: {
      listening: sectionScores.listening ?? 0,
      speaking: sectionScores.speaking ?? 0,
      reading: sectionScores.reading ?? 0,
      writing: sectionScores.writing ?? 0,
    },
    overallScore: Number(row.overall_score) || 0,
    feedback: {},
    insights: [],
  };
}

export function mergeHistoryRecords(local = [], remote = []) {
  const byId = new Map();
  for (const r of local || []) {
    const id = r?.studentInfo?.attemptId;
    if (id) byId.set(id, r);
  }
  for (const row of remote || []) {
    const mapped = reportFromApiAttempt(row);
    const id = mapped?.studentInfo?.attemptId;
    if (id) byId.set(id, mapped);
  }
  return [...byId.values()].sort((a, b) => {
    const da = new Date(a?.studentInfo?.date || 0).getTime();
    const db = new Date(b?.studentInfo?.date || 0).getTime();
    return db - da;
  });
}
