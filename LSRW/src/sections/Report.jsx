/* eslint-disable no-unused-vars */
import React, { useEffect } from 'react';
import { useTest } from '../context/TestContext';
import {
  Award, ShieldCheck, User, Hash, Calendar, Zap, Printer, RefreshCcw,
  CheckCircle2, AlertCircle, TrendingUp, Headphones, MessageSquare, Glasses, PenTool, ArrowLeft, Info
} from 'lucide-react';
import {
  Radar, RadarChart, PolarGrid, PolarAngleAxis,
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, LineChart, Line
} from 'recharts';
import confetti from 'canvas-confetti';
import { motion } from 'framer-motion';
import './report.css';

const SECTION_META = {
  listening: {
    label: 'Listening',
    color: '#1E40AF',
    icon: Headphones,
    measures: 'How well you understood spoken audio — key details, main ideas, and vocabulary in context.',
  },
  speaking: {
    label: 'Speaking',
    color: '#EA580C',
    icon: MessageSquare,
    measures: 'Pronunciation clarity, fluency, pacing, and how accurately you reproduced target sentences.',
  },
  reading: {
    label: 'Reading',
    color: '#059669',
    icon: Glasses,
    measures: 'Comprehension of written passages — main ideas, inference, and multiple-choice accuracy.',
  },
  writing: {
    label: 'Writing',
    color: '#7C3AED',
    icon: PenTool,
    measures: 'Essay quality (coherence, grammar, structure) plus grammar exercises scored out of 10.',
  },
};

const SCORE_BANDS = [
  { min: 80, label: 'Elite', cefr: 'C1 / C2', desc: 'Advanced proficiency — ready for professional or academic English tasks.' },
  { min: 60, label: 'Certified', cefr: 'B2', desc: 'Independent user — handles most work and study situations with confidence.' },
  { min: 40, label: 'Developing', cefr: 'B1', desc: 'Intermediate foundation — understands familiar topics with some gaps.' },
  { min: 0, label: 'Beginner', cefr: 'A1 / A2', desc: 'Foundational level — focus on core vocabulary and simple structures.' },
];

function getBand(score) {
  const s = Number(score) || 0;
  return SCORE_BANDS.find((b) => s >= b.min) || SCORE_BANDS[SCORE_BANDS.length - 1];
}

function avgFromList(items, key) {
  if (!items?.length) return 0;
  const sum = items.reduce((a, r) => a + (Number(r[key]) || 0), 0);
  return Math.round(sum / items.length);
}

const getSuggestions = (overallScore, sectionScores) => {
  if (overallScore === undefined || overallScore === null) return null;

  let overall = { feedback: '', tier: '', color: '#0B2447', bullets: [] };
  const score = Number(overallScore);

  if (score >= 85) {
    overall = {
      feedback: 'Excellent performance across assessed skills. Focus on nuance, speed, and consistency at advanced level.',
      tier: 'Elite Refinement',
      color: '#0B2447',
      bullets: [
        'Practice with native-level audio and academic reading passages.',
        'Refine pronunciation, accent flexibility, and advanced writing structure.',
        'Maintain daily practice to keep skills sharp under timed conditions.',
      ],
    };
  } else if (score >= 70) {
    overall = {
      feedback: 'Solid competence with clear strengths. Targeted refinement can move you to elite level.',
      tier: 'Advanced Competence',
      color: '#305b90',
      bullets: [
        'Polish weaker modules and practice under exam time limits.',
        'Double-check comprehension answers and sentence mechanics.',
        'Increase speaking fluency through daily aloud practice.',
      ],
    };
  } else if (score >= 50) {
    overall = {
      feedback: 'Good foundation in place. Revising core concepts will improve accuracy and confidence.',
      tier: 'Developing Skills',
      color: '#e87272',
      bullets: [
        'Review grammar rules, high-frequency vocabulary, and sentence patterns.',
        'Set aside daily time for your lowest-scoring module.',
        'Review mistakes immediately after each practice session.',
      ],
    };
  } else {
    overall = {
      feedback: 'Keep building your foundation with consistent daily practice.',
      tier: 'Foundational Focus',
      color: '#ce2029',
      bullets: [
        'Master basic vocabulary and simple sentence formats first.',
        'Spend 15–20 minutes daily on listening, reading aloud, and short writing.',
        'Use practice feedback to understand why answers were wrong.',
      ],
    };
  }

  const sections = [];
  const validSections = ['listening', 'speaking', 'reading', 'writing'];
  let lowestSection = null;
  let minScore = 101;

  if (sectionScores) {
    Object.entries(sectionScores).forEach(([key, val]) => {
      const k = key.toLowerCase();
      if (validSections.includes(k) && (Number(val) || 0) < minScore) {
        minScore = Number(val) || 0;
        lowestSection = k;
      }
    });

    const tips = {
      listening: { label: 'Listening', tip: 'Use short audio clips, note key words, and replay difficult sections.' },
      speaking: { label: 'Speaking', tip: 'Practice aloud daily — focus on clarity, rhythm, and complete sentences.' },
      reading: { label: 'Reading', tip: 'Read short passages and summarize main ideas; expand active vocabulary.' },
      writing: { label: 'Writing', tip: 'Practice paragraph structure, punctuation, and grammar drills.' },
    };

    if (lowestSection && tips[lowestSection]) {
      sections.push({ key: lowestSection, isCritical: true, ...tips[lowestSection] });
    }

    Object.entries(sectionScores).forEach(([key, val]) => {
      const k = key.toLowerCase();
      if (validSections.includes(k) && k !== lowestSection && (Number(val) || 0) < 75) {
        sections.push({ key: k, isCritical: false, ...tips[k] });
      }
    });
  }

  return { overall, sections };
};

const getDynamicInsights = (sectionScores) => {
  const fallback = {
    strength: 'Steady performance across assessed language skills.',
    weakness: 'Continue structured practice to strengthen weaker areas.',
  };
  if (!sectionScores) return fallback;

  const valid = ['listening', 'speaking', 'reading', 'writing'];
  const scores = Object.entries(sectionScores)
    .filter(([k]) => valid.includes(k.toLowerCase()))
    .map(([key, val]) => ({ key: key.toLowerCase(), val: Number(val) || 0 }));

  if (!scores.length) return fallback;
  scores.sort((a, b) => b.val - a.val);
  const highest = scores[0];
  const lowest = scores[scores.length - 1];

  const strengthMap = {
    listening: 'Strong listening — good retention of spoken details and context.',
    speaking: 'Strong speaking — clear pronunciation and steady fluency.',
    reading: 'Strong reading — effective comprehension and passage analysis.',
    writing: 'Strong writing — coherent structure and grammatical control.',
  };
  const weaknessMap = {
    listening: 'Listening needs work — practice with varied accents and note-taking.',
    speaking: 'Speaking needs work — focus on fluency, pacing, and pronunciation.',
    reading: 'Reading needs work — build vocabulary and inference skills.',
    writing: 'Writing needs work — revise grammar, cohesion, and essay structure.',
  };

  return {
    strength: strengthMap[highest.key] || `Best performance in ${highest.key}.`,
    weakness: lowest.val < 75
      ? weaknessMap[lowest.key] || `Focus practice on ${lowest.key}.`
      : `Polish ${lowest.key} for even stronger overall balance.`,
  };
};

const VisualReport = ({ results }) => {
  const { sectionScores, detailedData } = results || {};

  const listeningItems = detailedData?.listening || [];
  const listeningRadarData = [
    { subject: 'Avg accuracy', A: avgFromList(listeningItems, 'score') || sectionScores?.listening || 0 },
    { subject: 'Best item', A: listeningItems.length ? Math.max(...listeningItems.map((r) => r.score || 0)) : sectionScores?.listening || 0 },
    { subject: 'Consistency', A: sectionScores?.listening || 0 },
  ];

  const speakingItems = detailedData?.speaking || [];
  const speakingBarData = [
    { name: 'Fluency', score: avgFromList(speakingItems, 'fluency') || sectionScores?.speaking || 0 },
    { name: 'Accuracy', score: avgFromList(speakingItems, 'accuracy') || sectionScores?.speaking || 0 },
    { name: 'Overall', score: sectionScores?.speaking || 0 },
  ];

  const readingLineData = (detailedData?.reading || []).slice(0, 12).map((r, i) => ({
    name: `Q${i + 1}`,
    score: Number(r.score) || 0,
  }));

  const essay = detailedData?.writing?.essayScore || {};
  const writingData = [
    { name: 'Essay overall', score: Math.round(essay.score || 0) },
    { name: 'Grammar', score: Math.round(essay.grammar_score || 0) },
    { name: 'Coherence', score: Math.round(essay.coherence_score || 0) },
    { name: 'Structure', score: Math.round(essay.sentence_structure_score || 0) },
  ];

  const getLabel = (s) => (s >= 80 ? 'Excellent' : s >= 60 ? 'Good' : s >= 40 ? 'Fair' : 'Needs work');

  return (
    <div className="lsrw-report__page-break visual-report-wrapper">
      <div className="lsrw-report__visual-header">
        <h2>Detailed Skill Analysis</h2>
        <p>Charts below use your actual question-level and sub-skill scores from this attempt.</p>
      </div>

      <div className="lsrw-report__chart-grid">
        <div className="lsrw-report__chart-card">
          <h3>Listening</h3>
          <p className="lsrw-report__chart-caption">Average accuracy, best response, and overall listening score.</p>
          <div style={{ height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <RadarChart data={listeningRadarData}>
                <PolarGrid />
                <PolarAngleAxis dataKey="subject" tick={{ fontSize: 10, fontWeight: 600 }} />
                <Radar dataKey="A" stroke="#1E40AF" fill="#1E40AF" fillOpacity={0.65} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
          <div className="lsrw-report__chart-score" style={{ color: '#1E40AF' }}>
            {sectionScores?.listening}% — {getLabel(sectionScores?.listening)}
          </div>
        </div>

        <div className="lsrw-report__chart-card">
          <h3>Speaking</h3>
          <p className="lsrw-report__chart-caption">Fluency and pronunciation accuracy averaged across speaking tasks.</p>
          <div style={{ height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={speakingBarData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="name" tick={{ fontSize: 10, fontWeight: 600 }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} hide />
                <Bar dataKey="score" fill="#EA580C" barSize={32} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="lsrw-report__chart-score" style={{ color: '#EA580C' }}>
            {sectionScores?.speaking}% — {getLabel(sectionScores?.speaking)}
          </div>
        </div>

        <div className="lsrw-report__chart-card">
          <h3>Reading</h3>
          <p className="lsrw-report__chart-caption">Score per comprehension question (no simulated data).</p>
          <div style={{ height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={readingLineData.length ? readingLineData : [{ name: '—', score: sectionScores?.reading || 0 }]}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="name" tick={{ fontSize: 9 }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} width={28} tick={{ fontSize: 9 }} />
                <Tooltip />
                <Line type="monotone" dataKey="score" stroke="#059669" strokeWidth={2} dot={{ r: 4, fill: '#059669' }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="lsrw-report__chart-score" style={{ color: '#059669' }}>
            {sectionScores?.reading}% — {getLabel(sectionScores?.reading)}
          </div>
        </div>

        <div className="lsrw-report__chart-card">
          <h3>Writing</h3>
          <p className="lsrw-report__chart-caption">Essay rubric breakdown plus grammar exercises (combined in section score).</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '0.5rem' }}>
            {writingData.map((d) => (
              <div key={d.name} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <span style={{ fontSize: 11, fontWeight: 600, width: 90, color: '#475569' }}>{d.name}</span>
                <div style={{ flex: 1, height: 10, background: '#f1f5f9', borderRadius: 99, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${d.score}%`, background: '#7C3AED', borderRadius: 99 }} />
                </div>
                <span style={{ fontSize: 11, fontWeight: 700, width: 36 }}>{d.score}%</span>
              </div>
            ))}
          </div>
          <div className="lsrw-report__chart-score" style={{ color: '#7C3AED', marginTop: '1rem' }}>
            {sectionScores?.writing}% overall — {getLabel(sectionScores?.writing)}
            {sectionScores?.essayMark != null && (
              <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: '#64748b', marginTop: 4 }}>
                Essay {sectionScores.essayMark}/10 + Grammar {sectionScores.grammarMarks}/10
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="lsrw-report__legend">
        {Object.entries(SECTION_META).map(([key, m]) => (
          <div key={key} className="lsrw-report__legend-item">
            <div className="lsrw-report__legend-dot" style={{ background: m.color }} />
            <span>{m.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

const Report = ({ isPracticeView = false, practiceResults = null }) => {
  const { state, resetTest, returnToDashboard, setCurrentTab } = useTest();
  const results = isPracticeView ? practiceResults : state.results;

  useEffect(() => {
    if (results) {
      confetti({ particleCount: 120, spread: 70, origin: { y: 0.6 }, colors: ['#ce2029', '#0B2447', '#fff'] });
    }
  }, [results]);

  if (!results || !results.studentInfo) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', textAlign: 'center' }}>
        <AlertCircle size={48} color="var(--warning)" style={{ marginBottom: '1.5rem' }} />
        <h2>Report unavailable</h2>
        <p style={{ color: 'var(--text-muted)', marginBottom: '2rem' }}>Complete an assessment to generate your performance report.</p>
        <button className="btn btn-primary" onClick={resetTest}>Start new session</button>
      </div>
    );
  }

  const { studentInfo, sectionScores, overallScore, feedback = {}, insights = [], detailedData } = results;
  const profileName = state.user
    ? `${state.user.firstName} ${state.user.lastName}`.trim()
    : (state.userName && state.userName !== 'Candidate' ? state.userName : (studentInfo.name || 'Candidate'));

  const band = getBand(overallScore);
  const dynamicInsights = getDynamicInsights(sectionScores);
  const suggestions = getSuggestions(overallScore, sectionScores);
  const grammarPerf = sectionScores?.grammarPerformance || {};
  const testDate = new Date(studentInfo.date).toLocaleDateString(undefined, {
    weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
  });

  const sectionOrder = ['listening', 'speaking', 'reading', 'writing'];

  return (
    <div className="lsrw-report">
      <header className="lsrw-report__header">
        <div className="lsrw-report__title-block">
          <h1>LSRW Assessment Report</h1>
          <p>
            A structured summary of your Listening, Speaking, Reading, and Writing performance.
            Scores are percentages; writing combines essay (10 marks) and grammar (10 marks).
          </p>
        </div>
        <div className="lsrw-report__actions no-print">
          <button type="button" className="lsrw-report__btn lsrw-report__btn--primary" onClick={returnToDashboard}>
            <ArrowLeft size={15} /> Dashboard
          </button>
          <button type="button" className="lsrw-report__btn" onClick={() => setCurrentTab('history')}>
            History
          </button>
          <button type="button" className="lsrw-report__btn" onClick={() => window.print()}>
            <Printer size={15} /> Print / PDF
          </button>
          <button type="button" className="lsrw-report__btn" onClick={resetTest}>
            <RefreshCcw size={15} /> New test
          </button>
        </div>
      </header>

      <div className="lsrw-report__meta">
        <div className="lsrw-report__meta-item">
          <span className="lsrw-report__meta-label">Candidate</span>
          <span className="lsrw-report__meta-value">{profileName}</span>
          <span className="lsrw-report__meta-hint">Name on file for this attempt</span>
        </div>
        <div className="lsrw-report__meta-item">
          <span className="lsrw-report__meta-label">Attempt ID</span>
          <span className="lsrw-report__meta-value">{studentInfo.attemptId}</span>
          <span className="lsrw-report__meta-hint">Unique reference for this session</span>
        </div>
        <div className="lsrw-report__meta-item">
          <span className="lsrw-report__meta-label">Date completed</span>
          <span className="lsrw-report__meta-value">{testDate}</span>
          <span className="lsrw-report__meta-hint">When the full assessment was submitted</span>
        </div>
        <div className="lsrw-report__meta-item">
          <span className="lsrw-report__meta-label">Proficiency band</span>
          <span className="lsrw-report__meta-value">{band.label} ({band.cefr})</span>
          <span className="lsrw-report__meta-hint">{band.desc}</span>
        </div>
      </div>

      <div className="lsrw-report__hero">
        <div className="lsrw-report__overall-card">
          <div className="lsrw-report__overall-score">{overallScore}%</div>
          <div className="lsrw-report__overall-label">Overall score</div>
          <div className="lsrw-report__cefr-badge">
            <ShieldCheck size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
            {band.label} · {band.cefr}
          </div>
        </div>
        <div className="lsrw-report__summary-card">
          <h2>Executive summary</h2>
          <p>
            {insights.length > 0
              ? insights.join(' ')
              : `You achieved ${overallScore}% overall, averaging Listening (${sectionScores?.listening ?? 0}%), Speaking (${sectionScores?.speaking ?? 0}%), Reading (${sectionScores?.reading ?? 0}%), and Writing (${sectionScores?.writing ?? 0}%). ${band.desc}`}
          </p>
        </div>
      </div>

      <div className="lsrw-report__sections">
        {sectionOrder.map((key) => {
          const meta = SECTION_META[key];
          const Icon = meta.icon;
          const score = sectionScores?.[key] ?? 0;
          const secBand = getBand(score);
          return (
            <div key={key} className="lsrw-report__section-card">
              <div className="lsrw-report__section-head" style={{ background: meta.color }}>
                <Icon size={14} /> {meta.label}
              </div>
              <div className="lsrw-report__section-body">
                <div className="lsrw-report__section-score" style={{ color: meta.color }}>{score}%</div>
                <div className="lsrw-report__section-band">{secBand.label} · {secBand.cefr}</div>
                <p className="lsrw-report__section-desc">{feedback[key] || meta.measures}</p>
                <div className="lsrw-report__progress">
                  <motion.div
                    className="lsrw-report__progress-fill"
                    initial={{ width: 0 }}
                    animate={{ width: `${score}%` }}
                    style={{ background: meta.color }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="lsrw-report__panel">
        <h2 className="lsrw-report__panel-title">Score breakdown — what each field means</h2>
        <div className="lsrw-report__panel-body" style={{ padding: 0 }}>
          <table className="lsrw-report__table">
            <thead>
              <tr>
                <th>Skill</th>
                <th>Score</th>
                <th>Level</th>
                <th>What we measured</th>
                <th>Feedback</th>
              </tr>
            </thead>
            <tbody>
              {sectionOrder.map((key) => {
                const meta = SECTION_META[key];
                const score = sectionScores?.[key] ?? 0;
                const secBand = getBand(score);
                return (
                  <tr key={key}>
                    <td><strong>{meta.label}</strong></td>
                    <td className="score-cell" style={{ color: meta.color }}>{score}%</td>
                    <td>{secBand.label}<br /><span style={{ fontSize: '0.72rem', color: '#64748b' }}>{secBand.cefr}</span></td>
                    <td style={{ fontSize: '0.78rem', color: '#475569' }}>{meta.measures}</td>
                    <td style={{ fontSize: '0.78rem' }}>{feedback[key] || '—'}</td>
                  </tr>
                );
              })}
              {sectionScores?.essayMark != null && (
                <tr>
                  <td><strong>Writing — Essay</strong></td>
                  <td className="score-cell">{sectionScores.essayMark}/10</td>
                  <td colSpan={3} style={{ fontSize: '0.78rem', color: '#475569' }}>
                    Essay marked on coherence, grammar, structure, and punctuation (converted to 10 marks).
                  </td>
                </tr>
              )}
              {sectionScores?.grammarMarks != null && (
                <tr>
                  <td><strong>Writing — Grammar drills</strong></td>
                  <td className="score-cell">{sectionScores.grammarMarks}/10</td>
                  <td colSpan={3} style={{ fontSize: '0.78rem', color: '#475569' }}>
                    One mark per correct grammar exercise (10 questions total).
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {Object.keys(grammarPerf).length > 0 && (
        <div className="lsrw-report__panel">
          <h2 className="lsrw-report__panel-title">Grammar by topic</h2>
          <div className="lsrw-report__panel-body" style={{ padding: 0 }}>
            <table className="lsrw-report__table">
              <thead>
                <tr>
                  <th>Topic</th>
                  <th>Correct</th>
                  <th>Total</th>
                  <th>Accuracy</th>
                  <th>Explanation</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(grammarPerf).map(([cat, data]) => (
                  <tr key={cat}>
                    <td><strong>{cat}</strong></td>
                    <td>{data.correct}</td>
                    <td>{data.total}</td>
                    <td className="score-cell">{Math.round(data.accuracy)}%</td>
                    <td style={{ fontSize: '0.78rem', color: '#475569' }}>
                      {data.accuracy >= 80 ? 'Strong grasp of this grammar area.' : data.accuracy >= 50 ? 'Partial understanding — review rules and examples.' : 'Needs revision — revisit lessons for this topic.'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="lsrw-report__grid-2">
        <div className="lsrw-report__panel">
          <h2 className="lsrw-report__panel-title">Strengths & focus areas</h2>
          <div className="lsrw-report__panel-body">
            <div className="lsrw-report__insight-box lsrw-report__insight-box--strength">
              <h4>Top strength</h4>
              <p>{dynamicInsights.strength}</p>
            </div>
            <div className="lsrw-report__insight-box lsrw-report__insight-box--weakness">
              <h4>Priority focus</h4>
              <p>{dynamicInsights.weakness}</p>
            </div>
          </div>
        </div>

        <div className="lsrw-report__panel">
          <h2 className="lsrw-report__panel-title">Recommendations</h2>
          <div className="lsrw-report__panel-body">
            {!suggestions ? (
              <p style={{ fontSize: '0.85rem', color: '#64748b' }}>Complete the assessment to unlock personalized recommendations.</p>
            ) : (
              <>
                <div
                  className="lsrw-report__suggestion-tier"
                  style={{ background: `${suggestions.overall.color}12`, borderLeft: `4px solid ${suggestions.overall.color}` }}
                >
                  <strong style={{ color: suggestions.overall.color }}>{suggestions.overall.tier}</strong>
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem' }}>{suggestions.overall.feedback}</p>
                </div>
                {suggestions.overall.bullets.map((bullet, idx) => (
                  <div key={idx} className="lsrw-report__suggestion-item">
                    <CheckCircle2 size={14} color={suggestions.overall.color} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{bullet}</span>
                  </div>
                ))}
                {suggestions.sections.length > 0 && (
                  <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid #e2e8f0' }}>
                    <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: '#0B2447', marginBottom: '0.5rem' }}>
                      Skill-specific actions
                    </div>
                    {suggestions.sections.map((sect) => (
                      <div key={sect.key} style={{ marginBottom: '0.5rem', fontSize: '0.8rem' }}>
                        <strong style={{ color: sect.isCritical ? '#ce2029' : '#305b90' }}>
                          {sect.label}{sect.isCritical ? ' (priority)' : ''}
                        </strong>
                        <span style={{ color: '#64748b', marginLeft: 6 }}>{sectionScores[sect.key]}%</span>
                        <p style={{ margin: '0.2rem 0 0', color: '#475569', lineHeight: 1.45 }}>{sect.tip}</p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <VisualReport results={results} />
    </div>
  );
};

export default Report;
