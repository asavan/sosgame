// ============================================================================
// 1. Слот оффлайн-игрока на сервере: QR + параллельный приём (Звук ИЛИ Камера)
// ============================================================================
function createOfflineSlotManager(window, document, settings, node, handle, logger) {
    let activeSlotToken = 0;

    return async function openOfflineClientSlot() {
        const token = ++activeSlotToken;
        const slotId = "qr-peer-" + crypto.randomUUID().slice(0, 6);
        const rtcC = createDataChannelV2(logger, true);

        const offerData = await rtcC.createOffer(slotId);
        if (token !== activeSlotToken) return;

        const strUrl = showQr(window, document, settings, offerData, logger);
        handle.set(strUrl);

        logger.log("QR shown, waiting for SDP answer via sound or camera for " + slotId);

        // Источник 1: Звуковой канал (запускается сразу)
        const soundAnswerPromise = waitForSound(logger).then((packedSdp) => ({
            sdp: unpackSDP(packedSdp, "answer"),
            type: "answer",
        }));

        // Источник 2: Сканер QR-кода камерой по кнопке
        const cameraAnswerPromise = showReadBtn(window, document, logger).then((answerAndData) => {
            logger.log("decoded from QR: " + JSON.stringify(answerAndData));
            return answerAndData.answer || answerAndData;
        });

        // Берём первый полученный ответ (от микрофона или от камеры)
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
// 2. Клиент с QR-приглашением (WS + ответный QR сразу на экране + кнопка 🔊)
// ============================================================================
async function connectClientWithQrOffer(window, document, settings, node, handle, myId, logger) {
    // Ветка А: Оффлайн-ответ (сразу показываем ответный QR + даём кнопку звука)
    const offlineFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        // Сразу показываем QR с ответом на экране клиента, чтобы сервер мог считать камерой
        const answerQrUrl = showQr(window, document, settings, { answer: answerData }, logger);
        handle.set(answerQrUrl);

        // И параллельно даём кнопку отправки этого же ответа звуком
        addButton(window, document, "🔊", "sound-send", async () => {
            logger.log("Sending SDP answer via sound");
            await sendSound(packedData, logger);
        });

        await rtcC.ready();
        handle.reset(); // Убираем ответный QR после успешного соединения
        logger.log("Offline RTC channel ready! Attaching to splitter");
        node.attachRtc("offline-server", rtcC);
        return { role: "client" };
    })();

    // Ветка Б: Стандартный онлайн-вход через WebSocket (без кликов)
    const wsFlow = (async () => {
        const socketUrl = netObj.getWebSocketUrl(settings, window.location);
        const wsTransport = jsonSocketChan(socketUrl, logger);
        await wsTransport.ready();

        logger.log("WS connected! Starting standard online flow in parallel");
        handle.reset(); // Если WS сработал первым, убираем ответный QR клиента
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
