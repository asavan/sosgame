javascript
function delayReject(ms, reason = "WS_TIMEOUT") {
    return new Promise((_, reject) => {
        setTimeout(() => reject(new Error(reason)), ms);
    });
}

// ============================================================================
// 1. Слот оффлайн-игрока на сервере: генерирует QR и сразу ждёт звук
// ============================================================================
function createOfflineSlotManager(window, document, settings, node, handle, logger) {
    let activeSlotToken = 0;

    return async function openOfflineClientSlot() {
        const token = ++activeSlotToken;
        const slotId = "qr-peer-" + crypto.randomUUID().slice(0, 6);
        const rtcC = createDataChannelV2(logger, true);

        const offerData = await rtcC.createOffer(slotId);
        if (token !== activeSlotToken) return; // Нажали кнопку повторно — отменяем устаревший слот

        const strUrl = showQr(window, document, settings, offerData, logger);
        handle.set(strUrl);

        logger.log("QR shown, listening for SDP answer via sound for " + slotId);
        const packedSdp = await waitForSound(logger);
        if (token !== activeSlotToken) return; // Пришёл звук, но уже открыт новый слот

        const sdp = unpackSDP(packedSdp, "answer");
        await rtcC.processAnswer({ sdp, type: "answer" });
        await rtcC.ready();

        node.attachRtc(slotId, rtcC);
        logger.log("Offline RTC peer connected: " + slotId);

        // Если веб-сокет активен, возвращаем лёгкий QR со ссылкой после подключения игрока
        if (token === activeSlotToken && node.mainChan) {
            handle.set(netObj.getHostUrl(settings, window.location));
        }
    };
}

// ============================================================================
// 2. Клиент с QR-приглашением (параллельно: стандартный WS + резервный звук)
// ============================================================================
async function connectClientWithQrOffer(window, document, settings, node, myId, logger) {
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
        return { role: "client" };
    })();

    const wsFlow = (async () => {
        const socketUrl = netObj.getWebSocketUrl(settings, window.location);
        const wsTransport = jsonSocketChan(socketUrl, logger);
        await wsTransport.ready();

        logger.log("WS connected! Starting standard online flow in parallel");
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

    return Promise.any([wsFlow, soundFlow]);
}

// ============================================================================
// 3. Обычный старт (без QR-оффера): попытка WS -> авто-запуск оффлайн-сервера
// ============================================================================
async function connectStandardOrOfflineServer(window, document, settings, node, openSlot, logger) {
    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    logger.log("Trying WS: " + socketUrl);

    try {
        const wsTransport = jsonSocketChan(socketUrl, logger);

        await Promise.race([
            wsTransport.ready(),
            delayReject(settings.wsTimeout ?? 2000),
        ]);

        node.mainChan = fromTransport(wsTransport, logger);
        return await connectNode(node, logger);
    } catch (err) {
        logger.log("WS unavailable (" + err.message + "), starting offline server slot");
        await openSlot();
        return { role: "server" };
    }
}

// ============================================================================
// 4. Основная функция игрового режима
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
        ? await connectClientWithQrOffer(window, document, settings, node, myId, connectionLogger)
        : await connectStandardOrOfflineServer(window, document, settings, node, openOfflineSlot, connectionLogger);

    let externalData = null;
    const gameChan = withIdempotency(
        createChannel({ ordered: true, logger: connectionLogger }),
        1000,
        connectionLogger,
    );
    pipe(gameChan, node.gameSplitter, connectionLogger);

    if (netHandler.role === "server") {
        // Кнопка никогда не блокируется: всегда генерирует новый QR и запускает ожидание звука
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
