import { Logger } from "core/Misc/logger";
import { Tools } from "../../Misc/tools.pure";

/**
 * Options to load the associated Twgsl library
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface TwgslOptions {
    /**
     * Defines an existing instance of Twgsl (useful in modules who do not access the global instance).
     */
    twgsl?: any;
    /**
     * Defines the URL of the twgsl JS File.
     */
    jsPath?: string;
    /**
     * Defines the URL of the twgsl WASM File.
     */
    wasmPath?: string;
}

/** @internal */
export class WebGPUTintWASM {
    // Default twgsl options.
    /** @internal */
    public static readonly _TwgslDefaultOptions: TwgslOptions = {
        jsPath: `${Tools._DefaultCdnUrl}/twgsl/twgsl.js`,
        wasmPath: `${Tools._DefaultCdnUrl}/twgsl/twgsl.wasm`,
    };

    public static ShowWGSLShaderCode = false;

    public static DisableUniformityAnalysis = false;

    private static _Twgsl: any = null;
    private static _LoadedTwgslOptions: TwgslOptions | undefined = undefined;

    /** @internal */
    public static _IsTwgslLoaded(): boolean {
        return !!WebGPUTintWASM._Twgsl;
    }

    /** @internal */
    public static _AreTwgslOptionsCompatibleWithLoaded(requested: TwgslOptions): boolean {
        if (!WebGPUTintWASM._Twgsl) {
            return true;
        }
        const resolvedRequested = {
            ...WebGPUTintWASM._TwgslDefaultOptions,
            ...requested,
        };
        if (resolvedRequested.twgsl) {
            return resolvedRequested.twgsl === WebGPUTintWASM._Twgsl;
        }
        const loaded = WebGPUTintWASM._LoadedTwgslOptions;
        if (loaded) {
            if (loaded.twgsl) {
                return false;
            }
            return resolvedRequested.jsPath === loaded.jsPath && resolvedRequested.wasmPath === loaded.wasmPath;
        }
        return false;
    }

    // eslint-disable-next-line @typescript-eslint/naming-convention
    public async initTwgsl(twgslOptions?: TwgslOptions): Promise<void> {
        if (WebGPUTintWASM._Twgsl) {
            return;
        }

        twgslOptions = twgslOptions || {};
        twgslOptions = {
            ...WebGPUTintWASM._TwgslDefaultOptions,
            ...twgslOptions,
        };

        if (twgslOptions.twgsl) {
            WebGPUTintWASM._Twgsl = twgslOptions.twgsl;
            WebGPUTintWASM._LoadedTwgslOptions = { ...twgslOptions };
            return;
        }

        if (twgslOptions.jsPath && twgslOptions.wasmPath) {
            await Tools.LoadBabylonScriptAsync(twgslOptions.jsPath);
        }

        if ((self as any).twgsl) {
            const loadedTwgsl = await (self as any).twgsl(Tools.GetBabylonScriptURL(twgslOptions.wasmPath!));
            if (!WebGPUTintWASM._Twgsl) {
                WebGPUTintWASM._Twgsl = loadedTwgsl;
                WebGPUTintWASM._LoadedTwgslOptions = { ...twgslOptions };
            }
            return;
        }

        throw new Error("twgsl is not available.");
    }

    public convertSpirV2WGSL(code: Uint32Array, disableUniformityAnalysis = false): string {
        const ccode = WebGPUTintWASM._Twgsl.convertSpirV2WGSL(code, WebGPUTintWASM.DisableUniformityAnalysis || disableUniformityAnalysis);
        if (WebGPUTintWASM.ShowWGSLShaderCode) {
            Logger.Log(ccode);
            Logger.Log("***********************************************");
        }
        return WebGPUTintWASM.DisableUniformityAnalysis || disableUniformityAnalysis ? "diagnostic(off, derivative_uniformity);\n" + ccode : ccode;
    }
}
