'use client';

import { useState } from 'react';
import { BASE_PATH } from '@/lib/paths';

interface Decision {
  notify: boolean;
  message: string;
  reason: string;
}

export function AiTestForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);

    setPending(true);
    setError(null);
    setDecision(null);

    try {
      const response = await fetch(`${BASE_PATH}/api/ai-test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sender: String(form.get('sender') ?? ''),
          subject: String(form.get('subject') ?? ''),
          body: String(form.get('body') ?? ''),
        }),
      });
      const payload = (await response.json()) as {
        decision?: Decision;
        error?: string;
        detail?: string;
      };

      if (!response.ok || !payload.decision) {
        setError(payload.detail ?? payload.error ?? 'AI test failed');
        return;
      }
      setDecision(payload.decision);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'AI test failed');
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="form" onSubmit={onSubmit}>
      <div className="row">
        <div className="field">
          <label htmlFor="test-sender">From</label>
          <input
            id="test-sender"
            name="sender"
            defaultValue="Alice <alice@example.com>"
          />
        </div>
        <div className="field">
          <label htmlFor="test-subject">Subject</label>
          <input
            id="test-subject"
            name="subject"
            defaultValue="Invoice for last month"
          />
        </div>
      </div>

      <div className="field">
        <label htmlFor="test-body">Body</label>
        <textarea
          id="test-body"
          name="body"
          defaultValue="Hi, your invoice is attached. Payment is due Friday."
          required
        />
      </div>

      <div className="actions">
        <button className="button" type="submit" disabled={pending}>
          {pending ? 'Running…' : 'Run prompt'}
        </button>
        <span className="muted small">
          Uses the saved prompt and posts nothing to Discord.
        </span>
      </div>

      {error ? <div className="banner error">{error}</div> : null}

      {decision ? (
        <div className="banner">
          <dl className="meta">
            <dt>notify</dt>
            <dd>{String(decision.notify)}</dd>
            <dt>reason</dt>
            <dd>{decision.reason || '—'}</dd>
            <dt>message</dt>
            <dd>
              {decision.message ? (
                <pre className="body">{decision.message}</pre>
              ) : (
                '—'
              )}
            </dd>
          </dl>
        </div>
      ) : null}
    </form>
  );
}
