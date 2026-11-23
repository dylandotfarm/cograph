# Version control for cograph: snapshots, operations, or both

Status date: 2026-11-23.

## 1. The question

Many agents and several people change one cograph project at the same time. Each agent works in
its own git worktree, on its own branch. An agent changes the project in two ways. It edits text
source, or it runs a script that edits the source. People also add binary source files:
textures, footage, sound, `.aep` and `.blend` files. People review the renders.

The project owner asks which model of version control to use:

- **(a) State-based.** Git stores snapshots of text files (canonical JSON, USD `.usda`). A diff
  of two snapshots shows the change.
- **(b) Operation-based.** An append-only graph records each change as an operation. For example,
  "agent A ran `move_layer.py` on these source files, and it changed these source files". Git
  stores the script. The graph records that the script ran.
- **(c) A hybrid** of the two.

### Scope

Version control in cograph covers **the source only**: text source, scripts and binary source
assets. It does not cover renders. A version is like a new save of an After Effects project
file ("`spot_v012.aep`"). The user keeps renders where they like. A render can name the source
version that made it, as a label, but cograph does not store or track the render.

Bit-exact renders are a non-goal. An effect with randomness or a different GPU can give a
different image from the same source, and that is acceptable.

### Short answer

Use a hybrid, with clear roles:

1. **Git snapshots are the source of truth** for the text source. Do not rebuild the project
   from a list of operations. A script that ran on one state can give a different result on a
   changed state, and an agent never writes the same script twice.
2. **An append-only change log** records how the source changed: which script or edit, by which
   agent or person, on which source files (by hash), in which commit and thread. It answers
   "who changed this layer, and why". It adds to git; it does not replace git.
3. **A content-addressed store** (keys are SHA-256 hashes) holds the binary source assets. The
   server speaks the Git LFS protocol to clients, so normal git tools work.
4. **Locks** protect binary files that no tool can merge. A lock stays until the change merges
   to `main`, as Smart Locks in Unity Version Control do.
5. **A version** is a named save point of the source: a git tag with a number and a note. A
   render carries the version label so that a reviewer knows what it shows.

Section 7 gives the data model. Section 7.7 says what to build first and what to adopt.

## 2. Comparison table

| Property | (a) Git + text snapshots | (b) Operation log only | (c) Hybrid (recommended) |
| --- | --- | --- | --- |
| Source of truth | The snapshot in each commit | The ordered list of operations | Git snapshots; the log records "how" and "why" |
| Merge | Three-way text merge; a merge driver for canonical JSON; USD-style override layers | Operations must commute, or a person must order them. Scripts in general do not commute | Git merges the source. The logs merge as a set union, because records never change |
| Replay needed? | No. Checkout gives the exact state | Yes, to get the state. A script on a changed state can give a different result | No. A person can re-run a recorded script on purpose, as a new change |
| Storage | Small for text. Binaries need LFS or a store | Small, but the system still needs the binaries | Text in git; binaries by hash in one store |
| "Who changed this, and why?" | `git log` and `git blame` show the text change, not the script or the intent | Good, if every change goes through the log | Good. Each commit links to its change record: script, actor, inputs, outputs |
| Blame per layer | `git blame` per line of a layer file | Per operation | `git blame`, with each commit linked to its change record |
| Undo | `git revert`, or reset the branch | Inverse operations; hard for scripts | `git revert` of the commit; the log records the revert as a new change |
| Branches | Cheap; one worktree for each thread | Needs its own branch model | Git branches; each change record holds its branch and commit |
| Binary source assets | Not handled by git alone | Not handled by the log alone | One store by hash, LFS transport, locks |
| Tools exist today | Yes (git, LFS, jj) | Few for this domain | Mostly yes; cograph adds the change recorder and the UI |

## 3. State-based and operation-based models

### 3.1 The trade-off

A state-based system stores what the project is. An operation-based system stores what people
did to it. Each model can derive the other in theory. In practice each model is good at
different questions.

- **State is good for checkout, a review of a diff, and a merge of structured text.** Dolt
  shows how far a state model can go. Dolt is a SQL database with git-style branches. It
  merges cell by cell, and in 2026 it added a merge across more than one merge base
  ([Dolt blog](https://www.dolthub.com/blog/2026-10-27-dolt-multiple-merge-bases/)). The cograph
  format (one entity per file, canonical JSON, a merge driver) gets a similar result with git:
  two agents who edit two different layers never touch the same file.
- **Operations are good for intent and audit.** "Agent B moved the logo 20 px left with
  `move_layer.py`, because of note 14" is clearer than a diff of four numbers.

An operation log alone has a weak point: the state comes from a replay. For cograph, an
operation is often a Python script that an agent wrote. The result of the script depends on
the state that it reads. After a merge or a rebase, that state is different, so a replay can
give a different result or fail. Two scripts also do not commute in general: "scale all layers
by 2" and "add a layer" give different results in different orders. So the log must record the
result of each operation, and that result is the git snapshot.

### 3.2 Prior art

- **Darcs and Pijul (patch theory).** Pijul models a file as a graph of lines. Patches that
  commute can apply in any order, so cherry-pick and merge are correct by construction. Pijul
  released `1.0.0-alpha.1` in June 2026. The maintainers added a fuzzer after AI agents that
  used Pijul in parallel found bugs
  ([Pijul discourse](https://discourse.pijul.org/t/is-there-a-roadmap-for-pijul-after-the-recent-beta-releases/1411)).
  The theory works on lines of text. It does not make two scripts commute. The tool ecosystem
  (hosts, LFS, editors, agents) expects git. **Lesson:** do not adopt Pijul. The useful idea is
  "a change with an identity", and a git commit with a change record gives most of it.
- **Jujutsu (jj).** jj records every repository operation (commit, rebase, branch move) in an
  operation log. `jj undo` and `jj op restore` move the whole repository back to an earlier
  operation
  ([tutorial](https://lookbusy1344.github.io/jujutsu-tutorial/fixing-problems/the-operation-log.html)).
  Each entry stores the state of the repository after the operation, so it is a log of
  snapshots, not of edits to replay. Version 0.46 colocates jj workspaces with real git
  worktrees
  ([review](https://dev.to/mrsaynothing/jujutsu-v046-reviewed-what-changed-and-who-should-move-4g2)).
  **Lesson:** the cograph change log has the same shape. Each record points to the commit
  before and the commit after.
- **Event sourcing.** An event-sourced system stores events and derives the state from them.
  Real systems also store snapshots, because a replay of all events is slow and the event
  schemas change. **Lesson:** keep each record immutable, give it a schema version, and never
  depend on a replay for the current state.
- **CRDTs (Automerge, Yjs, Loro).** A CRDT (conflict-free replicated data type) merges
  concurrent edits with no central server. Automerge 3 cut memory use by more than 10 times.
  Loro 1.x keeps a DAG of versions with "frontiers" and version vectors
  ([Loro versions](https://loro.dev/docs/advanced/version_deep_dive)). CRDTs are good for a live
  co-edit of one document, such as a board or a note thread. They are not good for source that
  agents edit as files in separate worktrees and that a person must review as a diff.
  **Lesson:** consider Loro or Yjs later for live boards. Do not use a CRDT for project source.
- **Figma multiplayer.** Figma does not use a true CRDT. The server is the authority. It keeps
  the last value for each property of each object, and it writes a checkpoint of the whole
  file every 30 to 60 seconds
  ([Figma blog](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)).
  **Lesson:** fine-grained identity (object, property) removes most conflicts. The cograph rule
  "one entity per file, one key per line" does the same for git.
- **Omniverse Nucleus.** Live layers (`.live`) send deltas to other users in real time.
  Checkpoints are snapshots of a file on the server. NVIDIA retired Nucleus Workstation and
  Nucleus Cache in October 2025. Live Sync stays on the Enterprise Nucleus Server
  ([NVIDIA legacy tools](https://developer.nvidia.com/omniverse/legacy-tools)). **Lesson:** even
  a live, delta-based system keeps snapshots. Do not depend on Nucleus.
- **USD layer stacks.** A USD stage is a stack of layers. A stronger layer overrides a weaker
  one, attribute by attribute. A layer stack orders opinions by strength, not by time.
  **Lesson:** the cograph override layers (design section 5) remove conflicts between authors.
  Git still gives the order in time.
- **Houdini, Nuke and PDG.** A node graph is procedural history that a person can edit. The
  source is the recipe, not the result. **Lesson:** a cograph build script (`build.py`) is a
  node graph in text. It belongs in git as source, as any other text file does.
- **Photoshop and Blender undo.** Photoshop history and Blender global undo both keep state
  snapshots (Blender uses "memfile" snapshots) behind the list of steps. Nondestructive
  editing (adjustment layers, modifiers) puts the operations into the saved file, so the file
  itself holds the history. **Lesson:** this is the cograph model. Make the edit part of the
  source, and store the source as state.
- **After Effects "Increment and Save".** A motion-graphics artist keeps versions as numbered
  saves of the project file. This is the user's mental model of a version, and the cograph
  `version` record copies it (section 7.2).

## 4. Provenance records

### 4.1 Borrow the record shape from build tools

DVC, Bazel and Nix record each step as a command, the hashes of its inputs and the hashes of
its outputs. DVC writes this to `dvc.lock`
([dvc.yaml docs](https://doc.dvc.org/user-guide/project-structure/dvcyaml-files)). cograph needs
the same record for a change to the source: the script, the source files that it read, and the
source files that it wrote, each by hash. cograph does not need the cache part of these tools.
Its goal is to explain the source, not to skip work.

Oxen.ai and lakeFS version large data sets with Merkle trees and branches
([Oxen](https://github.com/Oxen-AI/Oxen)). They show that a git-like model scales to terabytes.
They add nothing that git plus a store does not give for a cograph project.

### 4.2 Standards

- **W3C PROV** defines three types: Entity (a file), Activity (a run) and Agent (a person or a
  program), and relations such as `used`, `wasGeneratedBy` and `wasAssociatedWith`
  ([PROV-O](https://www.w3.org/TR/prov-o/)). The cograph change log maps to PROV directly. Use
  the PROV terms in the schema, so that an export is easy.
- **OpenLineage** describes a run as a tuple of run, job, inputs, outputs and facets
  ([spec](https://openlineage.io/docs/spec/object-model/)). Its facets are a good model for
  extra metadata, such as the tool version. It targets data pipelines. Do not run an
  OpenLineage server.
- **C2PA (Content Credentials)** puts a signed manifest into a delivered media file
  ([C2PA 2.2](https://spec.c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html)).
  It applies to renders, which are out of scope. A studio can add it at delivery.
- **OpenAssetIO** (ASWF) is a standard API between tools and asset management systems. Version
  1.0.0 is stable, and Nuke 16 has support
  ([ASWF](https://tac.aswf.io/meetings/2025-09-17/2025-09-17.html)). It lets a DCC tool resolve
  a reference such as `cograph://asset/logo?v=3` to a file. It is a good later integration for
  Nuke and Katana users.

## 5. Binary source assets

### 5.1 Options

| System | Model | Locks | Fit for cograph |
| --- | --- | --- | --- |
| Git LFS | Pointer file in git; bytes on an LFS server | Yes: `lockable` files are read-only until locked; push checks locks | Good transport. Whole-file storage, no dedup |
| Xet (Hugging Face) | Content-defined chunks (about 64 KB), packed into "xorbs" | No | Best dedup for large files that change a little. Open protocol and client (`xet-core`) |
| git-annex | Symlinks in git; bytes in many remotes | No (but has "numcopies") | Strong for archives; hard for artists on Windows |
| Perforce Helix Core (P4) | Central server; file revisions | Exclusive checkout (`+l`) | The studio standard for binaries. Not git, and costly |
| Unity Version Control (Plastic) | Central or distributed; branches | Smart Locks follow the change across branches | Good lock model to copy |
| Diversion | Cloud VCS for games | Hard locks on paid plans | Not git; closed |
| Anchorpoint | Git + LFS with a desktop GUI | Own lock server; locks a binary on edit, releases on push | Proof that git + LFS + automatic locks work for artists |
| Oxen.ai, DVC, lakeFS | Data versioning | No | For data sets, not for live projects |

Sources: [Git LFS locking](https://github.com/git-lfs/git-lfs/blob/main/docs/api/locking.md),
[Xet dedup](https://huggingface.co/docs/xet/en/deduplication),
[Xet chunking](https://huggingface.co/docs/xet/en/chunking),
[Perforce +l](https://portal.perforce.com/s/article/3114),
[Unity Version Control](https://unity.com/features/version-control),
[Diversion](https://www.diversion.dev/),
[Anchorpoint locks](https://docs.anchorpoint.app/git/file-locking/).

### 5.2 How studios track asset versions

ShotGrid (now Autodesk Flow Production Tracking), ftrack, Ayon and Kitsu use one idea: a
**published version is immutable**.

- Ayon uses three levels: a product (for example "the logo texture"), a version (v001, v002)
  and representations (for example EXR and PNG)
  ([Ayon API](https://deepwiki.com/ynput/ayon-python-api/4.3-products-versions-and-representations-apis)).
- ShotGrid splits the `PublishedFile` (the data) from the `Version` (the item that people review
  and write notes on)
  ([ShotGrid developer docs](https://developers.shotgridsoftware.com/b867b4b0/)).

cograph needs two kinds of binary file. A **work file** (the `.aep` or `.blend` that a person
opens) is mutable and takes a lock. An **imported asset** (a texture, a footage plate, a sound
file) is immutable once it is in the store. A new texture is a new hash, and the source points
to the new hash.

### 5.3 Texture and footage concerns

- **UDIMs.** One texture is many files (`albedo.1001.exr` to `albedo.1020.exr`). Store each tile
  as one object, and store a manifest that maps tile numbers to hashes. An edit to one tile
  then stores one new object.
- **Derived files (`.tx`, mipmaps).** A tool (`maketx`, `oiiotool`) makes these from a source
  texture. They are not source. Do not version them. A worker rebuilds them when they are
  missing.
- **Footage and image sequences.** A source plate is often an EXR or DPX sequence. Store one
  object per frame and a sequence manifest, as for UDIMs.
- **Whole-file hash or chunks.** A compressed EXR or PNG changes most of its bytes when one
  pixel changes, so chunk dedup gives little. Chunk dedup helps on large files that change in
  small places: `.blend`, `.aep`, `.psd` and uncompressed WAV. Measure the store growth before
  you add it.

### 5.4 Locks

1. Mark each unmergeable type as lockable in `.gitattributes` (the Git LFS convention).
2. A person or an agent takes a lock before an edit. The client makes unlocked lockable files
   read-only.
3. A lock belongs to a user and a thread. It stays until the thread merges to `main`, or until
   the holder releases it. This is the Smart Locks rule. A lock that ends at push is not enough
   with many branches, because another branch still has the old file.
4. The server refuses a push or a merge that changes a file under the lock of another user.
5. An agent that must change a `.blend` with a script also takes the lock. If the lock is not
   free, the agent tells the thread and waits.

## 6. Versions and renders

- **A version is a save point of the source.** It is a git tag (`v012`) on a commit, with a
  number, a name, an author and a short note. It is the same idea as "Increment and Save" in
  After Effects, but for the whole project. A thread can make draft versions on its branch. A
  version on `main` is the one that a team talks about.
- **A render is not a tracked artifact.** The user keeps renders where they like: a local disk,
  a shared drive or a review tool. cograph does not store, hash, cache or dedup renders.
- **A render carries a label.** The render step writes the version label and the commit into
  the file metadata or the file name, for example `spot_v012_a1b2c3.mov`. The review UI reads
  the label and links the render to the version.
- **Notes attach to the version and a frame range,** not to the render file. If a person renders
  the same version again and the image differs a little, the notes still apply.
- **Delta storage and frame-level dedup of video are out of scope,** because cograph stores no
  video. A studio that wants them can use its existing media storage.

## 7. Recommendation for cograph

Note: `docs/DESIGN.md` section 8 changes this recommendation for binary assets. The owner decided that binary assets stay in the systems of the users. cograph keeps a local copy in a project asset store, and a manifest of hashes in git. The design does not use the Git LFS protocol or locks.

### 7.1 Two kinds of script

- **An edit script** changes the source once. Example: an agent writes and runs
  `move_layer.py`, and it changes `comps/010/layers/logo.json`. Git commits the result (the
  diff). The change log records the run. The store keeps the script as a blob, and the team can
  also keep it in git under `changes/` if it wants to read it there. A later merge uses the
  diff, not a replay of the script.
- **A build script** is part of the source. Example: `shots/010/build.py` makes a Blender scene
  from data. Git holds it as it holds any text file. An edit to it is a normal change.

### 7.2 Record types

All records are immutable. The ID of a record is a ULID (a sortable unique ID) or, for blobs,
the content hash. The server keeps the records in SQLite and exports them as JSON lines.

**`blob`**: one binary source object.
`hash` (sha256), `size`, `media_type`, `probe` (width, height, frame rate, duration, color
space), `original_name`, `added_by`, `created_at`.

**`sequence`**: an ordered set of blobs, for UDIM tiles and footage frames.
`hash` (hash of the manifest), `kind` (udim or frames), `items` (list of index and blob hash).

**`change`**: one change to the source. This maps to a PROV Activity.
- `id`, `kind`: `edit` (an agent or a person edited text), `script` (a script changed source),
  `import` (a binary asset came in), `tool-save` (a person saved an `.aep` or a `.blend`),
  `merge`, `revert`
- `thread_id`, `branch`, `actor` (user ID or agent session ID), `on_behalf_of` (the person who
  started the thread), `reason` (free text, or a link to the note that asked for the change)
- `commit_before`, `commit_after`
- `script` (blob hash, for `kind: script`), `command`, `tools` (name and version, for
  information only)
- `inputs`: list of `{path, hash}`: the source files that the change read
- `outputs`: list of `{path, hash_before, hash_after}`: the source files that it wrote
- `parent_changes`: earlier changes whose outputs this change read
- `status`, `started_at`, `ended_at`, `log` (blob hash of stdout and stderr)

**`version`**: a named save point.
`id`, `number`, `name`, `commit`, `tag`, `branch`, `author`, `note`, `status` (draft, in
review, approved, superseded), `previous_version`.

**`note`** and **`approval`**: as in the design. Each points to a `version` and a frame range.
A note can also hold the path of the render file that the reviewer watched, as a plain string.

**`lock`**: `path`, `holder` (user or agent), `thread_id`, `branch`, `created_at`,
`released_at`, `release_reason` (merged, released, broken by the owner). The server appends a
new record to release a lock. It does not edit the old record.

**`ref_event`**: a branch moved, a thread merged, a version was approved. This is the cograph
form of the jj operation log. It lets the UI show "what happened in this project today".

### 7.3 Links to git

- Each commit that a recorded change makes has a trailer: `Cograph-Change: 01JD...`.
- A commit with no trailer (for example, a person who committed from a terminal) still works.
  The server makes a minimal `change` record for it when it receives the push.
- Source files refer to imported assets by hash (`"src": "sha256:9f2c..."`), as the interchange
  report recommends. Work files that a person opens from the worktree (`.aep`, `.blend`) use
  LFS pointer files. Both point into one store.
- The change log lives on the server, not in git. Git notes are an optional mirror for an
  export. Records in git would add noise to each diff and each merge.
- **The branch view** of the log: a change belongs to a branch if its `commit_after` is in the
  history of that branch. The UI asks git for the list of commits, then selects the changes.

### 7.4 Merge

1. Git merges the text source. The cograph merge driver handles canonical JSON, and override
   layers remove most conflicts between authors.
2. The change logs need no merge. Records never change and have unique IDs, so the union of two
   logs is always correct. (In CRDT terms, the log is a grow-only set.) The merge itself is one
   new `change` record with `kind: merge`.
3. A binary file under a lock cannot conflict, because only one holder can change it. If two
   people changed one binary file with no lock, a person chooses one side in the UI. The server
   records the choice as a `merge` change.
4. An approved version stays approved. It names a commit, and that commit does not change. The
   next version on `main` after the merge needs its own review.

### 7.5 The reviewer UI

A reviewer watches a render with the label `v012`. The UI shows:

- **This version:** `v012`, commit `a1b2c3`, made by thread "logo bounce", status "in review".
- **Changes since the last approved version:** a list of `change` records between `v011` and
  `v012`. Each row shows the actor (agent B, or Maria), the kind, the reason, the script and
  the diff. Example: "agent B ran `move_layer.py` because of note 14: `logo.json` position
  changed from (960, 540) to (940, 540)".
- **Assets:** each binary asset that changed, with a thumbnail, the person who imported it and
  the old and new hashes. Example: "`logo.png` v3, uploaded by Maria".
- **Blame per layer:** for a layer, `git blame` of its file, with each line linked to its
  `change` record.

The query is a walk of the graph: version, then commits, then change records, then the
changes that made their inputs. Each step is one indexed lookup in SQLite.

### 7.6 Undo

To undo a change, revert the commit that it made. The server records the revert as a new
`change` with `kind: revert` and a link to the old change. A thread can roll back with a branch
reset, which the server records as a `ref_event`. A version never goes away. A newer version
supersedes it.

### 7.7 Build first, adopt off the shelf

**Adopt:**

- Git and git worktrees for source (already in covey).
- The Git LFS protocol (the batch API and the lock API) as the transport for binary source
  assets. Implement it on the cograph server over the store, so that `git lfs` clients and
  tools such as Anchorpoint work.
- OpenImageIO (`oiiotool`, `maketx`) and `ffprobe` to probe assets and to make thumbnails.
- W3C PROV terms in the schema. Add an OpenLineage export later if a studio asks.

**Build, in this order:**

1. **The asset store**: SHA-256 objects, SQLite metadata, sequence manifests, HTTP range reads.
   (Design section 8 already plans this. Remove renders from its scope.)
2. **`cograph change`**: a wrapper that agents use to run an edit script. It hashes the source
   files before and after, runs the command, writes the `change` record and adds the commit
   trailer. A skill tells agents to use it. A plain edit by an agent uses the same record with
   no script.
3. **`cograph import`**: puts a binary asset into the store, writes a `change` with
   `kind: import`, and updates the source reference.
4. **Locks** with the branch rule from section 5.4, behind the LFS lock API.
5. **`cograph version`**: tags a commit as a numbered version, and adds the label to each render.
6. **The changes panel** in the review UI (section 7.5).

**Do later, or only if measurements show the need:**

- Chunk-level dedup with the Xet protocol (`xet-core`) for large `.blend` and `.aep` files.
- Loro or Yjs for live co-edit of boards.
- OpenAssetIO for Nuke and Katana users.

**Do not adopt:** Pijul or Darcs (no ecosystem, and scripts do not commute), a CRDT for source,
Perforce or Diversion (not git, closed, and the agent model depends on git worktrees), DVC or
Oxen as tools (their design is right, but they target data sets), Omniverse Nucleus (its
workstation parts are retired).

### 7.8 Risks

- **Agents that skip `cograph change`.** The commit still holds the diff, so no data goes away,
  but the "why" is weaker. Let the automated reviewer check for a change trailer on each agent
  commit.
- **Work files saved with no lock.** A person can copy an `.aep` outside cograph and save it
  back. The server sees a new hash with no lock, and it asks the person to confirm before the
  merge.
- **Store growth.** Large `.blend` and `.aep` files make many versions. Set a retention rule per
  project, and measure the growth before you add chunk dedup.

## 8. Sources

- Dolt, multiple merge bases: https://www.dolthub.com/blog/2026-10-27-dolt-multiple-merge-bases/
- Pijul roadmap thread: https://discourse.pijul.org/t/is-there-a-roadmap-for-pijul-after-the-recent-beta-releases/1411
- Jujutsu operation log: https://lookbusy1344.github.io/jujutsu-tutorial/fixing-problems/the-operation-log.html
- Jujutsu 0.46 review: https://dev.to/mrsaynothing/jujutsu-v046-reviewed-what-changed-and-who-should-move-4g2
- Loro versions: https://loro.dev/docs/advanced/version_deep_dive and Loro 1.0: https://loro.dev/blog/v1.0
- CRDT libraries in 2026: https://www.pkgpulse.com/guides/yjs-vs-automerge-vs-loro-crdt-libraries-2026
- Figma multiplayer: https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
- NVIDIA Omniverse legacy tools: https://developer.nvidia.com/omniverse/legacy-tools
- Houdini PDG: https://www.sidefx.com/docs/houdini/tops/cooking.html
- DVC dvc.yaml and dvc.lock: https://doc.dvc.org/user-guide/project-structure/dvcyaml-files
- Oxen: https://github.com/Oxen-AI/Oxen
- W3C PROV-O: https://www.w3.org/TR/prov-o/
- OpenLineage object model: https://openlineage.io/docs/spec/object-model/
- C2PA 2.2: https://spec.c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html
- OpenAssetIO annual review (ASWF TAC): https://tac.aswf.io/meetings/2025-09-17/2025-09-17.html
- Git LFS lock API: https://github.com/git-lfs/git-lfs/blob/main/docs/api/locking.md
- Git LFS config (`lockable`, `locksverify`): https://www.mankier.com/5/git-lfs-config
- Xet dedup: https://huggingface.co/docs/xet/en/deduplication and chunking: https://huggingface.co/docs/xet/en/chunking
- Xet core: https://github.com/huggingface/xet-core
- Perforce exclusive checkout: https://portal.perforce.com/s/article/3114
- Unity Version Control: https://unity.com/features/version-control
- Diversion: https://www.diversion.dev/
- Anchorpoint locks: https://docs.anchorpoint.app/git/file-locking/
- Ayon products, versions, representations: https://deepwiki.com/ynput/ayon-python-api/4.3-products-versions-and-representations-apis
- ShotGrid Version vs PublishedFile: https://developers.shotgridsoftware.com/b867b4b0/
