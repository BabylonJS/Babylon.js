import { Observable } from "core/Misc/observable";
import { type Vector2 } from "core/Maths/math.vector";

import { Control } from "../control.pure";
import { ValueAndUnit } from "../../valueAndUnit";
import { type PointerInfoBase } from "core/Events/pointerEvents";
import { serialize } from "core/Misc/decorators";
import { Logger } from "core/Misc/logger";
import { type Nullable } from "core/types";

// Reads the bits of a double through a big-endian DataView so the result does not depend on platform byte order
const DoubleView = new DataView(new ArrayBuffer(8));

/**
 * An exact binary rational: an integer stored in little-endian base-2^16 limbs, times 2^exponent.
 * After normalization every limb is in [0, 65536), except a top limb of -1 that marks a negative value.
 */
interface IExactNumber {
    limbs: number[];
    exponent: number;
}

// The exact value of a finite double: its integer mantissa (below 2^53) in four limbs, times its power of two
function ExactFromDouble(x: number): IExactNumber {
    DoubleView.setFloat64(0, x);
    const hi = DoubleView.getUint32(0);
    const lo = DoubleView.getUint32(4);
    const biasedExponent = (hi >>> 20) & 0x7ff;
    const sign = hi >>> 31 ? -1 : 1;
    const limbs = [lo & 0xffff, lo >>> 16, hi & 0xffff, ((hi >>> 16) & 0xf) + (biasedExponent ? 16 : 0)];
    return ExactNormalize({ limbs: limbs.map((limb) => sign * limb), exponent: (biasedExponent || 1) - 1075 });
}

// The exact value of a safe integer
function ExactFromInteger(n: number): IExactNumber {
    const sign = n < 0 ? -1 : 1;
    let magnitude = Math.abs(n);
    const limbs: number[] = [];
    while (magnitude > 0) {
        const high = Math.floor(magnitude / 65536);
        limbs.push(sign * (magnitude - high * 65536));
        magnitude = high;
    }
    return ExactNormalize({ limbs, exponent: 0 });
}

// Propagates carries so that limbs are in [0, 65536) with an optional top limb of -1. Every intermediate is an exact double.
function ExactNormalize(x: IExactNumber): IExactNumber {
    const limbs = x.limbs;
    let carry = 0;
    for (let i = 0; i < limbs.length; i++) {
        const value = limbs[i] + carry;
        carry = Math.floor(value / 65536);
        limbs[i] = value - carry * 65536;
    }
    while (carry !== 0 && carry !== -1) {
        const high = Math.floor(carry / 65536);
        limbs.push(carry - high * 65536);
        carry = high;
    }
    if (carry === -1) {
        limbs.push(-1);
    }
    return x;
}

function ExactSign(x: IExactNumber): number {
    const limbs = x.limbs;
    if (limbs.length && limbs[limbs.length - 1] < 0) {
        return -1;
    }
    for (const limb of limbs) {
        if (limb !== 0) {
            return 1;
        }
    }
    return 0;
}

// a + sign * b, exactly
function ExactAdd(a: IExactNumber, b: IExactNumber, sign: number): IExactNumber {
    const exponent = Math.min(a.exponent, b.exponent);
    const limbs: number[] = [];
    for (const [x, xSign] of [
        [a, 1],
        [b, sign],
    ] as [IExactNumber, number][]) {
        // Shift x to the common exponent: whole limbs, then a power of two below 2^16 split over two limbs
        const shift = x.exponent - exponent;
        const offset = shift >> 4;
        const scale = Math.pow(2, shift & 15);
        while (limbs.length < offset + x.limbs.length + 1) {
            limbs.push(0);
        }
        for (let i = 0; i < x.limbs.length; i++) {
            const value = xSign * x.limbs[i] * scale;
            const high = Math.floor(value / 65536);
            limbs[offset + i] += value - high * 65536;
            limbs[offset + i + 1] += high;
        }
    }
    return ExactNormalize({ limbs, exponent });
}

// a * b, exactly. Limb products stay below 2^32, so column sums are exact doubles.
function ExactMultiply(a: IExactNumber, b: IExactNumber): IExactNumber {
    const limbs = new Array<number>(a.limbs.length + b.limbs.length).fill(0);
    for (let i = 0; i < a.limbs.length; i++) {
        for (let j = 0; j < b.limbs.length; j++) {
            limbs[i + j] += a.limbs[i] * b.limbs[j];
        }
    }
    return ExactNormalize({ limbs, exponent: a.exponent + b.exponent });
}

// The double nearest to x (ties to even), with a single rounding even when the result is subnormal
function ExactToDouble(x: IExactNumber): number {
    const sign = ExactSign(x);
    if (sign === 0) {
        return 0;
    }
    const magnitude = sign < 0 ? ExactNormalize({ limbs: x.limbs.map((limb) => -limb), exponent: x.exponent }) : x;
    const bits: number[] = [];
    for (const limb of magnitude.limbs) {
        for (let b = 0; b < 16; b++) {
            bits.push((limb >>> b) & 1);
        }
    }
    const top = bits.lastIndexOf(1);
    // Bit index of the last mantissa bit kept: 53 significant bits, but no lower than 2^-1074
    const unit = Math.max(Math.max(x.exponent + top - 52, -1074) - x.exponent, 0);
    let mantissa = 0;
    for (let i = top; i >= unit; i--) {
        mantissa = mantissa * 2 + bits[i];
    }
    if (unit > 0 && bits[unit - 1] === 1 && (mantissa % 2 === 1 || bits.slice(0, unit - 1).indexOf(1) !== -1)) {
        mantissa++;
    }
    // Scale by 2^(exponent + unit) in pieces so that no intermediate overflows or becomes subnormal
    let exponent = x.exponent + unit;
    let result = sign * mantissa;
    while (exponent > 1000) {
        result *= Math.pow(2, 1000);
        exponent -= 1000;
    }
    while (exponent < -1000) {
        result *= Math.pow(2, -1000);
        exponent += 1000;
    }
    return result * Math.pow(2, exponent);
}

/**
 * Class used to create slider controls
 */
export class BaseSlider extends Control {
    protected _thumbWidth = new ValueAndUnit(20, ValueAndUnit.UNITMODE_PIXEL, false);
    private _minimum = 0;
    private _maximum = 100;
    private _value = 50;
    private _isVertical = false;
    protected _barOffset = new ValueAndUnit(5, ValueAndUnit.UNITMODE_PIXEL, false);
    private _isThumbClamped = false;
    protected _displayThumb = true;
    private _step = 0;
    // Powers of ten that make the step grid exact integers (0 when there is none), cached until minimum, maximum or step change
    private _snapScales: { range: number; value: number; lastIndex: number; lastValue: number } | undefined = undefined;

    private _lastPointerDownId = -1;

    // Shared rendering info
    protected _effectiveBarOffset = 0;
    protected _renderLeft: number;
    protected _renderTop: number;
    protected _renderWidth: number;
    protected _renderHeight: number;
    protected _backgroundBoxLength: number;
    protected _backgroundBoxThickness: number;
    protected _effectiveThumbThickness: number;

    /** Observable raised when the slider value changes */
    public onValueChangedObservable = new Observable<number>();

    /** Gets or sets a boolean indicating if the thumb must be rendered */
    @serialize()
    public get displayThumb(): boolean {
        return this._displayThumb;
    }

    public set displayThumb(value: boolean) {
        if (this._displayThumb === value) {
            return;
        }

        this._displayThumb = value;
        this._markAsDirty();
    }

    /** Gets or sets a step to apply to values (0 by default) */
    @serialize()
    public get step(): number {
        return this._step;
    }

    public set step(value: number) {
        if (this._step === value) {
            return;
        }

        this._step = value;
        this._snapScales = undefined;
        this._markAsDirty();
    }

    /** Gets or sets main bar offset (ie. the margin applied to the value bar) */
    @serialize()
    public get barOffset(): string | number {
        return this._barOffset.toString(this._host);
    }

    /** Gets main bar offset in pixels*/
    public get barOffsetInPixels(): number {
        return this._getValueInPixel(this._barOffset, this._cachedParentMeasure.width);
    }

    public set barOffset(value: string | number) {
        if (this._barOffset.toString(this._host) === value) {
            return;
        }

        if (this._barOffset.fromString(value)) {
            this._markAsDirty();
        }
    }

    /** Gets or sets thumb width */
    @serialize()
    public get thumbWidth(): string | number {
        return this._thumbWidth.toString(this._host);
    }

    /** Gets thumb width in pixels */
    public get thumbWidthInPixels(): number {
        return this._getValueInPixel(this._thumbWidth, this._cachedParentMeasure.width);
    }

    public set thumbWidth(value: string | number) {
        if (this._thumbWidth.toString(this._host) === value) {
            return;
        }

        if (this._thumbWidth.fromString(value)) {
            this._markAsDirty();
        }
    }

    /** Gets or sets minimum value */
    @serialize()
    public get minimum(): number {
        return this._minimum;
    }

    public set minimum(value: number) {
        if (this._minimum === value) {
            return;
        }

        this._minimum = value;
        this._snapScales = undefined;
        this._markAsDirty();

        this.value = Math.max(Math.min(this.value, this._maximum), this._minimum);
    }

    /** Gets or sets maximum value */
    @serialize()
    public get maximum(): number {
        return this._maximum;
    }

    public set maximum(value: number) {
        if (this._maximum === value) {
            return;
        }

        this._maximum = value;
        this._snapScales = undefined;
        this._markAsDirty();

        this.value = Math.max(Math.min(this.value, this._maximum), this._minimum);
    }

    /** Gets or sets current value */
    @serialize()
    public get value(): number {
        return this._value;
    }

    public set value(value: number) {
        value = Math.max(Math.min(value, this._maximum), this._minimum);

        if (this._value === value) {
            return;
        }

        this._value = value;
        this._markAsDirty();
        this.onValueChangedObservable.notifyObservers(this._value, undefined, this, this);
    }

    /**Gets or sets a boolean indicating if the slider should be vertical or horizontal */
    @serialize()
    public get isVertical(): boolean {
        return this._isVertical;
    }

    public set isVertical(value: boolean) {
        if (this._isVertical === value) {
            return;
        }

        this._isVertical = value;
        this._markAsDirty();
    }

    /** Gets or sets a value indicating if the thumb can go over main bar extends */
    @serialize()
    public get isThumbClamped(): boolean {
        return this._isThumbClamped;
    }

    public set isThumbClamped(value: boolean) {
        if (this._isThumbClamped === value) {
            return;
        }

        this._isThumbClamped = value;
        this._markAsDirty();
    }

    /**
     * Creates a new BaseSlider
     * @param name defines the control name
     */
    constructor(public override name?: string) {
        super(name);

        this.isPointerBlocker = true;
    }

    protected override _getTypeName(): string {
        return "BaseSlider";
    }

    protected _getThumbPosition() {
        if (this.isVertical) {
            return ((this.maximum - this.value) / (this.maximum - this.minimum)) * this._backgroundBoxLength;
        }

        return ((this.value - this.minimum) / (this.maximum - this.minimum)) * this._backgroundBoxLength;
    }

    protected _getThumbThickness(type: string): number {
        let thumbThickness = 0;
        switch (type) {
            case "circle":
                if (!this._thumbWidth.isPercentage) {
                    thumbThickness = Math.max(this._getValueInPixel(this._thumbWidth, 1), this._backgroundBoxThickness);
                } else {
                    thumbThickness = this._backgroundBoxThickness * this._getValueInPixel(this._thumbWidth, 1);
                }
                break;
            case "rectangle":
                if (!this._thumbWidth.isPercentage) {
                    thumbThickness = Math.min(this._getValueInPixel(this._thumbWidth, 1), this._backgroundBoxThickness);
                } else {
                    thumbThickness = this._backgroundBoxThickness * this._getValueInPixel(this._thumbWidth, 1);
                }
        }
        return thumbThickness;
    }

    protected _prepareRenderingData(type: string) {
        // Main bar
        this._effectiveBarOffset = 0;
        this._renderLeft = this._currentMeasure.left;
        this._renderTop = this._currentMeasure.top;
        this._renderWidth = this._currentMeasure.width;
        this._renderHeight = this._currentMeasure.height;

        this._backgroundBoxLength = Math.max(this._currentMeasure.width, this._currentMeasure.height);
        this._backgroundBoxThickness = Math.min(this._currentMeasure.width, this._currentMeasure.height);
        this._effectiveThumbThickness = this._getThumbThickness(type);

        if (this.displayThumb) {
            this._backgroundBoxLength -= this._effectiveThumbThickness;
        }
        //throw error when height is less than width for vertical slider
        if (this.isVertical && this._currentMeasure.height < this._currentMeasure.width) {
            Logger.Error("Height should be greater than width");
            return;
        }
        if (!this._barOffset.isPercentage) {
            this._effectiveBarOffset = Math.min(this._getValueInPixel(this._barOffset, 1), this._backgroundBoxThickness);
        } else {
            this._effectiveBarOffset = this._backgroundBoxThickness * this._getValueInPixel(this._barOffset, 1);
        }

        this._backgroundBoxThickness -= this._effectiveBarOffset * 2;

        if (this.isVertical) {
            this._renderLeft += this._effectiveBarOffset;
            if (!this.isThumbClamped && this.displayThumb) {
                this._renderTop += this._effectiveThumbThickness / 2;
            }

            this._renderHeight = this._backgroundBoxLength;
            this._renderWidth = this._backgroundBoxThickness;
        } else {
            this._renderTop += this._effectiveBarOffset;
            if (!this.isThumbClamped && this.displayThumb) {
                this._renderLeft += this._effectiveThumbThickness / 2;
            }
            this._renderHeight = this._backgroundBoxThickness;
            this._renderWidth = this._backgroundBoxLength;
        }
    }

    // Events
    private _pointerIsDown = false;

    /**
     * @internal
     */
    protected _updateValueFromPointer(x: number, y: number): void {
        this._invertTransformMatrix.transformCoordinates(x, y, this._transformedPosition);
        x = this._transformedPosition.x;
        y = this._transformedPosition.y;

        // Distance of the pointer from the minimum end of the track, and the track length
        let position: number;
        let length: number;
        if (this._isVertical) {
            position = this._currentMeasure.top + this._currentMeasure.height - y;
            length = this._currentMeasure.height;
        } else {
            position = x - this._currentMeasure.left;
            length = this._currentMeasure.width;
        }

        // The two ends of the track select minimum and maximum exactly
        if (position <= 0) {
            this.value = this._minimum;
            return;
        }
        if (position >= length) {
            this.value = this._maximum;
            return;
        }

        if (!this._step) {
            this.value = this._minimum + (position / length) * (this._maximum - this._minimum);
            return;
        }
        this.value = this._snapToStep(position, length);
    }

    /**
     * Snaps a track position to the nearest point of the step grid that starts at minimum (minimum, minimum + step, ...).
     * A position exactly halfway between two points goes to the upper one for a positive step and to the lower one
     * for a negative step, like Math.round(value / step) * step. Points beyond maximum are clamped to it.
     * @param position defines the distance of the pointer from the minimum end of the track
     * @param length defines the length of the track
     * @returns the snapped value
     */
    private _snapToStep(position: number, length: number): number {
        if (this._snapScales === undefined) {
            this._snapScales = {
                range: BaseSlider._DecimalScale(this._minimum, this._maximum, this._step),
                value: BaseSlider._DecimalScale(this._minimum, this._step),
                lastIndex: NaN,
                lastValue: NaN,
            };
        }
        const scales = this._snapScales;
        const minimum = this._minimum;
        const step = Math.abs(this._step);

        // The grid is counted in units of stepSize over range: exact scaled decimal integers when they exist,
        // otherwise the doubles themselves
        let range: number;
        let stepSize: number;
        // Track position matching range; doubled when range is halved below
        let trackPosition = position;
        if (scales.range) {
            range = Math.round(this._maximum * scales.range) - Math.round(minimum * scales.range);
            stepSize = Math.round(step * scales.range);
        } else {
            range = this._maximum - minimum;
            stepSize = step;
            if (!isFinite(range)) {
                // Finite bounds whose difference overflows are both far above the subnormal range (at least
                // 2^970 in magnitude), so halving them is exact and their half-difference is finite. Doubling
                // the position keeps the step count unchanged.
                range = this._maximum * 0.5 - minimum * 0.5;
                trackPosition = position * 2;
            }
        }

        // Position in steps from minimum. The track-space quotient rounds once per product, but products that
        // overflow or become subnormal have lost bits, so those fall back to dividing first.
        const numerator = trackPosition * range;
        const denominator = length * stepSize;
        const productsAreNormal = isFinite(numerator) && isFinite(denominator) && numerator >= BaseSlider._MinNormal && denominator >= BaseSlider._MinNormal;
        // Fallback: when products are not normal we divide differently to stay finite.
        // If range/stepSize is finite, (position/length)*(range/stepSize) is accurate (the large-exponent path).
        // If range/stepSize overflows, the step is far below the finite range, so length*stepSize is normal and
        // (position*range)/(length*stepSize) stays finite even when position*range is subnormal.
        const rangePerStep = range / stepSize;
        const steps = productsAreNormal ? numerator / denominator : isFinite(rangePerStep) ? (trackPosition / length) * rangePerStep : numerator / denominator;
        const tiesDown = this._step < 0;
        let index = tiesDown ? -Math.round(-steps) : Math.round(steps);

        // The estimate is within a few ulps of the exact quotient when its products are normal. Close to a
        // half-step boundary, or when that bound does not hold, decide the rounding from the exact values.
        const distanceToHalf = Math.abs(Math.abs(steps - Math.floor(steps)) - 0.5);
        if (steps < BaseSlider._MaxExactIndex && (!productsAreNormal || distanceToHalf <= steps * BaseSlider._EstimateTolerance)) {
            const exactRange = scales.range ? ExactFromInteger(range) : ExactAdd(ExactFromDouble(this._maximum), ExactFromDouble(minimum), -1);
            const twicePositionTimesRange = ExactMultiply(ExactFromDouble(2 * position), exactRange);
            const lengthTimesStep = ExactMultiply(ExactFromDouble(length), ExactFromDouble(stepSize));
            // Sign of (2 * position * range) - (2n + 1) * (length * step), i.e. of steps - (n + 1/2)
            const compareToUpperHalf = (n: number) => {
                const twiceNPlusOne = ExactAdd(ExactMultiply(ExactFromInteger(2), ExactFromInteger(n)), ExactFromInteger(1), 1);
                return ExactSign(ExactAdd(twicePositionTimesRange, ExactMultiply(twiceNPlusOne, lengthTimesStep), -1));
            };
            // Round half up for a positive step and half down for a negative one; the estimate is at most a few steps off
            for (let i = 0; i < 64 && (tiesDown ? compareToUpperHalf(index) > 0 : compareToUpperHalf(index) >= 0); i++) {
                index++;
            }
            for (let i = 0; i < 64 && (tiesDown ? compareToUpperHalf(index - 1) <= 0 : compareToUpperHalf(index - 1) < 0); i++) {
                index--;
            }
        }

        // Dragging within one tick selects the same index again, so reuse its value
        if (index === scales.lastIndex) {
            return scales.lastValue;
        }

        let value: number;
        const scaledValue = scales.value ? Math.round(minimum * scales.value) + index * Math.round(step * scales.value) : NaN;
        if (Number.isSafeInteger(scaledValue)) {
            // The double nearest to the decimal grid point, without floating-point noise
            value = scaledValue / scales.value;
        } else if (Number.isSafeInteger(index)) {
            // The double nearest to minimum + index * step, rounded once; for minimum = 0 this is a
            // single multiplication with no intermediate rounding
            value = minimum === 0 ? index * step : ExactToDouble(ExactAdd(ExactFromDouble(minimum), ExactMultiply(ExactFromInteger(index), ExactFromDouble(step)), 1));
        } else {
            value = minimum + index * step;
        }
        value = Math.min(value, this._maximum);
        scales.lastIndex = index;
        scales.lastValue = value;
        return value;
    }

    // Step counts from 2^53 on are not all representable, so their rounding is left to the estimate
    private static readonly _MaxExactIndex = Math.pow(2, 53);

    // Relative error bound of the step-count estimate (a few roundings of 2^-53 each), with a wide margin
    private static readonly _EstimateTolerance = Math.pow(2, -45);

    // Smallest positive normal double (2^-1022); a smaller product has lost significant bits
    private static readonly _MinNormal = Math.pow(2, -1022);

    /**
     * Returns the smallest power of ten that turns every given value into a safe integer, so that sums and
     * products of the scaled values are exact.
     * @param values defines the values to scale
     * @returns the power of ten, or 0 when the power of ten would exceed 10^22 (no longer an exact double) or a scaled value does not fit in a safe integer
     */
    private static _DecimalScale(...values: number[]): number {
        let scale = 1;
        for (const value of values) {
            if (!isFinite(value)) {
                return 0;
            }
            while (Math.round(value * scale) / scale !== value) {
                scale *= 10;
                // Powers of ten above 10^22 are not exact doubles, so dividing by them would add rounding
                if (scale > 1e22 || Math.abs(value * scale) > Math.pow(2, 53)) {
                    return 0;
                }
            }
        }
        for (const value of values) {
            // Leave headroom for the sums and products of scaled values
            if (Math.abs(Math.round(value * scale)) > Math.pow(2, 40)) {
                return 0;
            }
        }
        return scale;
    }

    public override _onPointerDown(target: Control, coordinates: Vector2, pointerId: number, buttonIndex: number, pi: PointerInfoBase): boolean {
        if (!super._onPointerDown(target, coordinates, pointerId, buttonIndex, pi)) {
            return false;
        }

        if (this.isReadOnly) {
            return true;
        }

        this._pointerIsDown = true;

        this._updateValueFromPointer(coordinates.x, coordinates.y);
        this._host._capturingControl[pointerId] = this;
        this._lastPointerDownId = pointerId;
        return true;
    }

    public override _onPointerMove(target: Control, coordinates: Vector2, pointerId: number, pi: PointerInfoBase): void {
        // Only listen to pointer move events coming from the last pointer to click on the element (To support dual vr controller interaction)
        if (pointerId != this._lastPointerDownId) {
            return;
        }

        if (this._pointerIsDown && !this.isReadOnly) {
            this._updateValueFromPointer(coordinates.x, coordinates.y);
        }
        super._onPointerMove(target, coordinates, pointerId, pi);
    }

    public override _onPointerUp(target: Control, coordinates: Vector2, pointerId: number, buttonIndex: number, notifyClick: boolean, pi?: Nullable<PointerInfoBase>): void {
        this._pointerIsDown = false;

        delete this._host._capturingControl[pointerId];
        super._onPointerUp(target, coordinates, pointerId, buttonIndex, notifyClick, pi);
    }

    public override _onCanvasBlur(): void {
        this._forcePointerUp();
        super._onCanvasBlur();
    }
}
