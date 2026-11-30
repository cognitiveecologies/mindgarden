import { useHealth } from '../lib/hooks.ts';
import { DICTATION_LANGUAGE, joinSpeech } from '../lib/dictation.ts';
import { dictationSupported, useDictation } from '../lib/useDictation.ts';

/**
 * Press to dictate into whatever text box sits beside it . Speech streams browser → Deepgram; a settled
 * segment is appended to `value` via `onChange`, and the tentative words show
 * beside the button until they settle. The writer reads what landed, then sends.
 *
 * Renders nothing when DEEPGRAM_API_KEY isn't set, or the page has no
 * microphone (plain http on the phone's LAN address, say).
 */
export function MicButton({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const { data: health } = useHealth();
  const dictation = useDictation({
    language: DICTATION_LANGUAGE,
    onFinal: (text) => onChange(joinSpeech(value, text)),
  });

  if (!health?.dictationConfigured || !dictationSupported()) return null;

  const busy = dictation.status === 'connecting' || dictation.status === 'stopping';
  return (
    <span className="mic">
      <button
        type="button"
        className={`ghost mic-button${dictation.listening ? ' live' : ''}`}
        onClick={dictation.toggle}
        disabled={busy}
        title={dictation.listening ? 'Stop dictating' : 'Dictate'}
        aria-label={dictation.listening ? 'Stop dictating' : 'Dictate'}
      >
        {dictation.listening ? '■ Stop' : busy ? '…' : '🎙'}
      </button>
      {dictation.interim && <span className="muted mic-interim">{dictation.interim}</span>}
      {dictation.error && <span className="mic-error">{dictation.error}</span>}
    </span>
  );
}
