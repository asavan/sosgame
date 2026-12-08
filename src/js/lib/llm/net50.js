// ============================================================================
// 1. Слот оффлайн-игрока на сервере: синхронный старт микрофона в жесте клика
// ============================================================================
function createOfflineSlotManager(window, document, settings, node, handle, logger) {
    let activeSlotToken = 0;

    return async function openOfflineClientSlot() {
        const token = ++activeSlotToken;
        const slotId = "qr-peer-" + crypto.randomUUID().slice(0, 6);

        // 1. СИНХРОННО запускаем waitForSound прямо в контексте пользовательского клика,
        // до любых await, чтобы браузер не заблокировал доступ к микрофону!
        const rawSoundPromise = waitForSound(logger);

        // 2. Параллельно с ожиданием звука создаём offer и показываем QR
        const rtcC = createDataChannelV2(logger, true);
        const offerData = await rtcC.createOffer(slotId);
        if (token !== activeSlotToken) return;

        const strUrl = showQr(window, document, settings, offerData, logger);
        handle.set(strUrl);

        logger.log("QR shown and microphone active for " + slotId);

        const soundAnswerPromise = rawSoundPromise.then((packedSdp) => ({
            sdp: unpackSDP(packedSdp, "answer"),
            type: "answer",
        }));

        const cameraAnswerPromise = showReadBtn(window, document, logger).then((answerAndData) => {
            logger.log("decoded from QR: " + JSON.stringify(answerAndData));
            return answerAndData.answer || answerAndData;
        });

        const answer = await Promise.race([soundAnswerPromise, cameraAnswerPromise]);
        if (token !== activeSlotToken) return;

        await rtcC.processAnswer(answer);
        await rtcC.ready();

        node.attachRtc(slotId, rtcC);
        logger.log("Offline RTC peer connected: " + slotId);

        if (token === activeSlotToken) {
            if (node.mainChan) {
                handle.set(netObj.getHostUrl(settings, window.location));
            } else {
                handle.reset();
            }
        }
    };
}

// ============================================================================
// 2. Обычный старт (без QR-оффера): попытка WS -> переход в роль сервера без автозапуска звука
// ============================================================================
async function connectStandardOrOfflineServer(window, document, settings, node, logger) {
    const mode = settings.mode ?? "auto";
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    logger.log(`Trying WS (mode=${mode}): ${socketUrl}`);

    try {
        const wsTransport = jsonSocketChan(socketUrl, logger);

        // Если режим строго задан (не "auto"), не обрываем ожидание WS коротким таймаутом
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

        // Если mode === "client" (без QR-оффера) — пробрасываем ошибку или ждём, но не становимся сервером
        throw err;
    }
}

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

