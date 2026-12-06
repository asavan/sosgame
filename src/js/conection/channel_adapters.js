export function bufferedChannel(target, maxBufferSize = 100) {
    const buffer = [];
    let isConnected = false;
    let activeSender = null;

    target.setSender({
        send(data) {
            if (!isConnected) {
                if (buffer.length >= maxBufferSize) {
                    buffer.shift();
                }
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
            if (activeSender && activeSender !== right) {
                activeSender.setCallback?.(null);
            }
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

export function withAddressing(target, myId) {
    return {
        ...target,

        call(data, ordered = false) {
            if (data.to !== myId) {
                return;
            }
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, from: myId });
        },
    };
}

export function withRecipient(target, to) {
    return {
        ...target,

        send(data) {
            return target.send({ ...data, to });
        },
    };
}

export function withServerFilter(target, serverId) {
    return {
        ...target,

        call(data, ordered) {
            if (data.from !== serverId) {
                return;
            }
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, to: serverId });
        },
    };
}

export function withIdempotency(target, maxSize = 1000) {
    const seen = new Set();

    return {
        ...target,

        call(data, ordered = false) {
            const token = data.idempotency;
            if (typeof token !== "string" || seen.has(token)) {
                return;
            }

            if (maxSize > 0) {
                if (seen.size >= maxSize) {
                    const oldestToken = seen.values().next().value;
                    seen.delete(oldestToken);
                }
                seen.add(token);
            }

            return target.call(data, ordered);
        },

        send(data) {
            return target.send({
                ...data,
                idempotency: crypto.randomUUID(),
            });
        },
    };
}
