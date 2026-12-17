import { netObj, random, delay } from "netutils";
import { createChannel, pipe, fromTransport } from "./channel.js";
import { withAddressing, withServerFilter, withRecipient } from "./channel_adapters.js";
import { createPeerPool } from "./peer_pool.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, startOfflineClient } from "./offline.js";

function rejectOnAbort(signal) {
    return new Promise((_, reject) => {
        if (signal.aborted) {
            return reject(signal.reason);
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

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

function initServerNetwork({ window, document, settings, myId, qrHandle, mainChan, createDataChannelV2, logger }) {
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

async function connectOnlineClient({
    mainChan, settings, createDataChannelV2,
    logger, signal = null,
    onWsConnected = null }) {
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
    const rtcReadyPromise = rtc.join().then((res) => {
        serverSessionId = res.serverId ?? null;
        return res.ready();
    });
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        clientSessionId: sessionId,
        getPeerChan: () => peerChan,
        getServerSessionId: () => serverSessionId,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
    };
}

async function initClientNetwork(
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

    if (hasMainChan) {
        if (shouldKeepWs()) {
            const wsLobbyChan = createChannel({ logger });
            const wsLobbyTarget = getServerSessionId?.()
                ? withRecipient(mainChan.channel("lobby"), getServerSessionId())
                : mainChan.channel("lobby");
            pipe(wsLobbyChan, wsLobbyTarget);

            wsGameChan = createChannel({ logger });
            pipe(wsGameChan, mainChan.channel("game"));

            peers.addShared("ws", createWsBridge(wsLobbyChan, wsGameChan, logger));
        } else {
            mainChan.close?.();
        }
    }

    return {
        peers,
        clientSessionId,
        serverPeerId,
        bindGameServer(serverId) {
            if (wsGameChan && mainChan) {
                const filteredGameChan = withServerFilter(createChannel({ logger }), serverId, logger);
                pipe(filteredGameChan, mainChan.channel("game"));
                wsGameChan.setSender({ send: (data) => filteredGameChan.send(data) });
                filteredGameChan.setCallback((data) => wsGameChan.call(data));
            }
        },
    };
}

export async function initGameNetwork(params) {
    const { window, settings, jsonSocketChan, createDataChannelV2, logger } = params;
    const mode = settings.mode ?? "auto";

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    const mainChan = socketUrl ? fromTransport(jsonSocketChan(socketUrl, logger), logger) : null;
    const sharedParams = { ...params, mainChan, createDataChannelV2 };

    if (mode === "server") {
        return { role: "server", ...initServerNetwork(sharedParams) };
    }

    if (mode === "client") {
        return { role: "client", ...(await initClientNetwork(sharedParams)) };
    }

    const timeout = settings.wsTimeout ?? 2000;
    const signal = AbortSignal.timeout(timeout);

    try {
        const clientNet = await Promise.race([
            initClientNetwork(sharedParams, signal),
            rejectOnAbort(signal),
        ]);
        return { role: "client", ...clientNet };
    } catch (err) {
        logger.log(`Auto-connect as client failed (${err.message}), switching to server`);
        return { role: "server", ...initServerNetwork(sharedParams) };
    }
}
