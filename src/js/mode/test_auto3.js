import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "../conection/network_setup.js";
import { startServerLobby } from "./lobby_manager.js";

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
        const inviteBtn = addButton(window, document, "🎙️", "invite-offline-peer",
            network.offlineSlot.openSlot);

        startServerLobby({
            document,
            settings,
            myId,
            network,
            presenter,
            game,
            logger,
            onLobbyFilled: () => {
                inviteBtn.remove();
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
            logger.log("curIndex " + presenter.getCurrentIndex());
            presenter.nextRound();
            logger.log("isMy " + presenter.isMyMove());
            logger.log("gameOver " + presenter.isGameOver());
            logger.log("curIndex " + presenter.getCurrentIndex());
            logger.log("clIndex " + presenter.getClientIndex());
            game.redraw();
        });
    }

    return game;
}
