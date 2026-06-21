"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useState, useEffect, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import styles from './home.module.css';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from './auth-context';
import { profilePhotoSrc } from '@/lib/profilePhotoSrc';
import { formatInterviewGreetingQuestion, getTimeGreeting, stripTimeGreetingFromQuestion } from '@/lib/timeGreeting';
import { getApiBase, getApiUrl } from '@/lib/apiBase';
import { apiFetch } from '@/lib/apiFetch';
import { ensureAuthSessionToken } from '@/lib/ensureAuthToken';
import { getAuthHeaders } from '@/lib/authToken';
import { applyBoldMaleVoice, applyInterviewMaleVoice } from '@/lib/maleVoice';
import {
  formatTestCaseInput,
  formatTestCaseOutput,
  getCodingStarterTemplate,
  normalizeCodingProblem,
} from '@/lib/codingProblems';
import InterviewReportSummary from '@/components/InterviewReportSummary';
import {
  buildVideoConstraints,
  CAMERA_DEVICE_STORAGE_KEY,
  listVideoDevices,
  measureVideoBrightness,
  tuneVideoTrack,
  type VideoDevice,
} from '@/lib/cameraSetup';
import { Sun, Moon, Shield, ShieldAlert, Camera, Mic, Monitor, User, CheckCircle, Check, AlertCircle, LogOut, Sparkles, FileText, BarChart, ArrowRight, ArrowLeft, Volume2, ChevronRight, Brain, LayoutDashboard, Play, Terminal, Video, Zap, Globe, Lock, Database, Loader, Download } from 'lucide-react';
import { useTheme } from './theme-context';
const CodeEditor = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full min-h-[200px] items-center justify-center bg-[#1e1e1e] text-slate-400 text-sm">
      Loading editor…
    </div>
  ),
});

/** Survives React Strict Mode double-mount so setup-route warnings are not spoken twice. */
let __voiceDedupeKey = "";
let __voiceDedupeAt = 0;
function runVoiceOnceWithinMs(key: string, windowMs: number, fn: () => void) {
  const now = Date.now();
  if (__voiceDedupeKey === key && now - __voiceDedupeAt < windowMs) return;
  __voiceDedupeKey = key;
  __voiceDedupeAt = now;
  fn();
}

/** Whisper / browser STT filler lines (same filter as LSRW useRecorder). */
function isSttHallucination(text: string): boolean {
  const t = text.toLowerCase().replace(/[^\w\s]/g, '').trim();
  return ['thank you', 'thanks', 'watching', 'bye', 'thank you for watching'].includes(t);
}

/**
 * Filter obvious speaker-bleed from agent TTS at mic open — not normal answers that reuse question words.
 * LSRW does not use aggressive overlap filtering; interview answers often repeat the question topic.
 */
function isLikelyAgentBleed(userText: string, agentQuestion: string, lastAgent?: string): boolean {
  const u = userText.trim();
  if (!u || u.length < 8) return false;
  if (isSttHallucination(u)) return true;
  const agent = (lastAgent || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!agent || agent.length < 30) return false;
  const ul = u.toLowerCase().replace(/\s+/g, ' ').trim();
  // Only block near-exact echo of agent TTS in the first moments after the agent speaks.
  if (ul.length >= 20 && ul.length <= 42 && agent.includes(ul)) return true;
  return false;
}

/** @deprecated Use isLikelyAgentBleed — kept for any legacy call sites. */
function textOverlapsAgentSpeech(userText: string, agentText: string): boolean {
  return isLikelyAgentBleed(userText, agentText);
}

/** Merge browser/Whisper segments without duplicating words (full-utterance safe). */
function mergeSpeechTranscript(prev: string, incoming: string): string {
  const p = prev.trim();
  const inc = incoming.trim();
  if (!inc) return p;
  if (!p) return inc;
  const nP = p.replace(/\s+/g, ' ').toLowerCase();
  const nI = inc.replace(/\s+/g, ' ').toLowerCase();
  if (nP === nI) return p;
  if (nP.endsWith(nI) || nP.includes(nI)) return p;
  if (nI.startsWith(nP) || (nI.includes(nP) && inc.length >= p.length)) return inc;
  return `${p} ${inc}`;
}

/** Ignore STT that matches the agent question or last spoken agent line (short bleed only). */
function looksLikeAgentQuestionEcho(
  userText: string,
  agentQuestion: string,
  lastAgentUtterance?: string
): boolean {
  if (isLikelyAgentBleed(userText, agentQuestion, lastAgentUtterance)) return true;
  const u = userText.toLowerCase();
  const agentLeads = [
    'returning to the interview',
    'resuming',
    'let me repeat the question',
    'no problem, i will repeat',
    'please stay in frame',
    'proctoring warning',
    'full screen exited',
  ];
  return u.length < 90 && agentLeads.some((p) => u.includes(p));
}

export default function HomeContent() {
  const { user, logout, loading: authLoading, updateUser } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const router = useRouter();

  const [stage, setStage] = useState<'landing' | 'upload' | 'systemCheck' | 'verification' | 'calibration' | 'instructions' | 'interview' | 'code' | 'report' | 'results'>('landing');
  const [reportData, setReportData] = useState<any>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('Verifying resume…');
  const [proctorStatus, setProctorStatus] = useState<{
    face: boolean;
    warning: string;
    identityMatch: boolean | null;
  }>({ face: false, warning: '', identityMatch: null });

  useEffect(() => {
    if (user) {
      setName(user.name);
      setEmail(user.email);
    }
  }, [user]);

  const searchParams = useSearchParams();
  useEffect(() => {
    const startParam = searchParams?.get('start');
    const setupStages = ['upload', 'verification', 'calibration', 'instructions'];

    // Only gate credits/plan when starting from landing — never kick users to pricing mid-interview.
    if (startParam === 'true' && user && stage === 'landing') {
      const isPractice = searchParams?.get('mode') === 'practice';
      if (!isPractice && (!user.interviews_remaining || user.interviews_remaining <= 0)) {
        const msg = "Your evaluation attempts are exhausted. Please subscribe to a package to continue your training.";
        runVoiceOnceWithinMs(`credits-${user.id}`, 2500, () => speak(msg));
        setFeedback("⚠️ " + msg);
        setTimeout(() => router.push('/pricing'), 3500);
        return;
      }
      if (!user.plan_id) {
        const msg = "Please select a professional plan to initiate the core and specialized assessment modules.";
        runVoiceOnceWithinMs(`plan-${user.id}`, 2500, () => speak(msg));
        setFeedback("⚠️ " + msg);
        setTimeout(() => router.push('/pricing'), 3500);
        return;
      }
      if (stage === 'landing') setStage('upload');
    } else if (!startParam) {
      // If user navigates back to base URL without 'start', return to landing from any setup stage
      if (setupStages.includes(stage)) {
        setStage('landing');
      }
    }
  }, [searchParams, user, stage, router]);

  // Desktop-only subtle zoom on landing (avoid breaking mobile layout / touch targets).
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const desktop =
      typeof window !== 'undefined' &&
      window.matchMedia('(min-width: 1024px)').matches;
    if (stage === 'landing' && desktop) {
      root.style.zoom = '0.9';
    } else {
      root.style.removeProperty('zoom');
    }
    return () => {
      root.style.removeProperty('zoom');
    };
  }, [stage]);



  const [checks, setChecks] = useState({
    fullscreen: false,
    camera: false,
    screenShare: false
  });
  const [checkLoading, setCheckLoading] = useState(false);

  const [question, setQuestion] = useState('');
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [fullSessionTranscript, setFullSessionTranscript] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  // const [isWav2Lip, setIsWav2Lip] = useState(false); // Removed Wav2Lip
  const [interviewId, setInterviewId] = useState<string | null>(null);
  const [isDownloadingReport, setIsDownloadingReport] = useState(false);
  const [workflowSessionId, setWorkflowSessionId] = useState<string | null>(null);
  const [isFinishing, setIsFinishing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [questionCount, setQuestionCount] = useState(0);
  const [phase, setPhase] = useState('warmup');
  const [phaseCount, setPhaseCount] = useState(0);

  // Helper: Fisher-Yates shuffle
  const shuffleArray = (arr: string[]) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const buildPhases = (planId: number = 0, section: string | null = null, mode: string | null = null) => {
    // 1. PRACTICE MODE (Bucketed Drills)
    if (mode === 'practice' && section) {
      if (section === 'intro' || section === 'self_intro') return ['greeting', 'warmup', 'intro', 'conclusion'];
      if (section === 'projects') return ['greeting', 'resume_skills', 'resume_projects', 'conclusion'];
      if (section === 'technical') {
        return [
          'greeting', 'resume_skills', 'resume_projects', 'resume_overview',
          'scenario_technical', 'technical_core', 'technical_advanced',
          'case_study', 'scenario_behavioral', 'code', 'scenario_hr', 'conclusion'
        ];
      }
      if (section === 'case_study') return ['greeting', 'case_study', 'case_study', 'conclusion'];
      if (section === 'behavioral' || section === 'hr') return ['greeting', 'scenario_behavioral', 'scenario_hr', 'teamwork', 'conclusion'];
      return ['greeting', 'warmup', 'conclusion'];
    }

    // 2. STANDARD PLANS
    const pId = Number(planId) || 0;
    if (pId === 1) { // Starter
      return [
        'greeting', 'warmup', 'resume_skills', 'resume_projects', 'resume_overview',
        'scenario_technical', 'technical_core', 'scenario_behavioral', 'code', 'scenario_hr', 'conclusion'
      ];
    }
    if (pId === 2) { // ATS Pro
      return [
        'greeting', 'warmup', 'intro', 'resume_skills', 'resume_projects', 'resume_overview',
        'scenario_technical', 'technical_core', 'technical_advanced', 'case_study',
        'scenario_behavioral', 'code', 'scenario_hr', 'conclusion'
      ];
    }
    if (pId === 3) { // Proctor Elite
      return [
        'greeting', 'warmup', 'intro', 'resume_skills', 'resume_projects', 'resume_overview',
        'scenario_technical', 'technical_core', 'technical_advanced', 'case_study',
        'scenario_behavioral', 'code',
        'scenario_hr', 'leadership', 'teamwork', 'adaptability', 'conclusion'
      ];
    }

    if (pId === 4) { // Ultimate Bundle
      return [
        'greeting', 'warmup', 'intro', 'resume_skills', 'resume_projects', 'resume_overview',
        'scenario_technical', 'technical_core', 'technical_advanced', 'case_study',
        'scenario_behavioral', 'code',
        'scenario_hr', 'leadership', 'teamwork', 'adaptability', 'future_goals', 'conclusion'
      ];
    }

    // Default/Free/Unknown: 5-question demo (matches backend demo flow; conclusion handled when API returns next_category)
    return ['greeting', 'warmup', 'resume_skills', 'resume_projects', 'technical_core'];
  };

  const [PHASES, setPHASES] = useState<string[]>(() => buildPhases(user?.plan_id, searchParams?.get('section'), searchParams?.get('mode')));
  const [phaseIndex, setPhaseIndex] = useState(0);

  // Sync Phases when user or params change
  useEffect(() => {
    const newPhases = buildPhases(user?.plan_id, searchParams?.get('section'), searchParams?.get('mode'));
    setPHASES(newPhases);
    console.log("🔄 [DYNAMICS] Interview Phases synchronized for Plan:", user?.plan_id || 0, "Length:", newPhases.length);
  }, [user?.plan_id, searchParams]);

  // Auto-clear feedback
  useEffect(() => {
    if (feedback) {
      const t = setTimeout(() => setFeedback(''), 4000);
      return () => clearTimeout(t);
    }
  }, [feedback]);

  const [audioLevel, setAudioLevel] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const audioUnlockedRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const [activeStep, setActiveStep] = useState(1);

  // Auto-play active step for roadmap animation (landing only)
  useEffect(() => {
    if (stage === 'landing') {
      const interval = setInterval(() => {
        setActiveStep(prev => (prev % 4) + 1);
      }, 3200);
      return () => clearInterval(interval);
    }
  }, [stage]);

  const [codingProblems, setCodingProblems] = useState<any[]>([]);
  const [currentCodingIdx, setCurrentCodingIdx] = useState(0);
  const [codeAnswer, setCodeAnswer] = useState('');
  const [codingLanguage, setCodingLanguage] = useState<'python' | 'java' | 'c' | 'javascript'>('python');
  const [fetchingQuestion, setFetchingQuestion] = useState(false);
  const [codingOutput, setCodingOutput] = useState('');
  const [isRunningCode, setIsRunningCode] = useState(false);

  const [lastCodingStats, setLastCodingStats] = useState({ passed: 0, total: 0 });

  const activeCodingProblemId = codingProblems[currentCodingIdx]?.id;

  useEffect(() => {
    if (stage !== 'code' || !activeCodingProblemId) return;
    const problem = codingProblems[currentCodingIdx];
    if (!problem) return;
    setCodeAnswer(getCodingStarterTemplate(codingLanguage, problem));
    setCodingOutput('');
    setLastCodingStats({ passed: 0, total: 0 });
  }, [stage, currentCodingIdx, codingLanguage, activeCodingProblemId]);

  const apiBase = getApiBase();

  const persistWorkflowSession = (sid?: string | null, interviewDbId?: string | number | null) => {
    if (typeof window === 'undefined') return;
    if (sid) {
      setWorkflowSessionId(sid);
      localStorage.setItem('interview_session_id', sid);
    }
    if (interviewDbId != null) {
      const id = String(interviewDbId);
      interviewIdRef.current = id;
      setInterviewId(id);
      localStorage.setItem('interview_db_id', id);
    }
  };

  /** Proctor API helpers — always scope requests to this student's workflow session. */
  const proctorSessionId = () =>
    workflowSessionId ||
    (typeof window !== 'undefined' ? localStorage.getItem('interview_session_id') : null) ||
    '';
  const proctorJsonBody = (body: Record<string, unknown> = {}) =>
    JSON.stringify({ session_id: proctorSessionId(), ...body });
  const proctorStatusUrl = () =>
    getApiUrl(`/proctor/status?session_id=${encodeURIComponent(proctorSessionId())}`);

  // INACTIVITY (no per-interview silence countdown — removed 30s timer UX)
  const inactivityTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasRepeatedRef = useRef(false);
  const codingRoundCompletedRef = useRef(false);
  const lastActivityRef = useRef<number>(Date.now());

  /** One UI coding round = two problems; skip any extra `code` entries in PHASES. */
  const advanceIndexPastCodePhases = (startIdx: number) => {
    let idx = startIdx;
    while (idx < PHASES.length && PHASES[idx] === 'code') idx++;
    return idx;
  };

  const finishCodingRoundAndContinue = () => {
    if (isTerminatingRef.current) return;
    codingRoundCompletedRef.current = true;
    setStage('interview');
    const codeStart =
      PHASES[phaseIndex] === 'code'
        ? phaseIndex
        : PHASES.findIndex((p) => p === 'code');
    const idx =
      codeStart >= 0
        ? advanceIndexPastCodePhases(codeStart)
        : advanceIndexPastCodePhases(phaseIndex + 1);
    setPhaseIndex(idx);
    setPhaseCount(0);
    if (idx >= PHASES.length) {
      handleTermination("Interview completed successfully.");
      return;
    }
    const nextPhase = PHASES[idx];
    setPhase(nextPhase);
    hasRepeatedRef.current = false;
    isManualStopRef.current = false;
    fetchNextQuestion(nextPhase);
  };

  const formatPhaseLabel = (p: string) => {
    const labels: Record<string, string> = {
      greeting: 'Greeting',
      warmup: 'Warm-up',
      intro: 'Self introduction',
      resume_skills: 'Resume — skills from your CV',
      resume_projects: 'Resume — projects from your CV',
      resume_overview: 'Resume — overview',
      technical_core: 'Technical core',
      technical_advanced: 'Technical advanced',
      scenario_technical: 'Technical scenario',
      scenario_behavioral: 'Behavioral',
      scenario_hr: 'HR',
      case_study: 'Case study',
      code: 'Coding',
      conclusion: 'Conclusion',
    };
    return labels[p] || p.replace(/_/g, ' ');
  };

  /** True when the user has spoken or typed a real answer (not empty / placeholder). */
  const isMeaningfulAnswer = (text: string) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t || t === '-1') return false;
    return t.length >= 2;
  };

  const getPhaseThreshold = (pIndex: number) => {
    const p = PHASES[pIndex];
    if (p === 'greeting') return 1;
    if (p === 'warmup') return 1;
    if (p === 'intro') return 1;
    if (p === 'resume_overview') return 1;
    if (p === 'resume_skills') return 1;
    if (p === 'resume_projects') return 1;
    if (p === 'technical_core') return 1;
    if (p === 'technical_advanced') return 1;
    if (p === 'scenario_technical') return 1;
    if (p === 'scenario_behavioral') return 1;
    if (p === 'scenario_hr') return 1;
    if (p === 'leadership') return 1;
    if (p === 'adaptability') return 1;
    if (p === 'future_goals') return 1;
    if (p === 'case_study') return 1;
    if (p === 'code') return 1;
    if (p === 'conclusion') return 1;
    return 1;
  };


  /** Allow 3 tab switches; terminate on the 4th during live interview/code. */
  const MAX_TAB_SWITCHES_ALLOWED = 3;
  /** Terminate on first fullscreen exit during live interview/code. */
  const FULLSCREEN_EXITS_BEFORE_TERMINATE = 1;
  const TAB_AWAY_DEBOUNCE_MS = 450;

  const tabSwitchCountRef = useRef(0);
  const lastTabAwayRecordedAtRef = useRef(0);
  const lookingDownRef = useRef(0);
  const lastVocalWarningRef = useRef(0);
  const hasStartedRef = useRef(false);
  const isManualStopRef = useRef(false);

  const showNoFaceWarnRef = useRef(false);
  const [showFullscreenWarn, setShowFullscreenWarn] = useState(false);
  const showFullscreenWarnRef = useRef(false);
  const [showTabSwitchWarn, setShowTabSwitchWarn] = useState(false);
  const showTabSwitchWarnRef = useRef(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [showNoFaceWarn, setShowNoFaceWarn] = useState(false);
  const fullscreenWarnCountRef = useRef(0);
  const noFaceRef = useRef(0);
  const lastFaceMissingSpeechRef = useRef(0);
  const lastMicQuestionRef = useRef<string | null>(null);

  // New workflow session → reset security strike counters + full speech log for a fresh interview.
  useEffect(() => {
    if (!workflowSessionId) return;
    tabSwitchCountRef.current = 0;
    fullscreenWarnCountRef.current = 0;
    lastTabAwayRecordedAtRef.current = 0;
    setFullSessionTranscript('');
    lastMicQuestionRef.current = null;
  }, [workflowSessionId]);

  const [backendStatus, setBackendStatus] = useState<'connected' | 'disconnected'>('connected');
  const recognitionActiveRef = useRef(false);
  const isResettingRef = useRef(false); // New flag to prevent redundant restarts
  const globalSpeechTokenRef = useRef(0); // For speech singleton
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const lastResultTimeRef = useRef(Date.now());
  /** LSRW-style committed phrase buffer (final segments + live interim). */
  const latestTranscriptRef = useRef('');
  const isIntentListeningRef = useRef(false);

  // WHISPER / AUDIO RECORDING REFS
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const liveWhisperInFlightRef = useRef(false);
  const lastLiveWhisperRef = useRef(0);
  const lastAgentUtteranceRef = useRef('');
  const userMicBlockedUntilRef = useRef(0);
  const headsetMicActiveRef = useRef(false);
  const browserSttSilentSinceRef = useRef(0);
  const answerCaptureActiveRef = useRef(false);
  const micOpenSinceRef = useRef(0);
  const FACE_WARN_SPEAK_MS = 8500;
  const LIVE_WHISPER_INTERVAL_MS = 320;
  const LIVE_WHISPER_MIN_AUDIO = 0.003;
  const LIVE_WHISPER_STT_COOLDOWN_MS = 60;
  const MIC_GAIN_BOOST = 6.5;
  const AGENT_MIC_COOLDOWN_MS = 200;
  const FACE_ABSENT_TERMINATE_MS = 30000;
  const faceAbsentSinceRef = useRef<number | null>(null);
  const proctorFrameInFlightRef = useRef(false);
  const resetMicAfterAgentRef = useRef(false);
  const recorderSetupInFlightRef = useRef(false);

  useEffect(() => {
    if (transcriptScrollRef.current) {
      transcriptScrollRef.current.scrollTop = transcriptScrollRef.current.scrollHeight;
    }
  }, [transcript, interimTranscript, fullSessionTranscript]);

  const interviewStartTimeRef = useRef<number | null>(null);
  const [elapsedTime, setElapsedTime] = useState(0);
  const [currentTime, setCurrentTime] = useState<string>('');

  useEffect(() => {
    const update = () => {
      setCurrentTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    };
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, []);

  // Refs for State in Callbacks
  const questionRef = useRef('');
  const isSpeakingRef = useRef(false);
  const hasDownloadedRef = useRef(false);
  const interviewIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = localStorage.getItem('interview_session_id');
    if (saved) setWorkflowSessionId(saved);
    const savedDbId = localStorage.getItem('interview_db_id');
    if (savedDbId) {
      interviewIdRef.current = savedDbId;
      setInterviewId(savedDbId);
    }
  }, []);

  const [activeFaqIndex, setActiveFaqIndex] = useState<number | null>(null);
  const [activeInstructionStep, setActiveInstructionStep] = useState(0);

  // NEW: Consolidated hooks from bottom to top to fix React Hook rules
  const [verifyStatus, setVerifyStatus] = useState('');
  const [verifyImage, setVerifyImage] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);
  const [verifyFailCount, setVerifyFailCount] = useState(0);
  const [verifyFaceCode, setVerifyFaceCode] = useState<string | null>(null);
  const [identityGatePassed, setIdentityGatePassed] = useState(false);
  const [accountPhotoForVerify, setAccountPhotoForVerify] = useState<string | null>(null);
  const [frequencyData, setFrequencyData] = useState<number[]>(new Array(16).fill(0));

  const recognitionRef = useRef<any>(null);
  const recognitionInstanceRef = useRef<any>(null);
  const isStartingRef = useRef(false);
  const isTerminatingRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const agentVideoRef = useRef<HTMLVideoElement>(null);
  // const wav2lipVideoRef = useRef<HTMLVideoElement>(null); // Removed Wav2Lip
  // const [wav2lipVideoUrl, setWav2lipVideoUrl] = useState<string | null>(null); // Removed Wav2Lip
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const verificationVideoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Web Audio API lip-sync — direct DOM refs to avoid 60fps React re-renders
  const lipSyncBarsRef = useRef<HTMLDivElement[]>([]);
  const lipSyncRafRef = useRef<number | null>(null);
  const lipSyncDisposeRef = useRef<(() => void) | null>(null);
  const speakDeferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (stage === 'landing') {
      const interval = setInterval(() => {
        setActiveInstructionStep((prev) => (prev + 1) % 4);
      }, 3000);
      return () => clearInterval(interval);
    }
  }, [stage]);

  const faqs = [
    {
      q: "How does the AI generate interview questions?",
      a: "Our AI analyzes your uploaded resume using advanced LLMs to extract your specific skills, projects, and experiences. It then generates tailored questions that challenge your expertise and adapt to your previous answers."
    },
    {
      q: "Is the proctoring engine active during the entire session?",
      a: "Yes, the proctoring system monitors your video feed, tab switches, and full-screen status throughout the entire interview to ensure a fair and secure environment."
    },
    {
      q: "What happens if I exit fullscreen mode more than 3 times?",
      a: "The system allows for up to 3 warnings. Exceeding this limit will result in an automatic termination of the interview session to maintain strict evaluation standards."
    },
    {
      q: "Can I download my performance report immediately?",
      a: "Absolutely. Once the interview is complete, a comprehensive PDF report including your scores, visual evidence of violations, and detailed feedback is generated and made available on your dashboard."
    },
    {
      q: "What coding languages are supported in the coding round?",
      a: "Currently, we support Python, Java, C, and JavaScript. You can select your preferred language at the start of the coding evaluation stage."
    },
    {
      q: "Is my resume data used to train the AI model?",
      a: "No, your privacy is our priority. Your resume and interview data are used solely for your personal evaluation and reporting. We do not use candidate data for model training purposes."
    },
    {
      q: "Do I need to pay for every interview session?",
      a: "We offer a tier-based system. Basic users can access limited practice sessions, while our Premium tiers provide unlimited interviews, advanced proctoring, and deep technical analytics."
    },
    {
      q: "My camera isn't working, can I still take the interview?",
      a: "Since our platform relies on visual proctoring for security, a working camera is required for the system verification stage before the interview begins."
    }
  ];

  useEffect(() => {
    questionRef.current = question;
    hasDownloadedRef.current = false; // Reset when interview state changes (e.g. restart flow)
  }, [question, stage === 'landing']);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (stage === 'interview' || stage === 'code') {
      if (!interviewStartTimeRef.current) interviewStartTimeRef.current = Date.now();
      interval = setInterval(() => {
        setElapsedTime(Math.floor((Date.now() - (interviewStartTimeRef.current || Date.now())) / 1000));
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [stage]);

  const resetInactivityTimer = () => {
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    if (stage !== 'interview' || isSpeakingRef.current) return;

    // User requested: 2m -> repeat -> 2m -> move to next
    inactivityTimerRef.current = setTimeout(() => {
      latestFnRef.current?.handleInactivity?.();
    }, 120000);
    lastActivityRef.current = Date.now();
  };

  const latestFnRef = useRef<any>({});

  useEffect(() => {
    latestFnRef.current = {
      resetInactivityTimer,
      handleInactivity,
      handleSubmitAnswer,
      handlePhaseProgress,
      transcript,
      interimTranscript,
      isSpeakingRef,
      stage
    };
  });

  const handleInactivity = async () => {
    if (isTerminatingRef.current) return;
    if (stage !== 'interview' || isSpeakingRef.current) return;

    if (!hasRepeatedRef.current) {
      console.log("🕒 Inactivity (1m): Repeating question");
      hasRepeatedRef.current = true;
      setTranscript('');
      setInterimTranscript('');
      speak("I noticed it's been a minute without a response. Let me repeat the question for you: " + (questionRef.current || "Could you please answer the previous question?"), () => {
        resetInactivityTimer();
      });
    } else {
      // Do not auto-advance — only remind the user to submit when ready.
      console.log("🕒 Extended inactivity: prompting user to submit manually");
      hasRepeatedRef.current = false;
      speak(
        "Take your time. When you are ready, click Next or press Enter to continue.",
        () => resetInactivityTimer(),
        true
      );
    }
  };

  useEffect(() => {
    if (stage === 'interview' && !isSpeaking) {
      resetInactivityTimer();
    } else {
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    }
  }, [stage, isSpeaking]);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  /** Current question answer only (updates live while you speak). */
  const currentQuestionAnswer = useMemo(() => {
    const cq = transcript.trim();
    const im = interimTranscript.trim();
    if (im) return cq ? `${cq} ${im}` : im;
    return cq;
  }, [transcript, interimTranscript]);

  /** Session log + current answer (final + interim) for the live transcript panel. */
  const liveFullInterviewText = useMemo(() => {
    const fs = fullSessionTranscript.trim();
    const current = currentQuestionAnswer.trim();
    if (!current) return fs;
    if (!fs) return current;
    const nFs = fs.replace(/\s+/g, ' ').toLowerCase();
    const nCur = current.replace(/\s+/g, ' ').toLowerCase();
    if (nFs.endsWith(nCur) || nFs.includes(nCur)) return fs;
    return `${fs} ${current}`;
  }, [fullSessionTranscript, currentQuestionAnswer]);

  // AUTO SCROLL TRANSCRIPT (keeps full-session log in view)
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const el = transcriptEndRef.current;
      if (!el || !el.isConnected) return;
      try {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch {
        /* ignore scroll errors during unmount */
      }
    });
    return () => cancelAnimationFrame(id);
  }, [transcript, interimTranscript, fullSessionTranscript]);

  // ANIMATE AUDIO LEVEL & WAVEFORM (interview: always on while mic stream is live — catches quiet speech)
  useEffect(() => {
    const meterActive = ['interview', 'code'].includes(stage);
    if (!meterActive || !analyserRef.current) {
      if (!meterActive) {
        setAudioLevel(0);
        setFrequencyData(new Array(16).fill(0));
      }
      return;
    }

    let animationFrame: number;
    const updateLevel = () => {
      if (analyserRef.current) {
        const freqData = new Uint8Array(analyserRef.current.frequencyBinCount);
        analyserRef.current.getByteFrequencyData(freqData);
        const timeData = new Uint8Array(analyserRef.current.fftSize);
        analyserRef.current.getByteTimeDomainData(timeData);

        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const freqAvg = freqData.reduce((p, c) => p + c, 0) / freqData.length;
        const currentLevel = Math.max(rms * 380, freqAvg * 14, 0.015);
        setAudioLevel(currentLevel);

        const bars = 16;
        const step = Math.floor(freqData.length / 2 / bars);
        const sampled = [];
        for (let i = 0; i < bars; i++) {
          sampled.push(freqData[i * step]);
        }
        setFrequencyData(sampled);
        animationFrame = requestAnimationFrame(updateLevel);
      }
    };
    updateLevel();
    return () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
    };
  }, [stage, isListening]);

  const isUserMicCaptureAllowed = () =>
    !isSpeakingRef.current && Date.now() >= userMicBlockedUntilRef.current;

  /** Reset agent TTS gate so browser STT can accept results again. */
  const endAgentSpeech = () => {
    setIsSpeaking(false);
    isSpeakingRef.current = false;
    lastAgentUtteranceRef.current = '';
  };

  /** Boost quiet mic input for metering + MediaRecorder (start→end capture). */
  const setupMicAudioGraph = (stream: MediaStream) => {
    if (!stream.getAudioTracks().length) return;
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const audioCtx = audioContextRef.current;
      if (micGainRef.current) {
        try {
          micGainRef.current.disconnect();
        } catch {
          /* ignore */
        }
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const gainNode = audioCtx.createGain();
      gainNode.gain.value = MIC_GAIN_BOOST;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.3;
      source.connect(gainNode);
      gainNode.connect(analyser);
      micGainRef.current = gainNode;
      analyserRef.current = analyser;

      const dest = audioCtx.createMediaStreamDestination();
      gainNode.connect(dest);
      recordingStreamRef.current = new MediaStream([
        ...stream.getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ]);
    } catch {
      recordingStreamRef.current = stream;
    }
  };

  /** Push recognized speech into the live answer panel (browser STT + Whisper). */
  const applyLiveTranscript = (incoming: string, opts?: { interim?: boolean }) => {
    const text = incoming.trim();
    if (!text || isSttHallucination(text)) return;
    setIsListening(true);
    if (opts?.interim) {
      setInterimTranscript(text);
      lastResultTimeRef.current = Date.now();
      browserSttSilentSinceRef.current = 0;
      latestFnRef.current.resetInactivityTimer?.();
      return;
    }
    latestTranscriptRef.current = mergeSpeechTranscript(latestTranscriptRef.current.trim(), text);
    setTranscript(latestTranscriptRef.current.trim());
    setInterimTranscript('');
    lastResultTimeRef.current = Date.now();
    browserSttSilentSinceRef.current = 0;
    latestFnRef.current.resetInactivityTimer?.();
  };

  const getActiveMicStream = (): MediaStream | null => {
    const s =
      recordingStreamRef.current ||
      streamRef.current ||
      currentStream ||
      ((typeof window !== 'undefined' ? (window as any).__cameraStream : null) as MediaStream | null);
    return s && s.getAudioTracks().length > 0 ? s : null;
  };

  /** Always-on recorder on the selected mic — works with laptop mic, wired, or USB headsets. */
  const ensureAnswerRecorder = (): boolean => {
    const activeStream = getActiveMicStream();
    if (!activeStream) return false;

    const existing = mediaRecorderRef.current;
    if (existing) {
      const st = existing.state;
      if (st === 'recording' || st === 'paused') {
        answerCaptureActiveRef.current = true;
        setIsListening(true);
        if (!micOpenSinceRef.current) micOpenSinceRef.current = Date.now();
        return true;
      }
      if (st !== 'inactive') {
        try {
          existing.onstop = null;
          existing.ondataavailable = null;
          existing.stop();
        } catch {
          /* ignore */
        }
        mediaRecorderRef.current = null;
      }
    }

    if (recorderSetupInFlightRef.current) {
      return mediaRecorderRef.current?.state === 'recording';
    }

    recorderSetupInFlightRef.current = true;
    try {
      let mimeType = '';
      const candidateTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      for (const type of candidateTypes) {
        if (MediaRecorder.isTypeSupported(type)) {
          mimeType = type;
          break;
        }
      }

      const recorder = new MediaRecorder(activeStream, mimeType ? { mimeType } : {});
      if (resetMicAfterAgentRef.current) {
        audioChunksRef.current = [];
      }
      recorder.ondataavailable = (e) => {
        if (e.data.size <= 0) return;
        audioChunksRef.current.push(e.data);
        if (audioChunksRef.current.length > 24) {
          audioChunksRef.current = audioChunksRef.current.slice(-24);
        }
      };

      mediaRecorderRef.current = recorder;
      if (recorder.state === 'inactive') {
        try {
          recorder.start(250);
        } catch {
          try {
            if (recorder.state === 'inactive') recorder.start();
          } catch (err) {
            console.warn('MediaRecorder start skipped:', err);
            mediaRecorderRef.current = null;
            return false;
          }
        }
      }

      answerCaptureActiveRef.current = true;
      setIsListening(true);
      if (!micOpenSinceRef.current) micOpenSinceRef.current = Date.now();
      return recorder.state === 'recording' || recorder.state === 'paused';
    } catch (recorderErr) {
      console.error('MediaRecorder setup failed:', recorderErr);
      mediaRecorderRef.current = null;
      return false;
    } finally {
      recorderSetupInFlightRef.current = false;
    }
  };

  const pauseUserMicCapture = () => {
    answerCaptureActiveRef.current = false;
    micOpenSinceRef.current = 0;
    isIntentListeningRef.current = false;
    setInterimTranscript('');
    if (recognitionRef.current && recognitionActiveRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        /* ignore */
      }
      recognitionActiveRef.current = false;
      setIsListening(false);
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.stop();
      } catch {
        /* ignore */
      }
      mediaRecorderRef.current = null;
    }
    audioChunksRef.current = [];
  };

  const scheduleResumeUserMic = (onComplete?: () => void) => {
    userMicBlockedUntilRef.current = Date.now() + AGENT_MIC_COOLDOWN_MS;
    lastAgentUtteranceRef.current = '';
    browserSttSilentSinceRef.current = Date.now();
    isIntentListeningRef.current = true;
    setTimeout(() => {
      if (!isSpeakingRef.current) {
        if (resetMicAfterAgentRef.current) {
          resetMicAfterAgentRef.current = false;
          setTranscript('');
          setInterimTranscript('');
          latestTranscriptRef.current = '';
          audioChunksRef.current = [];
        }
        isManualStopRef.current = false;
        micOpenSinceRef.current = Date.now();
        ensureAnswerRecorder();
        safeStartRecognition();
        onComplete?.();
      }
    }, AGENT_MIC_COOLDOWN_MS);
  };

  const speakInterviewQuestion = (text: string, onComplete?: () => void, category?: string) => {
    let q = text?.trim();
    if (!q || isTerminatingRef.current) return;
    if (category === 'greeting') {
      q = formatInterviewGreetingQuestion(q, user?.name || name);
    } else {
      q = stripTimeGreetingFromQuestion(q, user?.name || name);
    }
    resetMicAfterAgentRef.current = true;
    setFullSessionTranscript('');
    setQuestion(q);
    questionRef.current = q;
    speak(q, onComplete, true);
  };

  const safeStartRecognition = () => {
    const liveAnswerStage = ['interview', 'code'].includes(stage);
    const blockForFullscreen =
      !liveAnswerStage && stage !== 'landing' && !document.fullscreenElement;
    if (showFullscreenWarnRef.current || showTabSwitchWarnRef.current || blockForFullscreen) return;
    if (!isUserMicCaptureAllowed() || isManualStopRef.current || !liveAnswerStage) return;

    isIntentListeningRef.current = true;
    if (!micOpenSinceRef.current) micOpenSinceRef.current = Date.now();
    ensureAnswerRecorder();

    if (!recognitionRef.current) {
      answerCaptureActiveRef.current = true;
      setIsListening(true);
      return;
    }
    if (recognitionActiveRef.current || isStartingRef.current || isResettingRef.current) return;

    try {
      isStartingRef.current = true;
      isResettingRef.current = true;
      recognitionActiveRef.current = false;
      isManualStopRef.current = false;

      try {
        recognitionRef.current.abort();
      } catch {
        /* ignore */
      }

      setTimeout(() => {
        try {
          isResettingRef.current = false;
          if (!isIntentListeningRef.current) {
            isStartingRef.current = false;
            return;
          }
          recognitionRef.current?.start();
        } catch (e: any) {
          if (e.name === 'InvalidStateError') recognitionActiveRef.current = true;
          isStartingRef.current = false;
          ensureAnswerRecorder();
        }
      }, 60);
    } catch (e: any) {
      console.error('General Mic failure:', e);
    } finally {
      setTimeout(() => {
        isStartingRef.current = false;
      }, 600);
    }
  };

  const streamRef = useRef<MediaStream | null>(null);
  const [currentStream, setCurrentStream] = useState<MediaStream | null>(null);
  const [videoDevices, setVideoDevices] = useState<VideoDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [cameraFeedDark, setCameraFeedDark] = useState(false);

  const acquireCameraStream = async (deviceId?: string): Promise<MediaStream> => {
    const audio = await buildAudioConstraints();
    const video = buildVideoConstraints(deviceId);
    try {
      return await navigator.mediaDevices.getUserMedia({
        video,
        audio: {
          ...audio,
          googAutoGainControl: true,
          googNoiseSuppression: true,
          googEchoCancellation: true,
          googHighpassFilter: false,
        } as MediaTrackConstraints,
      });
    } catch {
      console.warn('⚠️ Preferred camera failed — retrying with basic constraints');
      const fallbackVideo = deviceId
        ? { deviceId: { ideal: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: 'user' as const, width: { ideal: 1280 }, height: { ideal: 720 } };
      return navigator.mediaDevices.getUserMedia({ video: fallbackVideo, audio: true });
    }
  };

  const attachCameraStream = async (stream: MediaStream) => {
    await tuneVideoTrack(stream);
    streamRef.current = stream;
    setCurrentStream(stream);
    (window as any).__cameraStream = stream;
    const audioLabel = stream.getAudioTracks()[0]?.label || '';
    headsetMicActiveRef.current = /headset|headphone|earphone|wired|usb|3\.5|jack/i.test(audioLabel);
    if (headsetMicActiveRef.current) {
      console.log('🎧 Headset mic active — Whisper backup prioritized for live transcript');
    }
    setupMicAudioGraph(stream);
    syncCameraToElement(videoRef.current);
    syncCameraToElement(verificationVideoRef.current);
    setTimeout(() => {
      syncCameraToElement(videoRef.current);
      syncCameraToElement(verificationVideoRef.current);
    }, 400);
  };

  const syncCameraToElement = (el: HTMLVideoElement | null) => {
    if (!el) return;
    const s = streamRef.current || (window as any).__cameraStream;
    if (!s) return;

    if (el.srcObject !== s) {
      el.srcObject = s;
      console.log("🎥 Camera synced to element:", el.id || "unnamed");
    }
    el.muted = true;
    el.playsInline = true;
    el.autoplay = true;

    const playVideo = () => {
      if (el.paused) {
        el.play().catch((e) => {
          if (e.name !== "AbortError" && e.name !== "NotAllowedError") {
            console.warn("🎥 Video play delayed/failed:", e.name);
          }
        });
      }
    };
    if (el.readyState >= 2) playVideo();
    else {
      el.onloadedmetadata = playVideo;
      el.onloadeddata = playVideo;
    }
  };

  /** Prefer wired headset/headphone mic when the browser exposes a labeled device. */
  const buildAudioConstraints = async (): Promise<MediaTrackConstraints> => {
    const base: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: 48000,
    };
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
      const preferred =
        mics.find((d) => /headset|headphone|earphone|wired|usb|3\.5|jack/i.test(d.label)) ||
        mics.find((d) => /communications|default/i.test(d.label)) ||
        mics[0];
      if (preferred?.deviceId) {
        headsetMicActiveRef.current = /headset|headphone|earphone|wired|usb|3\.5|jack/i.test(
          preferred.label || ''
        );
        return { ...base, deviceId: { ideal: preferred.deviceId } };
      }
    } catch {
      /* fall back to default mic */
    }
    return base;
  };

  const getInterviewMediaStream = async (): Promise<MediaStream> => {
    const stored =
      typeof window !== 'undefined'
        ? sessionStorage.getItem(CAMERA_DEVICE_STORAGE_KEY) || selectedCameraId || undefined
        : selectedCameraId || undefined;
    return acquireCameraStream(stored || undefined);
  };

  useEffect(() => {
    // Keep camera active from the moment they start the flow (upload stage) until the end
    const isCameraNeeded = ['upload', 'verification', 'calibration', 'instructions', 'interview', 'code'].includes(stage);

    const init = async () => {
      if (isCameraNeeded) {
        // Check if stream is active and tracks are live
        const isStreamActive = streamRef.current &&
          streamRef.current.getTracks().length > 0 &&
          streamRef.current.getVideoTracks()[0]?.readyState === 'live';

        if (isStreamActive) {
          console.log("♻️ Reusing existing camera stream");
          const stream = streamRef.current!;
          void tuneVideoTrack(stream);
          setCurrentStream(stream);
          setupMicAudioGraph(stream);
          syncCameraToElement(videoRef.current);
          syncCameraToElement(verificationVideoRef.current);
          return;
        }

        try {
          console.log(`🎥 Initializing camera for stage: ${stage}`);

          if (!navigator?.mediaDevices) {
            setFeedback("⚠️ Camera API not supported or insecure connection (use HTTPS or localhost).");
            return;
          }

          // Standardized constraints for reliability and speed
          let stream: MediaStream;
          try {
            stream = await getInterviewMediaStream();
          } catch {
            console.warn("⚠️ Balanced camera failed — retrying with basic constraints");
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          }

          await attachCameraStream(stream);
          const cams = await listVideoDevices();
          setVideoDevices(cams);
          const activeId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
          if (activeId) setSelectedCameraId(activeId);

          setFeedback('');
          console.log("✅ Camera stream active");

        } catch (e: any) {
          console.warn("📸 Media Error:", e.name, e.message);
          if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
            setFeedback("⚠️ Camera blocked! Click the 🔒 lock icon in your browser address bar → Allow Camera & Microphone → then refresh.");
          } else if (e.name === 'NotReadableError' || e.name === 'TrackStartError') {
            setFeedback("⚠️ Camera in use by another app (Zoom, Teams). Close them and refresh.");
          } else if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError') {
            setFeedback("⚠️ No camera found. Please connect a webcam and refresh.");
          } else {
            setFeedback(`⚠️ Camera error (${e.name}). Please refresh the page.`);
          }
        }
      } else {
        if (streamRef.current) {
          console.log("🛑 Stopping camera stream (not needed for this stage)");
          streamRef.current.getTracks().forEach(t => t.stop());
          streamRef.current = null;
          recordingStreamRef.current = null;
          micGainRef.current = null;
          setCurrentStream(null);
          (window as any).__cameraStream = null;
          if (audioContextRef.current) { audioContextRef.current.close().catch(() => { }); audioContextRef.current = null; }
          analyserRef.current = null;
        }
      }
    };


    init();

    // --- CAMERA WATCHDOG & RECOVERY ---
    // Aggressive health check ensures tracks are live and elements are playing
    const cameraWatchdog = setInterval(() => {
      if (isCameraNeeded) {
        const s = streamRef.current || (window as any).__cameraStream;
        const tracksDead = !s || s.getTracks().some((t: MediaStreamTrack) => t.readyState === 'ended');

        if (tracksDead) {
          console.warn("📸 Watchdog: Stream dead. Auto-repairing...");
          init();
        } else {
          // Hardware is fine, ensure UI is actually rendering
          syncCameraToElement(videoRef.current);
          syncCameraToElement(verificationVideoRef.current);
        }
      }
    }, 3000);

    return () => {
      clearInterval(cameraWatchdog);
      // HARD CLEANUP: Stop all tracks on unmount or stage change if camera not needed
      if (!['upload', 'verification', 'calibration', 'instructions', 'interview', 'code'].includes(stage)) {
        const s = streamRef.current || (window as any).__cameraStream;
        if (s) {
          console.log("🛑 Global Cleanup: Stopping camera tracks");
          s.getTracks().forEach((t: MediaStreamTrack) => t.stop());
          streamRef.current = null;
          (window as any).__cameraStream = null;
        }
      }
    };
  }, [stage]);

  // Legady ROBUST CAMERA SYNC removed (it's now part of the Watchdog and ref-callbacks)

  const restartCamera = async (deviceId?: string) => {
    console.log("🔄 Force-restarting camera hardware...");
    setFeedback("Restarting camera...");

    const existing = streamRef.current || currentStream || (window as any).__cameraStream;
    if (existing) {
      existing.getTracks().forEach((track: MediaStreamTrack) => track.stop());
    }

    streamRef.current = null;
    setCurrentStream(null);
    (window as any).__cameraStream = null;

    try {
      if (!navigator?.mediaDevices) {
        setFeedback("⚠️ Camera API not supported or insecure connection (use HTTPS or localhost).");
        return;
      }
      const pick = deviceId || selectedCameraId || undefined;
      const stream = await acquireCameraStream(pick);
      if (pick) {
        sessionStorage.setItem(CAMERA_DEVICE_STORAGE_KEY, pick);
        setSelectedCameraId(pick);
      }
      await attachCameraStream(stream);
      const cams = await listVideoDevices();
      setVideoDevices(cams);

      setFeedback("Camera restarted. Face a window or lamp so your face is well lit.");
      console.log("✅ Camera restarted successfully");
    } catch (e: any) {
      console.error("Restart failed:", e);
      setFeedback(`Failed to restart camera: ${e.message}`);
    }
  };

  const switchCamera = async (deviceId: string) => {
    if (!deviceId) return;
    sessionStorage.setItem(CAMERA_DEVICE_STORAGE_KEY, deviceId);
    setSelectedCameraId(deviceId);
    await restartCamera(deviceId);
  };

  // Load camera list + ensure verification video fills the frame
  useEffect(() => {
    if (stage !== 'verification') return;
    const stored = sessionStorage.getItem(CAMERA_DEVICE_STORAGE_KEY) || '';
    if (stored) setSelectedCameraId(stored);
    listVideoDevices().then(setVideoDevices);

    const sync = () => syncCameraToElement(verificationVideoRef.current);
    sync();
    const t1 = setTimeout(sync, 200);
    const t2 = setTimeout(sync, 800);

    const repair = setTimeout(() => {
      const v = verificationVideoRef.current;
      if (!v) return;
      if (v.videoWidth === 0 || v.videoHeight === 0 || v.readyState < 2) {
        console.warn('📸 Verification video empty — auto-restarting camera');
        void restartCamera();
      }
    }, 2500);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(repair);
    };
  }, [stage]);

  // Detect very dark feed and auto-boost preview + prompt user
  useEffect(() => {
    if (stage !== 'verification') {
      setCameraFeedDark(false);
      return;
    }
    const check = () => {
      const v = verificationVideoRef.current;
      if (!v) return;
      const lum = measureVideoBrightness(v);
      if (lum == null) return;
      setCameraFeedDark(lum < 48);
    };
    check();
    const id = setInterval(check, 2000);
    return () => clearInterval(id);
  }, [stage, currentStream]);




  // Fresh answer buffer per question (do not tear down speech recognition — that was freezing the mic).
  useEffect(() => {
    if (!['interview', 'code'].includes(stage)) return;
    isManualStopRef.current = false;
    isStartingRef.current = false;
    lastResultTimeRef.current = Date.now();
    audioChunksRef.current = [];
    latestTranscriptRef.current = '';
  }, [question, stage]);

  // Fresh mic + MediaRecorder when the question text changes (not when isSpeaking toggles).
  useEffect(() => {
    if (!['interview', 'code'].includes(stage) || !question) return;
    if (lastMicQuestionRef.current === question) return;
    lastMicQuestionRef.current = question;
    setFullSessionTranscript('');
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      if (isSpeakingRef.current || fetchingQuestion || isTranscribing) return;
      if (!hasStartedRef.current || !isUserMicCaptureAllowed()) return;
      if (showFullscreenWarnRef.current || showTabSwitchWarnRef.current) return;
      recognitionActiveRef.current = false;
      pauseUserMicCapture();
      setTranscript('');
      setInterimTranscript('');
      latestTranscriptRef.current = '';
      audioChunksRef.current = [];
      micOpenSinceRef.current = 0;
      lastResultTimeRef.current = Date.now();
      browserSttSilentSinceRef.current = Date.now();
      safeStartRecognition();
    }, AGENT_MIC_COOLDOWN_MS + 80);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [question, stage, fetchingQuestion, isTranscribing]);

  // Auto-open mic during interview whenever the agent is not speaking (no tap required).
  useEffect(() => {
    if (!['interview', 'code'].includes(stage) || !question || fetchingQuestion) return;
    if (isSpeaking || isTranscribing) return;
    const t = window.setTimeout(() => {
      if (
        !isSpeakingRef.current &&
        isUserMicCaptureAllowed() &&
        !isManualStopRef.current &&
        hasStartedRef.current
      ) {
        isIntentListeningRef.current = true;
        ensureAnswerRecorder();
        safeStartRecognition();
      }
    }, 350);
    return () => window.clearTimeout(t);
  }, [stage, question, isSpeaking, fetchingQuestion, isTranscribing]);

  // INITIALIZE SPEECH RECOGNITION
  useEffect(() => {
    let recognition: any = null;
    if (typeof window !== 'undefined') {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        recognition = new SpeechRecognition();
        // Non-continuous + onend restart: reliable interim/final results in Chrome/Edge.
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;

        // Language optimization: Prefer Indian English if in India, otherwise US English
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone.toLowerCase();
        const isIndia = tz.includes("calcutta") || tz.includes("kolkata") || tz.includes("india") || tz.includes("asia/kol");
        recognition.lang = isIndia ? 'en-IN' : 'en-US';
        console.log(`🎤 Recognition language set to: ${recognition.lang}`);

        // Heartbeat to detect if the engine is truly alive
        recognition.onsoundstart = () => {
          if (!isUserMicCaptureAllowed()) return;
          console.log("🔊 Engine detected actual sound...");
          lastResultTimeRef.current = Date.now();
        };
        recognition.onspeechstart = () => {
          if (!isUserMicCaptureAllowed()) return;
          lastResultTimeRef.current = Date.now();
        };
        recognition.onspeechend = () => {
          if (!isUserMicCaptureAllowed()) return;
          lastResultTimeRef.current = Date.now();
        };

        recognition.onresult = (event: any) => {
          if (Date.now() < userMicBlockedUntilRef.current) return;
          const liveStage = latestFnRef.current?.stage;
          if (liveStage !== 'interview' && liveStage !== 'code') return;

          setIsListening(true);
          let interimText = '';
          for (let i = event.resultIndex; i < event.results.length; ++i) {
            const result = event.results[i];
            const segment = (result[0]?.transcript || '').trim();
            if (!segment || isSttHallucination(segment)) continue;

            if (result.isFinal) {
              const msSinceMicOpen = Date.now() - userMicBlockedUntilRef.current;
              const filterBleed =
                msSinceMicOpen < 1400 &&
                isLikelyAgentBleed(segment, questionRef.current || '', lastAgentUtteranceRef.current);
              if (!filterBleed) {
                applyLiveTranscript(segment);
              }
            } else {
              interimText += (interimText ? ' ' : '') + segment;
            }
          }

          if (interimText.trim()) {
            applyLiveTranscript(interimText, { interim: true });
          }

          const combined = `${latestTranscriptRef.current.trim()} ${interimText.trim()}`.trim();
          if (combined) {
            const lowerText = combined.toLowerCase();
            const repeatTriggers = ["repeat", "say again", "not clear", "didn't understand", "did not understand", "didn't get you", "did not get you", "clueless"];
            const isRepeatCommand = lowerText.length < 50 && repeatTriggers.some(t => lowerText.includes(t));

            if (isRepeatCommand) {
              setTimeout(() => {
                setTranscript('');
                setInterimTranscript('');
                latestTranscriptRef.current = '';
                try { recognitionInstanceRef.current?.stop(); } catch (e) { }
                speak("No problem, I will repeat the question for you. " + (questionRef.current || ""));
              }, 400);
            }
          }
        };

        recognition.onstart = () => {
          setIsListening(true);
          recognitionActiveRef.current = true;
          isStartingRef.current = false; // Ensure starting flag is cleared on success
          console.log("🎤 Mic is ACTIVE / Listening");
        };

        recognition.onerror = (event: any) => {
          const ignoredErrors = ['no-speech', 'aborted', 'audio-capture', 'network'];
          isStartingRef.current = false; // Ensure starting flag is cleared on error
          if (ignoredErrors.includes(event.error)) return;
          console.error("Recognition error:", event.error);
          setIsListening(false);
          recognitionActiveRef.current = false;
        };

        recognition.onend = () => {
          setIsListening(false);
          recognitionActiveRef.current = false;
          isStartingRef.current = false;
          console.log("🎤 Mic session closed.");

          // LSRW-style: restart immediately while user is still answering
          const liveStage = latestFnRef.current?.stage;
          if (
            isIntentListeningRef.current &&
            !isResettingRef.current &&
            recognition === recognitionInstanceRef.current &&
            (liveStage === 'interview' || liveStage === 'code') &&
            isUserMicCaptureAllowed() &&
            !isManualStopRef.current &&
            hasStartedRef.current
          ) {
            try {
              recognition.start();
              recognitionActiveRef.current = true;
              setIsListening(true);
              return;
            } catch {
              /* fall through to delayed repair */
            }
          }

          if (
            !isResettingRef.current &&
            recognition === recognitionInstanceRef.current &&
            (liveStage === 'interview' || liveStage === 'code') &&
            isUserMicCaptureAllowed() &&
            !isManualStopRef.current &&
            hasStartedRef.current
          ) {
            console.log("🔄 Auto-repairing mic session...");
            setTimeout(() => {
              if (recognition === recognitionInstanceRef.current && !isResettingRef.current) safeStartRecognition();
            }, 300);
          }
        };

        recognitionRef.current = recognition;
        recognitionInstanceRef.current = recognition;
      }
    }

    const watchdog = setInterval(() => {
      const now = Date.now();
      const isStillInInterview = ['interview', 'code'].includes(stage);
      const shouldMicBeOff =
        !isUserMicCaptureAllowed() || isTranscribing || fetchingQuestion || isManualStopRef.current;

      if (hasStartedRef.current && isStillInInterview && !shouldMicBeOff) {
        const rec = mediaRecorderRef.current;
        if (!rec || rec.state === 'inactive') {
          ensureAnswerRecorder();
        }
        const silenceDuration = now - lastResultTimeRef.current;
        const isStalled = recognitionActiveRef.current && silenceDuration > 14000;
        const isMissedSound =
          isUserMicCaptureAllowed() &&
          audioLevel > LIVE_WHISPER_MIN_AUDIO &&
          silenceDuration > 1100 &&
          recognitionActiveRef.current;

        if (isStalled || isMissedSound) {
          console.log(isMissedSound ? "🔥 Mic missed sounds (Low Level). Force Restarting..." : "🔄 Voice engine stalled. Restarting...");
          try {
            recognitionActiveRef.current = false;
            isStartingRef.current = false;
            recognition?.abort();
          } catch (e) { }
          lastResultTimeRef.current = now;
        }

        if (!recognitionActiveRef.current && !isStartingRef.current) {
          console.log("🛠️ Watchdog: Resuming mic listeners...");
          safeStartRecognition();
        }
      }
    }, 2000);

    return () => {
      clearInterval(watchdog);
      if (recognition) {
        try {
          recognition.onend = null;
          recognition.onresult = null;
          recognition.stop();
          recognition.abort();
        } catch (e) { }
        recognitionActiveRef.current = false;
      }
    };
  }, [stage]); // Keep recognition alive across questions — re-init only when stage changes

  // Live Whisper on the actual mic stream — primary path for laptop + wired/USB headsets.
  useEffect(() => {
    if (!['interview', 'code'].includes(stage)) return;

    const tick = async () => {
      if (
        liveWhisperInFlightRef.current ||
        !answerCaptureActiveRef.current ||
        !isUserMicCaptureAllowed() ||
        isTranscribing ||
        fetchingQuestion ||
        showFullscreenWarnRef.current ||
        showTabSwitchWarnRef.current
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastLiveWhisperRef.current < LIVE_WHISPER_INTERVAL_MS) return;

      const micOpenMs = micOpenSinceRef.current ? now - micOpenSinceRef.current : 0;
      const browserSoFar = `${transcript} ${interimTranscript}`.replace(/\s+/g, ' ').trim();
      const sttSilentMs = browserSttSilentSinceRef.current
        ? now - browserSttSilentSinceRef.current
        : micOpenMs;
      const forceWhisper =
        micOpenMs > 500 && (!browserSoFar || sttSilentMs > 700);
      const hasVoice = audioLevel >= LIVE_WHISPER_MIN_AUDIO;

      if (!hasVoice && !forceWhisper) return;
      if (
        browserSoFar.length > 4 &&
        now - lastResultTimeRef.current < LIVE_WHISPER_STT_COOLDOWN_MS &&
        !forceWhisper
      ) {
        return;
      }

      const chunks = audioChunksRef.current;
      if (!chunks.length) {
        ensureAnswerRecorder();
        return;
      }
      const recentChunks = chunks.slice(-8);
      const blob = new Blob(recentChunks, { type: 'audio/webm' });
      if (blob.size < 64) return;

      liveWhisperInFlightRef.current = true;
      lastLiveWhisperRef.current = now;
      try {
        const formData = new FormData();
        formData.append('audio', blob, 'live.webm');
        const res = await fetch(`${getApiUrl('/api/transcribe')}`, { method: 'POST', body: formData });
        const data = await res.json();
        if (data.status === 'success' && data.transcript) {
          const t = String(data.transcript).trim();
          if (t) applyLiveTranscript(t);
        }
      } catch {
        /* Whisper optional — browser STT may still contribute */
      } finally {
        liveWhisperInFlightRef.current = false;
      }
    };

    const id = setInterval(() => {
      void tick();
    }, 180);
    return () => clearInterval(id);
  }, [stage, audioLevel, isTranscribing, fetchingQuestion, transcript, interimTranscript]);

  const handleSubmitAnswer = async () => {
    if (showFullscreenWarnRef.current || showTabSwitchWarnRef.current) return;
    if (fetchingQuestion || isTranscribing) return; // Busy lock

    if (typeof window !== 'undefined') {
      window.speechSynthesis.cancel();
      isIntentListeningRef.current = false;
      if (recognitionRef.current) {
        try { recognitionRef.current.stop(); } catch (e) { }
      }
    }
    recognitionActiveRef.current = false;
    setIsListening(false);

    const browserCombinedBeforeSubmit = (
      latestTranscriptRef.current.trim() ||
      (transcript.trim() + ' ' + interimTranscript.trim())
    ).replace(/\s+/g, ' ').trim();

    // STOP WHISPER RECORDING & TRANSCRIBE (fast path when live text already captured)
    let finalUserAns = browserCombinedBeforeSubmit;
    const hasLiveText = browserCombinedBeforeSubmit.length > 1;
    const hasRecordedAudio =
      audioChunksRef.current.some((c) => c.size > 64) ||
      (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording');

    if (
      !hasLiveText &&
      hasRecordedAudio &&
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      setIsTranscribing(true);
      const recorder = mediaRecorderRef.current;

      const whisperTranscript = await new Promise<string>((resolve) => {
        recorder.onstop = async () => {
          const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
          const formData = new FormData();
          formData.append('audio', audioBlob, 'answer.webm');

          try {
            console.log("⏳ Sending audio to Whisper for high-accuracy processing...");
            const transRes = await fetch(getApiUrl('/api/transcribe'), {
              method: "POST",
              body: formData
            });
            const transData = await transRes.json();
            if (transData.status === 'success' && transData.transcript) {
              console.log("✨ Whisper Result:", transData.transcript);
              resolve(transData.transcript);
            } else {
              resolve(finalUserAns); // Fallback to browser recognition
            }
          } catch (e) {
            console.error("Whisper Error:", e);
            resolve(finalUserAns);
          }
        };
        recorder.stop();
      });

      finalUserAns = whisperTranscript;
      setIsTranscribing(false);
    } else if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        /* ignore */
      }
    } else if (!finalUserAns && audioChunksRef.current.length > 0) {
      setIsTranscribing(true);
      try {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        if (audioBlob.size > 64) {
          const formData = new FormData();
          formData.append('audio', audioBlob, 'answer.webm');
          const transRes = await fetch(getApiUrl('/api/transcribe'), { method: 'POST', body: formData });
          const transData = await transRes.json();
          if (transData.status === 'success' && transData.transcript) {
            finalUserAns = String(transData.transcript).trim();
          }
        }
      } catch {
        /* keep browser transcript if any */
      } finally {
        setIsTranscribing(false);
      }
    }

    if (!isMeaningfulAnswer(finalUserAns)) {
      finalUserAns = '';
    }

    // Determine NEXT category immediately to pre-fetch without lag
    let nextCount = phaseCount + 1;
    let nextIdx = phaseIndex;
    const currentThreshold = getPhaseThreshold(phaseIndex);
    if (nextCount >= currentThreshold) {
      nextIdx = phaseIndex + 1;
      nextCount = 0;
    }
    const nextCat = nextIdx < PHASES.length ? PHASES[nextIdx] : null;

    setFetchingQuestion(true);
    setTranscript('');
    setInterimTranscript('');
    latestTranscriptRef.current = '';
    setFeedback("");

    const isIcebreaker = ['warmup', 'general', 'intro'].includes(phase);

    try {
      const controller = new AbortController();
      const answerTimeout = window.setTimeout(() => controller.abort(), 90000);
      const res = await fetch(`${getApiUrl('/api/interview/answer')}`, {
        method: "POST",
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          question: question,
          answer: finalUserAns,
          next_category: (nextCat && nextCat !== 'code') ? nextCat : null,
          session_id: workflowSessionId
        })
      });
      window.clearTimeout(answerTimeout);
      const data = await res.json();

      if (isTerminatingRef.current) {
        setFetchingQuestion(false);
        return;
      }

      // If we got the next question in the same response, use it immediately!
      if (data.next_question) {
        setFetchingQuestion(false);

        // Trust the backend entirely for flow progression
        if (data.next_category) {
          setPhase(data.next_category);
        }
        hasRepeatedRef.current = false;

        if ((data.next_category === 'coding' || data.next_category === 'code') && codingRoundCompletedRef.current) {
          finishCodingRoundAndContinue();
        } else         if ((data.next_category === 'coding' || data.next_category === 'code') && !codingRoundCompletedRef.current) {
          const codeIdx = PHASES.findIndex((p) => p === 'code');
          if (codeIdx >= 0) {
            setPhaseIndex(codeIdx);
            setPhase('code');
            setPhaseCount(0);
          }
          startCodingRound();
        } else if (data.next_category === 'conclusion') {
          setFetchingQuestion(false);
          speakInterviewQuestion(data.next_question, () => {
            void completeInterviewSession({ success: true, redirectDashboard: true });
          }, data.next_category);
        } else {
          setFetchingQuestion(false);
          speakInterviewQuestion(data.next_question, undefined, data.next_category);
        }
      } else {
        setFetchingQuestion(false);
        // Fallback or move to code/termination
        handlePhaseProgress();
      }
    } catch (e) {
      console.error("Answer submission failed", e);
      setFetchingQuestion(false);
      handlePhaseProgress();
    } finally {
      setIsTranscribing(false);
    }

    setFeedback("");
  };

  const handlePhaseProgress = (acknowledgment?: string) => {
    if (isTerminatingRef.current) return;
    let nextCount = phaseCount + 1;
    let nextIndex = phaseIndex;

    // Questions per phase matching user's request
    const threshold = getPhaseThreshold(phaseIndex);

    if (nextCount >= threshold) {
      nextIndex = phaseIndex + 1;
      nextCount = 0;
    }

    setPhaseCount(nextCount);
    setPhaseIndex(nextIndex);

    if (nextIndex >= PHASES.length) {
      handleTermination("Interview completed successfully.");
      return;
    }

    let nextPhase = PHASES[nextIndex];
    if (nextPhase === 'code' && codingRoundCompletedRef.current) {
      const skipIdx = advanceIndexPastCodePhases(nextIndex);
      if (skipIdx >= PHASES.length) {
        handleTermination("Interview completed successfully.");
        return;
      }
      nextIndex = skipIdx;
      setPhaseIndex(skipIdx);
      nextPhase = PHASES[skipIdx];
    }
    setPhase(nextPhase);
    hasRepeatedRef.current = false;
    isManualStopRef.current = false; // Reset manual stop for new interaction

    if (nextPhase === 'code') {
      startCodingRound();
    } else {
      fetchNextQuestion(nextPhase);
    }
  };

  const fetchNextQuestion = async (cat: string) => {
    setFetchingQuestion(true);
    try {
      const apiUrl = getApiUrl(
        `/api/interview/question?category=${cat}&user_id=${user?.id || ''}&section=${searchParams?.get('section') || ''}&mode=${searchParams?.get('mode') || ''}&session_id=${encodeURIComponent(workflowSessionId || '')}`
      );
      const res = await fetch(apiUrl, { headers: getAuthHeaders() });
      if (isTerminatingRef.current) {
        setFetchingQuestion(false);
        return;
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        const msg = errData.message || "Interview node locked. 0 Credits remaining.";
        setFeedback("⚠️ " + msg);
        if (!isTerminatingRef.current && stage !== 'interview' && stage !== 'code') {
          speak(msg);
          setTimeout(() => router.push('/pricing'), 3000);
        }
        return;
      }
      if (res.status === 409 && cat === 'greeting') {
        await fetch(`${getApiUrl('/api/interview/reset')}`, { method: 'POST' }).catch(() => {});
        const retry = await fetch(apiUrl);
        if (!retry.ok) {
          setFeedback('⚠️ Session not ready. Please refresh and start again.');
          setFetchingQuestion(false);
          return;
        }
        const retryData = await retry.json();
        const rq = (retryData.question || '').trim();
        if (rq && !isTerminatingRef.current) {
          speakInterviewQuestion(rq, undefined, 'greeting');
        }
        setFetchingQuestion(false);
        return;
      }
      const data = await res.json();

      if (isTerminatingRef.current) {
        setFetchingQuestion(false);
        return;
      }
      
      if (data.status === 'error') {
        const err = data.message || "Error fetching question.";
        setFeedback("⚠️ " + err);
        if (data.code === 'NO_RESUME') {
          speak(
            'Your resume is not loaded. Please upload your resume PDF again to continue with personalized questions.',
            () => setStage('upload'),
            true
          );
          setTimeout(() => setStage('upload'), 3000);
          return;
        }
        if (!isTerminatingRef.current) {
          speak("I'm sorry, I'm having trouble fetching the next question. Please check your connection.");
        }
        return;
      }

      const q = (data.question || '').trim();
      if (!q) {
        setFeedback('⚠️ No question received from server. Retrying…');
        if (!isTerminatingRef.current) {
          speak('I did not receive the next question. Please wait a moment while I try again.', () => {
            setTimeout(() => fetchNextQuestion(cat), 1500);
          });
        }
        return;
      }
      setQuestion(q);
      questionRef.current = q;
      if (!isTerminatingRef.current) {
        speakInterviewQuestion(q, undefined, cat);
      } else {
        setQuestion(q);
        questionRef.current = q;
      }
      setFetchingQuestion(false);
    } catch (e) {
      console.error(e);
    } finally {
      setFetchingQuestion(false);
    }
  };

  const startCodingRound = async () => {
    setLoading(true);
    try {
      const res = await fetch(getApiUrl('/api/get_problems'));
      const data = await res.json();
      if (isTerminatingRef.current) {
        setLoading(false);
        return;
      }
      if (data.status === 'success' && data.problems.length > 0) {
        const normalized = data.problems.slice(0, 2).map((p: Record<string, unknown>) => normalizeCodingProblem(p));
        setCodingProblems(normalized);
        setCurrentCodingIdx(0);
        setCodeAnswer(getCodingStarterTemplate(codingLanguage, normalized[0]));
        setStage('code');
        const codingPrompt = "Now, let's move to a coding challenge. I will give you two problems. Please solve the current problem on the screen using any language you are comfortable with.";
        speak(codingPrompt);
        questionRef.current = codingPrompt;
      } else {
        // Skip if no problems
        handlePhaseProgress();
      }
    } catch (e) {
      handlePhaseProgress();
    } finally {
      setLoading(false);
    }
  };

  const handleRunCode = async () => {
    const currentProblem = codingProblems[currentCodingIdx];
    if (!currentProblem || !codeAnswer.trim()) {
      setFeedback("⚠️ Please write some code first.");
      return;
    }

    setIsRunningCode(true);
    setCodingOutput("⏳ Running test cases on Judge0...\n");

    const testCases = currentProblem.test_cases || currentProblem.testCases || [];
    if (!testCases.length) {
      setCodingOutput("⚠️ No test cases for this problem.");
      setIsRunningCode(false);
      return;
    }

    try {
      const res = await apiFetch('/api/run_code', {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: codingLanguage,
          source_code: codeAnswer,
          test_cases: testCases,
          problem: currentProblem,
          problem_type: currentProblem.type || "stdin",
          function_name: currentProblem.function_name,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        const msg = data.message || "Judge0 execution failed. Check JUDGE0_URL in backend/.env";
        setCodingOutput(`❌ ${msg}`);
        if (!isTerminatingRef.current) {
          speak(msg, undefined, true);
        }
        setIsRunningCode(false);
        return;
      }

      const passed = data.passed ?? 0;
      const total = data.total ?? testCases.length;
      const logs: string[] = [];

      for (const r of data.results || []) {
        if (r.passed) {
          logs.push(`✅ Test Case ${r.index}: Passed`);
        } else {
          logs.push(`❌ Test Case ${r.index}: Failed`);
          logs.push(`   Expected: [${r.expected}]`);
          logs.push(`   Got: [${r.actual || "(empty)"}]`);
          if (r.stderr) logs.push(`   Error: ${r.stderr}`);
        }
      }

      logs.push("\n--------------------");
      if (data.all_passed) {
        logs.push(`✅ Correct! All ${total} test cases passed.`);
      } else {
        logs.push(`Result: ${passed} / ${total} test cases passed — not fully correct yet.`);
      }

      setCodingOutput(logs.join("\n"));
      setLastCodingStats({ passed, total });

      if (!isTerminatingRef.current) {
        if (data.all_passed) {
          speak(
            `Excellent. Your solution is correct. All ${total} test cases passed.`,
            undefined,
            true
          );
        } else {
          speak(
            `Your solution is not fully correct yet. ${passed} out of ${total} test cases passed. Review the expected output and try again.`,
            undefined,
            true
          );
        }
      }
    } catch {
      setCodingOutput("❌ Could not reach the code runner. Is the backend running with Judge0 configured?");
    }

    setIsRunningCode(false);
  };

  const handleSubmitCode = async () => {
    if (showFullscreenWarnRef.current || showTabSwitchWarnRef.current) return;
    if (!codeAnswer.trim()) {
      setFeedback("⚠️ Please write your solution before submitting.");
      return;
    }

    const problem = codingProblems[currentCodingIdx];
    const testCases = problem.test_cases || problem.testCases || [];

    let submitStats = { ...lastCodingStats };
    if (testCases.length > 0) {
      try {
        const checkRes = await apiFetch('/api/run_code', {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            language: codingLanguage,
            source_code: codeAnswer,
            test_cases: testCases,
            problem,
            problem_type: problem.type || "stdin",
            function_name: problem.function_name,
          }),
        });
        const checkData = await checkRes.json();
        if (checkRes.ok) {
          submitStats = { passed: checkData.passed ?? 0, total: checkData.total ?? testCases.length };
          setLastCodingStats(submitStats);
          if (!checkData.all_passed) {
            const logs: string[] = [];
            for (const r of checkData.results || []) {
              if (r.passed) logs.push(`✅ Test Case ${r.index}: Passed`);
              else {
                logs.push(`❌ Test Case ${r.index}: Failed`);
                logs.push(`   Expected: [${r.expected}]`);
                logs.push(`   Got: [${r.actual || "(empty)"}]`);
              }
            }
            logs.push(`\nResult: ${submitStats.passed} / ${submitStats.total} passed — submitting your attempt.`);
            setCodingOutput(logs.join("\n"));
          }
        } else if (submitStats.total === 0) {
          submitStats = { passed: 0, total: testCases.length };
        }
      } catch {
        if (submitStats.total === 0 && testCases.length > 0) {
          submitStats = { passed: 0, total: testCases.length };
        }
      }
    }

    setLoading(true);

    try {
      const res = await apiFetch('/api/submit_code', {
        method: "POST",
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problem_id: problem.id,
          title: problem.title,
          code: codeAnswer,
          language: codingLanguage,
          test_cases_passed: submitStats.passed,
          total_test_cases: submitStats.total,
          coding_round_complete: currentCodingIdx >= codingProblems.length - 1,
        })
      });

      if (isTerminatingRef.current) {
        setLoading(false);
        return;
      }

      const allPassed = submitStats.total > 0 && submitStats.passed === submitStats.total;
      if (currentCodingIdx < codingProblems.length - 1) {
        setCurrentCodingIdx(prev => prev + 1);
        setLastCodingStats({ passed: 0, total: 0 });
        speak(
          allPassed
            ? "Correct solution submitted. Here is your next problem."
            : "Solution submitted with partial test results. Here is your next problem.",
          undefined,
          true
        );
      } else {
        speak(
          allPassed
            ? "Coding round complete. Your solutions were correct. Let's continue with the remaining interview questions."
            : "Coding round complete. Let's continue with the remaining interview questions.",
          () => {
            finishCodingRoundAndContinue();
          },
          true
        );
      }
    } catch (e) {
      setFeedback("⚠️ Submission failed. Continuing...");
      finishCodingRoundAndContinue();
    } finally {
      setLoading(false);
    }
  };
  // --- UTILITIES MOVED TO TOP FOR VISIBILITY ---
  const handleDownloadReport = async (isManual = false) => {
    if (!isManual && hasDownloadedRef.current) return;
    if (!isManual) hasDownloadedRef.current = true;
    if (isDownloadingReport) return;

    setIsDownloadingReport(true);
    try {
      let id = interviewIdRef.current || interviewId;

      // Terminated sessions may not have interview_id yet — finalize on the server first.
      if (!id && user?.id && workflowSessionId) {
        const finRes = await fetch(`${getApiUrl('/api/interview/finish')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: user.id,
            session_id: workflowSessionId,
            interview_id: interviewIdRef.current || interviewId,
            terminated: stage === 'report',
          }),
        });
        const finData = await finRes.json();
        if (finData.status === 'success' && finData.interview_id != null) {
          id = String(finData.interview_id);
          interviewIdRef.current = id;
          setInterviewId(id);
          setReportData(finData);
        }
      }

      const params = new URLSearchParams();
      if (id) params.set('id', id);
      if (user?.plan_id) params.set('plan_id', String(user.plan_id));
      const qs = params.toString();
      const url = getApiUrl(`/api/download_report${qs ? `?${qs}` : ''}`);

      const res = await fetch(url, { headers: getAuthHeaders() });
      if (!res.ok) {
        let msg = 'Failed to download report.';
        try {
          const err = await res.json();
          msg = err.message || err.details || msg;
        } catch {
          /* response may not be JSON */
        }
        alert(msg);
        return;
      }

      const blob = await res.blob();
      const cd = res.headers.get('content-disposition');
      let filename = id ? `Incident_Report_${id}.pdf` : 'Incident_Report.pdf';
      if (cd) {
        const match = /filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i.exec(cd);
        if (match?.[1]) filename = decodeURIComponent(match[1].trim());
      }

      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(blobUrl);
    } catch {
      alert('Could not download report. Ensure the backend is running on port 5000.');
    } finally {
      setIsDownloadingReport(false);
    }
  };

  const enterFullScreen = () => {
    if (typeof document !== 'undefined') {
      document.documentElement.requestFullscreen().catch(() => { });
    }
  };

  // Helper to terminate and generate report
  const handleTermination = (reason: string) => {
    if (isTerminatingRef.current) return;
    cancelPendingVoice();

    // Dismiss security overlays immediately — they use z-[300+] and would otherwise
    // stay mounted and block clicks on the results / access-terminated screens.
    setShowFullscreenWarn(false);
    showFullscreenWarnRef.current = false;
    setShowTabSwitchWarn(false);
    showTabSwitchWarnRef.current = false;
    setShowEndConfirm(false);

    const isSuccess = reason.toLowerCase().includes("successfully");

    void completeInterviewSession({
      success: isSuccess,
      reason,
      redirectDashboard: isSuccess,
      showResultsStage: false,
    });

    if (!isSuccess) {
      speak(reason, undefined, true, true);
    }
  };

  /** Upload one camera frame as proctor evidence before ending session (required for fair termination + PDF). */
  async function terminateWithCameraEvidence(reason: string, eventType: string, detailMsg: string) {
    if (typeof window === 'undefined') return;
    let activeVideo: HTMLVideoElement | null =
      (document.getElementById('main-video') as HTMLVideoElement | null) || videoRef.current;
    if ((!activeVideo || activeVideo.readyState < 2) && stage === 'verification') {
      activeVideo = document.getElementById('verification-video') as HTMLVideoElement | null;
    }
    if (!activeVideo || activeVideo.readyState < 2) {
      handleTermination(reason);
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setFeedback('⚠️ Could not capture camera proof (graphics error).');
        return;
      }
      ctx.drawImage(activeVideo, 0, 0, 640, 480);
      const img = canvas.toDataURL('image/jpeg', 0.75);
      const res = await fetch(`${getApiUrl('/proctor/event')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: proctorJsonBody({
          type: eventType,
          message: detailMsg,
          severity: 'HIGH',
          image: img,
        }),
      });
      if (!res.ok) {
        setFeedback('⚠️ Failed to upload incident evidence. Check your connection, then try again.');
        return;
      }
    } catch {
      handleTermination(reason);
      return;
    }
    handleTermination(reason);
  }

  /** Proctor warning layers (z 300+) must not cover report/results — they would steal all clicks. */
  useEffect(() => {
    if (stage !== 'report' && stage !== 'results') return;
    setShowFullscreenWarn(false);
    showFullscreenWarnRef.current = false;
    setShowTabSwitchWarn(false);
    showTabSwitchWarnRef.current = false;
    setShowEndConfirm(false);
  }, [stage]);

  // FORCE FULLSCREEN ON STAGE CHANGE
  useEffect(() => {
    // Guidelines: stay windowed so the browser does not show the black "press Esc" fullscreen bar.
    if (stage === 'instructions') {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      return;
    }
    const fullscreenOnEnterStages = ['verification', 'calibration', 'interview', 'code'];
    if (fullscreenOnEnterStages.includes(stage)) {
      enterFullScreen();
    }
  }, [stage]);

  // Tell backend which UI stage is active — termination only runs during interview/code.
  useEffect(() => {
    const proctorStageMap: Record<string, string> = {
      verification: 'verification',
      calibration: 'calibration',
      instructions: 'instructions',
      interview: 'interview',
      code: 'code',
    };
    const mapped = proctorStageMap[stage];
    if (!mapped) return;
    fetch(`${getApiUrl('/proctor/stage')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: proctorJsonBody({ stage: mapped }),
    }).catch(() => {});
    if (stage === 'instructions') {
      isTerminatingRef.current = false;
      fetch(`${getApiUrl('/proctor/reset')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: proctorJsonBody(),
      }).catch(() => {});
    }
  }, [stage, apiBase]);

  // STABLE VIOLATION LOGIC
  useEffect(() => {
    const monitoringStages = ['verification', 'calibration', 'instructions', 'interview', 'code'];
    const userPlan = Number(user?.plan_id || 0);

    // GATING: Warnings for all monitored stages; hard termination on repeat violations for plan 2+ (ATS Pro and above).
    if (!monitoringStages.includes(stage)) return;

    const check = () => {
      // Re-verify stage inside check for safety
      if (!monitoringStages.includes(stage)) return;
      const isExited = !document.fullscreenElement;
      const isHidden = document.visibilityState === 'hidden';
      const liveInterview = stage === 'interview' || stage === 'code';

      if (isExited) {
        if (showFullscreenWarnRef.current) return;

        fullscreenWarnCountRef.current += 1;

        void postProctorEvent({
          type: "FULLSCREEN_EXIT",
          message: `User exited full screen mode (Attempt ${fullscreenWarnCountRef.current})`,
          severity: "CRITICAL",
        }, true);

        if (liveInterview || fullscreenWarnCountRef.current >= FULLSCREEN_EXITS_BEFORE_TERMINATE) {
          void terminateWithCameraEvidence(
            'Security violation: Fullscreen was left during the interview. Ending session and generating your report.',
            'FULLSCREEN_TERMINATION',
            `Fullscreen exit — evidence frame (attempt ${fullscreenWarnCountRef.current}).`
          );
          return;
        }
        setShowFullscreenWarn(true);
        showFullscreenWarnRef.current = true;
        try {
          window.speechSynthesis.cancel();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          if (recognitionRef.current) {
            recognitionRef.current.stop();
            recognitionActiveRef.current = false;
            setIsListening(false);
          }
          if ((window as any).audioRef?.current) {
            (window as any).audioRef.current.pause();
            (window as any).audioRef.current = null;
          }
        } catch (e) { }
        speak("Full screen exited.");
      }

      if (isHidden) {
        const now = Date.now();
        if (now - lastTabAwayRecordedAtRef.current < TAB_AWAY_DEBOUNCE_MS) return;
        lastTabAwayRecordedAtRef.current = now;

        tabSwitchCountRef.current += 1;
        void postProctorEvent({
          type: "TAB_SWITCH",
          message: `Tab switch detected (Attempt ${tabSwitchCountRef.current})`,
          severity: "CRITICAL",
        }, true);
        if (tabSwitchCountRef.current > MAX_TAB_SWITCHES_ALLOWED) {
          void terminateWithCameraEvidence(
            'Security violation: Tab or window was switched during the interview. Ending session and generating your report.',
            'TAB_SWITCH_TERMINATION',
            `Tab/window blur — evidence frame (attempt ${tabSwitchCountRef.current}).`
          );
          return;
        }
        setShowTabSwitchWarn(true);
        showTabSwitchWarnRef.current = true;
        try {
          window.speechSynthesis.cancel();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          if (recognitionRef.current) {
            recognitionRef.current.stop();
            recognitionActiveRef.current = false;
            setIsListening(false);
          }
          if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current = null;
          }
        } catch (e) { }
      } else {
        // Returned from hidden state
        if (showTabSwitchWarnRef.current) {
          setShowTabSwitchWarn(false);
          showTabSwitchWarnRef.current = false;
          // Auto-resume if in interview or code stage
          if (!showFullscreenWarnRef.current) {
            if (stage === 'interview') {
              setTimeout(() => {
                if (questionRef.current) speak("Returning to the interview. " + questionRef.current);
              }, 500);
            } else if (stage === 'code') {
              setTimeout(() => {
                speak("Returning to the coding challenge.");
              }, 500);
            }
          }
        }
      }
    };

    const handleFsChange = () => {
      if (!document.fullscreenElement) {
        check();
      } else {
        setShowFullscreenWarn(false);
        showFullscreenWarnRef.current = false;
        // Safety: ensure any stuck audio or speech state is cleared on return
        try {
          window.speechSynthesis.cancel();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          isManualStopRef.current = false; // Allow auto-resume
        } catch (e) { }

        // Explicitly resume interview flow - verbal nudge as requested ("it should ask right")
        setTimeout(() => {
          if (stage === 'interview') {
            if (questionRef.current) {
              speak("Resuming. " + questionRef.current);
            } else {
              safeStartRecognition();
            }
          } else if (stage === 'code') {
            speak("Returning to the coding challenge.");
          }
        }, 500);
      }
    };

    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('visibilitychange', check);

    const unlockAudio = () => {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      if (audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume().then(() => {
          console.log("🔊 Audio Context Unlocked via user interaction");
        });
      }
    };
    window.addEventListener('click', unlockAudio);

    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('click', unlockAudio);
    };
  }, [stage, showFullscreenWarn, question, user?.plan_id]); // Re-bind when plan loads; tab/fullscreen limits use plan tier

  // PROCTORING POLL & FRAME LOGIC
  useEffect(() => {
    const userPlan = Number(user?.plan_id || 0);
    // Continuous monitoring from verification onwards — plan 2+ (server + YOLO); plan 0–1 skips frame pipeline.
    if (!['verification', 'calibration', 'instructions', 'interview', 'code'].includes(stage)) return;
    const detectExtensions = () => {
      // Check for common extension attributes or injected elements
      const indicators = [
        'data-gr-ext-installed', // Grammarly
        'data-grammarly-part',
        'data-extension-id', // Generic extension ID attribute
      ];

      const hasIndicators = indicators.some(attr =>
        document.documentElement.hasAttribute(attr) ||
        document.body.hasAttribute(attr) ||
        document.querySelector(`[${attr}]`)
      );

      // Check for unexpected scripts or iframes (common in extensions)
      const scripts = document.getElementsByTagName('script');
      const hasSuspiciousScript = Array.from(scripts).some(s =>
        s.src.includes('chrome-extension://') || s.src.includes('grammarly')
      );

      return hasIndicators || hasSuspiciousScript;
    };

    const poll = async () => {
      // SKIP termination checks during verification stage
      // Verification failures should stay on verification page, not trigger termination
      if (stage === 'verification') return;

      // EXTENSION CHECK
      if (detectExtensions() && (stage === 'interview' || stage === 'code')) {
        void terminateWithCameraEvidence(
          'Security Violation: Browser extensions (like Grammarly or Translate) detected. Please disable all extensions to continue.',
          'EXTENSION_TERMINATION',
          'Browser extension / injected script indicators visible at termination time.'
        );
        return;
      }

      // poll every 2s for backend-triggered termination (ID fraud)
      try {
        const res = await fetch(proctorStatusUrl());
        const data = await res.json();
        const terminateStages = ['interview', 'code'];
        if (data.should_terminate && terminateStages.includes(stage)) {
          handleTermination(data.termination_reason || "Critical security violation detected. The interview is being terminated.");
        }
      } catch (e) { }
    };
    const sendFrame = async () => {
      if (proctorFrameInFlightRef.current || verifyingRef.current) return;
      let activeVideo = null;
      if (stage === 'verification') {
        activeVideo = document.getElementById('verification-video') as HTMLVideoElement;
      } else {
        activeVideo = document.getElementById('main-video') as HTMLVideoElement || videoRef.current;
      }

      if (!activeVideo || activeVideo.readyState < 2) return;

      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 480;
      canvas.getContext('2d')?.drawImage(activeVideo, 0, 0, 640, 480);
      const img = canvas.toDataURL('image/jpeg', 0.8);
      proctorFrameInFlightRef.current = true;
      try {
        const res = await fetch(getApiUrl('/proctor/process_frame'), {
          method: "POST", headers: { 'Content-Type': 'application/json' }, body: proctorJsonBody({ image: img })
        });
        if (!res.ok) return;
        const data = await res.json();
        const warning = data.warning || data.current_warning || '';
        const sanitizedWarning =
          (stage === 'interview' || stage === 'code') &&
          /eyes closed|squinting|\bear\s*:/i.test(String(warning))
            ? ''
            : warning;

        // Optimize: Only update state if something changed
        setProctorStatus(prev => {
          // SMOOTHING: Only mark face as undetected if it fails for multiple frames.
          // This prevents flickering red warnings during verification.
          const isFaceDetected = data.face_detected;
          
          if (!isFaceDetected) {
            noFaceRef.current += 1;
          } else {
            noFaceRef.current = 0;
          }

          // Verification: faster face-ready UI; interview: 2-frame smoothing against flicker
          const smoothFaceDetected =
            stage === 'verification' ? noFaceRef.current < 1 : noFaceRef.current < 2;

          // During interview/code, ignore live identity_match flicker (lighting/pose); only verification uses it.
          const im =
            stage === 'verification'
              ? identityGatePassed
                ? true
                : null
              : stage === 'interview' || stage === 'code'
                ? null
                : typeof data.identity_match === 'boolean'
                  ? data.identity_match
                  : prev.identityMatch;

          if (prev.face === smoothFaceDetected && prev.warning === sanitizedWarning && prev.identityMatch === im) return prev;
          return { face: smoothFaceDetected, warning: sanitizedWarning, identityMatch: im };
        });

        // Terminate on backend flag or proctor violation phrases (gadget, multiple people, etc.)
        const terminateStages = ['interview', 'code'];
        if (terminateStages.includes(stage) && data.should_terminate) {
          const reason = data.termination_reason || "Security Violation Detected. Interview Terminated.";
          void terminateWithCameraEvidence(reason, 'PROCTOR_TERMINATION', reason);
          return;
        }

        if (terminateStages.includes(stage)) {
          if (!data.face_detected) {
            if (faceAbsentSinceRef.current === null) {
              faceAbsentSinceRef.current = Date.now();
            } else if (Date.now() - faceAbsentSinceRef.current >= FACE_ABSENT_TERMINATE_MS) {
              faceAbsentSinceRef.current = null;
              void terminateWithCameraEvidence(
                'Interview ended: your face was not visible in the camera for more than 30 seconds.',
                'NO_FACE_TIMEOUT',
                'Face not visible for 30+ seconds — evidence frame.'
              );
              return;
            }
          } else {
            faceAbsentSinceRef.current = null;
          }
        }

        const fwRaw = (data.warning || data.current_warning || '') as string;
        const fwLower = fwRaw.toLowerCase();
        const violationTerminatePhrase =
          fwLower.includes('interview ended') ||
          fwLower.includes('interview terminated') ||
          fwLower.includes('prohibited item') ||
          fwLower.includes('prohibited object') ||
          fwLower.includes('prohibited gadget') ||
          fwLower.includes('multiple people') ||
          fwLower.includes('not visible for over') ||
          fwLower.includes('not visible for more than');

        if (terminateStages.includes(stage) && violationTerminatePhrase) {
          const reason =
            data.termination_reason ||
            fwRaw.replace(/^⚠️\s*/i, '').trim() ||
            'Security violation detected. Interview terminated.';
          void terminateWithCameraEvidence(reason, 'PROCTOR_TERMINATION', reason);
          return;
        }

        const proctorStages = ['calibration', 'instructions', 'interview', 'code'] as const;
        const isFaceMissingSpeech =
          fwRaw &&
          /face not detected|stay in frame|not visible|return to camera|camera view|interview ends in|without returning|30 second|over 30|45 second|over 45|visible for \d+s/i.test(
            fwRaw
          );
        const isFocusSpeech =
          fwLower.includes('movement') ||
          fwLower.includes('looking down') ||
          fwLower.includes('look up at the camera') ||
          fwLower.includes('look directly at the screen') ||
          fwLower.includes('center yourself');

        const faceOffCamera = !data.face_detected && noFaceRef.current >= 5;
        if (isFaceMissingSpeech || faceOffCamera) {
          const warnText =
            fwRaw.replace(/^⚠️\s*/i, '').trim() ||
            'Please stay in frame — your face must remain visible in the camera.';
          const now = Date.now();
          if (stage === 'interview' || stage === 'code') {
            setShowNoFaceWarn(true);
            showNoFaceWarnRef.current = true;
            setFeedback('⚠️ ' + warnText);
            if (now - lastFaceMissingSpeechRef.current > FACE_WARN_SPEAK_MS) {
              speak(
                'Please stay in frame. We need to see your face clearly in the camera.',
                undefined,
                true
              );
              lastFaceMissingSpeechRef.current = now;
            }
          }
        } else if (data.face_detected && noFaceRef.current === 0) {
          setShowNoFaceWarn(false);
          showNoFaceWarnRef.current = false;
        }

        if (
          proctorStages.includes(stage as (typeof proctorStages)[number]) &&
          isFocusSpeech &&
          !isFaceMissingSpeech &&
          !faceOffCamera
        ) {
          lookingDownRef.current += 1;
          const now = Date.now();
          if (lookingDownRef.current > 8 && now - lastVocalWarningRef.current > 45000) {
            setFeedback('⚠️ ' + fwRaw.replace(/^⚠️\s*/i, '').trim());
            lastVocalWarningRef.current = now;
            lookingDownRef.current = 0;
          }
        } else if (!isFaceMissingSpeech && !faceOffCamera) {
          lookingDownRef.current = 0;
        }
      } catch (e) { }
      finally {
        proctorFrameInFlightRef.current = false;
      }
    };
    const t = setInterval(poll, 2500);
    const f = setInterval(sendFrame, 1500);
    return () => { clearInterval(t); clearInterval(f); };
  }, [stage, identityGatePassed]);

  // Identity gate: load the saved account photo (source of truth for verify_face) and reset UI state.
  useEffect(() => {
    if (stage !== 'verification' || !user?.id) return;
    setIdentityGatePassed(false);
    setVerifyStatus('');
    setVerifyFaceCode(null);
    setProctorStatus({ face: false, warning: '', identityMatch: null });
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(getApiUrl(`/api/user/${user.id}`), {
          headers: getAuthHeaders(),
        });
        const d = await r.json();
        if (cancelled) return;
        const raw = d?.user?.photo || d?.photo || user.photo;
        setAccountPhotoForVerify(raw ? profilePhotoSrc(raw) || raw : null);

        if (workflowSessionId) {
          const sr = await fetch(
            getApiUrl(`/api/session/state?session_id=${encodeURIComponent(workflowSessionId)}`),
            { headers: getAuthHeaders() }
          );
          const sd = await sr.json();
          // Keep existing FACE_VERIFIED session — do not auto-invalidate (caused false re-verify loops).
        }
      } catch {
        if (!cancelled && user.photo) {
          setAccountPhotoForVerify(profilePhotoSrc(user.photo) || user.photo);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [stage, user?.id, user?.photo, apiBase, workflowSessionId]);

  // 1. Lip Sync & Mic Control Effect
  useEffect(() => {
    if (stage !== 'interview') return;

    const v = agentVideoRef.current;
    if (!v) return;

    // Agent video provides idle background animation
    v.loop = true;
    v.muted = true;
    v.play().catch(() => { });

    if (isSpeaking) {
      pauseUserMicCapture();
    }
  }, [isSpeaking, stage]);

  /** Stops deferred speak timers, invalidates in-flight TTS fetches, and tears down audio. Call when ending the interview. */
  const cancelPendingVoice = () => {
    if (speakDeferTimerRef.current) {
      clearTimeout(speakDeferTimerRef.current);
      speakDeferTimerRef.current = null;
    }
    globalSpeechTokenRef.current += 1;
    if (audioRef.current) {
      try {
        const oldAudio = audioRef.current;
        audioRef.current = null;
        oldAudio.onplay = null;
        oldAudio.onended = null;
        oldAudio.onerror = null;
        oldAudio.oncanplaythrough = null;
        oldAudio.pause();
        oldAudio.src = '';
      } catch {
        /* ignore */
      }
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    setIsSpeaking(false);
    isSpeakingRef.current = false;
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = null;
    }
  };

  /* FAILSAFE TTS AUDIO REF */

  const speak = (
    text: string,
    onComplete?: () => void,
    bypassDeferral = false,
    allowDuringTermination = false,
    preloadedAudioUrl?: string
  ) => {
    if (typeof window === 'undefined') return;
    if (isTerminatingRef.current && !allowDuringTermination) {
      return;
    }
    const synth = window.speechSynthesis;

    if (speakDeferTimerRef.current) {
      clearTimeout(speakDeferTimerRef.current);
      speakDeferTimerRef.current = null;
    }

    if (lipSyncRafRef.current) {
      cancelAnimationFrame(lipSyncRafRef.current);
      lipSyncRafRef.current = null;
    }
    lipSyncBarsRef.current.forEach((bar) => {
      if (bar) {
        bar.style.animation = '';
        bar.style.height = '3px';
      }
    });
    if (agentVideoRef.current) agentVideoRef.current.playbackRate = 1.0;
    try {
      lipSyncDisposeRef.current?.();
    } catch {
      /* ignore */
    }
    lipSyncDisposeRef.current = null;

    // 1. Generate new unique ID for this speech request
    const myId = ++globalSpeechTokenRef.current;

    // 2. STOP EVERYTHING PREVIOUSLY RUNNING
    if (audioRef.current) {
      try {
        // Detach ALL handlers first so cleanup doesn't trigger onerror fallback
        const oldAudio = audioRef.current;
        audioRef.current = null;
        oldAudio.onplay = null;
        oldAudio.onended = null;
        oldAudio.onerror = null;
        oldAudio.oncanplaythrough = null;
        oldAudio.pause();
        oldAudio.src = "";
      } catch (e) { }
    }
    try { synth.cancel(); } catch (e) { }

    /* Removed Wav2Lip logic
    if (wav2lipVideoRef.current) {
      try {
        const v = wav2lipVideoRef.current;
        v.oncanplaythrough = null;
        v.onended = null;
        v.onerror = null;
        v.pause();
        v.src = "";
      } catch (e) { }
    }
    setWav2lipVideoUrl(null);
    */

    setIsSpeaking(true);
    isSpeakingRef.current = true;
    lastAgentUtteranceRef.current = text;
    pauseUserMicCapture();

    // 3. RAPID-FIRE / REDUNDANT DEFERRALS
    const activeProctoringStages = ['verification', 'calibration', 'instructions', 'interview', 'code'];
    const isNotInFullscreen = activeProctoringStages.includes(stage) && !document.fullscreenElement;
    if (!bypassDeferral && (showFullscreenWarnRef.current || showTabSwitchWarnRef.current || isNotInFullscreen)) {
      if ((window as any)._lastDeferredText === text) {
        endAgentSpeech();
        return;
      }
      (window as any)._lastDeferredText = text;
      console.log("⏳ Speak deferred (Visibility Violation)");

      // If deferred because not in fullscreen, actively request fullscreen to break the loop
      if (isNotInFullscreen && !showFullscreenWarnRef.current && !showTabSwitchWarnRef.current) {
        document.documentElement.requestFullscreen().catch(() => { });
      }

      speakDeferTimerRef.current = setTimeout(() => {
        speakDeferTimerRef.current = null;
        if (myId !== globalSpeechTokenRef.current) return; // Stale
        (window as any)._lastDeferredText = null;
        speak(text, onComplete, bypassDeferral, allowDuringTermination, preloadedAudioUrl);
      }, 500);
      return;
    }

    const playFallback = async () => {
      if (myId !== globalSpeechTokenRef.current) return;
      if (isTerminatingRef.current && !allowDuringTermination) {
        setIsSpeaking(false);
        isSpeakingRef.current = false;
        return;
      }
      if (showFullscreenWarnRef.current || showTabSwitchWarnRef.current) return;

      try {
        let audioUrl: string;
        if (preloadedAudioUrl) {
          audioUrl = preloadedAudioUrl;
        } else {
          console.log("🔊 Fetching TTS for:", text.slice(0, 50));
          const response = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
          });

          if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Error(errData.error || `HTTP error ${response.status}`);
          }

          const blob = await response.blob();
          audioUrl = URL.createObjectURL(blob);
        }

        if (myId !== globalSpeechTokenRef.current) return;
        if (isTerminatingRef.current && !allowDuringTermination) {
          URL.revokeObjectURL(audioUrl);
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          return;
        }

        const audio = new Audio(audioUrl);
        audio.playbackRate = 1.18;
        audioRef.current = audio;

        // Trigger speaking animation
        startLipSync(audio);

        audio.onended = () => {
          stopLipSync();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          const st = latestFnRef.current?.stage;
          if (!isTerminatingRef.current && (st === 'interview' || st === 'code')) {
            scheduleResumeUserMic(() => {
              onComplete?.();
              latestFnRef.current?.resetInactivityTimer?.();
            });
          } else {
            onComplete?.();
          }
        };

        audio.onerror = (e) => {
          console.warn("⚠️ Audio Playback Error:", e);
          stopLipSync();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          const st = latestFnRef.current?.stage;
          if (!isTerminatingRef.current && (st === 'interview' || st === 'code')) {
            scheduleResumeUserMic(onComplete);
          } else {
            onComplete?.();
          }
        };

        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
          await audioContextRef.current.resume();
        }
        if (myId !== globalSpeechTokenRef.current || (isTerminatingRef.current && !allowDuringTermination)) {
          try {
            audio.pause();
            audio.src = '';
            if (audioRef.current === audio) audioRef.current = null;
          } catch {
            /* ignore */
          }
          URL.revokeObjectURL(audioUrl);
          stopLipSync();
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          return;
        }
        await audio.play();
      } catch (err: any) {
        const st = latestFnRef.current?.stage;
        const interviewStages = st === 'interview' || st === 'code';
        console.warn("⚠️ TTS fetch failed:", err.message);

        // Interview: retry backend TTS, then fall through to browser speech if still failing.
        if (interviewStages && myId === globalSpeechTokenRef.current) {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              if (myId !== globalSpeechTokenRef.current || isTerminatingRef.current) break;
              const retryRes = await fetch("/api/tts", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text }),
              });
              if (!retryRes.ok) continue;
              const retryBlob = await retryRes.blob();
              const retryUrl = URL.createObjectURL(retryBlob);
              const retryAudio = new Audio(retryUrl);
              audioRef.current = retryAudio;
              startLipSync(retryAudio);
              retryAudio.onended = () => {
                stopLipSync();
                setIsSpeaking(false);
                isSpeakingRef.current = false;
                if (!isTerminatingRef.current) {
                  scheduleResumeUserMic(() => {
                    onComplete?.();
                    latestFnRef.current?.resetInactivityTimer?.();
                  });
                } else onComplete?.();
              };
              retryAudio.onerror = () => {
                stopLipSync();
                setIsSpeaking(false);
                isSpeakingRef.current = false;
                scheduleResumeUserMic(onComplete);
              };
              await retryAudio.play();
              return;
            } catch {
              /* next attempt */
            }
          }
        }

        // Last resort: browser speech (including during interview if backend/Google TTS failed)
        try {
          if (myId !== globalSpeechTokenRef.current || (isTerminatingRef.current && !allowDuringTermination)) return;
          const utt = new SpeechSynthesisUtterance(text);
          applyInterviewMaleVoice(utt);
          utt.onend = () => {
            setIsSpeaking(false);
            isSpeakingRef.current = false;
            if (interviewStages && !isTerminatingRef.current) {
              scheduleResumeUserMic(() => {
                onComplete?.();
                latestFnRef.current?.resetInactivityTimer?.();
              });
            } else {
              onComplete?.();
            }
          };
          utt.onerror = () => {
            setIsSpeaking(false);
            isSpeakingRef.current = false;
            if (interviewStages) scheduleResumeUserMic(onComplete);
            else onComplete?.();
          };
          setIsSpeaking(true);
          isSpeakingRef.current = true;
          window.speechSynthesis.speak(utt);
        } catch {
          setIsSpeaking(false);
          isSpeakingRef.current = false;
          if (interviewStages) scheduleResumeUserMic(onComplete);
          else if (onComplete) onComplete();
        }
      }
    };

    // Helper: stop any running animation loop
    const stopLipSync = () => {
      if (lipSyncRafRef.current) {
        cancelAnimationFrame(lipSyncRafRef.current);
        lipSyncRafRef.current = null;
      }
      lipSyncBarsRef.current.forEach((bar) => {
        if (bar) {
          bar.style.animation = '';
          bar.style.height = '3px';
        }
      });
      if (agentVideoRef.current) agentVideoRef.current.playbackRate = 1.0;
      try {
        lipSyncDisposeRef.current?.();
      } catch {
        /* ignore */
      }
      lipSyncDisposeRef.current = null;
    };

    // Helper: start Web Audio API lip-sync loop
    const startLipSync = (audioEl: HTMLAudioElement) => {
      try {
        try {
          lipSyncDisposeRef.current?.();
        } catch {
          /* ignore */
        }
        lipSyncDisposeRef.current = null;

        // Use SHARED context to avoid suspension
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const audioCtx = audioContextRef.current;
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.6;
        const source = audioCtx.createMediaElementSource(audioEl);
        // Analyser is a tap only — do NOT chain analyser → destination or some
        // browsers play the clip twice (media element path + graph path).
        source.connect(analyser);
        source.connect(audioCtx.destination);
        lipSyncDisposeRef.current = () => {
          try {
            source.disconnect();
          } catch {
            /* ignore */
          }
          try {
            analyser.disconnect();
          } catch {
            /* ignore */
          }
        };
        const bufferLen = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLen);

        const binStep = Math.floor(bufferLen / 7);
        const loop = () => {
          lipSyncRafRef.current = requestAnimationFrame(loop);
          analyser.getByteFrequencyData(dataArray);
          let totalAmplitude = 0;
          lipSyncBarsRef.current.forEach((bar, i) => {
            if (!bar) return;
            const binStart = i * binStep;
            let sum = 0;
            for (let b = binStart; b < binStart + binStep && b < bufferLen; b++) sum += dataArray[b];
            const avg = sum / binStep;
            totalAmplitude += avg;
            const height = 3 + (avg / 255) * 17;
            bar.style.height = `${height}px`;
          });
          if (agentVideoRef.current) {
            agentVideoRef.current.playbackRate = 0.9 + (totalAmplitude / (7 * 255) * 0.3);
          }
        };
        audioCtx.resume().then(() => loop());
      } catch (e) {
        lipSyncBarsRef.current.forEach((bar, i) => {
          if (bar) bar.style.animation = `lipsync ${0.12 + i * 0.04}s infinite alternate`;
        });
      }
    };

    const interviewLive =
      bypassDeferral && (stage === 'interview' || stage === 'code') && !preloadedAudioUrl;

    const finishSpeaking = (onComplete?: () => void) => {
      stopLipSync();
      endAgentSpeech();
      const st = latestFnRef.current?.stage;
      if (!isTerminatingRef.current && (st === 'interview' || st === 'code')) {
        scheduleResumeUserMic(() => {
          onComplete?.();
          latestFnRef.current?.resetInactivityTimer?.();
        });
      } else {
        onComplete?.();
      }
    };

    if (interviewLive) {
      try {
        if (myId !== globalSpeechTokenRef.current) {
          endAgentSpeech();
          return;
        }
        const utt = new SpeechSynthesisUtterance(text);
        applyInterviewMaleVoice(utt);
        utt.onstart = () => {
          lipSyncBarsRef.current.forEach((bar, i) => {
            if (bar) bar.style.animation = `lipsync ${0.1 + i * 0.03}s infinite alternate`;
          });
        };
        utt.onend = () => finishSpeaking(onComplete);
        utt.onerror = () => finishSpeaking(onComplete);
        window.setTimeout(() => {
          if (myId === globalSpeechTokenRef.current && isSpeakingRef.current) {
            finishSpeaking(onComplete);
          }
        }, Math.max(12000, text.length * 80));
        synth.speak(utt);
        return;
      } catch {
        endAgentSpeech();
        /* fall through to backend TTS */
      }
    }

    playFallback();
  };

  const unlockAudio = () => {
    if (typeof window === 'undefined') return;
    const synth = window.speechSynthesis;
    // Essential for Chrome/Edge autoplay policy
    synth.cancel();
    synth.resume();

    // Heartbeat - force audio state activation
    const dummy = new SpeechSynthesisUtterance("");
    synth.speak(dummy);

    // PERSISTENT SHARED CONTEXT: RESUME OR CREATE
    if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    
    if (audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume();
    }
    
    audioUnlockedRef.current = true;
    setAudioBlocked(false);
    console.log("🔊 Audio Unlocked & Context Initialized.");
  };

  const handleBeginInterview = async (e?: any) => {
    if (!file || !name) {
      alert("Please enter your name and upload a resume.");
      return;
    }

    isTerminatingRef.current = false;

    // Step 1 (voice): "please wait / verifying" — must finish before step 2 (result voice) to avoid clash.
    // Runs in parallel with upload; we wait for both so the result is never spoken over the intro.
    const introSpeechDone = Promise.race([
      new Promise<void>((resolve) => {
        speak(
          "Please wait while we verify your resume. This may take a few seconds.",
          resolve,
          true
        );
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 45000)),
    ]);

    setLoading(true);
    setLoadingMessage('Uploading and verifying resume…');

    if (user) {
      const authed = await ensureAuthSessionToken(user);
      if (!authed) {
        setLoading(false);
        setFeedback('⚠️ Session expired. Please log in again.');
        speak('Your session expired. Please log in again to upload your resume.', undefined, true);
        setTimeout(() => router.push('/login?next=/?start=true'), 2000);
        return;
      }
    }

    const formData = new FormData();
    formData.append('resume', file);
    formData.append('name', name);
    formData.append('email', email);
    if (user) formData.append('user_id', String(user.id));

    const uploadOnce = async () => {
      const res = await apiFetch('/api/upload_resume', {
        method: 'POST',
        body: formData,
      });
      let data: Record<string, unknown> = {};
      try {
        data = await res.json();
      } catch {
        data = { status: 'error', message: 'Invalid response from server.' };
      }
      return { res, data };
    };

    try {
      const [{ res, data }] = await Promise.all([uploadOnce(), introSpeechDone]);

      if (data.status === 'success') {
        persistWorkflowSession(
          typeof data.session_id === 'string' ? data.session_id : null,
          data.interview_db_id as string | number | undefined
        );

        if (user?.id) {
          fetch(getApiUrl('/api/analyze_resume_ats'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
            body: JSON.stringify({ user_id: user.id }),
          })
            .then((r) => r.json())
            .then((atsData) => {
              if (atsData.status === 'success' && atsData.analysis?.score != null && user) {
                updateUser({ ...user, resume_score: atsData.analysis.score });
              }
            })
            .catch((err) => console.warn('ATS analysis after upload:', err));
        }

        // Proctor models load slowly on first start — do not block the interview flow.
        fetch(`${getApiUrl('/proctor/start')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: user?.id, session_id: (data.session_id as string) || workflowSessionId }),
        }).catch((err) => console.warn('Proctor start (background):', err));

        setLoading(false);
        enterFullScreen();

        let toVerification = false;
        const goVerification = () => {
          if (toVerification) return;
          toVerification = true;
          setStage('verification');
        };
        speak(
          "Your resume is verified. Next, please verify your identity using the camera.",
          () => goVerification(),
          true
        );
        setTimeout(goVerification, 12000);
      } else {
        const errorMsg = (data.message as string) || 'Resume verification failed.';
        const code = data.code as string | undefined;
        const detectedHint = data.detected_hint as string | undefined;
        const fullMsg =
          detectedHint && code === 'RESUME_NAME_MISMATCH'
            ? `${errorMsg} (Resume name on file: ${detectedHint})`
            : errorMsg;

        if (
          code === 'OUT_OF_CREDITS' ||
          code === 'PROFILE_NAME_MISMATCH' ||
          code === 'RESUME_NAME_MISMATCH' ||
          res.status === 403
        ) {
          speak(fullMsg, undefined, true);
          setFeedback('⚠️ ' + fullMsg);

          if (code === 'OUT_OF_CREDITS') {
            setTimeout(() => router.push('/pricing'), 3500);
          }
          return;
        }

        if (res.status === 401) {
          setFeedback('⚠️ Session expired. Redirecting to login…');
          speak('Please log in again to verify your resume.', undefined, true);
          setTimeout(() => router.push('/login?next=/?start=true'), 2000);
          return;
        }

        setFeedback('⚠️ ' + errorMsg);
        speak(
          `Resume verification did not succeed. ${errorMsg} Please fix the issue and try again.`,
          undefined,
          true
        );
      }
    } catch (e) {
      await Promise.race([
        introSpeechDone,
        new Promise<void>((resolve) => setTimeout(resolve, 45000)),
      ]);
      setFeedback('❌ Connection error. Please ensure backend is running.');
      console.error(e);
      speak(
        'We could not reach the server to verify your resume. Check your connection and try again.',
        undefined,
        true
      );
    } finally {
      setLoading(false);
    }
  };

  // --- IDENTITY VERIFICATION ---
  // Legacy polling removed in favor of robust ref-callbacks

  /** Face / profile issues: user must fix profile on dashboard — no inline photo change on interview flow. */
  const IDENTITY_DASHBOARD_CODES = ['FACE_MISMATCH', 'NO_FACE_PROFILE', 'BAD_PROFILE_IMAGE', 'NO_PROFILE_PHOTO'];

  /** Server must be in FACE_VERIFIED before calibration, instructions, or interview — prevents skipping identity. */
  const requireFaceVerifiedSession = async (): Promise<boolean> => {
    const sid = workflowSessionId;
    if (!sid) {
      setFeedback('⚠️ Missing interview session. Please upload your resume again.');
      setStage('upload');
      return false;
    }
    try {
      const r = await fetch(getApiUrl(`/api/session/state?session_id=${encodeURIComponent(sid)}`), {
        headers: getAuthHeaders(),
      });
      const d = await r.json();
      if (d.status === 'success' && d.current_state === 'FACE_VERIFIED') {
        return true;
      }
      setVerifyStatus(
        '❌ Identity check required: your live camera image must match your profile photo before you can continue.'
      );
      setStage('verification');
      return false;
    } catch {
      setVerifyStatus('❌ Could not confirm identity with the server. Please use Authenticate again.');
      setStage('verification');
      return false;
    }
  };
  const captureVerificationFrame = (video: HTMLVideoElement): string => {
    const canvas = document.createElement('canvas');
    const out = 384;
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const size = Math.min(video.videoWidth, video.videoHeight);
    const x = (video.videoWidth - size) / 2;
    const y = (video.videoHeight - size) / 2;
    const lum = measureVideoBrightness(video);
    if (lum != null && lum < 55) {
      ctx.filter = 'brightness(1.35) contrast(1.08)';
    }
    ctx.drawImage(video, x, y, size, size, 0, 0, out, out);
    return canvas.toDataURL('image/jpeg', 0.78);
  };

  /** Capture a camera frame for proctor violation evidence (tab switch, fullscreen exit, etc.). */
  const captureProctorEvidenceFrame = (): string | undefined => {
    if (typeof window === 'undefined') return undefined;
    let activeVideo: HTMLVideoElement | null =
      (document.getElementById('main-video') as HTMLVideoElement | null) || videoRef.current;
    if ((!activeVideo || activeVideo.readyState < 2) && stage === 'verification') {
      activeVideo = document.getElementById('verification-video') as HTMLVideoElement | null;
    }
    if (!activeVideo || activeVideo.readyState < 2) return undefined;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(activeVideo, 0, 0, 640, 480);
      return canvas.toDataURL('image/jpeg', 0.75);
    } catch {
      return undefined;
    }
  };

  const postProctorEvent = async (
    payload: Record<string, unknown>,
    withEvidence = false
  ) => {
    const body: Record<string, unknown> = { ...payload };
    if (withEvidence) {
      const img = captureProctorEvidenceFrame();
      if (img) body.image = img;
    }
    await fetch(getApiUrl('/proctor/event'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: proctorJsonBody(body),
    });
  };

  const captureAndVerify = async () => {
    const video = verificationVideoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      setVerifyStatus("🔴 Camera not ready. Please wait for video feed or restart camera.");
      return;
    }

    setVerifying(true);
    verifyingRef.current = true;
    setVerifyStatus("Capturing face…");

    const captures: string[] = [];
    for (let i = 0; i < 2; i++) {
      const frame = captureVerificationFrame(video);
      if (frame) captures.push(frame);
      if (i < 1) await new Promise((r) => setTimeout(r, 120));
    }
    if (!captures.length) {
      setVerifyStatus("🔴 Could not capture from camera. Try Restart Camera.");
      setVerifying(false);
      verifyingRef.current = false;
      return;
    }

    try {
      setVerifyStatus("Matching with your profile photo…");
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 45000);
      const res = await fetch(`${getApiUrl('/api/auth/verify_face')}`, {
        method: "POST",
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          user_id: user?.id,
          images: captures,
          session_id: workflowSessionId,
        }),
      });
      window.clearTimeout(timeout);
      const data = (await res.json()) as Record<string, unknown>;

      if (!data) {
        setVerifyStatus("❌ Verification failed. Please try again.");
        setVerifying(false);
        verifyingRef.current = false;
        return;
      }

      if (data.status === 'success') {
        setVerifyFaceCode(null);
        setIdentityGatePassed(true);
        persistWorkflowSession(typeof data.session_id === 'string' ? data.session_id : null);
        setVerifyStatus("✅ " + (String(data.message) || "Identity verified — live camera matches your saved profile photo."));
        setProctorStatus({ face: true, warning: '', identityMatch: true });
        setVerifying(false);
        verifyingRef.current = false;

        let movedToCalibration = false;
        const goCalibration = () => {
          if (movedToCalibration) return;
          movedToCalibration = true;
          setStage('calibration');
          fetch(`${getApiUrl('/proctor/reset')}`, {
            method: "POST",
            headers: { 'Content-Type': 'application/json' },
            body: proctorJsonBody(),
          }).catch(() => { });
        };

        speak(
          String(data.message) || "Identity verified. Now, let's calibrate your environment.",
          () => goCalibration(),
          true
        );
        setTimeout(goCalibration, 10000);
      } else {
        setVerifyFailCount((prev) => prev + 1);
        const code = typeof data.code === 'string' ? data.code : null;
        const msgFull = String(data.message || data.detail || '');
        const scores = data.scores as { face?: number; eye?: number; combined?: number } | undefined;
        const low = msgFull.toLowerCase();
        const identityMismatchPhrase =
          low.includes('identity not matched') ||
          low.includes('face and eye-region') ||
          low.includes('do not match your profile');

        const strictPhotoMismatch =
          'IDENTITY MISMATCH: The person on camera does not match your profile photo. You cannot continue. Open your dashboard, update your profile photo to the same person who will take this exam, save it, then start the interview again.';

        setVerifying(false);
        verifyingRef.current = false;

        if (code === 'NAME_MISMATCH' || code === 'RESUME_NAME_MISMATCH') {
          setVerifyFaceCode(null);
          const label = code === 'RESUME_NAME_MISMATCH' ? 'RESUME NAME MISMATCH' : 'NAME MISMATCH';
          setVerifyStatus(`❌ ${label}: ` + (msgFull || 'Your account or resume name does not match this session. Fix it on your dashboard.'));
          speak('Name mismatch. Redirecting to your dashboard to correct your account or resume details.', undefined, true);
          setTimeout(() => router.push('/dashboard?name_mismatch=1'), 2400);
          return;
        }

        if (
          (code && IDENTITY_DASHBOARD_CODES.includes(code)) ||
          (res.status === 403 && identityMismatchPhrase)
        ) {
          setVerifyFaceCode(null);
          setVerifyStatus('❌ ' + strictPhotoMismatch);
          speak(
            'Identity mismatch. Your profile photo must be the same person as on camera. Redirecting to your dashboard to update your photo.',
            undefined,
            true
          );
          setTimeout(() => router.push('/dashboard?identity_mismatch=1'), 2600);
          return;
        }

        setVerifyFaceCode(code);
        setIdentityGatePassed(false);
        const scoreHint =
          scores && typeof scores.face === 'number'
            ? ` Match scores — face: ${scores.face}, eyes: ${scores.eye ?? 'n/a'}, combined: ${scores.combined ?? 'n/a'}. Tip: use even lighting and face the camera straight-on.`
            : ' Tip: face the camera with light in front of you (not behind).';
        setVerifyStatus('❌ ' + (msgFull || 'Verification failed.') + scoreHint);

        if (code === 'NO_FACE_LIVE') {
          speak(
            'Face not detected. Center your head in the frame, add light in front of you, then try Authenticate again.',
            undefined,
            true
          );
        } else if (low.includes('light')) {
          speak('Verification failed due to low lighting. Please move to a brighter area.');
        } else if (low.includes('eyes')) {
          speak('Verification failed. Please keep your eyes open and look at the camera.');
        } else {
          speak(msgFull || 'Identity verification failed. Please try again.');
        }
      }
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === 'AbortError';
      setVerifyStatus(
        aborted
          ? "❌ Verification timed out. Check your connection and try Authenticate again."
          : "❌ Connection error. Identity verification is required to proceed."
      );
      setVerifying(false);
      verifyingRef.current = false;
    }
  };

  // Block skipping identity: server workflow must be FACE_VERIFIED before calibration or instructions.
  useEffect(() => {
    if (stage !== 'calibration' && stage !== 'instructions') return;
    if (!workflowSessionId) return;
    let cancelled = false;
    void (async () => {
      const ok = await requireFaceVerifiedSession();
      if (!cancelled && !ok) {
        /* requireFaceVerifiedSession already sent user to verification */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- gate only on stage/session change
  }, [stage, workflowSessionId]);

  // Do not interrupt an active interview for workflow/profile-photo resets — finish the session first.


  /** Finish session on server, generate report, then return to dashboard. */
  const completeInterviewSession = async (opts?: {
    success?: boolean;
    reason?: string;
    redirectDashboard?: boolean;
    showResultsStage?: boolean;
  }) => {
    if (isTerminatingRef.current) return;
    cancelPendingVoice();
    isTerminatingRef.current = true;

    setShowEndConfirm(false);
    setShowFullscreenWarn(false);
    showFullscreenWarnRef.current = false;
    setShowTabSwitchWarn(false);
    showTabSwitchWarnRef.current = false;
    setLoading(true);

    const isSuccess = opts?.success !== false;

    if (typeof window !== 'undefined') {
      window.speechSynthesis.cancel();
      isIntentListeningRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          /* ignore */
        }
      }
    }
    recognitionActiveRef.current = false;
    setIsListening(false);

    const captureTerminationSnapshot = (): string | undefined => {
      if (typeof window === 'undefined') return undefined;
      let activeVideo: HTMLVideoElement | null =
        (document.getElementById('main-video') as HTMLVideoElement | null) || videoRef.current;
      if ((!activeVideo || activeVideo.readyState < 2) && stage === 'verification') {
        activeVideo = document.getElementById('verification-video') as HTMLVideoElement | null;
      }
      if (!activeVideo || activeVideo.readyState < 2) return undefined;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const ctx = canvas.getContext('2d');
        if (!ctx) return undefined;
        ctx.drawImage(activeVideo, 0, 0, 640, 480);
        return canvas.toDataURL('image/jpeg', 0.75);
      } catch {
        return undefined;
      }
    };

    try {
      const finalUserAns = (transcript.trim() + ' ' + interimTranscript.trim()).trim();
      if (
        finalUserAns &&
        finalUserAns.length > 5 &&
        (stage === 'interview' || stage === 'code')
      ) {
        await fetch(`${getApiUrl('/api/interview/answer')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: question,
            answer: finalUserAns,
            session_id: workflowSessionId,
          }),
        });
      }

      const res = await fetch(`${getApiUrl('/api/interview/finish')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: user?.id,
          session_id: workflowSessionId,
          interview_id: interviewIdRef.current || interviewId,
          terminated: !isSuccess,
          termination_reason: opts?.reason,
          termination_snapshot: !isSuccess ? captureTerminationSnapshot() : undefined,
        }),
      });
      const data = await res.json();

      if (data.status === 'success') {
        setReportData(data);
        if (data.interview_id != null) {
          const id = String(data.interview_id);
          interviewIdRef.current = id;
          setInterviewId(id);
          localStorage.setItem('interview_db_id', id);
        }

        fetch(getApiUrl('/proctor/stop'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: proctorJsonBody(),
        }).catch(() => {});

        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }

        void handleDownloadReport();

        if (opts?.redirectDashboard) {
          setFeedback('Report saved — returning to your dashboard…');
          setTimeout(() => router.push('/dashboard?sync=1'), 1200);
        } else if (opts?.showResultsStage !== false && isSuccess) {
          setStage('results');
        } else if (!isSuccess) {
          setStage('report');
        } else {
          setTimeout(() => router.push('/dashboard?sync=1'), 800);
        }
      } else {
        isTerminatingRef.current = false;
        setFeedback('⚠️ ' + (data.message || 'Could not finish the interview on the server.'));
      }
    } catch (e) {
      console.error('Error completing interview:', e);
      isTerminatingRef.current = false;
      if (opts?.redirectDashboard) {
        router.push('/dashboard?sync=1');
      } else {
        setStage(isSuccess ? 'results' : 'report');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEndInterview = async () => {
    setShowEndConfirm(true);
  };

  const confirmEndInterview = async () => {
    await completeInterviewSession({ success: true, redirectDashboard: true });
  };


  // --- GLOBAL KEYBOARD SHORTCUTS ---
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if we're typing in a textarea (like in code round)
      const isInput = (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA';

      if (e.key === 'Enter') {
        if (stage === 'verification' && !verifying) {
          e.preventDefault();
          captureAndVerify();
        } else if (stage === 'interview' && !isSpeaking) {
          if (!isInput) {
            e.preventDefault();
            handleSubmitAnswer();
          }
        } else if (stage === 'code' && (e.ctrlKey || e.metaKey)) {
          // Support Ctrl+Enter for code submission
          e.preventDefault();
          handleSubmitCode();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [stage, verifying, isSpeaking, transcript]);

  return (
    <div className={`min-h-screen transition-colors duration-500 bg-[var(--background)] text-[var(--foreground)]`}>



      {/* GLOBAL PROCTORING OVERLAY */}
      {proctorStatus.warning && ['calibration', 'instructions', 'interview', 'code'].includes(stage) && (
        <div className="fixed top-8 left-1/2 -translate-x-1/2 z-[999] w-full max-w-md px-4 pointer-events-none">
          <div className={`text-white font-black py-4 px-8 rounded-3xl border-4 border-white flex items-center gap-4 animate-in slide-in-from-top-10 duration-300 ${
            /face|frame|camera|visible/i.test(proctorStatus.warning)
              ? 'bg-amber-600 shadow-[0_20px_50px_rgba(245,158,11,0.45)]'
              : 'bg-red-600 shadow-[0_20px_50px_rgba(220,38,38,0.5)]'
          }`}>
            <div className="p-2 bg-white/20 rounded-full animate-pulse">
              <AlertCircle size={28} />
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-[0.3em] opacity-80 leading-none mb-1">
                {/face|frame|camera|visible/i.test(proctorStatus.warning) ? 'Stay in frame' : 'Security alert'}
              </span>
              <span className="text-sm leading-snug font-black normal-case tracking-normal">{proctorStatus.warning}</span>
            </div>
          </div>
        </div>
      )}

      {(stage === 'landing' || stage === 'results' || stage === 'report') && (
        <nav className={`h-20 w-full flex items-center justify-center border-b ${theme === 'dark' ? 'border-slate-800 bg-slate-950/80' : 'border-slate-100 bg-white/80'} backdrop-blur-xl sticky top-0 z-[100] transition-all duration-300`}>
          <div className="w-full max-w-[1400px] flex items-center justify-between px-4 sm:px-6 md:px-12">
            <div className="flex items-center gap-5 group cursor-pointer" onClick={() => router.push('/')}>
              <div className="w-14 h-14 bg-white border border-slate-200 text-slate-900 rounded-xl flex items-center justify-center text-lg font-black group-hover:scale-110 shadow-lg shadow-slate-100 transition-transform">TR</div>
              <div className="flex flex-col">
                <span className={`font-black text-3xl tracking-tighter leading-none ${theme === 'dark' ? 'text-white' : 'text-slate-900'}`}>Interview.AI</span>
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] mt-1"></span>
              </div>
            </div>

            <div className="flex items-center gap-6 lg:gap-10">
              <div className="hidden lg:flex gap-10">
                <Link href="/features" className={`text-sm font-black ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'} hover:text-slate-900 uppercase tracking-[0.2em] transition-colors`}>Features</Link>
                <Link href="/lsrw" className={`text-sm font-black ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'} hover:text-emerald-600 uppercase tracking-[0.2em] transition-colors`}>English LSRW</Link>
                <Link href="/pricing" className={`text-sm font-black ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'} hover:text-slate-900 uppercase tracking-[0.2em] transition-colors`}>Pricing</Link>
                <Link href="/about" className={`text-sm font-black ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'} hover:text-slate-900 uppercase tracking-[0.2em] transition-colors`}>About</Link>
                <Link href="#faq" className={`text-sm font-black ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'} hover:text-slate-900 uppercase tracking-[0.2em] transition-colors`}>FAQs</Link>
              </div>

              <div className={`h-8 w-px ${theme === 'dark' ? 'bg-white/10' : 'bg-slate-200'} mx-2`}></div>

              <div className="flex items-center gap-4">
                {/* Premium Theme Toggle */}
                <button
                  onClick={toggleTheme}
                  className={`p-3 rounded-2xl border ${theme === 'dark' ? 'bg-white/5 border-white/10 text-yellow-400 hover:bg-white/10' : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-white hover:border-slate-300'} border transition-all shadow-sm active:scale-90`}
                  title={theme === 'dark' ? "Activate Daylight Mode" : "Activate Midnight Mode"}
                >
                  {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
                </button>

                {user ? (
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => router.push('/dashboard?sync=1')}
                      className="px-6 py-3 bg-slate-100 text-slate-900 border border-slate-200 rounded-[18px] text-[11px] font-black shadow-soft hover:bg-slate-200 hover:-translate-y-0.5 transition-all flex items-center gap-2 uppercase tracking-widest"
                    >
                      <LayoutDashboard size={14} /> My Deck
                    </button>
                    <button
                      onClick={logout}
                      className="p-3 bg-white text-red-500 border border-red-100 rounded-[18px] hover:bg-red-50 transition-all shadow-sm active:scale-90"
                      title="Sign Out"
                    >
                      <LogOut size={18} />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-4">
                    <button onClick={() => router.push('/login')} className={`text-[11px] font-black ${theme === 'dark' ? 'text-slate-300' : 'text-slate-900'} hover:text-slate-950 uppercase tracking-widest px-2 transition-colors`}>Login</button>
                    <button 
                      onClick={() => router.push('/signup')} 
                      className={`px-7 py-3.5 rounded-[18px] text-[11px] font-black shadow-soft hover:-translate-y-0.5 transition-all active:scale-95 uppercase tracking-widest ${
                        theme === 'dark' 
                          ? 'bg-blue-600 text-white border border-blue-500 hover:bg-blue-700' 
                          : 'bg-white text-slate-900 border border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      Enroll Now
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </nav>
      )}


      {/* STAGE: LANDING */}
      {
        stage === 'landing' && (
          <div className="relative overflow-hidden">
            {/* Background Animations */}
            <div className={styles.bgOrb + " " + styles.orb1}></div>
            <div className={styles.bgOrb + " " + styles.orb2}></div>
            <div className={styles.bgOrb + " " + styles.orb3}></div>

            <main className={styles.heroSection}>
              <div className={styles.heroContent}>

                <h1 className={`${styles.heroTitle} text-5xl md:text-6xl lg:text-[4rem] xl:text-[4.5rem] mb-8 md:mb-10 tracking-tight leading-[1.08] font-black`}>
                  Experience <span className={styles.gradientText}>Reel Interviews.</span><br />
                  Before the Real One.
                </h1>

                <p className={`${styles.heroSubtitle} text-lg md:text-xl lg:text-[22px] max-w-3xl mb-12 md:mb-14 leading-[1.6] opacity-[0.85] text-[var(--text-main)]`}>
                  Join thousands of <span className="font-bold text-[var(--foreground)]">elite candidates</span> mastering their way into top tech jobs.
                  Real-time voice interaction, emotion analysis, and <span className="font-bold text-[var(--foreground)]">deep technical tailoring</span>.
                </p>

                <div className={`${styles.ctaGroup} relative z-10 mb-12 flex flex-wrap gap-4`}>
                  <button
                    onClick={() => {
                      if (user) {
                        enterFullScreen();
                        router.push('/?start=true');
                      } else {
                        router.push('/login');
                      }
                    }}
                    className={`${styles.btnPrimary} px-8 py-4 text-base md:text-lg rounded-full cursor-pointer shadow-xl shadow-slate-200/50 font-bold transition-all hover:scale-105`}
                  >
                    Start Assessment
                  </button>
                  <button
                    className={`${styles.btnSecondary} px-8 py-4 text-base md:text-lg rounded-full cursor-pointer font-bold transition-all hover:scale-105`}
                    onClick={() => {
                      router.push('/pricing');
                    }}
                  >
                    View Premium Plans
                  </button>
                </div>
              </div>

              <div className={styles.heroImageContainer}>
                <div className="relative">
                  <div className="absolute -inset-4 bg-blue-600/10 blur-3xl rounded-full"></div>
                  <img
                    src="/robot_hero_final.png"
                    alt="Interview.AI"
                    className={`${styles.heroImage} opacity-90`}
                  />
                  {/* Premium Halo Effect */}
                  <div className={`absolute inset-0 bg-white/40 rounded-full blur-[100px] -z-10 ${styles.breathing}`} />
                </div>
              </div>
            </main>
            
            {/* ENTERPRISE INFRASTRUCTURE MARQUEE */}
            <section className={styles.infrastructureSection}>
              <div className={styles.infraHeader}>
                <span className={styles.infraBadge}>Enterprise Infrastructure</span>
              </div>
              <div className={styles.marqueeContainer}>
                {[
                  { icon: <Database size={20} />, label: "Real-time Analytics", desc: "Instant performance storage" },
                  { icon: <Lock size={20} />, label: "Privacy First", desc: "SOC2 Compliant processing" },
                  { icon: <Brain size={20} />, label: "Neural Engine", desc: "Proprietary LLM architecture" },
                  { icon: <Shield size={20} />, label: "Secure Biometrics", desc: "256-bit Encrypted identity" },
                  { icon: <Zap size={20} />, label: "Ultra-Low Latency", desc: "150ms Voice response" },
                  { icon: <Globe size={20} />, label: "Global Network", desc: "Edge-deployed AI models" },
                  // Duplicated for seamless loop
                  { icon: <Database size={20} />, label: "Real-time Analytics", desc: "Instant performance storage" },
                  { icon: <Lock size={20} />, label: "Privacy First", desc: "SOC2 Compliant processing" },
                  { icon: <Brain size={20} />, label: "Neural Engine", desc: "Proprietary LLM architecture" },
                  { icon: <Shield size={20} />, label: "Secure Biometrics", desc: "256-bit Encrypted identity" },
                  { icon: <Zap size={20} />, label: "Ultra-Low Latency", desc: "150ms Voice response" },
                  { icon: <Globe size={20} />, label: "Global Network", desc: "Edge-deployed AI models" }
                ].map((item, i) => (
                  <div key={i} className={`${styles.infraCard} ${styles.floatingImg}`} style={{ animationDelay: `${i * 0.2}s` }}>
                    <div className={`${styles.infraIcon} group-hover:rotate-12 transition-transform`}>{item.icon}</div>
                    <div className="flex flex-col">
                      <span className={styles.infraLabel}>{item.label}</span>
                      <span className={styles.infraDesc}>{item.desc}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>


            {/* FEATURES SECTION (Restored) */}
            <section id="features" className="flex flex-col justify-center py-16 md:py-20 bg-[var(--card-bg)] border-t border-[var(--border)]">
              <div className="max-w-6xl mx-auto px-5 md:px-8">
                <div className="text-center mb-10 md:mb-12">
                  <span className="text-blue-600 font-bold tracking-wider uppercase text-xs">Why Choose Us</span>
                  <h2 className="text-2xl md:text-3xl lg:text-[2.25rem] font-black mt-2 mb-4 leading-tight">Master Every Interview Stage.</h2>
                  <p className="text-[var(--text-muted)] max-w-xl mx-auto text-sm md:text-base leading-relaxed">From behavioral questions to live coding challenges, we simulate it all with AI precision.</p>
                </div>

                <div className="grid md:grid-cols-3 gap-5 md:gap-6">
                  {/* Row 1 */}
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-500 transition-all group overflow-hidden">
                    <div className={`w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center text-blue-600 mb-4 group-hover:scale-110 transition-transform ${styles.rotating}`}><Sparkles size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Builds Confidence</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Practice in a stress-free environment. Overcome anxiety and gain the confidence to ace your real interview.</p>
                  </div>
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-400 transition-all group">
                    <div className="w-10 h-10 bg-blue-50 rounded-xl flex items-center justify-center text-blue-600 mb-4 group-hover:scale-110 transition-transform"><FileText size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Resume Analysis</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Our AI scans your resume to generate tailored questions, ensuring you practice what actually matters for your role.</p>
                  </div>
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-500 transition-all group">
                    <div className="w-10 h-10 bg-blue-50 rounded-xl flex items-center justify-center text-blue-600 mb-4 group-hover:scale-110 transition-transform"><Monitor size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Real Experience</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Experience the pressure of a real interview with realistic voice interactions, strict proctoring, and live coding.</p>
                  </div>

                  {/* Row 2 */}
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-500 transition-all group">
                    <div className="w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center text-blue-600 mb-4 group-hover:scale-110 transition-transform"><Mic size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Voice-First AI</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Speak naturally. Our AI listens, understands, and responds with human-like latency and voice.</p>
                  </div>
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-700 transition-all group">
                    <div className="w-10 h-10 bg-blue-50 rounded-xl flex items-center justify-center text-blue-700 mb-4 group-hover:scale-110 transition-transform"><Shield size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Strict Proctoring</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Simulate exam conditions with full-screen enforcement, tab monitoring, and gadget detection.</p>
                  </div>
                  <div className="p-5 md:p-6 rounded-2xl bg-[var(--background)] border border-[var(--border)] hover:border-blue-500 transition-all group">
                    <div className="w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center text-blue-600 mb-4 group-hover:scale-110 transition-transform"><BarChart size={20} /></div>
                    <h3 className="text-base font-bold mb-2">Detailed Reporting</h3>
                    <p className="text-xs md:text-sm text-[var(--text-muted)] leading-relaxed">Get instant feedback, actionable insights, and a downloadable PDF report of your performance.</p>
                  </div>
                </div>
              </div>
            </section>

            {/* HOW IT WORKS SECTION */}
            <section className="relative overflow-hidden border-t border-[var(--border)] bg-gradient-to-b from-slate-50/90 via-[var(--background)] to-[var(--background)] py-12 md:py-14 dark:from-slate-950/80">
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_50%_at_50%_-20%,rgba(59,130,246,0.12),transparent)] dark:bg-[radial-gradient(ellipse_80%_50%_at_50%_-20%,rgba(59,130,246,0.18),transparent)]" />
              <div className="relative z-10 mx-auto max-w-5xl px-5 md:px-8">
                <div className="mb-9 text-center md:mb-10">
                  <span className="inline-block rounded-full border border-blue-200/80 bg-white/90 px-3 py-1 text-[9px] font-bold uppercase tracking-[0.2em] text-blue-600 shadow-sm backdrop-blur-sm dark:border-blue-800/60 dark:bg-slate-900/80">
                    Simple Process
                  </span>
                  <h2 className="mt-4 text-2xl font-black leading-tight tracking-tight text-[var(--foreground)] md:text-[1.65rem] lg:text-[1.85rem]">
                    From Upload to Job Offer.
                  </h2>
                  <p className="mx-auto mt-2 max-w-lg text-sm font-medium leading-relaxed text-slate-600 dark:text-slate-400">
                    Four simple steps to master your interview skills and land your dream role.
                  </p>
                </div>

                <div className="relative mx-auto grid max-w-4xl grid-cols-1 gap-4 md:grid-cols-4 md:gap-0 md:px-0">
                  {/* Progress rail — aligned to circle centers (md:pt-4 + half of md:h-14 = 2.75rem); spans column midpoints with gap-0 grid */}
                  <div
                    className="pointer-events-none absolute left-[12.5%] z-[1] hidden h-[2px] w-[75%] -translate-y-1/2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-600 md:block"
                    style={{ top: "2.75rem" }}
                  >
                    <div
                      className={`h-full rounded-full bg-gradient-to-r from-blue-500 via-indigo-500 to-blue-600 ${styles.processProgressFill}`}
                      style={{ width: `${((activeStep - 1) / 3) * 100}%` }}
                    />
                  </div>

                  {[
                    { step: '01', title: 'Upload Resume', desc: 'Our AI instantly analyzes your past experiences, projects, and tech stack.' },
                    { step: '02', title: 'Pick Interview', desc: 'Customize your drill: choose coding, behavioral, case study, or HR.' },
                    { step: '03', title: 'Live Simulation', desc: 'Take a real-time, voice-first video interview with our strict proctoring.' },
                    { step: '04', title: 'Get Analytics', desc: 'Receive instant, actionable data on your micropauses, tone, and code.' }
                  ].map((item, index) => {
                    const stepNum = index + 1;
                    const isActive = activeStep === stepNum;
                    return (
                      <div
                        key={index}
                        style={{ animationDelay: `${index * 0.08}s` }}
                        className={`${styles.processStepReveal} ${styles.processStepCol} relative z-10 flex flex-col items-stretch ${isActive ? styles.processStepColActive : styles.processStepColInactive}`}
                      >
                        <div
                          className={`flex h-full flex-col items-center rounded-2xl border px-3 pb-4 pt-5 text-center transition-all duration-500 md:mx-1.5 md:px-2 md:pb-3 md:pt-4 ${
                            isActive
                              ? `border-blue-200/90 bg-gradient-to-b from-white to-blue-50/90 shadow-md dark:border-blue-700/50 dark:from-slate-900 dark:to-blue-950/40 ${styles.processStepCardActive}`
                              : 'border-slate-200/80 bg-white/90 shadow-sm dark:border-slate-700/80 dark:bg-slate-900/70'
                          }`}
                        >
                          <div
                            className={`relative z-10 mb-3 flex h-[3.25rem] w-[3.25rem] shrink-0 items-center justify-center rounded-full border-[3px] transition-all duration-500 md:h-14 md:w-14 ${
                              isActive
                                ? `border-blue-300 bg-blue-600 text-white ${styles.processCircleActive}`
                                : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
                            }`}
                          >
                            <span className="text-base font-black tracking-tight md:text-lg">{item.step}</span>
                          </div>
                          <h3
                            className={`mb-1.5 text-sm font-black transition-colors duration-300 md:text-[0.95rem] ${
                              isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            {item.title}
                          </h3>
                          <p
                            className={`max-w-[14rem] text-[11px] leading-snug md:text-xs ${
                              isActive
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {item.desc}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* PLATFORM ECOSYSTEM SECTION - [NEW] */}
            <section className="py-24 bg-white border-t border-slate-100 relative overflow-hidden">
              <div className="absolute top-0 left-0 w-full h-full bg-classy-grid pointer-events-none opacity-40"></div>
              <div className="max-w-7xl mx-auto px-6 md:px-8 relative z-10">
                <div className="text-center mb-16">
                  <span className="text-slate-900 font-bold tracking-[0.2em] uppercase text-[10px] bg-white px-4 py-1.5 rounded-full border border-slate-100 shadow-sm">Integrated Intelligence</span>
                  <h2 className="text-3xl md:text-4xl lg:text-[44px] font-black mt-6 mb-6 tracking-tight text-slate-900">Platform Ecosystem.</h2>
                  <p className="text-slate-500 max-w-2xl mx-auto text-lg font-medium">A unified suite of tools designed to transform the academic and professional assessment landscape.</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                  {/* Card 1: Class Tests */}
                  <div className="bg-white p-10 rounded-[2.5rem] border border-slate-100 hover:border-blue-500 border-t-4 border-t-blue-600 shadow-soft hover:shadow-xl transition-all duration-500 group">
                    <div className="w-20 h-20 bg-slate-50 rounded-2xl flex items-center justify-center mb-8 transition-all duration-500 overflow-hidden shadow-inner">
                      <img src="/ecosystem/test.png" alt="Class Tests" className={`w-full h-full object-cover mix-blend-multiply ${styles.floatingImg} group-hover:scale-125 transition-all duration-700`} />
                    </div>
                    <h3 className="text-2xl font-black text-slate-800 mb-4 tracking-tight">Class Tests</h3>
                    <p className="text-sm text-slate-500 leading-relaxed font-medium">
                      Our platform simplifies the class test process, allowing lecturers to seamlessly conduct digital class tests using the iQuiz question database.
                    </p>
                  </div>

                  {/* Card 2: Comprehensive Reports */}
                  <div className="bg-white p-10 rounded-[2.5rem] border border-slate-100 hover:border-blue-500 border-t-4 border-t-blue-600 shadow-soft hover:shadow-xl transition-all duration-500 group">
                    <div className="w-20 h-20 bg-slate-50 rounded-2xl flex items-center justify-center mb-8 transition-all duration-500 overflow-hidden shadow-inner">
                      <img src="/ecosystem/reports.png" alt="Reports" className={`w-full h-full object-cover mix-blend-multiply ${styles.floatingImg} group-hover:scale-125 transition-all duration-700`} style={{ animationDelay: '0.5s' }} />
                    </div>
                    <h3 className="text-2xl font-black text-slate-800 mb-4 tracking-tight">Reports</h3>
                    <p className="text-sm text-slate-500 leading-relaxed font-medium">
                      Our platform combines reports and advanced metrics for interpreting data and making impactful decisions, enhancing the academic experience.
                    </p>
                  </div>

                  {/* Card 3: Interview.AI */}
                  <div className="bg-white p-10 rounded-[2.5rem] border border-slate-100 hover:border-blue-500 border-t-4 border-t-blue-600 shadow-soft hover:shadow-xl transition-all duration-500 group">
                    <div className="w-20 h-20 bg-slate-50 rounded-2xl flex items-center justify-center mb-8 transition-all duration-500 overflow-hidden shadow-inner">
                      <img src="/ecosystem/interview.png" alt="Interview.AI mock interviews" className={`w-full h-full object-cover mix-blend-multiply ${styles.floatingImg} group-hover:scale-125 transition-all duration-700`} style={{ animationDelay: '1s' }} />
                    </div>
                    <h3 className="text-2xl font-black text-slate-800 mb-4 tracking-tight">Interview.AI</h3>
                    <p className="text-sm text-slate-500 leading-relaxed font-medium">
                      Interview.AI evaluates you based on your skills, utilizing advanced technology to seamlessly showcase your strengths to recruiters.
                    </p>
                  </div>

                  {/* Card 4: Admin Profile */}
                  <div className="bg-white p-10 rounded-[2.5rem] border border-slate-100 hover:border-blue-500 border-t-4 border-t-blue-600 shadow-soft hover:shadow-xl transition-all duration-500 group">
                    <div className="w-20 h-20 bg-slate-50 rounded-2xl flex items-center justify-center mb-8 transition-all duration-500 overflow-hidden shadow-inner">
                      <img src="/ecosystem/admin.png" alt="Admin Profile" className={`w-full h-full object-cover mix-blend-multiply ${styles.floatingImg} group-hover:scale-125 transition-all duration-700`} style={{ animationDelay: '1.5s' }} />
                    </div>
                    <h3 className="text-2xl font-black text-slate-800 mb-4 tracking-tight">Admin Profile</h3>
                    <p className="text-sm text-slate-500 leading-relaxed font-medium">
                      Our platform empowers specialized admin profile, providing a detailed view of students performance and technical assessment data.
                    </p>
                  </div>
                </div>
              </div>
            </section>

            {/* COMPARISON SECTION */}
            <section className="py-24 bg-white border-t border-slate-100 relative overflow-hidden">
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full h-full max-w-4xl bg-slate-600/5 blur-[100px] rounded-full pointer-events-none"></div>
              <div className="max-w-7xl mx-auto px-6 md:px-8 relative z-10">
                <div className="text-center mb-16">
                  <span className="text-slate-600 font-bold tracking-[0.2em] uppercase text-[10px] bg-slate-50 px-4 py-1.5 rounded-sm border border-slate-200 shadow-sm">The Evolution of Prep</span>
                  <h2 className="text-3xl md:text-4xl lg:text-[44px] font-black mt-6 mb-6 tracking-tight text-[var(--foreground)]">Why Candidates Switch to AI.</h2>
                  <p className="text-[var(--text-muted)] max-w-2xl mx-auto text-lg font-medium">Traditional mock interviews are expensive and hard to schedule. Welcome to the future of interview prep.</p>
                </div>

                <div className="flex flex-col md:flex-row gap-8 lg:gap-12 max-w-5xl mx-auto">
                  {/* Traditional Mocks (Left side) */}
                  <div className="flex-1 p-8 md:p-10 rounded-[2.5rem] bg-[var(--card-bg)] border border-[var(--border)] opacity-80 filter grayscale hover:grayscale-0 transition-all duration-500 transform hover:-translate-y-1">
                    <h3 className="text-2xl font-black text-[var(--foreground)] mb-8 border-b border-[var(--border)] pb-4">Human Mock</h3>
                    <ul className="space-y-6">
                      <li className="flex items-start gap-4">
                        <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-800/50 flex items-center justify-center shrink-0 mt-0.5"><span className="text-slate-400 font-bold text-[10px] leading-none">&#10006;</span></div>
                        <span className="text-[var(--text-muted)] font-medium text-lg leading-snug text-left">Expensive and hard to afford frequently ($100+/hr).</span>
                      </li>
                      <li className="flex items-start gap-4">
                        <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-800/50 flex items-center justify-center shrink-0 mt-0.5"><span className="text-slate-400 font-bold text-[10px] leading-none">&#10006;</span></div>
                        <span className="text-[var(--text-muted)] font-medium text-lg leading-snug text-left">Scheduling conflicts and limited availability.</span>
                      </li>
                      <li className="flex items-start gap-4">
                        <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-800/50 flex items-center justify-center shrink-0 mt-0.5"><span className="text-slate-400 font-bold text-[10px] leading-none">&#10006;</span></div>
                        <span className="text-[var(--text-muted)] font-medium text-lg leading-snug text-left">Subjective, biased, and inconsistent feedback.</span>
                      </li>
                    </ul>
                  </div>

                  {/* VS Badge for Desktop */}
                  <div className="hidden md:flex items-center justify-center -mx-10 z-10 w-20">
                    <div className="w-16 h-16 bg-[var(--background)] rounded-full flex items-center justify-center shadow-xl border border-blue-100 font-black text-xl text-blue-600 italic">VS</div>
                  </div>

                  {/* Interview.AI (Right side) */}
                  <div className="flex-1 p-8 md:p-10 bg-white text-slate-900 shadow-2xl border-t-[6px] border-t-blue-600 border-x border-b border-blue-50 transform md:scale-105 relative overflow-hidden rounded-md">
                    <div className={`absolute top-0 right-0 p-8 opacity-10 pointer-events-none ${styles.rotating}`}>
                      <Sparkles size={120} className="text-blue-600" />
                    </div>
                    <h3 className="text-2xl font-black mb-8 border-b border-blue-50 pb-4 relative z-10 text-blue-600">Interview.AI</h3>
                    <ul className="space-y-6 relative z-10">
                      <li className="flex items-start gap-4">
                        <div className="w-5 h-5 rounded-sm bg-blue-600 flex items-center justify-center shrink-0 mt-0.5"><Check size={12} className="text-white font-black" /></div>
                        <span className="font-medium text-base leading-snug text-left text-slate-700">Instant, comprehensive feedback reports.</span>
                      </li>
                      <li className="flex items-start gap-4">
                        <div className="w-5 h-5 rounded-sm bg-blue-600 flex items-center justify-center shrink-0 mt-0.5"><Check size={12} className="text-white font-black" /></div>
                        <span className="font-medium text-base leading-snug text-left text-slate-700">Available 24/7—practice whenever you are ready.</span>
                      </li>
                      <li className="flex items-start gap-4">
                        <div className="w-5 h-5 rounded-sm bg-blue-600 flex items-center justify-center shrink-0 mt-0.5"><Check size={12} className="text-white font-black" /></div>
                        <span className="font-medium text-base leading-snug text-left text-slate-700">Adapts dynamically to analyze your specific resume.</span>
                      </li>
                      <li className="flex items-start gap-4">
                        <div className="w-5 h-5 rounded-sm bg-blue-600 flex items-center justify-center shrink-0 mt-0.5"><Check size={12} className="text-white font-black" /></div>
                        <span className="font-medium text-base leading-snug text-left text-slate-700">Analyzes micro-expressions and vocal tone.</span>
                      </li>
                    </ul>
                  </div>
                </div>
              </div>
            </section>

            {/* WALL OF LOVE (TESTIMONIALS) */}
            <section className="py-24 bg-slate-50 text-slate-900 border-t border-slate-200 relative overflow-hidden">
              {/* <div className="absolute inset-0 opacity-5 mix-blend-overlay bg-[url('/noise.png')]"></div> */}
              <div className="absolute top-0 right-0 w-[800px] h-[800px] bg-slate-100/50 blur-[150px] rounded-full pointer-events-none -mt-48 -mr-48"></div>

              <div className="max-w-7xl mx-auto px-6 md:px-8 relative z-10">
                <div className="text-center mb-16">
                  <span className="text-slate-600 font-bold tracking-[0.2em] uppercase text-[10px] bg-slate-100 px-4 py-1.5 rounded-sm border border-slate-200 shadow-sm">Wall of Love</span>
                  <h2 className="text-3xl md:text-4xl lg:text-[44px] font-black mt-6 mb-6 tracking-tight text-slate-900">Loved by Candidates.</h2>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {[
                    { quote: "I was failing system design rounds constantly. Just 3 sessions here completely rewired how I structure my answers. Starting at Meta in 2 weeks!", name: "Alex T.", role: "Senior Engineer", company: "Meta" },
                    { quote: "The micro-expression analysis caught that my eyes wander when I'm nervous. Unbelievably helpful to see real data on my non-verbal cues.", name: "Sarah M.", role: "Data Scientist", company: "Stripe" },
                    { quote: "Exactly like the real thing. It threw me a curveball question based on a 4-year-old Python project on my resume. Scary but perfect prep.", name: "David K.", role: "Backend Developer", company: "Amazon" }
                  ].map((review, i) => (
                    <div key={i} className="bg-white border text-left border-slate-200 border-t-4 border-t-blue-600 hover:border-blue-500 p-8 rounded-lg hover:shadow-lg transition-all shadow-sm">
                      <div className="flex gap-1 mb-6 text-blue-600">
                        {[1, 2, 3, 4, 5].map(star => <span key={star} className="text-lg leading-none">&#9733;</span>)}
                      </div>
                      <p className="text-lg font-medium leading-relaxed mb-8 text-slate-700">&quot;{review.quote}&quot;</p>
                      <div className="flex items-center gap-4 mt-auto">
                        <div className="w-12 h-12 bg-slate-600 rounded-full flex items-center justify-center font-black text-white shrink-0">{review.name[0]}</div>
                        <div>
                          <p className="font-bold text-slate-900">{review.name}</p>
                          <p className="text-[10px] uppercase tracking-widest text-slate-500 font-black">{review.role} @ {review.company}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* FAQ SECTION */}
            <section id="faq" className={styles.faqSection}>
              <div className="max-w-7xl mx-auto px-6 md:px-8">
                <h2 className={styles.faqHeader}>FAQs</h2>
                <div className={styles.faqGrid}>
                  {/* Column 1 */}
                  <div className={styles.faqCol}>
                    {faqs.slice(0, 4).map((faq, i) => (
                      <div
                        key={i}
                        className={`${styles.faqItem} ${activeFaqIndex === i ? styles.faqItemActive : ''}`}
                        onClick={() => setActiveFaqIndex(activeFaqIndex === i ? null : i)}
                      >
                        <div className="flex justify-between items-center w-full">
                          <span className={styles.faqQuestion}>{faq.q}</span>
                          <ChevronRight size={18} className={styles.faqIcon} />
                        </div>
                        <div className={`${styles.faqAnswer} ${activeFaqIndex === i ? styles.faqAnswerVisible : ''}`}>
                          <p className={styles.faqDesc}>{faq.a}</p>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Column 2 */}
                  <div className={styles.faqCol}>
                    {faqs.slice(4).map((faq, i) => {
                      const idx = i + 4;
                      return (
                        <div
                          key={idx}
                          className={`${styles.faqItem} ${activeFaqIndex === idx ? styles.faqItemActive : ''}`}
                          onClick={() => setActiveFaqIndex(activeFaqIndex === idx ? null : idx)}
                        >
                          <div className="flex justify-between items-center w-full">
                            <span className={styles.faqQuestion}>{faq.q}</span>
                            <ChevronRight size={18} className={styles.faqIcon} />
                          </div>
                          <div className={`${styles.faqAnswer} ${activeFaqIndex === idx ? styles.faqAnswerVisible : ''}`}>
                            <p className={styles.faqDesc}>{faq.a}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* FINAL CTA SECTION */}
            <section className="py-24 relative overflow-hidden bg-[#2563eb]">
              <div className="max-w-5xl mx-auto px-6 md:px-8 relative z-10">
                <div className="bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl p-12 md:p-20 text-center shadow-2xl relative overflow-hidden">
                  <div className="absolute top-0 left-0 w-full h-full bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.1)_1px,transparent_1px)] bg-[size:24px_24px] opacity-20"></div>
                  <div className="relative z-10">
                    <h2 className="text-3xl md:text-5xl font-black text-white mb-6 tracking-tight">Ready to Land Your Dream Job?</h2>
                    <p className="text-lg text-blue-100 font-medium max-w-xl mx-auto mb-10 leading-relaxed">Join thousands of candidates who transformed their interview anxiety into offer letters.</p>
                    <button 
                      onClick={() => { window.scrollTo({ top: 0, behavior: 'smooth' }); router.push('/signup'); }} 
                      className={`px-10 py-5 rounded-xl text-sm font-bold uppercase tracking-wider shadow-lg hover:-translate-y-1 hover:shadow-xl transition-all duration-300 ${
                        theme === 'dark'
                          ? 'bg-white text-blue-700 hover:bg-blue-50' 
                          : 'bg-white text-blue-600 hover:bg-blue-50'
                      }`}
                    >
                      Enroll Now. It&apos;s Free.
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* FOOTER SECTION */}
            <footer className="py-20 bg-[var(--background)] border-t border-[var(--border)] overflow-hidden relative">
              <div className="absolute bottom-0 left-0 w-96 h-96 bg-blue-600/5 blur-[120px] rounded-full -ml-48 -mb-48"></div>
              <div className="max-w-7xl mx-auto px-6 md:px-8 relative z-10">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-16">
                  <div className="col-span-1 md:col-span-2">
                    <div className="flex items-center gap-4 mb-6">
                      <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white font-black shadow-lg shadow-blue-500/20">TR</div>
                      <span className="text-2xl font-black tracking-tighter">Interview.AI</span>
                    </div>
                    <p className="text-[var(--text-muted)] font-medium max-w-sm leading-relaxed mb-8">
                      Empowering candidates worldwide to master technical interviews through state-of-the-art AI simulation and real-time feedback.
                    </p>





                  </div>

                  <div>
                    <h4 className="font-black text-xs uppercase tracking-[0.2em] text-blue-600 mb-6">Platform</h4>
                    <ul className="space-y-4">
                      <li><Link href="/features" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">Features</Link></li>
                      <li><Link href="/about" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">About Us</Link></li>
                      <li><Link href="#faq" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">FAQs</Link></li>
                    </ul>
                  </div>

                  <div>
                    <h4 className="font-black text-xs uppercase tracking-[0.2em] text-blue-600 mb-6">Legal</h4>
                    <ul className="space-y-4">
                      <li><Link href="/privacy" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">Privacy Policy</Link></li>
                      <li><Link href="/terms" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">Terms of Service</Link></li>
                      <li><Link href="/contact" className="text-sm font-bold text-[var(--text-muted)] hover:text-blue-600 transition-colors">Contact Support</Link></li>
                    </ul>
                  </div>
                </div>

                <div className="pt-8 border-t border-[var(--border)] flex flex-col md:flex-row items-center justify-between gap-6 text-[10px] font-black uppercase tracking-widest text-[var(--text-muted)]">
                </div>
              </div>
            </footer>
          </div>
        )
      }

      {/* STAGE: CODE */}
      {
        stage === 'code' && (
          <main className="h-screen flex flex-col lg:flex-row bg-[#0f172a] text-white">
            <div className="w-full lg:w-96 bg-[#1e293b] border-b lg:border-r border-slate-700 p-4 lg:p-6 flex flex-col gap-6 justify-between overflow-y-auto max-h-[30vh] lg:max-h-full">
              <div>
                <div className="flex items-center gap-4 mb-4">
                  <div className="px-3 py-1 bg-indigo-600 rounded-lg text-xs font-black uppercase tracking-widest">Coding Round</div>
                  <h2 className="text-xl font-bold text-slate-200">Problem {currentCodingIdx + 1} of {codingProblems.length}</h2>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">
                    <span>Session Progress</span>
                    <span>{Math.round(((currentCodingIdx + 1) / codingProblems.length) * 100)}%</span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden mb-4">
                    <div className="h-full bg-indigo-500 transition-all duration-500 shadow-[0_0_10px_rgba(79,70,229,0.5)]" style={{ width: `${((currentCodingIdx + 1) / codingProblems.length) * 100}%` }}></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
                      <span className="text-[8px] font-black text-slate-500 uppercase block mb-1">Elapsed</span>
                      <span className="text-sm font-black text-indigo-400 font-mono tracking-tighter">{formatTime(elapsedTime)}</span>
                    </div>
                    <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
                      <span className="text-[8px] font-black text-slate-500 uppercase block mb-1">Clock</span>
                      <span className="text-sm font-black text-slate-300 font-mono tracking-tighter">{currentTime}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
              <div className="w-full lg:w-1/3 p-6 md:p-8 border-b lg:border-r border-slate-800 bg-[#0f172a] overflow-y-auto max-h-[40%] lg:max-h-none">
                <h1 className="text-xl md:text-2xl font-black mb-4 text-white tracking-tight">{codingProblems[currentCodingIdx]?.title}</h1>
                <div className="inline-block px-2.5 py-1 bg-green-500/10 text-green-500 rounded-md text-[10px] font-black uppercase tracking-wider mb-6 border border-green-500/20">
                  Difficulty: {codingProblems[currentCodingIdx]?.difficulty || 'Medium'}
                </div>

                <div className="space-y-6 text-slate-300 leading-relaxed font-medium">
                  <div>
                    <h3 className="text-sm font-black text-slate-500 uppercase tracking-widest mb-2">Description</h3>
                    <p>{codingProblems[currentCodingIdx]?.description}</p>
                  </div>

                  {codingProblems[currentCodingIdx]?.test_cases && (
                    <div>
                      <h3 className="text-sm font-black text-slate-500 uppercase tracking-widest mb-3">Example Test Cases</h3>
                      <p className="text-xs text-slate-400 mb-3">
                        Read input from stdin and print the answer to stdout (see examples below).
                      </p>
                      <div className="space-y-3">
                        {codingProblems[currentCodingIdx].test_cases.slice(0, 2).map((tc: any, i: number) => (
                          <div key={i} className="bg-black/40 border border-slate-800 p-3 rounded-xl font-mono text-xs">
                            <div className="text-indigo-400 mb-1">Input: {formatTestCaseInput(tc.input)}</div>
                            <div className="text-green-400">Output: {formatTestCaseOutput(tc)}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="bg-indigo-500/5 p-4 rounded-2xl border border-indigo-500/10 text-xs">
                    <div className="flex gap-2 items-center text-indigo-400 mb-2 font-black uppercase tracking-tighter">
                      <Shield size={14} /> Security Active
                    </div>
                    Plagiarism detection and tab-switching monitoring are active during this stage.
                  </div>
                </div>
              </div>

              <div className="flex-1 flex flex-col bg-[#111827]">
                <div className="bg-[#1e293b]/50 px-4 py-2 border-b border-slate-800 flex items-center justify-between">
                  <div className="flex gap-2">
                    <div className="w-3 h-3 rounded-full bg-red-500/50"></div>
                    <div className="w-3 h-3 rounded-full bg-yellow-500/50"></div>
                    <div className="w-3 h-3 rounded-full bg-green-500/50"></div>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-3">
                      <label htmlFor="language_select" className="text-[10px] font-mono text-slate-500 uppercase tracking-widest hidden sm:block">Language</label>
                      <select
                        id="language_select"
                        value={codingLanguage}
                        onChange={(e) => setCodingLanguage(e.target.value as any)}
                        className="bg-[#0f172a] text-slate-300 text-xs font-mono px-3 py-1.5 rounded-md border border-slate-700 outline-none focus:border-indigo-500/50 transition-colors"
                      >
                        <option value="python">Python</option>
                        <option value="java">Java</option>
                        <option value="c">C</option>
                        <option value="javascript">JavaScript</option>
                      </select>
                    </div>

                    <button
                      onClick={handleRunCode}
                      disabled={isRunningCode}
                      className="px-4 py-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-md flex items-center gap-2 transition-all disabled:opacity-50"
                    >
                      {isRunningCode ? <span className="animate-spin text-lg">⏳</span> : <Play size={14} />}
                      Run Code
                    </button>
                  </div>
                </div>

                <div className="flex-1 relative flex flex-col">
                  <div className="flex-1 overflow-hidden">
                    <CodeEditor
                      height="100%"
                      theme="vs-dark"
                      language={codingLanguage}
                      value={codeAnswer}
                      onChange={(val) => setCodeAnswer(val || '')}
                      options={{
                        fontSize: 14,
                        minimap: { enabled: false },
                        scrollBeyondLastLine: false,
                        automaticLayout: true,
                        tabSize: 4,
                        padding: { top: 20 },
                        readOnly: loading
                      }}
                    />
                  </div>

                  {/* Terminal / Output Pane */}
                  <div className="h-1/3 min-h-[150px] border-t border-slate-800 bg-[#0f172a] flex flex-col">
                    <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2">
                        <Terminal size={12} /> Execution Results
                      </h3>
                      <button
                        onClick={() => setCodingOutput('')}
                        className="text-[10px] text-slate-500 hover:text-white underline"
                      >
                        Clear
                      </button>
                    </div>
                    <div className="flex-1 p-4 font-mono text-xs overflow-y-auto whitespace-pre-wrap text-slate-300">
                      {codingOutput || "Run your code to see the output here..."}
                    </div>
                  </div>

                  {/* PiP Video Feed (Overlays Editor) */}
                  <div className="absolute top-4 right-4 w-48 aspect-video bg-black/40 rounded-xl border border-white/20 shadow-2xl overflow-hidden z-30 pointer-events-none flex items-center justify-center relative">
                    <div className="absolute bottom-3 right-3 z-40 flex flex-col items-end">
                      {proctorStatus.face ? (
                        proctorStatus.identityMatch === true ? (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-green-500/30">
                            <Shield className="text-green-500 w-3 h-3" />
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-green-500">Profile match</span>
                          </div>
                        ) : proctorStatus.identityMatch === false ? (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-amber-500/40">
                            <Shield className="text-amber-400 w-3 h-3" />
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-amber-200">No profile match</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-white/10">
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-slate-400">Camera</span>
                          </div>
                        )
                      ) : null}
                    </div>

                    <video
                      id="main-video"
                      ref={(el) => {
                        (videoRef as any).current = el;
                        syncCameraToElement(el);
                      }}
                      autoPlay muted playsInline className="absolute inset-0 w-full h-full object-cover transform scale-x-[-1] opacity-100"
                    />
                  </div>

                  <div className="absolute bottom-4 right-4 flex gap-4 z-40">
                    <button
                      onClick={handleSubmitCode}
                      disabled={loading}
                      className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black rounded-xl shadow-xl shadow-indigo-500/20 flex items-center gap-2 transition-all active:scale-95 disabled:opacity-50"
                    >
                      {loading ? "Submitting..." : (currentCodingIdx === codingProblems.length - 1 ? "Submit Final" : "Next Problem")}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </main>
        )
      }

      {/* STAGE: VERIFICATION */}
      {
        stage === 'verification' && (
          <main className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--background)] overflow-hidden">
            {/* Back Button */}
            <div className="absolute top-20 left-4 sm:top-24 sm:left-8 z-50">
              <button onClick={() => setStage('upload')} className={`flex items-center gap-2 ${theme === 'dark' ? 'text-white hover:text-indigo-400' : 'text-slate-600 hover:text-indigo-600'} transition-colors font-bold text-sm bg-transparent border-none cursor-pointer group`}>
                <ChevronRight size={18} className="rotate-180 group-hover:-translate-x-1 transition-transform" /> Back
              </button>
            </div>
            {/* Ambient Background */}
            <div className="absolute top-[-20%] left-[-10%] w-[60vw] h-[60vw] bg-blue-500/10 rounded-full blur-[100px] pointer-events-none animate-pulse"></div>
            <div className="absolute bottom-[-20%] right-[-10%] w-[60vw] h-[60vw] bg-purple-500/10 rounded-full blur-[100px] pointer-events-none animate-pulse" style={{ animationDelay: '2s' }}></div>

            <div className="relative z-10 w-full max-w-5xl h-full flex flex-col md:flex-row items-center justify-center gap-12 p-6 md:p-12">

              {/* Left Column: Instructions & Context (Hidden on small mobile) */}
              <div className="hidden md:flex flex-col items-start text-left space-y-6 flex-1 animate-fadeInLeft">
                <div className="w-16 h-16 bg-blue-600/10 text-blue-500 rounded-2xl flex items-center justify-center mb-2">
                  <Shield size={36} />
                </div>
                <h1 className="text-5xl font-black tracking-tighter leading-tight">
                  Identity <br />
                  <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-600 to-purple-600">Verification</span>
                </h1>
                <p className="text-xl text-[var(--text-muted)] leading-relaxed max-w-md">
                  We use advanced biometric analysis to ensure exam integrity. Please look directly at the camera.
                </p>

                <div className="flex flex-col gap-4 mt-8 w-full">
                  <div className={`flex items-center gap-4 p-4 bg-[var(--card-bg)] border border-[var(--border)] rounded-2xl shadow-sm transition-all ${(currentStream || streamRef.current) ? 'border-green-500/30 bg-green-500/5' : ''}`}>
                    <div className={`p-2 rounded-lg ${(currentStream || streamRef.current) ? 'bg-green-500/10 text-green-500' : 'bg-slate-500/10 text-slate-400'}`}>
                      {(currentStream || streamRef.current) ? <CheckCircle size={20} /> : <Camera size={20} />}
                    </div>
                    <div>
                      <div className="text-sm font-bold">Camera Initialized</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{(currentStream || streamRef.current) ? 'Hardware connection active' : 'Waiting for hardware...'}</div>
                    </div>
                  </div>

                  <div
                    className={`flex items-center gap-4 p-4 bg-[var(--card-bg)] border border-[var(--border)] rounded-2xl shadow-sm transition-all ${
                      identityGatePassed
                        ? 'border-green-500/30 bg-green-500/5'
                        : proctorStatus.face
                          ? 'border-amber-400/40 bg-amber-50/50'
                          : ''
                    }`}
                  >
                    <div
                      className={`p-2 rounded-lg ${
                        identityGatePassed
                          ? 'bg-green-500/10 text-green-500'
                          : proctorStatus.face
                            ? 'bg-amber-500/10 text-amber-600'
                            : 'bg-slate-500/10 text-slate-400'
                      }`}
                    >
                      {identityGatePassed ? (
                        <CheckCircle size={20} />
                      ) : proctorStatus.face ? (
                        <AlertCircle size={20} />
                      ) : (
                        <User size={20} />
                      )}
                    </div>
                    <div>
                      <div className="text-sm font-bold">
                        {identityGatePassed ? 'Profile match verified' : 'Profile match pending'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {identityGatePassed
                          ? 'Live camera matched your saved profile photo'
                          : proctorStatus.face
                            ? 'Face visible — press Authenticate to compare with profile photo'
                            : 'Show your face, then press Authenticate'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column: Camera Feed */}
              <div className="flex-1 flex flex-col items-center w-full max-w-lg">
                {(accountPhotoForVerify || user?.photo) && (
                  <div className="mb-6 w-full max-w-sm p-4 rounded-2xl border border-amber-200 bg-amber-50/80 flex gap-4 items-center">
                    <img
                      src={accountPhotoForVerify || profilePhotoSrc(user?.photo || '') || user?.photo}
                      alt="Saved profile photo used for verification"
                      className="w-20 h-20 rounded-xl object-cover border-2 border-white shadow-md shrink-0"
                    />
                    <div className="text-left text-xs text-amber-950 leading-relaxed">
                      <p className="font-black uppercase tracking-wider mb-1">Account profile photo</p>
                      <p>The person on camera must match this saved photo. Update it on your dashboard if it is wrong, then authenticate again.</p>
                    </div>
                  </div>
                )}

                {videoDevices.length >= 1 && (
                  <div className="mb-4 w-full max-w-sm text-left">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1.5 block">
                      Camera device
                    </label>
                    <select
                      value={selectedCameraId || videoDevices[0]?.deviceId || ''}
                      onChange={(e) => void switchCamera(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 outline-none focus:border-indigo-400"
                    >
                      {videoDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {cameraFeedDark && (
                  <p className="mb-3 w-full max-w-sm text-center text-xs font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-xl px-3 py-2">
                    Feed looks dark — turn on a light in front of you, or pick a different camera above, then press Restart Camera.
                  </p>
                )}

                <div className={styles.verificationCameraFrame}>
                  <video
                    id="verification-video"
                    ref={(el) => {
                      (verificationVideoRef as any).current = el;
                      syncCameraToElement(el);
                    }}
                    autoPlay
                    playsInline
                    muted
                    className={styles.verificationCameraVideo}
                    style={
                      cameraFeedDark
                        ? { filter: 'brightness(1.45) contrast(1.12) saturate(1.05)' }
                        : undefined
                    }
                  />

                  <div className={styles.verificationCameraGrid} aria-hidden />

                  {/* Status Tag */}
                  <div className="absolute top-6 left-1/2 -translate-x-1/2 z-40">
                    <div
                      className={`px-6 py-2 rounded-full text-xs md:text-sm font-black text-white flex items-center gap-2 shadow-xl uppercase tracking-widest backdrop-blur-md border border-white/20 ${
                        identityGatePassed
                          ? 'bg-green-500/90'
                          : proctorStatus.face
                            ? 'bg-amber-500/90'
                            : 'bg-red-500/90 animate-pulse'
                      }`}
                    >
                      <span
                        className={`w-2.5 h-2.5 rounded-full bg-white ${
                          !identityGatePassed && proctorStatus.face ? 'animate-pulse' : !proctorStatus.face ? 'animate-ping' : ''
                        }`}
                      ></span>
                      {identityGatePassed
                        ? 'Identity verified'
                        : proctorStatus.face
                          ? 'Not verified yet'
                          : 'Detecting face...'}
                    </div>
                  </div>

                  {/* Scanning Animation */}
                  {verifying && (
                    <>
                      <div className={styles.scanLine}></div>
                      <div className="absolute inset-0 bg-blue-600/20 backdrop-blur-[2px] flex flex-col items-center justify-center z-50">
                        <div className="w-16 h-16 border-4 border-white border-t-transparent rounded-full animate-spin mb-4"></div>
                        <div className="text-white font-black tracking-widest animate-pulse">VERIFYING...</div>
                      </div>
                    </>
                  )}
                </div>

                {/* Status Message */}
                {verifyStatus && (
                  <div className={`mt-6 px-6 py-3 rounded-2xl font-bold text-sm transition-all animate-in fade-in slide-in-from-bottom-4 shadow-lg flex items-center gap-3 ${verifyStatus.includes('✅') ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>
                    {verifyStatus.includes('✅') ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
                    {verifyStatus}
                  </div>
                )}

                {verifyFaceCode === 'NO_FACE_LIVE' && (
                  <p className="mt-4 text-center text-xs text-slate-600 dark:text-slate-400 max-w-sm leading-relaxed px-2">
                    No face was detected in the snapshot. Face a window or lamp (light in front of you), keep your full face in the frame, then try <strong>Authenticate</strong> again.
                  </p>
                )}

                {!identityGatePassed && (
                  <p className="mt-6 text-center text-sm font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-2xl px-4 py-3 max-w-sm">
                    Identity is not verified until you press Authenticate and the live person matches the profile photo above.
                  </p>
                )}

                {/* Main Action Button */}
                <button
                  onClick={captureAndVerify}
                  disabled={verifying || identityGatePassed}
                  className="mt-8 w-full max-w-sm py-5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-2xl font-black text-xl hover:shadow-2xl hover:shadow-blue-500/40 hover:-translate-y-1 transition-all active:scale-95 flex items-center justify-center gap-3 group relative overflow-hidden disabled:opacity-60"
                >
                  <div className="absolute inset-0 bg-white/20 translate-y-full group-hover:translate-y-0 transition-transform duration-300"></div>
                  <Camera className="group-hover:rotate-12 transition-transform" size={24} />
                  <span>Authenticate</span>
                </button>

                <div className="mt-6 flex flex-col items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void restartCamera()}
                    className="text-xs font-bold text-indigo-500 hover:text-indigo-400 underline underline-offset-4 flex items-center gap-1.5 transition-colors"
                  >
                    <AlertCircle size={14} /> Video still black? Restart camera
                  </button>
                  <p className="text-[10px] text-[var(--text-muted)] max-w-xs text-center leading-relaxed">
                    Allow camera access in the browser lock icon. Open your laptop shutter, sit facing a window or lamp, and close Zoom/Teams if they use the webcam.
                  </p>
                </div>


              </div>

            </div>
          </main>
        )
      }

      {/* STAGE: CALIBRATION */}
      {
        stage === 'calibration' && (
          <main className="min-h-screen flex items-center justify-center p-4 md:p-8 bg-[var(--background)] relative">
            {/* Back Button */}
            <div className="absolute top-24 left-4 md:left-8 z-50">
              <button onClick={() => setStage('verification')} className={`flex items-center gap-2 ${theme === 'dark' ? 'text-white hover:text-indigo-400' : 'text-slate-600 hover:text-indigo-600'} transition-colors font-bold text-sm bg-transparent border-none cursor-pointer group`}>
                <ChevronRight size={18} className="rotate-180 group-hover:-translate-x-1 transition-transform" /> Back
              </button>
            </div>
            <div className="w-full max-w-3xl bg-[var(--card-bg)] p-6 md:p-12 rounded-[2.5rem] md:rounded-[3.3rem] border border-[var(--border)] shadow-2xl text-center">
              <div className="w-20 h-20 bg-indigo-100 text-indigo-600 rounded-3xl flex items-center justify-center mx-auto mb-8 shadow-inner ring-4 ring-indigo-50">
                <Shield size={40} className="animate-pulse" />
              </div>
              <h1 className="text-4xl font-black mb-6 tracking-tight text-slate-800">Environment Security Mode</h1>
              <p className="text-lg text-slate-500 font-medium mb-10 leading-relaxed max-w-xl mx-auto">
                Identity Verified. Activating <span className="text-indigo-600 font-black">Atlas Security Pro</span>.
                We are now scanning your environment for unauthorized gadgets or individuals.
              </p>

              <div className="relative w-full max-w-lg aspect-video mx-auto bg-white rounded-[2rem] overflow-hidden border-4 border-slate-200 shadow-2xl mb-10 group">
                <video
                  id="main-video"
                  ref={(el) => {
                    (videoRef as any).current = el;
                    if (el && (currentStream || streamRef.current)) {
                      const s = currentStream || streamRef.current;
                      if (el.srcObject !== s) el.srcObject = s!;
                    }
                  }}
                  autoPlay muted playsInline
                  onCanPlay={(e) => (e.target as HTMLVideoElement).play().catch(() => { })}
                  className="w-full h-full object-cover transform scale-x-[-1]"
                />
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-72 h-72 border-2 border-indigo-400/50 rounded-full border-dashed animate-pulse ring-8 ring-indigo-500/10"></div>
                  <div className="absolute w-2 h-2 bg-indigo-500 rounded-full"></div>
                </div>

                <div className="absolute top-6 left-6 flex flex-col gap-2">
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-black/40 backdrop-blur-md rounded-lg border border-white/10">
                    <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></div>
                    <span className="text-[10px] font-black text-white uppercase tracking-widest">Person Tracking: Active</span>
                  </div>
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-black/40 backdrop-blur-md rounded-lg border border-white/10">
                    <div className="w-2 h-2 rounded-full bg-indigo-500"></div>
                    <span className="text-[10px] font-black text-white uppercase tracking-widest">Gadget Shield: Scanning</span>
                  </div>
                </div>

                <div className="absolute bottom-6 left-1/2 -translate-x-1/2 w-[90%]">
                  {proctorStatus.warning ? (
                    <div className="px-6 py-3 rounded-2xl bg-red-600 text-white flex items-center justify-center gap-3 shadow-2xl animate-bounce">
                      <ShieldAlert size={20} />
                      <span className="text-sm font-black uppercase tracking-widest">{proctorStatus.warning}</span>
                    </div>
                  ) : (
                    <div className={`px-6 py-2 rounded-full text-xs font-black text-white flex items-center justify-center gap-2 shadow-lg uppercase tracking-widest backdrop-blur-md ${proctorStatus.face ? 'bg-green-600/80' : 'bg-red-600/80 animate-pulse'}`}>
                      <span className={`w-2 h-2 rounded-full bg-white ${proctorStatus.face ? '' : 'animate-ping'}`}></span>
                      {proctorStatus.face ? 'Environment Secured' : 'No Face Detected'}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-4 max-w-md mx-auto">
                <button
                  onClick={async () => {
                    const ok = await requireFaceVerifiedSession();
                    if (!ok) return;
                    speak("Calibration complete. Please review the interview instructions carefully before we begin.");
                    setStage('instructions');
                  }}
                  className="w-full py-5 bg-indigo-600 text-white rounded-2xl font-black text-xl hover:bg-indigo-700 transition-all shadow-xl hover:shadow-indigo-500/30 flex items-center justify-center gap-3 active:scale-95"
                >
                  <CheckCircle size={24} /> I&apos;m Ready to Start
                </button>
              </div>
            </div>
          </main>
        )
      }

      {/* STAGE: INSTRUCTIONS */}
      {
        stage === 'instructions' && (
          <main className="min-h-screen flex items-center justify-center p-4 md:p-8 bg-[var(--background)] relative">
            {/* Back Button */}
            <div className="absolute top-24 left-8 z-50">
              <button onClick={() => setStage('calibration')} className={`flex items-center gap-2 ${theme === 'dark' ? 'text-white hover:text-indigo-400' : 'text-slate-600 hover:text-indigo-600'} transition-colors font-bold text-sm bg-transparent border-none cursor-pointer group`}>
                <ChevronRight size={18} className="rotate-180 group-hover:-translate-x-1 transition-transform" /> Back
              </button>
            </div>
            <div className="w-full max-w-4xl bg-[var(--card-bg)] p-8 md:p-10 rounded-[2.5rem] border border-[var(--border)] shadow-2xl relative overflow-hidden flex flex-col">
              <div className="text-center mb-8">
                <div className="w-14 h-14 bg-indigo-500/10 text-indigo-600 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <Sparkles size={28} />
                </div>
                <h1 className="text-3xl md:text-4xl font-black mb-2 tracking-tight">Interview Guidelines</h1>
                <p className="text-[var(--text-muted)] text-base font-medium">Follow these instructions for a successful session.</p>
              </div>

              <div className="grid md:grid-cols-2 gap-8 mb-12">
                <div className="space-y-6">
                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-blue-500/10 text-blue-600 rounded-xl flex items-center justify-center shrink-0"><Mic size={20} /></div>
                    <div>
                      <h3 className="font-bold text-lg mb-1">Voice Interaction</h3>
                      <p className="text-sm text-[var(--text-muted)]">Speak clearly and naturally. Our AI will analyze your communication skills, confidence, and technical depth.</p>
                    </div>
                  </div>
                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-purple-500/10 text-purple-600 rounded-xl flex items-center justify-center shrink-0"><Monitor size={20} /></div>
                    <div>
                      <h3 className="font-bold text-lg mb-1">Environment</h3>
                      <p className="text-sm text-[var(--text-muted)]">Ensure you are in a quiet, well-lit room. Background noise or other people talking may affect your score.</p>
                    </div>
                  </div>
                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-green-500/10 text-green-600 rounded-xl flex items-center justify-center shrink-0"><FileText size={20} /></div>
                    <div>
                      <h3 className="font-bold text-lg mb-1">Structure</h3>
                      <p className="text-sm text-[var(--text-muted)]">The interview consists of Technical rounds, Resume-based questions, and a Live Coding challenge.</p>
                    </div>
                  </div>
                </div>

                <div className="space-y-4 bg-red-50 dark:bg-red-950/20 p-6 rounded-3xl border border-red-100 dark:border-red-900/30">
                    <h3 className="font-black text-red-600 dark:text-red-400 uppercase tracking-widest text-[10px] mb-2 flex items-center gap-2">
                      <Shield size={14} /> Proctoring Rules
                    </h3>
                    <ul className="space-y-3">
                      <li className="flex items-start gap-3">
                        <div className="w-1.5 h-1.5 bg-red-500 rounded-full mt-1.5 shrink-0"></div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200"><span className="font-bold underline decoration-red-200">Tab switching:</span> Repeated tab or window switches are logged; after several away-from-tab events the session ends and a report is generated (see on-screen warnings during the interview).</p>
                      </li>
                      <li className="flex items-start gap-3">
                        <div className="w-1.5 h-1.5 bg-red-500 rounded-full mt-1.5 shrink-0"></div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200"><span className="font-bold underline decoration-red-200">Fullscreen:</span> You get 3 warnings if you leave fullscreen; return to fullscreen to continue. A 4th exit ends the interview.</p>
                      </li>
                      <li className="flex items-start gap-3">
                        <div className="w-1.5 h-1.5 bg-red-500 rounded-full mt-1.5 shrink-0"></div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200"><span className="font-bold underline decoration-red-200">No Gadgets:</span> Phones or second screens held for cheating are not allowed. Your own desk monitor, keyboard, and wired headset with mic are fine.</p>
                      </li>
                      <li className="flex items-start gap-3">
                        <div className="w-1.5 h-1.5 bg-red-500 rounded-full mt-1.5 shrink-0"></div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200"><span className="font-bold underline decoration-red-200">One Person:</span> More than one person visible in the camera ends the interview.</p>
                      </li>
                      <li className="flex items-start gap-3">
                        <div className="w-1.5 h-1.5 bg-red-500 rounded-full mt-1.5 shrink-0"></div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200"><span className="font-bold underline decoration-red-200">Visuals:</span> Your face must stay visible. If you leave the frame for more than 30 seconds, the interview ends.</p>
                      </li>
                    </ul>
                  </div>
              </div>

              <div className="flex flex-col md:flex-row gap-4">
                <button
                  onClick={() => {
                    unlockAudio();
                    speak(
                      "Testing audio system. If you can hear this, you are ready for the interview session.",
                      undefined,
                      true
                    );
                  }}
                  className="flex-1 py-4 bg-slate-100 hover:bg-green-100 text-slate-700 hover:text-green-700 rounded-2xl font-bold transition-all flex items-center justify-center gap-2 border border-slate-200"
                >
                  <div className="p-2 bg-white rounded-full shadow-sm"><Mic size={16} /></div> Test Audio
                </button>

                <button
                  onClick={async () => {
                    unlockAudio();

                    // CRITICAL FIX: speak() is deferred when not in fullscreen (because 'instructions'
                    // is a proctored stage). So we MUST enter fullscreen and change stage directly,
                    // without relying on speak()'s onComplete callback.

                    // Step 1: Enter fullscreen immediately (required before speak() will work)
                    enterFullScreen();

                    const ok = await requireFaceVerifiedSession();
                    if (!ok) return;

                    isTerminatingRef.current = false;
                    hasStartedRef.current = true;

                    // Reset backend flow BEFORE first question — must finish or greeting step is skipped
                    try {
                      await fetch(`${getApiUrl('/api/interview/reset')}`, { method: 'POST' });
                    } catch {
                      setFeedback('⚠️ Could not reset interview. Please try again.');
                      return;
                    }
                    fetch(`${getApiUrl('/proctor/reset')}`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: proctorJsonBody(),
                    }).catch(() => {});
                    fetch(`${getApiUrl('/proctor/stage')}`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: proctorJsonBody({ stage: 'interview' }),
                    }).catch(() => {});

                    const freshPhases = buildPhases(user?.plan_id, searchParams?.get('section'), searchParams?.get('mode'));
                    setPHASES(freshPhases);
                    setPhaseIndex(0);
                    setPhaseCount(0);
                    codingRoundCompletedRef.current = false;
                    setPhase('greeting');

                    setTimeout(() => {
                      setStage('interview');
                      setTimeout(() => {
                        fetchNextQuestion('greeting');
                      }, 400);
                    }, 500);
                  }}
                  className="flex-[2] py-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xl shadow-xl shadow-indigo-500/20 transition-all hover:-translate-y-1 active:scale-95 flex items-center justify-center gap-3"
                >
                  Start Final Interview <ArrowRight size={24} />
                </button>
              </div>
            </div>
          </main>
        )
      }

      {/* STAGE: UPLOAD */}
      {
        stage === 'upload' && (
          <main className="pt-24 sm:pt-28 md:pt-32 pb-10 sm:pb-16 flex items-center justify-center px-4 sm:px-6 md:px-8 min-h-screen min-h-[100dvh] relative">
            {/* Back Button */}
            <div className="absolute top-20 left-4 sm:top-24 sm:left-8 z-50">
              <button onClick={() => router.push('/dashboard?sync=1')} className={`flex items-center gap-2 ${theme === 'dark' ? 'text-slate-500 hover:text-white' : 'text-slate-400 hover:text-slate-900'} transition-colors font-bold text-sm bg-transparent border-none cursor-pointer group`}>
                <ChevronRight size={18} className="rotate-180 group-hover:-translate-x-1 transition-transform" /> Back to Dashboard
              </button>
            </div>
            <div className={styles.uploadStageWrapper}>
              {/* Left: Agent Welcome */}
              <div className={`${styles.agentWelcomeSection} hidden lg:flex`}>
                <div className={styles.wavingAgentContainer}>
                  <img src="/waving_agent.png" alt="AI Agent" className={styles.wavingAgent} />
                  <div className={styles.agentSpeechBubble}>
                    Ready to start your journey, {name.split(' ')[0] || 'Champ'}?
                  </div>
                </div>
              </div>

              {/* Right: Upload Form */}
              <div className={`${styles.glassCard} w-full max-w-xl p-6 md:p-12 rounded-[2rem] md:rounded-[2.5rem] border border-[var(--border)] shadow-2xl relative overflow-hidden`}>
                <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-600/5 rounded-full -mr-16 -mt-16 blur-3xl"></div>

                <h2 className="text-2xl sm:text-3xl md:text-4xl font-black mb-4">Interview Setup</h2>
                <p className="text-[var(--text-muted)] mb-8 font-medium italic">&quot;Preparation is the key to success. Let&apos;s get you ready.&quot;</p>

                <div className="space-y-6">
                  <div>
                    <h3 className="text-xl font-bold mb-4">{getTimeGreeting()}, <span className="text-indigo-600">{name || 'Candidate'}</span>!</h3>
                  </div>

                  {/* Name Input Field */}
                  <div>
                    <label className="block text-sm font-bold mb-2 ml-1">Full Name</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full px-4 py-3 rounded-xl border-2 border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] focus:border-indigo-500 outline-none transition-all font-bold"
                    />
                    <p className="mt-2 text-xs text-[var(--text-muted)] font-medium leading-relaxed">
                      Use the same name as your account profile. First name or main name parts are enough — they should partially match your resume PDF.
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-bold mb-2 ml-1">Upload Resume (PDF)</label>
                    <div className="relative group cursor-pointer h-32 border-2 border-dashed border-[var(--border)] rounded-2xl flex flex-center hover:border-indigo-500 transition-colors bg-[var(--background)]">
                      <input type="file" onChange={e => setFile(e.target.files?.[0] || null)} className="absolute inset-0 opacity-0 cursor-pointer" />
                      <div className="w-full h-full flex flex-col items-center justify-center text-[var(--text-muted)] group-hover:text-indigo-600 transition-colors">
                        <img src="/resume_icon.svg" alt="Resume" className="w-14 h-14 mb-2 opacity-90 group-hover:opacity-100 transition-opacity" />
                        <span className="font-bold">{file ? file.name : "Click to select file"}</span>
                      </div>
                    </div>
                  </div>

                  {/* Audio Test Button */}
                  <div className="flex flex-col gap-2 w-full">
                    {feedback && (
                      <div className="text-red-500 text-xs font-bold animate-pulse flex items-center gap-1">
                        <AlertCircle size={14} /> {feedback}
                      </div>
                    )}
                    <div className="flex justify-between items-center w-full">
                      <button
                        onClick={() => {
                          unlockAudio();
                          speak("Checking audio system. If you can hear this, you are ready to proceed with the interview.");
                        }}
                        className="text-xs font-bold text-indigo-500 hover:text-indigo-400 flex items-center gap-2"
                      >
                        <Mic size={14} /> 1. Click to Unlock Audio
                      </button>

                      <button
                        onClick={() => speak("Verification successful. Audio is working perfectly.")}
                        className="text-xs font-bold text-indigo-600 hover:underline flex items-center gap-1"
                      >
                        <Volume2 size={14} /> 2. Test Voice
                      </button>
                    </div>
                  </div>

                  <button
                    onClick={handleBeginInterview}
                    disabled={loading}
                    className="w-full py-5 bg-indigo-600 text-white hover:bg-indigo-700 shadow-xl hover:shadow-indigo-500/30 rounded-2xl font-black text-xl transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {loading ? loadingMessage : "Begin Interview"}
                  </button>
                </div>
              </div>
            </div>
          </main>
        )
      }

      {/* STAGE: INTERVIEW (Professional Video Call Redesign) */}
      {
        stage === 'interview' && (
          <main className="h-[100dvh] min-h-0 bg-[#fafbfc] flex flex-col p-3 sm:p-4 md:p-6 lg:p-10 overflow-hidden relative">

            {/* AUDIO BLOCKED HELPER */}
            {audioBlocked && (
              <div className="absolute top-20 left-1/2 -translate-x-1/2 z-[100] animate-bounce">
                <button
                  onClick={unlockAudio}
                  className="bg-yellow-400 text-black px-6 py-3 rounded-full font-black shadow-2xl border-4 border-black flex items-center gap-2"
                >
                  <Sun size={20} /> AUDIO BLOCKED: CLICK TO UNMUTE
                </button>
              </div>
            )}


            <div className="flex-1 flex flex-col lg:flex-row gap-4 sm:gap-6 lg:gap-8 h-full min-h-0 overflow-y-auto lg:overflow-hidden">

              {/* LEFT: PROFESSIONAL VIDEO STAGE */}
              <div className={`flex-[2.5] flex flex-col relative min-h-[40vh] sm:min-h-[52vh] md:min-h-[58vh] lg:min-h-0 rounded-2xl sm:rounded-3xl lg:rounded-[3rem] overflow-hidden bg-white shadow-2xl border-2 sm:border-4 transition-all duration-500 ${isSpeaking ? 'border-slate-400 shadow-slate-200' : 'border-slate-100'}`}>

                {/* Agent Backdrop */}
                <div className="absolute inset-0 flex items-center justify-center" style={{ background: 'radial-gradient(circle, #1e293b 0%, #0f172a 100%)' }}>
                  <div className="relative w-full h-full overflow-hidden shadow-2xl">
                    <video
                      ref={agentVideoRef}
                      src="/agent.mp4"
                      loop
                      muted
                      autoPlay
                      playsInline
                      className={`h-full w-full object-contain transition-all duration-700 ${isSpeaking ? 'opacity-100' : 'opacity-100'}`}
                      onLoadedData={(e) => (e.target as HTMLVideoElement).play().catch(() => { })}
                    />

                    {/* Wav2Lip Overlay Removed */}

                    {/* Glow ring when speaking */}
                    <div className={`absolute inset-0 transition-all duration-500 pointer-events-none rounded-inherit z-20 ${isSpeaking ? 'shadow-[inset_0_0_60px_rgba(99,102,241,0.15)]' : ''}`} />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/10 to-transparent pointer-events-none" />

                    {/* LIP SYNC BARS — driven by Web Audio API analyser, directly updated via DOM ref */}
                    {true && (
                      <div
                        className="absolute z-20 flex items-end justify-center gap-[4px]"
                        style={{ bottom: '27%', left: '50%', transform: 'translateX(-50%)', height: '24px', width: '72px' }}
                      >
                        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                          <div
                            key={i}
                            ref={(el) => { if (el) lipSyncBarsRef.current[i] = el; }}
                            style={{
                              width: '8px',
                              height: '3px',        // starts flat — RAF loop updates this
                              borderRadius: '3px 3px 0 0',
                              background: isSpeaking
                                ? 'rgba(99,102,241,0.85)'   // indigo when speaking
                                : 'rgba(160,160,160,0.3)',   // grey when silent
                              transition: 'background 0.3s',
                              transformOrigin: 'bottom',
                            }}
                          />
                        ))}
                      </div>
                    )}

                    {/* "SPEAKING" indicator badge */}
                    <div className={`absolute bottom-6 left-1/2 -translate-x-1/2 z-30 transition-all duration-300 ${isSpeaking ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'}`}>
                      <div className="flex items-center gap-2 bg-indigo-600/90 backdrop-blur-md text-white px-5 py-2 rounded-full shadow-xl border border-white/20">
                        <div className="flex gap-[3px] items-end h-4">
                          {[0, 1, 2, 3, 4].map((i) => (
                            <div
                              key={i}
                              ref={(el) => { if (el) lipSyncBarsRef.current[7 + i] = el; }}
                              style={{ width: '3px', height: '3px', background: 'white', borderRadius: '2px', transformOrigin: 'bottom' }}
                            />
                          ))}
                        </div>
                        <span className="text-[10px] font-black uppercase tracking-[0.2em]">Speaking</span>
                      </div>
                    </div>

                  </div>
                </div>

                {/* Top Row UI */}
                <div className="absolute top-4 left-4 right-4 md:top-10 md:left-10 md:right-10 flex justify-between items-start z-30 pointer-events-none">

                  {/* Left: Security & Diagnostics */}
                  <div className="flex-1 flex flex-col gap-3">
                    <div className="flex items-center gap-3 bg-white/5 backdrop-blur-md px-4 py-2 rounded-2xl border border-white/10 w-fit">
                      <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></div>
                      <span className="text-[10px] font-black text-white uppercase tracking-widest">Neural Link: Active</span>
                    </div>
                    <button
                      onClick={() => { (window as any).location.reload(); }}
                      className="flex items-center gap-2 bg-white/5 hover:bg-white/10 backdrop-blur-md px-4 py-2 rounded-2xl border border-white/10 w-fit text-white/60 transition-all active:scale-95 group pointer-events-auto"
                    >
                      <Zap size={14} className="group-hover:text-yellow-400" />
                      <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">System Diagnosis</span>
                    </button>
                  </div>

                  {/* User Camera PiP */}
                  <div className="w-28 sm:w-40 md:w-56 aspect-video bg-white rounded-2xl sm:rounded-3xl border-2 sm:border-4 border-slate-100 shadow-2xl overflow-hidden md:group-hover:scale-105 transition-transform shrink-0 pointer-events-auto relative flex items-center justify-center">
                    <div className="absolute top-3 left-3 z-50">
                      <div className={`flex items-center gap-1.5 px-2.5 py-1 ${proctorStatus.face ? 'bg-green-500/90' : 'bg-red-500/90'} backdrop-blur-md rounded-full border border-white/20`}>
                        <div className={`w-1.5 h-1.5 bg-white rounded-full ${proctorStatus.face ? 'animate-pulse' : 'animate-ping'}`}></div>
                        <span className="text-[8px] font-black text-white uppercase tracking-widest">
                          {proctorStatus.face ? 'Face Detected' : 'Stay in frame'}
                        </span>
                      </div>
                    </div>

                    <div className="absolute bottom-3 right-3 z-40 flex flex-col items-end">
                      {proctorStatus.face ? (
                        proctorStatus.identityMatch === true ? (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-green-500/30">
                            <Shield className="text-green-500 w-3 h-3" />
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-green-500">Profile match</span>
                          </div>
                        ) : proctorStatus.identityMatch === false ? (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-amber-500/40">
                            <Shield className="text-amber-400 w-3 h-3" />
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-amber-200">No profile match</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg border border-white/10">
                            <span className="text-[7px] font-black uppercase tracking-[0.2em] text-slate-400">Camera</span>
                          </div>
                        )
                      ) : null}
                    </div>

                    <video
                      id="main-video"
                      ref={(el) => {
                        (videoRef as any).current = el;
                        syncCameraToElement(el);
                      }}
                      autoPlay muted playsInline
                      className="absolute inset-0 w-full h-full object-cover transform scale-x-[-1] opacity-100"
                    />
                    {(showNoFaceWarn || !proctorStatus.face) && (
                      <div className="absolute inset-0 z-30 bg-red-950/55 flex items-center justify-center pointer-events-none">
                        <div className="text-center px-3">
                          <p className="text-white font-black text-[10px] uppercase tracking-widest">Stay in frame</p>
                          <p className="text-white/90 text-[8px] font-bold mt-1 normal-case leading-snug">
                            {proctorStatus.warning?.replace(/^⚠️\s*/i, '') || 'Keep your face visible in the camera'}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bottom Thinking / Overlay Section */}
                <div className="absolute bottom-12 left-0 right-0 z-40 flex flex-col items-center">
                  {/* Question Display Card (Replaced Thinking Bar) */}
                  <div className="w-full max-w-2xl px-6">
                    {question ? (
                      <div className="bg-white/95 backdrop-blur-xl border border-white/50 pt-5 pb-10 sm:pt-8 sm:pb-12 px-4 sm:px-6 md:px-10 rounded-2xl sm:rounded-[2.5rem] shadow-2xl pointer-events-auto transition-all animate-in slide-in-from-bottom-5 duration-500 flex flex-col items-center text-center">
                        <div className="flex items-center gap-2 mb-3">
                          <div className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse"></div>
                          <span className="text-[10px] font-black text-indigo-600 uppercase tracking-[0.2em]">Current Question</span>
                        </div>
                        <span className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-2 block">
                          Step {phaseIndex + 1} of {PHASES.length}: {formatPhaseLabel(phase)}
                        </span>
                        <p className="text-lg md:text-xl font-bold text-slate-800 leading-snug">
                          {question}
                        </p>
                      </div>
                    ) : (
                      <div className="w-full max-w-xl mx-auto bg-white/90 backdrop-blur-md border border-slate-100 py-10 px-10 rounded-[2.5rem] shadow-2xl flex flex-col items-center justify-center gap-3">
                        <div className="flex gap-2">
                          {[0, 1, 2].map(i => <div key={i} className="w-2 h-2 bg-indigo-500 rounded-full animate-bounce" style={{ animationDelay: `${i * 0.15}s` }}></div>)}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Mic status — auto-listens after agent speaks; tap only if stuck */}
                  <div className="mt-[-30px] relative z-50 pointer-events-auto flex flex-col items-center gap-2">
                    <div
                      className={`text-[9px] font-black uppercase tracking-[0.15em] px-4 py-1.5 rounded-full border shadow-lg ${
                        isSpeaking
                          ? 'bg-indigo-600 text-white border-indigo-400'
                          : isListening
                            ? 'bg-emerald-600 text-white border-emerald-400'
                            : 'bg-slate-700 text-slate-200 border-slate-500'
                      }`}
                    >
                      {isSpeaking ? 'Agent speaking' : isListening ? 'Your turn — speak now' : 'Mic starting…'}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        isManualStopRef.current = false;
                        isIntentListeningRef.current = true;
                        try { recognitionRef.current?.abort(); } catch (e) { }
                        isStartingRef.current = false;
                        recognitionActiveRef.current = false;
                        safeStartRecognition();
                      }}
                      title="Tap only if the mic seems stuck"
                      className={`w-20 h-20 rounded-full flex items-center justify-center transition-all duration-300 shadow-[0_15px_30px_rgba(0,0,0,0.15)] relative ${
                        isSpeaking
                          ? 'bg-indigo-100 text-indigo-600 cursor-default'
                          : isListening
                            ? 'bg-red-500 text-white scale-110'
                            : 'bg-white text-slate-600 hover:text-indigo-600'
                      }`}
                    >
                      {isSpeaking ? <Volume2 size={28} strokeWidth={2.5} /> : <Mic size={28} strokeWidth={2.5} className={isListening && audioLevel > 5 ? 'scale-110' : ''} />}
                      {isListening && !isSpeaking && (
                        <div className="absolute -inset-4 border-2 border-indigo-500/20 rounded-full animate-pulse transition-transform" style={{ scale: `${1 + (audioLevel / 50)}` }}></div>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* RIGHT: PROFESSIONAL SIDE PANEL */}
              <div className="w-full lg:w-[min(100%,32rem)] xl:w-[36rem] flex flex-col gap-3 sm:gap-4 h-auto lg:h-full min-h-0 overflow-y-auto custom-scrollbar pr-0 sm:pr-2 shrink-0 lg:shrink max-w-full">

                {/* Agent Profile Card */}
                <div className="bg-white p-6 rounded-[2.5rem] border border-slate-100 shadow-sm flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-indigo-50 flex items-center justify-center text-indigo-600">
                    <img src="/robot_avatar_new.png" alt="Agent" className="w-full h-full object-cover rounded-2xl" />
                  </div>
                  <div className="flex-1">
                    <h4 className="text-base font-black text-slate-800">Agent Ishan</h4>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <div className="w-1.5 h-1.5 bg-green-500 rounded-full"></div>
                      <span className="text-[10px] font-black text-green-600 uppercase tracking-widest">Active Now</span>
                    </div>
                  </div>
                </div>

                {/* Timer/Round Card */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-white p-6 rounded-[2.5rem] border border-slate-100 shadow-sm text-center">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-2">Time Elapsed</span>
                    <span className="text-2xl font-black text-indigo-600 font-mono tracking-tighter">{formatTime(elapsedTime)}</span>
                  </div>
                  <div className="bg-white p-6 rounded-[2.5rem] border border-slate-100 shadow-sm text-center">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">Local Time</span>
                    <span className="text-2xl font-black text-slate-700 font-mono tracking-tighter">{currentTime}</span>
                  </div>
                </div>
                <div className="bg-white p-6 rounded-[2.5rem] border border-slate-100 shadow-sm text-center">
                  <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-2">Status</span>
                  <div className="inline-block px-3 py-1 bg-indigo-50 text-indigo-600 rounded-full text-[9px] font-black uppercase tracking-widest">Round 1</div>
                </div>

                {/* Current question — always visible in sidebar */}
                {question ? (
                  <div className="bg-indigo-50 p-5 rounded-[2rem] border border-indigo-100 shadow-sm">
                    <p className="text-[9px] font-black text-indigo-500 uppercase tracking-widest mb-2">
                      Current question · Step {phaseIndex + 1} of {PHASES.length}
                    </p>
                    <p className="text-sm font-bold text-slate-800 leading-relaxed">{question}</p>
                  </div>
                ) : null}

                {/* Transcript Card */}
                <div className="bg-white flex flex-col gap-4 flex-1 min-h-[220px] sm:min-h-[280px] lg:min-h-[350px] rounded-2xl sm:rounded-[2.5rem] border border-slate-100 shadow-sm overflow-hidden group">
                  <div className="p-4 sm:p-6 pb-2 flex flex-col gap-2">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest shrink-0">Live Transcript</h3>
                      <div className="flex flex-wrap gap-2 shrink-0">
                        <div className="px-2 py-0.5 bg-red-500 text-white rounded-md text-[8px] font-black uppercase tracking-widest flex items-center gap-1">
                          <span className="w-1 h-1 bg-white rounded-full animate-pulse"></span> recording live
                        </div>
                        <div className="px-2 py-0.5 bg-green-100 text-green-600 rounded-md text-[8px] font-black uppercase tracking-widest flex items-center gap-1">
                          <Sparkles size={8} /> accuracy optimized
                        </div>
                      </div>
                    </div>
                    <p className="text-[8px] font-bold text-slate-400 normal-case tracking-tight leading-snug">
                      Works with laptop mic or wired/USB headphones. Speak normally — your words appear live in the panel below.
                    </p>
                  </div>

                  <div ref={transcriptScrollRef} className="flex-1 overflow-y-auto px-6 pb-6 custom-scrollbar text-left flex flex-col items-stretch gap-4">
                    <div>
                      <p className="text-[9px] font-black text-indigo-600 uppercase tracking-widest mb-2">Your answer</p>
                      {!currentQuestionAnswer.trim() ? (
                        <span className="text-slate-300 font-bold uppercase tracking-widest text-[10px]">
                          {isSpeaking
                            ? 'Agent is asking the question…'
                            : isListening
                              ? audioLevel > LIVE_WHISPER_MIN_AUDIO
                                ? 'Hearing you — transcribing…'
                                : 'Speak now — your answer appears here live'
                              : 'Opening microphone…'}
                        </span>
                      ) : (
                        <p className="text-sm font-semibold text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                          {transcript.trim()}
                          {interimTranscript.trim() ? (
                            <span className="text-indigo-600 italic font-medium">
                              {transcript.trim() ? ' ' : ''}{interimTranscript.trim()}
                            </span>
                          ) : null}
                          {interimTranscript.trim() ? (
                            <span className="text-indigo-400 animate-pulse not-italic"> ▍</span>
                          ) : null}
                        </p>
                      )}
                    </div>
                    <div ref={transcriptEndRef} className="h-0 w-0" />
                  </div>

                  <div className="bg-indigo-50 py-3 mx-4 mb-2 rounded-xl text-center">
                    <span className="text-[9px] font-black text-indigo-600 uppercase tracking-widest flex items-center justify-center gap-2">
                      <div className={`w-1.5 h-1.5 bg-indigo-500 rounded-full transition-all duration-75 ${audioLevel > 2 ? 'scale-[2.5] bg-indigo-400 shadow-[0_0_10px_rgba(99,102,241,0.8)]' : 'animate-pulse'}`}></div>
                      {audioLevel > LIVE_WHISPER_MIN_AUDIO
                        ? 'Capturing your voice (soft speech OK)…'
                        : isListening
                          ? 'Listening — speak at normal or low volume'
                          : 'Mic warming up…'}
                    </span>
                  </div>

                  {/* HIGH-SENSITIVITY VOLUME METER */}
                  <div className="px-5 pb-4">
                    <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden flex gap-0.5">
                      {new Array(30).fill(0).map((_, i) => (
                        <div
                          key={i}
                          className={`h-full flex-1 transition-all duration-100 ${audioLevel > (i * 1.5) ? 'bg-indigo-500' : 'bg-slate-200 opacity-30'}`}
                        />
                      ))}
                    </div>
                    <div className="flex justify-between mt-1 px-1">
                      <span className="text-[7px] font-black text-slate-300 uppercase tracking-tighter">Quiet</span>
                      <span className="text-[7px] font-black text-indigo-400 uppercase tracking-tighter">Voice Peak</span>
                    </div>
                  </div>
                </div>

                {/* AI Evaluation Card */}
                <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Sparkles size={16} className="text-indigo-500" />
                    <span className="text-[10px] font-black text-slate-600 uppercase tracking-widest">AI Evaluation Active</span>
                  </div>
                  <div className="w-2 h-2 bg-indigo-500 rounded-full shadow-[0_0_8px_rgba(99,102,241,0.5)]"></div>
                </div>

                {/* Auto-Submit Alert Card */}
                <div className="bg-blue-50/50 p-6 rounded-[2rem] border border-blue-100 flex flex-col gap-2">
                  <div className="flex items-center gap-3">
                    <div className="flex gap-1">
                      <div className="w-1 h-1 bg-blue-600 rounded-full animate-bounce"></div>
                      <div className="w-1 h-1 bg-blue-600 rounded-full animate-bounce delay-100"></div>
                      <div className="w-1 h-1 bg-blue-600 rounded-full animate-bounce delay-200"></div>
                    </div>
                    <span className="text-[10px] font-black text-blue-700 uppercase tracking-widest">Continue when ready</span>
                  </div>
                  <p className="text-[9px] text-blue-500 font-bold leading-relaxed ml-7">Press Next or Enter when you are done — or skip if you do not know the answer (scored as 0).</p>
                </div>

                {/* Actions Section */}
                <div className="mt-auto flex flex-col gap-3 py-2">
                  <button
                    onClick={handleSubmitAnswer}
                    disabled={loading || isSpeaking || fetchingQuestion || isTranscribing}
                    className="w-full py-5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-2xl font-black text-base transition-all shadow-xl shadow-indigo-600/20 active:scale-95 flex items-center justify-center gap-3 uppercase tracking-widest"
                  >
                    {isTranscribing ? (
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 bg-white rounded-full animate-ping"></div>
                        Transcribing...
                      </div>
                    ) : fetchingQuestion ? (
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 bg-white rounded-full animate-ping"></div>
                        Evaluating...
                      </div>
                    ) : (
                      <>Next <ArrowRight size={20} /></>
                    )}
                  </button>

                  <button
                    onClick={handleEndInterview}
                    className="w-full py-4 text-slate-400 font-bold flex items-center justify-center gap-2 hover:text-slate-600 transition-all text-xs uppercase tracking-widest border border-slate-100 rounded-2xl"
                  >
                    <LogOut size={14} /> End Interview Session
                  </button>
                </div>
              </div>
            </div>

            {/* End Confirmation Modal (Integrated) */}
            {showEndConfirm && (
              <div className="fixed inset-0 z-[102] bg-slate-950/60 backdrop-blur-xl flex items-center justify-center p-6">
                <div className="bg-white p-12 rounded-[3.5rem] max-w-lg w-full text-center shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-300">
                  <div className="w-20 h-20 bg-blue-50 text-blue-600 rounded-3xl flex items-center justify-center mx-auto mb-8">
                    <BarChart size={40} />
                  </div>
                  <h2 className="text-3xl font-black mb-4 text-slate-800 tracking-tight">Generate Final Report?</h2>
                  <p className="text-slate-500 mb-10 font-medium">This will end the interview and analyze your performance. You will receive a detailed PDF with score breakdowns.</p>

                  <div className="flex flex-col gap-4">
                    <button onClick={confirmEndInterview} className="w-full py-5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-[1.5rem] font-black text-xl shadow-xl shadow-indigo-600/20 active:scale-95 transition-all">Generate My Report</button>

                    <button
                      onClick={() => router.push('/dashboard?sync=1')}
                      className="w-full py-4 bg-slate-100 text-slate-600 rounded-[1.5rem] font-bold text-sm hover:bg-slate-200 transition-all"
                    >
                      Exit Without Report
                    </button>

                    <button onClick={() => setShowEndConfirm(false)} className="w-full py-3 text-slate-400 font-bold underline text-xs uppercase tracking-widest hover:text-slate-600">No, Continue Interview</button>
                  </div>
                </div>
              </div>
            )}
          </main>
        )
      }

      {/* STAGE: RESULTS */}
      {
        stage === 'results' && (
          <main className="min-h-screen p-4 md:p-8 bg-[var(--background)]">
            <div className="w-full max-w-3xl mx-auto">
              <div className="text-center mb-8">
                <div className="w-16 h-16 bg-green-500/10 text-green-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <CheckCircle size={32} />
                </div>
                <h1 className="text-3xl md:text-4xl font-black mb-2">Interview completed</h1>
                <p className="text-[var(--text-muted)] font-medium max-w-lg mx-auto">
                  Your structured performance report is below. Download the PDF for full transcripts and proctoring evidence.
                </p>
              </div>

              {reportData ? (
                <InterviewReportSummary data={reportData} variant="success" />
              ) : (
                <div className="text-center py-12 text-slate-500">
                  <Loader className="animate-spin mx-auto mb-3" size={28} />
                  Finalizing your report…
                </div>
              )}

              <div className="flex flex-col gap-3 mt-8 max-w-md mx-auto">
                <button
                  type="button"
                  onClick={() => void handleDownloadReport(true)}
                  disabled={isDownloadingReport}
                  className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-black text-lg hover:bg-indigo-700 transition-all shadow-xl flex items-center justify-center gap-3 disabled:opacity-70"
                >
                  {isDownloadingReport ? <Loader size={22} className="animate-spin" /> : <Download size={22} />}
                  Download full PDF report
                </button>
                <button
                  onClick={() => router.push('/dashboard?sync=1')}
                  className="w-full py-3 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-2xl font-bold hover:bg-slate-200 transition-all flex items-center justify-center gap-2"
                >
                  <ArrowLeft size={18} /> Exit to dashboard
                </button>
              </div>
            </div>
          </main>
        )
      }

      {/* STAGE: REPORT (TERMINATED) */}
      {
        stage === 'report' && (
          <main className="min-h-screen p-4 md:p-8 bg-[var(--background)]">
            <div className="w-full max-w-3xl mx-auto">
              <div className="text-center mb-8">
                <div className="w-16 h-16 bg-red-500/10 text-red-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <Shield size={32} />
                </div>
                <h1 className="text-3xl md:text-4xl font-black mb-2 text-red-600">Session terminated</h1>
                <p className="text-[var(--text-muted)] font-medium max-w-lg mx-auto leading-relaxed">
                  Security proctoring logged violations during your session. Review the incident summary below and download the PDF for full evidence.
                </p>
              </div>

              {reportData ? (
                <InterviewReportSummary data={reportData} variant="terminated" />
              ) : (
                <div className="text-center py-12 text-slate-500">
                  <Loader className="animate-spin mx-auto mb-3" size={28} />
                  Building incident report…
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 mt-8 max-w-md mx-auto">
                <button
                  type="button"
                  onClick={() => void handleDownloadReport(true)}
                  disabled={isDownloadingReport}
                  className="flex-1 py-4 bg-indigo-600 text-white rounded-2xl font-black hover:bg-indigo-700 transition-all shadow-xl flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {isDownloadingReport ? <Loader size={20} className="animate-spin" /> : <Download size={20} />}
                  Download incident PDF
                </button>
                <button
                  onClick={() => router.push('/dashboard?sync=1')}
                  className="flex-1 py-4 bg-slate-100 dark:bg-slate-800 text-slate-600 rounded-2xl font-bold hover:bg-slate-200 transition-all flex items-center justify-center gap-2"
                >
                  <ArrowLeft size={18} /> Exit
                </button>
              </div>
            </div>
          </main>
        )
      }

      {/* GLOBAL SECURITY OVERLAYS */}
      {
        showFullscreenWarn && !['results', 'report'].includes(stage) && (
          <div className="fixed inset-0 z-[300] bg-white/90 backdrop-blur-xl flex items-center justify-center p-8">
            <div className="bg-white dark:bg-gray-900 p-8 rounded-[3rem] max-w-lg text-center shadow-[0_0_50px_rgba(239,68,68,0.3)] border border-red-500/50 animate-in zoom-in duration-300">
              <div className="w-20 h-20 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto mb-6">
                <AlertCircle size={40} />
              </div>
              <h2 className="text-3xl font-black mb-2 text-red-600 tracking-tight">Return to Fullscreen</h2>
              <p className="text-slate-600 dark:text-slate-300 mb-8 font-medium">Exiting fullscreen is logged. Re-enter fullscreen to continue your interview.</p>

              <button
                onClick={() => {
                  enterFullScreen();
                  setShowFullscreenWarn(false);
                  showFullscreenWarnRef.current = false;
                }}
                className="w-full py-5 bg-red-600 text-white rounded-2xl font-black text-lg hover:bg-red-700 transition-all shadow-xl shadow-red-500/30 active:scale-95"
              >
                Enter Fullscreen Now
              </button>
              <p className="mt-5 text-[10px] text-red-500 font-black uppercase tracking-widest bg-red-50 inline-block px-3 py-1 rounded-full border border-red-100">
                Warning {Math.min(fullscreenWarnCountRef.current, FULLSCREEN_EXITS_BEFORE_TERMINATE - 1)} of {FULLSCREEN_EXITS_BEFORE_TERMINATE - 1}
                {fullscreenWarnCountRef.current < FULLSCREEN_EXITS_BEFORE_TERMINATE - 1 && (
                  <> · {FULLSCREEN_EXITS_BEFORE_TERMINATE - fullscreenWarnCountRef.current - 1} exit(s) remaining before termination</>
                )}
              </p>
            </div>
          </div>
        )
      }

      {
        showTabSwitchWarn && !['results', 'report'].includes(stage) && (
          <div className="fixed inset-0 z-[301] bg-white/90 backdrop-blur-xl flex items-center justify-center p-8">
            <div className="bg-white dark:bg-gray-900 p-8 rounded-[3rem] max-w-lg text-center shadow-[0_0_50px_rgba(245,158,11,0.3)] border border-orange-500/50 animate-in zoom-in duration-300">
              <div className="w-20 h-20 bg-orange-100 text-orange-600 rounded-full flex items-center justify-center mx-auto mb-6">
                <Monitor size={40} />
              </div>
              <h2 className="text-3xl font-black mb-2 text-orange-600 tracking-tight">Security Alert</h2>
              <p className="text-slate-600 dark:text-slate-300 mb-8 font-medium">Tab switching is strictly monitored. Please remain focused on this window to avoid immediate termination.</p>

              <button
                onClick={() => {
                  setShowTabSwitchWarn(false);
                  showTabSwitchWarnRef.current = false;
                  // Auto-resume logic
                  if (!showFullscreenWarnRef.current) {
                    if (stage === 'interview') {
                      speak("Returning to the interview. " + questionRef.current);
                    } else if (stage === 'code') {
                      speak("Returning to the coding challenge.");
                    }
                  }
                }}
                className="w-full py-5 bg-orange-600 text-white rounded-2xl font-black text-lg hover:bg-orange-700 transition-all shadow-xl shadow-orange-500/30 active:scale-95"
              >
                I Understand
              </button>
              <p className="mt-5 text-[10px] text-orange-500 font-black uppercase tracking-widest bg-orange-50 inline-block px-3 py-1 rounded-full border border-orange-100">
                {Math.max(0, MAX_TAB_SWITCHES_ALLOWED - tabSwitchCountRef.current)} tab switch(es) remaining before auto-termination
              </p>
            </div>
          </div>
        )
      }

    </div >
  );
}
