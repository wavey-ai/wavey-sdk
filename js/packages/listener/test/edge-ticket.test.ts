import { describe, expect, it } from 'vitest';
import { subscriptionMessage } from '../src/aep1/datagram';

const dec = new TextDecoder();

describe('WebTransport edge-ticket subscription framing', () => {
  it('preserves backwards-compatible framing without ticket and appends ticket when present', () => {
    expect(dec.decode(subscriptionMessage())).toBe('WAVEY-AUDIO-EPOCH/1');
    expect(dec.decode(subscriptionMessage('12345'))).toBe('WAVEY-AUDIO-EPOCH/2 12345');
    expect(dec.decode(subscriptionMessage('12345', 'TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE'))).toBe(
      'WAVEY-AUDIO-EPOCH/2 12345 TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE',
    );
    expect(dec.decode(subscriptionMessage(undefined, 'TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE'))).toBe(
      'WAVEY-AUDIO-EPOCH/2 0 TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE',
    );
  });
});
