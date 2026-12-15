import {fromTransport, createSplitter} from "./channel.js";

function createRtcChannelName(peerId) {
    return `rtc-${peerId}`;
}

export function createPeerNode(logger = console) {
    const gameSplitter = createSplitter(logger);

    function attachRtc(peerId, rtcTransport) {
        const rtcChan = fromTransport(rtcTransport, logger);
        gameSplitter.add(createRtcChannelName(peerId), rtcChan);
        return rtcChan;
    }

    function detachRtc(peerId) {
        gameSplitter.remove(createRtcChannelName(peerId));
    }

    return {
        gameSplitter,
        attachRtc,
        detachRtc,
    };
}
