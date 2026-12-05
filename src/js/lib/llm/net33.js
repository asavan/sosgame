async function startClient(wsTransport, sessionId = crypto.randomUUID()) {
    // 1. Базовый WebSocket-канал
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    // 2. Слой игры: сразу подключаем через сплиттер с резервным WS-каналом и дедупликацией
    const gameSplitter = createSplitter({
        ws: mainChan.channel('game'),
    });

    const clientGameChan = createChannel({ ordered: true });
    clientGameChan.pipe(withIdempotency(gameSplitter));

    // 3. Слой сигнализации: работает строго внутри подканала "network"
    const networkChan = createChannel({ ordered: true });
    networkChan.pipe(
        withRecipient(
            withAddressing(mainChan.channel('network'), sessionId),
            'server',
        ),
    );

    // 4. Запускаем WebRTC-рукопожатие
    // Важно: подписываемся на 'offer' до отправки 'join', чтобы не пропустить ответ
    const offerPromise = networkChan.waitOnce('offer');
    networkChan.send({ join: { sessionId } });

    const offer = await offerPromise;

    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChan.send({ answer });

    // 5. Подключаем поднятый WebRTC в общий игровой сплиттер
    gameSplitter.add('rtc', fromTransport(rtcTransport));

    return {
        clientGameChan,
        gameSplitter,
        networkChan,
        sessionId,
    };
}
