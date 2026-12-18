# Biome formats the code (#153)

## Summary

The TypeScript and JavaScript of the repository are in one form, written by Biome, and CI fails on a file that is not. This is the first of the two pull requests of #153; the second adds a small set of lint rules. The commit that formats the code is the output of `npm run format` alone, so it is reviewed by running that command, not by reading its diff.

## Changes included

Configuration:

- `@biomejs/biome` 2.6.11, an exact development dependency (licence MIT or Apache-2.0). It does not use TypeScript's compiler API, so it does not keep the TypeScript 6 alias (#111) alive.
- `biome.json`: the formatter for the `*.ts`, `*.mts`, `*.js` and `*.mjs` files that Git does not ignore; two spaces, 100 characters a line, single quotes, semicolons, trailing commas and parentheses around the parameter of an arrow function. Of the choices that Biome leaves open, these changed the fewest lines. The linter and the sorting of imports are off; the lint rules come in the second pull request.
- `npm run format` writes the form, and runs Biome twice: Biome 2.6 gives some call chains their final form only in a second pass (11 files here), and a third pass changes nothing. `npm run check:format` fails on a file that is not in the form; CI runs it in the job "Typecheck, build and test", right after `npm ci`.
- `.gitattributes` gives those files LF line endings in every checkout, also on Windows, where Biome would otherwise see each line as changed.

The code:

- One commit is the output of `npm run format` on the commit before it.
- Biome wraps no comments. A second commit breaks the comment lines of `src/` that were longer than 100 characters (211, in 45 files) at the last space that fits, and moves the rest to the start of the next line of the same paragraph or onto a new line; a one-line JSDoc comment that did not fit became a block. It changes no other line.
- `.git-blame-ignore-revs` names both commits, so that `git blame` with that file (`git config blame.ignoreRevsFile .git-blame-ignore-revs`) and GitHub's blame view skip them.

Tests and documents:

- `tests/source-rules.spec.ts` checks that a line of `src/` is longer than 100 characters only because of a string, a template or a regular expression (`longLines` in `tests/source-rules.helper.ts`): what the formatter leaves, such as a comment, fails the test. Its samples show that it sees a long comment and a long line of code, and leaves a long string alone.
- The mutation check (`scripts/check-mutations.mts`) finds each of its lines by its text, and seven of those texts were broken over more lines by the formatter; they now name the formatted text.
- AGENTS.md (the commands, the rule and its check), the README ("Continuous integration"), CONTRIBUTING.md ("Code style") and a row in the decision index.

## Verification

- To be completed.

## Remarks

- Lines in `tests/` and `scripts/` may still have comments longer than 100 characters; the acceptance criterion of #153 and the new check cover `src/`.
- A long string stays on one line: the formatter does not split it, and splitting it by hand would make the text harder to find.
