export function createIndexedChannel(baseChannel, logger = console) {
    // playerIndex -> Set<sessionId>
    const indexToSessions = new Map();
    // sessionId -> playerIndex
    const sessionToIndex = new Map();

    function resolveSender(rawFrom) {
        if (rawFrom === undefined) {
            return undefined;
        }
        return sessionToIndex.has(rawFrom) ? sessionToIndex.get(rawFrom) : rawFrom;
    }

    const channel = {
        ...baseChannel,

        on(type, cb) {
            if (!cb) {
                return baseChannel.on(type, cb);
            }
            return baseChannel.on(type, (eventData) => {
                const senderId = resolveSender(eventData.from);
                return cb(senderId !== undefined ? { ...eventData, from: senderId } : eventData);
            });
        },

        call(data) {
            if (data.from !== undefined) {
                const senderId = resolveSender(data.from);
                for (const key of Object.keys(data)) {
                    if (key !== "from" && key !== "to" && key !== "except" && key !== "idempotency") {
                        return baseChannel.call({
                            ...data,
                            [key]: { ...data[key], from: senderId },
                        });
                    }
                }
            }
            return baseChannel.call(data);
        },

        send(data) {
            if (data.to !== undefined) {
                const sessions = indexToSessions.get(data.to);
                if (!sessions || sessions.size === 0) {
                    logger.log(`[IndexedChannel] Forwarding raw recipient to=${data.to}`);
                    return baseChannel.send(data);
                }
                for (const sessionId of sessions) {
                    baseChannel.send({ ...data, to: sessionId });
                }
                return;
            }

            if (data.except !== undefined) {
                const excludedSessions = indexToSessions.get(data.except);
                if (!excludedSessions || excludedSessions.size === 0) {
                    const rest = { ...data };
                    delete rest.except;
                    return baseChannel.send(rest);
                }
                for (const [playerIndex, sessions] of indexToSessions.entries()) {
                    if (playerIndex !== data.except) {
                        for (const sessionId of sessions) {
                            baseChannel.send({ ...data, to: sessionId });
                        }
                    }
                }
                return;
            }

            return baseChannel.send(data);
        },
    };

    return {
        channel,
        bind(playerIndex, sessionId) {
            if (!indexToSessions.has(playerIndex)) {
                indexToSessions.set(playerIndex, new Set());
            }
            indexToSessions.get(playerIndex).add(sessionId);
            sessionToIndex.set(sessionId, playerIndex);
        },
        unbindSession(sessionId) {
            const playerIndex = sessionToIndex.get(sessionId);
            sessionToIndex.delete(sessionId);
            if (playerIndex !== undefined) {
                const sessions = indexToSessions.get(playerIndex);
                if (sessions) {
                    sessions.delete(sessionId);
                    if (sessions.size === 0) {
                        indexToSessions.delete(playerIndex);
                    }
                }
            }
        },
    };
}
