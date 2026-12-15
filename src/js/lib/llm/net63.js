// ============================================================================
// Стратегия 1: Один общий канал (WS) — без лишних пакетов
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
            // Канал уже общий и готов, ждать ничего не нужно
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
// Стратегия 2: Supabase (новая комната + подтверждение входа клиента)
// ============================================================================
export function createSupabaseRtcStrategy(openChannel, myId) {
    const peerChannels = new Map();

    return {
        async acceptPeer(peerId) {
            const roomName = `rtc-${myId}-${peerId}-${random.makeId(4, Math.random)}`;
            const peerChan = openChannel(roomName);
            await peerChan.ready?.(); // ждём пока сервер сам подпишется на комнату
            peerChannels.set(peerId, peerChan);
            return { peerChan, roomName };
        },
        async waitPeerReady(peerChan) {
            // Ждём, пока клиент зайдёт в новую комнату и пришлёт сигнал готовности
            await peerChan.waitOnce("ready");
        },
        async connectPeer(serverId, roomName) {
            const peerChan = openChannel(roomName);
            await peerChan.ready?.(); // ждём подписки клиента на комнату
            peerChannels.set(serverId, peerChan);
            peerChan.send({ ready: true }); // сообщаем серверу: "я в комнате, шли offer"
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
// Универсальный bindWebRtc
// ============================================================================
export function bindWebRtc(
    lobbyChan,
    { sessionId, onPeerConnected, channelStrategy = null, logger },
) {
    const strategy = channelStrategy ?? createSingleChannelStrategy(lobbyChan, sessionId, logger);
    const signalingChan = strategy.signalingChan ?? lobbyChan;
    const addressedLobby = withAddressing(signalingChan, sessionId);
    const peers = new Set();

    // Входящий join
    signalingChan.on("join", async (data) => {
        const peerId = data.sessionId;
        if (!peerId || peerId === sessionId) return;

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
            strategy.closePeer(peerId);
        },
    };
}
