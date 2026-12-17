import { netObj, random, delay } from "netutils";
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

function rejectOnAbort(signal) {
    return new Promise((_, reject) => {
        if (signal.aborted) {
            return reject(signal.reason);
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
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
    const rtcReadyPromise = rtc.join().then((res) => {
        serverSessionId = res.serverId ?? null;
        return res.ready();
    });
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        getPeerChan: () => peerChan,
        getServerSessionId: () => serverSessionId,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
    };
}

async function initClientNetwork(
    { window, document, settings, myId, qrHandle, mainChan, createDataChannelV2, logger },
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

    const { hasMainChan, getPeerChan, getServerSessionId, waitRtcHeadStart, shouldKeepWs } = connection;

    if (hasMainChan) {
        await waitRtcHeadStart();
        signal?.throwIfAborted();
    }

    const clientSessionId = random.makeId(8, Math.random);
    const lobbySplitter = createSplitter(logger);
    const peerChan = getPeerChan();
    if (peerChan) {
        lobbySplitter.add(createRtcLobbyBranchName("server"), peerChan.channel("lobby"));
    }
    if (hasMainChan && shouldKeepWs()) {
        const serverSessionId = getServerSessionId?.();
        const wsLobbyBranch = serverSessionId
            ? withRecipient(mainChan.channel("lobby"), serverSessionId)
            : mainChan.channel("lobby");
        lobbySplitter.add("ws", wsLobbyBranch);
    }

    const handshakeChan = withAddressing(createChannel({ logger }), clientSessionId, logger);
    const unpipeLobby = pipe(handshakeChan, lobbySplitter);

    const detachLobby = () => {
        unpipeLobby();
        lobbySplitter.remove(createRtcLobbyBranchName("server"));
        lobbySplitter.remove("ws");
    };

    signal?.addEventListener("abort", detachLobby, { once: true });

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

    signal?.throwIfAborted();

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
