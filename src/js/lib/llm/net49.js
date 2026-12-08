async function connectStandardOrOfflineServer(window, document, settings, node, logger) {
    const mode = settings.mode ?? "auto";
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);

    // Если адрес сокета не задан (пустой), не пытаемся создавать jsonSocketChan
    if (!socketUrl) {
        logger.log(`No WS URL configured (mode=${mode})`);
        if (mode === "auto" || mode === "server") {
            return { role: "server" };
        }
        throw new Error("NO_WS_URL_FOR_CLIENT");
    }

    logger.log(`Trying WS (mode=${mode}): ${socketUrl}`);

    try {
        const wsTransport = jsonSocketChan(socketUrl, logger);

        if (mode === "auto") {
            await Promise.race([
                wsTransport.ready(),
                delayReject(settings.wsTimeout ?? 2000),
            ]);
        } else {
            await wsTransport.ready();
        }

        node.mainChan = fromTransport(wsTransport, logger);
        return await connectNode(node, logger, { mode });
    } catch (err) {
        if (mode === "auto" || mode === "server") {
            logger.log(`WS unavailable (${err.message}), continuing as offline server`);
            return { role: "server" };
        }

        throw err;
    }
}

async function connectClientWithQrOffer(window, document, settings, node, handle, myId, logger) {
    const offlineFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        const answerQrUrl = showQr(window, document, settings, { answer: answerData }, logger);
        handle.set(answerQrUrl);

        addButton(window, document, "🔊", "sound-send", async () => {
            logger.log("Sending SDP answer via sound");
            await sendSound(packedData, logger);
        });

        await rtcC.ready();
        handle.reset();
        logger.log("Offline RTC channel ready! Attaching to splitter");
        node.attachRtc("offline-server", rtcC);
        return { role: "client" };
    })();

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);

    // Если socketUrl пустой, не запускаем wsFlow — работаем только через QR/звук
    if (!socketUrl) {
        return offlineFlow;
    }

    const wsFlow = (async () => {
        const wsTransport = jsonSocketChan(socketUrl, logger);
        await wsTransport.ready();

        logger.log("WS connected! Starting standard online flow in parallel");
        handle.reset();
        node.mainChan = fromTransport(wsTransport, logger);
        const res = await connectNode(node, logger);

        if (node.mainChan) {
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), myId, logger),
            );
        }

        return res;
    })();

    return Promise.any([wsFlow, offlineFlow]);
}
