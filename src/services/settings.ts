import type { Db } from '../db';

export interface SettingsRow {
  system_prompt: string;
  user_prompt_template: string;
  temperature: string | number;
  enabled: boolean;
  version: number;
  updated_at: Date;
}

export interface Settings {
  systemPrompt: string;
  userPromptTemplate: string;
  temperature: number;
  enabled: boolean;
  version: number;
}

export interface SettingsUpdate {
  systemPrompt: string;
  userPromptTemplate: string;
  temperature: number;
  enabled: boolean;
}

export function toSettings(row: SettingsRow): Settings {
  return {
    systemPrompt: row.system_prompt,
    userPromptTemplate: row.user_prompt_template,
    temperature: Number(row.temperature),
    enabled: row.enabled,
    version: row.version,
  };
}

export async function readSettings(db: Db): Promise<Settings> {
  await db.query('insert into settings (id) values (1) on conflict (id) do nothing');
  const { rows } = await db.query<SettingsRow>(
    `select system_prompt, user_prompt_template, temperature, enabled, version, updated_at
       from settings
      where id = 1`,
  );
  if (!rows[0]) throw new Error('settings row is missing');
  return toSettings(rows[0]);
}

export async function updateSettings(
  db: Db,
  input: SettingsUpdate,
): Promise<Settings> {
  const { rows } = await db.query<SettingsRow>(
    `update settings
        set system_prompt = $1,
            user_prompt_template = $2,
            temperature = $3,
            enabled = $4,
            version = version + 1,
            updated_at = now()
      where id = 1
      returning system_prompt, user_prompt_template, temperature, enabled, version, updated_at`,
    [
      input.systemPrompt,
      input.userPromptTemplate,
      input.temperature,
      input.enabled,
    ],
  );
  if (!rows[0]) throw new Error('settings row is missing');
  return toSettings(rows[0]);
}

function escapePromptDelimiters(value: string): string {
  // The default template wraps untrusted fields in <email_body>. Neutralize any
  // tag-like email_body fragments in the values so a message cannot close it.
  return value.replace(/<(\s*\/?\s*email_body\b)/gi, '&lt;$1');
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
    mailbox: escapePromptDelimiters(input.mailbox),
    sender: escapePromptDelimiters(input.sender),
    subject: escapePromptDelimiters(input.subject),
    receivedAt: input.receivedAt.toISOString(),
    body: escapePromptDelimiters(input.body),
  };
  return template.replace(
    /\{(mailbox|sender|subject|receivedAt|body)\}/g,
    (_match, name: string) => values[name] ?? '',
  );
}