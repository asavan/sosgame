import { establishHybridNetwork } from "./hybridConnect.js";

export async function startHybridGame({
                                          window,
                                          document,
                                          settings,
                                          createGame,
                                          actionsFunc,
                                          qrImage,
                                          logger = console,
                                          onSetupUI = null,
                                          onClientJoin = () => ({}),
                                          onGameInit = () => {},
                                          afterConnect = null,
                                      }) {
    onSetupUI?.(window, document, settings);

    const myId = netObj.getMyId(window, settings, Math.random);
    const playerLimit = settings.playerLimit ?? 2;

    const {
        node,
        gameChan,
        role,
        handle,
        sound,
        openOfflineSlot,
    } = await establishHybridNetwork({
        window,
        document,
        settings,
        myId,
        logger,
        qrImage,
    });

    if (role === "server") {
        addButton(window, document, "🎙️", "invite-offline-peer", openOfflineSlot);

        if (node.mainChan) {
            handle.set(netObj.getHostUrl(settings, window.location));
            node.gameSplitter.add("ws", node.mainChan.channel("game"));
        }

        const game = createGame(window, document, settings);
        const lobby = lobbyFunc({}, game.getClientIndex?.() ?? 0, myId);
        lobby.addClient(myId, myId);

        gameChan.on("join", (data) => {
            logger.log("join " + JSON.stringify(data));
            lobby.addClient(data.from, data.from);
            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);

            const isGameOver = game.isGameOver ? game.isGameOver() : true;
            if (lobby.size() === playerLimit && isGameOver) {
                bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                game.resetRound?.();
                showGameView?.(document);
                handle.reset();
                sound.stop();

                if (node.mainChan) {
                    node.gameSplitter.remove("ws");
                    node.gameSplitter.add(
                        "ws",
                        withAddressing(node.mainChan.channel("game"), myId, logger),
                    );
                }
            }

            const customPayload = onClientJoin({ game, joinedInd, serverInd, settings });
            const chanWithAddr = withRecipient(gameChan, data.from);
            chanWithAddr.send({
                gameinit: {
                    serverId: myId,
                    joinedInd,
                    serverInd,
                    ...customPayload,
                },
            });

            game.redraw?.();
        });

        afterConnect?.({ game, role, settings });
        return game;
    }

    // Ветка клиента
    if (node.mainChan) {
        node.gameSplitter.add(
            "ws",
            withAddressing(node.mainChan.channel("game"), myId, logger),
        );
    }

    gameChan.send({ join: { from: myId } });
    const initData = await gameChan.waitOnce("gameinit");
    logger.log("game ready");

    onGameInit({ initData, settings });
    showGameView?.(document);

    if (node.mainChan) {
        node.gameSplitter.remove("ws");
        node.gameSplitter.add(
            "ws",
            withServerFilter(node.mainChan.channel("game"), initData.serverId, logger),
        );
    }

    const game = createGame(window, document, settings);
    bindGameChannelToActionFunc(game, gameChan, actionsFunc);
    afterConnect?.({ game, role, settings });

    return game;
}

import { startHybridGame } from "./hybridGameRunner.js";

export default function gameMode(window, document, settings, gameFunction) {
    const connectionLogger = loggerFunc(document, settings, 5);
    let clientPresenterInit = null;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc,
        logger: connectionLogger,

        onSetupUI(win, doc, cfg) {
            addServerBtns(win, doc, cfg);
            doc.querySelector(".game")?.classList.add("hidden");
        },

        createGame(win, doc, cfg) {
            const presenterData = clientPresenterInit ?? presenterObj.defaultPresenter(cfg);
            const presenter = presenterObj.presenterFunc(presenterData, cfg);
            const game = gameFunction(win, doc, cfg, presenter);
            // Инкапсулируем методы presenter внутри объекта игры для единого интерфейса
            game.presenter = presenter;
            game.getClientIndex = () => presenter.getClientIndex();
            game.isGameOver = () => presenter.isGameOver();
            game.resetRound = () => presenter.resetRound();
            return game;
        },

        onClientJoin({ game, joinedInd }) {
            return {
                presenter: game.presenter.toJson(joinedInd),
            };
        },

        onGameInit({ initData }) {
            clientPresenterInit = initData.presenter;
        },

        afterConnect({ game, settings: cfg }) {
            if (cfg.fastRestart) {
                game.on("winclosed", () => {
                    game.presenter.nextRound();
                    game.redraw();
                });
            }
        },
    });
}
