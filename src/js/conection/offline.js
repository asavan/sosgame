import { netObj, createDataChannelV2, addButton, scanBarcode } from "netutils";
import { packSDP, sendSound } from "../ggwave_client.js";
import { stopSound, unpackSDP, waitForSound } from "../ggwave_server.js";
import JSONCrush from "jsoncrush";

// ============================================================================
// Вспомогательные функции кодирования и маршрутизации по токену слота
// ============================================================================
function createOfflinePeerId(slotToken) {
    return `qr-peer-${slotToken}`;
}

function encodeOfferUrl(window, settings, offerData, slotToken) {
    const baseUrl = netObj.getHostUrl(settings, window.location);
    const payload = {
        webrtc: offerData,
        slot: slotToken,
    };
    const encoded = window.encodeURIComponent(JSONCrush.crush(JSON.stringify(payload)));
    return `${baseUrl}?z=${encoded}`;
}

function encodeAnswerQr(answerData, slotToken) {
    return JSONCrush.crush(JSON.stringify({ answer: answerData, slot: slotToken }));
}

function parseSoundPayload(rawString) {
    if (!rawString || typeof rawString !== "string") {
        throw new Error("Empty or invalid sound payload");
    }

    const sepIndex = rawString.indexOf("|");
    if (sepIndex <= 0) {
        throw new Error(`Missing slot separator in sound payload: "${rawString}"`);
    }

    const slotToken = rawString.slice(0, sepIndex);
    const packedSdp = rawString.slice(sepIndex + 1);
    if (!packedSdp) {
        throw new Error(`Empty SDP payload for slot ${slotToken}`);
    }

    return { slotToken, packedSdp };
}

// ============================================================================
// 1. Менеджер оффлайн-слотов на сервере (мульти-слоты с маршрутизацией по токену)
// ============================================================================
export function createOfflineSlotManager({
    window,
    document,
    settings,
    qrHandle,
    onPeerConnected,
    onAllSlotsClosed = () => qrHandle.reset(),
    logger = console,
}) {
    const pendingSlots = new Map(); // slotToken -> rtcTransport
    let nextSlotId = 1;
    let isListening = false;
    let qrScanBtn = null;

    async function handleSlotAnswer(slotToken, answer) {
        const key = String(slotToken);
        const rtcTransport = pendingSlots.get(key);
        if (!rtcTransport) {
            logger.log(`Unknown or expired offline slot token: ${key}`);
            return;
        }

        pendingSlots.delete(key);
        const peerId = createOfflinePeerId(key);

        try {
            rtcTransport.processAnswer(answer);
            await rtcTransport.ready();
            logger.log(`Offline RTC peer ready: ${peerId} (slot ${key})`);
            onPeerConnected(peerId, rtcTransport);
        } catch (err) {
            logger.error(`Failed to connect offline peer ${peerId}:`, err);
        }

        if (pendingSlots.size === 0) {
            stopListeners();
            onAllSlotsClosed();
        }
    }

    async function startSoundLoop() {
        while (isListening) {
            try {
                const rawSound = await waitForSound(logger);
                const { slotToken, packedSdp } = parseSoundPayload(rawSound);
                const sdp = unpackSDP(packedSdp, "answer");
                if (!sdp) {
                    throw new Error(`Failed to unpack SDP for slot ${slotToken}`);
                }

                handleSlotAnswer(slotToken, { sdp, type: "answer" });
            } catch (err) {
                if (!isListening) {
                    break;
                }
                logger.error("Invalid sound packet, continuing to listen:", err);
            }
        }
    }

    function ensureQrScanButton() {
        if (qrScanBtn) {
            return;
        }

        qrScanBtn = addButton(window, document, "▣", "QR", async () => {
            let codes = await scanBarcode(window, document, logger);
            if (!codes) {
                const sign = prompt("Get code from qr");
                if (sign == null) {
                    return;
                }
                codes = sign;
            }

            try {
                const decoded = JSON.parse(JSONCrush.uncrush(codes));
                await handleSlotAnswer(decoded.slot, decoded.answer);
            } catch (err) {
                logger.error("Failed to parse QR answer:", err);
            }
        });
    }

    function stopListeners() {
        isListening = false;
        stopSound();
        qrScanBtn?.remove();
        qrScanBtn = null;
    }

    async function openSlot() {
        const slotToken = String(nextSlotId++);
        const peerId = createOfflinePeerId(slotToken);
        const rtcTransport = createDataChannelV2(logger, true);

        pendingSlots.set(slotToken, rtcTransport);

        if (!isListening) {
            isListening = true;
            startSoundLoop();
        }

        ensureQrScanButton();

        const offerData = await rtcTransport.createOffer(peerId);
        if (pendingSlots.has(slotToken)) {
            qrHandle.set(encodeOfferUrl(window, settings, offerData, slotToken));
            logger.log(`QR shown for ${peerId} (slot: ${slotToken})`);
        }

        return slotToken;
    }

    function cancelAll() {
        pendingSlots.clear();
        stopListeners();
        onAllSlotsClosed();
    }

    return {
        openSlot,
        cancelAll,
    };
}

export function startOfflineClient({
    window,
    document,
    offer,
    slotToken,
    qrHandle,
    logger = console,
}) {
    let soundBtn = null;
    let isCancelled = false;

    const cleanup = () => {
        soundBtn?.remove();
        soundBtn = null;
        qrHandle.reset();
    };

    const promise = (async () => {
        const rtcTransport = createDataChannelV2(logger, false);
        const answerData = await rtcTransport.processOffer(offer);
        if (isCancelled) {
            return null;
        }

        const packedSdp = packSDP(answerData.sdp, logger);
        const soundPayload = `${slotToken}|${packedSdp}`;

        qrHandle.set(encodeAnswerQr(answerData, slotToken));
        soundBtn = addButton(window, document, "🔊", "sound-send", async () => {
            logger.log(`Sending SDP answer via sound (slot: ${slotToken})`);
            await sendSound(soundPayload, logger);
        });

        await rtcTransport.ready();
        cleanup();
        logger.log("Offline RTC channel ready!");

        return rtcTransport;
    })();

    return {
        ready: () => promise,
        cancel() {
            isCancelled = true;
            cleanup();
        },
    };
}
