import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton, createDataChannelV2 } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "../conection/network_setup.js";
import { jsonSocketChan } from "../conection/websocket_chan.js";
import { startServerLobby } from "./lobby_manager.js";

export default async function gameMode(
    window,
    document,
    settings,
    gameFunction,
    transports = { createDataChannelV2, jsonSocketChan },
) {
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
        createDataChannelV2: transports.createDataChannelV2,
        jsonSocketChan: transports.jsonSocketChan,
        logger,
    });

    const presenterData = network.initData
        ? network.initData.presenter
        : presenterObj.defaultPresenter(settings);

    const presenter = presenterObj.presenterFunc(presenterData, settings);
    const game = gameFunction(window, document, settings, presenter);

    const startGame = () => {
        bindGameChannelToActionFunc(game, network.gameChan, actionsFunc);
        showGameView(document);
    };

    if (network.role === "server") {
        addServerBtns(window, document, settings);
        const inviteBtn = addButton(window, document, "🎙️", "invite-offline-peer",
            network.offlineSlot.openSlot);

        startServerLobby({
            settings,
            myId,
            network,
            presenter,
            logger,
            onLobbyFilled: () => {
                inviteBtn.remove();
                network.offlineSlot.cancelAll();
                qrHandle.reset();
                startGame();
                presenter.resetRound();
                game.redraw();
            },
        });
    } else {
        startGame();
    }

    if (settings.fastRestart) {
        game.on("winclosed", () => {
            if (network.role === "server") {
                game.nextRound();
            } else {
                game.onNewRound();
            }
        });
    }

    return game;
}
