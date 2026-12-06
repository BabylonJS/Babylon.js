import { CreateRunnerHostBridge, ParseRunnerBootstrap } from "../bridge";

const Bootstrap = ParseRunnerBootstrap(window.location.hash);

if (Bootstrap && window.parent !== window) {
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

    const onPageHide = (event: PageTransitionEvent) => {
        if (!event.persisted) {
            bridge.dispose();
            window.removeEventListener("pagehide", onPageHide);
        }
    };
    window.addEventListener("pagehide", onPageHide);
    bridge.post({ type: "ready" });
    document.body.dataset.runnerState = "ready";
} else {
    document.body.dataset.runnerState = "invalid-bootstrap";
}
