import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DiscordTestButton } from '../components/DiscordTestButton';
import { Banner, PageHead } from '../components/ui';
import { apiResult } from '../lib/api';
import type { DiscordStatus } from '../lib/types';

export function DiscordPage() {
  const [status, setStatus] = useState<DiscordStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    apiResult<DiscordStatus>('/discord/status').then((result) => {
      if (cancelled) return;
      if ('data' in result) {
        setStatus(result.data);
        setError(null);
      } else {
        setError(result.error.message);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <PageHead
        title="Discord"
        description="Bot identity and the channel that receives notifications."
        actions={
          <Link className="button secondary" to="/prompt">
            Change channel
          </Link>
        }
      />

      {status ? (
        <div className="section">
          <div className="section-head">
            <h2>Connection</h2>
            {status.ok ? (
              <span className="badge delivered">connected</span>
            ) : (
              <span className="badge failed">unavailable</span>
            )}
          </div>

          {status.ok ? (
            <dl className="meta">
              <dt>Bot</dt>
              <dd>
                {status.bot?.username ?? 'unknown'}{' '}
                <span className="muted">({status.bot?.id})</span>
              </dd>
              <dt>Channel</dt>
              <dd>
                #{status.channel?.name ?? 'unknown'}{' '}
                <span className="muted">({status.channelId})</span>
              </dd>
            </dl>
          ) : (
            <p className="error-text">{status.detail ?? 'Discord check failed'}</p>
          )}
        </div>
      ) : (
        <Banner kind="error">{error ?? 'Loading Discord status…'}</Banner>
      )}

      <div className="section">
        <div className="section-head">
          <h2>Test message</h2>
          <p>Verifies the bot token and channel permissions</p>
        </div>
        <DiscordTestButton />
      </div>

      <p className="muted small">
        The bot only needs View Channel and Send Messages. It never uses the
        Discord gateway or privileged intents, and every post disables mentions.
      </p>
    </>
  );
}
