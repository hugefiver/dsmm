import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyKnownGitWrite,
  classifyShellDialectViolation,
  evaluateCommand,
  evaluateGitCommand,
  parseShellCommand,
  shellCommandHasDynamicSyntax,
  type CliCommandSpec,
} from "../lib/shell-command.js";

test("parseShellCommand emits dequoted words, redirections and command boundaries", () => {
  const command = "CI=true git \\\n  commit -m 'release note'; git status > out.txt";
  assert.deepEqual(parseShellCommand(command, "posix"), [
    {
      tokens: [
        { kind: "word", value: "CI=true", quoted: false },
        { kind: "word", value: "git", quoted: false },
        { kind: "word", value: "commit", quoted: false },
        { kind: "word", value: "-m", quoted: false },
        { kind: "word", value: "release note", quoted: true },
      ],
      words: ["CI=true", "git", "commit", "-m", "release note"],
    },
    {
      tokens: [
        { kind: "word", value: "git", quoted: false },
        { kind: "word", value: "status", quoted: false },
        { kind: "operator", value: ">" },
        { kind: "word", value: "out.txt", quoted: false },
      ],
      words: ["git", "status", "out.txt"],
    },
  ]);
  assert.deepEqual(parseShellCommand("git -C 'a''b' commit -m x", "powershell")[0]?.words, ["git", "-C", "a'b", "commit", "-m", "x"]);
  assert.deepEqual(parseShellCommand("git -C 'a''b' commit -m x", "posix")[0]?.words, ["git", "-C", "ab", "commit", "-m", "x"]);
});

test("shellCommandHasDynamicSyntax is quote-aware and does not misclassify flags or single-quoted text", () => {
  for (const command of [
    "go test -count=1 ./...",
    "go test -exec runner",
    "go test '$HOME;*?[]{}()&|<>~#`@,'",
    'git commit -m "hello (world)"',
    "git \\\n commit -m 'note'",
  ]) {
    assert.equal(shellCommandHasDynamicSyntax(command, "posix"), false, command);
  }
  for (const command of [
    "go test $HOME",
    'go test "$HOME"',
    "go test $(other)",
    "go test `other`",
    "go test *.go",
    "git commit -m 'unclosed",
  ]) {
    assert.equal(shellCommandHasDynamicSyntax(command, "posix"), true, command);
  }
  assert.equal(shellCommandHasDynamicSyntax("Write-Output @params", "powershell"), true);
  assert.equal(shellCommandHasDynamicSyntax("git commit -m “smart”", "powershell"), true);
  assert.equal(shellCommandHasDynamicSyntax("git commit -m 'plain (text)'", "powershell"), false);
});

test("evaluateCommand supports data-driven multi-level CliCommandSpec rules", () => {
  const specs: readonly CliCommandSpec[] = [
    {
      executable: "docker",
      globalValueFlags: ["-H", "--context"],
      fallbackRisk: "unknown",
      subcommands: [
        { path: ["compose", "ps"], risk: "read" },
        { path: ["compose", "logs"], risk: "read" },
        { path: ["compose", "up"], risk: "write" },
        { path: ["compose", "down"], risk: "high-risk", highRiskFlags: ["-v", "--volumes"], id: "volumes" },
      ],
    },
  ];
  const results = evaluateCommand("docker --context prod compose ps; docker compose up -d; docker compose down -v; docker custom", "posix", specs);
  assert.deepEqual(results.map(item => ({ path: item.path, risk: item.risk, id: item.id })), [
    { path: ["compose", "ps"], risk: "read", id: "ps" },
    { path: ["compose", "up"], risk: "write", id: "up" },
    { path: ["compose", "down"], risk: "high-risk", id: "volumes" },
    { path: ["custom"], risk: "unknown", id: "custom" },
  ]);
});

test("classifyKnownGitWrite identifies known POSIX and PowerShell writes and skips reads or unknown subcommands", () => {
  const posixWrites: readonly [string, string][] = [
    ["git commit -m x", "commit"],
    ["git.exe push origin main", "push"],
    ['"/usr/bin/git" rebase main', "rebase"],
    ["env -i CI=true git tag v1", "tag"],
    ["env -C . git tag v1", "tag"],
    ["env -u FOO git tag v1", "tag"],
    ["env -- CI=true git commit -m smoke", "commit"],
    ["env - /usr/bin/git push origin main", "push"],
    ["CI=true git -C repo reset --hard HEAD", "reset --hard"],
    ["git \\\n clean -fd", "clean"],
    ["git config user.name Alice", "config"],
    ["git config --global --unset user.name", "config"],
    ["git notes add -m x", "notes add"],
    ["git replace old new", "replace"],
    ["git update-ref refs/heads/x HEAD", "update-ref"],
    ["git symbolic-ref HEAD refs/heads/main", "symbolic-ref"],
    ["git symbolic-ref --delete HEAD", "symbolic-ref"],
    ["git config user.name; git commit -m x", "commit"],
    ["git notes list\ngit tag v1", "tag"],
    ["git symbolic-ref HEAD && git clean -fd", "clean"],
    ["git status & git push origin main", "push"],
  ];
  for (const [command, expected] of posixWrites) {
    assert.equal(classifyKnownGitWrite(command, "posix"), expected, command);
  }

  const powershellWrites: readonly [string, string][] = [
    ['& "C:\\Program Files\\Git\\cmd\\git.exe" push origin main', "push"],
    ["GIT.EXE -C repo tag v1", "tag"],
    ["ENV.EXE -i CI=true -- GIT.EXE push origin main", "push"],
    ["git `\n commit -m x", "commit"],
    ["Write-Output ok\ngit update-ref refs/heads/x HEAD", "update-ref"],
  ];
  for (const [command, expected] of powershellWrites) {
    assert.equal(classifyKnownGitWrite(command, "powershell"), expected, command);
  }

  const readonlyOrUnknown = [
    "git status",
    "git diff",
    "git log -8 --oneline",
    "git show",
    "git rev-parse HEAD",
    "git branch",
    "git branch --show-current",
    "git branch -avv",
    "git remote",
    "git remote -v",
    "git remote show origin",
    "git remote get-url origin",
    "git stash list",
    "git stash show",
    "git tag",
    "git tag -l 'v*'",
    "git worktree list",
    "git submodule status",
    "git config --get user.name",
    "git config user.name",
    "git config list",
    "git notes list",
    "git replace",
    "git replace --list",
    "git symbolic-ref HEAD",
    "git reflog show",
    "git --help commit",
    "git commit -h",
    "git push --dry-run origin main",
    "git clean -nfdx",
    "git apply --check patch",
    "git rebase --show-current-patch",
    "git publish",
    "printf '%s' 'git commit -m x'",
    "Get-Location; git status --short; git branch --show-current; git remote -v; go version",
  ];
  for (const command of readonlyOrUnknown) {
    assert.deepEqual(evaluateGitCommand(command, "powershell"), [], command);
    assert.equal(classifyKnownGitWrite(command, "posix"), undefined, command);
  }
});

test("evaluateGitCommand classifies write vs high-risk actions, preserves context, and marks dynamic/redirected commands non-reusable", () => {
  const cases: readonly [string, string, "write" | "high-risk"][] = [
    ["git branch topic", "git.branch.create", "write"],
    ["git branch -d topic", "git.branch.delete", "high-risk"],
    ["git branch -D topic", "git.branch.force-delete", "high-risk"],
    ["git tag v1", "git.tag.create", "write"],
    ["git tag -d v1", "git.tag.delete", "high-risk"],
    ["git tag -f v1", "git.tag.force-update", "high-risk"],
    ["git commit -m x", "git.commit.create", "write"],
    ["git commit --amend -m x", "git.commit.amend", "high-risk"],
    ["git push origin main", "git.push.update", "write"],
    ["git push --force origin main", "git.push.force", "high-risk"],
    ["git push --force-with-lease origin main", "git.push.force-with-lease", "high-risk"],
    ["git push --delete origin old", "git.push.delete", "high-risk"],
    ["git reset HEAD~1", "git.reset.update", "write"],
    ["git reset -- --hard", "git.reset.update", "write"],
    ["git reset --hard HEAD", "git.reset.hard", "high-risk"],
    ["git stash drop", "git.stash.drop", "high-risk"],
    ["git stash clear", "git.stash.clear", "high-risk"],
    ["git worktree remove wt", "git.worktree.remove", "high-risk"],
    ["git clean -fd", "git.clean.remove", "high-risk"],
    ["git rebase main", "git.rebase.start", "high-risk"],
  ];
  for (const [command, ruleId, risk] of cases) {
    const [action] = evaluateGitCommand(command, "posix");
    assert.equal(action?.ruleId, ruleId, command);
    assert.equal(action?.risk, risk, command);
    assert.equal(action?.reusable, true, command);
  }

  const compound = evaluateGitCommand("git -C a commit -m x; git -C a commit -m y; git -C b commit -m z; git -C a commit --amend", "powershell");
  assert.deepEqual(compound.map(item => [item.ruleId, item.context.globalOptions]), [
    ["git.commit.create", ["-C", "a"]],
    ["git.commit.create", ["-C", "b"]],
    ["git.commit.amend", ["-C", "a"]],
  ]);

  const withEnv = evaluateGitCommand("CI=true env -C repo git -C src --git-dir=.git --work-tree=. commit -m first", "posix")[0];
  assert.equal(withEnv?.reusable, true);
  assert.deepEqual(withEnv?.context, {
    executable: "git",
    globalOptions: ["-C", "src", "--git-dir=.git", "--work-tree=."],
    environment: ["CI=true", "env", "-C", "repo"],
  });

  for (const nonReusable of [
    'git commit -m "$message"',
    "git -C $repo commit -m x",
    "git commit -m x > out",
  ]) {
    const [action] = evaluateGitCommand(nonReusable, "posix");
    assert.ok(action !== undefined, nonReusable);
    assert.equal(action.reusable, false, nonReusable);
  }
});

test("classifyShellDialectViolation recognizes only executable syntax", () => {
  const cases: readonly [string, "posix" | "powershell", string | undefined][] = [
    ["  ExPoRt CI=true; pnpm test", "powershell", "powershell-export"],
    ["Write-Output ok\nSoUrCe ./env.ps1", "powershell", "powershell-source"],
    ["pnpm test > /dev/null", "powershell", "powershell-dev-null"],
    ["$env:CI = 'true'; pnpm test", "posix", "posix-powershell-env"],
    ["Write-Output 'export CI=true source ./env > /dev/null'", "powershell", undefined],
    ["printf '%s' '$env:CI = true'", "posix", undefined],
  ];

  for (const [command, dialect, violation] of cases) {
    assert.equal(classifyShellDialectViolation(command, dialect), violation, command);
  }
});
