import { handlersFunc } from "netutils";
import { fromTransport } from "./channel.js";

export function createSupabaseTransport(name, supaClient, logger = console) {
    const handlers = handlersFunc(["error", "open", "message", "beforeclose", "close"]);
    const { on, unsubscribe, reset } = handlers;
    const myChannel = supaClient.channel(name);
    let needClose = true;

    logger.log("Supabase channel: " + name);

    function send(data) {
        logger.log(`[Supabase OUT -> ${name}]: ` + JSON.stringify(data));
        return myChannel.send({
            type: "broadcast",
            event: "message",
            payload: data,
        });
    }

    myChannel.on(
        "broadcast",
        { event: "*" },
        (envelope) => handlers.call("message", envelope.payload),
    );

    async function close() {
        await handlers.call("beforeclose");
        await myChannel.unsubscribe();
        const res = await myChannel.teardown?.();
        await handlers.call("close");
        return res;
    }

    const readyPromise = new Promise((resolve, reject) => {
        myChannel.subscribe(async (status) => {
            if (status !== "SUBSCRIBED") {
                if (needClose) {
                    needClose = false;
                    logger.log(`Supabase NOT SUBSCRIBED (${name}): ${status}`);
                    handlers.call("error", status);
                    await close();
                    reject(new Error(`Supabase subscribe failed: ${status}`));
                } else {
                    logger.log(`Supabase status (${name}): ${status}`);
                }
                return;
            }

            handlers.call("open");
            resolve(status);
        });
    });

    function ready() {
        return readyPromise;
    }

    return {
        on,
        unsubscribe,
        send,
        close,
        ready,
        reset,
    };
}

export function createSupabaseChannelFactory(supaClient, logger = console) {
    return function openChannel(channelName, options = {}) {
        const transport = createSupabaseTransport(channelName, supaClient, logger);
        return fromTransport(transport, logger, options);
    };
}
