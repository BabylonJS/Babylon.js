import { describe, expect, it } from "vitest";
import { CreateBoxVertexData } from "core/Meshes/Builders/boxBuilder";
import { CSG2, InitializeCSG2Async } from "core/Meshes/csg2";

let runFlags: Uint8Array | undefined;

/** Stands in for the Manifold mesh, which is not loaded in unit tests. */
class MeshStub {
    public constructor(options: { runFlags?: Uint8Array }) {
        runFlags = options.runFlags;
    }

    public merge() {
        return true;
    }
}

class ManifoldStub {
    public static reserveIDs() {
        return 1;
    }
}

describe("CSG2 normals", () => {
    it("tells Manifold that the mesh has normals", async () => {
        await InitializeCSG2Async({ manifoldInstance: ManifoldStub, manifoldMeshInstance: MeshStub });

        CSG2.FromVertexData(CreateBoxVertexData({ size: 1 }));

        expect(runFlags).toEqual(new Uint8Array([2]));
    });
});
