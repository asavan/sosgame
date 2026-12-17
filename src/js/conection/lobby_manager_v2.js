import { lobby as lobbyFunc, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
import { withAddressing, withIdempotency, withRecipient } from "./channel_adapters.js";
import { createIndexedChannel } from "./indexed_channel.js";

function createOrderedGameChannel(targetChannel, logger) {
    const chan = withIdempotency(
        createChannel({ ordered: true, logger }),
        () => random.makeId(8, Math.random),
        1000,
        logger,
    );
    pipe(chan, targetChannel, logger);
    return chan;
}

export function startServerLobby({
    settings,
    myId,
    network,
    presenter,
    onLobbyFilled = null,
    logger = console,
}) {
    const poolLobbyChan = network.peers.channel("lobby");
    const indexedGame = createIndexedChannel(network.peers.channel("game"), logger);

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    const handleJoin = (data) => {
        logger.log("join " + JSON.stringify(data));
        const peerSessionId = data.sessionId ?? data.from;
        const playerId = data.from;

        const isKnownPlayer = lobby.indById(playerId) !== undefined;

        if (!isKnownPlayer && lobby.size() >= settings.playerLimit) {
            logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${playerId}`);
            withRecipient(poolLobbyChan, peerSessionId).send({ lobbyoverflow: { serverId: myId } });
            network.peers.remove(peerSessionId);
            return;
        }

        lobby.addClient(playerId, playerId);
        const joinedInd = lobby.indById(playerId);
        const serverInd = lobby.indById(myId);

        const prevSessionId = indexedGame.bind(joinedInd, peerSessionId);
        if (prevSessionId && prevSessionId !== peerSessionId) {
            logger.log(`Player ${playerId} (index ${joinedInd}) reconnected: closing old session ${prevSessionId}`);
            network.peers.remove(prevSessionId);
        }

        if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
            onLobbyFilled?.();
        }

        const initPayload = {
            serverId: myId,
            joinedInd,
            serverInd,
            presenter: presenter.toJson(joinedInd),
        };

        withRecipient(poolLobbyChan, peerSessionId).send({ gameinit: initPayload });
    };

    poolLobbyChan.on("join", handleJoin);

    return {
        lobby,
        gameChan: createOrderedGameChannel(indexedGame.channel, logger),
        stop() {
            poolLobbyChan.on("join", null);
        },
    };
}

export async function joinClientLobby({
    myId,
    network,
    logger = console,
}) {
    const clientSessionId = random.makeId(8, Math.random);
    const poolLobbyChan = network.peers.channel("lobby");

    const handshakeChan = withAddressing(createChannel({ logger }), clientSessionId, logger);
    const unpipeLobby = pipe(handshakeChan, poolLobbyChan, logger);

    handshakeChan.on("lobbyoverflow", (data) => {
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

    handshakeChan.send({ join: { from: myId, sessionId: clientSessionId } });

    let initData;
    try {
        initData = await handshakeChan.waitOnce("gameinit");
    } finally {
        unpipeLobby();
    }

    network.bindGameServer?.(initData.serverId);

    const indexedGame = createIndexedChannel(network.peers.channel("game"), logger);
    const serverPeerId = network.serverPeerId ?? "server";
    indexedGame.bind(initData.serverInd, serverPeerId);

    return {
        initData,
        gameChan: createOrderedGameChannel(indexedGame.channel, logger),
    };
}
