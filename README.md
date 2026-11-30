# MrLynchWAMS.github.io

## Security model: Firestore rules and the Aura economy

Aura (`auraBalance`, `auraLifetime`) is **server-authoritative**. Students can no longer write it from the browser.

- `firestore.rules` – hardened rules (source of truth; paste/deploy to Firebase).
- `functions/` – Cloud Functions (Node 20, firebase-functions v6, firebase-admin):
  - `passcodeSignIn({ email, passcode })` – verifies the passcode server-side (with a failed-attempt lockout) and returns a custom token whose `email` claim is what the rules and functions use. Without this, passcode users had no Firebase Auth identity.
  - `purchaseAuraItem({ itemName })` – reads the real price from `auraStores/{teacherEmail}`, applies tier perks from `auraTiers/{teacherEmail}`, and in one transaction checks the balance, deducts it and writes `auraPurchases` + `auraTransactions`. The client never sends a cost.
  - `awardAura({ assignmentId, triggerType, key, questionIndex })` – recomputes the award from the assignment's `auraRules`, the student's `submissions` / `submissionStatus`, and the on-time setting. Idempotent through `earnedAura/{assignmentId}_{studentEmail}` (`submittedAuraAwarded`, `awardedRuleIds`, `awardedQuestions`). Also writes `submissionStatus.auraAwarded/auraAmount`.
  - `recalculateAura({ studentEmail, apply })` – teachers only. Dry run by default; reports expected vs. current balance and purchases with negative/invalid costs.

### Deploying

Cloud Functions require the Firebase **Blaze** plan (classroom usage stays within the free quota).

```bash
npm install -g firebase-tools
firebase login
firebase use <your-project-id>      # or add a .firebaserc
(cd functions && npm install)
firebase deploy --only functions,firestore:rules
```

Deploy the functions **before or together with** the rules and the updated `classroompicker.html`, otherwise purchases/awards will fail. The `authAttempts` collection (passcode lockout) has no client rules and is therefore server-only.

### Field names assumed by the rules

- `students`: `email`, `class`, `teacherEmail`, `auraBalance`, `auraLifetime` (the app's real lifetime field; `lifetimeAura` is blocked too), `passcode`, `isArchived`.
- `submissions`, `submissionStatus`, `questionProgress`, `earnedAura`, `auraTransactions`, `simulationData`, `focusViolations`: `studentEmail` (+ `assignmentId`).
- Doc ids: `submissionStatus` = `{assignmentId}_{email}`, `questionProgress` = `{assignmentId}_{email}_{slideIndex}`, `simulationData` = `{assignmentId}_{encodeURIComponent(email)}`, `earnedAura` = `{assignmentId}_{email}`. The rules enforce these ids for student writes.
- Students cannot touch `submissionStatus.auraAwarded/auraAmount/awardedAuraRuleIds` or `questionProgress.lockedScore`, cannot lower `attemptCount`, and cannot un-lock a locked question.
- Co-teachers that are not in `/teachers` keep access to submissions/status/progress through the assignment's `coTeachers` or the owner's `coTeachingFor` list.

### Finding / fixing tampering

1. `auraPurchases` with `cost < 0` (Firebase console filter, or `recalculateAura` reports them as `suspiciousPurchases`).
2. `students` whose `auraBalance` is far above `sum(earnedAura) - sum(purchases)`.
3. From a teacher account in the browser console on any signed-in page: 
   ```js
   const fn = firebase.functions().httpsCallable('recalculateAura');
   (await fn({ studentEmail: 'student@mtps.us' })).data;               // dry run
   (await fn({ studentEmail: 'student@mtps.us', apply: true })).data;  // apply
   ```
   Manual teacher adjustments are not tracked, so review the dry-run report first.

### Question weights

Every question is scored out of 100, and the overall score is the average. Teachers can optionally give a question a **weight** (default 1; `2` counts double, `0.5` counts half, `0` excludes it from the overall score). Weights are stored as `assignment.questionWeights`, an array aligned with the question index (`slideIndex`) and omitted when every weight is 1, so existing assignments are unchanged. The shared logic lives in `shared/question-weights.js` and is used by every editor, the student player and the teacher dashboards. Cloud Functions cannot import `shared/`, so `functions/aura.js` keeps a small copy that `functions/aura.test.js` checks against the shared module. Deploy `functions/` together with the site so Aura eligibility uses the same weighted score. In the blank editor, leave **Points** at 100 and use **Weight** instead: points only cap what a question can award.

### Blank assignment choice scoring

Choice questions default to the marked-answer scorer. In **Grader**, choose **Simple custom rules** to award points for individual choices or exact multiple-selection sets; unmatched answers can use built-in scoring or zero. For example, assign 90 points to the exact set A+B+C and leave the built-in fallback to grade all four correct answers normally. Rules use choice positions: after changing choices or their order, review and confirm the rules before saving. Canvas mode preserves these rules, but choice changes must be confirmed in structured mode.

**Custom checker** enables the existing Simple/Advanced checker widget instead. The answer is a zero-based index as a string (`"1"` for the second choice) or sorted comma-separated indexes (`"0,1,2"`). Return a number from zero through the question's Points. The grader's test uses the same base scoring as student checks and dashboard regrading; student attempt, lateness and integrity adjustments are applied afterwards and are not replayed by dashboard regrading. Students must select at least one choice. The standalone markup tester only tests markup and built-in scoring, not saved custom graders.

### Manual test plan

1. As a student (Google and passcode), open the console and try `firebase.firestore().collection('students').doc(id).update({auraBalance: 1e5})` → must be `permission-denied`. Same for `auraPurchases.add(...)`, `earnedAura`, `auraTransactions`, and reading/writing another student's `submissions`.
2. Buy an item (and a free tier-perk item): balance drops by the store price, a pending `auraPurchases` doc and an `auraTransactions` doc appear; teacher approves/denies in `aura-purchases.html`.
3. Submit an assignment with aura rules: aura awarded once; resubmitting does not award again. Repeat for video question/watch-time rules and focus-mode behavior (grace thresholds, point/Aura penalties, optional lock, teacher excuse).
4. Teacher dashboards, export, roster and class dashboard still load for teachers and co-teachers.

### Remaining risks / follow-ups

- **Grading still runs in the browser.** Scores in `submissions` are written by the client, so the server can verify ownership, rules, timing, attempt locks and idempotency, but not that a score was honestly earned. A student could still forge a high `submissions.score`. Follow-up: run checkers server-side (or have a function write the score).
- **Passcodes are readable** by any signed-in user because `students` is readable for leaderboards. A classmate could read a passcode and sign in as someone else. Follow-up: move `passcode` to a teacher-only collection (or store a hash) and update `roster.html`.
- `question_correct` rules no longer pay out at submit time (they previously matched with `minScore = 0`); they pay only through the per-question trigger.

## Focus Mode

Per-assignment `focusSettings` (see `shared/focus-policy.js`) control what counts as a violation: right-click/drag/shortcut modes (allow, block, block and count), ignore/brief-leave thresholds, free strikes, point deduction, Aura penalty and optional lock. Violation docs store raw facts; `FocusPolicy.evaluate` computes counted vs. forgiven status everywhere (student page, dashboard, Cloud Functions). Legacy `focusModeAction` assignments map to a `legacy` preset.

- `functions/focus-policy.js` must stay byte-identical to `shared/focus-policy.js` (`cp shared/focus-policy.js functions/focus-policy.js`; enforced by tests).
- Teachers can excuse violations on the dashboard; the `adjustFocusAura` callable then recalculates the Aura award for each affected assignment (lesson or linked child) from the base amount and eligibility stored at submission time (`earnedAura.submittedBaseAmount`). If a student already spent Aura that is later deducted, their balance can go negative and is repaid from future earnings. Lesson dashboards evaluate each linked assignment's violations under its own settings.
- Deploy: `firebase deploy --only functions,firestore:rules`. Tests: `node --test tests/ functions/`.
