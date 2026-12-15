import { netObj, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
import { withAddressing, withServerFilter, withIdempotency } from "./channel_adapters.js";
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

    let hasActiveOfflineSlots = false;

    const node = createPeerNode(wsTransport, logger, myId);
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

async function connectOnlineClient({ socketUrl, myId, logger, onConnected = null }) {
    if (!socketUrl) {
        throw new Error("NO_WS_URL_FOR_CLIENT");
    }

    const wsTransport = jsonSocketChan(socketUrl, logger);
    await wsTransport.ready();
    onConnected?.();

    const node = createPeerNode(wsTransport, logger, myId);
    const rtc = bindWebRtc(node.mainChan.channel("network"), {
        sessionId: node.sessionId,
        logger,
        onPeerConnected: (peerId, rtcTransport) => node.attachRtc(peerId, rtcTransport),
    });

    const { serverId } = await rtc.join();
    node.gameSplitter.add("ws", withServerFilter(node.mainChan.channel("game"), serverId, logger));

    return node;
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, logger }) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);

    if (settings.webrtc) {
        const offlineFlow = connectOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            logger,
        }).then((rtcTransport) => {
            const node = createPeerNode(null, logger, myId);
            node.attachRtc("offline-server", rtcTransport);
            return node;
        });

        const wsFlow = connectOnlineClient({
            socketUrl,
            myId,
            logger,
            onConnected: () => qrHandle.reset(),
        });

        const node = socketUrl ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
        return {
            gameChan: createGameChannel(node.gameSplitter, logger),
        };
    }

    const node = await connectOnlineClient({ socketUrl, myId, logger });
    return {
        gameChan: createGameChannel(node.gameSplitter, logger),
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
