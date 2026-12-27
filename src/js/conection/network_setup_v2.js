import { netObj, random, delay } from "netutils";
import { createChannel, pipe, fromTransport } from "./channel.js";
import { withAddressing, withRecipient } from "./channel_adapters.js";
import { createPeerPool } from "./peer_pool.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, startOfflineClient } from "./offline.js";
import { resolveClientSupaMainChan, resolveServerSupaMainChan } from "./supabase_setup.js";

export function createMainChannel({ window, settings, jsonSocketChan, logger }) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    return socketUrl ? fromTransport(jsonSocketChan(socketUrl, logger), logger) : null;
}

export function initServerNetwork(context) {
    const {
        window,
        document,
        settings,
        myId,
        qrHandle,
        createDataChannelV2,
        logger,
    } = context;

    const sessionId = random.makeId(8, Math.random);
    let mainChan = context.mainChan;

    if (!mainChan && settings.useSupa) {
        context.mainChan = resolveServerSupaMainChan(context, sessionId);
        mainChan = context.mainChan;
    }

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

        peers.addSharedChannel("lobby", "ws", wsLobbyChan);
        peers.addSharedChannel("game", "ws", wsGameChan);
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

export async function initClientNetwork(context, signal = null) {
    signal?.throwIfAborted();

    const { settings, logger } = context;
    const sessionId = random.makeId(8, Math.random);
    let mainChan = context.mainChan;

    if (!mainChan && settings.useSupa) {
        mainChan = await resolveClientSupaMainChan(context, sessionId, signal);
        context.mainChan = mainChan;
    }

    let connection;
    if (settings.webrtc) {
        const offlineClient = startOfflineClient({
            ...context,
            offer: settings.webrtc,
            slotToken: settings.slot,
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
            ...context,
            signal,
            onWsConnected: () => offlineClient.cancel(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ ...context, signal });
        connection = { ...res, hasMainChan: true };
    }

    signal?.throwIfAborted();

    const { hasMainChan, clientSessionId, getPeerChan, getServerSessionId,
        waitRtcHeadStart, shouldKeepWs } = connection;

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
        const wsLobbyChan = withAddressing(createChannel({ logger }), clientSessionId, logger);
        const wsLobbyTarget = getServerSessionId?.()
            ? withRecipient(mainChan.channel("lobby"), getServerSessionId())
            : mainChan.channel("lobby");
        pipe(wsLobbyChan, wsLobbyTarget);

        wsGameChan = createChannel({ logger });

        peers.addSharedChannel("lobby", "ws", wsLobbyChan);
        peers.addSharedChannel("game", "ws", wsGameChan);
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
