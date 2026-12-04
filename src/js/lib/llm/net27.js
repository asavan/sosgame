// 1. Простейшая обёртка сериализации (только 1 раз перед уходом в сеть)
function withSerialization(target) {
    return {
        ...target,

        send(data) {
            return target.send(JSON.parse(JSON.stringify(data)));
        },
    };
}

// 2. Разворот канала в транспорт
function asTransport(channel) {
    return {
        send(data) {
            channel.call(data);
        },
        setCallback(cb) {
            channel.setSender(cb ? withSerialization({ send: cb }) : null);
        },
    };
}

const gameClient = createChannel({ ordered: true });
const gameServer = createChannel({ ordered: true });

// Один pipe на границе с "сетью":
gameClient.pipe(withSerialization(asTransport(gameServer)));


const gameClient = createChannel({ ordered: true });
const gameServer = createChannel({ ordered: true });

// 1-й вызов: сериализует поток Клиент -> Сервер
gameClient.pipe(withSerialization(asTransport(gameServer)));

// 2-й вызов: сериализует поток Сервер -> Клиент
gameServer.pipe(withSerialization(asTransport(gameClient)));


const gameClient = createChannel({ ordered: true });
const netChan = createChannel();
const gameServer = createChannel({ ordered: true });

// 1-й вызов: сериализует всё, что уходит из gameClient в netChan
gameClient.pipe(withSerialization(netChan.channel('game')));

// Соединяем netChan с сервером (тут сериализация не нужна, данные уже сериализованы)
netChan.pipe(asTransport(gameServer));

// 2-й вызов: если сервер отвечает обратно, вешаем сериализацию на его выход
// (для этого asTransport должен иметь пустой setCallback() {}, чтобы не перетереть этот вызов)
gameServer.pipe(withSerialization(asTransport(netChan)));


// 1. Максимально простая обёртка сериализации (только для исходящего send)
function withSerialization(target) {
    return {
        ...target,

        send(data) {
            return target.send(JSON.parse(JSON.stringify(data)));
        },
    };
}

// 2. Адаптер, который разворачивает канал в транспорт и оборачивает оба потока
function asTransport(channel) {
    // Первый вызов: сериализует всё, что летит в этот канал (Клиент -> Сервер)
    const inbound = withSerialization({
        send(data) {
            channel.call(data);
        },
    });

    return {
        send(data) {
            return inbound.send(data);
        },

        setCallback(cb) {
            // Второй вызов: сериализует всё, что вылетает из этого канала наружу (Сервер -> Клиент)
            const outbound = cb ? withSerialization({ send: cb }) : null;
            channel.setSender(outbound);
        },
    };
}

const gameClient = createChannel({ ordered: true });
const gameServer = createChannel({ ordered: true });

// Один pipe связывает клиент и сервер в обе стороны
gameClient.pipe(asTransport(gameServer));
