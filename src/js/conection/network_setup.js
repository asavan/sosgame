import { netObj, random, delayReject, delay } from "netutils";
import { createChannel, pipe, fromTransport, createSplitter } from "./channel.js";
import { withAddressing, withServerFilter, withIdempotency } from "./channel_adapters.js";
import { jsonSocketChan } from "./websocket_chan.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, startOfflineClient } from "./offline.js";

function createRtcLobbyBranchName(peerId) {
    return `rtc-${peerId}`;
}

function createRtcGameBranchName(playerId, peerId) {
    return `rtc-${playerId}-${peerId}`;
}

function createGameChannel(gameSplitter, logger) {
    const chan = withIdempotency(
        createChannel({ ordered: true, logger }),
        () => random.makeId(8, Math.random),
        1000,
        logger,
    );
    pipe(chan, gameSplitter, logger);
    return chan;
}

function initServerNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }) {
    const sessionId = random.makeId(8, Math.random);
    const lobbySplitter = createSplitter(logger);
    const gameSplitter = createSplitter(logger);
    const pendingPeers = new Map();
    const rtcPlayers = new Set();
    let hasActiveOfflineSlots = false;

    const onPeerConnected = (peerId, rtcTransport) => {
        const peerChan = fromTransport(rtcTransport, logger);
        pendingPeers.set(peerId, peerChan);
        lobbySplitter.add(createRtcLobbyBranchName(peerId), peerChan.channel("lobby"));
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
            logger,
            onPeerConnected,
        });
        lobbySplitter.add("ws", withAddressing(mainChan.channel("lobby"), myId, logger));
    }

    const offlineSlot = createOfflineSlotManager({
        window,
        document,
        settings,
        qrHandle,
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
        lobbySplitter,
        gameChan: createGameChannel(gameSplitter, logger),
        acceptPlayer(playerId) {
            if (pendingPeers.size === 0) {
                return;
            }

            for (const [peerId, peerChan] of pendingPeers.entries()) {
                gameSplitter.add(createRtcGameBranchName(playerId, peerId), peerChan);
                pendingPeers.delete(peerId);
            }
            rtcPlayers.add(playerId);
        },
        finalizeLobbyPlayers(playerIds) {
            const hasNonRtcPlayers = playerIds.some((id) => id !== myId && !rtcPlayers.has(id));
            if (mainChan && hasNonRtcPlayers) {
                gameSplitter.add("ws", withAddressing(mainChan.channel("game"), myId, logger));
            }
        },
        rejectExcessPeers() {
            for (const [peerId, peerChan] of pendingPeers.entries()) {
                lobbySplitter.remove(createRtcLobbyBranchName(peerId));
                peerChan.close?.();
                pendingPeers.delete(peerId);
            }
        },
        offlineSlot: {
            ...offlineSlot,
            openSlot: openOfflineSlot,
        },
    };
}

async function connectOnlineClient({ mainChan, settings, logger, cleanup, onWsConnected = null }) {
    if (!mainChan) {
        throw new Error("NO_MAIN_CHAN_FOR_CLIENT");
    }

    await mainChan.ready();
    onWsConnected?.();

    const sessionId = random.makeId(8, Math.random);
    let peerChan = null;

    const networkChan = mainChan.channel("network");
    const rtc = bindWebRtc(networkChan, {
        sessionId,
        logger,
        onPeerConnected: (peerId, rtcTransport) => {
            peerChan = fromTransport(rtcTransport, logger);
            rtc.destroy();
        },
    });

    cleanup.push(() => rtc.destroy());

    const rtcReadyPromise = rtc.join().then((res) => res.ready());
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        getPeerChan: () => peerChan,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
    };
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }, cleanup = []) {
    let connection;
    if (settings.webrtc) {
        const offlineClient = startOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            logger,
        });

        const offlineFlow = offlineClient.ready().then((rtcTransport) => {
            const peerChan = fromTransport(rtcTransport, logger);
            return {
                hasMainChan: false,
                getPeerChan: () => peerChan,
                waitRtcHeadStart: () => Promise.resolve(),
                shouldKeepWs: () => false,
            };
        });

        const wsFlow = connectOnlineClient({
            mainChan,
            settings,
            logger,
            cleanup,
            onWsConnected: () => offlineClient.cancel(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ mainChan, settings, logger, cleanup });
        connection = { ...res, hasMainChan: true };
    }

    const { hasMainChan, getPeerChan, waitRtcHeadStart, shouldKeepWs } = connection;

    if (hasMainChan) {
        await waitRtcHeadStart();
    }

    const lobbySplitter = createSplitter(logger);
    const peerChan = getPeerChan();
    if (peerChan) {
        lobbySplitter.add(createRtcLobbyBranchName("server"), peerChan.channel("lobby"));
    }
    if (hasMainChan && shouldKeepWs()) {
        lobbySplitter.add("ws", withAddressing(mainChan.channel("lobby"), myId, logger));
    }

    const handshakeChan = createChannel({ logger });

    const detachLobby = () => {
        pipe(createChannel(), lobbySplitter);
        lobbySplitter.remove(createRtcLobbyBranchName("server"));
        lobbySplitter.remove("ws");
    };

    cleanup.push(detachLobby);

    handshakeChan.on("lobbyoverflow", (data) => {
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

    pipe(handshakeChan, lobbySplitter, logger);
    handshakeChan.send({ join: { from: myId } });

    let initData;
    try {
        initData = await handshakeChan.waitOnce("gameinit");
    } finally {
        detachLobby();
    }

    const gameSplitter = createSplitter(logger);
    if (peerChan) {
        gameSplitter.add(createRtcLobbyBranchName("server"), peerChan);
    }

    if (hasMainChan) {
        if (shouldKeepWs()) {
            gameSplitter.add("ws", withServerFilter(mainChan.channel("game"), initData.serverId, logger));
        } else {
            mainChan.close?.();
        }
    }

    return {
        gameChan: createGameChannel(gameSplitter, logger),
        initData,
    };
}

export async function initGameNetwork(params) {
    const { window, settings, logger } = params;
    const mode = settings.mode ?? "auto";

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    const mainChan = socketUrl ? fromTransport(jsonSocketChan(socketUrl, logger), logger) : null;
    const sharedParams = { ...params, mainChan };

    if (mode === "server") {
        return { role: "server", ...initServerNetwork(sharedParams) };
    }

    if (mode === "client") {
        return { role: "client", ...(await initClientNetwork(sharedParams)) };
    }

    const cleanup = [];
    const timeout = settings.wsTimeout ?? 2000;

    try {
        const clientNet = await Promise.race([
            initClientNetwork(sharedParams, cleanup),
            delayReject(timeout),
        ]);
        return { role: "client", ...clientNet };
    } catch (err) {
        cleanup.forEach((fn) => fn());
        logger.log(`Auto-connect as client failed (${err.message}), switching to server`);
        return { role: "server", ...initServerNetwork(sharedParams) };
    }
}
