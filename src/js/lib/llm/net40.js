// 1. Декоратор для сервера: автоматически подмешивает ping в каждое исходящее сообщение транспорта
function withPing(target, transportName) {
    return {
        ...target,

        send(data) {
            return target.send({
                ...data,
                telemetry: {
                    ping: crypto.randomUUID(),
                    date: Date.now(),
                    transport: transportName,
                },
            });
        },
    };
}

// 2. Настройка приёма телеметрии на верхнем уровне канала (mainChan или rtcRoot)
function listenTelemetry(rootChan, { role, onMetric } = {}) {
    rootChan.on('telemetry', (payload) => {
        // Клиент отвечает pong в тот же транспортный канал
        if (role === 'client' && payload.ping) {
            rootChan.send({
                telemetry: {
                    pong: payload.ping,
                    date: Date.now(),
                    transport: payload.transport,
                },
            });
        }

        // Сервер фиксирует ответ клиента
        if (role === 'server' && payload.pong) {
            onMetric?.(payload);
        }
    });
}

// Специально для WS, чтобы telemetry был на одном уровне с game, а не внутри него:
const wsGameBranch = role === 'server'
    ? {
        ...mainChan.channel('game'),
        send(data) {
            return mainChan.send({
                game: data,
                telemetry: {
                    ping: crypto.randomUUID(),
                    date: Date.now(),
                    transport: 'ws',
                },
            });
        },
    }
    : mainChan.channel('game');


function withPing(target, transportName, onMetric) {
    const pending = new Map(); // pingId -> sentDate

    return {
        ...target,

        // 1. При любой отправке добавляем свой ping
        send(data) {
            if (data?.telemetry) {
                return target.send(data);
            }

            const pingId = crypto.randomUUID();
            const now = Date.now();
            pending.set(pingId, now);

            return target.send({
                ...data,
                telemetry: {
                    ping: pingId,
                    date: now,
                    transport: transportName,
                },
            });
        },

        // 2. При получении обрабатываем чужой ping и свой pong
        call(data, ordered) {
            const telemetry = data?.telemetry;

            if (telemetry) {
                // Пришёл чужой ping — сразу отвечаем pong в этот же канал
                if (telemetry.ping) {
                    target.send({
                        telemetry: {
                            pong: telemetry.ping,
                            date: Date.now(),
                            transport: telemetry.transport,
                        },
                    });
                }

                // Пришёл ответный pong на наш ping — считаем статистику
                if (telemetry.pong && pending.has(telemetry.pong)) {
                    const sentDate = pending.get(telemetry.pong);
                    pending.delete(telemetry.pong);

                    onMetric?.({
                        pingId: telemetry.pong,
                        transport: telemetry.transport || transportName,
                        rtt: Date.now() - sentDate,
                        remoteDate: telemetry.date,
                    });
                }

                // Если пакет был чисто служебным (только telemetry) — дальше в игру не пускаем
                const { telemetry: _, ...rest } = data;
                if (Object.keys(rest).length === 0) return;

                return target.call(rest, ordered);
            }

            return target.call(data, ordered);
        },
    };
}

// 1. Обёртка withPing: подмешивает ping при отправке и считает RTT при получении pong
function withPing(target, transportName, onMetric) {
    const pending = new Map(); // pingId -> sentDate

    function handleIncoming(data, forward) {
        const pongId = data?.telemetry?.pong;

        if (pongId && pending.has(pongId)) {
            const sentDate = pending.get(pongId);
            pending.delete(pongId);

            onMetric?.({
                pingId: pongId,
                transport: data.telemetry.transport || transportName,
                rtt: Date.now() - sentDate,
                remoteDate: data.telemetry.date,
            });

            // Если пакет содержал только телеметрию — отсекаем его дальше
            const { telemetry, ...rest } = data;
            if (Object.keys(rest).length === 0) return;
            return forward(rest);
        }

        return forward(data);
    }

    return {
        ...target,

        send(data) {
            if (data?.telemetry) {
                return target.send(data);
            }

            const pingId = crypto.randomUUID();
            const now = Date.now();
            pending.set(pingId, now);

            return target.send({
                ...data,
                telemetry: {
                    ping: pingId,
                    date: now,
                    transport: transportName,
                },
            });
        },

        call(data, ordered) {
            return handleIncoming(data, (cleanData) => target.call(cleanData, ordered));
        },

        setCallback(cb) {
            target.setCallback(
                cb ? (data) => handleIncoming(data, cb) : null,
            );
        },
    };
}

// 2. Обёртка withPong: ловит входящий ping и сразу отправляет pong в тот же канал
function withPong(target) {
    function handleIncoming(data, forward) {
        const ping = data?.telemetry?.ping;

        if (ping) {
            target.send({
                telemetry: {
                    pong: ping,
                    date: Date.now(),
                    transport: data.telemetry.transport,
                },
            });

            // Если пакет содержал только телеметрию — отсекаем его дальше
            const { telemetry, ...rest } = data;
            if (Object.keys(rest).length === 0) return;
            return forward(rest);
        }

        return forward(data);
    }

    return {
        ...target,

        call(data, ordered) {
            return handleIncoming(data, (cleanData) => target.call(cleanData, ordered));
        },

        setCallback(cb) {
            target.setCallback(
                cb ? (data) => handleIncoming(data, cb) : null,
            );
        },
    };
}




// Использование в сплиттере:
const splitter = createSplitter({
    ws: createWrappedBranch(
        mainChan.channel('game'),
        (ch) => withPing(ch, 'ws', onMetric),
        withPong,
    ),
});

// Динамическое добавление WebRTC-ветки:
splitter.add(
    peerId,
    createWrappedBranch(
        fromTransport(rtcTransport),
        (ch) => withPing(ch, peerId, onMetric),
        withPong,
    ),
);
