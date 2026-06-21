/** Local-time greeting for dashboards and welcome UI. */
export function getTimeGreeting(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good night';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** First name for a natural spoken greeting (avoid "Sahithya Test" in dialogue). */
export function greetingDisplayName(fullName?: string): string {
  const raw = (fullName || '').trim();
  if (!raw) return 'there';
  const first = raw.split(/\s+/)[0];
  return first || 'there';
}

/**
 * Step-1 greeting: one clean line using the user's local clock.
 * Strips duplicate "morning/evening" fragments from LLM/server text.
 */
export function formatInterviewGreetingQuestion(
  rawQuestion: string,
  candidateName?: string,
  date: Date = new Date()
): string {
  const greet = getTimeGreeting(date);
  const displayName = greetingDisplayName(candidateName);
  const fullName = (candidateName || '').trim();

  let body = (rawQuestion || '').trim();
  body = body.replace(/^⚠️\s*/i, '');

  // Remove any existing good morning / afternoon / evening blocks (whole or partial)
  body = body.replace(
    /\b(?:good\s+)?(?:morning|afternoon|evening|night)\b[,.]?\s*/gi,
    ''
  );
  if (fullName) {
    body = body.replace(new RegExp(`^${escapeRegExp(fullName)}[,.]?\\s*`, 'i'), '');
  }
  body = body.replace(new RegExp(`^${escapeRegExp(displayName)}[,.]?\\s*`, 'i'), '');
  body = body.replace(/^welcome to your interview[.!,]?\s*/i, '');
  body = body.replace(/^i have reviewed your resume[.!,]?\s*/i, '');
  body = body.replace(/^whenever you are ready[,.\s]*/i, '');
  body = body.replace(/\s+/g, ' ').trim();

  let ask = 'Are you ready to begin?';
  const readyMatch = body.match(
    /(are you ready[^?.!]*|ready to begin[^?.!]*|shall we begin[^?.!]*|can we begin[^?.!]*|let'?s begin[^?.!]*)\??/i
  );
  if (readyMatch) {
    ask = readyMatch[0].trim();
    if (!ask.endsWith('?')) ask += '?';
    ask = ask.charAt(0).toUpperCase() + ask.slice(1);
  } else if (body.length > 8) {
    ask = body.endsWith('?') ? body : `${body}?`;
  }

  return `${greet}, ${displayName}. ${ask}`;
}

/** Strip time-of-day greetings from follow-up questions (greeting is step 1 only). */
export function stripTimeGreetingFromQuestion(text: string, candidateName?: string): string {
  let body = (text || '').trim();
  if (!body) return body;

  body = body.replace(
    /\b(?:good\s+)?(?:morning|afternoon|evening|night)\b[,.]?\s*/gi,
    ''
  );
  const fullName = (candidateName || '').trim();
  const displayName = greetingDisplayName(candidateName);
  if (fullName) {
    body = body.replace(new RegExp(`^${escapeRegExp(fullName)}[,.]?\\s*`, 'i'), '');
  }
  body = body.replace(new RegExp(`^${escapeRegExp(displayName)}[,.]?\\s*`, 'i'), '');
  return body.replace(/\s+/g, ' ').trim();
}

/** @deprecated Use formatInterviewGreetingQuestion for step-1 greeting. */
export function ensureInterviewTimeGreeting(text: string, candidateName?: string): string {
  return formatInterviewGreetingQuestion(text, candidateName);
}
