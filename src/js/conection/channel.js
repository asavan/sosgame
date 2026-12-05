import {createListener} from "./listner.js";

export function createChannel({ ordered = false, _listener = null, _sender = null } = {}) {
    const listener = _listener || createListener(ordered);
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
                    _sender: { send: (data) => ch.send({ [name]: data }) },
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


export function createSplitter(initialChannels = {}) {
    const channels = new Map();
    const base = createChannel();
    base.setSender({
        send(data) {
            for (const ch of channels.values()) {
                ch.send(data);
            }
        },
    });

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
        add,
        remove,
    };
}

export function fromTransport(transport) {
    const ch = createChannel();
    let unsubKey = null;

    ch.setSender({
        send(data) {
            return transport.send(data);
        },
    });

    return {
        ...ch,

        setCallback(cb) {
            ch.setCallback(cb);

            // Сработает только если unsubKey не null и не undefined
            if (unsubKey != null) {
                transport.unsubscribe?.("message", unsubKey);
                unsubKey = null;
            }

            if (cb) {
                unsubKey = transport.on("message", (data) => ch.call(data));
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
