export async function startClient(node, joinTimeout = null) {
    const remotePromise = node.addressedNetwork.waitOnce('remote');
    node.addressedNetwork.send({ join: { sessionId: node.sessionId } });

    let remoteData;
    try {
        remoteData = joinTimeout
            ? await Promise.race([remotePromise, delayReject(joinTimeout)])
            : await remotePromise;
    } catch (err) {
        // Снимаем подписку при таймауте, чтобы не поймать запоздалый ответ после смены роли
        node.addressedNetwork.on('remote', null);
        throw err;
    }

    const { sessionId: serverId, offer } = remoteData;
    const networkChan = withRecipient(node.addressedNetwork, serverId);

    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChan.send({ answer });

    node.attachRtc(serverId, rtcTransport);

    return {
        role: 'client',
        networkChan,
        serverId,
    };
}


export async function connectNode(node, { mode = 'auto', timeout = 2000 } = {}) {
    if (mode === 'server') {
        return startServer(node);
    }

    if (mode === 'client') {
        return startClient(node);
    }

    if (mode === 'auto') {
        try {
            return await startClient(node, timeout);
        } catch {
            return startServer(node);
        }
    }

    throw new Error(`Unknown network mode: ${mode}`);
}
