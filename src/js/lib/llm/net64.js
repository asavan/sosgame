import actionsFunc from "../actions.js";
import { lobby as lobbyFunc, showGameView } from "netutils";
import { withRecipient } from "../conection/channel_adapters.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";

export function createServerLobby({
                                      document,
                                      settings,
                                      myId,
                                      gameChan,
                                      presenter,
                                      game,
                                      onLobbyFilled = null,
                                      logger = console,
                                  }) {
    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    function bindLobbyChannel(lobbyChan, { onAccepted = null, onRejected = null } = {}) {
        lobbyChan.on("join", (data) => {
            logger.log("join " + JSON.stringify(data));
            lobby.addClient(data.from, data.from);

            if (lobby.size() > settings.playerLimit) {
                lobby.removeClient?.(data.from);
                logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${data.from}`);
                withRecipient(lobbyChan, data.from).send({ lobbyoverflow: { serverId: myId } });
                onRejected?.();
                return;
            }

            onAccepted?.(data.from);

            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);

            if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
                bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                presenter.resetRound();
                showGameView(document);
                onLobbyFilled?.();
                game.redraw();
            }

            const initPayload = {
                serverId: myId,
                joinedInd,
                serverInd,
                presenter: presenter.toJson(joinedInd),
            };

            withRecipient(lobbyChan, data.from).send({ gameinit: initPayload });
        });
    }

    return {
        lobby,
        bindLobbyChannel,
    };
}

export function bindFastRestart(game, presenter, enabled) {
    if (!enabled) return;

    game.on("winclosed", () => {
        presenter.nextRound();
        game.redraw();
    });
}



import { netObj, random, delayReject, delay } from "netutils";
import { createChannel, pipe, fromTransport } from "./channel.js";
import { withAddressing, withServerFilter, withIdempotency } from "./channel_adapters.js";
import { createSplitter } from "./splitter.js";
import { jsonSocketChan } from "./websocket_chan.js";
import { bindWebRtc } from "./webrtc.js";
import { createOfflineSlotManager, connectOfflineClient } from "./offline.js";

function createReliableChannel(splitter, logger) {
    const chan = withIdempotency(
        createChannel({ ordered: true, logger }),
        () => random.makeId(8, Math.random),
        1000,
        logger,
    );
    pipe(chan, splitter, logger);
    return chan;
}

function initServerNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }) {
    const sessionId = random.makeId(8, Math.random);
    const gameSplitter = createSplitter(logger);
    let hasActiveOfflineSlots = false;
    let registerLobby = null;
    const pendingLobbies = [];

    const attachLobby = (lobbyChan, callbacks) => {
        if (registerLobby) {
            registerLobby(lobbyChan, callbacks);
        } else {
            pendingLobbies.push({ lobbyChan, callbacks });
        }
    };

    // 1. Поднятие P2P-соединения -> 2. Попытка входа в лобби -> 3. Добавление в gameSplitter
    const onPeerConnected = (peerId, rtcTransport) => {
        const peerChan = fromTransport(rtcTransport, logger);
        attachLobby(peerChan.channel("lobby"), {
            onAccepted: (playerId) => {
                gameSplitter.add(`rtc-${playerId}`, peerChan);
            },
            onRejected: () => {
                peerChan.close?.();
            },
        });
    };

    const syncOnlineQr = () => {
        if (!mainChan) {
            qrHandle.reset();
            return;
        }
        mainChan.ready()
            .then(() => {
                if (mainChan && !hasActiveOfflineSlots) {
                    qrHandle.set(netObj.getHostUrl(settings, window.location));
                }
            })
            .catch(() => qrHandle.reset());
    };

    if (mainChan) {
        bindWebRtc(mainChan.channel("network"), {
            sessionId,
            logger,
            onPeerConnected,
        });
        attachLobby(withAddressing(mainChan.channel("lobby"), myId, logger), {
            onAccepted: () => {
                gameSplitter.add("ws", withAddressing(mainChan.channel("game"), myId, logger));
            },
        });
    }

    const offlineSlot = createOfflineSlotManager({
        window,
        document,
        settings,
        qrHandle,
        logger,
        onPeerConnected,
        onAllSlotsClosed: () => {
            hasActiveOfflineSlots = false;
            syncOnlineQr();
        },
    });

    const openOfflineSlot = () => {
        hasActiveOfflineSlots = true;
        return offlineSlot.openSlot();
    };

    syncOnlineQr();

    return {
        gameChan: createReliableChannel(gameSplitter, logger),
        setLobbyHandler: (handler) => {
            registerLobby = handler;
            while (pendingLobbies.length > 0) {
                const { lobbyChan, callbacks } = pendingLobbies.shift();
                handler(lobbyChan, callbacks);
            }
        },
        offlineSlot: {
            ...offlineSlot,
            openSlot: openOfflineSlot,
        },
    };
}

async function connectOnlineClient({ mainChan, settings, logger, cleanup, onWsConnected = null }) {
    if (!mainChan) {
        throw new Error("NO_MAIN_CHAN_FOR_CLIENT");
    }

    await mainChan.ready();
    onWsConnected?.();

    const sessionId = random.makeId(8, Math.random);
    let peerChan = null;

    const networkChan = mainChan.channel("network");
    const rtc = bindWebRtc(networkChan, {
        sessionId,
        logger,
        onPeerConnected: (peerId, rtcTransport) => {
            peerChan = fromTransport(rtcTransport, logger);
            rtc.destroy();
        },
    });

    cleanup.push(() => rtc.destroy());

    const rtcReadyPromise = rtc.join().then((res) => res.ready());
    rtcReadyPromise.catch((err) => logger.error("WebRTC signaling failed, staying on WS:", err));

    return {
        getPeerChan: () => peerChan,
        waitRtcHeadStart: () => Promise.race([rtcReadyPromise.catch(() => {}), delay(500)]),
        shouldKeepWs: () => Boolean(settings.keepWsConnected) || !peerChan,
    };
}

async function initClientNetwork({ window, document, settings, myId, qrHandle, mainChan, logger }, cleanup = []) {
    let connection;
    if (settings.webrtc) {
        const offlineFlow = connectOfflineClient({
            window,
            document,
            offer: settings.webrtc,
            slotToken: settings.slot,
            qrHandle,
            logger,
        }).then((rtcTransport) => {
            const peerChan = fromTransport(rtcTransport, logger);
            return {
                hasMainChan: false,
                getPeerChan: () => peerChan,
                waitRtcHeadStart: () => Promise.resolve(),
                shouldKeepWs: () => false,
            };
        });

        const wsFlow = connectOnlineClient({
            mainChan,
            settings,
            logger,
            cleanup,
            onWsConnected: () => qrHandle.reset(),
        }).then((res) => ({ ...res, hasMainChan: true }));

        connection = mainChan ? await Promise.any([wsFlow, offlineFlow]) : await offlineFlow;
    } else {
        const res = await connectOnlineClient({ mainChan, settings, logger, cleanup });
        connection = { ...res, hasMainChan: true };
    }

    const { hasMainChan, getPeerChan, waitRtcHeadStart, shouldKeepWs } = connection;

    if (hasMainChan) {
        await waitRtcHeadStart();
    }

    // 2. Попытка добавиться в лобби по доступным каналам
    const lobbyChannels = [];
    const peerChan = getPeerChan();
    if (peerChan) {
        lobbyChannels.push(peerChan.channel("lobby"));
    }
    if (hasMainChan && shouldKeepWs()) {
        lobbyChannels.push(withAddressing(mainChan.channel("lobby"), myId, logger));
    }

    const askServer = (chan) => {
        chan.on("lobbyoverflow", (data) => {
            logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
        });
        chan.send({ join: { from: myId } });
        return chan.waitOnce("gameinit");
    };

    let initData;
    try {
        initData = await Promise.any(lobbyChannels.map(askServer));
    } finally {
        lobbyChannels.forEach((chan) => {
            chan.on("lobbyoverflow", null);
            chan.on("gameinit", null);
        });
    }

    // 3. При успехе — добавляем проверенные каналы в gameSplitter
    const gameSplitter = createSplitter(logger);
    if (peerChan) {
        gameSplitter.add("rtc-server", peerChan);
    }

    if (hasMainChan) {
        if (shouldKeepWs()) {
            gameSplitter.add("ws", withServerFilter(mainChan.channel("game"), initData.serverId, logger));
        } else {
            mainChan.close?.();
        }
    }

    return {
        gameChan: createReliableChannel(gameSplitter, logger),
        initData,
    };
}

export async function initGameNetwork(params) {
    const { window, settings, logger } = params;
    const mode = settings.mode ?? "auto";

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    const mainChan = socketUrl ? fromTransport(jsonSocketChan(socketUrl, logger), logger) : null;
    const sharedParams = { ...params, mainChan };

    if (mode === "server") {
        return { role: "server", ...initServerNetwork(sharedParams) };
    }

    if (mode === "client") {
        return { role: "client", ...(await initClientNetwork(sharedParams)) };
    }

    const cleanup = [];
    const timeout = settings.wsTimeout ?? 2000;

    try {
        const clientNet = await Promise.race([
            initClientNetwork(sharedParams, cleanup),
            delayReject(timeout),
        ]);
        return { role: "client", ...clientNet };
    } catch (err) {
        cleanup.forEach((fn) => fn());
        logger.log(`Auto-connect as client failed (${err.message}), switching to server`);
        return { role: "server", ...initServerNetwork(sharedParams) };
    }
}


import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "./conection/network_setup.js";
import { createServerLobby, bindFastRestart } from "./lobby_manager.js";

export default async function gameMode(window, document, settings, gameFunction) {
    const logger = loggerFunc(document, settings, 5);
    const qrHandle = qrHandler(window, document);
    const myId = netObj.getMyId(window, settings, Math.random);

    document.querySelector(".game").classList.add("hidden");

    const network = await initGameNetwork({
        window,
        document,
        settings,
        myId,
        qrHandle,
        logger,
    });

    const presenterData = network.initData
        ? network.initData.presenter
        : presenterObj.defaultPresenter(settings);

    const presenter = presenterObj.presenterFunc(presenterData, settings);
    const game = gameFunction(window, document, settings, presenter);

    if (network.role === "server") {
        addServerBtns(window, document, settings);
        addButton(window, document, "🎙️", "invite-offline-peer", network.offlineSlot.openSlot);

        const { bindLobbyChannel } = createServerLobby({
            document,
            settings,
            myId,
            gameChan: network.gameChan,
            presenter,
            game,
            logger,
            onLobbyFilled: () => {
                network.offlineSlot.cancelAll();
                qrHandle.reset();
            },
        });

        network.setLobbyHandler(bindLobbyChannel);
    } else {
        bindGameChannelToActionFunc(game, network.gameChan, actionsFunc);
        showGameView(document);
    }

    bindFastRestart(game, presenter, settings.fastRestart);

    return game;
}
