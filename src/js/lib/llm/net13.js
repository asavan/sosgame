/**
 * Создает канал. В качестве начального транспорта можно передать null,
 * сырой транспорт { send, on } или другой канал.
 */
function createChannel(initialTransport = null, ordered = false) {
    const listeners = new Set();
    let executionChain = Promise.resolve();

    let currentTransport = null;
    let unsubscribeTransport = null;

    const runListener = (listener, data) => {
        if (ordered) {
            executionChain = executionChain
                .then(async () => {
                    if (listeners.has(listener)) {
                        await listener(data);
                    }
                })
                .catch((err) => console.error('[Ordered Channel Error]:', err));
        } else {
            try {
                const res = listener(data);
                if (res instanceof Promise) {
                    res.catch((err) => console.error('[Unordered Channel Error]:', err));
                }
            } catch (err) {
                console.error('[Channel Sync Error]:', err);
            }
        }
    };

    // Обработчик входящих сообщений от текущего транспорта
    const handleIncoming = (data) => {
        for (const listener of [...listeners]) {
            runListener(listener, data);
        }
    };

    const subscribe = (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
    };

    const channel = {
        isOrdered: () => ordered,

        // Позволяет подключить или заменить транспорт/канал в любой момент
        setTransport: (nextTransport) => {
            // Отписываемся от предыдущего транспорта, если он был
            if (unsubscribeTransport) {
                unsubscribeTransport();
                unsubscribeTransport = null;
            }

            currentTransport = nextTransport;

            // Подписываемся на новый транспорт (если передали не null)
            if (currentTransport) {
                unsubscribeTransport = currentTransport.on(handleIncoming);
            }
        },

        send: (data) => {
            if (currentTransport) {
                currentTransport.send(data);
            }
        },

        on: (cb) => {
            listeners.clear();
            if (!cb) return () => {};
            return subscribe(cb);
        },

        onMap: (handlers, subOrdered = ordered) => {
            listeners.clear();
            const subChannels = Object.entries(handlers).map(([key, handler]) => {
                const sub = channel.channel(key, subOrdered);
                sub.on(handler);
                return sub;
            });

            return () => {
                for (const sub of subChannels) sub.destroy();
            };
        },

        waitOnce: (key, ord = false) => {
            return new Promise((resolve) => {
                const sub = channel.channel(key, ord);
                sub.on((data) => {
                    sub.destroy();
                    resolve(data);
                });
            });
        },

        channel: (name, subOrdered = false) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => subscribe((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        destroy: () => {
            listeners.clear();
            channel.setTransport(null);
        }
    };

    // Инициализируем начальный транспорт
    if (initialTransport) {
        channel.setTransport(initialTransport);
    }

    return channel;
}

// 1. При старте игры создаем канал без транспорта
const appChannel = createChannel(null, true);

// 2. Игровая логика подписывается на подканалы один раз
appChannel.channel('game').channel('round').onMap({
    async move(step) {
        console.log('Игрок походил:', step);
    }
});

// 3. Состоялся коннект (например, по WebSocket с адресацией)
function onNetworkConnected(rawTransport, myId) {
    const addressedNet = createChannel(withAddressing(rawTransport, myId), true);

    // Просто подключаем сеть к каналу игры
    appChannel.setTransport(addressedNet);
}

// 4. Связь оборвалась
function onNetworkDisconnected() {
    // Отключаем транспорт (внутренний unsubscribeTransport сработает автоматически)
    appChannel.setTransport(null);
}

// 5. Переподключились к другому серверу или через другой протокол (например, WebRTC)
// Все подписки в appChannel.channel('game') продолжают работать без изменений!
onNetworkConnected(newTransport, 'player_1');

/**
 * Создает транспорт-буфер.
 * Пока реальный транспорт не подключен (null), накапливает исходящие пакеты.
 * Как только вызван setTransport(realTransport), отправляет все накопленное.
 */
function createBufferedTransport({ maxBufferSize = 100 } = {}) {
    const outbox = [];
    let currentTransport = null;
    let incomingHandler = null;
    let unsubscribe = null;

    const flush = () => {
        while (outbox.length > 0 && currentTransport) {
            currentTransport.send(outbox.shift());
        }
    };

    return {
        setTransport: (nextTransport) => {
            if (unsubscribe) {
                unsubscribe();
                unsubscribe = null;
            }

            currentTransport = nextTransport;

            if (currentTransport) {
                if (incomingHandler) {
                    unsubscribe = currentTransport.on(incomingHandler);
                }
                flush();
            }
        },

        send: (data) => {
            if (currentTransport) {
                currentTransport.send(data);
            } else {
                if (outbox.length >= maxBufferSize) {
                    outbox.shift();
                }
                outbox.push(data);
            }
        },

        on: (cb) => {
            incomingHandler = cb;
            if (currentTransport) {
                if (unsubscribe) unsubscribe();
                unsubscribe = currentTransport.on(cb);
            }
            return () => {
                if (incomingHandler === cb) {
                    incomingHandler = null;
                    if (unsubscribe) {
                        unsubscribe();
                        unsubscribe = null;
                    }
                }
            };
        }
    };
}

// 1. Создаем буферизированный транспорт и отдаем его корневому каналу
const bufferedTransport = createBufferedTransport();
const net = createChannel(bufferedTransport, true);

// 2. Подканалы создаются стандартно — они ничего не знают про буфер
const roundChannel = net.channel('game').channel('round');

// 3. Пока сети нет — пакеты из любых подканалов автоматически ложатся в буфер
net.send({ type: 'HELLO' });
roundChannel.send({ move: 15 });

// 4. Сеть появилась — подключаем её в транспорт, и оба пакета мгновенно улетают
bufferedTransport.setTransport(wsTransport(ws));

// 5. Связь оборвалась — пакеты снова копятся в буфере
bufferedTransport.setTransport(null);

