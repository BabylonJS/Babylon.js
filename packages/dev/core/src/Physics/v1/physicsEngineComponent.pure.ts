/** This file must only contain pure code and pure imports */

import { type Nullable } from "../../types";
import { type Vector3 } from "../../Maths/math.vector.pure";
import { type Mesh } from "../../Meshes/mesh.pure";
import { type PhysicsImpostor } from "./physicsImpostor.pure";
import { PhysicsJoint } from "./physicsJoint";
import { AbstractMesh } from "../../Meshes/abstractMesh.pure";
import { Node } from "../../node";
import { type Observer } from "../../Misc/observable";

let _Registered = false;
/**
 * Register side effects for physicsV1PhysicsEngineComponent.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterPhysicsV1PhysicsEngineComponent(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    Object.defineProperty(AbstractMesh.prototype, "_physicsImpostor", {
        get: function (this: AbstractMesh) {
            return this._internalAbstractMeshDataInfo._physicsImpostor;
        },
        set: function (this: AbstractMesh, value: Nullable<PhysicsImpostor>) {
            this._internalAbstractMeshDataInfo._physicsImpostor = value;
        },
        enumerable: false,
        configurable: true,
    });

    if (!Object.getOwnPropertyDescriptor(Node.prototype, "_disposePhysicsObserver")) {
        Object.defineProperty(Node.prototype, "_disposePhysicsObserver", {
            get: function (this: Node) {
                return this._nodeDataStorage._disposePhysicsObserver;
            },
            set: function (this: Node, value: Nullable<Observer<Node>>) {
                this._nodeDataStorage._disposePhysicsObserver = value;
            },
            enumerable: false,
            configurable: true,
        });
    }

    Object.defineProperty(AbstractMesh.prototype, "physicsImpostor", {
        get: function (this: AbstractMesh) {
            return this._internalAbstractMeshDataInfo._physicsImpostor;
        },
        set: function (this: AbstractMesh, value: Nullable<PhysicsImpostor>) {
            if (this._internalAbstractMeshDataInfo._physicsImpostor === value) {
                return;
            }
            if (this._nodeDataStorage._disposePhysicsObserver) {
                this.onDisposeObservable.remove(this._nodeDataStorage._disposePhysicsObserver);
            }

            this._internalAbstractMeshDataInfo._physicsImpostor = value;

            if (value) {
                this._nodeDataStorage._disposePhysicsObserver = this.onDisposeObservable.add(() => {
                    // Physics
                    if (this.physicsImpostor) {
                        this.physicsImpostor.dispose(/*!doNotRecurse*/);
                        this.physicsImpostor = null;
                    }
                });
            }
        },
        enumerable: true,
        configurable: true,
    });

    /**
     * Gets the current physics impostor
     * @see https://doc.babylonjs.com/features/featuresDeepDive/physics
     * @returns a physics impostor or null
     */
    AbstractMesh.prototype.getPhysicsImpostor = function (): Nullable<PhysicsImpostor> {
        return this.physicsImpostor;
    };

    /**
     * Apply a physic impulse to the mesh
     * @param force defines the force to apply
     * @param contactPoint defines where to apply the force
     * @returns the current mesh
     * @see https://doc.babylonjs.com/features/featuresDeepDive/physics/usingPhysicsEngine
     */
    AbstractMesh.prototype.applyImpulse = function (force: Vector3, contactPoint: Vector3): AbstractMesh {
        if (!this.physicsImpostor) {
            return this;
        }
        this.physicsImpostor.applyImpulse(force, contactPoint);
        return this;
    };

    /**
     * Creates a physic joint between two meshes
     * @param otherMesh defines the other mesh to use
     * @param pivot1 defines the pivot to use on this mesh
     * @param pivot2 defines the pivot to use on the other mesh
     * @param options defines additional options (can be plugin dependent)
     * @returns the current mesh
     * @see https://www.babylonjs-playground.com/#0BS5U0#0
     */
    AbstractMesh.prototype.setPhysicsLinkWith = function (otherMesh: Mesh, pivot1: Vector3, pivot2: Vector3, options?: any): AbstractMesh {
        if (!this.physicsImpostor || !otherMesh.physicsImpostor) {
            return this;
        }
        this.physicsImpostor.createJoint(otherMesh.physicsImpostor, PhysicsJoint.HingeJoint, {
            mainPivot: pivot1,
            connectedPivot: pivot2,
            nativeParams: options,
        });
        return this;
    };
}
