'use client';

import React from 'react';
import {
  REPORT_FIELD_GUIDE,
  InterviewReportPayload,
  avgFluency,
  avgTechnical,
  buildModuleRows,
  hiringStatus,
} from '@/lib/interviewReportSummary';
import { Shield, BarChart3, MessageSquare, Brain, AlertTriangle } from 'lucide-react';

type Props = {
  data: InterviewReportPayload;
  variant?: 'success' | 'terminated';
};

export default function InterviewReportSummary({ data, variant = 'success' }: Props) {
  const evals = data.evaluations || [];
  const modules = buildModuleRows(evals);
  const status = hiringStatus(data);
  const tech = avgTechnical(evals);
  const comm = avgFluency(evals);
  const integrity = Math.round(Number(data.proctor_score ?? 100));
  const overall = Number(data.score ?? 0);

  return (
    <div className="w-full max-w-3xl mx-auto text-left space-y-6">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <MetricCard
          icon={<BarChart3 size={18} />}
          label="Overall score"
          value={`${overall}%`}
          hint="All rounds combined (0–100%)"
          accent="text-indigo-600"
        />
        <MetricCard
          icon={<Brain size={18} />}
          label="Technical accuracy"
          value={`${tech}/10`}
          hint="Answer correctness average"
          accent="text-blue-600"
        />
        <MetricCard
          icon={<MessageSquare size={18} />}
          label="Communication"
          value={`${comm}/10`}
          hint="Fluency & clarity"
          accent="text-violet-600"
        />
        <MetricCard
          icon={<Shield size={18} />}
          label="Integrity"
          value={`${integrity}%`}
          hint="Proctoring trust score"
          accent={integrity >= 80 ? 'text-emerald-600' : 'text-amber-600'}
        />
      </div>

      <div
        className={`rounded-2xl border p-4 ${
          status.tone === 'danger'
            ? 'border-red-200 bg-red-50 dark:bg-red-950/20'
            : status.tone === 'warning'
              ? 'border-amber-200 bg-amber-50 dark:bg-amber-950/20'
              : 'border-emerald-200 bg-emerald-50 dark:bg-emerald-950/20'
        }`}
      >
        <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Hiring signal</p>
        <p
          className={`text-lg font-black ${
            status.tone === 'danger'
              ? 'text-red-700'
              : status.tone === 'warning'
                ? 'text-amber-700'
                : 'text-emerald-700'
          }`}
        >
          {status.label}
        </p>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">{status.explanation}</p>
      </div>

      {modules.length > 0 && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900/40">
          <div className="px-4 py-3 bg-slate-900 text-white">
            <h3 className="text-xs font-black uppercase tracking-widest">Performance by module</h3>
            <p className="text-[11px] text-slate-300 mt-0.5">Average score and recruiter note per interview round type</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 text-[10px] uppercase tracking-wider text-slate-500">
                  <th className="text-left px-4 py-2 font-bold">Module</th>
                  <th className="text-left px-4 py-2 font-bold">Avg score</th>
                  <th className="text-left px-4 py-2 font-bold">Rounds</th>
                  <th className="text-left px-4 py-2 font-bold">Rating</th>
                  <th className="text-left px-4 py-2 font-bold hidden sm:table-cell">Feedback summary</th>
                </tr>
              </thead>
              <tbody>
                {modules.map((row) => (
                  <tr key={row.module} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-100">{row.module}</td>
                    <td className="px-4 py-3 font-black text-indigo-600">{row.avgScore}/10</td>
                    <td className="px-4 py-3 text-slate-600">{row.count}</td>
                    <td className="px-4 py-3">
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600">
                        {row.band}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600 text-xs leading-relaxed hidden sm:table-cell line-clamp-2">
                      {row.sampleFeedback}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        <div className="px-4 py-3 bg-indigo-600 text-white flex items-center gap-2">
          <AlertTriangle size={16} />
          <div>
            <h3 className="text-xs font-black uppercase tracking-widest">How to read your report</h3>
            <p className="text-[11px] text-indigo-100">Field definitions (also included in the PDF download)</p>
          </div>
        </div>
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {REPORT_FIELD_GUIDE.map((item) => (
            <li key={item.field} className="px-4 py-3">
              <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{item.field}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">{item.meaning}</p>
            </li>
          ))}
        </ul>
      </section>

      {variant === 'terminated' && Array.isArray(data.violations) && data.violations.length > 0 && (
        <section className="rounded-2xl border border-red-200 overflow-hidden">
          <div className="px-4 py-3 bg-red-600 text-white">
            <h3 className="text-xs font-black uppercase tracking-widest">Integrity incidents logged</h3>
          </div>
          <ul className="max-h-48 overflow-y-auto divide-y divide-red-100">
            {data.violations.slice(0, 12).map((v, i) => (
              <li key={i} className="px-4 py-2 text-xs text-slate-700 dark:text-slate-300">
                <span className="font-bold text-red-600">{v.severity || 'MEDIUM'}</span>
                {' · '}
                {(v.type || 'event').replace(/_/g, ' ')} — {v.message || 'No description'}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(data.main_violation_b64?.b64 ||
        (Array.isArray(data.evidence_b64) &&
          (data.evidence_b64 as { b64?: string }[]).some((e) => e.b64))) && (
        <section className="rounded-2xl border border-red-200 overflow-hidden">
          <div className="px-4 py-3 bg-red-600 text-white">
            <h3 className="text-xs font-black uppercase tracking-widest">Primary violation evidence</h3>
            <p className="text-[11px] text-red-100 mt-0.5">Main captured frame for the highest-severity incident</p>
          </div>
          <div className="p-4 bg-slate-50 dark:bg-slate-900/40">
            {data.main_violation_b64?.b64 ? (
              <div className="rounded-xl border border-red-100 overflow-hidden">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`data:image/jpeg;base64,${data.main_violation_b64.b64}`}
                  alt={data.main_violation_b64.label || 'Primary violation'}
                  className="w-full max-h-80 object-contain bg-black/5"
                />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 p-3 leading-relaxed">
                  {data.main_violation_b64.label || 'Primary violation frame'}
                </p>
              </div>
            ) : null}
            {Array.isArray(data.evidence_b64) && data.evidence_b64.length > 1 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
                {(data.evidence_b64 as { label?: string; b64?: string }[])
                  .filter((item) => item.b64 && item.b64 !== data.main_violation_b64?.b64)
                  .slice(0, 6)
                  .map((item, idx) => (
                    <div key={idx} className="rounded-xl border border-red-100 overflow-hidden bg-white dark:bg-slate-900">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`data:image/jpeg;base64,${item.b64}`}
                        alt={item.label || `Evidence ${idx + 1}`}
                        className="w-full h-32 object-cover"
                      />
                      <p className="text-[10px] font-semibold text-slate-600 p-2 leading-snug line-clamp-2">
                        {item.label || 'Proctor evidence'}
                      </p>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </section>
      )}

      <p className="text-center text-xs text-slate-500">
        Download the PDF for executive summary, charts, full transcripts, and proctoring evidence.
        {data.plan_name ? ` Plan: ${data.plan_name}.` : ''}
      </p>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  hint,
  accent,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
  accent: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/40 p-3">
      <div className="flex items-center gap-1.5 text-slate-400 mb-1">{icon}</div>
      <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">{label}</p>
      <p className={`text-2xl font-black mt-0.5 ${accent}`}>{value}</p>
      <p className="text-[10px] text-slate-500 mt-1 leading-snug">{hint}</p>
    </div>
  );
}
