// The SoundKit Opus WASM decoder (wavey-ai/soundkit, crate soundkit-opus,
// built with wasm-pack). Its branch opus-custom-1ms decodes 1 ms Opus Custom
// (48-sample frames) as well as standard Opus; older builds take only
// standard Opus and ignore the frame size. This SDK does not bundle it: the
// page passes the loaded module in (see the report for how to build it).

export interface OpusWasmDecodeResult {
  readonly output: Int16Array;
  readonly decodedSize: number;
  free?(): void;
}

export interface OpusWasmDecoder {
  dec_frame(packet: Uint8Array): OpusWasmDecodeResult;
  free?(): void;
}

export interface OpusWasmModule {
  Decoder: {
    new (channels: number, sampleRate: number, frameSize: number): OpusWasmDecoder;
    /** Present in builds from opus-custom-1ms: the Opus Custom constructor. */
    newCustom?(channels: number, frameSize: number): OpusWasmDecoder;
  };
}

/** Standard Opus frames are multiples of 2.5 ms (120 samples at 48 kHz); 48, 64, 72 are Opus Custom. */
export function isOpusCustomFrame(frames: number, sampleRate = 48_000): boolean {
  const unit = (sampleRate * 2.5) / 1000;
  return frames > 0 && frames % unit !== 0;
}

export function wasmSupportsOpusCustom(module: OpusWasmModule | undefined): boolean {
  return typeof module?.Decoder?.newCustom === 'function';
}
