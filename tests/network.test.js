import test from "node:test";
import assert from "node:assert/strict";

// Импортируйте функции из вашего модуля, например:
import { createChannel } from "../src/js/conection/channel.js";
import { bufferedChannel } from "../src/js/conection/channel_adapters.js";
import {asTransport, asSerializedTransport, withSerialization} from "../src/js/lib/llm/net28.js";

test("asSerializedTransport", async () => {
    const gameClient = createChannel({ ordered: true });
    const gameServer = createChannel({ ordered: true });

    const originalPayload = {
        x: 10,
        y: 20,
        clientFn: () => {},
        ignored: undefined,
    };

    // Ждём срабатывания коллбэка на сервере и делаем проверки прямо внутри него
    const serverHandled = new Promise((resolve) => {
        gameServer.channel("move").on("player", (payload) => {
            assert.deepEqual(
                payload,
                { x: 10, y: 20 },
                "Server should receive serialized payload without functions or undefined",
            );
            assert.notEqual(
                payload,
                originalPayload,
                "Payload on server must be a cloned object, not the same reference",
            );

            // Отправляем ответ клиенту
            gameServer.channel("state").send({
                confirmed: payload,
                serverFn: () => {},
            });

            resolve();
        });
    });

    // Ждём срабатывания коллбэка на клиенте и проверяем ответ сервера
    const clientHandled = new Promise((resolve) => {
        gameClient.channel("state").on("confirmed", (payload) => {
            assert.deepEqual(
                payload,
                { x: 10, y: 20 },
                "Client should receive serialized response from server",
            );

            resolve();
        });
    });

    // Соединяем клиент и сервер одним pipe
    gameClient.pipe(asSerializedTransport(gameServer));

    // Запускаем обмен
    gameClient.channel("move").send({ player: originalPayload });

    // Дожидаемся выполнения обоих обработчиков (включая все assert внутри них)
    await Promise.all([serverHandled, clientHandled]);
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
    const gameClient = createChannel({ ordered: true });
    const gameServer = createChannel({ ordered: true });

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
    const gameClient = createChannel({ ordered: true });
    const gameServer = createChannel({ ordered: true });

    // Подписки на сервере и клиенте (ничего не затирается!)
    gameServer.channel("move").on("player", (coords) => {
        console.log("Сервер получил:", coords);
        gameServer.channel("state").send({ pos: coords });
    });

    gameClient.channel("state").on("pos", (pos) => {
        console.log("Клиент получил:", pos);
    });

    // Подключаем сервер как обычный сетевой транспорт с сериализацией!
    gameClient.pipe(withSerialization(asTransport(gameServer)));

});


test("netSpeed", () => {
    // 1. Создаём игровой канал с последовательной обработкой и буфером до подключения сети
    const gameChan = bufferedChannel(createChannel({ ordered: true }));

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
