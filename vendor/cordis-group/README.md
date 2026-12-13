# @cordisjs/group

Pol vendors [Group 2.0.0-rc.0](https://github.com/cordiverse/cordis/tree/09f7b8f857b75aab7034398b69d943f46e61eba5/packages/group/src) from the same rc.15 revision as [the kernel](../cordis/README.md) and [Spec](../cordis-spec/README.md).

Group reconciles child declarations by ID. It preserves the raw wrapper during write-back, waits for departing children and retries settlement if the group changed while waiting. Pol uses the kernel's strict `deepEqual` so a change between `null` and an absent value reaches the child. The vendored Standard Schema declarations and helpers retain their license notices.

Build with `npm run build -w @cordisjs/group` after rebuilding Cordis and Spec. Commit the generated `lib/` with the source. See the [cross-project check](../cordis/README.md#rebuild-and-compare) for the pinned tests and the two Group behavior differences.
