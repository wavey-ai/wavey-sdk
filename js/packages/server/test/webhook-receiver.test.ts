import { describe, expect, it } from 'vitest';
import { newApiKeyId, newApiSecret, signWebhook, signWebhookBody, type WebhookEvent } from '@wavey/protocol';
import { WebhookReceiver } from '../src';

const key = newApiKeyId();
const secret = newApiSecret();
const event: WebhookEvent = {
  id: 'evt_01',
  event: 'stream_started',
  created_at: '2026-11-24T10:00:00.000Z',
  project_id: 'prj_01',
};

describe('WebhookReceiver', () => {
  it('accepts a signed delivery (bare and Bearer header) and returns the event', async () => {
    const { body, headers } = await signWebhook(event, { keyId: key, secret });
    const receiver = new WebhookReceiver(key, secret);
    await expect(receiver.receive(body, headers.Authorization)).resolves.toEqual(event);
    await expect(receiver.receive(body, `Bearer ${headers.Authorization}`)).resolves.toEqual(event);
    await expect(receiver.receive(new TextEncoder().encode(body), headers.Authorization)).resolves.toEqual(event);
  });

  it('rejects a changed body', async () => {
    const { body, headers } = await signWebhook(event, { keyId: key, secret });
    const changed = body.replace('stream_started', 'stream_ended');
    await expect(new WebhookReceiver(key, secret).receive(changed, headers.Authorization)).rejects.toMatchObject({ code: 'invalid_claims' });
  });

  it('rejects re-serialised JSON with different bytes', async () => {
    const { body, headers } = await signWebhook(event, { keyId: key, secret });
    const pretty = JSON.stringify(JSON.parse(body), null, 2);
    await expect(new WebhookReceiver(key, secret).receive(pretty, headers.Authorization)).rejects.toMatchObject({ code: 'invalid_claims' });
  });

  it('rejects another secret, another key, a missing header and an expired token', async () => {
    const body = JSON.stringify(event);
    const auth = await signWebhookBody(body, { keyId: key, secret, nowS: 1_700_000_000 });
    const fresh = await signWebhookBody(body, { keyId: key, secret });
    await expect(new WebhookReceiver(key, newApiSecret()).receive(body, fresh)).rejects.toMatchObject({ code: 'bad_signature' });
    await expect(new WebhookReceiver(newApiKeyId(), secret).receive(body, fresh)).rejects.toMatchObject({ code: 'unknown_key' });
    await expect(new WebhookReceiver(key, secret).receive(body, undefined)).rejects.toMatchObject({ code: 'malformed' });
    await expect(new WebhookReceiver(key, secret).receive(body, auth)).rejects.toMatchObject({ code: 'expired' });
  });

  it('takes a key lookup for several keys', async () => {
    const key2 = newApiKeyId();
    const secret2 = newApiSecret();
    const { body, headers } = await signWebhook(event, { keyId: key2, secret: secret2 });
    const receiver = new WebhookReceiver((kid) => ({ [key]: secret, [key2]: secret2 })[kid]);
    await expect(receiver.receive(body, headers.Authorization)).resolves.toEqual(event);
  });
});
