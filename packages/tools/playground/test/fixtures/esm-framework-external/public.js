import "./styles.scss";
import { Observable /* preserve external */ } from "core/Misc/observable";
import { Foo, "QuotedFoo" as QuotedFoo } from "./local.js";
import { GLTFLoader } from "loaders/glTF/2.0/index";

export { Foo as FixtureFoo, GLTFLoader as FixtureGLTF2Loader, Observable as FixtureObservable, QuotedFoo as FixtureQuotedFoo };
