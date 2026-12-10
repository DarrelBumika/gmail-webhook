import { useCallback, useEffect, useState } from 'react';
import { AiTestForm } from '../components/AiTestForm';
import { Banner, PageHead } from '../components/ui';
import { api, apiResult } from '../lib/api';
import type { SettingsResponse } from '../lib/types';

const placeholders = [
  '{mailbox}',
  '{sender}',
  '{subject}',
  '{receivedAt}',
  '{body}',
];

export function PromptPage() {
  const [settings, setSettings] = useState<SettingsResponse['settings'] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const result = await apiResult<SettingsResponse>('/settings');
    if ('data' in result) {
      setSettings(result.data.settings);
      setError(null);
    } else {
      setError(result.error.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const model = String(form.get('model') ?? '').trim();
    const channel = String(form.get('discordChannelId') ?? '').trim();

    setSaving(true);
    setFlash(null);
    try {
      const response = await api<SettingsResponse>('/settings', {
        method: 'PUT',
        body: JSON.stringify({
          systemPrompt: String(form.get('systemPrompt') ?? ''),
          userPromptTemplate: String(form.get('userPromptTemplate') ?? ''),
          model: model || null,
          temperature: Number(form.get('temperature') ?? 0.2),
          discordChannelId: channel || null,
          enabled: form.get('enabled') === 'on',
        }),
      });
      setSettings(response.settings);
      setFlash('Settings saved.');
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <>
        <PageHead title="Prompt" />
        {error ? <Banner kind="error">{error}</Banner> : <Banner kind="ok">Loading…</Banner>}
      </>
    );
  }

  return (
    <>
      <PageHead
        title="Prompt"
        description="The system prompt and message template used for every new email."
        actions={<span className="muted small">Prompt v{settings.version}</span>}
      />

      {flash ? <Banner kind="ok">{flash}</Banner> : null}
      {error ? <Banner kind="error">{error}</Banner> : null}

      <div className="section">
        <form className="form" onSubmit={save}>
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
            <button className="button" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save settings'}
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
