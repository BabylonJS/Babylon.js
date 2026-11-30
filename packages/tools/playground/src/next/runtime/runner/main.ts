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

    const runnerUrl = import.meta.env.VITE_PLAYGROUND_RUNNER_URL;
    if (window.origin !== "null" && (!runnerUrl || !URL.canParse(runnerUrl) || new URL(runnerUrl).origin !== window.origin || Bootstrap.hostOrigin === window.origin)) {
        bridge.post({ type: "error", error: { phase: "load", message: "The Playground runner is not on its configured separate origin." } });
        bridge.dispose();
        document.body.dataset.runnerState = "failed";
    } else {
        const onPageHide = (event: PageTransitionEvent) => {
            if (!event.persisted) {
                bridge.dispose();
                window.removeEventListener("pagehide", onPageHide);
            }
        };
        window.addEventListener("pagehide", onPageHide);
        bridge.post({ type: "ready" });
        document.body.dataset.runnerState = "ready";
    }
} else {
    document.body.dataset.runnerState = "invalid-bootstrap";
}
