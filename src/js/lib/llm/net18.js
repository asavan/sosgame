// --- 1. Базовые примитивы ---

function createListener() {
    let handler = null;
    let isRouter = false;
    const subListeners = new Map();
    const inFlight = new Set();

    function setCallback(cb) {
        isRouter = false;
        subListeners.clear();
        handler = cb;
    }

    function on(type, cb) {
        if (!isRouter) {
            isRouter = true;
            subListeners.clear();

            handler = async (data) => {
                const tasks = [];
                for (const [key, value] of Object.entries(data)) {
                    if (subListeners.has(key)) {
                        tasks.push(subListeners.get(key).call(value));
                    }
                }
                await Promise.all(tasks);
            };
        }

        let subListener = subListeners.get(type);
        if (!subListener) {
            subListener = createListener();
            subListeners.set(type, subListener);
        }

        if (cb) {
            subListener.setCallback(cb);
        }

        return subListener;
    }

    async function call(data, ordered = false) {
        if (!handler) return;

        const execute = async () => await handler(data);

        const taskPromise = ordered
            ? Promise.allSettled(Array.from(inFlight)).then(execute)
            : execute();

        inFlight.add(taskPromise);
        taskPromise.finally(() => {
            inFlight.delete(taskPromise);
        });

        return taskPromise;
    }

    return {
        setCallback,
        on,
        call,
    };
}

function createChannel(send = () => {}) {
    function wrap(targetListener, initialSend) {
        const subChannels = new Map();
        let currentSend = initialSend;
        let currentRight = null;

        const ch = {
            ...targetListener,

            send(data) {
                return currentSend(data);
            },

            channel(name) {
                if (!subChannels.has(name)) {
                    const subListener = targetListener.on(name);
                    const subChannel = wrap(subListener, (data) => ch.send({ [name]: data }));
                    subChannels.set(name, subChannel);
                }
                return subChannels.get(name);
            },

            pipe(right) {
                if (currentRight && currentRight !== right) {
                    currentRight.setCallback(null);
                }
                currentRight = right;
                currentSend = (data) => right.send(data);
                right.setCallback((data) => ch.call(data));
            },
        };

        return ch;
    }

    return wrap(createListener(), send);
}

function createTransportChannel(transport, { ordered = false } = {}) {
    const ch = createChannel((data) => transport.send(data));

    transport.on('message', (data) => {
        ch.call(data, ordered);
    });

    return ch;
}

// --- 2. Обёртки и сплиттер ---

function withIdempotency(target, maxSize = 1000) {
    const seen = new Set();

    return {
        ...target,

        call(data, ordered = false) {
            const token = data.idempotency;
            if (typeof token !== 'string' || seen.has(token)) {
                return;
            }

            if (maxSize > 0) {
                if (seen.size >= maxSize) {
                    const oldestToken = seen.values().next().value;
                    seen.delete(oldestToken);
                }
                seen.add(token);
            }

            return target.call(data, ordered);
        },

        send(data) {
            return target.send({
                ...data,
                idempotency: crypto.randomUUID(),
            });
        },
    };
}

function createSplitter(initialChannels = []) {
    const channels = new Set();
    const base = createChannel((data) => {
        for (const ch of channels) {
            ch.send(data);
        }
    });

    function add(ch) {
        if (channels.has(ch)) return;
        channels.add(ch);
        ch.setCallback((data) => base.call(data));
    }

    function remove(ch) {
        if (!channels.has(ch)) return;
        channels.delete(ch);
        ch.setCallback(null);
    }

    for (const ch of initialChannels) {
        add(ch);
    }

    return {
        ...base,
        add,
        remove,
    };
}

// --- 3. Итоговая функция сборки ---

function setupGameNetwork(chanGame, wsTransport, rtcTransport, { maxIdempotencySize = 1000 } = {}) {
    // 1. В WebSocket игровые данные лежат внутри ключа "game"
    const wsGameChannel = createTransportChannel(wsTransport).channel('game');

    // 2. В WebRTC игровые данные идут напрямую
    const rtcGameChannel = createTransportChannel(rtcTransport);

    // 3. Объединяем оба канала в один и добавляем защиту от дубликатов
    const splitter = createSplitter([wsGameChannel, rtcGameChannel]);
    const networkChannel = withIdempotency(splitter, maxIdempotencySize);

    // 4. Склеиваем игровой канал с объединённой сетью
    chanGame.pipe(networkChannel);

    return {
        networkChannel,
        splitter,
        wsGameChannel,
        rtcGameChannel,
    };
}

// Создаём игровой канал и подписываемся на события
const chanGame = createChannel();
chanGame.on('move', (coords) => {
    console.log('Игрок сдвинулся (обработается ровно 1 раз):', coords);
});

// Подключаем оба транспорта
setupGameNetwork(chanGame, wsTransport, rtcTransport);

// Отправляем событие:
// - В wsTransport уйдёт:  { game: { move: { x: 1, y: 2 }, idempotency: '...' } }
// - В rtcTransport уйдёт: { move: { x: 1, y: 2 }, idempotency: '...' }
chanGame.send({ move: { x: 1, y: 2 } });


// 1. Обёртка для маркировки входящих сообщений именем сети
function withNetworkTag(target, networkName) {
    return {
        ...target,

        call(data, ordered = false) {
            return target.call({ ...data, _net: networkName }, ordered);
        },
    };
}

// 2. Модуль автоответа на ping (вешается на обеих сторонах)
function attachPongResponder(splitter) {
    const pingChannel = splitter.channel('_ping');

    pingChannel.on('req', ({ id, _net }) => {
        // Отправляем pong обратно (он уйдёт во все каналы, но прилетит с реальным _net того канала, по которому дошёл быстрее)
        pingChannel.send({ res: { id, responderNet: _net } });
    });
}

// 3. Тест каналов и отбор N самых быстрых
async function selectFastestChannels(splitter, namedChannels, { rounds = 10, keep = 2, timeout = 2000 } = {}) {
    const pingChannel = splitter.channel('_ping');
    const stats = new Map(); // networkName -> массив RTT в мс

    for (const name of Object.keys(namedChannels)) {
        stats.set(name, []);
    }

    // Ждём ответы по конкретному раунду
    for (let i = 0; i < rounds; i++) {
        const roundId = `${i}-${crypto.randomUUID()}`;
        const startTimes = new Map();
        const receivedFrom = new Set();

        await new Promise((resolve) => {
            const timer = setTimeout(resolve, timeout);

            pingChannel.on('res', ({ id }) => {
                // Фиксируем первый пришедший ответ по каждой сети для текущего раунда
                // (поскольку withNetworkTag на верхнем уровне, _net берём из корневого объекта через обёртку ниже)
            });

            // Подписываемся на уровень выше, чтобы видеть и _net, и res
            pingChannel.setCallback((msg) => {
                if (!msg.res || msg.res.id !== roundId) return;

                const net = msg._net;
                if (net && !receivedFrom.has(net) && startTimes.has(net)) {
                    receivedFrom.add(net);
                    const rtt = performance.now() - startTimes.get(net);
                    stats.get(net).push(rtt);

                    if (receivedFrom.size === Object.keys(namedChannels).length) {
                        clearTimeout(timer);
                        resolve();
                    }
                }
            });

            // Отправляем персональный пинг в каждый канал отдельно, чтобы точно замерить каждый
            for (const [name, ch] of Object.entries(namedChannels)) {
                startTimes.set(name, performance.now());
                ch.send({ _ping: { req: { id: roundId } } });
            }
        });
    }

    // Возвращаем стандартный роутер на pingChannel
    pingChannel.setCallback(null);
    attachPongResponder(splitter);

    // Считаем средний пинг и сортируем (неответившие получают Infinity)
    const ranking = Object.entries(namedChannels).map(([name, ch]) => {
        const times = stats.get(name);
        const avg = times.length > 0
            ? times.reduce((a, b) => a + b, 0) / times.length
            : Infinity;

        return { name, ch, avg };
    });

    ranking.sort((a, b) => a.avg - b.avg);

    // Оставляем только top `keep` каналов, остальные отключаем от сплиттера
    const kept = ranking.slice(0, keep);
    const dropped = ranking.slice(keep);

    for (const item of dropped) {
        splitter.remove(item.ch);
    }

    return { kept, dropped };
}
