import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db';
import {
  readSettings,
  renderUserPrompt,
  toSettings,
  updateSettings,
  type SettingsRow,
} from '../src/services/settings';
import { testConfig } from './support';

const config = testConfig();

function settingsRow(overrides: Partial<SettingsRow> = {}): SettingsRow {
  return {
    system_prompt: 'System',
    user_prompt_template: 'Subject: {subject}\n{body}',
    model: null,
    temperature: '0.4',
    discord_channel_id: null,
    enabled: true,
    version: 1,
    updated_at: new Date(),
    ...overrides,
  };
}

describe('settings', () => {
  it('falls back to the environment for model and channel', () => {
    const settings = toSettings(settingsRow(), config);
    expect(settings.model).toBe('test-model');
    expect(settings.discordChannelId).toBe('123456789012345678');
    expect(settings.temperature).toBe(0.4);
  });

  it('prefers values stored in the settings row', () => {
    const settings = toSettings(
      settingsRow({ model: 'other-model', discord_channel_id: '999999999999999999' }),
      config,
    );
    expect(settings.model).toBe('other-model');
    expect(settings.discordChannelId).toBe('999999999999999999');
  });

  it('replaces every known placeholder', () => {
    const rendered = renderUserPrompt(
      '{mailbox} {sender} {subject} {receivedAt} {body} {unknown}',
      {
        mailbox: 'user@example.com',
        sender: 'Alice',
        subject: 'Hello',
        receivedAt: new Date('2026-01-01T00:00:00Z'),
        body: 'Body',
      },
    );
    expect(rendered).toContain('user@example.com');
    expect(rendered).toContain('Alice');
    expect(rendered).toContain('2026-01-01T00:00:00.000Z');
    expect(rendered).toContain('{unknown}');
  });

  it('creates the row if it is missing and reads it back', async () => {
    const query = vi.fn(async (text: string) => {
      const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
      if (sql.startsWith('insert into settings')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [settingsRow()], rowCount: 1 };
    });

    const settings = await readSettings(
      { query } as unknown as Db,
      config,
    );
    expect(settings.systemPrompt).toBe('System');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('updates the prompt and bumps the version', async () => {
    const query = vi.fn(async (_text: string, params?: unknown[]) => ({
      rows: [
        settingsRow({
          system_prompt: String(params?.[0]),
          user_prompt_template: String(params?.[1]),
          model: params?.[2] as string | null,
          temperature: String(params?.[3]),
          discord_channel_id: params?.[4] as string | null,
          enabled: params?.[5] as boolean,
          version: 4,
        }),
      ],
      rowCount: 1,
    }));

    const settings = await updateSettings(
      { query } as unknown as Db,
      config,
      {
        systemPrompt: 'New system',
        userPromptTemplate: 'New user',
        model: 'new-model',
        temperature: 0.1,
        discordChannelId: '888888888888888888',
        enabled: false,
      },
    );

    expect(settings.systemPrompt).toBe('New system');
    expect(settings.model).toBe('new-model');
    expect(settings.enabled).toBe(false);
    expect(settings.version).toBe(4);
  });
});
