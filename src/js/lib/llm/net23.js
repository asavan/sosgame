function createChannel({ ordered = false, transport = null } = {}) {
    function wrap(targetListener, initialSender) {
        const subChannels = new Map();
        let sender = initialSender;

        const ch = {
            ...targetListener,

            send(data) {
                return sender?.send(data);
            },

            channel(name) {
                if (!subChannels.has(name)) {
                    const subListener = targetListener.on(name);
                    const subChannel = wrap(subListener, {
                        send: (data) => ch.send({ [name]: data }),
                    });
                    subChannels.set(name, subChannel);
                }
                return subChannels.get(name);
            },

            pipe(right) {
                if (sender && sender !== right) {
                    sender.setCallback?.(null);
                }
                sender = right;
                right.setCallback((data) => ch.call(data));
            },
        };

        return ch;
    }

    const ch = wrap(createListener(ordered), transport);

    if (transport) {
        transport.on('message', (data) => ch.call(data));
    }

    return ch;
}

function createChannel2({ ordered = false, transport = null, _listener = null, _sender = transport } = {}) {
    const listener = _listener || createListener(ordered);
    const subChannels = new Map();
    let sender = _sender;

    const ch = {
        ...listener,

        send(data) {
            return sender?.send(data);
        },

        channel(name) {
            if (!subChannels.has(name)) {
                const subChannel = createChannel2({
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
            sender = right;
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

    function flush() {
        while (buffer.length > 0) {
            const msg = buffer.shift();
            target.send(msg);
        }
    }

    return {
        ...target,

        send(data) {
            if (!isConnected) {
                if (buffer.length >= maxBufferSize) {
                    buffer.shift(); // Удаляем самое старое сообщение при переполнении буфера
                }
                buffer.push(data);
                return;
            }

            return target.send(data);
        },

        pipe(right) {
            target.pipe(right);
            isConnected = true;
            flush();
        },

        unpipe() {
            isConnected = false;
        },
    };
}

function bufferedChannel(target, maxBufferSize = 100) {
    const buffer = [];
    let isConnected = false;

    function flush() {
        while (buffer.length > 0) {
            target.send(buffer.shift());
        }
    }

    return wrapChannel(target, {
        send(data) {
            if (!isConnected) {
                if (buffer.length >= maxBufferSize) buffer.shift();
                buffer.push(data);
                return;
            }
            return target.send(data);
        },

        pipe(right) {
            target.pipe(right);
            isConnected = true;
            flush();
        },

        unpipe() {
            isConnected = false;
        },
    });
}

function withAddressing(target, myId) {
    return wrapChannel(target, {
        call(data, ordered = false) {
            if (data.to !== myId) return;
            return target.call(data, ordered);
        },
        send(data) {
            return target.send({ ...data, from: myId });
        },
    });
}

function withIdempotency(target, maxSize = 1000) {
    const seen = new Set();

    return wrapChannel(target, {
        call(data, ordered = false) {
            const token = data.idempotency;
            if (typeof token !== 'string' || seen.has(token)) return;
            if (maxSize > 0) {
                if (seen.size >= maxSize) seen.delete(seen.values().next().value);
                seen.add(token);
            }
            return target.call(data, ordered);
        },
        send(data) {
            return target.send({ ...data, idempotency: crypto.randomUUID() });
        },
    });
}

function wrapChannel(target, overrides) {
    const subChannels = new Map();

    const wrapped = {
        ...target,
        ...overrides,

        channel(name) {
            if (!subChannels.has(name)) {
                // Берём оригинальный подканал (чтобы сохранить его подписки .on/.call)
                const baseSub = target.channel(name);
                // И заворачиваем его отправку в wrapped.send!
                const wrappedSub = wrapChannel(baseSub, {
                    send: (data) => wrapped.send({ [name]: data }),
                });
                subChannels.set(name, wrappedSub);
            }
            return subChannels.get(name);
        },
    };

    return wrapped;
}

function createBufferedChannel(maxBufferSize = 100) {
    const buffer = [];
    let isConnected = false;

    const ch = createChannel();
    const originalSend = ch.send;
    const originalPipe = ch.pipe;

    return {
        ...ch,

        send(data) {
            if (!isConnected) {
                if (buffer.length >= maxBufferSize) buffer.shift();
                buffer.push(data);
                return;
            }
            return originalSend(data);
        },

        pipe(right) {
            originalPipe(right);
            isConnected = true;
            while (buffer.length > 0) {
                originalSend(buffer.shift());
            }
        },

        unpipe() {
            isConnected = false;
        },
    };
}
