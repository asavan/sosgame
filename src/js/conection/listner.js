let listenerSeq = 0;

// ==========================================
// 1. Базовый роутер (createListener)
// ==========================================

export function createListener(logger = console, defaultOrdered = false) {
    const id = ++listenerSeq;
    let isRouter = false;
    let handler = null;
    let lastOrdered = Promise.resolve();
    const subListeners = new Map();

    function setCallback(cb) {
        logger.log(`[Listener #${id}] setCallback (cb=${Boolean(cb)}), cleared keys=${JSON.stringify([...subListeners.keys()])}`);
        isRouter = false;
        subListeners.clear();
        handler = cb;
    }

    function call(data, ordered = defaultOrdered) {
        if (!handler) {
            logger.log(`[Listener #${id}] DROP: no handler for data: ` + JSON.stringify(data));
            return;
        }

        if (!ordered) {
            return handler(data);
        }

        const next = lastOrdered.then(() => handler(data));
        lastOrdered = next.catch((err) => {
            logger.error(`[Listener #${id}] Error in ordered handler: ` + (err?.stack || err));
        });

        return next;
    }

    function on(type, cb, ordered = false) {
        if (!isRouter) {
            isRouter = true;
            subListeners.clear();

            handler = async (data) => {
                if (!data || typeof data !== "object" || Array.isArray(data)) {
                    logger.log(`[Listener #${id}] DROP: non-object in router: ` + JSON.stringify(data));
                    return;
                }

                const incomingKeys = Object.keys(data);
                const registeredKeys = [...subListeners.keys()];
                logger.log(`[Listener #${id}] Router IN keys=${JSON.stringify(incomingKeys)}, registered=${JSON.stringify(registeredKeys)}`);

                const tasks = [];
                for (const [key, value] of Object.entries(data)) {
                    if (subListeners.has(key)) {
                        logger.log(`[Listener #${id}] Dispatching key "${key}"`);
                        tasks.push(subListeners.get(key).call(value));
                    }
                }
                await Promise.all(tasks);
            };
        }

        if (cb === null) {
            logger.log(`[Listener #${id}] Unsubscribed from key: "${type}"`);
            subListeners.delete(type);
            return;
        }

        if (!subListeners.has(type)) {
            const child = createListener(logger, ordered);
            logger.log(`[Listener #${id}] Created subListener #${child.id} for key "${type}"`);
            subListeners.set(type, child);
        }

        const subListener = subListeners.get(type);
        if (cb) {
            logger.log(`[Listener #${id}] Subscribed to key "${type}" -> subListener #${subListener.id}`);
            subListener.setCallback(cb);
        }

        return subListener;
    }

    function waitOnce(type) {
        logger.log(`[Listener #${id}] waitOnce("${type}")`);
        return new Promise((resolve) => {
            on(type, (data) => {
                subListeners.delete(type);
                resolve(data);
            });
        });
    }

    return {
        id,
        setCallback,
        call,
        on,
        waitOnce,
    };
}
