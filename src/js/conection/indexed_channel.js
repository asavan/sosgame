export function createIndexedChannel(poolChannel, logger = console) {
    // playerIndex -> Set<sessionId>
    const indexToSessions = new Map();

    const channel = {
        ...poolChannel,

        send(data) {
            if (!data || typeof data !== "object") {
                return poolChannel.send(data);
            }

            if (data.to !== undefined) {
                const sessions = indexToSessions.get(data.to);
                if (!sessions || sessions.size === 0) {
                    logger.log(`[IndexedChannel] DROP to=${data.to}: no active sessions`);
                    return;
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
                // Если исключаем игрока с несколькими каналами, отправляем в каждую неисключённую сессию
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
        },
        unbindSession(sessionId) {
            for (const [playerIndex, sessions] of indexToSessions.entries()) {
                if (sessions.delete(sessionId) && sessions.size === 0) {
                    indexToSessions.delete(playerIndex);
                }
            }
        },
    };
}
