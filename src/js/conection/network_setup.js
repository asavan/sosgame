import { netObj, random, delayReject, delay } from "netutils";
import { createChannel, pipe, fromTransport, createSplitter, createRoutedSplitter } from "./channel.js";
import { withAddressing, withServerFilter, withIdempotency, withRecipient } from "./channel_adapters.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, startOfflineClient } from "./offline.js";

function createRtcLobbyBranchName(peerId) {
    return `rtc-${peerId}`;
}

function createRtcGameBranchName(playerId, sessionId) {
    return `rtc-${playerId}-${sessionId}`;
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

function initServerNetwork({ window, document, settings, myId, qrHandle, mainChan, logger, createDataChannelV2 }) {
    const sessionId = random.makeId(8, Math.random);
    const lobbyChan = createRoutedSplitter(logger);
    const gameSplitter = createSplitter(logger);
    let hasActiveOfflineSlots = false;

    const onPeerConnected = (peerId, rtcTransport) => {
        const peerChan = fromTransport(rtcTransport, logger);
        const lobbyBranchName = createRtcLobbyBranchName(peerId);
        peerChan.onClose(() => {
            logger.log(`RTC peer ${peerId} closed, removing from lobby`);
            lobbyChan.remove(lobbyBranchName);
        });
        lobbyChan.add(lobbyBranchName, {
            lobbyChan: peerChan.channel("lobby"),
            gameChan: peerChan,
            onClose: (cb) => peerChan.onClose(cb),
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
            logger,
            onPeerConnected,
            createDataChannelV2
        });

        const wsLobbyChan = withAddressing(createChannel({ logger }), sessionId, logger);
        pipe(wsLobbyChan, mainChan.channel("lobby"));

        const wsGameChan = withAddressing(createChannel({ logger }), myId, logger);
        pipe(wsGameChan, mainChan.channel("game"));

        lobbyChan.add("ws", {
            lobbyChan: wsLobbyChan,
            gameChan: wsGameChan,
        });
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
        lobbyChan,
        gameChan: createGameChannel(gameSplitter, logger),
        promoteToGame(peerSessionId, playerId) {
            const branch = lobbyChan.getBranchBySession(peerSessionId);
            if (!branch?.gameChan) {
                return;
            }

            const gameBranchName = branch.branchId === "ws"
                ? "ws"
                : createRtcGameBranchName(playerId, peerSessionId);
            gameSplitter.add(gameBranchName, branch.gameChan);
            branch.onClose?.(() => {
                logger.log(`Game branch ${gameBranchName} closed, removing from gameSplitter`);
                gameSplitter.remove(gameBranchName);
            });
        },
        dropFromLobby(peerSessionId) {
            const branch = lobbyChan.getBranchBySession(peerSessionId);
            if (branch && branch.branchId !== "ws") {
                lobbyChan.remove(branch.branchId);
            }
        },
        offlineSlot: {
            ...offlineSlot,
            openSlot: openOfflineSlot,
        },
    };
}

async function connectOnlineClient({ mainChan, settings, logger, cleanup, createDataChannelV2, onWsConnected = null }) {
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
        createDataChannelV2,
        onPeerConnected: (peerId, rtcTransport) => {
            peerChan = fromTransport(rtcTransport, logger);
            rtc.destroy();
        },
    });

    cleanup.push(() => rtc.destroy());

    let serverSessionId = null;
    const rtcReadyPromise = rtc.join().then((res) => {
        serverSessionId = res.serverId ?? null;
        return res.ready();
    });
    const getServerSessionId = () => serverSessionId;

    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        getPeerChan: () => peerChan,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
        getServerSessionId
    };
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, mainChan,
    logger, createDataChannelV2 }, cleanup = []) {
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
            createDataChannelV2,
            onWsConnected: () => offlineClient.cancel(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ mainChan, settings, logger, cleanup, createDataChannelV2 });
        connection = { ...res, hasMainChan: true };
    }

    const { hasMainChan, getPeerChan, waitRtcHeadStart, shouldKeepWs } = connection;

    if (hasMainChan) {
        await waitRtcHeadStart();
    }

    const clientSessionId = random.makeId(8, Math.random);
    const lobbySplitter = createSplitter(logger);
    const peerChan = getPeerChan();
    if (peerChan) {
        lobbySplitter.add(createRtcLobbyBranchName("server"), peerChan.channel("lobby"));
    }
    if (hasMainChan && shouldKeepWs()) {
        const serverSessionId = connection.getServerSessionId?.();
        const wsBranch = serverSessionId
            ? withRecipient(mainChan.channel("lobby"), serverSessionId)
            : mainChan.channel("lobby");
        lobbySplitter.add("ws", wsBranch);
    }

    const handshakeChan = withAddressing(createChannel({ logger }), clientSessionId, logger);
    const unpipeLobby = pipe(handshakeChan, lobbySplitter);

    const detachLobby = () => {
        unpipeLobby();
        lobbySplitter.remove(createRtcLobbyBranchName("server"));
        lobbySplitter.remove("ws");
    };

    cleanup.push(detachLobby);

    handshakeChan.on("lobbyoverflow", (data) => {
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

    handshakeChan.send({ join: { from: myId, sessionId: clientSessionId } });

    let initData;
    try {
        initData = await handshakeChan.waitOnce("gameinit");
    } finally {
        detachLobby();
    }

    const gameSplitter = createSplitter(logger);
    if (peerChan) {
        const serverRtcBranch = createRtcLobbyBranchName("server");
        gameSplitter.add(serverRtcBranch, peerChan);
        peerChan.onClose(() => {
            logger.log("Server RTC channel closed, removing from gameSplitter");
            gameSplitter.remove(serverRtcBranch);
        });
    }

    if (hasMainChan) {
        if (shouldKeepWs()) {
            const wsGameChan = withServerFilter(createChannel({ logger }), initData.serverId, logger);
            pipe(wsGameChan, mainChan.channel("game"));
            gameSplitter.add("ws", wsGameChan);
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
    const { window, settings, logger, jsonSocketChan, createDataChannelV2 } = params;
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
