import { describe, expect, it } from 'vitest';
import {
  blockingReloadUrl,
  isMultivariant,
  parseAttributes,
  pickVariant,
  parseMediaPlaylist,
  parseMultivariant,
  partSequenceOf,
} from '../src/hls/playlist';
import { needletailPlaylist } from './helpers/media';

describe('LL-HLS playlist parsing', () => {
  it('reads a Needletail opaque playlist: parts, sequences, server control, preload hint', () => {
    const text = needletailPlaylist({ first: 2995, last: 3004, pdtMs: Date.UTC(2026, 10, 24, 12, 0, 0) });
    const pl = parseMediaPlaylist(text);
    expect(pl.version).toBe(10);
    expect(pl.mediaSequence).toBe(2);
    expect(pl.partTarget).toBe(0.001);
    expect(pl.canBlockReload).toBe(true);
    expect(pl.partHoldBack).toBe(0.003);
    expect(pl.mediaKind).toBe('opaque');
    expect(pl.parts.map((p) => p.sequence)).toEqual([2995, 2996, 2997, 2998, 2999, 3000, 3001, 3002, 3003, 3004]);
    // part 2999 closes segment 2; 3000.. are in the open segment 3
    expect(pl.segments.map((s) => s.uri)).toEqual(['seg2.bin']);
    expect(pl.segments[0]?.msn).toBe(2);
    expect(pl.parts.find((p) => p.sequence === 3000)).toMatchObject({ msn: 3, partIndex: 0 });
    expect(pl.parts.at(-1)).toMatchObject({ msn: 3, partIndex: 4 });
    expect(pl.next).toEqual({ msn: 3, part: 5 });
    expect(pl.preloadHint).toEqual({ uri: 'part3005.bin', sequence: 3005 });
  });

  it('dates every part from PROGRAM-DATE-TIME plus the durations before it', () => {
    const t0 = Date.UTC(2026, 10, 24, 12, 0, 0);
    const pl = parseMediaPlaylist(needletailPlaylist({ first: 2995, last: 3002, pdtMs: t0 }));
    // The PDT dates the first media item listed (part 2995); later parts add their durations.
    expect(pl.parts[0]?.programTimeMs).toBe(t0);
    expect(pl.parts.find((p) => p.sequence === 3001)?.programTimeMs).toBeCloseTo(t0 + 6, 6);
  });

  it('marks GAP=YES parts', () => {
    const pl = parseMediaPlaylist(needletailPlaylist({ first: 10, last: 14, gaps: [12] }));
    expect(pl.parts.filter((p) => p.gap).map((p) => p.sequence)).toEqual([12]);
  });

  it('reads fMP4 playlists with a map, independent parts and byte ranges', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-VERSION:9',
      '#EXT-X-TARGETDURATION:1',
      '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,HOLD-BACK=3.000,PART-HOLD-BACK=0.0075',
      '#EXT-X-PART-INF:PART-TARGET=0.0025',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-PROGRAM-DATE-TIME:2026-11-24T12:00:00.000Z',
      '#EXT-X-PART:DURATION=0.0025,URI="s1.mp4",BYTERANGE="120@0",INDEPENDENT=YES',
      '#EXT-X-PART:DURATION=0.0025,URI="s1.mp4",BYTERANGE="80@120"',
      '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="s1.mp4",BYTERANGE-START=200',
    ].join('\n');
    const pl = parseMediaPlaylist(text);
    expect(pl.mediaKind).toBe('fmp4');
    expect(pl.mapUri).toBe('init.mp4');
    expect(pl.parts[0]).toMatchObject({ independent: true, byteRange: { length: 120, offset: 0 }, programTimeMs: Date.UTC(2026, 10, 24, 12) });
    expect(pl.parts[1]?.programTimeMs).toBe(Date.UTC(2026, 10, 24, 12) + 2.5);
    expect(pl.next).toEqual({ msn: 0, part: 2 });
  });

  it('rejects text that is not a playlist', () => {
    expect(() => parseMediaPlaylist('<html>')).toThrow(/EXTM3U/);
  });

  it('parses attribute lists with quoted commas', () => {
    expect(parseAttributes('BANDWIDTH=1,CODECS="avc1.64,mp4a.40.2",X=Y')).toEqual({ BANDWIDTH: '1', CODECS: 'avc1.64,mp4a.40.2', X: 'Y' });
  });

  it('reads multivariant playlists', () => {
    const text = '#EXTM3U\n#EXT-X-VERSION:10\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,CODECS="fLaC"\nstream.m3u8\n';
    expect(isMultivariant(text)).toBe(true);
    expect(parseMultivariant(text)).toEqual([{ uri: 'stream.m3u8', bandwidth: 4000000, codecs: 'fLaC' }]);
  });

  it('builds blocking reload URLs', () => {
    const url = blockingReloadUrl('https://edge.example/live/3001/stream.m3u8?CMCD=x', { msn: 42, part: 3 });
    expect(new URL(url).searchParams.get('_HLS_msn')).toBe('42');
    expect(new URL(url).searchParams.get('_HLS_part')).toBe('3');
    expect(new URL(url).searchParams.get('CMCD')).toBe('x');
  });

  it('reads part sequences from both naming schemes', () => {
    expect(partSequenceOf('part42.bin')).toBe(42);
    expect(partSequenceOf('part7.mp4')).toBe(7);
    expect(partSequenceOf('p1801.mp4')).toBe(1801);
    expect(partSequenceOf('seg3.bin')).toBeUndefined();
  });
});

describe('pickVariant', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="opus",PATHWAY-ID="new-edge-1"',
    'https://66.228.34.118:19444/live/3001/stream.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="opus",PATHWAY-ID="new-edge-2"',
    'stream.m3u8',
  ].join('\n');

  it("follows the edge's own variant, not a sibling's IP URL listed first", () => {
    const vs = parseMultivariant(text);
    expect(vs.map((v) => v.pathwayId)).toEqual(['new-edge-1', 'new-edge-2']);
    expect(pickVariant(vs, 'https://new-edge-2.wvx.ntc.wavey.io:19444/live/3001/master.m3u8')?.pathwayId).toBe('new-edge-2');
  });

  it('falls back to the first variant', () => {
    const vs = parseMultivariant('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://a.example/x.m3u8');
    expect(pickVariant(vs, 'https://c.example/m.m3u8')?.uri).toBe('https://a.example/x.m3u8');
  });
});
