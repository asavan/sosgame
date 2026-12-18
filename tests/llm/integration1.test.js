import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { delay } from "netutils";

import gameFunction from "../../src/js/game.js";
import baseSettings from "../../src/js/settings.js";
import gameMode from "../../src/js/mode/test_auto3.js";
import * as fakeTransports from "../../src/js/conection/fake_transports.js";

test("simple integration", async () => {
    fakeTransports.resetFakeTransports();

    // 1. Запускаем серверную вкладку (auto + короткий wsTimeout)
    const serverDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const serverDoc = serverDom.window.document;
    const serverSettings = { ...baseSettings, mode: "auto", wsTimeout: 100 };

    await gameMode(serverDom.window, serverDoc, serverSettings, gameFunction, fakeTransports);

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

    await gameMode(clientDom.window, clientDoc, clientSettings, gameFunction, fakeTransports);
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

test.only("fallback to WS when RTC hangs for 10s before ready", async () => {
    fakeTransports.resetFakeTransports();

    // 1. Запускаем сервер
    const serverDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const serverDoc = serverDom.window.document;
    const serverSettings = { ...baseSettings, mode: "auto", wsTimeout: 100 };

    await gameMode(serverDom.window, serverDoc, serverSettings, gameFunction, fakeTransports);

    // 2. Заставляем WebRTC зависать на 10 секунд перед переходом в ready()
    fakeTransports.configureFakeTransports({
        rtcOptions: { readyDelayMs: 10000 },
    });

    // 3. Запускаем клиента — он должен подождать 500 мс, откатиться на WS и войти в игру задолго до 10 секунд
    const clientDom = await JSDOM.fromFile("src/index.html", {
        url: "http://localhost/",
    });
    const clientDoc = clientDom.window.document;
    const clientSettings = { ...baseSettings, mode: "auto" };

    const startTime = Date.now();
    await gameMode(clientDom.window, clientDoc, clientSettings, gameFunction, fakeTransports);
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

