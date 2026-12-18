export function withIdMapping(baseChannel, { toLowIds = null, toHiId = null } = {}, logger = console) {
    const handlers = new Map();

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
                handlers.delete(type);
                return baseChannel.on(type, null);
            }
            handlers.set(type, cb);
            return baseChannel.on(type, (eventData) => cb(eventData));
        },

        call(data) {
            const senderId = mapIncomingSender(data.from);
            const nextData = senderId !== undefined ? { ...data, from: senderId } : data;

            if (senderId !== undefined) {
                for (const [type, cb] of handlers.entries()) {
                    if (nextData[type] !== undefined) {
                        return cb({ ...nextData[type], from: senderId });
                    }
                }
            }

            return baseChannel.call(nextData);
        },

        send(data) {
            if (data.to !== undefined && toLowIds) {
                const lowIds = [...(toLowIds(data.to) ?? [])];
                if (lowIds.length === 0) {
                    logger.log(`[IdMapping] DROP to=${data.to}: no target mapping`);
                    return;
                }
                for (const lowId of lowIds) {
                    baseChannel.send({ ...data, to: lowId });
                }
                return;
            }

            if (data.except !== undefined && toLowIds) {
                const excludedLowIds = [...(toLowIds(data.except) ?? [])];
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
