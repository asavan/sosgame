import { createChannel, fromTransport, pipe } from "./channel.js";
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

export async function resolveClientSupaMainChan(context, sessionId, signal) {
    const { settings, logger } = context;
    const supaClient = ensureSupaClient(context);
    const transportLobbyChan = ensureSupaLobbyChan(context);

    const lobbyChan = withAddressing(createChannel({ logger }),
        sessionId, logger);
    pipe(lobbyChan, transportLobbyChan);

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

        lobbyChan.on("game", (payload) => {
            logger.log("ongamemessage" + JSON.stringify(payload));
            cleanup();
            const remoteSessionId = payload?.sessionId;
            if (!remoteSessionId) {
                reject(new Error("Invalid Supabase lobby reply: missing server sessionId"));
                return;
            }
            resolve(remoteSessionId);
        });

        transportLobbyChan.ready().then(() => {
            if (signal?.aborted) {
                return reject(signal.reason);
            }
            lobbyChan.send({ join: { sessionId } });
        });
    });

    const channelName = getMainChanSupa(serverSessionId, settings);
    logger.log(`Supabase client connecting to main channel: ${channelName}`);

    return createSupaChannelByName(channelName, supaClient, logger);
}

export function resolveServerSupaMainChan(context, sessionId) {
    const { settings, logger } = context;
    const supaClient = ensureSupaClient(context);
    const transportLobbyChan = ensureSupaLobbyChan(context);

    const lobbyChan = createChannel({ logger });
    pipe(lobbyChan, transportLobbyChan);

    lobbyChan.on("join", (payload) => {
        const clientSessionId = payload?.sessionId;
        if (!clientSessionId) {
            return;
        }

        withRecipient(lobbyChan, clientSessionId).send({
            game: {sessionId},
        });
    });

    const channelName = getMainChanSupa(sessionId, settings);
    logger.log(`Supabase server hosting main channel: ${channelName}`);

    return createSupaChannelByName(channelName, supaClient, logger);
}
