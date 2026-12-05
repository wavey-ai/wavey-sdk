// Mesh stream ids (av-contrib's AEP1 -> LL-HLS routing, wave 9 kit).
//
// The contributor publishes each AEP1 group as LL-HLS stream
//   base + format offset + group id
// with base = the kit's `daw_hls_base_stream_id` (2001), and the format offset
// 0 for FLAC, 1000 for Opus (standard and Opus Custom), 2000 for PCM
// (av-contrib src/audio_epoch_hls.rs, rendition_stream_id). A publisher sends
// the group id; listeners read the mesh stream id.
import type { Codec } from './api/streams';

export const MESH_BASE_STREAM_ID = 2001;

export function meshFormatOffset(codec: Codec): number {
  switch (codec) {
    case 'flac':
      return 0;
    case 'opus':
    case 'opus-custom':
      return 1000;
    case 'pcm':
      return 2000;
  }
}

/** The LL-HLS stream id the contributor gives AEP1 group `group` of `codec`. */
export function meshStreamIdFor(codec: Codec, group: number): number {
  if (!Number.isInteger(group) || group < 0 || group > 999) throw new RangeError(`group must be 0..999, got ${group}`);
  return MESH_BASE_STREAM_ID + meshFormatOffset(codec) + group;
}

/** The AEP1 group a publisher sends for mesh stream `meshId` of `codec`, or null if it is not one. */
export function groupIdForMesh(codec: Codec, meshId: number | string): number | null {
  const n = Number(meshId);
  if (!Number.isInteger(n)) return null;
  const g = n - MESH_BASE_STREAM_ID - meshFormatOffset(codec);
  return g >= 0 && g <= 999 ? g : null;
}
