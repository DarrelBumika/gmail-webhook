import { apiResult } from '@/lib/api';
import { BASE_PATH } from '@/lib/paths';
import type { DiscordStatus } from '@/lib/types';
import { Banner, PageHead } from '@/components/ui';
import { DiscordTestButton } from '@/components/discord-test-button';

export default async function DiscordPage() {
  const result = await apiResult<DiscordStatus>('/discord/status');
  const status = 'data' in result ? result.data : null;

  return (
    <>
      <PageHead
        title="Discord"
        description="Bot identity and the channel that receives notifications."
        actions={
          <a className="button secondary" href={`${BASE_PATH}/prompt`}>
            Change channel
          </a>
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
        <Banner kind="error">
          {'error' in result ? result.error : 'Could not load Discord status.'}
        </Banner>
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
