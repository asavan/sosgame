function createListener(defaultOrdered = false) {
    let handler = null;
    let isRouter = false;
    const subListeners = new Map();
    let lastOrdered = Promise.resolve();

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

    function call(data, ordered = defaultOrdered) {
        if (!handler) return;

        if (!ordered) {
            return handler(data);
        }

        const next = lastOrdered.then(() => handler(data));
        lastOrdered = next.catch(() => {});

        return next;
    }

    return {
        setCallback,
        on,
        call,
    };
}

// Теперь createChannel принимает опции { ordered = false } первым аргументом
function createChannel({ ordered = false } = {}, send = () => {}) {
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

    return wrap(createListener(ordered), send);
}

// Транспортный канал не знает про ordered — он просто пробрасывает сообщения
function createTransportChannel(transport) {
    const ch = createChannel({}, (data) => transport.send(data));

    transport.on('message', (data) => {
        ch.call(data);
    });

    return ch;
}


function gamePlan() {
// Создаём игровой канал с гарантированной последовательной обработкой сообщений
    const gameChan = createChannel({ordered: true});

    gameChan.on('move', async (coords) => {
        await applyMove(coords);
    });

// Транспорты создаются без опций
    const wsRoot = createTransportChannel(wsTransport);
    const rtc1Root = createTransportChannel(rtcTransport1);
    const rtc2Root = createTransportChannel(rtcTransport2);

// При склейке через pipe входящие сообщения попадут в gameChan.call(data)
// и автоматически встанут в очередь согласно { ordered: true }
    gameChan.pipe(networkChannel);

}
