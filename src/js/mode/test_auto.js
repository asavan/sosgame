import actionsFunc from "../actions.js";

import {
    addServerBtns, loggerFunc,
    netObj, delayReject, createDataChannelV2, lobby as lobbyFunc, showGameView
} from "netutils";

import {createChannel, pipe} from "../conection/channel.js";
import {withAddressing, withRecipient, withServerFilter, withIdempotency}
    from "../conection/channel_adapters.js";
import {createPeerNode} from "../conection/peer_node.js";
import presenterObj from "../presenter.js";
import {bindGameChannelToActionFunc} from "../conection/bindings.js";
import {jsonSocketChan} from "../conection/websocket_chan.js";
import {qrHandler} from "../views/manual-qr.js";

function createMultiChannel(serverId, logger, options = {}) {
    const base = createChannel(options);
    const peers = new Map(); // peerId -> обёрнутый персональный канал

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const rawPeerChan = createChannel(options);

        // Направляем исходящие из персонального канала в общий multi.send
        rawPeerChan.setSender({
            send: (data) => multi.send(data),
        });

        // Подписываем исходящие пакеты (from: serverId, to: peerId)
        // и фильтруем входящие по to === serverId
        const wrappedPeerChan = withRecipient(
            withAddressing(rawPeerChan, serverId),
            peerId,
        );

        peers.set(peerId, wrappedPeerChan);
        return wrappedPeerChan;
    }

    function remove(peerId) {
        const peerChan = peers.get(peerId);
        if (!peerChan) {
            return;
        }
        peerChan.setSender(null);
        peers.delete(peerId);
    }

    const call = (data, ordered) => {
        logger.log("multichan1");
        // Если отправитель зарегистрирован — отдаём в его персональный подканал
        if (data.from && peers.has(data.from)) {
            return peers.get(data.from).call(data, ordered);
        }

        // Иначе обрабатываем на общем уровне (например, первичный запрос join)
        return base.call(data, ordered);
    };

    const multi = {
        ...base,
        add,
        remove,
        call,
        pipe(right) {
            base.setSender(right);
            right.setCallback((data) => call(data));
        },
    };

    return multi;
}


export function startServer(node, logger) {
    if (!node.mainChan) {
        throw new Error("Cannot start server without mainChan (wsTransport is required)");
    }

    logger.log("start server");

    const multichan = createMultiChannel(node.sessionId, logger);

    const connectedPeers = new Set();

    multichan.on("join", async (data) => {
        logger.log("join11 " + JSON.stringify(data));
        const subChan = multichan.add(data.sessionId);

        const rtcTransport = createDataChannelV2(logger, true);
        const offer = await rtcTransport.createOffer(data.sessionId);

        subChan.send({
            remote: {
                sessionId: node.sessionId,
                offer,
            },
        });

        logger.log("before Answer " + JSON.stringify(data));
        const answer = await subChan.waitOnce("answer");
        await rtcTransport.processAnswer(answer);
        logger.log("after Answer " + JSON.stringify(data));

        node.attachRtc(data.sessionId, rtcTransport);
        connectedPeers.add(data.sessionId);
    });

    pipe(multichan, node.mainChan.channel("network"));

    // Единый формат ответа
    return {
        role: "server",
        sessionId: node.sessionId,
        network: multichan,
        peers: connectedPeers,
    };
}

export async function startClient(node, logger, joinTimeout = null) {
    if (!node.mainChan) {
        throw new Error("Cannot start client without mainChan (wsTransport is required)");
    }

    logger.log("start client " + joinTimeout);

    const addressedNetwork = withAddressing(
        node.mainChan.channel("network"),
        node.sessionId,
    );

    const remotePromise = addressedNetwork.waitOnce("remote");
    addressedNetwork.send({ join: { sessionId: node.sessionId } });

    let remoteData;
    try {
        remoteData = joinTimeout
            ? await Promise.race([remotePromise, delayReject(joinTimeout)])
            : await remotePromise;
    } catch (err) {
        addressedNetwork.on("remote", null);
        throw err;
    }

    const { sessionId: serverId, offer } = remoteData;

    node.gameSplitter.add(
        "ws",
        withServerFilter(node.mainChan.channel("game"), serverId),
    );

    const networkChan = withRecipient(addressedNetwork, serverId);
    const rtcTransport = createDataChannelV2(logger, false);
    const answer = await rtcTransport.processOffer(offer);
    networkChan.send({ answer });
    rtcTransport.ready().then(() => {
        node.attachRtc(serverId, rtcTransport);
    });

    // Тот же самый формат ответа, что и у сервера
    return {
        role: "client",
        sessionId: node.sessionId,
        network: networkChan,
        peers: new Set([serverId]),
    };
}

export async function connectNode(node, logger, {mode = "auto", timeout = 2000} = {}) {
    logger.log("connectNode");
    if (mode === "server") {
        return startServer(node, logger);
    }

    if (mode === "client") {
        return startClient(node, logger);
    }

    if (mode === "auto") {
        try {
            return await startClient(node, logger, timeout);
        } catch (e) {
            logger.error(e);
            return startServer(node, logger);
        }
    }

    throw new Error(`Unknown network mode: ${mode}`);
}

export default async function gameMode(window, document, settings, gameFunction) {
    const connectionLogger = loggerFunc(document, settings, 5);
    const handle = qrHandler(window, document);
    addServerBtns(window, document, settings);
    const myId = netObj.getMyId(window, settings, Math.random);
    const mainSection = document.querySelector(".game");
    mainSection.classList.add("hidden");

    const socketUrl = netObj.getWebSocketUrl(settings, window.location);
    connectionLogger.log(socketUrl);
    const wsTransport = jsonSocketChan(socketUrl, connectionLogger);
    await wsTransport.ready();
    const node = createPeerNode(wsTransport);
    connectionLogger.log(node.mainChan);
    const netHandler = await connectNode(node, connectionLogger);

    let externalData = null;
    const gameChan = withIdempotency(createChannel({ordered: true}));
    pipe(gameChan, node.gameSplitter);
    if (netHandler.role === "server") {
        const staticHost = netObj.getHostUrl(settings, window.location);
        handle.set(staticHost);

        node.gameSplitter.add(
            "ws",
            node.mainChan.channel("game")
        );
    } else if (netHandler.role === "client") {
        node.gameSplitter.add(
            "ws",
            withAddressing(node.mainChan.channel("game"), myId),
        );
        gameChan.send({join:{from:myId}});
        externalData = await gameChan.waitOnce("gameinit");
        connectionLogger.log("game ready");
        showGameView(document);
        node.gameSplitter.remove("ws");
        node.gameSplitter.add(
            "ws",
            withServerFilter(node.mainChan.channel("game"), externalData.serverId),
        );
    }
    const presenterInitData = externalData ? externalData.presenter : presenterObj.defaultPresenter(settings);
    const presenter = presenterObj.presenterFunc(presenterInitData, settings);
    const game = gameFunction(window, document, settings, presenter);
    if (netHandler.role === "server") {
        const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
        lobby.addClient(myId, myId);
        gameChan.on("join", (data) => {
            connectionLogger.log("join", data);
            lobby.addClient(data.from, data.from);
            const joinedInd = lobby.indById(data.from);
            const serverInd = lobby.indById(myId);
            if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
                bindGameChannelToActionFunc(game, gameChan, actionsFunc);
                presenter.resetRound();
                showGameView(document);
                handle.reset();
                // removeElem(qr2);
                node.gameSplitter.remove("ws");
                node.gameSplitter.add(
                    "ws",
                    withAddressing(node.mainChan.channel("game"), myId),
                );
            }

            const presenterObj = presenter.toJson(joinedInd);
            const toSend = {
                serverId: myId,
                joinedInd,
                serverInd,
                presenter: presenterObj
            };
            const chanWithAddr = withRecipient(gameChan, data.from);
            chanWithAddr.send({"gameinit": toSend});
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
