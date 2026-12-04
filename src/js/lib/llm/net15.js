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

    return {
        ...listener,
        send(data) {
            return transport.send(data);
        },
    };
}

function withAddressing(target, myId) {
    return {
        ...target,

        call(data, ordered = false) {
            if (data.to !== myId) return;
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, from: myId });
        },
    };
}
