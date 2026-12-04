function createChannel(transport, ordered = false) {
    let primaryListener = null; // Для прямых вызовов channel.on() — перезаписывается
    const subListeners = new Set(); // Для подканалов и waitOnce — работают параллельно
    let executionChain = Promise.resolve();

    const runListener = (listener, data) => {
        if (ordered) {
            executionChain = executionChain
                .then(async () => await listener(data))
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

    const unsubscribeTransport = transport.on((data) => {
        if (primaryListener) {
            runListener(primaryListener, data);
        }
        for (const sub of subListeners) {
            runListener(sub, data);
        }
    });

    // Внутренняя подписка для подканалов (не перезаписывает primaryListener и соседние подканалы)
    const addSubListener = (cb) => {
        subListeners.add(cb);
        return () => subListeners.delete(cb);
    };

    const channel = {
        isOrdered: () => ordered,

        send: (data) => transport.send(data),

        // Прямая подписка: повторный вызов перезаписывает предыдущий
        on: (cb) => {
            primaryListener = cb;
            return () => {
                if (primaryListener === cb) primaryListener = null;
            };
        },

        // Создает подканал для каждого ключа и вешает обработчик на него
        onMap: (handlers) => {
            const subChannels = [];

            for (const [key, handler] of Object.entries(handlers)) {
                const sub = channel.channel(key);
                sub.on(handler);
                subChannels.push(sub);
            }

            // Возвращаем функцию отписки, которая уничтожит все созданные подканалы
            return () => {
                for (const sub of subChannels) {
                    sub.destroy();
                }
            };
        },

        // Одноразовое ожидание через временный подканал
        waitOnce: (key) => {
            return new Promise((resolve) => {
                const sub = channel.channel(key, false);
                sub.on((data) => {
                    sub.destroy();
                    resolve(data);
                });
            });
        },

        pipe: (target) => {
            return addSubListener((data) => target.send(data));
        },

        channel: (name, subOrdered = ordered) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => addSubListener((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        destroy: () => {
            primaryListener = null;
            subListeners.clear();
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}


function createChannel(transport, ordered = false) {
    const listeners = new Set();
    let executionChain = Promise.resolve();

    const runListener = (listener, data) => {
        if (ordered) {
            executionChain = executionChain
                .then(async () => {
                    // Проверяем, не был ли слушатель отписан за время ожидания в очереди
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

    // Единая подписка на базовый транспорт
    const unsubscribeTransport = transport.on((data) => {
        for (const listener of [...listeners]) {
            runListener(listener, data);
        }
    });

    // Внутренний метод: просто добавляет слушателя в пул
    const subscribe = (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
    };

    const channel = {
        isOrdered: () => ordered,

        send: (data) => transport.send(data),

        // Внешний вызов: сбрасывает ВСЕ текущие подписки канала и вешает новую
        on: (cb) => {
            listeners.clear();
            if (!cb) return () => {};
            return subscribe(cb);
        },

        // Создает подканалы (они подписываются через subscribe и не затирают друг друга)
        onMap: (handlers, subOrdered = ordered) => {
            // Предварительно очищаем старые подписки на текущем канале,
            // чтобы повторный вызов onMap работал так же предсказуемо, как on
            listeners.clear();

            const subChannels = Object.entries(handlers).map(([key, handler]) => {
                const sub = channel.channel(key, subOrdered);
                sub.on(handler);
                return sub;
            });

            return () => {
                for (const sub of subChannels) {
                    sub.destroy();
                }
            };
        },

        // Одноразовое ожидание через временный подканал (добавляется в пул, не сбрасывая остальное)
        waitOnce: (key) => {
            return new Promise((resolve) => {
                const sub = channel.channel(key, false);
                sub.on((data) => {
                    sub.destroy();
                    resolve(data);
                });
            });
        },

        // Пайп также добавляется как дополнительный подписчик
        pipe: (target) => {
            return subscribe((data) => target.send(data));
        },

        // Подканал подписывается через внутренний subscribe, поэтому их может быть сколько угодно
        channel: (name, subOrdered = ordered) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => subscribe((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        destroy: () => {
            listeners.clear();
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}

/**
 * Объединяет массив каналов в единый транспорт { send, on }.
 * Отправка дублируется во все каналы.
 * Входящие сообщения собираются со всех каналов и передаются в единый коллбэк.
 */
function createSplitter(channels) {
    return {
        send: (data) => {
            for (const ch of channels) {
                ch.send(data);
            }
        },

        on: (cb) => {
            // Подписываемся на каждый канал и собираем функции отписки
            const unsubscribers = channels.map((ch) => ch.on(cb));

            // Возвращаем общую функцию отписки от всех каналов сразу
            return () => {
                for (const unsub of unsubscribers) {
                    unsub();
                }
            };
        }
    };
}

function createChannel(transport, ordered = false) {
    const listeners = new Set();     // Игровые обработчики и подканалы (сбрасываются при on/onMap)
    const pipeListeners = new Set(); // Сетевые пайпы и мосты (не сбрасываются при on/onMap)
    let executionChain = Promise.resolve();

    const runListener = (listener, data, checkSet) => {
        if (ordered) {
            executionChain = executionChain
                .then(async () => {
                    if (checkSet.has(listener)) {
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

    const unsubscribeTransport = transport.on((data) => {
        for (const listener of [...listeners]) {
            runListener(listener, data, listeners);
        }
        for (const pipeFn of [...pipeListeners]) {
            runListener(pipeFn, data, pipeListeners);
        }
    });

    const subscribe = (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
    };

    const channel = {
        isOrdered: () => ordered,

        send: (data) => transport.send(data),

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

        waitOnce: (key) => {
            return new Promise((resolve) => {
                const sub = channel.channel(key, false);
                sub.on((data) => {
                    sub.destroy();
                    resolve(data);
                });
            });
        },

        // Односторонняя пересылка (не затирается при вызове channel.on)
        pipe: (target) => {
            const forward = (data) => target.send(data);
            pipeListeners.add(forward);
            return () => pipeListeners.delete(forward);
        },

        // Двусторонний мост между двумя каналами (защищен от эха)
        bridge: (target) => {
            let isForwarding = false;

            const unsubOut = channel.pipe({
                send: (data) => {
                    if (isForwarding) return;
                    isForwarding = true;
                    try {
                        target.send(data);
                    } finally {
                        isForwarding = false;
                    }
                }
            });

            const unsubIn = target.pipe({
                send: (data) => {
                    if (isForwarding) return;
                    isForwarding = true;
                    try {
                        channel.send(data);
                    } finally {
                        isForwarding = false;
                    }
                }
            });

            // Возвращает функцию полного разрыва моста
            return () => {
                unsubOut();
                unsubIn();
            };
        },

        channel: (name, subOrdered = ordered) => {
            return createChannel({
                send: (data) => channel.send({ [name]: data }),
                on: (cb) => subscribe((packet) => {
                    if (name in packet) return cb(packet[name]);
                })
            }, subOrdered);
        },

        destroy: () => {
            listeners.clear();
            pipeListeners.clear();
            if (unsubscribeTransport) unsubscribeTransport();
        }
    };

    return channel;
}
