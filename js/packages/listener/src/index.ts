// @wavey/listener: play a Wavey stream in the browser.
// Wavey (wavey.io), powered by Needletail.
//
//   import { connect } from '@wavey/listener';
//   const listener = await connect('https://api.wavey.io', token);
//   listener.on('state', (e) => console.log(e.state));
//   button.onclick = () => listener.play();

import { BRAND } from '@wavey/protocol';

export { connect, Listener, SDK_NAME, SDK_VERSION } from './listener';
export type { ConnectOptions, ListenerEvents, ListenerState, MoveEvent, ResyncEvent, StateEvent } from './listener';
export { ListenerError } from './errors';
export type { ListenerErrorCode } from './errors';
export type { ListenerStatsView } from './stats';
export type { OpusWasmModule } from './decode/opus-wasm';
export type { FecReceiver } from './aep1/receiver';
export type { PcmFormat } from './media/unit';

// Lower-level pieces, for tools and tests (stable but not the main API).
export { parseMediaPlaylist, blockingReloadUrl } from './hls/playlist';
export { parseAep1, subscriptionMessage } from './aep1/datagram';
export { splitSoundKit } from './media/soundkit';
export { chooseLane } from './lane-select';
export { workletSource } from './audio/worklet';

export const POWERED_BY = BRAND.poweredBy;
export const PACKAGE_NAME = '@wavey/listener';
