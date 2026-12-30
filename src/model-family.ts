export type DsmmModelFamily = "gpt" | "codex" | "claude" | "gemini" | "glm" | "kimi" | "deepseek" | "unknown";

type ModelIdentifier = Exclude<DsmmModelFamily, "unknown"> | "grok" | "swe";
type ModelSeries = "opus" | "sonnet" | "haiku" | "sol" | "terra" | "astra" | "luna";

interface ModelNameRecognition {
  identifier: ModelIdentifier;
  promptPreset?: "gemini-4-neon" | "deepseek-v4-1-flash";
  family: DsmmModelFamily;
  series: ModelSeries | undefined;
  version: readonly [number, number, number] | undefined;
  versionParts: number | undefined;
  gpt63AstraOrLater: boolean;
  fable52OrLater: boolean;
  opus5OrLater: boolean;
  gemini4OrLater: boolean;
  swe2OrLater: boolean;
}

function seriesFamily(series: ModelSeries): "gpt" | "claude" {
  return series === "opus" || series === "sonnet" || series === "haiku" ? "claude" : "gpt";
}

function skipSeparators(name: string, start: number): number {
  return start + (/^[-_.\s/]+/u.exec(name.slice(start))?.[0].length ?? 0);
}

function seriesAt(name: string, start: number, family?: ModelIdentifier): ModelSeries | undefined {
  const series = /^(opus|sonnet|haiku|sol|terra|astra|luna)(?=\d|[^a-z0-9]|$)/u.exec(name.slice(start))?.[1] as ModelSeries | undefined;
  return series !== undefined && (family === undefined || seriesFamily(series) === family) ? series : undefined;
}

function suffixNumber(token: string): boolean {
  return /^(?:(?:19|20)\d{6}|\d+[km])$/u.test(token);
}

function versionStartsAt(name: string, start: number): boolean {
  const token = /^[a-z0-9]+/u.exec(name.slice(start))?.[0] ?? "";
  return /^\d/u.test(token) && !suffixNumber(token);
}

function readVersion(name: string, start: number, family?: ModelIdentifier, kimiPVersion = false) {
  const parts: number[] = [];
  let end = start;
  let cursor = start;
  let series: ModelSeries | undefined;
  let complete = true;
  while (versionStartsAt(name, cursor)) {
    const digits = /^\d+/u.exec(name.slice(cursor))![0];
    const numberEnd = cursor + digits.length;
    parts.push(Number(digits));
    end = numberEnd;
    if (kimiPVersion && parts.length === 1 && /^p(?=\d)/u.test(name.slice(numberEnd))) {
      cursor = numberEnd + 1;
      continue;
    }
    if (/^[a-z]/u.test(name.slice(numberEnd))) {
      series = seriesAt(name, numberEnd, family);
      if (series === undefined || versionStartsAt(name, skipSeparators(name, numberEnd + series.length))) {
        complete = false;
        series = undefined;
        end += /^[a-z0-9]+/u.exec(name.slice(numberEnd))![0].length;
      } else {
        end += series.length;
      }
      break;
    }
    cursor = skipSeparators(name, end);
    if (versionStartsAt(name, cursor)) continue;
    const trailingSeries = seriesAt(name, cursor, family);
    if (trailingSeries !== undefined && !versionStartsAt(name, skipSeparators(name, cursor + trailingSeries.length))) {
      series = trailingSeries;
      end = cursor + trailingSeries.length;
    }
    break;
  }
  const version: readonly [number, number, number] | undefined = complete && parts.length > 0 && parts.length <= 3 && parts.every(Number.isSafeInteger)
    ? [parts[0], parts[1] ?? 0, parts[2] ?? 0] : undefined;
  return { version, versionParts: version === undefined ? undefined : parts.length, series, end };
}

function identifierFor(marker: string): ModelIdentifier {
  if (marker.startsWith("k2")) return "kimi";
  if (marker === "chatgpt") return "gpt";
  if (marker === "fable" || marker === "mythos") return "claude";
  return marker as ModelIdentifier;
}

/** Model fields are complete names here; route owners separate provider metadata. */
export function recognizeModelName(model: string, options: { promptAliases?: boolean } = {}): ModelNameRecognition | undefined {
  const name = model.trim().toLowerCase();
  const markers = name.matchAll(/(?<![a-z0-9])(?:(?:chatgpt|gpt|codex|claude|grok|fable|mythos|gemini|glm|deepseek|kimi|opus|sonnet|haiku|sol|terra|astra|luna)(?=\d|[^a-z0-9]|$)|(?:k2[-_.\s/]*p[5-8]|swe)(?![a-z0-9])|k(?=\d)|\d+)/gu);
  let first: ModelNameRecognition | undefined;
  let consumedEnd = 0;
  for (const marker of markers) {
    if (marker.index < consumedEnd || (marker[0] === "mythos" || marker[0] === "grok") && !options.promptAliases) continue;
    // Outside prompt selection, only the historical SWE-2 marker participates in classification.
    if (marker[0] === "swe" && !options.promptAliases && !/^[-_.\s/]+2(?![a-z0-9])/u.test(name.slice(marker.index + marker[0].length))) continue;
    let identifier: ModelIdentifier;
    let parsed: ReturnType<typeof readVersion>;
    let geminiWildcardMajor: number | undefined;
    let fable = options.promptAliases === true && (marker[0] === "fable" || marker[0] === "mythos");
    let series = seriesAt(name, marker.index);
    if (marker[0] === "k") {
      if (!options.promptAliases || marker.index > 0 && name[marker.index - 1] !== "/") continue;
      identifier = "kimi";
      parsed = readVersion(name, marker.index + 1, identifier, true);
      if (parsed.version === undefined || parsed.version[0] < 3) continue;
    } else if (/^\d/u.test(marker[0])) {
      // Numeric spans include malformed segments; never restart at their later digits.
      if (/(?:\d|(?<![a-z0-9])\d[a-z0-9]*)[-_.\s/]+$/u.test(name.slice(consumedEnd, marker.index))) continue;
      parsed = readVersion(name, marker.index);
      if (parsed.version === undefined || parsed.series === undefined) continue;
      series = parsed.series;
      identifier = seriesFamily(series);
    } else if (series !== undefined) {
      const start = skipSeparators(name, marker.index + marker[0].length);
      if (!versionStartsAt(name, start)) continue;
      identifier = seriesFamily(series);
      parsed = readVersion(name, start, identifier);
    } else {
      identifier = identifierFor(marker[0]);
      const markerEnd = marker.index + marker[0].length;
      let start = skipSeparators(name, markerEnd);
      const kimiKVersion = options.promptAliases && identifier === "kimi" && /^k(?=\d)/u.test(name.slice(start));
      if (kimiKVersion) start++;
      const claudeAlias = options.promptAliases && marker[0] === "claude" && /^(?:fable|mythos)(?=\d|[^a-z0-9]|$)/u.exec(name.slice(start));
      if (claudeAlias) {
        fable = true;
        start = skipSeparators(name, start + claudeAlias[0].length);
      }
      series = !fable && start > markerEnd ? seriesAt(name, start, identifier) : undefined;
      if (series !== undefined) start = skipSeparators(name, start + series.length);
      const wildcard = identifier === "gemini" && /^(\d+)\.x/u.exec(name.slice(start));
      if (wildcard && (options.promptAliases || wildcard[1] === "4")) {
        const end = start + wildcard[0].length;
        const major = Number(wildcard[1]);
        if (Number.isSafeInteger(major) && !suffixNumber(wildcard[1]) && /^(?:$|[-_.\s/@:])/u.test(name.slice(end))
          && !versionStartsAt(name, skipSeparators(name, end))) {
          geminiWildcardMajor = major;
        }
        parsed = { version: undefined, versionParts: undefined, series: undefined, end };
      } else {
        const compactGemini = identifier === "gemini" && (options.promptAliases || /^4(?=[^a-z0-9]|$)/u.test(name.slice(start)));
        parsed = start === markerEnd && identifier !== "gpt" && !compactGemini && !fable
          ? { version: undefined, versionParts: undefined, series: undefined, end: markerEnd }
          : readVersion(name, start, identifier, options.promptAliases && identifier === "kimi");
      }
      if (kimiKVersion && /^27(?=[^a-z0-9]|$)/u.test(name.slice(start))) {
        parsed = { ...parsed, version: [2, 7, 0], versionParts: 2 };
      }
      series ??= parsed.series;
    }
    if (first !== undefined) {
      if (first.identifier !== "gpt" || first.family !== "gpt" || identifier !== "codex") break;
      first.family = "codex";
      consumedEnd = parsed.end;
      continue;
    }
    const family = identifier === "grok" || identifier === "swe" || /^k2[-_.\s/]*p8$/u.test(marker[0]) ? "unknown" : identifier;
    const version = /^\.x/u.test(name.slice(parsed.end)) ? undefined : parsed.version;
    const identity = options.promptAliases ? name.slice(marker.index) : "";
    const promptPreset = /^(?:gemini\/)?gemini[._\s-]?(?:4[._\s-]neon|neon[._-]latest)(?:$|[\s/@:._-])/u.test(identity)
      ? "gemini-4-neon"
      : /^(?:deepseek\/)?deepseek-(?:v4(?:[.-]1|p1)-)?flash(?:$|[-:@/])/u.test(identity) ? "deepseek-v4-1-flash" : undefined;
    first = {
      ...(promptPreset && { promptPreset }),
      identifier, family, series, version: parsed.version, versionParts: parsed.versionParts,
      gpt63AstraOrLater: identifier === "gpt" && series === "astra" && version !== undefined
        && (version[0] > 6 || version[0] === 6 && version[1] >= 3),
      fable52OrLater: fable && version !== undefined && (version[0] > 5 || version[0] === 5 && version[1] >= 2),
      opus5OrLater: !fable && series === "opus" && (version?.[0] ?? 0) >= 5,
      gemini4OrLater: promptPreset === "gemini-4-neon" || identifier === "gemini" && (geminiWildcardMajor ?? version?.[0] ?? 0) >= 4,
      swe2OrLater: identifier === "swe" && (version?.[0] ?? 0) >= 2
    };
    consumedEnd = parsed.end;
  }
  return first;
}

export function classifyModelFamily(input: { providerID?: string; modelID?: string }): DsmmModelFamily {
  const providerID = input.providerID?.trim().toLowerCase() ?? "";
  const recognized = recognizeModelName(input.modelID ?? "");
  if (recognized !== undefined) return recognized.family;

  if (providerID.includes("codex")) return "codex";
  if (providerID.includes("anthropic")) return "claude";
  if (providerID === "google" || providerID === "google-vertex") return "gemini";
  if (providerID.includes("zhipu")) return "glm";
  if (providerID.includes("moonshot") || providerID.includes("kimi")) return "kimi";
  if (providerID.includes("deepseek")) return "deepseek";
  return "unknown";
}
