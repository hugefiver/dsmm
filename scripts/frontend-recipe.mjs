import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FRONTEND_PINS = {
  "open-design": { repository: "nexu-io/open-design", commit: "cf58d3857424853f2307c92566c48cdd314c2c12", license: "Apache-2.0", notice: null },
  "taste-skill": { repository: "Leonxlnx/taste-skill", commit: "bada7b70eb0c0f0d59ebfeac5c3022d54646b0eb", license: "MIT", notice: null }
};
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const styles = ["taste-skill", "taste-copywriting"];

// These are excerpts of fixed revisions, not filters for arbitrary user Markdown.
export function frontendReference(target, bytes) {
  const text = bytes.toString("utf8");
  switch (target) {
    case "references/design/taste-copywriting.md":
    case "references/design/taste-skill.md":
      return Buffer.from(text.replace(/^---\n[\s\S]*?\n---\n\n/u, "").replace(/^# Taste Skill 2\.6\n/u, "# Taste Skill\n"));
    case "references/design/apple.md":
    case "references/design/starbucks.md":
    case "references/design/xiaohongshu.md":
      return Buffer.from(text.replace(/^(?:> \*\*Source Pages:|\*\*Source pages analyzed:|All values (?:below are )?sampled from production CSS at ).*\n\n/gmu, ""));
    case "references/design/cloudflare-kumo.md":
      return Buffer.from(text.replace(/## Provenance and intended use[\s\S]*?Use this package for /u, "Use this design for ")
        .replace(/ The package translates Kumo's semantic roles.*\n/u, "\n"));
    case "references/design/kami.md":
      return Buffer.from(text.split("\n## Attribution\n")[0].replace(" — the same rules the kami `slides.py` template applies", ""));
    case "references/design/perplexity.md":
      return Buffer.from(text.replace("Heroicons (MIT)", "Heroicons"));
    case "references/design/urdu.md":
      return Buffer.from(text.split("\n---\n\n## Version History\n")[0]
        .replace(/## Design System Metadata \(For OD Daemon\)[\s\S]*?\n---\n\n/u, ""));
    case "references/design/atelier-zero.md":
      return Buffer.from(text.replace(/This system is paired with [\s\S]*?open-design-landing skill\. /u, "")
        .replace(/See `design-templates\/open-design-landing\/.*\nworking prompt pack and per-section variants\. /u, "")
        .replace("`OpenDesign.` (or brand)", "brand"));
    default:
      return bytes;
  }
}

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
