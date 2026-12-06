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

export function withAddressing(target, myId, logger = console) {
    return {
        ...target,

        call(data, ordered) {
            if (data.to !== myId) {
                logger.log(`[withAddressing] Ignored packet (to=${data.to}, expected=${myId})`);
                return;
            }
            logger.log(`[withAddressing] Accepted packet for ${myId}`);
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, from: myId });
        },
    };
}


export function withServerFilter(target, serverId, logger = console) {
    return {
        ...target,

        call(data, ordered) {
            if (data.from !== serverId) {
                logger.log(`[withServerFilter] Ignored packet (from=${data.from}, expected=${serverId})`);
                return;
            }
            logger.log(`[withServerFilter] Accepted packet from ${serverId}`);
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, to: serverId });
        },
    };
}

export function withIdempotency(target, maxSize = 1000, logger = console) {
    const seen = new Set();

    return {
        ...target,

        call(data, ordered) {
            const token = data?.idempotency;
            if (typeof token !== "string") {
                logger.log("[withIdempotency] DROP: missing idempotency token: " + JSON.stringify(data));
                return;
            }
            if (seen.has(token)) {
                logger.log(`[withIdempotency] DROP duplicate token: ${token}`);
                return;
            }

            if (maxSize > 0) {
                if (seen.size >= maxSize) {
                    seen.delete(seen.values().next().value);
                }
                seen.add(token);
            }

            logger.log(`[withIdempotency] PASS token: ${token}`);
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

export function withRecipient(target, to) {
    return {
        ...target,

        send(data) {
            return target.send({ ...data, to });
        },
    };
}
