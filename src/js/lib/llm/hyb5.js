import { startHybridGame } from "./hybridGameRunner.js";

function cleanup(document) {
    const grid = document.querySelector(".grid");
    grid.replaceChildren();
    const messageAnchor = document.querySelector(".message");
    messageAnchor.textContent = "";

    const overlay = document.querySelector(".overlay");
    overlay.classList.remove("show");

    const oldElement = document.querySelector(".secret-code");
    const newElement = oldElement.cloneNode(true);
    oldElement.parentNode.replaceChild(newElement, oldElement);
}

async function setupRound(gameChan, document, settings, myField, enemyFieldPromise, trans) {
    const initObj = await myField.ready();
    printLetterByLetter(trans.t("wait"), 70, false, 100000, document);

    gameChan.send({ field: initObj.field });
    const fieldEnemy = await enemyFieldPromise;

    // Ваш родной объект боя g без каких-либо прокси и обёрток!
    const g = onGameReady(document, initObj, fieldEnemy, settings, trans);
    bindGameChannelToActionFunc(g, gameChan, battleActionsFunc);

    g.on("gameover", () => {
        const rightCode = document.querySelector(".secret-code2");
        const oldValue = rightCode.textContent;
        rightCode.textContent = "🔃";
        rightCode.classList.add("clickable");

        const controller = new AbortController();
        const { signal } = controller;

        const triggerNextRound = (newColor) => {
            rightCode.textContent = oldValue;
            rightCode.classList.remove("clickable");
            controller.abort();
            gameChan.on("restart", null);
            settings.color = newColor;
            requestAnimationFrame(() => oneRound(gameChan, document, settings, trans));
        };

        rightCode.addEventListener("click", (e) => {
            e.preventDefault();
            gameChan.send({ restart: settings.color });
            triggerNextRound(getOtherColor(settings.color));
        }, { signal });

        gameChan.waitOnce("restart").then((color) => {
            if (!signal.aborted) {
                triggerNextRound(color);
            }
        });
    });

    return g;
}

function oneRound(gameChan, document, settings, trans) {
    cleanup(document);
    const myField = placement(document, trans);
    const enemyFieldPromise = gameChan.waitOnce("field");

    const battlePromise = setupRound(gameChan, document, settings, myField, enemyFieldPromise, trans);
    const game = {
        myField,
        getBattle: () => battlePromise,
    };
    placementAutomation(game);
    return game;
}

export default function matchGame(window, document, settings, trans) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc: null, // Вызываем bindGameChannelToActionFunc прямо на родном `g` внутри setupRound

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        createSession(win, doc, cfg, gameChan) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
                presenter: null,
            };
        },

        onClientJoin({ settings: cfg }) {
            return {
                color: getOtherColor(cfg.color),
            };
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },
    });
}

import { establishHybridNetwork } from "./hybridConnect.js";

export async function startHybridGame({
                                          window,
                                          document,
                                          settings,
                                          createSession,
                                          actionsFunc = null,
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

        // Запускается сразу при старте сервера (в 3-й игре сразу начинается расстановка кораблей)
        const session = createSession(window, document, settings, gameChan);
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
                if (actionsFunc) {
                    bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                }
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

    const session = createSession(window, document, settings, gameChan);
    if (actionsFunc) {
        bindGameChannelToActionFunc(session.game, gameChan, actionsFunc);
    }
    afterConnect?.({ session, role, settings });

    return session.game;
}
