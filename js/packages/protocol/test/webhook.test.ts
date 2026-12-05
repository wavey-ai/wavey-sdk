import { describe, expect, it } from 'vitest';
import {
  HEADERS,
  JwtError,
  decodeJwt,
  newApiKeyId,
  newApiSecret,
  sha256Base64,
  signWebhook,
  signWebhookBody,
  verifyWebhook,
  type WebhookEvent,
} from '../src/index';

const keyId = newApiKeyId();
const secret = newApiSecret();
const now = 1_790_000_000;

const event: WebhookEvent = {
  id: 'evt_01kbx3j8q2m4c7v9a0d5e6f7gh',
  event: 'scale_up',
  created_at: '2026-11-24T10:00:00.000Z',
  project_id: 'prj_01kbx3j8q2m4c7v9a0d5e6f7gh',
  cloud: { id: 'cld_01kbx3j8q2m4c7v9a0d5e6f7gh', name: 'demo', kind: 'byo', status: 'scaling' },
  scale: { region: 'us-east', from_edges: 2, to_edges: 3, reason: 'autoscale', job_id: 'job_01kbx3j8q2m4c7v9a0d5e6f7gh' },
};

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(JwtError);
    return (e as JwtError).code;
  }
  throw new Error('expected rejection');
}

describe('webhooks', () => {
  it('signs with a JWT carrying the body hash, and verifies', async () => {
    const { body, headers } = await signWebhook(event, { keyId, secret, nowS: now });
    expect(headers['Content-Type']).toBe(HEADERS.webhookContentType);
    const claims = decodeJwt(headers['Authorization'] as string).payload;
    expect(claims['iss']).toBe(keyId);
    expect(claims['sha256']).toBe(await sha256Base64(body));
    const got = await verifyWebhook(body, headers['Authorization'], secret, { nowS: now + 1 });
    expect(got).toEqual(event);
  });

  it('accepts a Bearer prefix and a key lookup', async () => {
    const { body, headers } = await signWebhook(event, { keyId, secret, nowS: now });
    const got = await verifyWebhook(body, `Bearer ${headers['Authorization']}`, (id) => (id === keyId ? secret : null), { nowS: now });
    expect(got.id).toBe(event.id);
  });

  it('rejects a changed body', async () => {
    const { body, headers } = await signWebhook(event, { keyId, secret, nowS: now });
    const changed = body.replace('"to_edges":3', '"to_edges":30');
    expect(await code(verifyWebhook(changed, headers['Authorization'], secret, { nowS: now }))).toBe('invalid_claims');
    // Re-serialised JSON with different spacing also fails: receivers must use the raw body.
    const reserialised = JSON.stringify(JSON.parse(body), null, 2);
    expect(await code(verifyWebhook(reserialised, headers['Authorization'], secret, { nowS: now }))).toBe('invalid_claims');
  });

  it('rejects the wrong secret, unknown key, expiry and a missing header', async () => {
    const { body, headers } = await signWebhook(event, { keyId, secret, nowS: now });
    const auth = headers['Authorization'];
    expect(await code(verifyWebhook(body, auth, newApiSecret(), { nowS: now }))).toBe('bad_signature');
    expect(await code(verifyWebhook(body, auth, () => undefined, { nowS: now }))).toBe('unknown_key');
    expect(await code(verifyWebhook(body, auth, secret, { nowS: now + 3600 }))).toBe('expired');
    expect(await code(verifyWebhook(body, undefined, secret, { nowS: now }))).toBe('malformed');
  });

  it('rejects a signed body that is not a Wavey event', async () => {
    const body = JSON.stringify({ hello: 'world' });
    const auth = await signWebhookBody(body, { keyId, secret, nowS: now });
    expect(await code(verifyWebhook(body, auth, secret, { nowS: now }))).toBe('malformed');
  });

  it('handles non-ASCII bodies byte-exactly', async () => {
    const e: WebhookEvent = { ...event, event: 'alert', alert: { severity: 'warning', code: 'test', message: 'Zürich — 東京 ✓' } };
    const { body, headers } = await signWebhook(e, { keyId, secret, nowS: now });
    await expect(verifyWebhook(body, headers['Authorization'], secret, { nowS: now })).resolves.toEqual(e);
  });
});
