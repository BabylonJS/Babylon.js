import "./styles.scss";
import { Observable /* preserve external */ } from "core/Misc/observable.js";
import * as ObservableNamespace from "core/Misc/observable.js";
import { Foo, "*" as LiteralStar, "QuotedFoo" as QuotedFoo } from "./local.js";
import { GLTFLoader } from "loaders/glTF/2.0/index";

export const loadFixturePostProcesses = () => import("post-processes/index.js");

export {
    LiteralStar as "*",
    Foo as FixtureFoo,
    GLTFLoader as FixtureGLTF2Loader,
    Observable as FixtureObservable,
    ObservableNamespace as FixtureObservableNamespace,
    QuotedFoo as FixtureQuotedFoo,
};
