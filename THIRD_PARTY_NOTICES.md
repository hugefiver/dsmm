# Third-Party Notices

This repository (`@dsmm/dsmm`) is licensed under the root [LICENSE](LICENSE) (`LicenseRef-AAAPL`). Third-party and upstream-adapted materials included in this package retain their original copyrights, notices, and licenses as listed below. These notices do not relicense upstream files or change the AAAPL licensing of the rest of DSMM.

---

## 1. Senpi / pi-mono Prompt Calibrations (MIT)

Applies to:
- `prompts/source/deepwork/{gemini-4-neon,deepseek-v4-1-flash}.md`
  - Adapted from `@code-yeongyu/senpi` `2026.12.29-5`, commit `25b6f4318d8dafcd8478cf5baa80d2bcbc6ebc28` (`packages/coding-agent/src/core/extensions/builtin/prompt-preset`)
- `prompts/source/deepwork/{gpt-compact,claude-opus-5-6}.md` and task tracking in `prompts/source/shared/working-principles.md`
  - Adapted from `@code-yeongyu/senpi` `2026.12.25-6`, `packages/coding-agent/src/core/extensions/builtin/prompt-preset` (compact GPT: `e8a6e9d3b6`; Opus 5.6: `1a0755d774`, `00ab666532`; task updates: `28520f3146`)
- `prompts/source/deepwork/gpt-6-3-astra.md`
  - Adapted from `@code-yeongyu/senpi` `2026.12.12`, commit `35b6f67742514ebb2458ceae651fca555100e83c` (`packages/coding-agent/src/core/extensions/builtin/prompt-preset`)
- `prompts/source/deepwork/kimi-k3-1.md`
  - Adapted from `@code-yeongyu/senpi` `2026.11.3-3`, commit `29eedcbe7c0cdf1c89eac7c94d4093b485925303` (`packages/coding-agent/src/core/extensions/builtin/prompt-preset`)

Local adaptation: identity-neutral guidance under DSMM's role, host, authorization, delegation, and verification contracts.

```text
MIT License

Copyright (c) 2025 Mario Zechner (upstream pi-mono)
Copyright (c) 2026 Yeongyu Kim and senpi contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. obra/superpowers Skills (MIT)

Applies to local adaptations under:
- `skills/brainstorming/` (v7.1.0 baseline)
- `skills/writing-plans/` (v7.1.0 baseline)
- `skills/subagent-driven-development/` (v7.1.0 baseline)
- `skills/requesting-code-review/` (v7.1.0 baseline)
- `skills/receiving-code-review/` (v6.2.0 baseline)
- `skills/dispatching-parallel-agents/` (v6.2.0 baseline)
- `skills/using-git-worktrees/` (v7.1.0 baseline)

Source: https://github.com/obra/superpowers

```text
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 3. ast-grep Skill (MIT)

Applies to `skills/ast-grep/`.

- Source: https://github.com/code-yeongyu/ast-grep-skill @ `3148c69`, synced with OMO `573e7885f6` (per-user cache bin dir, `sys.dont_write_bytecode = True`, and CLI/pattern doc fixes; fallback binary pin retained at `ast-grep` `0.45.0`)

```text
MIT License

Copyright (c) 2026 Yeongyu Kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 4. avoid-ai-slop Skill (MIT)

Applies to `skills/avoid-ai-slop/`.

Adapted from the [engineering](https://github.com/lennney/stop-that-shit/blob/main/skills/stop-that-shit/SKILL.md) and [writing](https://github.com/lennney/stop-that-shit/blob/main/skills/stss/SKILL.md) guidance in Stop That Shit.

```text
MIT License

Copyright (c) 2026 Stop That Shit contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 5. coding-agent-sessions Skill (Sustainable Use License 1.0)

Applies to `skills/coding-agent-sessions/`.

- Source: `code-yeongyu/oh-my-openagent`, `packages/shared-skills/skills/coding-agent-sessions/`, at revision `f2872273d6866026a2262315e54dbf21760154d3`, with selective backports through `573e7885f6`
- Relevant upstream history includes commits `dff394666c766a1e683e71f4d68a2f6b66986eea`, `f2a1d761b93c4e75e7a1aec20a0a97c51667f645`, `aaaba202bcf2cd8ed84020f9dda31ef7ab309cc2`, and `cb8d15136bb395af7368cc8ce2528f12ac277c5e`
- Upstream attribution: Copyright (c) Yeongyu Kim and contributors
- Local modifications: retains the Python 3.11+ standard-library implementation (omitting upstream development-only files `pyrightconfig.json`, `scripts/tests/`, Codex `agents/openai.yaml`) and adapts it with DSH resource/authority boundaries, `~/.omo` discovery for `senpi`, intermediate `user_message` search matching, `sys.dont_write_bytecode = True` / `python3 -B`, and host-neutral OpenCode subagent examples.
- DAP adapter arguments and runtime reference corrections in `skills/debugging/` adapt `code-yeongyu/oh-my-openagent` `6af94fd05c`.
- The DAP client interface follows the `debug` tool in [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/omp2).
- Directory scoring and source verification in `skills/init-deep/` and `skills/report-fidelity/` adapt `code-yeongyu/oh-my-openagent` `b924ab534c` and `2047edfeed`.
- `skills/frontend/references/perfection/state-and-flow.md`, `skills/frontend/references/design/dribbble.md`, and state/flow, visual-research, and layout-stability/QA guidance in `skills/frontend/SKILL.md`, `skills/frontend/references/design/{README,_INDEX,clone-from-url,design-system-architecture,interaction-skill}.md`, and `skills/frontend/references/visual-qa.md` are local host-neutral adaptations informed by OMO commits `59b4ac1f67`, `dc44c97abc`, `317fd11bb2`, `573e7885f6`, and `d6cd0295df` rather than verbatim upstream copies.

```text
# License

Portions of this software are licensed as follows:

- All third party components incorporated into the oh-my-opencode Software are licensed under the original license
  provided by the owner of the applicable component.
- Content outside of the above mentioned files or restrictions is available under the "Sustainable Use
  License" as defined below.

## Sustainable Use License

Version 1.0

### Acceptance

By using the software, you agree to all of the terms and conditions below.

### Copyright License

The licensor grants you a non-exclusive, royalty-free, worldwide, non-sublicensable, non-transferable license
to use, copy, distribute, make available, and prepare derivative works of the software, in each case subject
to the limitations below.

### Limitations

You may use or modify the software only for your own internal business purposes or for non-commercial or
personal use. You may distribute the software or provide it to others only if you do so free of charge for
non-commercial purposes. You may not alter, remove, or obscure any licensing, copyright, or other notices of
the licensor in the software. Any use of the licensor's trademarks is subject to applicable law.

### Patents

The licensor grants you a license, under any patent claims the licensor can license, or becomes able to
license, to make, have made, use, sell, offer for sale, import and have imported the software, in each case
subject to the limitations and conditions in this license. This license does not cover any patent claims that
you cause to be infringed by modifications or additions to the software. If you or your company make any
written claim that the software infringes or contributes to infringement of any patent, your patent license
for the software granted under these terms ends immediately. If your company makes such a claim, your patent
license ends immediately for work on behalf of your company.

### Notices

You must ensure that anyone who gets a copy of any part of the software from you also gets a copy of these
terms. If you modify the software, you must include in any modified copies of the software a prominent notice
stating that you have modified the software.

### No Other Rights

These terms do not imply any licenses other than those expressly granted in these terms.

### Termination

If you use the software in violation of these terms, such use is not licensed, and your license will
automatically terminate. If the licensor provides you with a notice of your violation, and you cease all
violation of this license no later than 30 days after you receive that notice, your license will be reinstated
retroactively. However, if you violate these terms after such reinstatement, any additional violation of these
terms will cause your license to terminate automatically and permanently.

### No Liability

As far as the law allows, the software comes as is, without any warranty or condition, and the licensor will
not be liable to you for any damages arising out of these terms or the use or nature of the software, under
any kind of legal claim.

### Definitions

The "licensor" is the entity offering these terms.

The "software" is the software the licensor makes available under these terms, including any portion of it.

"You" refers to the individual or entity agreeing to these terms.

"Your company" is any legal entity, sole proprietorship, or other kind of organization that you work for, plus
all organizations that have control over, are under the control of, or are under common control with that
organization. Control means ownership of substantially all the assets of an entity, or the power to direct its
management and policies by vote, contract, or otherwise. Control can be direct or indirect.

"Your license" is the license granted to you for the software under these terms.

"Use" means anything you do with the software requiring your license.

"Trademark" means trademarks, service marks, and similar rights.
```

---

## 6. Frontend Skill Bundled References

The DSMM-maintained frontend router, index, guidance, and modifications remain under the root `LICENSE` (`LicenseRef-AAAPL`). The separable third-party files bundled under `skills/frontend/references/` retain their original licenses below. `scripts/frontend-recipe.mjs` and `scripts/frontend-materialized.json` identify the fixed source commits and files.

`aside.md` and `clone-from-url.md` follow the workflow of the MIT-licensed [ai-website-cloner-template](https://github.com/JCodesMore/ai-website-cloner-template/tree/8dd9cb47dde0d49fec06ee1d69bedd04840f3c95) without copying template source.

Trademark notice: Product names, brands, typefaces, and trademarks referenced in design-system documentation remain their owners' property. These references grant no trademark, font-binary, logo, or proprietary-asset rights, and do not imply affiliation or endorsement.

### 6.1 Open Design (Apache-2.0)

Applies to brand and aesthetic-archetype design-system files under `skills/frontend/references/design/<system>.md` (excluding project-original `aside.md`, `README.md`, `_INDEX.md`, `clone-from-url.md`, `design-system-architecture.md`, `dribbble.md`, `interaction-skill.md`, `react-dev-tooling-skill.md`, and the taste-skill files below).

- Source: https://github.com/nexu-io/open-design
- Pinned commit: `cf58d3857424853f2307c92566c48cdd314c2c12`
- Mapping: `design-systems/<system>/DESIGN.md` -> `skills/frontend/references/design/<system>.md` (dots replaced with dashes in upstream directory lookup). No root `NOTICE` file exists in this upstream commit.
- **Modified by DSMM:** `apple.md`, `atelier-zero.md`, `bmw-m.md`, `bugatti.md`, `cal.md`, `cloudflare-kumo.md`, `cursor.md`, `kami.md`, `mastercard.md`, `perplexity.md`, `playstation.md`, `starbucks.md`, `theverge.md`, `urdu.md`, `wired.md`, and `xiaohongshu.md` omit source, extraction-tool, integration, and publication metadata. The icon alternative suggested in `perplexity.md` is Heroicons (MIT).
- `cloudflare-kumo.md`: OpenDesign's unofficial integration of [Kumo](https://kumo-ui.com/) ([cloudflare/kumo](https://github.com/cloudflare/kumo/tree/0c5832575c99988917b81cd752002e10f3dc9c7a), `@cloudflare/kumo` 2.9.2, MIT, Copyright (c) 2026 Cloudflare, Inc.). No endorsement or partnership is implied.
- `kami.md`: Aesthetic inspiration drawn from [tw93/kami](https://github.com/tw93/kami) (MIT, © Tw93 and contributors). OpenDesign adapts its print-first tokens, type rules, and ten invariants.

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for describing the origin of the Work and
      reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Support. While redistributing the Work or
      Derivative Works thereof, You may choose to offer, and charge a
      fee for, acceptance of support, warranty, indemnity, or other
      liability obligations and/or rights consistent with this License.
      However, in accepting such obligations, You may act only on Your
      own behalf and on Your sole responsibility, not on behalf of any
      other Contributor, and only if You agree to indemnify, defend,
      and hold each Contributor harmless for any liability incurred by,
      or claims asserted against, such Contributor by reason of your
      accepting any such warranty or support.

   END OF TERMS AND CONDITIONS

   Copyright 2026 Open Design contributors
```

### 6.2 taste-skill (MIT)

Applies to `skills/frontend/references/design/{taste-skill,taste-copywriting}.md`.

- Source: https://github.com/Leonxlnx/taste-skill
- Pinned commit: `bada7b70eb0c0f0d59ebfeac5c3022d54646b0eb`
- DSMM extracts the reference bodies without skill registration metadata, host hooks, or instructions for unbundled tools and templates.

```text
MIT License

Copyright (c) 2026 Leonxlnx

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
