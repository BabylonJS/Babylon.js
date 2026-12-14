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
        const webgpuOptions = options as WebGPUEngineOptions | undefined;
        if (webgpuOptions?.featureLevel && typeof navigator !== "undefined" && navigator.gpu) {
            // IsSupportedAsync requests a core adapter, which resolves to null on
            // compatibility-mode-only devices (e.g. OpenGL ES 3.1 Android devices
            // without Vulkan). A caller who explicitly opted into another feature
            // level may still get an adapter. Probe for that adapter first, without
            // constructing an engine: an ordinary adapter miss must not register and
            // dispose a temporary WebGPU engine (which would fire the engines-disposed
            // notification and could clear global state) or mutate the caller's
            // options with WebGPU defaults before the WebGL fallback reads them.
            // This is opt-in only: without featureLevel the fallback below is unchanged.
            const adapterOptions: GPURequestAdapterOptions = { featureLevel: webgpuOptions.featureLevel };
            if (webgpuOptions.powerPreference !== undefined) {
                adapterOptions.powerPreference = webgpuOptions.powerPreference;
            }
            if (webgpuOptions.forceFallbackAdapter !== undefined) {
                adapterOptions.forceFallbackAdapter = webgpuOptions.forceFallbackAdapter;
            }
            if (webgpuOptions.xrCompatible !== undefined) {
                adapterOptions.xrCompatible = webgpuOptions.xrCompatible;
            }
            let adapter: GPUAdapter | null = null;
            try {
                adapter = await navigator.gpu.requestAdapter(adapterOptions);
            } catch {
                adapter = null;
            }
            if (adapter) {
                // The requested adapter exists, so WebGPU has claimed this path:
                // initialization errors from here (e.g. canvas configuration) must
                // propagate to the caller, as on the core path above, instead of
                // being retried as WebGL on a canvas WebGPU may already own. The
                // probed adapter is passed through so initial setup requests the
                // device from it instead of requesting (and possibly missing) a
                // second adapter.
                return await WebGPUEngine._CreateAsync(canvas, webgpuOptions, adapter);
            }
            // No adapter at the requested feature level either: fall back below.
        }
        if (Engine.IsSupported) {
            return new Engine(canvas, undefined, options as EngineOptions);
        }
        return new NullEngine(options as NullEngineOptions);
    }
}
