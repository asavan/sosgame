// import { delay } from "netutils";
import { createChannel } from "./channel.js";
import { asSerializedTransport, withSerialization } from "./transport_adapters.js";

function unreffedDelay(ms) {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

function toEventTransport(baseTransport, onCloseCallback = null) {
    const listeners = new Map();
    let seq = 0;
    let isClosed = false;

    baseTransport.setReceiver({
        call(data) {
            if (isClosed) {
                return;
            }
            listeners.get("message")?.forEach((fn) => fn(data));
        },
    });

    return {
        send(data) {
            if (isClosed) {
                return;
            }
            return baseTransport.send(data);
        },
        on(event, fn) {
            if (!listeners.has(event)) {
                listeners.set(event, new Map());
            }
            const id = ++seq;
            listeners.get(event).set(id, fn);
            return id;
        },
        unsubscribe(event, id) {
            listeners.get(event)?.delete(id);
        },
        close() {
            if (isClosed) {
                return;
            }
            isClosed = true;
            onCloseCallback?.();
            listeners.get("close")?.forEach((fn) => fn());
        },
    };
}

function createFakeWsHub() {
    const clients = new Set();

    function connect({ connectDelayMs = 0, shouldFail = false } = {}) {
        const chan = createChannel({ logger: console });
        const hubSide = asSerializedTransport(chan);

        const eventTransport = toEventTransport(
            {
                send: (data) => withSerialization(chan).send(data),
                setReceiver: (receiver) => chan.setReceiver(receiver),
            },
            () => {
                clients.delete(clientEntry);
                hubSide.setReceiver(null);
            },
        );

        const clientEntry = { hubSide, eventTransport };

        // Ловим исходящие от клиента данные и рассылаем всем остальным в шине
        hubSide.setReceiver({
            async call(data) {
                await unreffedDelay(0);
                for (const peer of clients) {
                    if (peer !== clientEntry) {
                        peer.hubSide.send(data);
                    }
                }
            },
        });

        const readyPromise = (async () => {
            if (connectDelayMs > 0) {
                await unreffedDelay(connectDelayMs);
            }
            if (shouldFail) {
                throw new Error("FAKE_WS_CONNECT_FAILED");
            }
            clients.add(clientEntry);
        })();

        return {
            ...eventTransport,
            ready: () => readyPromise,
        };
    }

    function clear() {
        for (const peer of [...clients]) {
            peer.eventTransport.close();
        }
        clients.clear();
    }

    return {
        connect,
        clear,
    };
}

function createFakeRtcEndpoint(
    transport,
    { readyPromise, onConnected = null, offerDelayMs = 0, answerDelayMs = 0 } = {},
) {
    return {
        ...transport,

        async createOffer() {
            if (offerDelayMs > 0) {
                await unreffedDelay(offerDelayMs);
            }
            return { type: "offer", sdp: "fake-offer" };
        },

        async processOffer() {
            if (answerDelayMs > 0) {
                await unreffedDelay(answerDelayMs);
            }
            return { type: "answer", sdp: "fake-answer" };
        },

        processAnswer() {
            onConnected?.();
        },

        ready: () => readyPromise,
    };
}

export function createFakeRtcPair(opts = {}) {
    const bridgeChan = createChannel({ logger: console });

    // Конец А работает со стандартной стороной канала (send / setReceiver)
    const endA = {
        send: (data) => withSerialization(bridgeChan).send(data),
        setReceiver: (receiver) => bridgeChan.setReceiver(receiver),
    };

    // Конец Б работает с развёрнутой стороной (asSerializedTransport: send -> call, setReceiver -> setSender)
    const endB = asSerializedTransport(bridgeChan);

    let isConnected = false;
    const guardConnected = (transport) => ({
        send: async (data) => {
            if (!isConnected) {
                throw new Error("FAKE_RTC_NOT_READY: Attempted to send before ready()");
            }
            await unreffedDelay(0);
            return transport.send(data);
        },
        setReceiver: (receiver) => transport.setReceiver(receiver),
    });

    const serverTransport = toEventTransport(guardConnected(endA), () => {
        isConnected = false;
    });
    const clientTransport = toEventTransport(guardConnected(endB), () => {
        isConnected = false;
    });

    let resolveReady;
    const readyPromise = new Promise((resolve) => {
        resolveReady = resolve;
    });

    const connectChannels = () => {
        isConnected = true;
        resolveReady();
    };

    const onConnected = () => {
        if (opts.readyDelayMs > 0) {
            unreffedDelay(opts.readyDelayMs).then(connectChannels);
        } else {
            connectChannels();
        }
    };

    return {
        serverRtc: createFakeRtcEndpoint(serverTransport, { ...opts, readyPromise, onConnected }),
        clientRtc: createFakeRtcEndpoint(clientTransport, { ...opts, readyPromise }),
    };
}

// Общее состояние шины для всех JSDOM-окон в рамках одного теста
const sharedState = {
    wsHub: createFakeWsHub(),
    wsOptions: {},
    rtcOptions: {},
    pendingRtcPairs: [],
};

export function configureFakeTransports({ wsOptions = {}, rtcOptions = {} } = {}) {
    sharedState.wsOptions = wsOptions;
    sharedState.rtcOptions = rtcOptions;
}

export function resetFakeTransports() {
    sharedState.wsHub.clear();
    sharedState.wsOptions = {};
    sharedState.rtcOptions = {};
    sharedState.pendingRtcPairs = [];
}

// Экспортируем функции с теми же именами, что и в реальных модулях
export function jsonSocketChan() {
    return sharedState.wsHub.connect(sharedState.wsOptions);
}

export function createDataChannelV2(logger, isInitiator) {
    if (isInitiator) {
        const pair = createFakeRtcPair(sharedState.rtcOptions);
        sharedState.pendingRtcPairs.push(pair);
        return pair.serverRtc;
    }
    const pair = sharedState.pendingRtcPairs.shift();
    if (!pair) {
        throw new Error("FAKE_RTC_NO_PENDING_PAIR: Client called createDataChannelV2 before server");
    }
    return pair.clientRtc;
}
