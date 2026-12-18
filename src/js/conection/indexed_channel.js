// Универсальный адаптер трансляции идентификаторов между нижним (lowId) и верхним (hiId) уровнями
export function withIdMapping(baseChannel, { toLowIds, toHiId, passthroughUnknownTo = false }, logger = console) {
    function mapIncomingSender(rawFrom) {
        if (rawFrom === undefined || !toHiId) {
            return rawFrom;
        }
        const mapped = toHiId(rawFrom);
        return mapped !== undefined ? mapped : rawFrom;
    }

    return {
        ...baseChannel,

        on(type, cb) {
            if (!cb) {
                return baseChannel.on(type, cb);
            }
            return baseChannel.on(type, (eventData) => {
                const senderId = mapIncomingSender(eventData.from);
                return cb(senderId !== undefined ? { ...eventData, from: senderId } : eventData);
            });
        },

        call(data) {
            if (data.from !== undefined) {
                const senderId = mapIncomingSender(data.from);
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
                const lowIds = toLowIds ? [...(toLowIds(data.to) ?? [])] : [];
                if (lowIds.length === 0) {
                    if (passthroughUnknownTo) {
                        return baseChannel.send(data);
                    }
                    logger.log(`[IdMapping] DROP to=${data.to}: no target mapping`);
                    return;
                }
                for (const lowId of lowIds) {
                    baseChannel.send({ ...data, to: lowId });
                }
                return;
            }

            if (data.except !== undefined) {
                const excludedLowIds = toLowIds ? [...(toLowIds(data.except) ?? [])] : [];
                if (excludedLowIds.length === 0) {
                    const rest = { ...data };
                    delete rest.except;
                    return baseChannel.send(rest);
                }
                for (const lowId of excludedLowIds) {
                    baseChannel.send({ ...data, except: lowId });
                }
                return;
            }

            return baseChannel.send(data);
        },
    };
}

// Хранилище связей playerId <-> Set<sessionId> для нижнего слоя
export function createSessionRegistry() {
    const playerToSessions = new Map();
    const sessionToPlayer = new Map();

    return {
        bind(playerId, sessionId) {
            if (!playerToSessions.has(playerId)) {
                playerToSessions.set(playerId, new Set());
            }
            playerToSessions.get(playerId).add(sessionId);
            sessionToPlayer.set(sessionId, playerId);
        },
        unbindSession(sessionId) {
            const playerId = sessionToPlayer.get(sessionId);
            sessionToPlayer.delete(sessionId);
            if (playerId !== undefined) {
                const sessions = playerToSessions.get(playerId);
                if (sessions) {
                    sessions.delete(sessionId);
                    if (sessions.size === 0) {
                        playerToSessions.delete(playerId);
                    }
                }
            }
        },
        getSessions: (playerId) => playerToSessions.get(playerId),
        getPlayer: (sessionId) => sessionToPlayer.get(sessionId),
    };
}
