import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, lobby as lobbyFunc, showGameView, addButton } from "netutils";
import { withRecipient } from "../conection/channel_adapters.js";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "../conection/network_setup.js";

function setupServerLobby({ window, document, settings, myId, network, presenter, game, qrHandle, logger }) {
    const { gameChan, offlineSlot } = network;

    addServerBtns(window, document, settings);
    addButton(window, document, "🎙️", "invite-offline-peer", offlineSlot.openSlot);

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    gameChan.on("join", (data) => {
        logger.log("join " + JSON.stringify(data));
        lobby.addClient(data.from, data.from);

        const joinedInd = lobby.indById(data.from);
        const serverInd = lobby.indById(myId);

        if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
            bindGameChannelToActionFunc(game, gameChan, actionsFunc);
            presenter.resetRound();
            showGameView(document);
            offlineSlot.cancelAll();
            qrHandle.reset();
        }

        const initPayload = {
            serverId: myId,
            joinedInd,
            serverInd,
            presenter: presenter.toJson(joinedInd),
        };

        withRecipient(gameChan, data.from).send({ gameinit: initPayload });
        return game.redraw();
    });
}

async function joinClientToGame({ myId, gameChan, logger }) {
    gameChan.send({ join: { from: myId } });
    const initData = await gameChan.waitOnce("gameinit");
    logger.log("game ready");
    return initData;
}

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

    const initData = network.role === "client"
        ? await joinClientToGame({ myId, gameChan: network.gameChan, logger })
        : null;

    const presenterData = initData ? initData.presenter : presenterObj.defaultPresenter(settings);
    const presenter = presenterObj.presenterFunc(presenterData, settings);
    const game = gameFunction(window, document, settings, presenter);

    if (network.role === "server") {
        setupServerLobby({ window, document, settings, myId, network, presenter, game, qrHandle, logger });
    } else {
        bindGameChannelToActionFunc(game, network.gameChan, actionsFunc);
        showGameView(document);
    }

    if (settings.fastRestart) {
        game.on("winclosed", () => {
            presenter.nextRound();
            game.redraw();
        });
    }

    return game;
}
