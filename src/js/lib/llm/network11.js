function createChannel(transport, ordered = false) {
    let currentListener = null;
    let executionChain = Promise.resolve();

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

        // Диспетчер: вызывает обработчик из карты по ключу пришедшего объекта
        onMap: (handlers) => {
            return channel.on(async (packet) => {
                for (const key of Object.keys(handlers)) {
                    if (key in packet) {
                        await handlers[key](packet[key], packet);
                    }
                }
            });
        },

        // Одноразовое ожидание пакета с конкретным ключом
        waitOnce: (key) => {
            return new Promise((resolve) => {
                const unsub = channel.on((packet) => {
                    if (key in packet) {
                        unsub();
                        resolve(packet[key]);
                    }
                });
            });
        },

        pipe: (target) => {
            return channel.on((data) => target.send(data));
        },

        channel: (name, subOrdered = ordered) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => channel.on((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        destroy: () => {
            currentListener = null;
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}

/**
 * Создает виртуальную сеть (коммутатор) для любого количества клиентов.
 * Рассылает сообщение синхронно всем зарегистрированным инстансам, кроме отправителя.
 */
function createFakeNetwork() {
    const nodes = new Map();

    return {
        getInstance(id) {
            return {
                send: (data) => {
                    const serialized = JSON.stringify(data);

                    for (const [nodeId, listener] of nodes.entries()) {
                        if (nodeId !== id && listener) {
                            listener(JSON.parse(serialized));
                        }
                    }
                },

                on: (cb) => {
                    nodes.set(id, cb);

                    return () => {
                        if (nodes.get(id) === cb) {
                            nodes.delete(id);
                        }
                    };
                }
            };
        }
    };
}
