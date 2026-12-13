---
id: template/repo-hygiene-files
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Agents on different platforms can check out the same generated text with different
line endings. A byte-for-byte drift check can then fail even though the generator
produced the intended content. Shared editor settings also reduce incidental
whitespace changes in parallel edits.

## Configuration

Add `* text=auto eol=lf` to the root `.gitattributes`. Match the repository
formatter in a root `.editorconfig` with `root = true`, `charset = utf-8`,
`end_of_line = lf`, an explicit indentation policy, and
`insert_final_newline = true`.

Keep full hashes of mechanical reformat commits in `.git-blame-ignore-revs`,
one per line. Use `git blame --ignore-revs-file .git-blame-ignore-revs <file>`
or configure it locally with
`git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## Message contract

If a generated text file drifts on checkout, show the file and ask the agent to
run `git check-attr text eol -- <file>` and set its text line endings in
`.gitattributes`.

## Evidence

Swarmready #22 identifies a preset drift failure mode with `core.autocrlf=true`.
A local Git checkout of the base preset reproduced the byte difference. The same
checkout with the attributes file preserved the original bytes.

## Cost

All 205 tracked files already used LF in the index and worktree before adoption.
Zero existing files needed normalization. These files add no lint or CI process.
The blame file can start with comments until the first mechanical reformat.

## Exceptions

Use path-specific attributes for binary files Git misclassifies or formats that
require another line ending. Add blame hashes only for mechanical changes that
leave behavior intact.
