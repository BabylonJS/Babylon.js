import { describe, it, expect, afterEach, vi } from "vitest";
import { DracoDecoder } from "core/Meshes/Compression/dracoDecoder";

/**
 * A worker whose codec script fails to load: the init message raises an error event (importScripts failure),
 * and every later task raises one too, as the worker has no codec module to run it with.
 */
class FailingCodecWorker extends EventTarget {
    public postMessage(): void {
        setTimeout(() => {
            this.dispatchEvent(new Event("error"));
        });
    }

    public terminate(): void {}
}

describe("DracoDecoder with workers", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("rejects the decoding when the workers fail to load the codec script", async () => {
        vi.stubGlobal("Worker", FailingCodecWorker);
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:draco");

        const decoder = new DracoDecoder({ numWorkers: 1, fallbackUrl: "https://example.com/missing-draco-decoder.js" });
        const result = await Promise.race([
            decoder.decodeMeshToMeshDataAsync(new Int8Array(4)).then(
                () => "resolved",
                () => "rejected"
            ),
            new Promise((resolve) => setTimeout(() => resolve("never settled"), 1000)),
        ]);

        expect(result).toBe("rejected");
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
