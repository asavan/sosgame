import {createListener} from "./listner.js";

export function createChannel({ ordered = false, _listener = null, _sender = null, logger } = {}) {
    const listener = _listener || createListener(logger, ordered);
    const subChannels = new Map();
    let sender = _sender;

    function setSender(newSender) {
        sender = newSender;
    }

    const ch = {
        ...listener,
        setSender,

        send(data) {
            if (!sender) {
                logger.log("[Channel] DROP send: no sender configured for: " + JSON.stringify(data));
                return;
            }
            return sender.send(data);
        },

        channel(name, { ordered: subOrdered = false } = {}) {
            if (!subChannels.has(name)) {
                const subChannel = createChannel({
                    ordered: subOrdered,
                    _listener: listener.on(
                        name,
                        (data) => logger.log(
                            `[Channel "${name}"] No real handler for: ` + JSON.stringify(data)),
                        subOrdered,
                    ),
                    _sender: { send: (data) => ch.send({ [name]: data }) },
                    logger,
                });
                subChannels.set(name, subChannel);
            }
            return subChannels.get(name);
        },
        pipe(right) {
            if (sender && sender !== right) {
                sender.setCallback?.(null);
            }
            setSender(right);
            right.setCallback((data) => ch.call(data));
        },
    };

    return ch;
}

export function createSplitter(logger = console, initialChannels = {}) {
    const channels = new Map();
    const base = createChannel({ logger });

    function send(data) {
        logger.log(`[Splitter OUT -> ${channels.size} branches]: ` + JSON.stringify(data));
        for (const ch of channels.values()) {
            ch.send(data);
        }
    }

    function add(name, ch) {
        if (channels.has(name)) {
            remove(name);
        }

        logger.log(`[Splitter] Added branch: ${name}`);
        channels.set(name, ch);
        ch.setCallback((data) => {
            logger.log(`[Splitter IN <- ${name}]: ` + JSON.stringify(data));
            base.call(data);
        });
    }

    function remove(name) {
        const ch = channels.get(name);
        if (!ch) {
            return;
        }

        logger.log(`[Splitter] Removed branch: ${name}`);
        channels.delete(name);
        ch.setCallback?.(null);
    }

    for (const [name, ch] of Object.entries(initialChannels)) {
        add(name, ch);
    }

    return {
        ...base,
        send,
        add,
        remove,
    };
}
function restrictTransportChannel(ch) {
    const throwListenError = (method) => {
        throw new Error(
            `Cannot call .${method}() directly on a transport channel. ` +
            "Create a channel via createChannel(), apply wrappers, and connect via pipe(chan, transportChan)."
        );
    };

    return {
        ...ch,
        on: () => throwListenError("on"),
        waitOnce: () => throwListenError("waitOnce"),
        pipe: () => {
            throw new Error("Cannot call pipe() on a transport channel. Use pipe(leftChan, transportChan) instead.");
        },
        setSender: () => {
            throw new Error("Cannot call setSender() on a transport channel.");
        },
    };
}

export function fromTransport(transport, logger) {
    const ch = createChannel({logger});

    ch.setSender({
        send(data) {
            return transport.send(data);
        },
    });

    const unsubKey = transport.on("message", (data) => ch.call(data));

    return {
        ...restrictTransportChannel(ch),

        channel(name, opts) {
            return restrictTransportChannel(ch.channel(name, opts));
        },

        ready() {
            return transport.ready ? transport.ready() : Promise.resolve();
        },

        close() {
            if (unsubKey != null) {
                transport.unsubscribe?.("message", unsubKey);
            }
            transport.close?.();
        },

        onClose(handler) {
            const closeKey = transport.on?.("close", handler);
            return () => {
                if (closeKey != null) {
                    transport.unsubscribe?.("close", closeKey);
                }
            };
        }
    };
}

export function createRoutedSplitter(logger = console) {
    const base = createChannel({ logger });
    const branches = new Map();
    const sessionToBranch = new Map();

    base.setSender({
        send(data) {
            const branchId = data?.to ? sessionToBranch.get(data.to) : null;

            if (branchId && branches.has(branchId)) {
                return branches.get(branchId).lobbyChan.send(data);
            }

            for (const branch of branches.values()) {
                branch.lobbyChan.send(data);
            }
        },
    });

    function add(branchId, { lobbyChan, gameChan = null, close = null }) {
        branches.set(branchId, { lobbyChan, gameChan, close });

        lobbyChan.setCallback((data) => {
            if (data?.from) {
                sessionToBranch.set(data.from, branchId);
            }
            return base.call(data);
        });
    }

    function remove(branchId) {
        const branch = branches.get(branchId);
        if (!branch) {
            return;
        }

        branch.lobbyChan.setCallback(null);
        branch.close?.();
        branches.delete(branchId);

        for (const [sessionId, bId] of sessionToBranch.entries()) {
            if (bId === branchId) {
                sessionToBranch.delete(sessionId);
            }
        }
    }

    function getBranchBySession(sessionId) {
        const branchId = sessionToBranch.get(sessionId);
        return branchId ? { branchId, ...branches.get(branchId) } : null;
    }

    return {
        ...base,
        add,
        remove,
        getBranchBySession,
    };
}


export function pipe(left, right) {
    left.setSender(right);
    right.setCallback((data) => left.call(data));

    return () => {
        left.setSender(null);
        right.setCallback?.(null);
    };
}
