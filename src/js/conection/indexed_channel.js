export function createIndexedChannel(poolChannel, logger = console) {
    // playerIndex -> Set<sessionId>
    const indexToSessions = new Map();
    // sessionId -> playerIndex
    const sessionToIndex = new Map();

    function enrichWithSender(data) {
        if (!data || typeof data !== "object" || data.from === undefined) {
            return data;
        }
        const senderId = sessionToIndex.has(data.from) ? sessionToIndex.get(data.from) : data.from;
        const result = {};
        for (const [key, val] of Object.entries(data)) {
            if (key === "from") {
                continue;
            }
            result[key] = val && typeof val === "object" ? { ...val, from: senderId } : val;
        }
        return result;
    }

    const channel = {
        ...poolChannel,

        setCallback(cb) {
            if (!cb) {
                return poolChannel.setCallback(null);
            }
            return poolChannel.setCallback((data) => cb(enrichWithSender(data)));
        },

        send(data) {
            if (data.to !== undefined) {
                const sessions = indexToSessions.get(data.to);
                if (!sessions || sessions.size === 0) {
                    logger.log(`[IndexedChannel] Forwarding raw recipient to=${data.to}`);
                    return poolChannel.send(data);
                }
                for (const sessionId of sessions) {
                    poolChannel.send({ ...data, to: sessionId });
                }
                return;
            }

            if (data.except !== undefined) {
                const excludedSessions = indexToSessions.get(data.except);
                if (!excludedSessions || excludedSessions.size === 0) {
                    const rest = { ...data };
                    delete rest.except;
                    return poolChannel.send(rest);
                }
                for (const [playerIndex, sessions] of indexToSessions.entries()) {
                    if (playerIndex !== data.except) {
                        for (const sessionId of sessions) {
                            poolChannel.send({ ...data, to: sessionId });
                        }
                    }
                }
                return;
            }

            return poolChannel.send(data);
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
