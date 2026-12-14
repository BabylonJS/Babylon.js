import { type AbstractEngine } from "./abstractEngine";
import { Engine } from "./engine.pure";
import { NullEngine, type NullEngineOptions } from "./nullEngine.pure";
import { WebGPUEngine, type WebGPUEngineOptions } from "./webgpuEngine.pure";
import { type EngineOptions } from "./thinEngine";

/**
 * Helper class to create the best engine depending on the current hardware
 */
export class EngineFactory {
    /**
     * Creates an engine based on the capabilities of the underlying hardware
     * @param canvas Defines the canvas to use to display the result
     * @param options Defines the options passed to the engine to create the context dependencies
     * @returns a promise that resolves with the created engine
     */
    public static async CreateAsync(canvas: HTMLCanvasElement, options?: WebGPUEngineOptions | EngineOptions | NullEngineOptions): Promise<AbstractEngine> {
        const supported = await WebGPUEngine.IsSupportedAsync;
        if (supported) {
            return await WebGPUEngine.CreateAsync(canvas, options as WebGPUEngineOptions);
        }
        if ((options as WebGPUEngineOptions)?.featureLevel) {
            // IsSupportedAsync requests a core adapter, which resolves to null on
            // compatibility-mode-only devices (e.g. OpenGL ES 3.1 Android devices
            // without Vulkan). A caller who explicitly opted into another feature
            // level may still get an adapter, so try before falling back. This is
            // opt-in only: without featureLevel the fallback below is unchanged.
            try {
                return await WebGPUEngine.CreateAsync(canvas, options as WebGPUEngineOptions);
            } catch {
                // No adapter at the requested feature level either: fall back below.
            }
        }
        if (Engine.IsSupported) {
            return new Engine(canvas, undefined, options as EngineOptions);
        }
        return new NullEngine(options as NullEngineOptions);
    }
}
