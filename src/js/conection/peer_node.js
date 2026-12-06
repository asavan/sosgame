import {fromTransport, createSplitter} from "./channel.js";

export function createPeerNode(wsTransport = null, logger = console, sessionId = crypto.randomUUID()) {
    const gameSplitter = createSplitter(logger);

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
