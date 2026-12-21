import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FRONTEND_PINS = {
  "open-design": { repository: "nexu-io/open-design", commit: "cf58d3857424853f2307c92566c48cdd314c2c12", license: "Apache-2.0", notice: null },
  "taste-skill": { repository: "Leonxlnx/taste-skill", commit: "bada7b70eb0c0f0d59ebfeac5c3022d54646b0eb", license: "MIT", notice: null }
};
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const styles = ["taste-skill", "taste-copywriting"];

export function frontendRecipe(root = packageRoot, index = readFileSync(join(root, "skills/frontend/references/design/_INDEX.md"), "utf8")) {
  const begin = index.indexOf("## Layer B — Design Systems"), end = index.indexOf("### Mood-based shortcuts", begin);
  if (begin < 0 || end < 0) throw new Error("frontend source index anchor drift: Layer B brand table");
  const brands = [...index.slice(begin, end).matchAll(/^\| `([\w.-]+)\.md` \|/gmu)].map((match) => match[1]);
  if (!brands.includes("aside") || new Set(brands).size !== brands.length) throw new Error("frontend source index is missing original aside or has duplicate brands");
  const files = [];
  const add = (upstream, source, target, reason = "declared source resource") => files.push({ upstream, source, target, reason });
  for (const brand of brands.filter((name) => name !== "aside")) add("open-design", `design-systems/${brand.replaceAll(".", "-")}/DESIGN.md`, `references/design/${brand}.md`);
  for (const style of styles) add("taste-skill", `skills/${style}/SKILL.md`, `references/design/${style}.md`);
  return files;
}
