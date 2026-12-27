import { fromTransport } from "./channel.js";
import { withAddressing, withRecipient } from "./channel_adapters.js";
import { createSupaClientV2, createSupabaseTransport } from "netutils";

export function getMainChanSupa(sessionId, settings) {
    return "supa" + settings.game + sessionId;
}

function createSupaChannelByName(name, supaClient, logger) {
    const transport = createSupabaseTransport(name, supaClient, logger);
    return fromTransport(transport, logger);
}

export function ensureSupaClient(context) {
    if (!context.supaClient) {
        context.supaClient = createSupaClientV2();
    }
    return context.supaClient;
}

export function ensureSupaLobbyChan(context) {
    if (!context.supaLobbyChan) {
        const { settings, logger } = context;
        const supaClient = ensureSupaClient(context);
        const lobbyName = "lobby" + settings.game;
        context.supaLobbyChan = createSupaChannelByName(lobbyName, supaClient, logger);
    }
    return context.supaLobbyChan;
}

/**
 * Клиент: использует сетевой sessionId для адресации в лобби,
 * отправляет { join: { sessionId } }, получает sessionId сервера
 * и открывает игровой канал getMainChanSupa(serverSessionId, settings).
 */
export async function resolveClientSupaMainChan(context, sessionId, signal) {
    const { settings, logger } = context;
    const supaClient = ensureSupaClient(context);
    const rawLobbyChan = ensureSupaLobbyChan(context);
    const lobbyChan = withAddressing(rawLobbyChan, sessionId, logger);

    const serverSessionId = await new Promise((resolve, reject) => {
        if (signal?.aborted) {
            return reject(signal.reason);
        }

        const cleanup = () => {
            signal?.removeEventListener("abort", onAbort);
            lobbyChan.on("game", null);
        };

        const onAbort = () => {
            cleanup();
            reject(signal.reason);
        };

        signal?.addEventListener("abort", onAbort, { once: true });

        lobbyChan.on("game", (remoteSessionId) => {
            cleanup();
            if (!remoteSessionId) {
                reject(new Error("Invalid Supabase lobby reply: missing server sessionId"));
                return;
            }
            resolve(remoteSessionId);
        });

        lobbyChan.send({ join: { sessionId } });
    });

    const channelName = getMainChanSupa(serverSessionId, settings);
    logger.log(`Supabase client connecting to main channel: ${channelName}`);

    return createSupaChannelByName(channelName, supaClient, logger);
}

/**
 * Сервер: открывает канал по своему sessionId и отвечает им конкретному клиенту на "join".
 */
export function resolveServerSupaMainChan(context, sessionId) {
    const { settings, logger } = context;
    const supaClient = ensureSupaClient(context);
    const lobbyChan = ensureSupaLobbyChan(context);

    lobbyChan.on("join", (payload) => {
        const clientSessionId = payload?.sessionId;
        if (!clientSessionId) {
            return;
        }

        withRecipient(lobbyChan, clientSessionId).send({
            game: sessionId,
        });
    });

    const channelName = getMainChanSupa(sessionId, settings);
    logger.log(`Supabase server hosting main channel: ${channelName}`);

    return createSupaChannelByName(channelName, supaClient, logger);
}
