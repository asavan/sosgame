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

function createTransportChannel(transport, { ordered = false } = {}) {
    const listener = createListener();

    transport.on('message', (data) => {
        listener.call(data, ordered);
    });

    function wrap(targetListener, sendFn) {
        const subChannels = new Map();

        return {
            ...targetListener,
            send: sendFn,
            channel(name) {
                if (!subChannels.has(name)) {
                    const subListener = targetListener.on(name);
                    const subChannel = wrap(subListener, (data) => sendFn({ [name]: data }));
                    subChannels.set(name, subChannel);
                }
                return subChannels.get(name);
            },
        };
    }

    return wrap(listener, (data) => transport.send(data));
}

function createTransportChannel(transport, { ordered = false } = {}) {
    const listener = createListener();

    transport.on('message', (data) => {
        listener.call(data, ordered);
    });

    function wrap(targetListener, sendFn) {
        const subChannels = new Map();

        const ch = {
            ...targetListener,
            send: sendFn,
            channel(name) {
                if (!subChannels.has(name)) {
                    const subListener = targetListener.on(name);
                    // Вызываем именно ch.send, чтобы после pipe(ch, network) подканалы тоже слали в network
                    const subChannel = wrap(subListener, (data) => ch.send({ [name]: data }));
                    subChannels.set(name, subChannel);
                }
                return subChannels.get(name);
            },
        };

        return ch;
    }

    return wrap(listener, (data) => transport.send(data));
}


function pipe(left, right) {
    left.send = (data) => right.send(data);

    right.setCallback((data) => left.call(data));
}

function withRecipient(target, to) {
    return {
        ...target,

        send(data) {
            return target.send({ ...data, to });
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
