/**
 * Создает базовый канал на основе транспорта { send, on }
 */
function createChannel(transport, { ordered = false } = {}) {
    const listeners = new Set();

    // Очередь промисов для последовательного выполнения асинхронных обработчиков
    let executionChain = Promise.resolve();

    // Подписываемся на низкоуровневый транспорт один раз
    const unsubscribeTransport = transport.on((data) => {
        if (ordered) {
            // Если канал упорядоченный, выстраиваем вызовы в строгую очередь
            executionChain = executionChain
                .then(async () => {
                    for (const listener of listeners) {
                        await listener(data);
                    }
                })
                .catch((err) => {
                    console.error('[Ordered Channel Error]:', err);
                });
        } else {
            // Если неупорядоченный — запускаем параллельно (fire-and-forget)
            for (const listener of listeners) {
                try {
                    const res = listener(data);
                    if (res instanceof Promise) {
                        res.catch((err) => console.error('[Unordered Channel Error]:', err));
                    }
                } catch (err) {
                    console.error('[Channel Sync Error]:', err);
                }
            }
        }
    });

    const channel = {
        isOrdered: () => ordered,

        send: (data) => {
            transport.send(data);
        },

        on: (cb) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
        },

        // Присоединение одного канала к другому (Конвейер)
        pipe: (targetChannel) => {
            // Всё, что приходит в этот канал, отправляется в targetChannel
            return channel.on((data) => {
                // Если целевой канал может быть асинхронным, возвращаем результат send
                return targetChannel.send(data);
            });
        },

        // Метод для полной очистки ресурсов
        destroy: () => {
            listeners.clear();
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}

/**
 * Превращает неупорядоченный (асинхронный) канал в упорядоченный (последовательный)
 */
function toOrderedChannel(sourceChannel) {
    // Если канал уже упорядоченный, просто возвращаем его же (или оборачиваем для изоляции)
    if (sourceChannel.isOrdered()) {
        return sourceChannel;
    }

    // Создаем виртуальный транспорт поверх исходного канала
    const bridgeTransport = {
        send: (data) => sourceChannel.send(data),
        on: (cb) => sourceChannel.on(cb)
    };

    // Оборачиваем в канал с флагом ordered: true
    return createChannel(bridgeTransport, { ordered: true });
}

function createVirtualTransportPair() {
    const listenersA = new Set();
    const listenersB = new Set();

    const transportA = {
        send: (data) => {
            // Имитируем асинхронность сети через queueMicrotask или setTimeout
            queueMicrotask(() => {
                // Глубокое копирование защитит от случайной мутации объектов в памяти
                const cloned = structuredClone(data);
                listenersB.forEach((cb) => cb(cloned));
            });
        },
        on: (cb) => {
            listenersA.add(cb);
            return () => listenersA.delete(cb);
        }
    };

    const transportB = {
        send: (data) => {
            queueMicrotask(() => {
                const cloned = structuredClone(data);
                listenersA.forEach((cb) => cb(cloned));
            });
        },
        on: (cb) => {
            listenersB.add(cb);
            return () => listenersB.delete(cb);
        }
    };

    return [transportA, transportB];
}

/**
 * Декорирует существующий канал для маршрутизации по ID.
 * Не создает новый канал и новую очередь, а проксирует методы исходного.
 */
function withAddressing(channel, myId) {
    const addressedChannel = {
        ...channel,

        send: (data) => {
            return channel.send({ ...data, from: myId });
        },

        on: (cb) => {
            return channel.on((packet) => {
                if (packet.to === undefined || packet.to === 'all' || packet.to === myId) {
                    return cb(packet);
                }
            });
        },

        pipe: (targetChannel) => {
            return addressedChannel.on((data) => targetChannel.send(data));
        }
    };

    return addressedChannel;
}

/**
 * Добавляет к базовым методам { send, on, isOrdered } общие методы pipe и channel
 */
function enhanceChannel(base) {
    const api = {
        ...base,

        pipe: (targetChannel) => {
            return api.on((data) => targetChannel.send(data));
        },

        channel: (name, ordered = base.isOrdered()) => {
            // Создаем транспорт для подканала
            const subTransport = {
                send: (data) => api.send({ [name]: data }),
                on: (cb) => {
                    return api.on((packet) => {
                        // Пропускаем только пакеты, содержащие ключ `name`
                        if (name in packet && packet[name] !== undefined) {
                            return cb(packet[name]);
                        }
                    });
                }
            };

            // Если упорядоченность совпадает с родительской (или родитель уже ordered,
            // а нам не нужна отдельная очередь), можно обойтись легким декоратором
            if (ordered === base.isOrdered()) {
                return enhanceChannel({
                    isOrdered: () => ordered,
                    send: subTransport.send,
                    on: subTransport.on,
                    destroy: base.destroy // опционально: или пустая функция, чтобы не убить родителя
                });
            }

            // Если родитель неупорядоченный, а подканал запросили ordered: true —
            // создаем канал с собственной очередью исполнения
            return createChannel(subTransport, { ordered });
        }
    };

    return api;
}

/**
 * Фабрика базового канала по транспорту
 */
function createChannel(transport, { ordered = false } = {}) {
    const listeners = new Set();
    let executionChain = Promise.resolve();

    const unsubscribeTransport = transport.on((data) => {
        if (ordered) {
            executionChain = executionChain
                .then(async () => {
                    for (const listener of listeners) {
                        await listener(data);
                    }
                })
                .catch((err) => console.error('[Ordered Channel Error]:', err));
        } else {
            for (const listener of listeners) {
                try {
                    const res = listener(data);
                    if (res instanceof Promise) {
                        res.catch((err) => console.error('[Unordered Channel Error]:', err));
                    }
                } catch (err) {
                    console.error('[Channel Sync Error]:', err);
                }
            }
        }
    });

    return enhanceChannel({
        isOrdered: () => ordered,
        send: (data) => transport.send(data),
        on: (cb) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
        },
        destroy: () => {
            listeners.clear();
            if (unsubscribeTransport) unsubscribeTransport();
        }
    });
}

function withAddressing(channel, myId) {
    return enhanceChannel({
        ...channel,

        send: (data) => {
            return channel.send({ ...data, from: myId });
        },

        on: (cb) => {
            return channel.on((packet) => {
                if (packet.to === undefined || packet.to === 'all' || packet.to === myId) {
                    return cb(packet);
                }
            });
        }
    });
}

const [clientT, serverT] = createVirtualTransportPair();

// Основной канал — неупорядоченный (быстрый)
const rootNet = createChannel(clientT, { ordered: false });
const serverNet = createChannel(serverT, { ordered: false });

// Создаем подканал 'game' (упорядоченный) и внутри него подканал 'round'
const gameChannel = rootNet.channel('game', true);
const roundChannel = gameChannel.channel('round'); // унаследует ordered = true

// А для чата делаем параллельный неупорядоченный подканал
const chatChannel = rootNet.channel('chat', false);

// Подписываемся на уровень раунда
roundChannel.on(async (data) => {
    console.log('[Round получил]:', data); // -> { move: 15 }
});

// Имитируем приход пакета с сервера
serverNet.send({ game: { round: { move: 15 } } });

// Отправляем ответ из подканала round
roundChannel.send({ status: 'ok' });
// Сервер получит: { game: { round: { status: 'ok' } } }

/**
 * Создает канал из любого транспорта { send, on }.
 * Поддерживает только одного активного подписчика (повторный on перезаписывает предыдущего).
 */
function createChannel(transport, ordered = false) {
    let currentListener = null;
    let executionChain = Promise.resolve();

    // Подписываемся на транспорт один раз и запоминаем функцию отписки
    const unsubscribeTransport = transport.on((data) => {
        const listener = currentListener;
        if (!listener) return;

        if (ordered) {
            executionChain = executionChain
                .then(async () => {
                    if (currentListener === listener) {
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
    });

    const channel = {
        isOrdered: () => ordered,

        send: (data) => transport.send(data),

        on: (cb) => {
            currentListener = cb;
            return () => {
                if (currentListener === cb) currentListener = null;
            };
        },

        pipe: (target) => {
            return channel.on((data) => target.send(data));
        },

        // Подканал — это просто новый канал, для которого транспортом выступает текущий канал
        channel: (name, subOrdered = ordered) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => channel.on((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        // Просто снимаем свою подписку с транспорта (для сокета — снимет listener, для родителя — отпишет подканал)
        destroy: () => {
            currentListener = null;
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}

function withAddressing(channel, myId) {
    const decorated = {
        ...channel,

        send: (data) => channel.send({ ...data, from: myId }),

        on: (cb) => channel.on((packet) => {
            if (packet.to === undefined || packet.to === 'all' || packet.to === myId) {
                return cb(packet);
            }
        }),

        pipe: (target) => decorated.on((data) => target.send(data)),

        channel: (name, subOrdered = channel.isOrdered()) => {
            return createChannel({
                send: (data) => decorated.send({ [name]: data }),
                on: (cb) => decorated.on((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        }
    };

    return decorated;
}

