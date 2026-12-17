import { lobby as lobbyFunc } from "netutils";
import { createChannel, pipe } from "../conection/channel.js";
import { withRecipient } from "../conection/channel_adapters.js";

export function startServerLobby({
    settings,
    myId,
    network,
    presenter,
    onLobbyFilled = null,
    logger = console,
}) {
    const lobbyChan = createChannel({ logger });

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    lobbyChan.on("join", (data) => {
        logger.log("join " + JSON.stringify(data));
        lobby.addClient(data.from, data.from);

        if (lobby.size() > settings.playerLimit) {
            lobby.removeClient?.(data.from);
            logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${data.from}`);
            withRecipient(lobbyChan, data.sessionId).send({ lobbyoverflow: { serverId: myId } });
            network.dropFromLobby?.(data.sessionId);
            return;
        }

        network.promoteToGame?.(data.sessionId, data.from);

        const joinedInd = lobby.indById(data.from);
        const serverInd = lobby.indById(myId);

        if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
            onLobbyFilled?.();
        }

        const initPayload = {
            serverId: myId,
            joinedInd,
            serverInd,
            presenter: presenter.toJson(joinedInd),
        };

        withRecipient(lobbyChan, data.sessionId).send({ gameinit: initPayload });
    });

    pipe(lobbyChan, network.lobbyChan, logger);

    return lobby;
}
