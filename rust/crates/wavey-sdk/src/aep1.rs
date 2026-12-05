//! Needletail AEP1 audio-epoch datagram parser and encoder.
//!
//! Byte-for-byte compatible with `@wavey/listener`'s `aep1/datagram.ts` and
//! Needletail edges over WebTransport (`WAVEY-AUDIO-EPOCH/2`) and UDP.

use serde::{Deserialize, Serialize};

use crate::error::Aep1Error;

pub const AEP1_MAGIC: &[u8; 4] = b"AEP1";
pub const RQD2_MAGIC: &[u8; 4] = b"RQD2";
pub const RQD2_HEADER_LEN: usize = 32;
pub const MAE1_MAGIC: &[u8; 4] = b"MAE1";
pub const MAE1_HEADER_LEN: usize = 72;
pub const FLAG_PACKET_CRC32: u8 = 1;
pub const FLAG_AUDIO_SESSION_ID: u8 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum AudioPayloadKind {
    Pcm = 1,
    Opus = 2,
    Flac = 3,
    SoundKitV2 = 4,
}

impl TryFrom<u8> for AudioPayloadKind {
    type Error = Aep1Error;
    fn try_from(v: u8) -> Result<Self, Self::Error> {
        match v {
            1 => Ok(Self::Pcm),
            2 => Ok(Self::Opus),
            3 => Ok(Self::Flac),
            4 => Ok(Self::SoundKitV2),
            _ => Err(Aep1Error(format!("unknown AEP1 payload kind {v}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum AudioSampleFormat {
    Unspecified = 0,
    S16Le = 1,
    S24Le = 2,
    S32Le = 3,
    F32Le = 4,
}

impl TryFrom<u8> for AudioSampleFormat {
    type Error = Aep1Error;
    fn try_from(v: u8) -> Result<Self, Self::Error> {
        match v {
            0 => Ok(Self::Unspecified),
            1 => Ok(Self::S16Le),
            2 => Ok(Self::S24Le),
            3 => Ok(Self::S32Le),
            4 => Ok(Self::F32Le),
            _ => Err(Aep1Error(format!("unknown AEP1 sample format {v}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rqd2Header {
    pub flags: u8,
    pub block_id: u32,
    pub transfer_length: u32,
    pub packet_sequence: u32,
    pub source_symbols: u16,
    pub symbol_size: u16,
    pub payload_len: u32,
    pub crc32: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mae1Header {
    pub payload_kind: AudioPayloadKind,
    pub sample_format: AudioSampleFormat,
    pub flags: u8,
    /// u64 session ID as a decimal string (safe for JS/WASM interop).
    pub session_id: String,
    pub config_generation: u32,
    pub sample_rate: u32,
    pub frame_count: u32,
    pub epoch_id: u64,
    pub pts_samples: u64,
    pub group_id: u16,
    pub group_index: u16,
    pub group_count: u16,
    pub channel_start: u16,
    pub channel_count: u16,
    pub fragment_index: u16,
    pub fragment_count: u16,
    pub source_index: u16,
    pub source_count: u16,
    pub payload_len: u16,
    pub payload_offset: u32,
    pub group_payload_len: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "snake_case")]
pub enum Aep1Datagram {
    Source {
        #[serde(skip_serializing_if = "Option::is_none")]
        stream_prefix: Option<u64>,
        fec: Rqd2Header,
        esi: u32,
        shard: Mae1Header,
        payload: Vec<u8>,
    },
    Repair {
        #[serde(skip_serializing_if = "Option::is_none")]
        stream_prefix: Option<u64>,
        fec: Rqd2Header,
        esi: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        symbol: Vec<u8>,
    },
}

/// Parses an AEP1 datagram, optionally verifying the RQD2 CRC-32 checksum.
pub fn parse_aep1(datagram: &[u8], verify_crc: bool) -> Result<Aep1Datagram, Aep1Error> {
    let (mut at, stream_prefix) = if datagram.len() >= 4 && &datagram[0..4] == AEP1_MAGIC {
        (0usize, None)
    } else if datagram.len() >= 12 && &datagram[8..12] == AEP1_MAGIC {
        let prefix = u64::from_be_bytes(datagram[0..8].try_into().unwrap());
        (8usize, Some(prefix))
    } else {
        return Err(Aep1Error("not an AEP1 datagram".into()));
    };

    at += 4;
    let fec = parse_rqd2_header(datagram, at)?;
    let body_start = at + RQD2_HEADER_LEN;
    let trailer = if (fec.flags & FLAG_AUDIO_SESSION_ID) != 0 {
        8usize
    } else {
        0usize
    };
    let expected_remaining = fec.payload_len as usize + trailer;
    if datagram.len() - body_start != expected_remaining {
        return Err(Aep1Error(format!(
            "RQD2 payload is {} bytes, header says {}",
            datagram.len() - body_start,
            expected_remaining
        )));
    }

    if verify_crc && (fec.flags & FLAG_PACKET_CRC32) != 0 {
        let mut h = crc32fast::Hasher::new();
        h.update(&datagram[at..at + RQD2_HEADER_LEN - 4]);
        h.update(&datagram[body_start..]);
        let actual = h.finalize();
        if actual != fec.crc32 {
            return Err(Aep1Error("RQD2 packet fails its CRC-32".into()));
        }
    }

    if fec.payload_len < 4 {
        return Err(Aep1Error("RaptorQ packet is truncated".into()));
    }
    let sbn = datagram[body_start];
    if sbn != 0 {
        return Err(Aep1Error(format!(
            "RaptorQ source block {sbn} is not supported (one block per epoch)"
        )));
    }
    let esi = ((datagram[body_start + 1] as u32) << 16)
        | ((datagram[body_start + 2] as u32) << 8)
        | (datagram[body_start + 3] as u32);
    let symbol = &datagram[body_start + 4..body_start + fec.payload_len as usize];

    if esi < fec.source_symbols as u32 {
        let shard = parse_mae1_header(symbol)?;
        if shard.source_index as u32 != esi || shard.source_count != fec.source_symbols {
            return Err(Aep1Error(
                "MAE1 source identity does not match its RaptorQ packet".into(),
            ));
        }
        let payload = symbol[MAE1_HEADER_LEN..MAE1_HEADER_LEN + shard.payload_len as usize].to_vec();
        Ok(Aep1Datagram::Source {
            stream_prefix,
            fec,
            esi,
            shard,
            payload,
        })
    } else {
        let session_id = if trailer == 8 {
            let off = body_start + fec.payload_len as usize;
            Some(u64::from_le_bytes(datagram[off..off + 8].try_into().unwrap()).to_string())
        } else {
            None
        };
        Ok(Aep1Datagram::Repair {
            stream_prefix,
            fec,
            esi,
            session_id,
            symbol: symbol.to_vec(),
        })
    }
}

pub fn parse_rqd2_header(bytes: &[u8], at: usize) -> Result<Rqd2Header, Aep1Error> {
    if bytes.len().saturating_sub(at) < RQD2_HEADER_LEN {
        return Err(Aep1Error("RQD2 header is truncated".into()));
    }
    if &bytes[at..at + 4] != RQD2_MAGIC {
        return Err(Aep1Error("not an RQD2 datagram".into()));
    }
    if bytes[at + 4] != 2 {
        return Err(Aep1Error(format!(
            "unsupported RQD2 version {}",
            bytes[at + 4]
        )));
    }
    if bytes[at + 5] as usize != RQD2_HEADER_LEN {
        return Err(Aep1Error("unsupported RQD2 header length".into()));
    }
    if bytes[at + 6] != 1 {
        return Err(Aep1Error("RQD2 packet is not RaptorQ".into()));
    }
    Ok(Rqd2Header {
        flags: bytes[at + 7],
        block_id: u32_le(bytes, at + 8),
        transfer_length: u32_le(bytes, at + 12),
        packet_sequence: u32_le(bytes, at + 16),
        source_symbols: u16_le(bytes, at + 20),
        symbol_size: u16_le(bytes, at + 22),
        payload_len: u32_le(bytes, at + 24),
        crc32: u32_le(bytes, at + 28),
    })
}

pub fn parse_mae1_header(symbol: &[u8]) -> Result<Mae1Header, Aep1Error> {
    if symbol.len() < MAE1_HEADER_LEN {
        return Err(Aep1Error("MAE1 shard is truncated".into()));
    }
    if &symbol[0..4] != MAE1_MAGIC {
        return Err(Aep1Error("source symbol is not an MAE1 shard".into()));
    }
    if symbol[4] != 1 {
        return Err(Aep1Error(format!(
            "unsupported MAE1 version {}",
            symbol[4]
        )));
    }
    let payload_kind = AudioPayloadKind::try_from(symbol[5])?;
    let sample_format = AudioSampleFormat::try_from(symbol[6])?;
    let h = Mae1Header {
        payload_kind,
        sample_format,
        flags: symbol[7],
        session_id: u64_le(symbol, 8).to_string(),
        config_generation: u32_le(symbol, 16),
        frame_count: u32_le(symbol, 20),
        epoch_id: u64_le(symbol, 24),
        pts_samples: u64_le(symbol, 32),
        group_id: u16_le(symbol, 40),
        group_index: u16_le(symbol, 42),
        group_count: u16_le(symbol, 44),
        channel_start: u16_le(symbol, 46),
        channel_count: u16_le(symbol, 48),
        fragment_index: u16_le(symbol, 50),
        fragment_count: u16_le(symbol, 52),
        source_index: u16_le(symbol, 54),
        source_count: u16_le(symbol, 56),
        payload_len: u16_le(symbol, 58),
        payload_offset: u32_le(symbol, 60),
        group_payload_len: u32_le(symbol, 64),
        sample_rate: u32_le(symbol, 68),
    };
    if h.frame_count == 0 || h.sample_rate == 0 {
        return Err(Aep1Error("MAE1 shard has no frames or rate".into()));
    }
    if h.group_count == 0 || h.group_index >= h.group_count {
        return Err(Aep1Error("MAE1 group index out of range".into()));
    }
    if h.fragment_count == 0 || h.fragment_index >= h.fragment_count {
        return Err(Aep1Error("MAE1 fragment index out of range".into()));
    }
    if h.payload_offset + h.payload_len as u32 > h.group_payload_len {
        return Err(Aep1Error("MAE1 payload range exceeds its group".into()));
    }
    if MAE1_HEADER_LEN + h.payload_len as usize > symbol.len() {
        return Err(Aep1Error("MAE1 payload exceeds its symbol".into()));
    }
    Ok(h)
}

/// Encodes a systematic AEP1 source datagram (MAE1 header + payload + RQD2 CRC-32).
pub fn encode_source_datagram(
    shard: &Mae1Header,
    payload: &[u8],
    symbol_size: usize,
    block_id: u32,
    packet_sequence: Option<u32>,
    stream_prefix: Option<u64>,
) -> Result<Vec<u8>, Aep1Error> {
    if MAE1_HEADER_LEN + payload.len() > symbol_size {
        return Err(Aep1Error("MAE1 header + payload exceeds symbol_size".into()));
    }
    let session_u64: u64 = shard
        .session_id
        .parse()
        .map_err(|_| Aep1Error("session_id must be a decimal u64".into()))?;
    let mut symbol = vec![0u8; symbol_size];
    symbol[0..4].copy_from_slice(MAE1_MAGIC);
    symbol[4] = 1;
    symbol[5] = shard.payload_kind as u8;
    symbol[6] = shard.sample_format as u8;
    symbol[7] = shard.flags;
    symbol[8..16].copy_from_slice(&session_u64.to_le_bytes());
    symbol[16..20].copy_from_slice(&shard.config_generation.to_le_bytes());
    symbol[20..24].copy_from_slice(&shard.frame_count.to_le_bytes());
    symbol[24..32].copy_from_slice(&shard.epoch_id.to_le_bytes());
    symbol[32..40].copy_from_slice(&shard.pts_samples.to_le_bytes());
    symbol[40..42].copy_from_slice(&shard.group_id.to_le_bytes());
    symbol[42..44].copy_from_slice(&shard.group_index.to_le_bytes());
    symbol[44..46].copy_from_slice(&shard.group_count.to_le_bytes());
    symbol[46..48].copy_from_slice(&shard.channel_start.to_le_bytes());
    symbol[48..50].copy_from_slice(&shard.channel_count.to_le_bytes());
    symbol[50..52].copy_from_slice(&shard.fragment_index.to_le_bytes());
    symbol[52..54].copy_from_slice(&shard.fragment_count.to_le_bytes());
    symbol[54..56].copy_from_slice(&shard.source_index.to_le_bytes());
    symbol[56..58].copy_from_slice(&shard.source_count.to_le_bytes());
    symbol[58..60].copy_from_slice(&(payload.len() as u16).to_le_bytes());
    symbol[60..64].copy_from_slice(&shard.payload_offset.to_le_bytes());
    symbol[64..68].copy_from_slice(&shard.group_payload_len.to_le_bytes());
    symbol[68..72].copy_from_slice(&shard.sample_rate.to_le_bytes());
    symbol[MAE1_HEADER_LEN..MAE1_HEADER_LEN + payload.len()].copy_from_slice(payload);

    Ok(frame_rqd2(
        block_id,
        packet_sequence.unwrap_or(shard.source_index as u32),
        shard.source_index as u32,
        shard.source_count,
        &symbol,
        0,
        stream_prefix,
        None,
    ))
}

/// Encodes a WebTransport subscription datagram (`WAVEY-AUDIO-EPOCH/2 ...` or `/1`).
pub fn subscription_message(session_id: Option<&str>, ticket: Option<&str>) -> Vec<u8> {
    let valid_session = session_id.filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
    let valid_ticket = ticket.filter(|t| !t.is_empty());
    let text = match (valid_session, valid_ticket) {
        (Some(s), Some(t)) => format!("WAVEY-AUDIO-EPOCH/2 {s} {t}"),
        (Some(s), None) => format!("WAVEY-AUDIO-EPOCH/2 {s}"),
        (None, Some(t)) => format!("WAVEY-AUDIO-EPOCH/2 0 {t}"),
        (None, None) => "WAVEY-AUDIO-EPOCH/1".to_string(),
    };
    text.into_bytes()
}

/// Computes publisher wall-clock timestamp (Unix ms) when `session_id` is a Unix-ns start time.
pub fn epoch_published_unix_ms(session_id: &str, pts_samples: u64, sample_rate: u32) -> Option<u64> {
    if sample_rate == 0 {
        return None;
    }
    let ns: u128 = session_id.parse().ok()?;
    const LO: u128 = 1_577_836_800_000_000_000; // 2020-01-01
    const HI: u128 = 4_102_444_800_000_000_000; // 2100-01-01
    if !(LO..=HI).contains(&ns) {
        return None;
    }
    let ms = ns / 1_000_000 + (pts_samples as u128 * 1000) / sample_rate as u128;
    u64::try_from(ms).ok()
}

#[allow(clippy::too_many_arguments)]
fn frame_rqd2(
    block_id: u32,
    packet_sequence: u32,
    esi: u32,
    source_count: u16,
    symbol: &[u8],
    extra_flags: u8,
    stream_prefix: Option<u64>,
    trailer_session: Option<u64>,
) -> Vec<u8> {
    let prefix_len = if stream_prefix.is_some() { 8 } else { 0 };
    let payload_len = 4 + symbol.len();
    let trailer_len = if (extra_flags & FLAG_AUDIO_SESSION_ID) != 0 { 8 } else { 0 };
    let mut out = vec![0u8; prefix_len + 4 + RQD2_HEADER_LEN + payload_len + trailer_len];

    if let Some(p) = stream_prefix {
        out[0..8].copy_from_slice(&p.to_be_bytes());
    }
    let at = prefix_len;
    out[at..at + 4].copy_from_slice(AEP1_MAGIC);
    let h = at + 4;
    out[h..h + 4].copy_from_slice(RQD2_MAGIC);
    out[h + 4] = 2;
    out[h + 5] = RQD2_HEADER_LEN as u8;
    out[h + 6] = 1;
    out[h + 7] = FLAG_PACKET_CRC32 | extra_flags;
    out[h + 8..h + 12].copy_from_slice(&block_id.to_le_bytes());
    out[h + 12..h + 16].copy_from_slice(&((source_count as u32) * (symbol.len() as u32)).to_le_bytes());
    out[h + 16..h + 20].copy_from_slice(&packet_sequence.to_le_bytes());
    out[h + 20..h + 22].copy_from_slice(&source_count.to_le_bytes());
    out[h + 22..h + 24].copy_from_slice(&(symbol.len() as u16).to_le_bytes());
    out[h + 24..h + 28].copy_from_slice(&(payload_len as u32).to_le_bytes());

    let body = h + RQD2_HEADER_LEN;
    out[body] = 0;
    out[body + 1] = ((esi >> 16) & 0xff) as u8;
    out[body + 2] = ((esi >> 8) & 0xff) as u8;
    out[body + 3] = (esi & 0xff) as u8;
    out[body + 4..body + 4 + symbol.len()].copy_from_slice(symbol);
    if trailer_len == 8 {
        let s = trailer_session.unwrap_or(0);
        out[body + payload_len..body + payload_len + 8].copy_from_slice(&s.to_le_bytes());
    }

    let mut hasher = crc32fast::Hasher::new();
    hasher.update(&out[h..h + 28]);
    hasher.update(&out[body..]);
    let crc = hasher.finalize();
    out[h + 28..h + 32].copy_from_slice(&crc.to_le_bytes());
    out
}

fn u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn u64_le(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off],
        b[off + 1],
        b[off + 2],
        b[off + 3],
        b[off + 4],
        b[off + 5],
        b[off + 6],
        b[off + 7],
    ])
}
