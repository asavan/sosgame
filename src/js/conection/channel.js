import {createListener} from "./listner.js";

export function createChannel({ ordered = false, _listener = null, _sender = null, _logger = console } = {}) {
    const listener = _listener || createListener(_logger, ordered);
    const subChannels = new Map();
    let sender = _sender;

    function setSender(newSender) {
        sender = newSender;
    }

    const ch = {
        ...listener,
        setSender,

        send(data) {
            return sender?.send(data);
        },

        channel(name) {
            if (!subChannels.has(name)) {
                const subChannel = createChannel({
                    _listener: listener.on(name),
                    _sender: { send: (data) => ch.send({ [name]: data }),
                        _logger: _logger},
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
    const base = createChannel({_logger: logger});

    // Явный метод send: напрямую обходит все добавленные ветки
    function send(data) {
        for (const ch of channels.values()) {
            logger.log("splitter send");
            ch.send(data);
        }
    }

    function add(name, ch) {
        if (channels.has(name)) {
            remove(name);
        }

        channels.set(name, ch);
        ch.setCallback((data) => base.call(data));
    }

    function remove(name) {
        const ch = channels.get(name);
        if (!ch) {
            return;
        }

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


export function fromTransport(transport) {
    const ch = createChannel();

    ch.setSender({
        send(data) {
            return transport.send(data);
        },
    });

    const unsubKey = transport.on("message", (data) => ch.call(data));

    return {
        ...ch,

        close() {
            if (unsubKey != null) {
                transport.unsubscribe?.("message", unsubKey);
            }
        },

        pipe() {
            throw new Error("Cannot call pipe() on a transport channel.");
        },

        setSender() {
            throw new Error("Cannot call setSender() on a transport channel.");
        },
    };
}

export function createWrappedBranch(transportChan, ...wrappers) {
    const branch = createChannel();
    const wrapped = wrappers.reduce((acc, wrap) => wrap(acc), branch);
    wrapped.pipe(transportChan);
    return wrapped;
}
