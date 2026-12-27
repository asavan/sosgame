export function createListener(logger, defaultOrdered = false) {
    let isRouter = false;
    let handler = null;
    let lastOrdered = Promise.resolve();
    const subListeners = new Map();

    function setCallback(cb) {
        isRouter = false;
        subListeners.clear();
        handler = cb;
    }

    function call(data, ordered = defaultOrdered) {
        if (!handler) {
            logger.log("[Listener DROP: no handler for data: " + JSON.stringify(data));
            return;
        }

        if (!ordered) {
            return handler(data);
        }

        const next = lastOrdered.then(() => handler(data));
        lastOrdered = next.catch((err) => {
            logger.error("[Listener] Error in ordered handler: " + (err?.stack || err));
        });

        return next;
    }

    function on(type, cb, ordered = false, subLogger = logger) {
        if (!isRouter) {
            isRouter = true;
            subListeners.clear();

            handler = async (data) => {
                if (!data || typeof data !== "object" || Array.isArray(data)) {
                    subLogger.log("[Listener] DROP: non-object in router: " + JSON.stringify(data));
                    return;
                }

                const tasks = [];
                for (const [key, value] of Object.entries(data)) {
                    if (subListeners.has(key)) {
                        subLogger.log(`[Listener ] Dispatching key "${key}"`);
                        tasks.push(subListeners.get(key).call(value));
                    }
                }
                await Promise.all(tasks);
            };
        }

        if (cb === null) {
            subLogger.log(`[Listener] Unsubscribed from key: "${type}"`);
            subListeners.delete(type);
            return;
        }

        if (!subListeners.has(type)) {
            const child = createListener(subLogger, ordered);
            subLogger.log(`[Listener] Created subListener for key "${type}"`);
            subListeners.set(type, child);
        }

        const subListener = subListeners.get(type);
        if (cb) {
            subLogger.log(`Subscribed to key "${type}" -> subListener`);
            subListener.setCallback(cb);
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
        setCallback,
        call,
        on,
        waitOnce,
    };
}
