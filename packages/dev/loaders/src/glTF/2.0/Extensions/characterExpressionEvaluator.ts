/**
 * Pure math for the KHR_character_expression family of glTF extensions.
 * These functions hold no Babylon.js state so they can be unit tested against the specification examples.
 */

/**
 * Interpolation mode of a glTF animation sampler.
 */
export type CharacterSamplerInterpolation = "STEP" | "LINEAR" | "CUBICSPLINE";

/**
 * Decoded data of one glTF animation sampler.
 */
export interface ICharacterSamplerData {
    /** Decoded input key times. */
    input: ArrayLike<number>;
    /** Decoded output values. */
    output: ArrayLike<number>;
    /** Interpolation mode. */
    interpolation: CharacterSamplerInterpolation;
}

/**
 * Clamps a value to [0, 1].
 * @param value the value to clamp
 * @returns the clamped value
 */
export function Clamp01(value: number): number {
    return Math.min(1, Math.max(0, value));
}

/**
 * Validates decoded sampler input keys as required by KHR_character_expression.
 * @param input decoded input key times
 * @returns an error message, or null when the keys are valid
 */
export function ValidateCharacterSamplerInput(input: ArrayLike<number>): string | null {
    if (input.length < 2) {
        return `sampler has ${input.length} input key(s); at least 2 are required`;
    }
    for (let i = 0; i < input.length; i++) {
        const time = input[i];
        if (!Number.isFinite(time) || time < 0) {
            return `input key ${i} is ${time}; keys must be finite and nonnegative`;
        }
        if (i > 0 && !(time > input[i - 1])) {
            return `input key ${i} (${time}) does not strictly increase`;
        }
    }
    return null;
}

/**
 * Computes the expression duration T: the largest final key time over the samplers of every channel.
 * @param inputs decoded input key times of every sampler referenced by the animation's channels
 * @returns the duration T
 */
export function ComputeCharacterExpressionDuration(inputs: ArrayLike<number>[]): number {
    let duration = 0;
    for (const input of inputs) {
        duration = Math.max(duration, input[input.length - 1]);
    }
    return duration;
}

function _NormalizeQuaternion(q: number[]): number[] {
    const length = Math.hypot(q[0], q[1], q[2], q[3]);
    return length > 0 ? [q[0] / length, q[1] / length, q[2] / length, q[3] / length] : [0, 0, 0, 1];
}

function _Slerp(a: number[], b: number[], alpha: number): number[] {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let sign = 1;
    if (dot < 0) {
        dot = -dot;
        sign = -1;
    }
    let scaleA: number;
    let scaleB: number;
    if (dot > 0.999999) {
        scaleA = 1 - alpha;
        scaleB = alpha;
    } else {
        const angle = Math.acos(dot);
        const sin = Math.sin(angle);
        scaleA = Math.sin((1 - alpha) * angle) / sin;
        scaleB = Math.sin(alpha * angle) / sin;
    }
    scaleB *= sign;
    return _NormalizeQuaternion([scaleA * a[0] + scaleB * b[0], scaleA * a[1] + scaleB * b[1], scaleA * a[2] + scaleB * b[2], scaleA * a[3] + scaleB * b[3]]);
}

/**
 * Samples a glTF animation sampler at time t with endpoint clamping and no wrapping.
 * @param sampler decoded sampler data
 * @param componentCount number of floats in one logical value (for example 3 for translation or N for morph weights)
 * @param t sample time
 * @param isQuaternion whether values are unit quaternions (slerp for LINEAR, normalized in every mode)
 * @returns the sampled value
 */
export function SampleCharacterSampler(sampler: ICharacterSamplerData, componentCount: number, t: number, isQuaternion = false): number[] {
    const { input, output, interpolation } = sampler;
    const keyCount = input.length;
    const isCubic = interpolation === "CUBICSPLINE";
    const stride = isCubic ? componentCount * 3 : componentCount;
    const valueOffset = isCubic ? componentCount : 0;

    const valueAt = (key: number): number[] => {
        const start = key * stride + valueOffset;
        const value: number[] = [];
        for (let c = 0; c < componentCount; c++) {
            value.push(output[start + c]);
        }
        return value;
    };

    const finish = (value: number[]) => (isQuaternion ? _NormalizeQuaternion(value) : value);

    if (t <= input[0]) {
        return finish(valueAt(0));
    }
    if (t >= input[keyCount - 1]) {
        return finish(valueAt(keyCount - 1));
    }

    let key = 0;
    while (key < keyCount - 2 && t >= input[key + 1]) {
        key++;
    }

    if (interpolation === "STEP") {
        return finish(valueAt(key));
    }

    const t0 = input[key];
    const t1 = input[key + 1];
    const delta = t1 - t0;
    const alpha = (t - t0) / delta;

    if (interpolation === "LINEAR") {
        const a = valueAt(key);
        const b = valueAt(key + 1);
        if (isQuaternion) {
            return _Slerp(a, b, alpha);
        }
        return a.map((value, c) => value + (b[c] - value) * alpha);
    }

    // CUBICSPLINE: each key stores in-tangent, value, out-tangent.
    const alpha2 = alpha * alpha;
    const alpha3 = alpha2 * alpha;
    const h00 = 2 * alpha3 - 3 * alpha2 + 1;
    const h10 = alpha3 - 2 * alpha2 + alpha;
    const h01 = -2 * alpha3 + 3 * alpha2;
    const h11 = alpha3 - alpha2;
    const result: number[] = [];
    for (let c = 0; c < componentCount; c++) {
        const p0 = output[key * stride + componentCount + c];
        const m0 = output[key * stride + componentCount * 2 + c] * delta;
        const p1 = output[(key + 1) * stride + componentCount + c];
        const m1 = output[(key + 1) * stride + c] * delta;
        result.push(h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1);
    }
    return finish(result);
}

/**
 * One entry of a KHR_character_expression_mapping input key.
 */
export interface ICharacterExpressionMappingEntry {
    /** Index of the native expression driven by this entry. */
    source: number;
    /** Contribution coefficient in [0, 1]. */
    weight: number;
    /** Optional name of the entry. */
    name?: string;
}

/**
 * Computes the native drivers produced by one KHR_character_expression_mapping mapping set.
 * @param mappingSet the selected mapping set, keyed by input key
 * @param inputs input values keyed by input key; each value must be finite
 * @param expressionCount number of native expressions
 * @returns the mapped native drivers
 */
export function ComputeCharacterExpressionMapping(
    mappingSet: { [inputKey: string]: ICharacterExpressionMappingEntry[] },
    inputs: { [inputKey: string]: number },
    expressionCount: number
): number[] {
    const sums = new Array<number>(expressionCount).fill(0);
    for (const inputKey of Object.keys(mappingSet)) {
        const raw = inputs[inputKey];
        if (raw === undefined) {
            continue;
        }
        if (!Number.isFinite(raw)) {
            throw new Error(`Mapping input ${inputKey} must be finite`);
        }
        const value = Clamp01(raw);
        for (const entry of mappingSet[inputKey]) {
            if (entry.source >= 0 && entry.source < expressionCount) {
                sums[entry.source] += entry.weight * value;
            }
        }
    }
    return sums.map(Clamp01);
}

/**
 * One suppression of KHR_character_expression_suppression with its implicit source resolved.
 */
export interface ICharacterExpressionSuppression {
    /** Index of the expression entry that contains the suppression. */
    source: number;
    /** Index of the suppressed expression. */
    target: number;
    /** Suppression type; "blend" when omitted. */
    type?: string;
    /** Attenuation amount; 1 when omitted. */
    amount?: number;
    /** Strict activation threshold for "block"; 0 when omitted. */
    threshold?: number;
}

/**
 * Applies KHR_character_expression_suppression to a native driver vector.
 * Custom suppression types contribute 0 because no companion extension is supported.
 * @param u the native driver vector; each value must be finite
 * @param suppressions every suppression in the asset
 * @returns the effective driver vector v
 */
export function ComputeCharacterExpressionSuppression(u: number[], suppressions: ICharacterExpressionSuppression[]): number[] {
    const clamped = u.map((value, index) => {
        if (!Number.isFinite(value)) {
            throw new Error(`Driver ${index} must be finite`);
        }
        return Clamp01(value);
    });
    const attenuation = new Array<number>(clamped.length).fill(0);
    for (const suppression of suppressions) {
        if (suppression.target < 0 || suppression.target >= clamped.length) {
            continue;
        }
        const type = suppression.type ?? "blend";
        const amount = suppression.amount ?? 1;
        const sourceValue = clamped[suppression.source] ?? 0;
        if (type === "blend") {
            attenuation[suppression.target] += amount * sourceValue;
        } else if (type === "block") {
            if (sourceValue > (suppression.threshold ?? 0)) {
                attenuation[suppression.target] += amount;
            }
        }
    }
    return clamped.map((value, index) => value * (1 - Clamp01(attenuation[index])));
}

/**
 * One response record contributing to a property: its current and time-zero samples.
 */
export interface ICharacterExpressionContribution {
    /** Current absolute sample s_r. */
    sample: number[];
    /** Time-zero sample n_r of the same channel. */
    neutral: number[];
}

/**
 * Applies the additive aggregation y = b + sum(s_r - n_r) per component, without clamping.
 * @param base the authored initial value b
 * @param contributions the contributing response records
 * @returns the aggregate value
 */
export function AggregateCharacterExpressionAdditive(base: number[], contributions: ICharacterExpressionContribution[]): number[] {
    return base.map((value, c) => {
        let result = value;
        for (const contribution of contributions) {
            result += contribution.sample[c] - contribution.neutral[c];
        }
        return result;
    });
}

function _MultiplyQuaternions(a: number[], b: number[]): number[] {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

/**
 * Composes node rotation responses (host-defined under KHR_character_expression).
 * Each record contributes its change from its own time-zero sample, d_r = s_r * conjugate(n_r),
 * and the result is d_1 * ... * d_k * b. Small changes therefore combine approximately additively,
 * as KHR_character_expression_joint recommends.
 * @param base the authored initial rotation b
 * @param contributions the contributing response records, in expression-entry order
 * @returns the composed unit quaternion
 */
export function ComposeCharacterExpressionRotation(base: number[], contributions: ICharacterExpressionContribution[]): number[] {
    let result = _NormalizeQuaternion(base);
    for (let i = contributions.length - 1; i >= 0; i--) {
        const neutral = _NormalizeQuaternion(contributions[i].neutral);
        let sample = _NormalizeQuaternion(contributions[i].sample);
        // q and -q are the same rotation; take the short arc from the neutral sample.
        if (sample[0] * neutral[0] + sample[1] * neutral[1] + sample[2] * neutral[2] + sample[3] * neutral[3] < 0) {
            sample = sample.map((value) => -value);
        }
        const delta = _MultiplyQuaternions(sample, [-neutral[0], -neutral[1], -neutral[2], neutral[3]]);
        result = _MultiplyQuaternions(delta, result);
    }
    return _NormalizeQuaternion(result);
}
