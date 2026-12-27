export function createListener(logger, defaultOrdered = false, transform = null) {
    let isRouter = false;
    let receiver = null;
    let lastOrdered = Promise.resolve();
    const subListeners = new Map();

    function setReceiver(newReceiver) {
        isRouter = false;
        subListeners.clear();
        receiver = newReceiver;
    }

    function setCallback(cb) {
        setReceiver(cb ? { call: cb } : null);
    }

    function call(data, ordered = defaultOrdered) {
        if (!receiver) {
            logger.log("[Listener DROP: no receiver for data: " + JSON.stringify(data));
            return;
        }

        if (!ordered) {
            return receiver.call(data);
        }

        const next = lastOrdered.then(() => receiver.call(data));
        lastOrdered = next.catch((err) => {
            logger.error("[Listener] Error in ordered receiver: " + (err?.stack || err));
        });

        return next;
    }

    function on(type, cb, ordered = false, subLogger = logger, subTransform = null) {
        if (!isRouter) {
            setReceiver({
                async call(data) {
                    if (!data || typeof data !== "object" || Array.isArray(data)) {
                        subLogger.log("[Listener] DROP: non-object in router: " + JSON.stringify(data));
                        return;
                    }

                    const tasks = [];
                    for (const [key, value] of Object.entries(data)) {
                        if (subListeners.has(key)) {
                            subLogger.log(`[Listener ] Dispatching key "${key}"`);
                            const payload = transform ? transform(value, data) : value;
                            tasks.push(subListeners.get(key).call(payload));
                        }
                    }
                    await Promise.all(tasks);
                },
            });
            isRouter = true;
        }

        if (cb === null) {
            subLogger.log(`[Listener] Unsubscribed from key: "${type}"`);
            subListeners.delete(type);
            return;
        }

        if (!subListeners.has(type)) {
            const child = createListener(subLogger, ordered, subTransform);
            subLogger.log(`[Listener] Created subListener for key "${type}"`);
            subListeners.set(type, child);
        }

        const subListener = subListeners.get(type);
        if (cb) {
            subLogger.log(`Subscribed to key "${type}" -> subListener`);
            subListener.setReceiver({ call: cb });
        }

        return subListener;
    }

    function waitOnce(type) {
        logger.log(`[Listener] waitOnce("${type}")`);
        return new Promise((resolve) => {
            on(type, (data) => {
                subListeners.delete(type);
                resolve(data);
            });
        });
    }

    return {
        setReceiver,
        setCallback,
        call,
        on,
        waitOnce,
    };
}
