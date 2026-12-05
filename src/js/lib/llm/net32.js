// 1. Разрешаем широковещательный адрес '*' в withAddressing на клиентах
function withAddressing(target, myId) {
    return {
        ...target,

        call(data, ordered = false) {
            if (data.to !== myId && data.to !== '*') return;
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, from: myId });
        },
    };
}

// 2. На сервере: общий сплиттер содержит 1 широковещательный WS-канал + N персональных RTC
const gameSplitter = createSplitter({
    wsAll: withRecipient(multichan.channel('game'), '*'),
});

const serverGameChan = createChannel({ ordered: true });
serverGameChan.pipe(withIdempotency(gameSplitter));

// 3. При подключении нового клиента:
multichan.on('join', async (data) => {
    const newSubChan = multichan.add(data.sessionId);

    const rtcTransport = newRtcTransport();
    const offer = await rtcTransport.createOffer();
    newSubChan.send({ offer });

    const answer = await newSubChan.waitOnce('answer');
    await rtcTransport.processAnswer(answer);

    const rtcChan = fromTransport(rtcTransport);

    // Добавляем только его RTC в общий сплиттер (WS уже покрыт одной общей веткой wsAll)
    gameSplitter.add(data.sessionId, rtcChan);

    // А входящие игровые пакеты из его персонального WS-подканала направляем в общую шину
    newSubChan.channel('game').setCallback((msg) => {
        serverGameChan.call(msg);
    });
});

function example() {
    // 1. Обновляем withAddressing на клиентах (и сервере), чтобы пропускать широковещательный '*'
    function withAddressing(target, myId) {
        return {
            ...target,

            call(data, ordered = false) {
                if (data.to !== myId && data.to !== '*') return;
                return target.call(data, ordered);
            },

            send(data) {
                return target.send({ ...data, from: myId });
            },
        };
    }

// 2. Корневой транспорт сервера
    const mainChan = createChannel();
    mainChan.pipe(withAddressing(fromTransport(wsTransport), 'server'));

// 3. Слой сигнализации: работает исключительно в подканале "network"
    const networkSubChan = mainChan.channel('network');
    const multichan = createMultiChannel({ ordered: true });
    multichan.pipe(networkSubChan);

// 4. Слой игры: одна общая ветка WS на всех + динамические RTC-ветки по мере подключения игроков
    const gameSplitter = createSplitter({
        wsAll: withRecipient(mainChan.channel('game'), '*'),
    });

    const serverGameChan = createChannel({ ordered: true });
    serverGameChan.pipe(withIdempotency(gameSplitter));

// 5. Подключение клиентов и добавление их RTC в игровой сплиттер
    multichan.on('join', async (data) => {
        const newSubChan = multichan.add(data.sessionId);

        const rtcTransport = newRtcTransport();
        const offer = await rtcTransport.createOffer();
        newSubChan.send({ offer });

        const answer = await newSubChan.waitOnce('answer');
        await rtcTransport.processAnswer(answer);

        // Добавляем персональный WebRTC-канал клиента в общий игровой сплиттер
        gameSplitter.add(data.sessionId, fromTransport(rtcTransport));
    });


}

function example2() {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

// Адресация работает именно внутри ветки network!
    const networkSubChan = mainChan.channel('network');
    const multichan = createMultiChannel({ ordered: true });
    multichan.pipe(withAddressing(networkSubChan, 'server'));

// А игра в ветке game идёт напрямую без фильтрации по to/from
    const gameSplitter = createSplitter({
        wsAll: mainChan.channel('game'),
    });
}
