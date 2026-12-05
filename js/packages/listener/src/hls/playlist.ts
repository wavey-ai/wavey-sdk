// LL-HLS playlist parsing (RFC 8216bis) for the playlists Needletail edges
// serve at /live/<stream>/stream.m3u8: parts named part<N>.bin (opaque) or
// part<N>.mp4 (fMP4), GAP=YES parts, a PRELOAD-HINT for the next part,
// PROGRAM-DATE-TIME from the publisher's clock, and blocking reload
// (_HLS_msn/_HLS_part). Generic LL-HLS (p<N>.mp4, s<N>.mp4 byte ranges) also parses.

export type MediaKind = 'fmp4' | 'opaque' | 'ts' | 'unknown';

export interface PlaylistPart {
  uri: string;
  /** Seconds. */
  duration: number;
  gap: boolean;
  independent: boolean;
  /** Media sequence number of the segment the part belongs to. */
  msn: number;
  /** Index of the part within its segment. */
  partIndex: number;
  /** N of part<N>.ext / p<N>.ext: the edge's global part sequence. */
  sequence?: number;
  /** Publisher wall clock of the part's first sample (Unix ms), from PROGRAM-DATE-TIME. */
  programTimeMs?: number;
  byteRange?: { length: number; offset?: number };
}

export interface PlaylistSegment {
  uri: string;
  duration: number;
  msn: number;
  gap: boolean;
  programTimeMs?: number;
}

export interface MediaPlaylist {
  version?: number;
  targetDuration?: number;
  mediaSequence: number;
  partTarget?: number;
  canBlockReload: boolean;
  partHoldBack?: number;
  holdBack?: number;
  mapUri?: string;
  segments: PlaylistSegment[];
  parts: PlaylistPart[];
  preloadHint?: { uri: string; sequence?: number };
  endList: boolean;
  mediaKind: MediaKind;
  /** The position to ask a blocking reload for: the part after the last one listed. */
  next: { msn: number; part: number };
}

export class PlaylistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaylistError';
  }
}

/** Attribute list parsing: KEY=VALUE pairs, quoted strings may hold commas. */
export function parseAttributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  for (const m of text.matchAll(re)) {
    const key = m[1] as string;
    const raw = m[2] as string;
    out[key] = raw.startsWith('"') ? raw.slice(1, -1) : raw;
  }
  return out;
}

export function partSequenceOf(uri: string): number | undefined {
  const m = /(?:^|\/)(?:part|p)(\d+)\.(?:bin|mp4|m4s|ts)(?:$|\?)/.exec(uri);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : undefined;
}

export function mediaKindOf(uri: string | undefined, hasMap: boolean): MediaKind {
  if (uri?.includes('.bin')) return 'opaque';
  if (uri && /\.(mp4|m4s)(\?|$)/.test(uri)) return 'fmp4';
  if (uri?.includes('.ts')) return 'ts';
  return hasMap ? 'fmp4' : 'unknown';
}

function seconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function isMultivariant(text: string): boolean {
  return text.includes('#EXT-X-STREAM-INF');
}

export interface Variant {
  uri: string;
  bandwidth?: number;
  codecs?: string;
  /** Content-steering pathway (on Wavey edges, the serving node's name). */
  pathwayId?: string;
}

/**
 * The variant to follow from a multivariant playlist fetched at `playlistUrl`: the one served by
 * the same edge (same origin once resolved, which a relative URI always is), else the first.
 * Edges list their siblings' content-steering pathways as absolute IP URLs, whose certificates
 * do not name the IP; following the first variant could land on another edge's address.
 */
export function pickVariant(variants: Variant[], playlistUrl: string): Variant | undefined {
  let origin: string | null = null;
  try {
    origin = new URL(playlistUrl).origin;
  } catch {
    origin = null;
  }
  const own = variants.find((v) => {
    try {
      return new URL(v.uri, playlistUrl).origin === origin;
    } catch {
      return false;
    }
  });
  return own ?? variants[0];
}

export function parseMultivariant(text: string): Variant[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants: Variant[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
    let j = i + 1;
    while (j < lines.length && ((lines[j] as string) === '' || (lines[j] as string).startsWith('#'))) j += 1;
    const uri = lines[j];
    if (uri) {
      const bandwidth = seconds(attrs['BANDWIDTH']);
      variants.push({
        uri,
        ...(bandwidth !== undefined ? { bandwidth } : {}),
        ...(attrs['CODECS'] !== undefined ? { codecs: attrs['CODECS'] } : {}),
        ...(attrs['PATHWAY-ID'] !== undefined ? { pathwayId: attrs['PATHWAY-ID'] } : {}),
      });
    }
    i = j;
  }
  return variants;
}

export function parseMediaPlaylist(text: string): MediaPlaylist {
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.trim().startsWith('#EXTM3U')) throw new PlaylistError('not an M3U8 playlist (no #EXTM3U)');
  const pl: MediaPlaylist = {
    mediaSequence: 0,
    canBlockReload: false,
    segments: [],
    parts: [],
    endList: false,
    mediaKind: 'unknown',
    next: { msn: 0, part: 0 },
  };
  let msn: number | undefined;
  let segmentStartMs: number | undefined;
  let partOffsetS = 0;
  let partIndex = 0;
  let pendingExtinf: number | undefined;
  let pendingGap = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '') continue;
    const colon = line.indexOf(':');
    const tag = colon > 0 ? line.slice(0, colon) : line;
    const value = colon > 0 ? line.slice(colon + 1) : '';
    if (!line.startsWith('#')) {
      // A segment URI closes the segment.
      if (msn === undefined) msn = pl.mediaSequence;
      const duration = pendingExtinf ?? 0;
      pl.segments.push({
        uri: line,
        duration,
        msn,
        gap: pendingGap,
        ...(segmentStartMs !== undefined ? { programTimeMs: segmentStartMs } : {}),
      });
      // Listed parts date the next segment exactly; otherwise its EXTINF does.
      if (segmentStartMs !== undefined) segmentStartMs += (partIndex > 0 ? partOffsetS : duration) * 1000;
      msn += 1;
      partOffsetS = 0;
      partIndex = 0;
      pendingExtinf = undefined;
      pendingGap = false;
      continue;
    }
    switch (tag) {
      case '#EXT-X-VERSION':
        pl.version = Number(value);
        break;
      case '#EXT-X-TARGETDURATION': {
        const t = seconds(value);
        if (t !== undefined) pl.targetDuration = t;
        break;
      }
      case '#EXT-X-MEDIA-SEQUENCE':
        pl.mediaSequence = Number(value) || 0;
        break;
      case '#EXT-X-PART-INF': {
        const t = seconds(parseAttributes(value)['PART-TARGET']);
        if (t !== undefined) pl.partTarget = t;
        break;
      }
      case '#EXT-X-SERVER-CONTROL': {
        const a = parseAttributes(value);
        pl.canBlockReload = a['CAN-BLOCK-RELOAD'] === 'YES';
        const phb = seconds(a['PART-HOLD-BACK']);
        if (phb !== undefined) pl.partHoldBack = phb;
        const hb = seconds(a['HOLD-BACK']);
        if (hb !== undefined) pl.holdBack = hb;
        break;
      }
      case '#EXT-X-MAP': {
        const uri = parseAttributes(value)['URI'];
        if (uri) pl.mapUri = uri;
        break;
      }
      case '#EXT-X-PROGRAM-DATE-TIME': {
        const t = Date.parse(value);
        if (Number.isFinite(t)) segmentStartMs = t - partOffsetS * 1000;
        break;
      }
      case '#EXTINF':
        pendingExtinf = seconds(value.split(',')[0]) ?? 0;
        break;
      case '#EXT-X-GAP':
        pendingGap = true;
        break;
      case '#EXT-X-PART': {
        if (msn === undefined) msn = pl.mediaSequence;
        const a = parseAttributes(value);
        const uri = a['URI'];
        if (!uri) break;
        const duration = seconds(a['DURATION']) ?? 0;
        const sequence = partSequenceOf(uri);
        let byteRange: PlaylistPart['byteRange'];
        if (a['BYTERANGE']) {
          const [len, off] = a['BYTERANGE'].split('@');
          byteRange = { length: Number(len), ...(off !== undefined ? { offset: Number(off) } : {}) };
        }
        pl.parts.push({
          uri,
          duration,
          gap: a['GAP'] === 'YES',
          independent: a['INDEPENDENT'] === 'YES',
          msn,
          partIndex,
          ...(sequence !== undefined ? { sequence } : {}),
          ...(segmentStartMs !== undefined ? { programTimeMs: segmentStartMs + partOffsetS * 1000 } : {}),
          ...(byteRange ? { byteRange } : {}),
        });
        partOffsetS += duration;
        partIndex += 1;
        break;
      }
      case '#EXT-X-PRELOAD-HINT': {
        const a = parseAttributes(value);
        if (a['TYPE'] === 'PART' && a['URI']) {
          const sequence = partSequenceOf(a['URI']);
          pl.preloadHint = { uri: a['URI'], ...(sequence !== undefined ? { sequence } : {}) };
        }
        break;
      }
      case '#EXT-X-ENDLIST':
        pl.endList = true;
        break;
      default:
        break;
    }
  }
  const openMsn = msn ?? pl.mediaSequence;
  pl.next = { msn: openMsn, part: partIndex };
  const sample = pl.parts.at(-1)?.uri ?? pl.preloadHint?.uri ?? pl.segments.at(-1)?.uri;
  pl.mediaKind = mediaKindOf(sample, pl.mapUri !== undefined);
  return pl;
}

/** The playlist URL with LL-HLS delivery directives for a blocking reload. */
export function blockingReloadUrl(playlistUrl: string, position: { msn: number; part?: number }): string {
  const url = new URL(playlistUrl);
  url.searchParams.set('_HLS_msn', String(position.msn));
  if (position.part !== undefined) url.searchParams.set('_HLS_part', String(position.part));
  return url.toString();
}

/** Seconds of audio a list of parts holds. */
export function partsDuration(parts: readonly PlaylistPart[]): number {
  return parts.reduce((sum, p) => sum + p.duration, 0);
}
