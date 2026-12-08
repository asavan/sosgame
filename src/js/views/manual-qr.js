import {makeQrStr} from "netutils";

export function qrHandler(window, document) {
    const image = {
        source: "./images/sos64.png",
        width: "15%",
        height: "15%",
        x: "center",
        y: "center"
    };
    return qrHandlerImage(window, document, image);
}

export function qrHandlerImage(window, document, image) {
    const inEl = document.querySelector(".qr-input");
    if (!inEl) {
        console.log("invalid input");
        return;
    }
    inEl.classList.remove("hidden");
    let code = null;
    const showQr = () => {
        const inputVal = inEl.value;
        if (code) {
            code.remove();
        }
        code = makeQrStr(inputVal, null, document, {}, image);
    };
    inEl.oninput = showQr;

    const set = (value) => {
        if (!inEl) {
            console.log("invalid input");
            return;
        }
        inEl.value = value;
        showQr();
    };
    const reset = () => {
        if (!inEl) {
            console.log("invalid input");
            return;
        }
        inEl.classList.add("hidden");
        inEl.value = "";
        if (code) {
            code.remove();
        }
    };
    return {set, reset};
}
