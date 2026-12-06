export function createListener(logger, defaultOrdered = false) {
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
        logger.log("listen on " + type);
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
            subListener = createListener(logger);
            subListeners.set(type, subListener);
        }

        if (cb) {
            subListener.setCallback(cb);
        }

        return subListener;
    }

    function waitOnce(name) {
        return new Promise((resolve) => {
            on(name, (data) => {
                subListeners.delete(name);
                resolve(data);
            });
        });
    }

    function call(data, ordered = defaultOrdered) {
        if (!handler) {
            return;
        }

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
        waitOnce,
        call,
    };
}
