async function connectClientWithQrOffer(window, document, settings, node, logger) {
    // 1. Ветка звука (начинает работать при нажатии кнопки 🔊, но НЕ блокирует WS)
    const soundFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        addButton(window, document, "🔊", "sound-send", async () => {
            logger.log("Sending SDP answer via sound");
            await sendSound(packedData, logger);
        });

        await rtcC.ready();
        logger.log("Sound RTC channel ready! Attaching to splitter");
        node.attachRtc("offline-server", rtcC);
        return { role: "client", source: "sound" };
    })();

    // 2. Ветка WebSocket (всегда пытается пробиться независимо от звука)
    const wsFlow = (async () => {
        const socketUrl = netObj.getWebSocketUrl(settings, window.location);
        const wsTransport = jsonSocketChan(socketUrl, logger);
        await wsTransport.ready();

        logger.log("WS connected! Starting standard online flow in parallel");
        node.mainChan = fromTransport(wsTransport, logger);
        const res = await connectNode(node, logger);

        // Если звук уже успел зайти в игру первым, всё равно добавляем WS-ветку в сплиттер для надёжности
        if (node.mainChan) {
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), node.sessionId, logger),
            );
        }

        return { ...res, source: "ws" };
    })();

    // Ждём ПЕРВОГО успешного соединения (Promise.any игнорирует отказ WS, если сокет недоступен)
    return Promise.any([wsFlow, soundFlow]);
}
