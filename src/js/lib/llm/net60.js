import { createChannel, pipe } from "../conection/channel.js";
import { withAddressing, withRecipient } from "../conection/channel_adapters.js";
import { createDataChannelV2, delayReject } from "netutils";

function createMultiChannel(serverId, logger, options = {}) {
    const base = createChannel(options);
    const peers = new Map();

    function add(peerId) {
        if (peers.has(peerId)) return peers.get(peerId);

        const rawPeerChan = createChannel(options);
        rawPeerChan.setSender({ send: (data) => multi.send(data) });

        const wrappedPeerChan = withRecipient(
            withAddressing(rawPeerChan, serverId),
            peerId,
        );
        peers.set(peerId, wrappedPeerChan);
        return wrappedPeerChan;
    }

    function remove(peerId) {
        const peerChan = peers.get(peerId);
        if (!peerChan) return;
        peerChan.setSender(null);
        peers.delete(peerId);
    }

    const call = (data, ordered) => {
        if (data.from && peers.has(data.from)) {
            return peers.get(data.from).call(data, ordered);
        }
        return base.call(data, ordered);
    };

    const multi = {
        ...base,
        add,
        remove,
        call,
        pipe(right) {
            base.setSender(right);
            right.setCallback((data) => call(data));
        },
    };

    return multi;
}

// Сервер: слушает входящие join на переданном канале и поднимает WebRTC для каждого пира
export function bindWebRtcServer(signalingChan, { sessionId, onPeerConnected, logger }) {
    const multichan = createMultiChannel(sessionId, logger);
    const connectedPeers = new Set();

    multichan.on("join", async (data) => {
        const peerId = data.sessionId;
        const subChan = multichan.add(peerId);
        const rtcTransport = createDataChannelV2(logger, true);

        const offer = await rtcTransport.createOffer(peerId);
        subChan.send({
            remote: { sessionId, offer },
        });

        const answer = await subChan.waitOnce("answer");
        await rtcTransport.processAnswer(answer);
        await rtcTransport.ready();

        connectedPeers.add(peerId);
        onPeerConnected(peerId, rtcTransport);
    });

    pipe(multichan, signalingChan);

    return {
        role: "server",
        sessionId,
        peers: connectedPeers,
        destroy() {
            connectedPeers.forEach((id) => multichan.remove(id));
        },
    };
}

// Клиент: стучится в канал, получает offer, отвечает и отдаёт готовый rtcTransport
export async function connectWebRtcClient(
    signalingChan,
    { sessionId, onPeerConnected, timeout = null, logger },
) {
    const addressedChan = withAddressing(signalingChan, sessionId);
    const remotePromise = addressedChan.waitOnce("remote");

    addressedChan.send({ join: { sessionId } });

    let remoteData;
    try {
        remoteData = timeout
            ? await Promise.race([remotePromise, delayReject(timeout)])
            : await remotePromise;
    } catch (err) {
        addressedChan.on("remote", null);
        throw err;
    }

    const { sessionId: serverId, offer } = remoteData;
    const peerChan = withRecipient(addressedChan, serverId);
    const rtcTransport = createDataChannelV2(logger, false);

    const answer = await rtcTransport.processOffer(offer);
    peerChan.send({ answer });

    // Не блокируем возврат роли клиента, но уведомляем, когда канал реально откроется
    rtcTransport.ready().then(() => {
        onPeerConnected(serverId, rtcTransport);
    });

    return {
        role: "client",
        sessionId,
        serverId,
        peers: new Set([serverId]),
    };
}

// Единая точка входа для режима auto / server / client поверх любого канала
export async function setupWebRtcOverChannel(
    signalingChan,
    { sessionId, mode = "auto", timeout = 2000, onPeerConnected, logger },
) {
    if (mode === "server") {
        return bindWebRtcServer(signalingChan, { sessionId, onPeerConnected, logger });
    }
    if (mode === "client") {
        return connectWebRtcClient(signalingChan, { sessionId, onPeerConnected, timeout, logger });
    }

    try {
        return await connectWebRtcClient(signalingChan, {
            sessionId,
            onPeerConnected,
            timeout,
            logger,
        });
    } catch (err) {
        logger.log(`No server responded in ${timeout}ms, switching to server role`);
        return bindWebRtcServer(signalingChan, { sessionId, onPeerConnected, logger });
    }
}

const netHandler = await setupWebRtcOverChannel(
    node.mainChan.channel("network"),
    {
        sessionId: node.sessionId,
        mode: settings.mode ?? "auto",
        timeout: 2000,
        logger: connectionLogger,
        onPeerConnected: (peerId, rtcTransport) => {
            node.attachRtc(peerId, rtcTransport);
        },
    },
);

// Если клиент — подключаем WS как резервный транспорт для игры
if (netHandler.role === "client") {
    node.gameSplitter.add(
        "ws",
        withServerFilter(node.mainChan.channel("game"), netHandler.serverId),
    );
}
