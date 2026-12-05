function createMultiChannel(options = {}) {
    const base = createChannel(options);
    const peers = new Map(); // sessionId -> персональный channel

    function add(sessionId) {
        if (peers.has(sessionId)) {
            return peers.get(sessionId);
        }

        const peerChan = createChannel(options);

        // Все исходящие сообщения из персонального канала идут в общий multi.send с добавлением to: sessionId
        peerChan.setSender(
            withRecipient(
                { send: (data) => multi.send(data) },
                sessionId,
            ),
        );

        peers.set(sessionId, peerChan);
        return peerChan;
    }

    function remove(sessionId) {
        const peerChan = peers.get(sessionId);
        if (!peerChan) return;
        peerChan.setSender(null);
        peers.delete(sessionId);
    }

    const multi = {
        ...base,
        add,
        remove,

        call(data, ordered) {
            // Если сообщение пришло от уже зарегистрированного sessionId — маршрутизируем в его персональный канал
            if (data.from && peers.has(data.from)) {
                return peers.get(data.from).call(data, ordered);
            }

            // Иначе обрабатываем на общем уровне (например, начальный запрос join)
            return base.call(data, ordered);
        },
    };

    return multi;
}

function example() {
    const multichan = createMultiChannel({ ordered: true });
    multichan.pipe(withAddressing(fromTransport(wsTransport), 'server'));

    multichan.on('join', async (data) => {
        // 1. Создаём персональный сигнальный подканал по sessionId из join
        const newSubChan = multichan.add(data.sessionId);

        // 2. Поднимаем WebRTC и проводим обмен offer / answer через этот подканал
        const rtcTransport = newRtcTransport();
        const offer = await rtcTransport.createOffer();
        newSubChan.send({ offer }); // Уйдёт в WS как { offer, to: data.sessionId, from: 'server' }

        const answer = await newSubChan.waitOnce('answer'); // Поймает { answer, from: data.sessionId }
        await rtcTransport.processAnswer(answer);

        // 3. Теперь у нас есть готовый rtcTransport и персональный ws-подканал newSubChan,
        // которые можно отдать в игровой канал игрока или в сплиттер:
        const playerGameChan = createChannel({ ordered: true });
        playerGameChan.pipe(
            withIdempotency(
                createSplitter({
                    ws: newSubChan.channel('game'),
                    rtc: fromTransport(rtcTransport),
                }),
            ),
        );
    });
}