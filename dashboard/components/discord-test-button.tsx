'use client';

import { useState } from 'react';
import { BASE_PATH } from '@/lib/paths';

export function DiscordTestButton() {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<
    { ok: true; messageId: string } | { ok: false; detail: string } | null
  >(null);

  async function onClick() {
    setPending(true);
    setResult(null);
    try {
      const response = await fetch(`${BASE_PATH}/api/discord-test`, {
        method: 'POST',
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        messageId?: string;
        detail?: string;
        error?: string;
      };

      if (response.ok && payload.ok) {
        setResult({ ok: true, messageId: payload.messageId ?? '' });
      } else {
        setResult({
          ok: false,
          detail:
            payload.detail ?? payload.error ?? `Request failed (${response.status})`,
        });
      }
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
        <button className="button" onClick={onClick} disabled={pending}>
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
