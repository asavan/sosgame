import { establishHybridNetwork } from "./hybridConnect.js";

export async function startHybridGame({
                                          window,
                                          document,
                                          settings,
                                          createSession,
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

        const session = createSession(window, document, settings);
        const { game, presenter } = session;

        const lobby = lobbyFunc({}, presenter?.getClientIndex() ?? 0, myId);
        lobby.addClient(myId, myId);

        gameChan.on("join", (data) => {
            logger.log("join " + JSON.stringify(data));
            lobby.addClient(data.from, data.from);
            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);

            const isGameOver = presenter ? presenter.isGameOver() : true;
            if (lobby.size() === playerLimit && isGameOver) {
                bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                presenter?.resetRound();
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

            const customPayload = onClientJoin({ session, joinedInd, serverInd, settings });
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

        afterConnect?.({ session, role, settings });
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

    const session = createSession(window, document, settings);
    bindGameChannelToActionFunc(session.game, gameChan, actionsFunc);
    afterConnect?.({ session, role, settings });

    return session.game;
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

        createSession(win, doc, cfg) {
            const presenterData = clientPresenterInit ?? presenterObj.defaultPresenter(cfg);
            const presenter = presenterObj.presenterFunc(presenterData, cfg);
            const game = gameFunction(win, doc, cfg, presenter);
            return { game, presenter };
        },

        onClientJoin({ session, joinedInd }) {
            return {
                presenter: session.presenter.toJson(joinedInd),
            };
        },

        onGameInit({ initData }) {
            clientPresenterInit = initData.presenter;
        },

        afterConnect({ session, settings: cfg }) {
            if (cfg.fastRestart) {
                session.game.on("winclosed", () => {
                    session.presenter.nextRound();
                    session.game.redraw();
                });
            }
        },
    });
}


import { startHybridGame } from "./hybridGameRunner.js";

const SIGMA_QR_IMAGE = {
    source: "./images/sigma.svg",
    width: "15%",
    height: "15%",
    x: "center",
    y: "center",
};

export default function netMode(window, document, settings, gameFunction) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc,
        qrImage: SIGMA_QR_IMAGE,

        createSession(win, doc, cfg) {
            return {
                game: gameFunction(win, doc, cfg),
                presenter: null,
            };
        },

        onClientJoin({ settings: cfg }) {
            return {
                color: cfg.color === "blue" ? "red" : "blue",
            };
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },
    });
}

