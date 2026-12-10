import { apiResult } from '@/lib/api';
import { BASE_PATH } from '@/lib/paths';
import type { SettingsResponse } from '@/lib/types';
import { Banner, PageHead } from '@/components/ui';
import { AiTestForm } from '@/components/ai-test-form';

const placeholders = [
  '{mailbox}',
  '{sender}',
  '{subject}',
  '{receivedAt}',
  '{body}',
];

export default async function PromptPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const flash = await searchParams;
  const result = await apiResult<SettingsResponse>('/settings');

  if ('error' in result) {
    return (
      <>
        <PageHead title="Prompt" />
        <Banner kind="error">{result.error}</Banner>
      </>
    );
  }

  const settings = result.data.settings;

  return (
    <>
      <PageHead
        title="Prompt"
        description="The system prompt and message template used for every new email."
        actions={<span className="muted small">Prompt v{settings.version}</span>}
      />

      {flash.saved ? <Banner kind="ok">Settings saved.</Banner> : null}
      {flash.error ? <Banner kind="error">{flash.error}</Banner> : null}

      <div className="section">
        <form
          className="form"
          action={`${BASE_PATH}/api/settings`}
          method="post"
        >
          <div className="check">
            <input
              id="enabled"
              name="enabled"
              type="checkbox"
              defaultChecked={settings.enabled}
            />
            <label htmlFor="enabled">
              Pipeline enabled (uncheck to pause delivery; sync keeps storing
              mail)
            </label>
          </div>

          <div className="field">
            <label htmlFor="systemPrompt">System prompt</label>
            <textarea
              id="systemPrompt"
              name="systemPrompt"
              defaultValue={settings.systemPrompt}
              className="body"
              style={{ minHeight: 220 }}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="userPromptTemplate">User template</label>
            <textarea
              id="userPromptTemplate"
              name="userPromptTemplate"
              defaultValue={settings.userPromptTemplate}
              className="body"
              style={{ minHeight: 170 }}
              required
            />
            <span className="muted small">
              Placeholders: {placeholders.join(' ')}. Unknown placeholders are
              left as written.
            </span>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="model">Model</label>
              <input
                id="model"
                name="model"
                defaultValue={settings.model}
                placeholder="Falls back to AI_MODEL"
              />
            </div>
            <div className="field">
              <label htmlFor="temperature">Temperature</label>
              <input
                id="temperature"
                name="temperature"
                type="number"
                min={0}
                max={2}
                step={0.1}
                defaultValue={settings.temperature}
              />
            </div>
            <div className="field">
              <label htmlFor="discordChannelId">Discord channel ID</label>
              <input
                id="discordChannelId"
                name="discordChannelId"
                defaultValue={settings.discordChannelId}
                placeholder="Falls back to DISCORD_CHANNEL_ID"
                inputMode="numeric"
              />
            </div>
          </div>

          <div className="actions">
            <button className="button" type="submit">
              Save settings
            </button>
          </div>
        </form>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Test the prompt</h2>
          <p>Runs the saved settings against a sample email</p>
        </div>
        <AiTestForm />
      </div>
    </>
  );
}
