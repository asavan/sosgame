import {handlersFunc} from "netutils";
function stub() {
    // do nothing.
}

export function createSignalingChannel(socketUrl, logger) {
    const handlers = handlersFunc(["error", "open", "message", "beforeclose", "close"]);
    const ws = new WebSocket(socketUrl);
    const connectionPromise = Promise.withResolvers();

    function onMessageInner(text) {
        logger.log("Websocket message received: " + text);
        const json = JSON.parse(text);
        return handlers.call("message", json);
    }

    const send = (data) => ws.send(JSON.stringify(data));

    const close = () => {
        connectionPromise.reject("close");
        // iphone fires "onerror" on close socket
        ws.onerror = stub;
        return ws.close();
    };

    const ready = () => connectionPromise.promise;


    ws.onopen = function() {
        connectionPromise.resolve();
    };

    ws.onclose = function (e) {
        logger.log("Websocket closed " + e.code + " " + e.reason);
    };

    ws.onmessage = async function (e) {
        if (e.data instanceof Blob) {
            logger.log("get blob");
            const text = await e.data.text();
            return onMessageInner(text);
        }
        logger.log("get text");
        return onMessageInner(e.data);
    };

    ws.onerror = function (e) {
        logger.error(e);
        connectionPromise.reject(e);
    };
    return {...handlers, close, send, ready};
}
