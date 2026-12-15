import { createChannel, pipe, fromTransport } from "../conection/channel.js";
import { withAddressing, withRecipient } from "../conection/channel_adapters.js";
import { createDataChannelV2, random } from "netutils";

// ============================================================================
// 1. Мультиплексор каналов по полю from/to (независимый от протокола)
// ============================================================================
function createMultiChannel(serverId, logger, options = {}) {
    const base = createChannel(options);
    const peers = new Map();

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const rawPeerChan = createChannel(options);
        rawPeerChan.setSender({
            send: (data) => multi.send(data),
        });

        const wrappedPeerChan = withRecipient(
            withAddressing(rawPeerChan, serverId),
            peerId,
        );

        peers.set(peerId, wrappedPeerChan);
        return wrappedPeerChan;
    }

    function remove(peerId) {
        const peerChan = peers.get(peerId);
        if (!peerChan) {
            return;
        }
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

// ============================================================================
// 2. Стратегия по умолчанию: один общий канал с мультиплексированием
// ============================================================================
export function createSingleChannelStrategy(lobbyChan, myId, logger) {
    const multichan = createMultiChannel(myId, logger);
    pipe(multichan, lobbyChan);

    return {
        signalingChan: multichan,
        createRoomName() {
            return null;
        },
        openIncomingPeerChannel(peerId) {
            return multichan.add(peerId);
        },
        openOutgoingPeerChannel(serverId) {
            return multichan.add(serverId);
        },
        closePeerChannel(peerId) {
            multichan.remove(peerId);
        },
    };
}

// ============================================================================
// 3. Обёртка и стратегия для Supabase (отдельная комната на каждого пира)
// ============================================================================
export function createSupabaseChannelFactory(supaClient, logger = console) {
    return function openChannel(channelName, options = {}) {
        const transport = createSupabaseTransport(channelName, supaClient, logger);
        return fromTransport(transport, logger, options);
    };
}

export function createSupabaseRtcStrategy(openChannel, myId) {
    const peerChannels = new Map();

    return {
        createRoomName(peerId) {
            return `rtc-${myId}-${peerId}-${random.makeId(4, Math.random)}`;
        },
        openIncomingPeerChannel(peerId, roomName) {
            const peerChan = openChannel(roomName);
            peerChannels.set(peerId, peerChan);
            return peerChan;
        },
        openOutgoingPeerChannel(serverId, roomName) {
            const peerChan = openChannel(roomName);
            peerChannels.set(serverId, peerChan);
            return peerChan;
        },
        closePeerChannel(peerId) {
            const chan = peerChannels.get(peerId);
            if (chan) {
                chan.close?.();
                peerChannels.delete(peerId);
            }
        },
    };
}

// ============================================================================
// 4. Универсальная привязка WebRTC-сигналинга поверх любого канала
// ============================================================================
export function bindWebRtc(
    lobbyChan,
    { sessionId, onPeerConnected, channelStrategy = null, logger },
) {
    const strategy = channelStrategy ?? createSingleChannelStrategy(lobbyChan, sessionId, logger);
    const signalingChan = strategy.signalingChan ?? lobbyChan;
    const peers = new Set();

    // Входящий запрос на подключение (мы выступаем хостом для этого пира)
    signalingChan.on("join", async (data) => {
        const peerId = data.sessionId;
        if (!peerId || peerId === sessionId) return;

        const roomName = strategy.createRoomName(peerId);
        const peerChan = await strategy.openIncomingPeerChannel(peerId, roomName);

        signalingChan.send({
            remote: { sessionId, to: peerId, roomName },
        });

        const rtcTransport = createDataChannelV2(logger, true);
        const offer = await rtcTransport.createOffer(peerId);
        peerChan.send({ offer });

        const answer = await peerChan.waitOnce("answer");
        await rtcTransport.processAnswer(answer);
        await rtcTransport.ready();

        peers.add(peerId);
        onPeerConnected(peerId, rtcTransport);
    });

    // Исходящий запрос на подключение (мы стучимся к хосту)
    async function join() {
        const addressedChan = withAddressing(signalingChan, sessionId);
        const remotePromise = addressedChan.waitOnce("remote");

        addressedChan.send({ join: { sessionId } });

        const { sessionId: serverId, roomName } = await remotePromise;
        const peerChan = await strategy.openOutgoingPeerChannel(serverId, roomName);

        const offer = await peerChan.waitOnce("offer");
        const rtcTransport = createDataChannelV2(logger, false);
        const answer = await rtcTransport.processOffer(offer);
        peerChan.send({ answer });

        rtcTransport.ready().then(() => {
            peers.add(serverId);
            onPeerConnected(serverId, rtcTransport);
        });

        return { serverId, peers };
    }

    return {
        sessionId,
        peers,
        join,
        cancelJoin() {
            signalingChan.on("remote", null);
        },
        removePeer(peerId) {
            peers.delete(peerId);
            strategy.closePeerChannel(peerId);
        },
    };
}
