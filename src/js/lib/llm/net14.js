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
                if (!data || typeof data !== 'object') return;

                const tasks = [];
                for (const [key, value] of Object.entries(data)) {
                    if (subListeners.has(key)) {
                        const sub = subListeners.get(key);
                        tasks.push(sub.call(value));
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

        let taskPromise;
        if (ordered) {
            const previousTasks = Array.from(inFlight);
            taskPromise = Promise.allSettled(previousTasks).then(() => execute());
        } else {
            taskPromise = execute();
        }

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

// Обертка, превращающая транспорт в канал
function createTransportChannel(transport, { ordered = false } = {}) {
    const listener = createListener();

    transport.on('message', (data) => {
        listener.call(data, ordered);
    });

    return {
        ...listener,
        send(data) {
            return transport.send(data);
        },
    };
}

// Простейший локальный канал (соединяет send и call напрямую)
function createLocalChannel() {
    const listener = createListener();

    return {
        ...listener,
        send(data, ordered = false) {
            return listener.call(data, ordered);
        },
    };
}

function withAddressing(target, myId) {
    return {
        ...target,

        call(data, ordered = false) {
            if (!data || typeof data !== 'object' || data.to !== myId) {
                return;
            }
            return target.call(data, ordered);
        },

        send(data) {
            const payload = data && typeof data === 'object'
                ? { ...data, from: myId }
                : { data, from: myId };

            return target.send(payload);
        },
    };
}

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

// Фабрика, превращающая пару (listener + sendFn) в полноценный канал с поддержкой .channel(name)
function buildChannel(listener, sendFn) {
    const subChannels = new Map();

    function channel(name) {
        if (!subChannels.has(name)) {
            const subListener = listener.on(name);
            const subChannel = buildChannel(subListener, (data) => sendFn({ [name]: data }));
            subChannels.set(name, subChannel);
        }
        return subChannels.get(name);
    }

    return {
        ...listener,
        send: sendFn,
        channel,
    };
}

function createTransportChannel(transport, { ordered = false } = {}) {
    const listener = createListener();

    transport.on('message', (data) => {
        listener.call(data, ordered);
    });

    return buildChannel(listener, (data) => transport.send(data));
}
