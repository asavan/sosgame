import { netObj, random, delay } from "netutils";
import { createChannel, pipe, fromTransport } from "./channel.js";
import { withAddressing, withRecipient } from "./channel_adapters.js";
import { createPeerPool } from "./peer_pool.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, startOfflineClient } from "./offline.js";

function createWsBridge(lobbyChan, gameChan, logger) {
    const wsRootChan = createChannel({ logger });
    lobbyChan.setCallback((data) => wsRootChan.call({ lobby: data }));
    gameChan.setCallback((data) => wsRootChan.call({ game: data }));

    wsRootChan.setSender({
        send(data) {
            if (data?.lobby !== undefined) {
                return lobbyChan.send(data.lobby);
            }
            if (data?.game !== undefined) {
                return gameChan.send(data.game);
            }
        },
    });

    return wsRootChan;
}

export function createMainChannel({ window, settings, jsonSocketChan, logger }) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    return socketUrl ? fromTransport(jsonSocketChan(socketUrl, logger), logger) : null;
}

export function initServerNetwork({ window, document, settings,
    myId, qrHandle, mainChan, createDataChannelV2, logger }) {
    const sessionId = random.makeId(8, Math.random);
    const peers = createPeerPool(logger);
    let hasActiveOfflineSlots = false;

    const onPeerConnected = (peerId, rtcTransport) => {
        const peerChan = fromTransport(rtcTransport, logger);
        peerChan.onClose(() => {
            logger.log(`RTC peer ${peerId} closed, removing from PeerPool`);
            peers.remove(peerId);
        });
        peers.add(peerId, peerChan, {
            close: () => peerChan.close?.(),
        });
    };

    const syncOnlineQr = () => {
        if (!mainChan) {
            qrHandle.reset();
            return;
        }
        mainChan.ready()
            .then(() => {
                if (mainChan && !hasActiveOfflineSlots) {
                    qrHandle.set(netObj.getHostUrl(settings, window.location));
                }
            })
            .catch(() => qrHandle.reset());
    };

    if (mainChan) {
        bindWebRtc(mainChan.channel("network"), {
            sessionId,
            createDataChannelV2,
            logger,
            onPeerConnected,
        });

        const wsLobbyChan = withAddressing(createChannel({ logger }), sessionId, logger);
        pipe(wsLobbyChan, mainChan.channel("lobby"));

        const wsGameChan = withAddressing(createChannel({ logger }), myId, logger);
        pipe(wsGameChan, mainChan.channel("game"));

        peers.addShared("ws", createWsBridge(wsLobbyChan, wsGameChan, logger));
    }

    const offlineSlot = createOfflineSlotManager({
        window,
        document,
        settings,
        qrHandle,
        createDataChannelV2,
        logger,
        onPeerConnected,
        onAllSlotsClosed: () => {
            hasActiveOfflineSlots = false;
            syncOnlineQr();
        },
    });

    const openOfflineSlot = () => {
        hasActiveOfflineSlots = true;
        return offlineSlot.openSlot();
    };

    syncOnlineQr();

    return {
        peers,
        sessionId,
        offlineSlot: {
            ...offlineSlot,
            openSlot: openOfflineSlot,
        },
    };
}

async function connectOnlineClient({ mainChan, settings, createDataChannelV2,
    logger, signal = null, onWsConnected = null }) {
    if (!mainChan) {
        throw new Error("NO_MAIN_CHAN_FOR_CLIENT");
    }

    await mainChan.ready();
    signal?.throwIfAborted();
    onWsConnected?.();

    const sessionId = random.makeId(8, Math.random);
    let peerChan = null;

    const networkChan = mainChan.channel("network");
    const rtc = bindWebRtc(networkChan, {
        sessionId,
        createDataChannelV2,
        logger,
        onPeerConnected: (peerId, rtcTransport) => {
            if (signal?.aborted) {
                rtcTransport.close?.();
                return;
            }
            peerChan = fromTransport(rtcTransport, logger);
            rtc.destroy();
        },
    });

    signal?.addEventListener("abort", () => rtc.destroy(), { once: true });

    let serverSessionId = null;
    const rtcJoinPromise = rtc.join().then((res) => {
        serverSessionId = res.serverId ?? null;
        return res;
    });
    const rtcReadyPromise = rtcJoinPromise.then((res) => res.ready());
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    await rtcJoinPromise;
    signal?.throwIfAborted();

    return {
        clientSessionId: sessionId,
        getPeerChan: () => peerChan,
        getServerSessionId: () => serverSessionId,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
    };
}

export async function initClientNetwork(
    { window, document, settings, qrHandle, mainChan, createDataChannelV2, logger },
    signal = null,
) {
    signal?.throwIfAborted();

    let connection;
    if (settings.webrtc) {
        const offlineClient = startOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            createDataChannelV2,
            logger,
        });

        signal?.addEventListener("abort", () => offlineClient.cancel(), { once: true });

        const offlineFlow = offlineClient.ready().then((rtcTransport) => {
            const peerChan = fromTransport(rtcTransport, logger);
            return {
                hasMainChan: false,
                clientSessionId: random.makeId(8, Math.random),
                getPeerChan: () => peerChan,
                getServerSessionId: () => null,
                waitRtcHeadStart: () => Promise.resolve(),
                shouldKeepWs: () => false,
            };
        });

        const wsFlow = connectOnlineClient({
            mainChan,
            settings,
            createDataChannelV2,
            logger,
            signal,
            onWsConnected: () => offlineClient.cancel(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ mainChan, settings, createDataChannelV2, logger, signal });
        connection = { ...res, hasMainChan: true };
    }

    signal?.throwIfAborted();

    const { hasMainChan, clientSessionId, getPeerChan,
        getServerSessionId, waitRtcHeadStart, shouldKeepWs } = connection;

    if (hasMainChan) {
        await waitRtcHeadStart();
        signal?.throwIfAborted();
    }

    const peers = createPeerPool(logger);
    const peerChan = getPeerChan();
    const serverPeerId = getServerSessionId?.() ?? "server";

    if (peerChan) {
        peerChan.onClose(() => {
            logger.log(`Server RTC channel (${serverPeerId}) closed, removing from PeerPool`);
            peers.remove(serverPeerId);
        });
        peers.add(serverPeerId, peerChan, {
            close: () => peerChan.close?.(),
        });
    }

    let wsGameChan = null;

    if (hasMainChan && shouldKeepWs()) {
        const wsLobbyChan = createChannel({ logger });
        const wsLobbyTarget = getServerSessionId?.()
            ? withRecipient(mainChan.channel("lobby"), getServerSessionId())
            : mainChan.channel("lobby");
        pipe(wsLobbyChan, wsLobbyTarget);

        wsGameChan = createChannel({ logger });
        peers.addShared("ws", createWsBridge(wsLobbyChan, wsGameChan, logger));
    }

    signal?.addEventListener("abort", () => peers.clear(), { once: true });

    return {
        peers,
        clientSessionId,
        serverPeerId,
        wsGameChan,
        mainChan,
        shouldCloseMainChan: hasMainChan && !shouldKeepWs(),
    };
}
