import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Banner, PageHead } from '../components/ui';
import { api, apiResult } from '../lib/api';
import type {
  ConfigResponse,
  ConfigTestResult,
  ConfigView,
} from '../lib/types';

type Tab = 'google' | 'ai' | 'discord' | 'general';

interface Drafts {
  googleClientId: string;
  googleClientSecret: string;
  clearGoogleClientSecret: boolean;
  pubsubTopic: string;
  pubsubAudience: string;
  pubsubServiceAccount: string;
  aiBaseUrl: string;
  aiApiKey: string;
  clearAiApiKey: boolean;
  aiModel: string;
  aiTimeoutMs: string;
  aiDailyCap: string;
  discordBotToken: string;
  clearDiscordBotToken: boolean;
  discordChannelId: string;
  discordTimeoutMs: string;
  discordMaxChunks: string;
  publicBaseUrl: string;
  messageBodyMaxChars: string;
}

const emptyDrafts = (): Drafts => ({
  googleClientId: '',
  googleClientSecret: '',
  clearGoogleClientSecret: false,
  pubsubTopic: '',
  pubsubAudience: '',
  pubsubServiceAccount: '',
  aiBaseUrl: '',
  aiApiKey: '',
  clearAiApiKey: false,
  aiModel: '',
  aiTimeoutMs: '',
  aiDailyCap: '',
  discordBotToken: '',
  clearDiscordBotToken: false,
  discordChannelId: '',
  discordTimeoutMs: '',
  discordMaxChunks: '',
  publicBaseUrl: '',
  messageBodyMaxChars: '',
});

function draftsFromConfig(config: ConfigView): Drafts {
  return {
    googleClientId: config.sections.google.clientId.value ?? '',
    googleClientSecret: '',
    clearGoogleClientSecret: false,
    pubsubTopic: config.sections.pubsub.topic.value ?? '',
    pubsubAudience: config.sections.pubsub.audience.value ?? '',
    pubsubServiceAccount: config.sections.pubsub.serviceAccount.value ?? '',
    aiBaseUrl: config.sections.ai.baseUrl.value ?? '',
    aiApiKey: '',
    clearAiApiKey: false,
    aiModel: config.sections.ai.model.value ?? '',
    aiTimeoutMs: String(config.sections.ai.timeoutMs.value),
    aiDailyCap: String(config.sections.ai.dailyCap.value),
    discordBotToken: '',
    clearDiscordBotToken: false,
    discordChannelId: config.sections.discord.channelId.value ?? '',
    discordTimeoutMs: String(config.sections.discord.timeoutMs.value),
    discordMaxChunks: String(config.sections.discord.maxChunks.value),
    publicBaseUrl: config.sections.general.publicBaseUrl.value ?? '',
    messageBodyMaxChars: String(
      config.sections.general.messageBodyMaxChars.value,
    ),
  };
}

function sourceLabel(source: string): string {
  if (source === 'database') return 'saved in dashboard';
  if (source === 'environment') return 'from environment';
  if (source === 'derived') return 'derived';
  return 'default';
}

function SecretField({
  label,
  secret,
  draft,
  clear,
  onDraft,
  onClear,
}: {
  label: string;
  secret: { configured: boolean; last4: string | null; source: string };
  draft: string;
  clear: boolean;
  onDraft: (value: string) => void;
  onClear: (value: boolean) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={label}>{label}</label>
      <div className="secret-row">
        <input
          id={label}
          type="password"
          value={draft}
          placeholder={
            secret.configured
              ? `configured, ending in ••••${secret.last4 ?? '????'}`
              : 'not set'
          }
          onChange={(event) => onDraft(event.target.value)}
        />
        <label className="check inline">
          <input
            type="checkbox"
            checked={clear}
            onChange={(event) => onClear(event.target.checked)}
          />
          Clear
        </label>
      </div>
      <span className="muted small">
        {secret.configured
          ? `Stored in Postgres (source: ${sourceLabel(secret.source)}). Leave blank to keep it.`
          : `No secret stored (source: ${sourceLabel(secret.source)}).`}
      </span>
    </div>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  hint?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <span className="muted small">{hint}</span> : null}
    </div>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  step: number;
  hint?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <span className="muted small">{hint}</span> : null}
    </div>
  );
}

function Derived({ label, value, source }: { label: string; value: string | null; source: string }) {
  return (
    <div className="derived">
      <div className="derived-head">
        <span>{label}</span>
        <span className="pill">{sourceLabel(source)}</span>
      </div>
      <div className="derived-row">
        <code>{value ?? 'not set'}</code>
        <button
          type="button"
          className="button secondary small"
          disabled={!value}
          onClick={() => {
            if (value) void navigator.clipboard.writeText(value);
          }}
        >
          Copy
        </button>
      </div>
      <span className="muted small">
        Paste this into Google Cloud / the Pub/Sub subscription. It updates when
        the public base URL changes.
      </span>
    </div>
  );
}

export function SettingsPage() {
  const [tab, setTab] = useState<Tab>('google');
  const [params] = useSearchParams();

  useEffect(() => {
    const requested = params.get('tab');
    if (
      requested === 'google' ||
      requested === 'ai' ||
      requested === 'discord' ||
      requested === 'general'
    ) {
      setTab(requested);
    }
  }, [params]);
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [drafts, setDrafts] = useState<Drafts>(emptyDrafts);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const [flash, setFlash] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ConfigTestResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await apiResult<ConfigResponse>('/dashboard/api/config');
    if ('data' in result) {
      setConfig(result.data.config);
      setDrafts(draftsFromConfig(result.data.config));
      setIssues([]);
      setFlash(null);
    } else {
      setFlash(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patchFor = (section: Tab): Record<string, unknown> => {
    const patch: Record<string, unknown> = {};
    if (section === 'google') {
      if (drafts.googleClientId) patch.googleClientId = drafts.googleClientId;
      if (drafts.googleClientSecret) patch.googleClientSecret = drafts.googleClientSecret;
      if (drafts.clearGoogleClientSecret) patch.clearGoogleClientSecret = true;
    }
    if (section === 'ai') {
      if (drafts.aiBaseUrl) patch.aiBaseUrl = drafts.aiBaseUrl;
      if (drafts.aiApiKey) patch.aiApiKey = drafts.aiApiKey;
      if (drafts.clearAiApiKey) patch.clearAiApiKey = true;
      if (drafts.aiModel) patch.aiModel = drafts.aiModel;
      if (drafts.aiTimeoutMs) patch.aiTimeoutMs = Number(drafts.aiTimeoutMs);
      if (drafts.aiDailyCap) patch.aiDailyCap = Number(drafts.aiDailyCap);
    }
    if (section === 'discord') {
      if (drafts.discordBotToken) patch.discordBotToken = drafts.discordBotToken;
      if (drafts.clearDiscordBotToken) patch.clearDiscordBotToken = true;
      if (drafts.discordChannelId) patch.discordChannelId = drafts.discordChannelId;
      if (drafts.discordTimeoutMs) patch.discordTimeoutMs = Number(drafts.discordTimeoutMs);
      if (drafts.discordMaxChunks) patch.discordMaxChunks = Number(drafts.discordMaxChunks);
    }
    if (section === 'general') {
      if (drafts.publicBaseUrl) patch.publicBaseUrl = drafts.publicBaseUrl;
      if (drafts.messageBodyMaxChars)
        patch.messageBodyMaxChars = Number(drafts.messageBodyMaxChars);
    }
    return patch;
  };

  const overridesFor = (section: Tab): Record<string, unknown> => patchFor(section);

  async function save(section: Tab) {
    setBusy(true);
    setIssues([]);
    setFlash(null);
    const patch = patchFor(section);
    if (Object.keys(patch).length === 0) {
      setFlash('Nothing to save.');
      setBusy(false);
      return;
    }
    try {
      const response = await fetch('/dashboard/api/config', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = (await response.json()) as ConfigResponse & {
        error?: string;
        issues?: { path: string; message: string }[];
      };
      if (!response.ok) {
        setIssues(body.issues ?? [{ path: '', message: body.error ?? 'Save failed' }]);
        return;
      }
      setConfig(body.config);
      setDrafts(draftsFromConfig(body.config));
      const parts = ['Saved.'];
      if (body.followUps?.reconnectRequired) {
        parts.push(`${body.followUps.reconnectRequired} mailbox(es) need reconnecting.`);
      }
      if (body.followUps?.warnings?.length) parts.push(...body.followUps.warnings);
      setFlash(parts.join(' '));
    } catch (caught) {
      setIssues([
        { path: '', message: caught instanceof Error ? caught.message : 'Save failed' },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function test(section: Tab) {
    setBusy(true);
    setTestResult(null);
    try {
      const body = await api<ConfigTestResult>('/dashboard/api/config/test', {
        method: 'POST',
        body: JSON.stringify({ section, overrides: overridesFor(section) }),
      });
      setTestResult(body);
    } catch (caught) {
      setTestResult({
        ok: false,
        error: caught instanceof Error ? caught.message : 'Test failed',
      });
    } finally {
      setBusy(false);
    }
  }

  const update = (key: keyof Drafts, value: string | boolean) =>
    setDrafts((current) => ({ ...current, [key]: value }));

  if (!config) {
    return (
      <>
        <PageHead title="Settings" description="Runtime configuration stored in Postgres." />
        <Banner kind="error">Loading configuration…</Banner>
      </>
    );
  }

  const sections: { key: Tab; label: string; ok: boolean }[] = [
    { key: 'google', label: 'Google & Pub/Sub', ok: config.sections.google.configured && config.sections.pubsub.configured },
    { key: 'ai', label: 'AI provider', ok: config.sections.ai.configured },
    { key: 'discord', label: 'Discord', ok: config.sections.discord.configured },
    { key: 'general', label: 'General', ok: config.sections.general.publicBaseUrl.configured },
  ];

  return (
    <>
      <PageHead
        title="Settings"
        description="Every runtime value lives in one Postgres row. Environment variables act as defaults until you save a dashboard value."
        actions={<span className="muted small">Secrets are write-only</span>}
      />

      {flash ? <Banner kind="ok">{flash}</Banner> : null}
      {config.warnings.length > 0 ? (
        <Banner kind="error">{config.warnings.join(' ')}</Banner>
      ) : null}

      <div className="tabs" role="tablist">
        {sections.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`tab ${tab === item.key ? 'active' : ''}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
            {item.ok ? null : <span className="pill warn">!</span>}
          </button>
        ))}
      </div>

      {issues.length > 0 ? (
        <div className="banner error" role="alert">
          <ul>
            {issues.map((issue) => (
              <li key={`${issue.path}-${issue.message}`}>
                {issue.path ? <strong>{issue.path}</strong>: null} {issue.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === 'google' ? (
        <section className="section">
          <div className="section-head">
            <h2>Google OAuth &amp; Pub/Sub</h2>
            <p>
              {config.sections.google.configured && config.sections.pubsub.configured
                ? 'Configured'
                : 'Incomplete — the webhook and OAuth need these values'}
            </p>
          </div>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void save('google');
            }}
          >
            <TextField
              id="googleClientId"
              label="Google client ID"
              value={drafts.googleClientId}
              onChange={(value) => update('googleClientId', value)}
              placeholder="Paste from Google Cloud"
            />
            <SecretField
              label="googleClientSecret"
              secret={config.sections.google.clientSecret}
              draft={drafts.googleClientSecret}
              clear={drafts.clearGoogleClientSecret}
              onDraft={(value) => update('googleClientSecret', value)}
              onClear={(value) => update('clearGoogleClientSecret', value)}
            />
            <Derived
              label="OAuth redirect URI"
              value={config.sections.google.redirectUri.value}
              source={config.sections.google.redirectUri.source}
            />
            <TextField
              id="pubsubTopic"
              label="Pub/Sub topic"
              value={drafts.pubsubTopic}
              onChange={(value) => update('pubsubTopic', value)}
              placeholder="projects/my-project/topics/gmail"
              hint="Full topic name, not just the topic id."
            />
            <TextField
              id="pubsubAudience"
              label="Pub/Sub audience"
              value={drafts.pubsubAudience}
              onChange={(value) => update('pubsubAudience', value)}
              placeholder="https://example.com/webhook/gmail"
              hint="Usually the push endpoint; leave blank to derive it from the public base URL."
            />
            <TextField
              id="pubsubServiceAccount"
              label="Push service account"
              value={drafts.pubsubServiceAccount}
              onChange={(value) => update('pubsubServiceAccount', value)}
              placeholder="push@project-id.iam.gserviceaccount.com"
              hint="Required when PUBSUB_VERIFY is on."
            />
            <Derived
              label="Pub/Sub push endpoint"
              value={config.sections.pubsub.pushEndpoint.value}
              source={config.sections.pubsub.pushEndpoint.source}
            />
            <div className="row">
              <div className="field">
                <label>Pub/Sub verification</label>
                <input
                  type="text"
                  readOnly
                  value={config.sections.pubsub.verify.value ? 'on' : 'off'}
                />
                <span className="muted small">
                  Environment-only (PUBSUB_VERIFY). Off is refused in production.
                </span>
              </div>
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save Google & Pub/Sub'}
              </button>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => void test('google')}
              >
                Test
              </button>
            </div>
          </form>
          {testResult ? <TestResult result={testResult} /> : null}
        </section>
      ) : null}

      {tab === 'ai' ? (
        <section className="section">
          <div className="section-head">
            <h2>AI provider</h2>
            <p>
              {config.sections.ai.configured ? 'Configured' : 'Missing a key, model or base URL'}
            </p>
          </div>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void save('ai');
            }}
          >
            <TextField
              id="aiBaseUrl"
              label="Base URL"
              value={drafts.aiBaseUrl}
              onChange={(value) => update('aiBaseUrl', value)}
              placeholder="https://api.openai.com/v1"
              hint="Public http(s) hosts only. Changing the base URL requires re-entering the AI API key; configure local servers through AI_BASE_URL."
            />
            <SecretField
              label="aiApiKey"
              secret={config.sections.ai.apiKey}
              draft={drafts.aiApiKey}
              clear={drafts.clearAiApiKey}
              onDraft={(value) => update('aiApiKey', value)}
              onClear={(value) => update('clearAiApiKey', value)}
            />
            <div className="row">
              <TextField
                id="aiModel"
                label="Default model"
                value={drafts.aiModel}
                onChange={(value) => update('aiModel', value)}
                placeholder="gpt-4o-mini"
              />
              <NumberField
                id="aiTimeoutMs"
                label="Request timeout (ms)"
                value={drafts.aiTimeoutMs}
                onChange={(value) => update('aiTimeoutMs', value)}
                min={1000}
                max={600000}
                step={1000}
              />
            </div>
            <NumberField
              id="aiDailyCap"
              label="Daily AI call cap"
              value={drafts.aiDailyCap}
              onChange={(value) => update('aiDailyCap', value)}
              min={0}
              max={100000}
              step={1}
              hint="Maximum delivery AI calls per UTC day. 0 disables the cap."
            />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save AI provider'}
              </button>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => void test('ai')}
              >
                Test AI
              </button>
            </div>
          </form>
          {testResult ? <TestResult result={testResult} /> : null}
        </section>
      ) : null}

      {tab === 'discord' ? (
        <section className="section">
          <div className="section-head">
            <h2>Discord</h2>
            <p>{config.sections.discord.configured ? 'Configured' : 'Missing bot token or channel'}</p>
          </div>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void save('discord');
            }}
          >
            <SecretField
              label="discordBotToken"
              secret={config.sections.discord.botToken}
              draft={drafts.discordBotToken}
              clear={drafts.clearDiscordBotToken}
              onDraft={(value) => update('discordBotToken', value)}
              onClear={(value) => update('clearDiscordBotToken', value)}
            />
            <TextField
              id="discordChannelId"
              label="Default channel ID"
              value={drafts.discordChannelId}
              onChange={(value) => update('discordChannelId', value)}
              placeholder="123456789012345678"
              hint="Numeric channel id from Discord."
            />
            <div className="row">
              <NumberField
                id="discordTimeoutMs"
                label="Request timeout (ms)"
                value={drafts.discordTimeoutMs}
                onChange={(value) => update('discordTimeoutMs', value)}
                min={1000}
                max={600000}
                step={1000}
              />
              <NumberField
                id="discordMaxChunks"
                label="Max chunks"
                value={drafts.discordMaxChunks}
                onChange={(value) => update('discordMaxChunks', value)}
                min={1}
                max={10}
                step={1}
              />
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save Discord'}
              </button>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => void test('discord')}
              >
                Test Discord
              </button>
            </div>
          </form>
          {testResult ? <TestResult result={testResult} /> : null}
        </section>
      ) : null}

      {tab === 'general' ? (
        <section className="section">
          <div className="section-head">
            <h2>General</h2>
            <p>Derived URLs change with the public base URL.</p>
          </div>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void save('general');
            }}
          >
            <TextField
              id="publicBaseUrl"
              label="Public base URL"
              value={drafts.publicBaseUrl}
              onChange={(value) => update('publicBaseUrl', value)}
              placeholder="https://mail.example.com"
              hint="Used for the OAuth redirect URI, the Pub/Sub push endpoint/audience and the dashboard URL."
            />
            <Derived
              label="Dashboard URL"
              value={config.sections.general.dashboardUrl.value}
              source={config.sections.general.dashboardUrl.source}
            />
            <NumberField
              id="messageBodyMaxChars"
              label="Message body cap (chars)"
              value={drafts.messageBodyMaxChars}
              onChange={(value) => update('messageBodyMaxChars', value)}
              min={1000}
              max={200000}
              step={1000}
            />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save General'}
              </button>
            </div>
          </form>
          {testResult ? <TestResult result={testResult} /> : null}
        </section>
      ) : null}
    </>
  );
}

function TestResult({ result }: { result: ConfigTestResult }) {
  return (
    <div className={`banner ${result.ok ? 'ok' : 'error'}`} role="status">
      {result.ok ? (
        <>
          OK
          {result.latencyMs !== undefined ? ` in ${result.latencyMs} ms` : ''}
          {result.decision
            ? ` — notify: ${result.decision.notify}, reason: ${result.decision.reason}`
            : ''}
          {result.messageId ? ` — message ${result.messageId}` : ''}
          {result.bot ? ` — bot ${result.bot.username}` : ''}
        </>
      ) : (
        result.error ?? 'Test failed'
      )}
      {result.checks ? (
        <ul>
          {result.checks.map((check) => (
            <li key={check.name}>
              {check.ok ? '✓' : '✗'} {check.name}
              {check.detail ? ` — ${check.detail}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}