function createPeerNode(wsTransport, sessionId = crypto.randomUUID()) {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    // Общий игровой слой для обеих сторон
    const gameSplitter = createSplitter({
        ws: mainChan.channel('game'),
    });

    const gameChan = createChannel({ ordered: true });
    gameChan.pipe(withIdempotency(gameSplitter));

    // Сетевой слой с адресацией текущего узла
    const addressedNetwork = withAddressing(mainChan.channel('network'), sessionId);

    // Хелпер для подключения поднятого WebRTC в общий игровой сплиттер
    function attachRtc(peerId, rtcTransport) {
        gameSplitter.add(peerId, fromTransport(rtcTransport));
    }

    return {
        sessionId,
        gameChan,
        gameSplitter,
        addressedNetwork,
        attachRtc,
    };
}

function startServer(wsTransport, sessionId = crypto.randomUUID()) {
    const node = createPeerNode(wsTransport, sessionId);

    const multichan = createMultiChannel({ ordered: true });
    multichan.pipe(node.addressedNetwork);

    multichan.on('join', async (data) => {
        const subChan = multichan.add(data.sessionId);

        const rtcTransport = newRtcTransport();
        const offer = await rtcTransport.createOffer();
        subChan.send({ remote: { sessionId: node.sessionId, offer } });

        const answer = await subChan.waitOnce('answer');
        await rtcTransport.processAnswer(answer);

        node.attachRtc(data.sessionId, rtcTransport);
    });

    return { ...node, multichan };
}

async function startClient(wsTransport, sessionId = crypto.randomUUID()) {
    const node = createPeerNode(wsTransport, sessionId);

    const networkChan = withRecipient(node.addressedNetwork, '*');
    const remotePromise = networkChan.waitOnce('remote');
    networkChan.send({ join: { sessionId: node.sessionId } });

    const { sessionId: serverId, offer } = await remotePromise;
    const networkChanWithAddr = withRecipient(node.addressedNetwork, serverId);

    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChanWithAddr.send({ answer });

    node.attachRtc(serverId, rtcTransport);

    return { ...node, networkChan: networkChanWithAddr, serverId };
}

