import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { delay } from "netutils";

import gameFunction from "../../src/js/game.js";
import baseSettings from "../../src/js/settings.js";
import gameMode from "../../src/js/mode/test_auto3.js";
import {
    configureFakeTransports,
    resetFakeTransports,
    jsonSocketChan,
    createDataChannelV2,
} from "../../src/js/conection/fake_transports.js";

test("simple integration", async () => {
    resetFakeTransports();

    // 1. Запускаем серверную вкладку (auto + короткий wsTimeout)
    const serverDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const serverDoc = serverDom.window.document;
    const serverSettings = { ...baseSettings, mode: "auto", wsTimeout: 100 };

    await gameMode(serverDom.window, serverDoc, serverSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });

    // Проверяем, что у сервера появилась кнопка настроек
    const serverSettingsBtn = serverDoc.querySelector("button.contrl-btn[title=\"Maximize Panel\"]");
    assert.ok(serverSettingsBtn, "У сервера должна быть кнопка настроек ⚙");
    assert.equal(serverSettingsBtn.textContent.trim(), "⚙");

    // 2. Запускаем клиентскую вкладку
    const clientDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const clientDoc = clientDom.window.document;
    const clientSettings = { ...baseSettings, mode: "auto" };

    await gameMode(clientDom.window, clientDoc, clientSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });
    await delay(10);

    // Ассерты по полю и кнопкам
    assert.equal(serverDoc.querySelector("div.box")?.children.length, 14);
    assert.equal(clientDoc.querySelector("div.box")?.children.length, 14);
    assert.equal(serverDoc.querySelector(".game").classList.contains("hidden"), false);
    assert.equal(clientDoc.querySelector(".game").classList.contains("hidden"), false);

    const clientSettingsBtn = clientDoc.querySelector("button.contrl-btn[title=\"Maximize Panel\"]");
    assert.equal(clientSettingsBtn, null, "У клиента не должно быть кнопки настроек");

    serverDom.window.close();
    clientDom.window.close();
});

test("fallback to WS when RTC hangs for 10s before ready", async () => {
    resetFakeTransports();

    // 1. Запускаем сервер
    const serverDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const serverDoc = serverDom.window.document;
    const serverSettings = { ...baseSettings, mode: "auto", wsTimeout: 100 };

    await gameMode(serverDom.window, serverDoc, serverSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });

    // 2. Заставляем WebRTC зависать на 10 секунд перед переходом в ready()
    configureFakeTransports({
        rtcOptions: { readyDelayMs: 10000 },
    });

    // 3. Запускаем клиента — он должен подождать 500 мс, откатиться на WS и войти в игру задолго до 10 секунд
    const clientDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const clientDoc = clientDom.window.document;
    const clientSettings = { ...baseSettings, mode: "auto" };

    const startTime = Date.now();
    await gameMode(clientDom.window, clientDoc, clientSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });
    const elapsedMs = Date.now() - startTime;

    await delay(10);

    // Проверяем, что вход занял около 500 мс, а не 10 000 мс
    assert.ok(elapsedMs < 2000, `Ожидали быстрый откат на WS (~500мс), но вход занял ${elapsedMs}мс`);

    // Проверяем, что игра стартовала и поле отрисовалось на обеих вкладках
    assert.equal(serverDoc.querySelector("div.box")?.children.length, 14);
    assert.equal(clientDoc.querySelector("div.box")?.children.length, 14);
    assert.equal(serverDoc.querySelector(".game").classList.contains("hidden"), false);
    assert.equal(clientDoc.querySelector(".game").classList.contains("hidden"), false);

    serverDom.window.close();
    clientDom.window.close();
});

test("server move updates client cell classes", async () => {
    resetFakeTransports();

    // 1. Запускаем серверную вкладку сразу в режиме server
    const serverDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const serverDoc = serverDom.window.document;
    const serverSettings = { ...baseSettings, mode: "server" };

    await gameMode(serverDom.window, serverDoc, serverSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });

    // 2. Запускаем клиентскую вкладку в режиме auto
    const clientDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const clientDoc = clientDom.window.document;
    const clientSettings = { ...baseSettings, mode: "auto" };

    await gameMode(clientDom.window, clientDoc, clientSettings, gameFunction,
        { jsonSocketChan, createDataChannelV2 });
    await delay(10);

    // 3. Сервер делает ход: клик по первой клетке .box, затем по первой кнопке .buttons
    const serverFirstCell = serverDoc.querySelector(".box")?.firstElementChild;
    const serverFirstBtn = serverDoc.querySelector(".buttons")?.firstElementChild;

    assert.ok(serverFirstCell, "У сервера должна быть первая клетка в .box");
    assert.ok(serverFirstBtn, "У сервера должна быть первая кнопка в .buttons");

    serverFirstCell.click();
    serverFirstBtn.click();
    await delay(10);

    // 4. Проверяем классы первой клетки на клиенте
    const clientFirstCell = clientDoc.querySelector(".box")?.firstElementChild;
    assert.ok(clientFirstCell, "У клиента должна быть первая клетка в .box");

    for (const cls of ["cell", "disabled", "blue", "last"]) {
        assert.equal(
            clientFirstCell.classList.contains(cls),
            true,
            `Клетка клиента должна содержать класс "${cls}", текущие классы: ${clientFirstCell.className}`,
        );
    }

    await delay(100);
    // Проверяем, что поле сервера заблокировано (.disabled), а первая клетка клиента покрасилась
    assert.equal(
        serverDoc.querySelector(".field")?.classList.contains("disabled"),
        true,
        "Контейнер .field сервера должен получить класс disabled после своего хода",
    );

    // 4. Клиент делает ответный ход во вторую клетку второй кнопкой
    const clientSecondCell = clientDoc.querySelector(".box")?.children[1];
    const clientSecondBtn = clientDoc.querySelector(".buttons")?.children[1];

    assert.ok(clientSecondCell, "У клиента должна быть вторая клетка в .box");
    assert.ok(clientSecondBtn, "У клиента должна быть вторая кнопка в .buttons");



    clientSecondCell.click();
    clientSecondBtn.click();
    await delay(100);

    // 5. Проверяем, что поле сервера разблокировалось, а вторая клетка сервера покрасилась
    assert.equal(
        serverDoc.querySelector(".field")?.classList.contains("disabled"),
        false,
        "Контейнер .field сервера должен потерять класс disabled после хода клиента",
    );

    const serverSecondCell = serverDoc.querySelector(".box")?.children[1];
    for (const cls of ["cell", "disabled", "red", "last"]) {
        assert.equal(
            serverSecondCell?.classList.contains(cls),
            true,
            `Вторая клетка сервера должна содержать класс "${cls}", текущие классы: ${serverSecondCell?.className}`,
        );
    }

    serverDom.window.close();
    clientDom.window.close();
});
