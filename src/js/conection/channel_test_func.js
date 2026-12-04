import {delay} from "netutils";

export function longSender(target, time) {
    return {
        ...target,

        async send(data) {
            await delay(time);
            return target.send(data);
        },
    };
}

export function namedSender(target, name) {
    return {
        ...target,

        send(data) {
            return target.send({ ...data, name });
        },
    };
}

