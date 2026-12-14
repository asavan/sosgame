import { startHybridGame } from "./hybridGameRunner.js";

const CONNECT4_QR_IMAGE = {
    source: "./images/connect4.svg",
    width: "15%",
    height: "15%",
    x: "center",
    y: "center",
};

export default function netMode(window, document, settings, gameFunction, trans) {
    settings.playerLimit ??= 2;
    const logger = loggerFunc(document, settings, 3);
    const networkLogger = loggerFunc(document, settings, 2);
    let clientInitInfo = null;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc,
        qrImage: CONNECT4_QR_IMAGE,
        logger: networkLogger,

        onGameInit({ initData }) {
            clientInitInfo = initData.initInfo;
        },

        createSession({ window: win, document: doc, settings: cfg, role }) {
            const p = presenter(cfg, logger, trans);
            const dd = draw(win, doc, cfg, p, logger);
            p.setDrawer(dd);

            return {
                game: p,

                onLobbyStart: () => {
                    p.start();
                },

                onClientJoin: () => ({
                    initInfo: p.initInfo(),
                }),

                // Выполняется ПОСЛЕ bindGameChannelToActionFunc — точно как в оригинальной игре
                onAfterConnect: () => {
                    if (role === "client" && clientInitInfo && !p.isStarted()) {
                        p.initGame(clientInitInfo);
                        p.tryDraw();
                    }
                },
            };
        },
    });
}
