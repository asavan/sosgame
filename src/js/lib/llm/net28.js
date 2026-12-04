// 1. Простейшая обёртка сериализации (только для исходящего send)
export function withSerialization(target) {
    return {
        ...target,

        send(data) {
            return target.send(JSON.parse(JSON.stringify(data)));
        },
    };
}

// 2. Чистый разворот канала в транспорт (ничего не знает о сериализации)
export function asTransport(channel) {
    return {
        send(data) {
            channel.call(data);
        },
        setCallback(cb) {
            channel.setSender(cb ? { send: cb } : null);
        },
    };
}


// 3. Сериализующий транспорт: оборачивает вход и выход базового asTransport
export function asSerializedTransport(channel) {
    const baseTransport = asTransport(channel);

    // Вызов №1: сериализует поток Клиент -> Сервер (send в транспорт)
    const serializedInbound = withSerialization(baseTransport);

    return {
        ...serializedInbound,

        setCallback(cb) {
            // Вызов №2: сериализует поток Сервер -> Клиент (выход из транспорта)
            const serializedOutbound = cb ? withSerialization({ send: cb }) : null;
            baseTransport.setCallback(serializedOutbound ? serializedOutbound.send : null);
        },
    };
}
