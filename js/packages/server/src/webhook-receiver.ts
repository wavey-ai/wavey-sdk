// Checks webhook deliveries from Wavey: the Authorization header is a JWT
// signed with your API secret that carries the SHA-256 of the raw body.
// Pass the raw body text, not re-serialised JSON.
//
//   const receiver = new WebhookReceiver(apiKey, apiSecret);
//   const event = await receiver.receive(rawBody, req.headers.authorization);

import { ENV, verifyWebhook, type SecretLookup, type WebhookEvent } from '@wavey/protocol';
import { readEnv } from './env';

export class WebhookReceiver {
  private readonly secret: SecretLookup;

  /**
   * One key (key and secret, default WAVEY_API_KEY / WAVEY_API_SECRET), or a
   * lookup from key id to secret when deliveries may be signed by several keys.
   */
  constructor(apiKeyOrLookup?: string | SecretLookup, apiSecret?: string) {
    if (typeof apiKeyOrLookup === 'function') {
      this.secret = apiKeyOrLookup;
      return;
    }
    const key = apiKeyOrLookup ?? readEnv(ENV.apiKey);
    const secret = apiSecret ?? readEnv(ENV.apiSecret);
    if (!key || !secret) throw new TypeError(`api key and secret are required (or set ${ENV.apiKey} and ${ENV.apiSecret})`);
    this.secret = (kid: string) => (kid === key ? secret : null);
  }

  /**
   * Verifies signature, expiry and body hash, then parses the event.
   * Throws JwtError (`bad_signature`, `expired`, `unknown_key`, `invalid_claims`
   * when the body was changed, `malformed`).
   */
  async receive(body: string | Uint8Array, authHeader: string | null | undefined, options: { nowS?: number } = {}): Promise<WebhookEvent> {
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
    return verifyWebhook(text, authHeader, this.secret, options);
  }
}
