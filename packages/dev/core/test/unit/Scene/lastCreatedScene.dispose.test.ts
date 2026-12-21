import { describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { EngineStore } from "core/Engines/engineStore";
import { Scene } from "core/scene";

describe("EngineStore.LastCreatedScene", () => {
    it("falls back to the last scene of the most recent engine when the last created scene is disposed", () => {
        const first = new NullEngine();
        const second = new NullEngine();
        try {
            new Scene(second);
            const lastOfSecond = new Scene(second);
            const disposed = new Scene(first);

            disposed.dispose();

            expect(EngineStore.LastCreatedScene).toBe(lastOfSecond);
        } finally {
            first.dispose();
            second.dispose();
        }
    });
});
