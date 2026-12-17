export function createIndexedChannel(poolChannel, logger = console) {
    const indexToSession = new Map();

    const channel = {
        ...poolChannel,

        send(data) {
            if (!data || typeof data !== "object") {
                return poolChannel.send(data);
            }

            if (data.to !== undefined) {
                const sessionId = indexToSession.get(data.to);
                if (!sessionId) {
                    logger.log(`[IndexedChannel] DROP to=${data.to}: no active session`);
                    return;
                }
                return poolChannel.send({...data, to: sessionId});
            }

            if (data.except !== undefined) {
                const sessionId = indexToSession.get(data.except);
                if (!sessionId) {
                    const rest = {...data};
                    delete rest.except;
                    return poolChannel.send(rest);
                }
                return poolChannel.send({...data, except: sessionId});
            }

            return poolChannel.send(data);
        },
    };

    return {
        channel,
        bind(playerIndex, sessionId) {
            const prev = indexToSession.get(playerIndex);
            indexToSession.set(playerIndex, sessionId);
            return prev ?? null;
        },
        unbind(playerIndex) {
            indexToSession.delete(playerIndex);
        },
    };
}

