# Third-party notices

create-ai-agent-setup includes or draws on the following work.

## ui-ux-pro-max-skill (data included)

- Source: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill, commit `b37ebc7`, folder `src/ui-ux-pro-max/data`.
- Included: `src/core/design/data/uupm.json` (compiled as `dist/core/design/data/uupm.json`), converted by
  `scripts/import-design-knowledge.cjs` from the CSV files: product types and palettes, reasoning rules,
  font pairings, Google Fonts subset metadata, styles, UX guidelines, app interface, chart, landing,
  motion and stack guidelines. Stack descriptions were left out. Every record keeps its file and row.
- Licence: MIT.

```text
MIT License

Copyright (c) 2024 Next Level Builder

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

## Google Fonts metadata (through ui-ux-pro-max-skill)

The font family → script subset list comes from `google-fonts.csv` of ui-ux-pro-max-skill above. No
font files are included. Fonts named in a generated design system are loaded by the project under the
fonts' own licences (mostly SIL Open Font License 1.1).

## Ideas and identifiers cited, nothing copied

- **Impeccable** (https://github.com/pbakaus/impeccable, commit `63469aa`, Apache-2.0): the anti-pattern
  ids cited as sources of several `gate.design-slop` rules. The checks, wording and code are written
  here; no text or code of Impeccable is included.
- **design-extract** (Manavarya09/design-extract, MIT): the idea of reading an existing design system
  before generating one. The code of `design extract` is written here.
- **WCAG 2.2** (W3C), **Apple Human Interface Guidelines**, **Material Design 3** and **Microsoft Fluent
  2**: cited by success criterion or page for platform and accessibility rules; not copied.
