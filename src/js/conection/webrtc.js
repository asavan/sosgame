import { pipe, fromTransport } from "./channel.js";
import { withAddressing } from "./channel_adapters.js";
import { createDataChannelV2, random } from "netutils";
import { createMultiChannel } from "./miltichan.js";
import {createSupabaseTransport} from "./supaTransport.js";

// ============================================================================
// 2. Стратегия 1: Один общий канал (WS) — без лишних пакетов
// ============================================================================
export function createSingleChannelStrategy(lobbyChan, myId, logger) {
    const multichan = createMultiChannel(myId, logger);
    pipe(multichan, lobbyChan);

    return {
        signalingChan: multichan,
        acceptPeer(peerId) {
            return { peerChan: multichan.add(peerId), roomName: null };
        },
        waitPeerReady() {
            return Promise.resolve();
        },
        connectPeer(serverId) {
            return multichan.add(serverId);
        },
        closePeer(peerId) {
            multichan.remove(peerId);
        },
    };
}

// ============================================================================
// 3. Стратегия 2: Supabase (новая комната + подтверждение входа клиента)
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
        async acceptPeer(peerId) {
            const roomName = `rtc-${myId}-${peerId}-${random.makeId(4, Math.random)}`;
            const peerChan = openChannel(roomName);
            await peerChan.ready?.();
            peerChannels.set(peerId, peerChan);
            return { peerChan, roomName };
        },
        async waitPeerReady(peerChan) {
            await peerChan.waitOnce("ready");
        },
        async connectPeer(serverId, roomName) {
            const peerChan = openChannel(roomName);
            await peerChan.ready?.();
            peerChannels.set(serverId, peerChan);
            peerChan.send({ ready: true });
            return peerChan;
        },
        closePeer(peerId) {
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
    { sessionId, onPeerConnected, channelStrategy = null, logger = console },
) {
    const strategy = channelStrategy ?? createSingleChannelStrategy(lobbyChan, sessionId, logger);
    const signalingChan = strategy.signalingChan ?? lobbyChan;
    const addressedLobby = withAddressing(signalingChan, sessionId);

    const peers = new Set();
    const pendingPeers = new Set();

    // Входящий join
    signalingChan.on("join", async (data) => {
        const peerId = data.sessionId;
        if (!peerId || peerId === sessionId) {
            return;
        }

        if (pendingPeers.has(peerId) || peers.has(peerId)) {
            logger.error(`Duplicate join received from peer: ${peerId}`);
            return;
        }

        pendingPeers.add(peerId);

        try {
            const { peerChan, roomName } = await strategy.acceptPeer(peerId);

            signalingChan.send({
                remote: { sessionId, to: peerId, ...(roomName ? { roomName } : {}) },
            });

            await strategy.waitPeerReady(peerChan);

            const rtcTransport = createDataChannelV2(logger, true);
            const offer = await rtcTransport.createOffer(peerId);
            peerChan.send({ offer });

            const answer = await peerChan.waitOnce("answer");
            await rtcTransport.processAnswer(answer);
            await rtcTransport.ready();

            peers.add(peerId);
            onPeerConnected(peerId, rtcTransport);
        } finally {
            pendingPeers.delete(peerId);
            strategy.closePeer(peerId);
        }
    });

    // Исходящий join
    async function join() {
        const remotePromise = addressedLobby.waitOnce("remote");
        addressedLobby.send({ join: { sessionId } });

        const { sessionId: serverId, roomName } = await remotePromise;
        const peerChan = await strategy.connectPeer(serverId, roomName);

        const offer = await peerChan.waitOnce("offer");
        const rtcTransport = createDataChannelV2(logger, false);
        const answer = await rtcTransport.processOffer(offer);
        peerChan.send({ answer });

        rtcTransport.ready().then(() => {
            peers.add(serverId);
            strategy.closePeer(serverId);
            onPeerConnected(serverId, rtcTransport);
        });

        return { serverId, peers };
    }

    return {
        sessionId,
        peers,
        join,
        cancelJoin() {
            addressedLobby.on("remote", null);
        },
        removePeer(peerId) {
            peers.delete(peerId);
            pendingPeers.delete(peerId);
            strategy.closePeer(peerId);
        },
    };
}
