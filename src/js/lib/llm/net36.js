async function startClient(wsTransport, sessionId = crypto.randomUUID()) {
    const node = createPeerNode(wsTransport, sessionId);

    const networkChan = withRecipient(node.addressedNetwork, '*');
    const remotePromise = networkChan.waitOnce('remote');
    networkChan.send({ join: { sessionId: node.sessionId } });

    const { sessionId: serverId, offer } = await remotePromise;
    const networkChanWithAddr = withRecipient(node.addressedNetwork, serverId);

    const rtcTransport = newRtcTransport();
    const answer = await rtcTransport.processOffer(offer);
    networkChanWithAddr.send({ answer });

    node.attachRtc(serverId, rtcTransport);

    return { ...node, networkChan: networkChanWithAddr, serverId };
}
