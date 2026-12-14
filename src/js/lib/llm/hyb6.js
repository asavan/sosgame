import { startHybridGame } from "./hybridGameRunner.js";

function battleActionsFunc(battle) {
    return {
        playerMove: (n) => battle.fireEnemy(n),
    };
}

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

    const g = onGameReady(document, initObj, fieldEnemy, settings, trans);
    // Привязка действий боя происходит здесь для каждого нового раунда
    bindGameChannelToActionFunc(g, gameChan, battleActionsFunc);

    g.on("gameover", () => {
        gameChan.on("playerMove", null);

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

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },

        createSession({ document: doc, settings: cfg, gameChan }) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
                onClientJoin: () => ({
                    color: getOtherColor(cfg.color),
                }),
            };
        },
    });
}


import { startHybridGame } from "./hybridGameRunner.js";

export default function matchGame(window, document, settings, trans) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },

        createSession({ document: doc, settings: cfg, gameChan }) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
                onClientJoin: () => ({
                    color: getOtherColor(cfg.color),
                }),
            };
        },
    });
}


import { startHybridGame } from "./hybridGameRunner.js";

export default function matchGame(window, document, settings, trans) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },

        createSession({ document: doc, settings: cfg, gameChan }) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
                onClientJoin: () => ({
                    color: getOtherColor(cfg.color),
                }),
            };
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
                                          onGameInit = () => {},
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

        const session = createSession({ window, document, settings, gameChan, role });
        const { game } = session;

        const lobby = lobbyFunc({}, session.getClientIndex?.() ?? 0, myId);
        lobby.addClient(myId, myId);

        gameChan.on("join", (data) => {
            logger.log("join " + JSON.stringify(data));
            lobby.addClient(data.from, data.from);
            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);

            const isReady = session.isReadyToStart ? session.isReadyToStart() : true;
            if (lobby.size() === playerLimit && isReady) {
                if (actionsFunc) {
                    bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                }
                session.onLobbyStart?.();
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

            const clientPayload = session.onClientJoin?.(joinedInd) ?? {};
            const chanWithAddr = withRecipient(gameChan, data.from);
            chanWithAddr.send({
                gameinit: {
                    serverId: myId,
                    joinedInd,
                    serverInd,
                    ...clientPayload,
                },
            });

            game.redraw?.();
        });

        session.onAfterConnect?.();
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

    const session = createSession({ window, document, settings, gameChan, role });
    if (actionsFunc) {
        bindGameChannelToActionFunc(session.game, gameChan, actionsFunc);
    }
    session.onAfterConnect?.();

    return session.game;
}

