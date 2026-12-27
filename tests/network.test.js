import test from "node:test";
import assert from "node:assert/strict";

// Импортируйте функции из вашего модуля, например:
import { delay } from "netutils";
import { createChannel, createSplitter, pipe } from "../src/js/conection/channel.js";
import { bufferedChannel, withIdempotency } from "../src/js/conection/channel_adapters.js";
import {asTransport, asSerializedTransport, withSerialization} from "../src/js/conection/transport_adapters.js";
import {longSender, namedSender} from "../src/js/conection/channel_test_func.js";

test("asSerializedTransport", async () => {
    const gameClient = createChannel({ ordered: true, logger: console });
    const gameServer = createChannel({ ordered: true, logger: console });

    const originalPayload = {
        x: 10,
        y: 20,
        clientFn: () => {},
        ignored: undefined,
    };

    // Настраиваем сервер
    gameServer.channel("move").on("player", (payload) => {
        assert.deepEqual(payload, { x: 10, y: 20 });
        assert.notEqual(payload, originalPayload);

        gameServer.channel("state").send({
            confirmed: payload,
            serverFn: () => {},
        });
    });

    // Соединяем каналы и подписываемся на однократное получение ответа на клиенте
    pipe(gameClient, asSerializedTransport(gameServer));
    const responsePromise = gameClient.channel("state").waitOnce("confirmed");

    // Отправляем запрос
    gameClient.channel("move").send({ player: originalPayload });

    // Просто ждём ответ через await!
    const clientPayload = await responsePromise;
    assert.deepEqual(clientPayload, { x: 10, y: 20 });
});

test("simpleNet", ()=> {

    function connectLocalChannels(chanA, chanB) {
        // Оборачиваем каждый канал для исходящей сериализации
        const serializedA = withSerialization({
            send: (data) => chanB.call(data),
        });

        const serializedB = withSerialization({
            send: (data) => chanA.call(data),
        });

        // Подменяем только отправку (setSender), оставляя подписки .on() нетронутыми
        chanA.setSender(serializedA);
        chanB.setSender(serializedB);
    }

    // 1. Создаём клиентский и серверный каналы (со всеми их подписками и подканалами)
    const gameClient = createChannel({ ordered: true, logger: console });
    const gameServer = createChannel({ ordered: true, logger: console });

    // 2. Вешаем игровые обработчики на обе стороны
    gameServer.channel("move").on("player", (coords) => {
        console.log("Сервер получил ход клиента:", coords);
        // Сервер сразу отвечает клиенту
        gameServer.channel("state").send({ confirmedPos: coords });
    });

    gameClient.channel("state").on("confirmedPos", (pos) => {
        console.log("Клиент получил подтверждение от сервера:", pos);
    });

    // 3. Соединяем их напрямую с сериализацией в обе стороны
    connectLocalChannels(gameClient, gameServer);

    // 4. Запускаем отправку с клиента:
    // Данные пройдут JSON.parse(JSON.stringify(...)), попадут в gameServer,
    // а ответ сервера так же пройдёт сериализацию и вернётся в gameClient!
    gameClient.channel("move").send({
        player: { x: 10, y: 20, helperFn: () => {} }, // helperFn отсечётся при сериализации
    });
});

test("simleNet2", ()=> {
    const gameClient = createChannel({ ordered: true, logger: console });
    const gameServer = createChannel({ ordered: true, logger: console });

    // Подписки на сервере и клиенте (ничего не затирается!)
    gameServer.channel("move").on("player", (coords) => {
        console.log("Сервер получил:", coords);
        gameServer.channel("state").send({ pos: coords });
    });

    gameClient.channel("state").on("pos", (pos) => {
        console.log("Клиент получил:", pos);
    });

    // Подключаем сервер как обычный сетевой транспорт с сериализацией!
    pipe(gameClient, withSerialization(asTransport(gameServer)));

});


test("netSpeed", () => {
    // 1. Создаём игровой канал с последовательной обработкой и буфером до подключения сети
    const gameChan = bufferedChannel(createChannel({ ordered: true, logger: console }));

    // 2. Подписываемся на игровые события
    gameChan.channel("move").on("player", (coords) => {
        console.log("Игрок переместился:", coords);
    });

    // 3. Пока сети нет — сообщения накапливаются в буфере (в том числе из подканалов)
    gameChan.channel("move").send({ player: { x: 1, y: 1 } });

// 4. Подключаем WebSocket и два WebRTC-транспорта
//     const { benchmarkPromise } = setupMultiTransportNetwork(
//         gameChan,
//         wsTransport,
//         rtcTransport1,
//         rtcTransport2,
//     );
//
// // Буфер автоматически отправился во все 3 канала, дубликаты отсеялись по idempotency,
// // а после завершения 10 раундов пинга в сплиттере остались 2 самых быстрых канала.
//     benchmarkPromise.then(({ kept, dropped }) => {
//         console.log('Остались:', kept.map((c) => `${c.name} (${c.avg.toFixed(1)} ms)`));
//         console.log('Удалены:', dropped.map((c) => c.name));
//     });
});

test("splitter with idempotency delivers only the fastest message and drops duplicates", async () => {
    const gameClient = createChannel({ ordered: true, logger: console });
    const gameServer = createChannel({ ordered: true, logger: console });

    // Подписываемся на игровое событие и на служебное поле name на прикладном канале сервера
    const receivedMessages = [];
    let winnerName = null;

    gameServer.on("move", (coords) => {
        receivedMessages.push(coords);
    });

    gameServer.on("name", (senderName) => {
        winnerName = senderName;
    });

    // Входной шлюз сервера с защитой от дубликатов
    const serverGateway = withIdempotency(gameServer);

    // Создаём 3 ветки с разной задержкой (50, 100 и 200 мс) через стандартный asTransport
    const makeBranch = (name, ms) => namedSender(
        longSender(asTransport(serverGateway), ms),
        name,
    );

    const splitter = createSplitter(console, {
        fast: makeBranch("fast-50ms", 50),
        medium: makeBranch("medium-100ms", 100),
        slow: makeBranch("slow-200ms", 200),
    });

    // Оборачиваем клиентский сплиттер в withIdempotency (для генерации токена)
    const reliableNetwork = withIdempotency(splitter);
    pipe(gameClient, reliableNetwork);

    // Отправляем одно сообщение — оно уйдёт во все 3 ветки с одним idempotency-токеном
    gameClient.send({ move: { x: 42, y: 99 } });

    // 1. Через 10 мс на сервере должно быть ещё пусто (самый быстрый канал — 50 мс)
    await delay(10);
    assert.equal(
        receivedMessages.length,
        0,
        "gameServer must be empty after 10ms",
    );

    // 2. Ещё через 50 мс (итого 60 мс) самое быстрое сообщение должно дойти до gameServer
    await delay(100);
    assert.equal(
        receivedMessages.length,
        1,
        "gameServer should already have received the fastest message after 60ms",
    );
    assert.deepEqual(receivedMessages[0], { x: 42, y: 99 });

    // 3. Ждём ещё 200 мс, чтобы завершились таймеры на 100 и 200 мс
    await delay(200);

    // 4. Проверяем, что в gameServer не попало ни одного дубликата
    assert.equal(
        receivedMessages.length,
        1,
        "gameServer must still have exactly one message after slow channels finish",
    );

    assert.equal(winnerName, "fast-50ms");
    console.log("Победивший канал:", winnerName);
});


test("splitter 2", async () => {
    const gameClient = createChannel({ ordered: true, logger: console });
    const gameServer = createChannel({ ordered: true, logger: console });

    // Подписываемся на весь объект сообщения целиком
    const receivedMessages = [];
    gameServer.setCallback((msg) => {
        receivedMessages.push(msg);
    });

    // Входной шлюз сервера с защитой от дубликатов
    const serverGateway = withIdempotency(gameServer);

    // Создаём 3 ветки с разной задержкой (50, 100 и 200 мс) через стандартный asTransport
    const makeBranch = (name, ms) => namedSender(
        longSender(asTransport(serverGateway), ms),
        name,
    );

    const splitter = createSplitter(console, {
        fast: makeBranch("fast-50ms", 50),
        medium: makeBranch("medium-100ms", 100),
        slow: makeBranch("slow-200ms", 200),
    });

    // Оборачиваем клиентский сплиттер в withIdempotency (для генерации токена)
    const reliableNetwork = withIdempotency(splitter);
    pipe(gameClient, reliableNetwork);

    // Отправляем одно сообщение — оно уйдёт во все 3 ветки с одним idempotency-токеном
    gameClient.send({ move: { x: 42, y: 99 } });

    // 1. Через 10 мс на сервере должно быть ещё пусто (самый быстрый канал — 50 мс)
    await delay(10);
    assert.equal(
        receivedMessages.length,
        0,
        "gameServer must be empty after 10ms",
    );

    // 2. Ещё через 50 мс (итого 60 мс) самое быстрое сообщение должно дойти до gameServer
    await delay(50);
    assert.equal(
        receivedMessages.length,
        1,
        "gameServer should already have received the fastest message after 60ms",
    );

    // Проверяем, что данные и имя пришли в одном объекте
    const firstMsg = receivedMessages[0];
    assert.deepEqual(firstMsg.move, { x: 42, y: 99 });
    assert.equal(firstMsg.name, "fast-50ms");
    assert.equal(typeof firstMsg.idempotency, "string");

    // 3. Ждём ещё 200 мс, чтобы завершились таймеры на 100 и 200 мс
    await delay(200);

    // 4. Проверяем, что в gameServer не попало ни одного дубликата
    assert.equal(
        receivedMessages.length,
        1,
        "gameServer must still have exactly one message after slow channels finish",
    );

    console.log("Победивший канал:", firstMsg.name);
});

