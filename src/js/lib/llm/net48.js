export default async function gameMode(window, document, settings, gameFunction) {
    const connectionLogger = loggerFunc(document, settings, 5);
    const handle = qrHandler(window, document);
    addServerBtns(window, document, settings);

    const myId = netObj.getMyId(window, settings, Math.random);
    const mainSection = document.querySelector(".game");
    mainSection.classList.add("hidden");

    const node = createPeerNode(null, connectionLogger, myId);
    const openOfflineSlot = createOfflineSlotManager(window, document, settings, node, handle, connectionLogger);

    // 1. Сразу создаём gameChan и связываем его со сплиттером ДО подключения транспорта,
    // чтобы не пропустить ни одного входящего пакета от быстрого оффлайн-клиента!
    const gameChan = withIdempotency(
        createChannel({ ordered: true, logger: connectionLogger }),
        1000,
        connectionLogger,
    );
    pipe(gameChan, node.gameSplitter, connectionLogger);

    // 2. Устанавливаем первичное соединение (WS или QR+Звук/Камера)
    const netHandler = settings.webrtc
        ? await connectClientWithQrOffer(window, document, settings, node, handle, myId, connectionLogger)
        : await connectStandardOrOfflineServer(window, document, settings, node, openOfflineSlot, connectionLogger);

    // 3. Дальше — стандартная ветка клиента или сервера (теперь оба канала уже в сплиттере!)
    if (netHandler.role === "client") {
        if (node.mainChan) {
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), myId, connectionLogger),
            );
        }

        connectionLogger.log("Sending join to server...");
        gameChan.send({ join: { from: myId } });
        const externalData = await gameChan.waitOnce("gameinit");
        connectionLogger.log("game ready");
        showGameView(document);

        if (node.mainChan) {
            node.gameSplitter.remove("ws");
            node.gameSplitter.add(
                "ws",
                withServerFilter(node.mainChan.channel("game"), externalData.serverId, connectionLogger),
            );
        }

        const presenter = presenterObj.presenterFunc(externalData.presenter, settings);
        const game = gameFunction(window, document, settings, presenter);
        bindGameChannelToActionFunc(game, gameChan, actionsFunc);

        if (settings.fastRestart) {
            game.on("winclosed", () => {
                presenter.nextRound();
                game.redraw();
            });
        }

        return game;
    }

    // 4. Ветка сервера (если WS не открылся, сперва инициализируем игру и подписку "join", а потом открываем QR-слот!)
    const presenter = presenterObj.presenterFunc(presenterObj.defaultPresenter(settings), settings);
    const game = gameFunction(window, document, settings, presenter);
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

    // Кнопка приглашения оффлайн-игрока всегда доступна на сервере
    addButton(window, document, "🎙️", "invite-offline-peer", openOfflineSlot);

    if (node.mainChan) {
        const staticHost = netObj.getHostUrl(settings, window.location);
        handle.set(staticHost);
        node.gameSplitter.add("ws", node.mainChan.channel("game"));
    } else {
        // Если WS при старте не поднялся — открываем первый оффлайн-слот уже ПОСЛЕ того, как сервер готов ловить "join"!
        await openOfflineSlot();
    }

    return game;
}
