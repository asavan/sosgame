import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, lobby as lobbyFunc, showGameView, addButton } from "netutils";
import { withRecipient } from "../conection/channel_adapters.js";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "../conection/network_setup.js";

export function startServerLobby({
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

    gameChan.on("join", (data) => {
        logger.log("join " + JSON.stringify(data));
        lobby.addClient(data.from, data.from);

        if (lobby.size() > settings.playerLimit) {
            lobby.removeClient?.(data.from);
            logger.log(`Lobby is full (${settings.playerLimit}), ignoring join from ${data.from}`);
            return;
        }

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

        withRecipient(gameChan, data.from).send({ gameinit: initPayload });
    });

    return lobby;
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

    const presenterData = network.initData
        ? network.initData.presenter
        : presenterObj.defaultPresenter(settings);

    const presenter = presenterObj.presenterFunc(presenterData, settings);
    const game = gameFunction(window, document, settings, presenter);

    if (network.role === "server") {
        addServerBtns(window, document, settings);
        addButton(window, document, "🎙️", "invite-offline-peer", network.offlineSlot.openSlot);

        startServerLobby({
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
