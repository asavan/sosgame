export function withIdMapping(basePool, { toLowIds = null, toHiId = null } = {}, logger = console) {
    function mapIncomingSender(rawFrom) {
        if (rawFrom === undefined || !toHiId) {
            return rawFrom;
        }
        const mapped = toHiId(rawFrom);
        return mapped !== undefined ? mapped : rawFrom;
    }

    function translateOutgoing(data) {
        if (data.to !== undefined && toLowIds) {
            const lowIds = [...(toLowIds(data.to) ?? [])];
            if (lowIds.length === 0) {
                logger.log(`[IdMapping] DROP to=${data.to}: no target mapping`);
                return [];
            }
            return lowIds.map((lowId) => ({ ...data, to: lowId }));
        }

        if (data.except !== undefined && toLowIds) {
            const excludedLowIds = [...(toLowIds(data.except) ?? [])];
            if (excludedLowIds.length === 0) {
                const rest = { ...data };
                delete rest.except;
                return [rest];
            }
            return excludedLowIds.map((lowId) => ({ ...data, except: lowId }));
        }

        return [data];
    }

    return {
        ...basePool,

        channel(name, options) {
            const rawSub = basePool.channel(name, options);

            return {
                ...rawSub,

                on(type, cb) {
                    if (!cb) {
                        return rawSub.on(type, null);
                    }
                    return rawSub.on(type, (eventData) => {
                        const senderId = mapIncomingSender(eventData.from);
                        return cb(senderId !== undefined ? { ...eventData, from: senderId } : eventData);
                    });
                },

                setCallback(cb) {
                    if (!cb) {
                        return rawSub.setCallback(null);
                    }
                    return rawSub.setCallback((data) => {
                        const senderId = mapIncomingSender(data.from);
                        if (senderId === undefined) {
                            return cb(data);
                        }
                        const nextData = { ...data, from: senderId };
                        for (const key of Object.keys(nextData)) {
                            if (key !== "from" && key !== "to" && key !== "except" && key !== "idempotency") {
                                nextData[key] = { ...nextData[key], from: senderId };
                                break;
                            }
                        }
                        return cb(nextData);
                    });
                },

                send(subData) {
                    for (const packet of translateOutgoing(subData)) {
                        rawSub.send(packet);
                    }
                },
            };
        },
    };
}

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
