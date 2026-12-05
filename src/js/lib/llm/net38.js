// ==========================================
// 1. Мульти-канал для сервера
// ==========================================

function createMultiChannel(serverId, options = {}) {
    const base = createChannel(options);
    const peers = new Map(); // peerId -> обёрнутый персональный канал

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const rawPeerChan = createChannel(options);

        // Направляем исходящие из персонального канала в общий multi.send
        rawPeerChan.setSender({
            send: (data) => multi.send(data),
        });

        // Подписываем исходящие пакеты (from: serverId, to: peerId)
        // и фильтруем входящие по to === serverId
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

    const multi = {
        ...base,
        add,
        remove,

        call(data, ordered) {
            // Если отправитель зарегистрирован — отдаём в его персональный подканал
            if (data.from && peers.has(data.from)) {
                return peers.get(data.from).call(data, ordered);
            }

            // Иначе обрабатываем на общем уровне (например, первичный запрос join)
            return base.call(data, ordered);
        },
    };

    return multi;
}

// ==========================================
// 2. Общая инфраструктура узла (клиент и сервер)
// ==========================================

function createPeerNode(wsTransport, sessionId = crypto.randomUUID()) {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    // Общий игровой сплиттер (начинает работу сразу поверх ветки 'game' в WebSocket)
    const gameSplitter = createSplitter({
        ws: mainChan.channel('game'),
    });

    // Игровой канал с гарантированным порядком обработки и дедупликацией дублей
    const gameChan = createChannel({ ordered: true });
    gameChan.pipe(withIdempotency(gameSplitter));

    // Слой сигнализации в ветке 'network' с адресацией текущего узла
    const networkRoot = mainChan.channel('network');
    const addressedNetwork = withAddressing(networkRoot, sessionId);

    // Хелпер для подключения поднятого WebRTC в игровой сплиттер
    function attachRtc(peerId, rtcTransport) {
        gameSplitter.add(peerId, fromTransport(rtcTransport));
    }

    return {
        sessionId,
        gameChan,
        gameSplitter,
        networkRoot,
        addressedNetwork,
        attachRtc,
    };
}

// ==========================================
// 3. Серверная часть
// ==========================================

function startServer(wsTransport, sessionId = crypto.randomUUID()) {
    const node = createPeerNode(wsTransport, sessionId);

    // Подключаем multichan напрямую к networkRoot (без фильтрации to на входе),
    // чтобы принимать первичные запросы join без указанного получателя
    const multichan = createMultiChannel(node.sessionId);
    multichan.pipe(node.networkRoot);

    multichan.on('join', async (data) => {
        const subChan = multichan.add(data.sessionId);

        const rtcTransport = newRtcTransport();
        const offer = await rtcTransport.createOffer();

        // Отвечаем клиенту в персональный подканал с нашим sessionId и чистым offer
        subChan.send({
            remote: {
                sessionId: node.sessionId,
                offer,
            },
        });

        // Ждём answer строго от этого клиента и завершаем настройку WebRTC
        const answer = await subChan.waitOnce('answer');
        await rtcTransport.processAnswer(answer);

        // Добавляем прямой P2P-канал игрока в общий игровой сплиттер
        node.attachRtc(data.sessionId, rtcTransport);
    });

    return {
        ...node,
        multichan,
    };
}

// ==========================================
// 4. Клиентская часть
// ==========================================

async function startClient(wsTransport, sessionId = crypto.randomUUID()) {
    const node = createPeerNode(wsTransport, sessionId);

    // 1. Первый запрос отправляем напрямую через addressedNetwork (с нашим from, но без to)
    const remotePromise = node.addressedNetwork.waitOnce('remote');
    node.addressedNetwork.send({ join: { sessionId: node.sessionId } });

    // 2. Получаем ID сервера и offer из ответа
    const { sessionId: serverId, offer } = await remotePromise;

    // 3. Оборачиваем сетевой канал в получателя serverId для дальнейшего личного общения
    const networkChan = withRecipient(node.addressedNetwork, serverId);

    // 4. Принимаем offer и отправляем answer обратно серверу
    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChan.send({ answer });

    // 5. Подключаем прямой P2P-канал к игровому сплиттеру
    node.attachRtc(serverId, rtcTransport);

    return {
        ...node,
        networkChan,
        serverId,
    };
}
