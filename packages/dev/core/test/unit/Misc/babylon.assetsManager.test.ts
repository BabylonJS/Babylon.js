import { AssetsManager, AssetTaskState, type TextFileAssetTask } from "core/Misc/assetsManager";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Texture } from "core/Materials/Textures/texture";

describe("Assets Manager", () => {
    it("should fulfill texture asset task with a texture when using NullEngine", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const assetsManager = new AssetsManager(scene);
        const textureTask = assetsManager.addTextureTask("texture task", "texture.jpg");
        const textureLoadingPromise = new Promise((resolve) => {
            textureTask.onSuccess = (task) => {
                resolve(task.texture);
            };
        });

        await assetsManager.loadAsync();

        await expect(textureLoadingPromise).resolves.toBeInstanceOf(Texture);
    });

    describe("loading again with a failed task in the list", () => {
        let engine: NullEngine;
        let assetsManager: AssetsManager;
        let failed: TextFileAssetTask;
        const failingRun = vi.fn((_scene: Scene, _onSuccess: () => void, onError: (message?: string) => void) => onError("failed"));

        beforeEach(() => {
            engine = new NullEngine();
            assetsManager = new AssetsManager(new Scene(engine));
            assetsManager.useDefaultLoadingScreen = false;
            assetsManager.autoHideLoadingUI = false;
            assetsManager.onTaskError = () => {};
            failingRun.mockClear();
            failed = assetsManager.addTextFileTask("failed", "failed.txt");
            failed.runTask = failingRun;
            assetsManager.load();
        });

        afterEach(() => {
            engine.dispose();
        });

        it("finishes after running the tasks added since the failure", () => {
            const added = assetsManager.addTextFileTask("added", "added.txt");
            added.runTask = (_scene, onSuccess) => onSuccess();
            assetsManager.onFinish = vi.fn();
            assetsManager.onProgress = vi.fn();

            assetsManager.load();

            expect(added.taskState).toBe(AssetTaskState.DONE);
            expect(failingRun).toHaveBeenCalledTimes(1);
            expect(assetsManager.onProgress).toHaveBeenCalledWith(0, 1, added);
            expect(assetsManager.onFinish).toHaveBeenCalledTimes(1);
        });

        it("finishes when only failed tasks are left, and can retry them after reset()", async () => {
            await expect(assetsManager.loadAsync()).rejects.toEqual([failed]);

            failed.runTask = (_scene, onSuccess) => onSuccess();
            failed.reset();

            await assetsManager.loadAsync();
            expect(failed.taskState).toBe(AssetTaskState.DONE);
        });
    });
});
