import { netObj, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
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

function initServerNetwork({ window, document, settings, myId, qrHandle, logger }) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    const wsTransport = socketUrl ? jsonSocketChan(socketUrl, logger) : null;
    const sessionId = random.makeId(8, Math.random);

    let hasActiveOfflineSlots = false;

    const node = createPeerNode(wsTransport, logger, sessionId);
    const onPeerConnected = (peerId, rtcTransport) => node.attachRtc(peerId, rtcTransport);

    const syncOnlineQr = () => {
        if (!node.mainChan) {
            qrHandle.reset();
            return;
        }
        if (node.mainChan.ready) {
            node.mainChan.ready()
                .then(() => {
                    if (node.mainChan && !hasActiveOfflineSlots) {
                        qrHandle.set(netObj.getHostUrl(settings, window.location));
                    }
                })
                .catch(() => qrHandle.reset());
        } else if (!hasActiveOfflineSlots) {
            qrHandle.set(netObj.getHostUrl(settings, window.location));
        }
    };

    if (node.mainChan) {
        bindWebRtc(node.mainChan.channel("network"), {
            sessionId: node.sessionId,
            logger,
            onPeerConnected,
        });
        node.gameSplitter.add("ws", withAddressing(node.mainChan.channel("game"), myId, logger));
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

async function connectOnlineClient({ socketUrl, logger, onWsConnected = null }) {
    if (!socketUrl) {
        throw new Error("NO_WS_URL_FOR_CLIENT");
    }

    const wsTransport = jsonSocketChan(socketUrl, logger);
    await wsTransport.ready();
    onWsConnected?.();

    const sessionId = random.makeId(8, Math.random);
    const node = createPeerNode(wsTransport, logger, sessionId);

    const rtc = bindWebRtc(node.mainChan.channel("network"), {
        sessionId: node.sessionId,
        logger,
        onPeerConnected: (peerId, rtcTransport) => node.attachRtc(peerId, rtcTransport),
    });

    rtc.join().catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return node;
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, logger }) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);

    let node;
    if (settings.webrtc) {
        const offlineFlow = connectOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            logger,
        }).then((rtcTransport) => {
            const offlineNode = createPeerNode(null, logger, random.makeId(8, Math.random));
            offlineNode.attachRtc("offline-server", rtcTransport);
            return offlineNode;
        });

        const wsFlow = connectOnlineClient({
            socketUrl,
            logger,
            onWsConnected: () => qrHandle.reset(),
        });

        node = socketUrl ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        node = await connectOnlineClient({ socketUrl, logger });
    }

    const gameChan = createGameChannel(node.gameSplitter, logger);

    const handshake = () => {
        gameChan.send({ join: { from: myId } });
        return gameChan.waitOnce("gameinit");
    };

    // Временная подписка с гарантированной отпиской ровно в одном блоке
    const initData = node.mainChan
        ? await withTempChannel(
            node.gameSplitter,
            "ws",
            withAddressing(node.mainChan.channel("game"), myId, logger),
            handshake,
        )
        : await handshake();

    if (node.mainChan) {
        node.gameSplitter.add("ws", withServerFilter(node.mainChan.channel("game"), initData.serverId, logger));
    }

    return {
        gameChan,
        initData,
    };
}

export async function initGameNetwork(params) {
    const mode = params.settings.mode;
    if (mode === "server") {
        return { role: "server", ...initServerNetwork(params) };
    }
    if (mode === "client") {
        return { role: "client", ...(await initClientNetwork(params)) };
    }
    throw new Error(`Unsupported network mode: ${mode}`);
}
