function rejectOnAbort(signal) {
    return new Promise((_, reject) => {
        if (signal.aborted) {
            return reject(signal.reason);
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

export async function runWithRoleFallback({ mode = "auto", timeout = 2000, tryClient, runServer, logger = console }) {
    if (mode === "server") {
        return runServer();
    }

    const controller = mode === "auto" ? new AbortController() : null;
    const signal = controller?.signal ?? null;
    const timeoutId = controller
        ? setTimeout(() => {
            controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        }, timeout)
        : null;

    try {
        return signal
            ? await Promise.race([tryClient(signal), rejectOnAbort(signal)])
            : await tryClient(null);
    } catch (err) {
        if (mode !== "auto") {
            throw err;
        }
        logger.log(`Auto-connect as client failed (${err.message}), switching to server`);
        return runServer();
    } finally {
        if (timeoutId !== null) {
            clearTimeout(timeoutId);
        }
    }
}
