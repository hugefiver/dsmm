import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FRONTEND_PINS = {
  "open-design": { repository: "nexu-io/open-design", commit: "6afe7eae156bfa29251a51fd0636649c257f7444", license: "Apache-2.0", notice: null },
  "taste-skill": { repository: "Leonxlnx/taste-skill", commit: "06d6028b5c623016c59ce8536f578e5a1127b499", license: "MIT", notice: null },
  "ui-ux-pro-max": { repository: "nextlevelbuilder/ui-ux-pro-max-skill", commit: "f32d6a61cdf0bfd57404c45854583fd19ff95088", license: "MIT", notice: null }
};
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const styles = ["taste-skill", "gpt-tasteskill", "minimalist-skill", "brutalist-skill", "soft-skill", "redesign-skill", "image-to-code-skill", "output-skill", "stitch-skill", "imagegen-frontend-web", "imagegen-frontend-mobile", "imagegen-brandkit"];
const data = ["charts", "colors", "icons", "landing", "products", "react-performance", "styles", "typography", "ui-reasoning", "ux-guidelines", "web-interface", "google-fonts", "app-interface"];
const stacks = ["astro", "flutter", "html-tailwind", "jetpack-compose", "nextjs", "nuxt-ui", "nuxtjs", "react-native", "react", "shadcn", "svelte", "swiftui", "vue", "threejs", "angular", "laravel"];

export function frontendRecipe(root = packageRoot, index = readFileSync(join(root, "skills/frontend/references/design/_INDEX.md"), "utf8")) {
  const begin = index.indexOf("## Layer B — Design Systems"), end = index.indexOf("### Mood-based shortcuts", begin);
  if (begin < 0 || end < 0) throw new Error("frontend source index anchor drift: Layer B brand table");
  const brands = [...index.slice(begin, end).matchAll(/^\| `([\w.-]+)\.md` \|/gmu)].map((match) => match[1]);
  if (!brands.includes("aside") || new Set(brands).size !== brands.length) throw new Error("frontend source index is missing original aside or has duplicate brands");
  const files = [];
  const add = (upstream, source, target, reason = "declared source resource") => files.push({ upstream, source, target, reason });
  for (const brand of brands.filter((name) => name !== "aside")) add("open-design", `design-systems/${brand.replaceAll(".", "-")}/DESIGN.md`, `references/design/${brand}.md`);
  for (const style of styles) add("taste-skill", `skills/${style === "imagegen-brandkit" ? "brandkit" : style}/SKILL.md`, `references/design/${style}.md`);
  add("taste-skill", "skills/stitch-skill/DESIGN.md", "references/design/stitch-design-example.md");
  add("ui-ux-pro-max", ".claude/skills/ui-ux-pro-max/SKILL.md", "references/ui-ux-db/README.md");
  for (const name of ["core", "design_system", "search"]) add("ui-ux-pro-max", `src/ui-ux-pro-max/scripts/${name}.py`, `references/ui-ux-db/scripts/${name}.py`);
  for (const name of data) add("ui-ux-pro-max", `src/ui-ux-pro-max/data/${name === "web-interface" ? "app-interface" : name}.csv`, `references/ui-ux-db/data/${name}.csv`, name === "app-interface" ? "verbatim core.py runtime name; web-interface mapping is retained too" : name === "google-fonts" ? "actual core.py CSV_CONFIG dependency at this fixed pin" : "declared source data");
  for (const name of stacks) add("ui-ux-pro-max", `src/ui-ux-pro-max/data/stacks/${name}.csv`, `references/ui-ux-db/data/stacks/${name}.csv`, ["threejs", "angular", "laravel"].includes(name) ? "actual core.py STACK_CONFIG dependency at this fixed pin" : "declared source stack");
  return files;
}
