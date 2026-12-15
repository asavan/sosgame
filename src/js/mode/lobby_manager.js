import actionsFunc from "../actions.js";
import { lobby as lobbyFunc, showGameView } from "netutils";
import { createChannel, pipe } from "../conection/channel.js";
import { withRecipient } from "../conection/channel_adapters.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";

export function startServerLobby({
    document,
    settings,
    myId,
    network,
    presenter,
    game,
    onLobbyFilled = null,
    logger = console,
}) {
    const { gameChan, lobbySplitter } = network;
    const lobbyChan = createChannel({ logger });

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);
    const acceptedPlayers = new Set([myId]);

    lobbyChan.on("join", (data) => {
        logger.log("join " + JSON.stringify(data));
        lobby.addClient(data.from, data.from);

        if (lobby.size() > settings.playerLimit) {
            lobby.removeClient?.(data.from);
            logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${data.from}`);
            withRecipient(lobbyChan, data.from).send({ lobbyoverflow: { serverId: myId } });
            network.rejectExcessPeers?.();
            return;
        }

        acceptedPlayers.add(data.from);
        network.acceptPlayer?.(data.from);

        const joinedInd = lobby.indById(data.from);
        const serverInd = lobby.indById(myId);

        if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
            network.finalizeLobbyPlayers?.([...acceptedPlayers]);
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

    pipe(lobbyChan, lobbySplitter, logger);

    return lobby;
}
