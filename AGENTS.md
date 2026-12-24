<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Database migrations

Every migration must be backward compatible with the previous release. A rollback goes back to the old image, but never reverts migrations, so the old code has to work on the new tables. The old worker and web also keep running while a migration runs.

- **Expand first.** Add new tables, and new columns that are nullable or have a default. Old code must still be able to insert rows.
- **Remove later.** Drop a column, table or enum value only in a later release than the one that stopped using it.
- **Never rename or change a type in place.** Add the new column, write to both and copy the old rows, then switch the reads. Drop the old one in a later release.
- **New limits come last.** Add `NOT NULL`, `UNIQUE` or a check only when the previous release already follows it.
- `drizzle-kit generate` can write a drop or a rename by itself. Read the SQL in `drizzle/` before you commit it.
- Never edit a migration that was already released. Add a new one.
