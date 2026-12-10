import { Observable } from "core/Misc/observable";
import { type Vector2 } from "core/Maths/math.vector";

import { Control } from "../control.pure";
import { ValueAndUnit } from "../../valueAndUnit";
import { type PointerInfoBase } from "core/Events/pointerEvents";
import { serialize } from "core/Misc/decorators";
import { Logger } from "core/Misc/logger";
import { type Nullable } from "core/types";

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
    // Step grid as integers over a power of ten, cached until minimum, maximum or step change.
    // null when the grid has no exact decimal form; undefined when not computed yet.
    private _snapGrid: Nullable<{ minimum: number; maximum: number; step: number; scale: number }> | undefined = undefined;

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
        this._snapGrid = undefined;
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
        this._snapGrid = undefined;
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
        this._snapGrid = undefined;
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

        let value: number;
        if (this._isVertical) {
            value = this._minimum + (1 - (y - this._currentMeasure.top) / this._currentMeasure.height) * (this._maximum - this._minimum);
        } else {
            value = this._minimum + ((x - this._currentMeasure.left) / this._currentMeasure.width) * (this._maximum - this._minimum);
        }
        this.value = this._step ? this._snapToStep(value) : value;
    }

    /**
     * Snaps a value to the nearest point of the step grid that starts at minimum (minimum, minimum + step, ...),
     * with maximum as the last point even when the range is not a multiple of step. A value exactly halfway
     * between two points goes to the upper one, like Math.round.
     * @param value defines the value to snap
     * @returns the snapped value
     */
    private _snapToStep(value: number): number {
        const minimum = this._minimum;
        const maximum = this._maximum;
        if (value >= maximum) {
            return maximum;
        }
        if (value <= minimum) {
            return minimum;
        }
        const step = Math.abs(this._step);
        if (this._snapGrid === undefined) {
            this._snapGrid = BaseSlider._DecimalGrid(minimum, maximum, step);
        }
        const grid = this._snapGrid;

        // Grid point at or below the value. Float error can put this one point too low or too high
        // next to a grid point, but the midpoint test below still picks the nearest point then.
        let index = Math.floor((value - minimum) / step);
        if (grid) {
            // Exact integer arithmetic: the midpoint and the result are the doubles nearest to the decimal values
            const lastIndex = Math.floor((grid.maximum - grid.minimum) / grid.step);
            index = Math.min(Math.max(index, 0), lastIndex);
            const lower = grid.minimum + index * grid.step;
            const upper = index < lastIndex ? lower + grid.step : grid.maximum;
            return value >= (lower + upper) / (2 * grid.scale) ? upper / grid.scale : lower / grid.scale;
        }

        const lastIndex = Math.floor((maximum - minimum) / step);
        index = Math.min(Math.max(index, 0), lastIndex);
        const lower = minimum + index * step;
        const upper = index < lastIndex ? minimum + (index + 1) * step : maximum;
        return value >= lower + (upper - lower) / 2 ? upper : lower;
    }

    /**
     * Writes minimum, maximum and step as safe integers over a common power of ten (0.1, 1.1, 0.1 -> 1, 11, 1 over 10).
     * @returns the scaled grid, or null when a value needs more than 20 decimal places or does not fit in a safe integer
     */
    private static _DecimalGrid(minimum: number, maximum: number, step: number): Nullable<{ minimum: number; maximum: number; step: number; scale: number }> {
        if (!(step > 0)) {
            return null;
        }
        const decimals = Math.max(BaseSlider._CountDecimals(minimum), BaseSlider._CountDecimals(maximum), BaseSlider._CountDecimals(step));
        if (decimals > 20) {
            return null;
        }
        const scale = Math.pow(10, decimals);
        const grid = { minimum: Math.round(minimum * scale), maximum: Math.round(maximum * scale), step: Math.round(step * scale), scale };
        const bound = 2 * (Math.abs(grid.minimum) + Math.abs(grid.maximum) + grid.step);
        if (!Number.isSafeInteger(bound) || grid.step === 0) {
            return null;
        }
        return grid;
    }

    /**
     * Returns the number of decimal places needed to represent value exactly,
     * or Infinity when it needs more than 20 (e.g. 1e-21).
     * @param value defines the value to inspect
     * @returns the number of decimal places
     */
    private static _CountDecimals(value: number): number {
        if (!isFinite(value) || value === 0) {
            return 0;
        }
        let decimals = 0;
        let scale = 1;
        while (Math.round(value * scale) / scale !== value) {
            scale *= 10;
            decimals++;
            if (decimals > 20) {
                return Infinity;
            }
        }
        return decimals;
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

    public override _onPointerUp(target: Control, coordinates: Vector2, pointerId: number, buttonIndex: number, notifyClick: boolean): void {
        this._pointerIsDown = false;

        delete this._host._capturingControl[pointerId];
        super._onPointerUp(target, coordinates, pointerId, buttonIndex, notifyClick);
    }

    public override _onCanvasBlur(): void {
        this._forcePointerUp();
        super._onCanvasBlur();
    }
}
