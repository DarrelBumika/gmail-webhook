import { OAuth2Client } from 'google-auth-library';
import type { RuntimeConfigProvider } from '../runtime-config';

export interface PubSubVerifier {
  verify(authorization: string | undefined): Promise<boolean>;
}

export function createPubSubVerifier(
  runtime: RuntimeConfigProvider,
): PubSubVerifier {
  const client = new OAuth2Client();

  return {
    async verify(authorization) {
      const config = await runtime.get();
      if (!config.pubsub.verify) return true;

      const { audience, serviceAccount } = config.pubsub;
      if (!audience || !serviceAccount) return false;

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