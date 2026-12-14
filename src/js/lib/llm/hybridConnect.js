const DEFAULT_QR_IMAGE = {
    source: "./images/sos64.png",
    width: "15%",
    height: "15%",
    x: "center",
    y: "center",
};

function delayReject(ms, reason = "WS_TIMEOUT") {
    return new Promise((_, reject) => {
        setTimeout(() => reject(new Error(reason)), ms);
    });
}

// ============================================================================
// Слот оффлайн-игрока на сервере (QR с offer + параллельно Звук / Камера)
// ============================================================================
export function createOfflineSlotManager({
                                             window,
                                             document,
                                             settings,
                                             node,
                                             handle,
                                             sound,
                                             logger,
                                         }) {
    let activeSlotToken = 0;

    return async function openOfflineClientSlot() {
        const token = ++activeSlotToken;
        const slotId = "qr-peer-" + crypto.randomUUID().slice(0, 6);

        // Синхронный старт прослушивания в контексте клика пользователя (до любых await)
        const rawSoundPromise = sound.waitForSound();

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

        if (token === activeSlotToken && node.mainChan) {
            handle.set(netObj.getHostUrl(settings, window.location));
        }
    };
}

// ============================================================================
// Клиент с QR-приглашением (параллельно: WS + ответный QR / Звук)
// ============================================================================
async function connectClientWithQrOffer({ window, document, settings, node, handle, sound, myId, logger }) {
    const offlineFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        const answerQrUrl = showQr(window, document, settings, { answer: answerData }, logger);
        handle.set(answerQrUrl);

        addButton(window, document, "🔊", "sound-send", async () => {
            logger.log("Sending SDP answer via sound");
            await sound.sendSound(packedData);
        });

        await rtcC.ready();
        handle.reset();
        logger.log("Offline RTC channel ready! Attaching to splitter");
        node.attachRtc("offline-server", rtcC);
        return { role: "client" };
    })();

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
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

// ============================================================================
// Обычный старт (без QR-оффера): попытка WS -> фолбэк к серверу при mode="auto"
// ============================================================================
async function connectStandardOrOfflineServer({ window, settings, node, logger }) {
    const mode = settings.mode ?? "auto";
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);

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

// ============================================================================
// Единая точка входа для инициализации гибридной сети
// ============================================================================
export async function establishHybridNetwork({
                                                 window,
                                                 document,
                                                 settings,
                                                 myId,
                                                 logger,
                                                 qrImage = DEFAULT_QR_IMAGE,
                                             }) {
    const handle = qrHandlerImage(window, document, qrImage);
    const sound = createSoundChannel(logger);
    const node = createPeerNode(null, logger, myId);

    const openOfflineSlot = createOfflineSlotManager({
        window,
        document,
        settings,
        node,
        handle,
        sound,
        logger,
    });

    const netHandler = settings.webrtc
        ? await connectClientWithQrOffer({ window, document, settings, node, handle, sound, myId, logger })
        : await connectStandardOrOfflineServer({ window, settings, node, logger });

    const gameChan = withIdempotency(
        createChannel({ ordered: true, logger }),
        1000,
        logger,
    );
    pipe(gameChan, node.gameSplitter, logger);

    return {
        node,
        gameChan,
        role: netHandler.role,
        handle,
        sound,
        openOfflineSlot,
    };
}
