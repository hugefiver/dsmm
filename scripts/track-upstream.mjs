import { appendFile } from "node:fs/promises";
import { satisfies, valid } from "semver";
import pkg from "../package.json" with { type: "json" };

const sdk = pkg.devDependencies["@deepseek-ai/dsh-agent"];
const baseline = { tui: "0.21.3", dsh: "0.3.0-rc.2" };

async function latest(name) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}/latest`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`${name}: npm HTTP ${response.status}`);
  const metadata = await response.json();
  if (metadata.name !== name || !valid(metadata.version)) throw new Error(`Invalid npm metadata for ${name}`);
  return metadata;
}

const [tui, dsh] = await Promise.all([latest("@deepseek-harness-tui/dsh-tui"), latest("@deepseek-ai/dsh")]);
const peers = Object.entries(tui.peerDependencies).filter(([name]) => name.startsWith("@deepseek-ai/dsh-") || name === dsh.name);
const supports = version => peers.length > 0 && peers.every(([, range]) => satisfies(version, range));
const host = [dsh.version, sdk, baseline.dsh].find(supports);
const summary = [
  `Desktop/Web SDK: DSH ${sdk}`,
  `TUI baseline: dsh-tui ${baseline.tui} + DSH ${baseline.dsh}`,
  `npm latest: dsh-tui ${tui.version} + DSH ${dsh.version}`,
  ...(host === dsh.version ? [] : ["The latest DSH is outside the latest TUI's declared peer ranges."]),
  host ? `Integration candidate: dsh-tui ${tui.version} + DSH ${host}` : "No compatible Host among latest, SDK and TUI baseline.",
].join("\n\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
if (!host) process.exitCode = 1;
else if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `tui=${tui.version}\ndsh=${host}\n`);
