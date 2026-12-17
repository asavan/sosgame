import { delay } from "netutils";
import { createChannel } from "./channel.js";
import { asSerializedTransport } from "./transport_adapters.js";

function toEventTransport(baseTransport, onCloseCallback = null) {
    const listeners = new Map();
    let seq = 0;
    let isClosed = false;

    baseTransport.setCallback((data) => {
        if (isClosed) {
            return;
        }
        listeners.get("message")?.forEach((fn) => fn(data));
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
        const outChan = createChannel();
        const inChan = createChannel();

        const serializedOut = asSerializedTransport(outChan);
        const eventTransport = toEventTransport(
            {
                send: (data) => serializedOut.send(data),
                setCallback: (cb) => asSerializedTransport(inChan).setCallback(cb),
            },
            () => {
                clients.delete(clientEntry);
            },
        );

        const clientEntry = { inChan, eventTransport };

        outChan.setCallback(async (data) => {
            await delay(0);
            for (const peer of clients) {
                if (peer !== clientEntry) {
                    peer.inChan.send(data);
                }
            }
        });

        const readyPromise = (async () => {
            if (connectDelayMs > 0) {
                await delay(connectDelayMs);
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

    return {
        connect,
        clear: () => clients.clear(),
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
                await delay(offerDelayMs);
            }
            return { type: "offer", sdp: "fake-offer" };
        },

        async processOffer() {
            if (answerDelayMs > 0) {
                await delay(answerDelayMs);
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
    const serverOut = createChannel();
    const serverIn = createChannel();
    const clientOut = createChannel();
    const clientIn = createChannel();

    const makeEndpointTransport = (outChan, inChan) => {
        const serializedOut = asSerializedTransport(outChan);
        return toEventTransport(
            {
                send: (data) => serializedOut.send(data),
                setCallback: (cb) => asSerializedTransport(inChan).setCallback(cb),
            },
            () => {
                outChan.setCallback(null);
            },
        );
    };

    const serverTransport = makeEndpointTransport(serverOut, serverIn);
    const clientTransport = makeEndpointTransport(clientOut, clientIn);

    let resolveReady;
    const readyPromise = new Promise((resolve) => {
        resolveReady = resolve;
    });

    const connectChannels = () => {
        serverOut.setCallback(async (data) => {
            await delay(0);
            clientIn.send(data);
        });
        clientOut.setCallback(async (data) => {
            await delay(0);
            serverIn.send(data);
        });
        resolveReady();
    };

    const onConnected = () => {
        if (opts.readyDelayMs > 0) {
            delay(opts.readyDelayMs).then(connectChannels);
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
