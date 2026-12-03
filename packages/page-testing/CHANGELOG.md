# @pol/page-testing

This package manages its own semver independently of other packages.

## 0.1.1 — 2026-11-26

- Add an optional `prefix` parameter (default `""`) to `framed(root, city, prefix)` for testing pages rendered under a city URL prefix when viewing another city (zumind 0157).

## 0.1.0 — 2026-11-22

- New package: extract the `framed` page test harness verbatim from `@pol/ui-layout/testing`. Because `framed` composes both the layout row and the city row solely for tests, keeping it inside `@pol/ui-layout` created a circular dependency with `@pol/ui-city`.
