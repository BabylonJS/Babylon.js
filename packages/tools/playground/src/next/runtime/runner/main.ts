import { CreateRunnerHostBridge, ParseRunnerBootstrap } from "../bridge";

const Bootstrap = ParseRunnerBootstrap(window.location.hash);

if (Bootstrap) {
    const bridge = CreateRunnerHostBridge({
        ...Bootstrap,
        eventWindow: window,
        hostWindow: window.parent,
        onMessage: (message) => {
            if (message.type === "stop") {
                bridge.post({ type: "disposed" });
            }
        },
    });

    window.addEventListener("pagehide", () => bridge.dispose(), { once: true });
    bridge.post({ type: "ready" });
    document.body.dataset.runnerState = "ready";
} else {
    document.body.dataset.runnerState = "invalid-bootstrap";
}
