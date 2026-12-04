import {createListener} from "./listner.js";

export function createChannel({ ordered = false, _listener = null, _sender = null } = {}) {
    const listener = _listener || createListener(ordered);
    const subChannels = new Map();
    let sender = _sender;

    function setSender(newSender) {
        if (sender && sender !== newSender) {
            sender.setCallback?.(null);
        }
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
        ch.setCallback(null);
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

