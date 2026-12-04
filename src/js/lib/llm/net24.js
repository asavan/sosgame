function createChannel({ ordered = false, transport = null, _listener = null, _sender = transport } = {}) {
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

    if (transport) {
        transport.on('message', (data) => ch.call(data));
    }

    return ch;
}

function bufferedChannel(target, maxBufferSize = 100) {
    const buffer = [];
    let isConnected = false;
    let activeSender = null;

    // Перехватываем отправку прямо внутри замыкания target через setSender!
    target.setSender({
        send(data) {
            if (!isConnected) {
                if (buffer.length >= maxBufferSize) buffer.shift();
                buffer.push(data);
                return;
            }
            return activeSender?.send(data);
        },
        setCallback(cb) {
            activeSender?.setCallback?.(cb);
        },
    });

    function flush() {
        while (buffer.length > 0) {
            activeSender?.send(buffer.shift());
        }
    }

    return {
        ...target,

        setSender(newSender) {
            activeSender = newSender;
        },

        pipe(right) {
            activeSender = right;
            right.setCallback((data) => target.call(data));
            isConnected = true;
            flush();
        },

        unpipe() {
            isConnected = false;
            activeSender?.setCallback?.(null);
            activeSender = null;
        },
    };
}
