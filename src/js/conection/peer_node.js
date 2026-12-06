import {fromTransport, createSplitter} from "./channel.js";
import {withIdempotency} from "./channel_adapters.js";

export function createPeerNode(wsTransport = null, logger = console, sessionId = crypto.randomUUID()) {
    const gameSplitter = withIdempotency(createSplitter(logger));

    const mainChan = wsTransport ? fromTransport(wsTransport) : null;

    function attachRtc(peerId, rtcTransport) {
        gameSplitter.add(peerId, fromTransport(rtcTransport));
    }

    return {
        sessionId,
        mainChan,
        gameSplitter,
        attachRtc,
    };
}
