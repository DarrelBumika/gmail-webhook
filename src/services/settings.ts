import type { Config } from '../config';
import type { Db } from '../db';

export interface SettingsRow {
  system_prompt: string;
  user_prompt_template: string;
  model: string | null;
  temperature: string | number;
  discord_channel_id: string | null;
  enabled: boolean;
  version: number;
  updated_at: Date;
}

export interface Settings {
  systemPrompt: string;
  userPromptTemplate: string;
  model: string;
  temperature: number;
  discordChannelId: string;
  enabled: boolean;
  version: number;
}

export interface SettingsUpdate {
  systemPrompt: string;
  userPromptTemplate: string;
  model: string | null;
  temperature: number;
  discordChannelId: string | null;
  enabled: boolean;
}

export function toSettings(row: SettingsRow, config: Config): Settings {
  return {
    systemPrompt: row.system_prompt,
    userPromptTemplate: row.user_prompt_template,
    model: row.model ?? config.AI_MODEL,
    temperature: Number(row.temperature),
    discordChannelId: row.discord_channel_id ?? config.DISCORD_CHANNEL_ID,
    enabled: row.enabled,
    version: row.version,
  };
}

export async function readSettings(db: Db, config: Config): Promise<Settings> {
  await db.query(
    'insert into settings (id) values (1) on conflict (id) do nothing',
  );
  const { rows } = await db.query<SettingsRow>(
    `select system_prompt, user_prompt_template, model, temperature,
            discord_channel_id, enabled, version, updated_at
       from settings
      where id = 1`,
  );
  if (!rows[0]) throw new Error('settings row is missing');
  return toSettings(rows[0], config);
}

export async function updateSettings(
  db: Db,
  config: Config,
  input: SettingsUpdate,
): Promise<Settings> {
  const { rows } = await db.query<SettingsRow>(
    `update settings
        set system_prompt = $1,
            user_prompt_template = $2,
            model = $3,
            temperature = $4,
            discord_channel_id = $5,
            enabled = $6,
            version = version + 1,
            updated_at = now()
      where id = 1
      returning system_prompt, user_prompt_template, model, temperature,
                discord_channel_id, enabled, version, updated_at`,
    [
      input.systemPrompt,
      input.userPromptTemplate,
      input.model,
      input.temperature,
      input.discordChannelId,
      input.enabled,
    ],
  );
  if (!rows[0]) throw new Error('settings row is missing');
  return toSettings(rows[0], config);
}

export function renderUserPrompt(
  template: string,
  input: {
    mailbox: string;
    sender: string;
    subject: string;
    receivedAt: Date;
    body: string;
  },
): string {
  const values: Record<string, string> = {
    mailbox: input.mailbox,
    sender: input.sender,
    subject: input.subject,
    receivedAt: input.receivedAt.toISOString(),
    body: input.body,
  };
  return template.replace(
    /\{(mailbox|sender|subject|receivedAt|body)\}/g,
    (_match, name: string) => values[name] ?? '',
  );
}
