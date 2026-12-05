# Quick Notes

Quick notes are drafts in the selected vault's `notes/` directory, separate from `concepts/` and `references/`. Resolve the target vault first; do not assume notes live in the application checkout. A saved note has `notes/<timestamp-and-title>/note.md` and, when needed, relative `assets/` images. Saving alone does not create a Reference, add a maintenance task, or make the note part of the knowledge graph.

## Dashboard Flow

1. Open **Quick notes** from the Dashboard. Create a blank note, import a Markdown file, or import a ZIP containing one Markdown document and its relative images. The editor supports adding images and saving the draft locally. A Viki conversation can also be exported directly to a quick note with its images.
2. Reopen and edit the saved note as needed. Notes show whether they have been captured and whether saved changes await submission. **Add to Inbox** is available for an uncaptured saved note; it packages the Markdown and images, queues extraction, and preserves the package as an original. Once captured, the action becomes **Update version**: save edits first, then submit a replacement of the same original through document versioning. The previous original, Reference, and assets are archived; extraction and the normal maintenance queue resume without creating a duplicate Reference. A new Dashboard capture can be repaired and distilled automatically according to Automatic maintenance settings. Version updates still enter the maintenance queue. Existing captures can be linked by a verified matching original note package, not by title alone.
3. Follow the [ingest and maintenance workflow](workflows.md): inspect the queued extraction, repair a `needs-followup` Reference if necessary, then distill an `inbox` or `stale` Reference into linked Concepts. Keep the local note and the captured Reference distinct; later edits to the draft do not automatically update captured evidence.

Deleting a quick note removes its `notes/<id>/` folder, including local images, after confirmation. It is not a substitute for deleting a separately captured Reference or Concept. Do not delete or ingest a draft unless the user requested that action. The remote Skill bridge does not expose quick-note operations; do not silently redirect a remote request to a local vault.

The note list initially sorts by most recently updated. Dragging a note or using its move arrows persists the displayed order without a separate mode selector. Later edits keep those manual positions; new notes are inserted at the top.
