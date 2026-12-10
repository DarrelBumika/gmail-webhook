import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiResult } from '../lib/api';
import type { ConfigView } from '../lib/types';

interface ChecklistItem {
  label: string;
  hint: string;
  ok: boolean;
  tab: 'google' | 'ai' | 'discord' | 'general';
}

export function SetupChecklist() {
  const [config, setConfig] = useState<ConfigView | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiResult<{ config: ConfigView }>('/dashboard/api/config').then(
      (result) => {
        if (cancelled) return;
        if ('data' in result) setConfig(result.data.config);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!config) return null;

  const items: ChecklistItem[] = [
    {
      label: 'Google OAuth',
      hint: 'client ID and client secret',
      ok: config.sections.google.configured,
      tab: 'google',
    },
    {
      label: 'Pub/Sub',
      hint: 'topic, audience and push service account',
      ok: config.sections.pubsub.configured,
      tab: 'google',
    },
    {
      label: 'AI provider',
      hint: 'base URL, API key and default model',
      ok: config.sections.ai.configured,
      tab: 'ai',
    },
    {
      label: 'Discord',
      hint: 'bot token and default channel',
      ok: config.sections.discord.configured,
      tab: 'discord',
    },
  ];

  const missing = items.filter((item) => !item.ok);

  return (
    <div className="section">
      <div className="section-head">
        <h2>Setup checklist</h2>
        <p>
          {missing.length === 0
            ? 'Everything is configured.'
            : `${missing.length} area${missing.length === 1 ? '' : 's'} need attention`}
        </p>
      </div>
      <ul className="setup-list">
        {items.map((item) => (
          <li key={item.label}>
            <span className={item.ok ? 'pill' : 'pill warn'}>
              {item.ok ? 'ok' : 'missing'}
            </span>
            <span>
              {item.label} — {item.hint}
            </span>
            {item.ok ? null : (
              <Link className="button secondary small" to={`/settings?tab=${item.tab}`}>
                Configure
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}