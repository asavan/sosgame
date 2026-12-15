import { createChannel, pipe } from "../conection/channel.js";
import { withAddressing, withRecipient } from "../conection/channel_adapters.js";
import { createDataChannelV2, delayReject, random } from "netutils";

// Дефолтная стратегия: мультиплексирование поверх одного общего канала (для WS)
function createSingleChannelStrategy(lobbyChan, myId, logger) {
    const multichan = createMultiChannel(myId, logger);
    pipe(multichan, lobbyChan);

    return {
        listenChannel: multichan,
        // Для входящего join на сервере
        openIncomingPeerChannel: (peerId) => ({
            peerChan: multichan.add(peerId),
            roomName: null, // комната не нужна, общаемся в общем канале
        }),
        // Для исходящего join на клиенте
        openOutgoingPeerChannel: (serverId) =>
            withRecipient(withAddressing(lobbyChan, myId), serverId),
        closePeerChannel: (peerId) => multichan.remove(peerId),
    };
}

export function bindWebRtc(
    lobbyChan,
    { sessionId, onPeerConnected, channelStrategy = null, logger },
) {
    const strategy =
        channelStrategy ?? createSingleChannelStrategy(lobbyChan, sessionId, logger);

    const peers = new Set();

    // 1. Реакция на входящий join (кто-то хочет подключиться к нам)
    strategy.listenChannel.on("join", async (data) => {
        const peerId = data.sessionId;
        if (!peerId || peerId === sessionId) return;

        const { peerChan, roomName } = await strategy.openIncomingPeerChannel(peerId);
        const rtcTransport = createDataChannelV2(logger, true);

        const offer = await rtcTransport.createOffer(peerId);

        // Отправляем offer в персональный канал, а в общий (или в ответ) сообщаем имя комнаты
        const invitePayload = {
            remote: { sessionId, to: peerId, offer, roomName },
        };

        if (roomName) {
            // Для Supabase: отправляем приглашение с именем комнаты в лобби,
            // а answer уже ждём внутри новой комнаты
            strategy.listenChannel.send(invitePayload);
        } else {
            // Для WS: шлём сразу в персональный подканал
            peerChan.send(invitePayload);
        }

        const answer = await peerChan.waitOnce("answer");
        await rtcTransport.processAnswer(answer);
        await rtcTransport.ready();

        peers.add(peerId);
        onPeerConnected(peerId, rtcTransport);
    });

    // 2. Активное действие: мы сами решаем постучаться к серверу
    async function join(timeout = null) {
        const addressedLobby = withAddressing(strategy.listenChannel, sessionId);

        // Ждём remote, адресованный именно нам
        const remotePromise = new Promise((resolve) => {
            const handler = (data) => {
                if (!data.to || data.to === sessionId) {
                    addressedLobby.on("remote", null);
                    resolve(data);
                }
            };
            addressedLobby.on("remote", handler);
        });

        addressedLobby.send({ join: { sessionId } });

        let remoteData;
        try {
            remoteData = timeout
                ? await Promise.race([remotePromise, delayReject(timeout)])
                : await remotePromise;
        } catch (err) {
            addressedLobby.on("remote", null);
            throw err;
        }

        const { sessionId: serverId, offer, roomName } = remoteData;

        // Подключаемся к персональному каналу (либо подканал WS, либо новая комната Supabase)
        const peerChan = await strategy.openOutgoingPeerChannel(serverId, roomName);
        const rtcTransport = createDataChannelV2(logger, false);

        const answer = await rtcTransport.processOffer(offer);
        peerChan.send({ answer });

        rtcTransport.ready().then(() => {
            peers.add(serverId);
            onPeerConnected(serverId, rtcTransport);
        });

        return { serverId, peers };
    }

    return {
        sessionId,
        peers,
        join,
        removePeer(peerId) {
            peers.delete(peerId);
            strategy.closePeerChannel(peerId);
        },
    };
}

