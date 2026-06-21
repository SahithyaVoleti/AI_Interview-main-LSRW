/** Bold, deep male voice for browser speech fallback when backend TTS is unavailable. */
export function applyBoldMaleVoice(utt: SpeechSynthesisUtterance): void {
  if (typeof window === "undefined") return;
  try {
    const voices = window.speechSynthesis.getVoices();
    const maleVoice = voices.find((v) => {
      const n = v.name.toLowerCase();
      return (
        n.includes("david") ||
        n.includes("james") ||
        n.includes("guy") ||
        n.includes("microsoft david") ||
        n.includes("google uk english male") ||
        (n.includes("male") && !n.includes("female"))
      );
    });
    if (maleVoice) utt.voice = maleVoice;
    utt.rate = 1.05;
    utt.pitch = 0.82;
  } catch {
    /* ignore */
  }
}

/** Faster, natural pace for live interview questions (instant browser TTS). */
export function applyInterviewMaleVoice(utt: SpeechSynthesisUtterance): void {
  applyBoldMaleVoice(utt);
  utt.rate = 1.14;
  utt.pitch = 0.88;
}
