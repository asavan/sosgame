import { startHybridGame } from "./hybridGameRunner.js";

const MASTERMIND_QR_IMAGE = {
    source: "./images/mastermind.svg",
    width: "15%",
    height: "15%",
    x: "center",
    y: "center",
};

export default function netMode2(window, document, settings, gameFunction) {
    settings.playerLimit ??= 2;
    const networkLogger = loggerFunc(document, settings, 2);

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc,
        qrImage: MASTERMIND_QR_IMAGE,
        logger: networkLogger,

        createSession({ window: win, document: doc, settings: cfg }) {
            return {
                game: gameFunction(win, doc, cfg),
            };
        },
    });
}
