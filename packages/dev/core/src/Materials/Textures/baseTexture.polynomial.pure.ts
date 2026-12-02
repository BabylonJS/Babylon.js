/** This file must only contain pure code and pure imports */

import { type Nullable } from "../../types";
import { CubeMapToSphericalPolynomialTools } from "../../Misc/HighDynamicRange/cubemapToSphericalPolynomial";
import { type SphericalPolynomial } from "../../Maths/sphericalPolynomial.pure";
import { BaseTexture } from "./baseTexture.pure";

let _Registered = false;
/**
 * Register side effects for baseTexturePolynomial.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterBaseTexturePolynomial(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    BaseTexture.prototype._sphericalPolynomialTargetSize = 0;

    BaseTexture.prototype.forceSphericalPolynomialsRecompute = function (): void {
        if (this._texture) {
            this._texture._sphericalPolynomial = null;
            this._texture._sphericalPolynomialPromise = null;
            this._texture._sphericalPolynomialComputed = false;
        }
    };

    Object.defineProperty(BaseTexture.prototype, "sphericalPolynomial", {
        get: function (this: BaseTexture) {
            const internalTexture = this._texture;
            if (internalTexture) {
                if (internalTexture._sphericalPolynomial || internalTexture._sphericalPolynomialComputed) {
                    return internalTexture._sphericalPolynomial;
                }

                if (internalTexture.isReady && !internalTexture._sphericalPolynomialPromise) {
                    const promise = CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial(this);
                    internalTexture._sphericalPolynomialPromise = promise;
                    if (!promise) {
                        internalTexture._sphericalPolynomialComputed = true;
                    } else {
                        const finish = (polynomial: Nullable<SphericalPolynomial>) => {
                            if (internalTexture._sphericalPolynomialPromise === promise) {
                                internalTexture._sphericalPolynomial = polynomial;
                                internalTexture._sphericalPolynomialComputed = true;
                                if (!polynomial) {
                                    internalTexture._sphericalPolynomialPromise = null;
                                }
                            }
                        };
                        // eslint-disable-next-line github/no-then
                        promise.then(finish, () => finish(null));
                    }
                }
            }

            return null;
        },
        set: function (this: BaseTexture, value: Nullable<SphericalPolynomial>) {
            if (this._texture) {
                this._texture._sphericalPolynomial = value;
            }
        },
        enumerable: true,
        configurable: true,
    });
}
