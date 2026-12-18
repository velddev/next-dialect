# Dialect (velddev/next-dialect)

## Goal
- Make next-dialect adoptable by a large existing next-intl app as its i18n end state.
- Every change keeps dialect's core promise: strings compiled into the chunks that use them, with no client catalog.

## Git
- Never force-push or rewrite pushed history. Merge, don't rebase.
- No Co-Authored-By or "Generated with" footers on commits or PRs.
- PR bodies go through `gh pr create --body-file`.

## Work
- Scratch work goes under ~/.cache, never /tmp.
- Every feature comes with tests in the existing three layers: unit, the example app's HTTP/artifact assertions, and Playwright e2e.
- Benchmarks stay honest: compare against a correctly configured next-intl, not a default one.
