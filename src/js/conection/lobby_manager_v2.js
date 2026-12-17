import { lobby as lobbyFunc, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
import { withIdempotency, withRecipient, withServerFilter } from "./channel_adapters.js";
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

    network.peers.onPeerRemoved((closedSessionId) => {
        indexedGame.unbindSession(closedSessionId);
    });

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    const handleJoin = (data) => {
        logger.log("join " + JSON.stringify(data));
        const peerSessionId = data.from;
        const playerId = data.playerId;

        lobby.addClient(playerId, playerId);

        if (lobby.size() > settings.playerLimit) {
            lobby.removeClient?.(playerId);
            logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${playerId}`);
            withRecipient(poolLobbyChan, peerSessionId).send({ lobbyoverflow: { serverId: myId } });
            network.peers.remove(peerSessionId);
            return;
        }

        const joinedInd = lobby.indById(playerId);
        const serverInd = lobby.indById(myId);

        indexedGame.bind(joinedInd, peerSessionId);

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
    const clientSessionId = network.clientSessionId;
    const poolLobbyChan = network.peers.channel("lobby");

    poolLobbyChan.on("lobbyoverflow", (data) => {
        if (data?.to && data.to !== clientSessionId) {
            return;
        }
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

    const initDataPromise = new Promise((resolve) => {
        poolLobbyChan.on("gameinit", (data) => {
            if (data?.to && data.to !== clientSessionId) {
                return;
            }
            poolLobbyChan.on("gameinit", null);
            poolLobbyChan.on("lobbyoverflow", null);
            resolve(data);
        });
    });

    poolLobbyChan.send({ join: { playerId: myId }, from: clientSessionId });

    const initData = await initDataPromise;

    if (network.wsGameChan && network.mainChan) {
        logger.log("pipe game chan");
        pipe(withServerFilter(network.wsGameChan, initData.serverId, logger),
            network.mainChan.channel("game"));
    }

    const indexedGame = createIndexedChannel(network.peers.channel("game"), logger);
    const serverPeerId = network.serverPeerId ?? "server";
    indexedGame.bind(initData.serverInd, serverPeerId);

    return {
        initData,
        gameChan: createOrderedGameChannel(indexedGame.channel, logger),
    };
}
