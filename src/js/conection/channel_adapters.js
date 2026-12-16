export function bufferedChannel(target, maxBufferSize = 100) {
    const buffer = [];
    let isReady = false;

    function flush() {
        while (buffer.length > 0 && isReady) {
            const data = buffer.shift();
            target.send(data);
        }
    }

    return {
        ...target,

        // pipe(wrappedChan, right) вызовет этот метод при подключении или отключении (null)
        setSender(newSender) {
            target.setSender(newSender);
            isReady = Boolean(newSender);

            if (isReady) {
                flush();
            }
        },

        send(data) {
            if (!isReady) {
                if (maxBufferSize > 0) {
                    if (buffer.length >= maxBufferSize) {
                        buffer.shift();
                    }
                    buffer.push(data);
                }
                return;
            }

            return target.send(data);
        },
    };
}

export function withAddressing(target, myId, logger = console) {
    const check = (data) => {
        if (data.to !== myId) {
            logger.log(`[withAddressing] Ignored packet (to=${data.to}, expected=${myId})`);
            return false;
        }
        return true;
    };

    return {
        ...target,

        call(data, ordered) {
            if (!check(data)) {
                return;
            }
            return target.call(data, ordered);
        },

        setCallback(cb) {
            return target.setCallback(
                cb && ((data) => {
                    if (!check(data)) {
                        return;
                    }
                    return cb(data);
                }),
            );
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

export function withIdempotency(target, randGen = () => crypto.randomUUID(), maxSize = 1000, logger = console) {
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
                idempotency: randGen(),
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

export async function withTempChannel(splitter, name, channel, fn) {
    splitter.add(name, channel);
    try {
        return await fn();
    } finally {
        splitter.remove(name);
    }
}
