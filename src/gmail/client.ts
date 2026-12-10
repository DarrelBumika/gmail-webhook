import { google, type gmail_v1 } from 'googleapis';
import type { RuntimeConfigProvider } from '../runtime-config';
import { NotConfiguredError } from '../errors';
import {
  collectHistoryMessageIds,
  extractMessage,
  isGmailNotFound,
  type MessageContent,
} from './parse';

export interface OAuthTokens {
  refreshToken: string;
  accessToken?: string;
}

export interface GmailProfile {
  email: string;
  historyId: string;
}

export interface WatchResult {
  historyId: string;
  expiration: Date;
}

export interface HistoryPage {
  messageIds: string[];
  nextPageToken?: string;
  historyId?: string;
}

export interface GmailGateway {
  createAuthUrl(state: string): Promise<string>;
  exchangeCode(code: string): Promise<OAuthTokens>;
  getProfile(refreshToken: string): Promise<GmailProfile>;
  watch(refreshToken: string, topicName: string): Promise<WatchResult>;
  stopWatch(refreshToken: string): Promise<void>;
  revokeToken(token: string): Promise<void>;
  listHistory(
    refreshToken: string,
    startHistoryId: string,
    pageToken?: string,
  ): Promise<HistoryPage>;
  listMessagesAfter(refreshToken: string, after: Date): Promise<string[]>;
  getMessage(refreshToken: string, id: string): Promise<MessageContent | null>;
}

const GMAIL_READONLY = 'https://www.googleapis.com/auth/gmail.readonly';

export function createGmailGateway(
  runtime: RuntimeConfigProvider,
): GmailGateway {
  const credentials = async (refreshToken?: string) => {
    const config = await runtime.get();
    if (
      !config.google.clientId ||
      !config.google.clientSecret ||
      !config.google.redirectUri
    ) {
      throw new NotConfiguredError('google');
    }
    const oauth = new google.auth.OAuth2(
      config.google.clientId,
      config.google.clientSecret,
      config.google.redirectUri,
    );
    if (refreshToken) oauth.setCredentials({ refresh_token: refreshToken });
    return { oauth, gmail: google.gmail({ version: 'v1', auth: oauth }) };
  };

  return {
    async createAuthUrl(state) {
      const config = await runtime.get();
      if (
        !config.google.clientId ||
        !config.google.clientSecret ||
        !config.google.redirectUri
      ) {
        throw new NotConfiguredError('google');
      }
      const oauth = new google.auth.OAuth2(
        config.google.clientId,
        config.google.clientSecret,
        config.google.redirectUri,
      );
      return oauth.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: true,
        scope: [GMAIL_READONLY],
        state,
      });
    },

    async exchangeCode(code) {
      const { oauth } = await credentials();
      const { tokens } = await oauth.getToken(code);
      if (!tokens.refresh_token) {
        throw new Error(
          'Google did not return a refresh token. Reconnect with consent to grant offline access.',
        );
      }
      return {
        refreshToken: tokens.refresh_token,
        accessToken: tokens.access_token ?? undefined,
      };
    },

    async getProfile(refreshToken) {
      const { gmail } = await credentials(refreshToken);
      const { data } = await gmail.users.getProfile({ userId: 'me' });
      if (!data.emailAddress || !data.historyId) {
        throw new Error('Gmail profile is missing emailAddress or historyId');
      }
      return { email: data.emailAddress, historyId: data.historyId };
    },

    async watch(refreshToken, topicName) {
      const { gmail } = await credentials(refreshToken);
      const { data } = await gmail.users.watch({
        userId: 'me',
        requestBody: { topicName, labelIds: ['INBOX'] },
      });
      if (!data.historyId) {
        throw new Error('Gmail watch did not return a historyId');
      }
      const expirationMs = data.expiration ? Number(data.expiration) : NaN;
      if (!Number.isFinite(expirationMs) || expirationMs <= Date.now()) {
        throw new Error('Gmail watch did not return a valid expiration');
      }
      return {
        historyId: String(data.historyId),
        expiration: new Date(expirationMs),
      };
    },

    async stopWatch(refreshToken) {
      const { gmail } = await credentials(refreshToken);
      await gmail.users.stop({ userId: 'me' });
    },

    async revokeToken(token) {
      const { oauth } = await credentials();
      await oauth.revokeToken(token);
    },

    async listHistory(refreshToken, startHistoryId, pageToken) {
      const { gmail } = await credentials(refreshToken);
      const { data } = await gmail.users.history.list({
        userId: 'me',
        startHistoryId,
        pageToken,
        maxResults: 500,
        historyTypes: ['messageAdded'],
      });
      return {
        messageIds: collectHistoryMessageIds(data),
        nextPageToken: data.nextPageToken ?? undefined,
        historyId: data.historyId ?? undefined,
      };
    },

    async listMessagesAfter(refreshToken, after) {
      const { gmail } = await credentials(refreshToken);
      // Back up one second so a boundary message is never skipped; dedupe handles it.
      const query = `after:${Math.max(
        0,
        Math.floor(after.getTime() / 1000) - 1,
      )}`;
      const ids: string[] = [];
      let pageToken: string | undefined;

      do {
        const { data } = await gmail.users.messages.list({
          userId: 'me',
          q: query,
          labelIds: ['INBOX'],
          maxResults: 500,
          pageToken,
        });
        for (const message of data.messages ?? []) {
          if (message.id) ids.push(message.id);
        }
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);

      return [...new Set(ids)];
    },

    async getMessage(refreshToken, id) {
      const config = await runtime.get();
      const { gmail } = await credentials(refreshToken);
      try {
        // `full` costs the same quota as `metadata` and carries the body.
        // Attachments are skipped by the parser, not fetched.
        const { data } = await gmail.users.messages.get({
          userId: 'me',
          id,
          format: 'full',
        });
        if (!data.labelIds?.includes('INBOX')) return null;
        return extractMessage(data, config.messageBodyMaxChars);
      } catch (error) {
        if (isGmailNotFound(error)) return null;
        throw error;
      }
    },
  };
}