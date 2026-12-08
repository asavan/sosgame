import actionsFunc from "../actions.js";

import {
    addServerBtns, loggerFunc,
    netObj, delayReject, createDataChannelV2,
    lobby as lobbyFunc,
    showGameView,
    addButton,
    scanBarcode
} from "netutils";

import {packSDP, sendSound} from "../ggwave_client.js";
import {unpackSDP, waitForSound} from "../ggwave_server.js";


import {createChannel, pipe, fromTransport} from "../conection/channel.js";
import {withAddressing, withRecipient, withServerFilter, withIdempotency}
    from "../conection/channel_adapters.js";
import {createPeerNode} from "../conection/peer_node.js";
import presenterObj from "../presenter.js";
import {bindGameChannelToActionFunc} from "../conection/bindings.js";
import {jsonSocketChan} from "../conection/websocket_chan.js";
import {qrHandler} from "../views/manual-qr.js";

import JSONCrush from "jsoncrush";


export function showReadBtn(window, document, logger) {
    const barCodeReady = Promise.withResolvers();
    const btn = addButton(window, document, "▣", "QR", async () => {
        let codes = await scanBarcode(window, document, logger);
        logger.log("codes1", codes);
        if (!codes) {
            const sign = prompt("Get code from qr");
            if (sign == null) {
                // barCodeReady.reject();
                return;
            }
            codes = sign;
        }
        const decode = JSONCrush.uncrush(codes);
        btn.remove();
        barCodeReady.resolve(JSON.parse(decode));
    });
    return barCodeReady.promise;
}

function showQr(window, document, settings, dataToSend, logger) {
    const urlWithoutParams = netObj.getHostUrl(settings, window.location);
    const baseUrl = urlWithoutParams;
    let url4 = baseUrl;
    if (dataToSend) {
        const finalData = {
            "webrtc": dataToSend,
            "mode": "test_client"
        };
        const jsonString = JSON.stringify(finalData);
        const encoded3 = JSONCrush.crush(jsonString);
        const encoded4 = window.encodeURIComponent(encoded3);
        url4 = baseUrl + "?z=" + encoded4;
    } else {
        logger.log("No data", dataToSend);
    }
    return url4;
}

function showQr2(window, document, settings, dataToSend) {
    const jsonString = JSON.stringify(dataToSend);
    // const encoded2 = LZString.compressToEncodedURIComponent(jsonString);
    const encoded3 = JSONCrush.crush(jsonString);
    return encoded3;
}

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
        if (token !== activeSlotToken) {
            return;
        }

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
        if (token !== activeSlotToken) {
            return;
        }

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
function connectClientWithQrOffer(window, document, settings, node, handle, myId, logger) {
    const offlineFlow = (async () => {
        const rtcC = createDataChannelV2(logger, false);
        const answerData = await rtcC.processOffer(settings.webrtc);
        const packedData = packSDP(answerData.sdp, logger);

        // Полный ответ показываем в QR, сжатый (140 байт) — готовим для кнопки звука
        const answerQrUrl = showQr2(window, document, settings, { answer: answerData }, logger);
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
