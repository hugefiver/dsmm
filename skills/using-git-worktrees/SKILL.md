---
name: using-git-worktrees
description: Use ONLY when the user explicitly asks to use a git worktree for isolated feature work. Do not auto-trigger. Creates a linked worktree, sets up the project, and verifies a clean baseline before development begins.
---

## DSH resource and authority contract

This is a DSMM-maintained native DSH skill; product names in examples, paths, and attribution remain descriptive, not a host switch.

- **Resources:** Load via the native skill tool only when triggered. Resolve relative references, scripts, and assets from the returned `resourceBase` directory, not from project cwd or a sibling checkout.
- **Tools and roles:** Use only exposed tools, schemas, and admitted native roles/categories; never invent APIs, legacy control fields, or synthetic suffix roles. Active role permissions, read-only ceilings, depth limits, and the terminal delegation contract override broader skill examples.
- **Language and shell:** Follow explicit user output-language requests or this Agent's captured locale (preserving code, identifiers, paths, commands, and quotes verbatim), and write commands in the active shell dialect.
- **Authorization and safety:** Installation, downloads, login/credential access, Git writes, and destructive actions require explicit authorization for that exact action. Read before editing, preserve unrelated work, keep browser/debug QA isolated, and report unverified surfaces honestly.

# Using Git Worktrees

> **Consent gate:** This skill activates ONLY when the user explicitly requests a worktree. Never proactively offer or create a worktree. If the user asks for "isolation" or "a separate branch" without saying "worktree," ask whether they want a worktree or a regular branch.

## When to Use

- The user explicitly says "worktree" (or confirms when asked)
- You need isolated development without disturbing the main working tree
- The repository is not a submodule (worktrees inside submodules are problematic)

## Why Worktrees

A worktree gives you a separate checkout of the same repository, linked to the same `.git` directory. You can build and test on one branch without switching your main checkout. Changes in the worktree are visible to git immediately; no stash/switch/unstash dance.

## The Flow

### Step 0: Detect Existing Isolation

Before creating anything, check whether you are already inside a worktree.

```powershell
# In pwsh — check if GIT_DIR differs from GIT_WORK_TREE
$gitDir = git rev-parse --git-dir 2>$null
$gitCommon = git rev-parse --git-common-dir 2>$null
if ($gitDir -and $gitCommon -and ($gitDir -ne $gitCommon)) {
  Write-Output "Already inside a worktree (git-dir=$gitDir, common-dir=$gitCommon). Aborting create."
  exit
}
```

If `git-dir` and `git-common-dir` differ, you are already in a linked worktree — do not create a nested one. Report this to the user and ask how to proceed.

**Submodule guard:** If the current directory is inside a git submodule, worktrees are unreliable. Check with `git rev-parse --show-toplevel` and verify the top-level is not a `.gitmodules` entry.

### Step 1: Create the Worktree

Use `git worktree add` only after explicit worktree authorization, through an actually permitted native shell. No DSH worktree service is assumed.

```powershell
# From the repository root — capture the current HEAD so you can verify local commits:
$startHead = git rev-parse HEAD
$branch = "feature/<short-descriptive-name>"
$worktreePath = "<repo-parent-dir>/<repo-name>-wt-<short-name>"   # In Zsh/POSIX, use worktree_path (never overwrite $path)

git worktree add -b $branch $worktreePath
```

**Verify starting commit:** Confirm the new worktree includes the intended local commits (`$startHead`). If the requested base ref diverges from `HEAD` or has unpushed local commits that would be excluded, stop and ask the user which base commit to branch from.

**Naming convention:** Place the worktree as a sibling of the main repo (`../<repo>-wt-<branch>`), not inside it. This avoids the worktree appearing in the main checkout's file listing.

**Ignore check for custom locations:** If the user explicitly asks to place a worktree inside a repository directory, verify the actual chosen directory is ignored with `git check-ignore -q $worktreePath` before creating it so worktree files are never tracked.

**Branch vs detached:** Prefer `-b <new-branch>` so the worktree is on a named branch. Use `--detach` only if the user explicitly wants a detached HEAD.

**Multi-repository plans:** When a plan spans multiple repositories, create a worktree on the same branch name in each affected repository rather than mixing one worktree with direct edits in another repo.

### Step 2: Project Setup

The worktree is a fresh checkout — dependencies and build artifacts are not shared. Re-run project setup inside the worktree directory.

```powershell
Set-Location $worktreePath

# Node / pnpm (DSMM uses pnpm)
pnpm install

# Cargo (if the project has Rust components)
# cargo build

# Python (if applicable)
# Run `poetry install` ONLY when `poetry.lock` exists or `pyproject.toml` contains `[tool.poetry]`.
# Otherwise use the project's actual installer (for example `uv sync` or `pip install -e .`).

# Go (if applicable)
# go build ./...
```

**Do not assume the setup is identical.** Build tools, lockfiles, and generated files must be regenerated in the worktree.

### Step 3: Verify Clean Baseline

Confirm the worktree is ready for development.

```powershell
# Verify branch
git branch --show-current

# Verify clean status
git status --short

# Verify the project builds and tests pass
pnpm run typecheck
pnpm test
```

If any check fails, stop and report to the user. Do not begin feature work on a broken baseline.

## Quick Reference

| Action | Command (pwsh) |
|---|---|
| List existing worktrees | `git worktree list` |
| Create worktree + branch | `git worktree add -b <branch> <path>` |
| Remove worktree | `git worktree remove <path>` |
| Prune stale worktree metadata | `git worktree prune` |
| Check if inside a worktree | `git rev-parse --git-dir` vs `--git-common-dir` |

## Common Mistakes

- **Creating a worktree inside the main checkout.** This pollutes the main tree. Always place worktrees as siblings, not children.
- **Forgetting to run project setup.** The worktree starts empty of `node_modules`, `target/`, etc. Build will fail until you re-install.
- **Not verifying the baseline.** If the worktree's `pnpm test` fails before you write any code, you cannot distinguish pre-existing failures from your changes.
- **Leaving stale worktrees.** When done, `git worktree remove <path>` cleans up. Stale worktrees accumulate and confuse `git worktree list`.

## Red Flags

- Never create a worktree without explicit user consent.
- Never create a worktree inside a submodule.
- Never assume the worktree shares `node_modules` or build artifacts with the main checkout.
- Never start feature work before verifying the baseline builds and tests pass.
- Never leave a worktree unremoved after the work is merged — clean up.

## When Done

Before removing a worktree, move any requested deliverable out of the worktree to its durable target path and report that final path in your response.

When the feature is merged or abandoned:

```powershell
Set-Location <repo-root>
git worktree remove <worktree-path>
git branch -d <branch>  # if merged; -D if abandoned
```
