export function withIdMapping(baseChannel, { toLowIds = null, toHiId = null } = {}, logger = console) {
    function mapIncoming(data) {
        if (data.from === undefined || !toHiId) {
            return data;
        }
        const mapped = toHiId(data.from);
        return mapped !== undefined ? { ...data, from: mapped } : data;
    }

    function mapIdsToLow(rawIds) {
        const items = rawIds instanceof Set || Array.isArray(rawIds) ? [...rawIds] : [rawIds];
        const result = new Set();
        for (const hiId of items) {
            const mapped = toLowIds(hiId);
            if (mapped === undefined) {
                result.add(hiId);
            } else {
                for (const lowId of mapped) {
                    result.add(lowId);
                }
            }
        }
        return result;
    }

    function translateOutgoing(data) {
        if (!toLowIds) {
            return data;
        }

        if (data.to !== undefined) {
            const lowIds = mapIdsToLow(data.to);
            if (lowIds.size === 0) {
                logger.log(`[IdMapping] DROP to=${data.to}: no target mapping`);
                return null;
            }
            return { ...data, to: lowIds };
        }

        if (data.except !== undefined) {
            const excludedLowIds = mapIdsToLow(data.except);
            if (excludedLowIds.size === 0) {
                const rest = { ...data };
                delete rest.except;
                return rest;
            }
            return { ...data, except: excludedLowIds };
        }

        return data;
    }

    const mappedChannel = {
        ...baseChannel,

        call(data) {
            return baseChannel.call(mapIncoming(data));
        },

        setCallback(cb) {
            if (!cb) {
                return baseChannel.setCallback(null);
            }
            return baseChannel.setCallback((data) => cb(mapIncoming(data)));
        },

        send(data) {
            const nextPacket = translateOutgoing(data);
            if (nextPacket) {
                baseChannel.send(nextPacket);
            }
        },

        bindHandlers(handlers) {
            const entries = Object.entries(handlers);
            mappedChannel.setCallback((data) => {
                for (const [event, cb] of entries) {
                    if (data[event] !== undefined) {
                        const payload = data.from !== undefined ? { ...data[event], from: data.from } : data[event];
                        return cb(payload);
                    }
                }
            });
            return () => mappedChannel.setCallback(null);
        },
    };

    return mappedChannel;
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
