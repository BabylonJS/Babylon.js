/** This file must only contain pure code and pure imports */

import { ThinEngine } from "./thinEngine.pure";

let _Registered = false;
/**
 * Registers the WebGL scissor implementation on ThinEngine.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterThinEngineScissor(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    ThinEngine.prototype.enableScissor = function (x: number, y: number, width: number, height: number): void {
        const gl = this._gl;

        if (this._lazyClearPending) {
            // the recorded clear is issued with the scissor state it was recorded with
            this._flushLazyClear();
        }

        // Change state
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, width, height);
        const rect = (this._scissorRect ??= { x: 0, y: 0, width: 0, height: 0 });
        rect.x = x;
        rect.y = y;
        rect.width = width;
        rect.height = height;
        this._scissorRectEnabled = true;
    };

    ThinEngine.prototype.disableScissor = function (): void {
        const gl = this._gl;

        if (this._lazyClearPending) {
            this._flushLazyClear();
        }

        gl.disable(gl.SCISSOR_TEST);
        this._scissorRectEnabled = false;
    };
}
