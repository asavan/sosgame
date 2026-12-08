import {GGWaveAudio} from "ggwave-js/web-audio";

// https://github.com/ggerganov/wave-share
// https://github.com/ggerganov/ggwave
// https://github.com/themonnie/ggwave-js



// Переиспользуем один экземпляр GGWaveAudio, чтобы не упереться в лимит AudioContext браузера
let sharedAudio = null;

function addColons(cleanHash) {
    const pairs = [];

    for (let i = 0; i < cleanHash.length; i += 2) {
        pairs.push(cleanHash.slice(i, i + 2));
    }

    return pairs.join(":");
}

function restoreIp(ipCompressed) {
    if (ipCompressed.indexOf("-") >= 0) {
        return ipCompressed + ".local";
    }
    return ipCompressed;
}

export function unpackSDP(packed, type) { // type: 'offer' или 'answer'
    const [ipCompressed, port, ufrag, pwd, fpCompressed] = packed.split("|");
    const setup = type === "offer" ? "actpass" : "active";
    const fp = addColons(fpCompressed);
    const ip = restoreIp(ipCompressed);
    return [
        "v=0",
        "o=- 0 0 IN IP4 127.0.0.1",
        "s=-",
        "t=0 0",
        "a=group:BUNDLE 0",
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
        "c=IN IP4 0.0.0.0",
        `a=ice-ufrag:${ufrag}`,
        `a=ice-pwd:${pwd}`,
        `a=fingerprint:sha-256 ${fp}`,
        `a=setup:${setup}`,
        "a=mid:0",
        "a=sctp-port:5000",
        `a=candidate:1 1 udp 2122260223 ${ip} ${port} typ host generation 0 network-cost 999`,
        ""
    ].join("\r\n");
}

export async function unlockLocalNetworkIP(logger) {
    if (!navigator.mediaDevices) {
        logger.log("No media");
        return;
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({audio: true});
        // Микрофон нам здесь не нужен, сразу выключаем индикатор записи
        stream.getTracks().forEach(track => track.stop());
    } catch (e) {
        logger.log("Доступ к микрофону отклонен, используем mDNS (.local) если доступен:", e);
    }
}

async function getAudioInstance() {
    if (!sharedAudio) {
        const audio = new GGWaveAudio();
        await audio.init();
        sharedAudio = audio;
    }
    return sharedAudio;
}

export async function waitForSound(logger = console) {
    const audio = await getAudioInstance();
    const { promise, resolve } = Promise.withResolvers();

    logger.log("Sound listening started");

    await audio.startListening((data, text) => {
        if (!text) {
            return;
        }
        logger.log("Received via sound: " + text);
        audio.stopListening();
        resolve(text);
    });

    return promise;
}

export function stopSound() {
    sharedAudio?.stopListening?.();
}


export function createSoundChannel(logger = console) {
    let audio = null;

    async function getAudio() {
        if (!audio) {
            audio = new GGWaveAudio();
            await audio.init();
        }
        return audio;
    }

    async function waitForSound() {
        const instance = await getAudio();
        const { promise, resolve } = Promise.withResolvers();

        logger.log("Sound listening started");
        await instance.startListening((data, text) => {
            if (!text) {
                return;
            }
            logger.log("Received via sound: " + text);
            instance.stopListening();
            resolve(text);
        });

        return promise;
    }

    async function sendSound(text) {
        const instance = await getAudio();
        await instance.send(text);
    }

    function stop() {
        audio?.stopListening?.();
    }

    return {
        sendSound,
        stop,
        waitForSound,
    };
}
