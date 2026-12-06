export function createListener(logger = console, defaultOrdered = false) {
    let isRouter = false;
    let handler = null;
    let lastOrdered = Promise.resolve();
    const subListeners = new Map();

    function setCallback(cb) {
        if (isRouter && subListeners.size > 0) {
            logger.log("[Listener] WARNING: setCallback overwrote active router keys: "
                + JSON.stringify([...subListeners.keys()]));
        }
        isRouter = false;
        subListeners.clear();
        handler = cb;
    }

    function call(data, ordered = defaultOrdered) {
        if (!handler) {
            logger.log("[Listener] DROP: no handler for data: " + JSON.stringify(data));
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

    function on(type, cb) {
        if (!isRouter) {
            isRouter = true;
            subListeners.clear();

            handler = async (data) => {
                if (!data || typeof data !== "object") {
                    logger.log("[Listener] DROP: non-object in router: " + JSON.stringify(data));
                    return;
                }

                const incomingKeys = Object.keys(data);
                const registeredKeys = [...subListeners.keys()];
                logger.log(`[Listener] Router IN keys=${JSON.stringify(incomingKeys)}, 
                    registered=${JSON.stringify(registeredKeys)}`);

                const tasks = [];
                for (const [key, value] of Object.entries(data)) {
                    if (subListeners.has(key)) {
                        logger.log(`[Listener] Dispatching key "${key}"`);
                        tasks.push(subListeners.get(key).call(value));
                    }
                }
                await Promise.all(tasks);
            };
        }

        if (cb === null) {
            logger.log(`[Listener] Unsubscribed from key: "${type}"`);
            subListeners.delete(type);
            return;
        }

        if (!subListeners.has(type)) {
            subListeners.set(type, createListener(logger, defaultOrdered));
        }

        const subListener = subListeners.get(type);
        if (cb) {
            logger.log(`[Listener] Subscribed to key: "${type}"`);
            subListener.setCallback(cb);
        }

        return subListener;
    }

    function waitOnce(type) {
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
