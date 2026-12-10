import { useState } from 'react';
import { api } from '../lib/api';

export function DiscordTestButton() {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<
    { ok: true; messageId: string } | { ok: false; detail: string } | null
  >(null);

  async function send() {
    setPending(true);
    setResult(null);
    try {
      const payload = await api<{ messageId?: string }>('/discord/test', {
        method: 'POST',
      });
      setResult({ ok: true, messageId: payload.messageId ?? '' });
    } catch (error) {
      setResult({
        ok: false,
        detail: error instanceof Error ? error.message : 'Test failed',
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="form">
      <div className="actions">
        <button className="button" onClick={send} disabled={pending}>
          {pending ? 'Sending…' : 'Send test message'}
        </button>
        <span className="muted small">
          Posts one message to the configured channel.
        </span>
      </div>
      {result ? (
        <div className={result.ok ? 'banner ok' : 'banner error'}>
          {result.ok
            ? `Sent. Discord message ${result.messageId}.`
            : result.detail}
        </div>
      ) : null}
    </div>
  );
}
