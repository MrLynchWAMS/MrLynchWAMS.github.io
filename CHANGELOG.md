// Firestore rules: added a `krillionRooms` block for the Krillion live classroom game (served at /krillion/). No IterātED pages or existing rules changed.

// Blank assignments: Quick Inline Checker and Canvas conditions now support parentheses and nesting, e.g. `contains "a" OR (contains "b" AND contains "c")` (AND binds tighter than OR; `not_contains "a", "b"` excludes several words). The inline checker gained a Quick Test box, a generated-code view and "Convert to grader code". An active inline checker is now clearly flagged as taking precedence over the grader, and the dashboard regrade follows the same precedence as the student view.

// Focus Mode redesign: configurable per-assignment focusSettings (presets, right-click/drag/shortcut modes, brief-absence forgiveness, free strikes, point deduction, Aura penalty, optional lock), teacher excuse/restore on the dashboard, adjustFocusAura callable, and tightened focusViolations rules. Legacy assignments keep their old behavior.

// Blank assignments: added opt-in "Add Passage + Questions" split view. Blocks sharing a `splitGroup` render with the passage/image on the left and questions on the right, scrolling independently (stacked on narrow screens). Canvas syntax: `:::split` ... `:::end`. Existing assignments are unchanged.

// classroompicker.html change: sort video questions by timestamp and derive score/submission display from saved state instead of showing N/A before submit.

// In the video assignment summary rendering, keep the question order consistent with timestamps and show Saved/Submitted when the student has work saved even if scoring is hidden.
// The important behavior is that scoringMode === 'afterSubmission' should not force question 1 to display N/A if there is an existing answer/submission state.
