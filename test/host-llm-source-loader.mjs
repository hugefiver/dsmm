import { createRequire, registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from "typescript";

const native = createRequire(process.env.DSMM_TEST_DSH_ENTRY ?? import.meta.url);
const adapter = pathToFileURL(native.resolve("@deepseek-ai/dsh-llm-pi-ai")).href;
const source = new URL("../src/", import.meta.url).href;
const tests = new URL("./", import.meta.url).href;
const lib = new URL("../lib/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@dsmm/dsmm" || specifier.startsWith("@dsmm/dsmm/")) {
      const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
      const key = specifier === "@dsmm/dsmm" ? "." : `.${specifier.slice("@dsmm/dsmm".length)}`;
      const target = manifest.exports[key]?.default;
      if (typeof target === "string") return { url: new URL(target.replace("./lib/", "../src/").replace(/\.js$/u, ".ts"), import.meta.url).href, shortCircuit: true };
    }
    if ((specifier.startsWith(".") || specifier.startsWith("file:")) && context.parentURL !== undefined) {
      let candidate = new URL(specifier, context.parentURL).href;
      if (candidate.startsWith(lib)) candidate = source + candidate.slice(lib.length);
      if (candidate.startsWith(source) && candidate.endsWith(".js")) for (const extension of [".ts", ".tsx"]) {
        const input = candidate.slice(0, -3) + extension;
        if (existsSync(fileURLToPath(input))) return { url: input, shortCircuit: true };
      }
    }
    if (process.env.DSMM_TEST_DSH_ENTRY !== undefined && specifier.startsWith("@deepseek-ai/")
      && (context.parentURL?.startsWith(source) || context.parentURL?.startsWith(tests))) {
      return { url: pathToFileURL(native.resolve(specifier)).href, shortCircuit: true };
    }
    if (specifier.startsWith("@earendil-works/pi-ai")) return next(specifier, { ...context, parentURL: adapter });
    const resolved = next(specifier, context);
    let url = resolved.url;
    if (url.startsWith(lib)) url = source + url.slice(lib.length);
    if (url.startsWith(source) && url.endsWith(".js") && existsSync(fileURLToPath(url.slice(0, -3) + ".ts"))) return { url: url.slice(0, -3) + ".ts", shortCircuit: true };
    return resolved;
  },
  load(url, context, next) {
    if (!url.startsWith(source) || !/\.tsx?$/u.test(url)) return next(url, context);
    return { format: "module", shortCircuit: true, source: transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      fileName: fileURLToPath(url), compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX, verbatimModuleSyntax: true },
    }).outputText };
  },
});
