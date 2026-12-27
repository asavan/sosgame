import { createChannel } from "./channel.js";

/**
 * @deprecated Since version 0.4.3.
 */
export function withIdMapping(baseChannel, { toLowIds = null, toHiId = null } = {}, logger = console) {
    let router = null;
    const subscribedTypes = new Set();

    function mapIncomingSender(rawFrom) {
        if (rawFrom === undefined || !toHiId) {
            return rawFrom;
        }
        const mapped = toHiId(rawFrom);
        return mapped !== undefined ? mapped : rawFrom;
    }

    function mapIncoming(data) {
        const senderId = mapIncomingSender(data.from);
        return senderId !== undefined ? { ...data, from: senderId } : data;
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

    function ensureRouter() {
        if (!router) {
            router = createChannel({ logger });
            baseChannel.setCallback((data) => {
                const senderId = mapIncomingSender(data.from);
                for (const type of subscribedTypes) {
                    if (data[type] !== undefined) {
                        const payload = senderId !== undefined ? { ...data[type], from: senderId } : data[type];
                        router.call({ [type]: payload });
                    }
                }
            });
        }
        return router;
    }

    const mappedChannel = {
        ...baseChannel,

        call(data) {
            return baseChannel.call(mapIncoming(data));
        },

        setCallback(cb) {
            router = null;
            subscribedTypes.clear();
            if (!cb) {
                return baseChannel.setCallback(null);
            }
            return baseChannel.setCallback((data) => cb(mapIncoming(data)));
        },

        on(type, cb) {
            const activeRouter = ensureRouter();
            if (!cb) {
                subscribedTypes.delete(type);
                activeRouter.on(type, null);
                if (subscribedTypes.size === 0) {
                    baseChannel.setCallback(null);
                    router = null;
                }
                return;
            }
            subscribedTypes.add(type);
            return activeRouter.on(type, cb);
        },

        waitOnce(type) {
            return new Promise((resolve) => {
                mappedChannel.on(type, (data) => {
                    mappedChannel.on(type, null);
                    resolve(data);
                });
            });
        },

        send(data) {
            const nextPacket = translateOutgoing(data);
            if (nextPacket) {
                baseChannel.send(nextPacket);
            }
        },
    };

    return mappedChannel;
}

export function withIdMapping2(baseChannel, { toLowIds = null, toHiId = null } = {}, logger = console) {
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

    return {
        ...baseChannel,

        call(data) {
            return baseChannel.call(mapIncoming(data));
        },

        setCallback(cb) {
            return baseChannel.setCallback(cb ? (data) => cb(mapIncoming(data)) : null);
        },

        send(data) {
            const nextPacket = translateOutgoing(data);
            if (nextPacket) {
                baseChannel.send(nextPacket);
            }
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
