import { applyBoldMaleVoice } from "@/lib/maleVoice";

/** Single active voice — stops TTS + browser speech overlap across all pages. */

let globalToken = 0;

type TrackedClip = { audio: HTMLAudioElement; objectUrl?: string };
const trackedClips: TrackedClip[] = [];

function stopTrackedClips() {
  for (const { audio, objectUrl } of trackedClips) {
    try {
      audio.onended = null;
      audio.onerror = null;
      audio.onplay = null;
      audio.oncanplaythrough = null;
      audio.pause();
      audio.src = "";
    } catch {
      /* ignore */
    }
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        /* ignore */
      }
    }
  }
  trackedClips.length = 0;
}

/** Invalidate in-flight TTS and stop every tracked audio element (all routes). */
export function stopAllSpeech() {
  globalToken += 1;
  stopTrackedClips();
  if (typeof window !== "undefined") {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

/** Start a new utterance; returns a token to compare with isCurrentSpeech(). */
export function beginSpeech(): number {
  stopAllSpeech();
  return globalToken;
}

export function isCurrentSpeech(token: number): boolean {
  return token === globalToken;
}

export function trackSpeechAudio(audio: HTMLAudioElement, objectUrl?: string) {
  trackedClips.push({ audio, objectUrl });
}

export function speakOnce(
  text: string,
  onSpeakingChange?: (speaking: boolean) => void
): void {
  if (typeof window === "undefined" || !text?.trim()) return;

  const myToken = beginSpeech();
  onSpeakingChange?.(true);

  const finish = () => {
    if (isCurrentSpeech(myToken)) onSpeakingChange?.(false);
  };

  const browserFallback = () => {
    try {
      const utt = new SpeechSynthesisUtterance(text);
      applyBoldMaleVoice(utt);
      utt.onend = finish;
      utt.onerror = finish;
      window.speechSynthesis.speak(utt);
    } catch {
      finish();
    }
  };

  void (async () => {
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok || !isCurrentSpeech(myToken)) throw new Error("tts failed");
      const blob = await response.blob();
      if (!blob.size || !isCurrentSpeech(myToken)) throw new Error("empty audio");
      const audioUrl = URL.createObjectURL(blob);
      const audio = new Audio(audioUrl);
      trackSpeechAudio(audio, audioUrl);
      audio.onended = () => {
        finish();
      };
      audio.onerror = () => {
        if (isCurrentSpeech(myToken)) browserFallback();
        else finish();
      };
      await audio.play();
    } catch {
      if (isCurrentSpeech(myToken)) browserFallback();
      else finish();
    }
  })();
}
