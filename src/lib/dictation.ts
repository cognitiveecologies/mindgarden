/**
 * The pure half of dictation: the socket URL, and
 * how Deepgram's stream of partial results becomes text. The browser half —
 * microphone, socket, recorder — is `useDictation.ts`.
 */

/** This app is dictated in English — a thesis, not a language lesson. */
export const DICTATION_LANGUAGE = 'en';

export function listenUrl(language: string): string {
  const params = new URLSearchParams({
    model: 'nova-3',
    language,
    interim_results: 'true',
    smart_format: 'true',
    // Deepgram's recommendation for `multi`; we go by `is_final`, not `speech_final`.
    endpointing: '100',
  });
  return `wss://api.deepgram.com/v1/listen?${params}`;
}

/**
 * Fold one Deepgram message into the current interim guess.
 *
 * `interim` is the live, still-changing text — replaced by each partial result,
 * never appended. `committed` is a segment that just became final, so the
 * caller appends it to the draft exactly once. Anything that is not a
 * `Results` message (metadata, keep-alives) leaves everything as it was.
 */
export function applyMessage(
  interim: string,
  raw: unknown,
): { interim: string; committed: string | null } {
  let message: unknown = raw;
  if (typeof raw === 'string') {
    try { message = JSON.parse(raw); } catch { return { interim, committed: null }; }
  }

  const m = message as {
    type?: string;
    is_final?: boolean;
    channel?: { alternatives?: { transcript?: string }[] };
  } | null;
  if (!m || m.type !== 'Results') return { interim, committed: null };

  const text = (m.channel?.alternatives?.[0]?.transcript ?? '').trim();

  if (m.is_final) {
    // An empty final is silence being confirmed; it still ends the interim.
    return { interim: '', committed: text || null };
  }
  return { interim: text, committed: null };
}

/** Glue two stretches of speech together with exactly one space. */
export function joinSpeech(base: string, addition: string): string {
  const add = addition.trim();
  if (!add) return base;
  if (!base.trim()) return add;
  return /\s$/.test(base) ? base + add : `${base} ${add}`;
}
