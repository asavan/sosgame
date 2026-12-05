// 1. Настройка пинг-понга на любом канале телеметрии
function bindTelemetry(telemetryChan, transportName, { role, onMetric } = {}) {
    if (role === 'client') {
        telemetryChan.on('ping', (req) => {
            telemetryChan.send({
                pong: req.id,
                date: Date.now(),
                transport: req.transport,
            });
        });
    }

    if (role === 'server') {
        telemetryChan.on('pong', (res) => {
            onMetric?.(res);
        });
    }

    return function ping() {
        if (role !== 'server') return;
        telemetryChan.send({
            ping: {
                id: crypto.randomUUID(),
                date: Date.now(),
                transport: transportName,
            },
        });
    };
}

// 2. Интеграция в createPeerNode
function createPeerNode(wsTransport, sessionId = crypto.randomUUID(), { role = null, onMetric = null } = {}) {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    // Игра в WS идёт в ветке 'game'
    const gameSplitter = createSplitter({
        ws: mainChan.channel('game'),
    });

    const gameChan = createChannel({ ordered: true });
    gameChan.pipe(withIdempotency(gameSplitter));

    // Сигнализация в WS идёт в ветке 'network'
    const networkRoot = mainChan.channel('network');
    const addressedNetwork = withAddressing(networkRoot, sessionId);

    // Телеметрия в WS идёт на верхнем уровне: mainChan.channel('telemetry')
    const pingers = new Map();
    if (role) {
        pingers.set('ws', bindTelemetry(mainChan.channel('telemetry'), 'ws', { role, onMetric }));
    }

    // Подключение WebRTC:
    // На верхнем уровне rtcRoot живут и игровые ключи, и ключ 'telemetry'
    function attachRtc(peerId, rtcTransport) {
        const rtcRoot = createChannel();
        rtcRoot.pipe(fromTransport(rtcTransport));

        gameSplitter.add(peerId, rtcRoot);

        if (role) {
            pingers.set(peerId, bindTelemetry(rtcRoot.channel('telemetry'), peerId, { role, onMetric }));
        }
    }

    function sendTelemetryPing(transportName = null) {
        if (transportName) {
            pingers.get(transportName)?.();
            return;
        }
        for (const pingFn of pingers.values()) {
            pingFn();
        }
    }

    return {
        sessionId,
        gameChan,
        gameSplitter,
        networkRoot,
        addressedNetwork,
        attachRtc,
        sendTelemetryPing,
    };
}
