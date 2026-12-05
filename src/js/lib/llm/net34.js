// 1. Чистая обёртка адресации (не трогает вложенные объекты)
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

// ==========================================
// Серверная часть
// ==========================================

function startServer(wsTransport, serverSessionId = crypto.randomUUID()) {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    const multichan = createMultiChannel({ ordered: true });
    multichan.pipe(withAddressing(mainChan.channel('network'), serverSessionId));

    const gameSplitter = createSplitter({
        wsAll: mainChan.channel('game'),
    });

    const serverGameChan = createChannel({ ordered: true });
    serverGameChan.pipe(withIdempotency(gameSplitter));

    multichan.on('join', async (data) => {
        const newSubChan = multichan.add(data.sessionId);

        const rtcTransport = newRtcTransport();
        const offer = await rtcTransport.createOffer();

        // Отправляем ответ в чистой структуре { remote: { sessionId, offer } }
        newSubChan.send({
            remote: {
                sessionId: serverSessionId,
                offer,
            },
        });

        const answer = await newSubChan.waitOnce('answer');
        await rtcTransport.processAnswer(answer);

        gameSplitter.add(data.sessionId, fromTransport(rtcTransport));
    });

    return { serverGameChan, multichan, gameSplitter, serverSessionId };
}

// ==========================================
// Клиентская часть
// ==========================================

async function startClient(wsTransport, sessionId = crypto.randomUUID()) {
    const mainChan = createChannel();
    mainChan.pipe(fromTransport(wsTransport));

    const gameSplitter = createSplitter({
        ws: mainChan.channel('game'),
    });

    const clientGameChan = createChannel({ ordered: true });
    clientGameChan.pipe(withIdempotency(gameSplitter));

    const addressedNetwork = withAddressing(mainChan.channel('network'), sessionId);
    const networkChan = createChannel({ ordered: true });

    // 1. Первый запрос отправляем на '*'
    networkChan.pipe(withRecipient(addressedNetwork, '*'));

    // 2. Ждём объект remote через обычный waitOnce
    const remotePromise = networkChan.waitOnce('remote');
    networkChan.send({ join: { sessionId } });

    const { sessionId: serverSessionId, offer } = await remotePromise;

    // 3. Переключаем networkChan на персональное общение с конкретным сервером
    networkChan.pipe(withRecipient(addressedNetwork, serverSessionId));

    // 4. Передаём нетронутый offer в WebRTC и отправляем answer
    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChan.send({ answer });

    gameSplitter.add('rtc', fromTransport(rtcTransport));

    return {
        clientGameChan,
        gameSplitter,
        networkChan,
        sessionId,
        serverSessionId,
    };
}
