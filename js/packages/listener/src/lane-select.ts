// Which lane to play an edge's stream on.
//
// Both lanes carry the same producer bytes, so a codec this page cannot
// decode is unplayable on either. What differs is loss: LL-HLS parts were
// recovered by the contributor (nothing missing), while WebTransport gets raw
// AEP1 datagrams and needs a RaptorQ decoder in the page to repair loss.
// 'auto' therefore takes WebTransport only when the page can repair (or the
// app accepts unrepaired loss for the lower delay), and LL-HLS otherwise.

import type { Lane, LanePreference, ListenEdge } from '@wavey/protocol';
import type { DecoderSupport } from './decode/decoder';

export interface LaneChoiceInput {
  preference: LanePreference;
  edge: Pick<ListenEdge, 'lanes'>;
  hasWebTransport: boolean;
  decoder: DecoderSupport;
  hasFec: boolean;
  allowUnrepairedWebTransport: boolean;
}

export type LaneChoice =
  | { ok: true; lane: Lane; reason: string }
  | { ok: false; code: 'decoder_unavailable' | 'unsupported'; reason: string };

export function chooseLane(input: LaneChoiceInput): LaneChoice {
  if (!input.decoder.ok) {
    return { ok: false, code: 'decoder_unavailable', reason: input.decoder.reason ?? 'no decoder for this codec' };
  }
  const wtWhy = !input.edge.lanes.wt
    ? 'the edge offers no WebTransport lane'
    : !input.hasWebTransport
      ? 'this browser has no WebTransport'
      : undefined;
  const hls = Boolean(input.edge.lanes.hls);
  const wt = wtWhy === undefined;
  const repair = input.hasFec ? 'with RaptorQ repair' : 'without repair (no RaptorQ decoder loaded: lost datagrams are not recovered)';

  if (input.preference === 'webtransport') {
    if (wt) return { ok: true, lane: 'webtransport', reason: `requested; ${repair}` };
    if (hls) return { ok: true, lane: 'hls', reason: `WebTransport requested but ${wtWhy}` };
  } else if (input.preference === 'hls') {
    if (hls) return { ok: true, lane: 'hls', reason: 'requested' };
    if (wt) return { ok: true, lane: 'webtransport', reason: `LL-HLS requested but the edge offers none; ${repair}` };
  } else {
    if (wt && (input.hasFec || input.allowUnrepairedWebTransport)) return { ok: true, lane: 'webtransport', reason: `auto: lowest delay, ${repair}` };
    if (hls) {
      const why = wt ? 'no RaptorQ decoder for WebTransport, and LL-HLS loses nothing' : (wtWhy as string);
      return { ok: true, lane: 'hls', reason: `auto: ${why}` };
    }
    if (wt) return { ok: true, lane: 'webtransport', reason: `auto: the only lane; ${repair}` };
  }
  return { ok: false, code: 'unsupported', reason: wtWhy ? `no playable lane: ${wtWhy} and no LL-HLS lane` : 'no playable lane' };
}
