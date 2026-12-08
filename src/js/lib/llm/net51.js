function delayReject(ms, reason = "WS_TIMEOUT") {
    return new Promise((_, reject) => {
        setTimeout(() => reject(new Error(reason)), ms);
    });
}

// ============================================================================
// 1. Слот оффлайн-игрока на сервере: синхронный старт микрофона в жесте клика
// ============================================================================
function createOfflineSlotManager(window, document, settings, node, handle, logger) {
    let activeSlotToken = 0;

    return async function openOfflineClientSlot() {
        const token = ++activeSlotToken;
        const slotId = "qr-peer-" + crypto.randomUUID().slice(0, 6);

        // Запускаем waitForSound синхронно до любых await, чтобы сохранить жест клика
        const rawSoundPromise = waitForSound(logger);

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
// 2. Клиент с QR-приглашением (параллельно: стандартный WS + ответный QR/звук)
// ============================================================================
async function connectClientWithQrOffer(window, document, settings, node, handle, myId, logger) {
    const offlineFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        // Полный ответ показываем в QR, сжатый (140 байт) — готовим для кнопки звука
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
// 3. Обычный старт (без QR-оффера): попытка WS -> фолбэк к серверу при mode="auto"
// ============================================================================
async function connectStandardOrOfflineServer(window, document, settings, node, logger) {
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
// 4. Основная функция игрового режима (presenter и game создаются один раз)
// ============================================================================
export default async function gameMode(window, document, settings, gameFunction) {
    const connectionLogger = loggerFunc(document, settings, 5);
    const handle = qrHandler(window, document);
    addServerBtns(window, document, settings);

    const myId = netObj.getMyId(window, settings, Math.random);
    const mainSection = document.querySelector(".game");
    mainSection.classList.add("hidden");

    const node = createPeerNode(null, connectionLogger, myId);
    const openOfflineSlot = createOfflineSlotManager(window, document, settings, node, handle, connectionLogger);

    const netHandler = settings.webrtc
        ? await connectClientWithQrOffer(window, document, settings, node, handle, myId, connectionLogger)
        : await connectStandardOrOfflineServer(window, document, settings, node, connectionLogger);

    let externalData = null;
    const gameChan = withIdempotency(
        createChannel({ ordered: true, logger: connectionLogger }),
        1000,
        connectionLogger,
    );
    pipe(gameChan, node.gameSplitter, connectionLogger);

    if (netHandler.role === "server") {
        // Кнопка никогда не блокируется и не запускается без клика
        addButton(window, document, "🎙️", "invite-offline-peer", openOfflineSlot);

        if (node.mainChan) {
            const staticHost = netObj.getHostUrl(settings, window.location);
            handle.set(staticHost);
            node.gameSplitter.add("ws", node.mainChan.channel("game"));
        }
    } else if (netHandler.role === "client") {
        if (node.mainChan) {
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), myId, connectionLogger),
            );
        }

        gameChan.send({ join: { from: myId } });
        externalData = await gameChan.waitOnce("gameinit");
        connectionLogger.log("game ready");
        showGameView(document);

        if (node.mainChan) {
            node.gameSplitter.remove("ws");
            node.gameSplitter.add(
                "ws",
                withServerFilter(node.mainChan.channel("game"), externalData.serverId, connectionLogger),
            );
        }
    }

    // Единая точка создания presenter и game для обеих ролей
    const presenterInitData = externalData ? externalData.presenter : presenterObj.defaultPresenter(settings);
    const presenter = presenterObj.presenterFunc(presenterInitData, settings);
    const game = gameFunction(window, document, settings, presenter);

    if (netHandler.role === "server") {
        const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
        lobby.addClient(myId, myId);

        gameChan.on("join", (data) => {
            connectionLogger.log("join " + JSON.stringify(data));
            lobby.addClient(data.from, data.from);
            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);

            if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
                bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                presenter.resetRound();
                showGameView(document);
                handle.reset();

                if (node.mainChan) {
                    node.gameSplitter.remove("ws");
                    node.gameSplitter.add(
                        "ws",
                        withAddressing(node.mainChan.channel("game"), myId, connectionLogger),
                    );
                }
            }

            const presenterJson = presenter.toJson(joinedInd);
            const toSend = {
                serverId: myId,
                joinedInd,
                serverInd,
                presenter: presenterJson,
            };
            const chanWithAddr = withRecipient(gameChan, data.from);
            chanWithAddr.send({ gameinit: toSend });
            return game.redraw();
        });
    } else {
        connectionLogger.log("bind message");
        bindGameChannelToActionFunc(game, gameChan, actionsFunc);
        connectionLogger.log("after bind message");
    }

    if (settings.fastRestart) {
        game.on("winclosed", () => {
            presenter.nextRound();
            game.redraw();
        });
    }

    return game;
}
