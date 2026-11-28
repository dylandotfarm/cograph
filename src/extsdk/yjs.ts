/**
 * /ext-sdk/yjs.js: Yjs for the panels, as the global `Y`. A panel loads it
 * before /ext-sdk/cograph.js to use `cograph.sharedDoc`. cograph serves one
 * copy, so each panel and each library that a panel bundles with
 * `cograph ext bundle` use the same Yjs.
 */
import * as Y from "yjs";

Object.defineProperty(window, "Y", { value: Y });
