import { type IPlaygroundDocument, type RuntimeProfile, DocumentFormatVersion, ExecutionContractVersion } from "../contracts/document";

/* eslint-disable @typescript-eslint/naming-convention */
const Templates: Record<RuntimeProfile, string> = {
    classic: `var createScene = function () {
    const scene = new BABYLON.Scene(engine);
    const camera = new BABYLON.ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 6, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(canvas, true);
    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);
    BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2 }, scene);
    BABYLON.MeshBuilder.CreateGround("ground", { width: 6, height: 6 }, scene);
    return scene;
};
`,
    "babylon-esm": `import { ArcRotateCamera, HemisphericLight, MeshBuilder, Scene, Vector3 } from "@babylonjs/core";

export function createScene(engine, canvas) {
    const scene = new Scene(engine);
    const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 6, Vector3.Zero(), scene);
    camera.attachControl(canvas, true);
    new HemisphericLight("light", new Vector3(0, 1, 0), scene);
    MeshBuilder.CreateSphere("sphere", {}, scene);
    return scene;
}
`,
    "esm-module": `export default function ({ canvas }) {
    const context = canvas.getContext("2d");
    context.fillStyle = "#4269cc";
    context.fillRect(0, 0, canvas.width, canvas.height);
}
`,
};
/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Creates the initial document for the requested runtime profile.
 * @param runtime - The entry contract used by the template.
 * @returns A new, unsaved document.
 */
export function CreateDefaultDocument(runtime: RuntimeProfile): IPlaygroundDocument {
    const entry = "index.js";
    return {
        formatVersion: DocumentFormatVersion,
        executionContract: ExecutionContractVersion,
        runtime,
        language: "JS",
        entry,
        files: { [entry]: Templates[runtime] },
        backend: "auto",
        framework: runtime === "classic" ? { channel: "stable", version: "9.38.0" } : { channel: "preview" },
        imports: {},
    };
}
