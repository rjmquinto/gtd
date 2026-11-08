# M19 — Edit the task on every Clarify step, and Back from every step

Status: **approved 2026-11-01** (plan mode; the user reviewed the design and the
named test list before implementation). `VERSION` 1.12.0. Client-only.

## 1. Why

The user reported two frictions in processing the inbox:

- The title and note can be edited only on the first screen. The second screen
  shows them locked, so a typo means pressing Back.
- The screen for contexts and dates has no Back. Commit and Skip both file the
  task, so there was no way off it without filing.

They asked for the title and note to be editable on every screen, and for a Back
on the contexts and dates screen. The Who? step and the Project form had the same
missing Back and were fixed with it.

## 2. Behaviour

| Screen | Title and note | Back goes to |
| --- | --- | --- |
| Is it actionable? | editable | no Back; `Undo` stays |
| One step, or more than one? | editable | Is it actionable? |
| Who? | editable | the second screen |
| Organize, Next action | editable | the second screen |
| Organize, Delegate | editable | Who?, with the name still filled in |
| Project form | not shown | the second screen |
| Decompose | read-only heading | the second screen |

Every forward verb flushes the fields first, and a failed flush (a blank title)
stops the verb with an inline error. Back never writes: the typed text stays in
the fields and the next forward verb commits it.

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | Project and Decompose do not get the fields. This narrows the request's "all screens"; accepted at the gate. | Both trash the source, so an edit lands on a discarded row. Project already has editable fields seeded from the task, and a third title would look authoritative with no effect. |
| D2 | Organize's Back drops its unsaved picks, with no prompt. | Nothing was written and Back means the decision is changing. Keeping them would lift the panel's state, including the When control, into `Clarify` for a rare case. |
| D3 | `Esc` on Organize stays Skip, which files the task. `Backspace` is Back. | Existing tests and the key table pin `Esc`; `Backspace` matches L2. |
| D4 | The Title field is sticky and replaces `TaskHeading` on Who? and Organize. | It keeps M12's requirement that the name stays on screen. |

## 4. Implementation notes

- `ClarifyText` is mounted once by `Clarify.tsx`, as a fragment in the section,
  outside every form: Enter in the title cannot submit Who?, and the sticky title
  has the whole section to travel in.
- `flushEdit` compares against a seed ref and writes only the changed field.
  Comparing against the live row re-wrote a title with a trailing space at every
  step (the row stores it trimmed) and overwrote a sync that landed mid-step.
- A flush plus a decision is two transactions, as on L1 before M19. An unedited
  commit stays one.
- `Enter` on Organize's focused Back is Back. The panel's document handler would
  otherwise cancel the activation and commit.
- The section took over `min-h-[70vh]`, so L1 and L2's verbs stay in the thumb
  zone now that the fields sit outside `ClarifyItem`.

## 5. Tests

`clarify/Clarify.test.tsx`, block "M19 editing on every step": fields on each
step, the flush on every forward verb and on Commit, Skip and `Esc`, a blank title
blocking each of them, every Back writing nothing, Backspace and Enter in the
title, the project seed, the single write and the sync case. C13–C15 were
rewritten to pin the name on top as a Title field. Each guard was removed in turn
and a test failed each time. Geometry and the phone walkthrough: **M-47**.

## 6. Out of scope

Creating a Project or Decomposing loses the source item's note, because
`clarifyToProject` and `clarifyDecompose` do not carry it. Pre-existing.
