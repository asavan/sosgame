import { netObj, random, delayReject, delay } from "netutils";
import { createChannel, pipe, fromTransport } from "./channel.js";
import { withAddressing, withServerFilter, withIdempotency, withTempChannel } from "./channel_adapters.js";
import { createPeerNode } from "./peer_node.js";
import { jsonSocketChan } from "./websocket_chan.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, connectOfflineClient } from "./offline.js";

function createGameChannel(gameSplitter, logger) {
    const gameChan = withIdempotency(
        createChannel({ ordered: true, logger }),
        () => random.makeId(8, Math.random),
        1000,
        logger,
    );
    pipe(gameChan, gameSplitter, logger);
    return gameChan;
}

function initServerNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }) {
    const sessionId = random.makeId(8, Math.random);
    let hasActiveOfflineSlots = false;

    const node = createPeerNode(logger);
    const onPeerConnected = (peerId, rtcTransport) => node.attachRtc(peerId, rtcTransport);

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
        node.gameSplitter.add("ws", withAddressing(mainChan.channel("game"), myId, logger));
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
        gameChan: createGameChannel(node.gameSplitter, logger),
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
    const node = createPeerNode(logger);
    let isRtcConnected = false;

    const networkChan = mainChan.channel("network");
    const rtc = bindWebRtc(networkChan, {
        sessionId,
        logger,
        onPeerConnected: (peerId, rtcTransport) => {
            isRtcConnected = true;
            node.attachRtc(peerId, rtcTransport);
            rtc.destroy();

            if (!settings.keepWsConnected) {
                node.gameSplitter.remove("ws");
                mainChan.close?.();
            }
        },
    });

    cleanup.push(() => rtc.destroy());

    const rtcReadyPromise = rtc.join().then((res) => res.ready());
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        node,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !isRtcConnected,
    };
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }, cleanup = []) {
    let connection;
    if (settings.webrtc) {
        const offlineFlow = connectOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            logger,
        }).then((rtcTransport) => {
            const node = createPeerNode(logger);
            node.attachRtc("offline-server", rtcTransport);
            return {
                node,
                hasMainChan: false,
                waitRtcHeadStart: () => Promise.resolve(),
                shouldKeepWs: () => false,
            };
        });

        const wsFlow = connectOnlineClient({
            mainChan,
            settings,
            logger,
            cleanup,
            onWsConnected: () => qrHandle.reset(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ mainChan, settings, logger, cleanup });
        connection = { ...res, hasMainChan: true };
    }

    const { node, hasMainChan, waitRtcHeadStart, shouldKeepWs } = connection;
    const gameChan = createGameChannel(node.gameSplitter, logger);

    const handshake = () => {
        gameChan.send({ join: { from: myId } });
        return gameChan.waitOnce("gameinit");
    };

    if (hasMainChan) {
        await waitRtcHeadStart();
    }

    const initData = hasMainChan && shouldKeepWs()
        ? await withTempChannel(
            node.gameSplitter,
            "ws",
            withAddressing(mainChan.channel("game"), myId, logger),
            handshake,
        )
        : await handshake();

    if (hasMainChan && shouldKeepWs()) {
        node.gameSplitter.add("ws", withServerFilter(mainChan.channel("game"), initData.serverId, logger));
    }

    return {
        gameChan,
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
