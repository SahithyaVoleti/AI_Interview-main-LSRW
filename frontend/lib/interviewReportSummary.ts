export type InterviewEvaluation = {
  type?: string;
  question?: string;
  answer?: string;
  verbatim_transcript?: string;
  feedback?: string;
  score?: number;
  fluency?: number;
};

export type InterviewReportPayload = {
  score?: number;
  proctor_score?: number;
  total_questions?: number;
  session_status?: string;
  plan_name?: string;
  evaluations?: InterviewEvaluation[];
  violations?: { type?: string; message?: string; severity?: string }[];
  evidence_b64?: unknown[];
  main_violation_b64?: { label?: string; b64?: string } | null;
};

export type ModuleRow = {
  module: string;
  avgScore: number;
  count: number;
  band: string;
  sampleFeedback: string;
};

const BANDS = [
  { min: 8, label: 'Strong' },
  { min: 6.5, label: 'Good' },
  { min: 5, label: 'Average' },
  { min: 3, label: 'Needs improvement' },
  { min: 0, label: 'Critical' },
];

export function scoreBand(score10: number): string {
  for (const b of BANDS) {
    if (score10 >= b.min) return b.label;
  }
  return 'Not attempted';
}

export function formatModuleName(raw?: string): string {
  return (raw || 'General')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function buildModuleRows(evals: InterviewEvaluation[]): ModuleRow[] {
  const map = new Map<string, { scores: number[]; feedback: string }>();
  for (const e of evals) {
    const key = formatModuleName(e.type);
    const entry = map.get(key) || { scores: [], feedback: '' };
    entry.scores.push(Number(e.score) || 0);
    if (e.feedback && !entry.feedback) entry.feedback = e.feedback;
    map.set(key, entry);
  }
  return Array.from(map.entries())
    .map(([module, { scores, feedback }]) => {
      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
      return {
        module,
        avgScore: Math.round(avg * 10) / 10,
        count: scores.length,
        band: scoreBand(avg),
        sampleFeedback: feedback || 'See full PDF for round-by-round feedback.',
      };
    })
    .sort((a, b) => b.avgScore - a.avgScore);
}

export function avgFluency(evals: InterviewEvaluation[]): number {
  if (!evals.length) return 0;
  const sum = evals.reduce((a, e) => a + (Number(e.fluency) || Number(e.score) || 0), 0);
  return Math.round((sum / evals.length) * 10) / 10;
}

export function avgTechnical(evals: InterviewEvaluation[]): number {
  if (!evals.length) return 0;
  const sum = evals.reduce((a, e) => a + (Number(e.score) || 0), 0);
  return Math.round((sum / evals.length) * 10) / 10;
}

export function hiringStatus(data: InterviewReportPayload): {
  label: string;
  tone: 'success' | 'danger' | 'warning';
  explanation: string;
} {
  const terminated =
    data.session_status === 'terminated' ||
    (Array.isArray(data.violations) &&
      data.violations.some((v) => String(v.severity || '').toUpperCase() === 'CRITICAL'));
  const integrity = Number(data.proctor_score ?? 100);
  const score = Number(data.score ?? 0);

  if (terminated || integrity < 50) {
    return {
      label: 'Not recommended — integrity concern',
      tone: 'danger',
      explanation:
        'Proctoring logged critical violations (e.g. tab switch, device in frame, identity mismatch). Review the incident log in your PDF.',
    };
  }
  if (score >= 85) {
    return {
      label: 'Strong hire signal',
      tone: 'success',
      explanation: 'High overall performance across interview rounds with acceptable integrity score.',
    };
  }
  if (score >= 55) {
    return {
      label: 'Recommended for further review',
      tone: 'success',
      explanation: 'Meets baseline expectations. Recruiters should review module breakdown and transcripts.',
    };
  }
  return {
    label: 'Gaps identified',
    tone: 'warning',
    explanation: 'Overall score is below the passing bar. Focus on weak modules listed below.',
  };
}

export const REPORT_FIELD_GUIDE = [
  {
    field: 'Overall score',
    meaning: 'Percentage average of all scored interview answers and coding submissions (each scored 0–10).',
  },
  {
    field: 'Technical accuracy',
    meaning: 'Average factual correctness of verbal answers — how well responses addressed each question.',
  },
  {
    field: 'Communication',
    meaning: 'Fluency and clarity of spoken answers (pace, structure, articulation).',
  },
  {
    field: 'Trust / integrity',
    meaning: 'Proctoring trust score (100% = no significant flags). Drops when unusual activity is detected.',
  },
  {
    field: 'Module breakdown',
    meaning: 'Average score per interview round type (e.g. resume, technical, behavioral).',
  },
];
