import { describe, it, expect, afterEach, vi } from "vitest";
import { DracoDecoder } from "core/Meshes/Compression/dracoDecoder";

/**
 * A worker that fails at startup (its script blocked, or the codec module failed to load): it raises one error event, and never
 * replies to a message.
 */
class FailingCodecWorker extends EventTarget {
    public static Created: FailingCodecWorker[] = [];
    public readonly startupError = new Event("error");
    public terminated = false;

    constructor() {
        super();
        FailingCodecWorker.Created.push(this);
        setTimeout(() => this.dispatchEvent(this.startupError));
    }

    public postMessage(): void {}

    public terminate(): void {
        this.terminated = true;
    }
}

describe("DracoDecoder with workers", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("rejects each decoding with the startup error of its worker, and terminates the workers that failed", async () => {
        FailingCodecWorker.Created = [];
        vi.stubGlobal("Worker", FailingCodecWorker);
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:draco");

        // one worker: the second decoding waits in the queue for the first
        const decoder = new DracoDecoder({ numWorkers: 1, fallbackUrl: "https://example.com/missing-draco-decoder.js" });
        const settle = async (promise: Promise<unknown>) =>
            await Promise.race([
                promise.then(
                    () => "resolved",
                    (reason) => reason
                ),
                new Promise((resolve) => setTimeout(() => resolve("never settled"), 1000)),
            ]);
        const results = await Promise.all([settle(decoder.decodeMeshToMeshDataAsync(new Int8Array(4))), settle(decoder.decodeMeshToMeshDataAsync(new Int8Array(4)))]);

        const workers = FailingCodecWorker.Created;
        expect(workers.length).toBe(2);
        expect(results).toEqual(workers.map((worker) => worker.startupError));
        expect(workers.every((worker) => worker.terminated)).toBe(true);
        decoder.dispose();
    });

    it("rejects the decoding when the worker cannot be created, and runs the next one", async () => {
        const error = new Error("SecurityError");
        vi.stubGlobal(
            "Worker",
            class {
                constructor() {
                    throw error;
                }
            }
        );
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:draco");

        const decoder = new DracoDecoder({ numWorkers: 1, fallbackUrl: "https://example.com/draco-decoder.js" });
        for (let i = 0; i < 2; i++) {
            const result = await Promise.race([
                decoder.decodeMeshToMeshDataAsync(new Int8Array(4)).then(
                    () => "resolved",
                    (reason) => reason
                ),
                new Promise((resolve) => setTimeout(() => resolve("never settled"), 1000)),
            ]);
            expect(result).toBe(error);
        }
        decoder.dispose();
    });
});
