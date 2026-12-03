import { Observable /* preserve external */ } from "core/Misc/observable";
import { Foo, "QuotedFoo" as QuotedFoo } from "./local.js";

export { Foo as FixtureFoo, Observable as FixtureObservable, QuotedFoo as FixtureQuotedFoo };
