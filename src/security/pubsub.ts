import { OAuth2Client } from 'google-auth-library';
import type { Config } from '../config';

export interface PubSubVerifier {
  verify(authorization: string | undefined): Promise<boolean>;
}

export function createPubSubVerifier(config: Config): PubSubVerifier {
  if (!config.PUBSUB_VERIFY) {
    return { verify: async () => true };
  }

  const audience = config.PUBSUB_AUDIENCE;
  const serviceAccount = config.PUBSUB_SERVICE_ACCOUNT;
  if (!audience || !serviceAccount) {
    return { verify: async () => false };
  }

  const client = new OAuth2Client();

  return {
    async verify(authorization) {
      if (!authorization?.toLowerCase().startsWith('bearer ')) return false;
      const token = authorization.slice(7).trim();
      if (!token) return false;

      try {
        const ticket = await client.verifyIdToken({
          idToken: token,
          audience,
        });
        const payload = ticket.getPayload();
        return Boolean(
          payload &&
            payload.email === serviceAccount &&
            payload.email_verified === true &&
            payload.iss === 'https://accounts.google.com',
        );
      } catch {
        return false;
      }
    },
  };
}
