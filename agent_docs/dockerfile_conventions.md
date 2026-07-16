# Dockerfile Conventions

Rules for the multi-stage Dockerfiles in this repo (`spawner/docker/spawner`,
`spawner/docker/scorer`, `spawner/docker/terraform-runner`) and for any lab
image the spawner builds. Read the checklist first; drop into a section only when
it applies.

## Checklist

1. Slim, pinned base image.
2. Each stage copies only the files it needs — no unrelated churn in cache keys.
3. Stable work early, volatile app code last.
4. Dependencies as their own cacheable layer, separate from source.
5. Install + clean in the **same** `RUN`.
6. Build with the heavy toolbox; copy only runtime artifacts into the final image.
7. Shared stages inherit from the broadest common ancestor.
8. `COPY --chown`, never `RUN chown -R`.
9. Cache expensive work on the smallest input that controls the output.

## Cache ordering

A layer's identity is `hash(inputs) + hash(parent)`; changing an input busts that
layer and everything below it. Order least- to most-volatile, and scope each
`COPY` to the **narrowest stage** that needs it — a file in a shared ancestor
forces unrelated leaves to rebuild.

- Install dependencies from the manifest/lockfile **before** copying source, so a
  source edit doesn't reinstall.
- Copy source **last** in the runner stage.
- For an expensive cached step, key it on the smallest input that controls the
  output, not the whole tree.

## Layer hygiene

Deleting a file in a later layer doesn't shrink the image — the bytes stay in the
earlier one. Install and clean (`apt-get install ... && rm -rf /var/lib/apt/lists/*`,
package-manager caches) in one `RUN`.

## Multi-stage: build fat, ship thin

Builder = junk drawer (compilers, full source, build deps). Runner = `COPY --from`
only the runtime artifacts; anything not copied is gone. Pick the broadest common
ancestor for shared stages so they cache once across images.

## Ownership

`RUN chown -R` rewrites every file into a fat layer. Set ownership during the copy:
`COPY --chown=app:app --from=builder ...`.

## BuildKit features

When using BuildKit-only syntax, pin it at the top of the file
(`# syntax=docker/dockerfile:1`).

- `COPY --parents <glob> ./` — glob-match **and** preserve directory structure.
- Secrets via `--mount=type=secret`; never bake credentials into layers.
