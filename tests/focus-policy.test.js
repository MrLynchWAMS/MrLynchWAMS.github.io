const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FocusPolicy = require('../shared/focus-policy.js');

const root = path.join(__dirname, '..');
const leave = (durationSec, extra = {}) => ({ violationType: 'window_leave', durationSec, ...extra });
const at = (v, n) => ({ ...v, clientTime: n });

test('functions copy of focus-policy.js is identical to the shared one', () => {
    assert.equal(
        fs.readFileSync(path.join(root, 'functions/focus-policy.js'), 'utf8'),
        fs.readFileSync(path.join(root, 'shared/focus-policy.js'), 'utf8'));
});

test('short absences are ignored and brief ones are forgiven up to the allowance', () => {
    const s = FocusPolicy.fromPreset('gentle'); // ignore <2s, brief <=10s, 3 forgiven
    const events = [1, 5, 6, 7, 8, 30].map((d, i) => at(leave(d), i));
    const r = FocusPolicy.evaluate(s, events);
    assert.deepEqual(r.entries.map(e => e.status), ['info', 'forgiven', 'forgiven', 'forgiven', 'counted', 'counted']);
    assert.equal(r.strikes, 2);
    assert.equal(r.penaltyStrikes, 0); // 2 free strikes
    assert.equal(r.pointsOff, 0);
});

test('points come off only after free strikes and respect the cap', () => {
    const s = FocusPolicy.sanitize({ ...FocusPolicy.fromPreset('gentle'), briefLeavesAllowed: 0, freeStrikes: 1, pointsPerStrike: 4, maxPointsOff: 10 });
    const r = FocusPolicy.evaluate(s, [20, 20, 20, 20, 20].map((d, i) => at(leave(d), i)));
    assert.equal(r.strikes, 5);
    assert.equal(r.pointsOff, 10);
    assert.equal(FocusPolicy.applyPoints(95, r), 85);
    assert.equal(FocusPolicy.applyPoints(5, r), 0);
});

test('right-click only counts when set to block_count', () => {
    const click = { violationType: 'right_click' };
    assert.equal(FocusPolicy.evaluate({ rightClick: 'block' }, [click]).strikes, 0);
    assert.equal(FocusPolicy.evaluate({ rightClick: 'block_count' }, [click]).strikes, 1);
});

test('excused violations never count, and lock triggers at the threshold', () => {
    const s = FocusPolicy.sanitize({ ...FocusPolicy.fromPreset('strict') });
    const events = [at(leave(60), 1), at(leave(60), 2), at(leave(60, { excused: true }), 3)];
    assert.equal(FocusPolicy.evaluate(s, events).shouldLock, false);
    assert.equal(FocusPolicy.evaluate(s, [...events, at(leave(60), 4)]).shouldLock, true);
});

test('aura penalty: per violation with cap, forfeit, and never below zero', () => {
    const base = { ...FocusPolicy.fromPreset('monitor'), briefLeavesAllowed: 0, freeStrikes: 0 };
    const events = [10, 10, 10].map((d, i) => at(leave(d), i));
    const perStrike = FocusPolicy.evaluate({ ...base, auraMode: 'per_strike', auraPerStrike: 2, maxAuraLoss: 5 }, events);
    assert.equal(perStrike.auraLoss, 5);
    assert.equal(FocusPolicy.applyAura(10, perStrike), 5);
    const forfeit = FocusPolicy.evaluate({ ...base, auraMode: 'forfeit' }, events);
    assert.equal(FocusPolicy.applyAura(10, forfeit), 0);
    assert.equal(FocusPolicy.applyAura(3, perStrike), 0);
});

test('legacy focusModeAction maps to the original behaviour', () => {
    assert.equal(FocusPolicy.fromAssignment({ focusModeEnabled: false, focusModeAction: 'submit' }), null);
    const submit = FocusPolicy.fromAssignment({ focusModeEnabled: true, focusModeAction: 'submit' });
    assert.equal(submit.lockAfterStrikes, 1);
    const r = FocusPolicy.evaluate(submit, [{ violationType: 'window_blur' }, { violationType: 'right_click' }]);
    assert.equal(r.strikes, 2);
    assert.equal(FocusPolicy.fromAssignment({ focusModeEnabled: true, focusModeAction: 'warn' }).warn, 'overlay');
    assert.equal(FocusPolicy.fromAssignment({ focusModeEnabled: true, focusModeAction: 'log' }).lockAfterStrikes, 0);
});

test('sanitize clamps bad input and legacyAction round-trips', () => {
    const s = FocusPolicy.sanitize({ rightClick: 'nonsense', pointsPerStrike: -5, maxPointsOff: 500, lockAfterStrikes: 'x' });
    assert.equal(s.rightClick, FocusPolicy.DEFAULTS.rightClick);
    assert.equal(s.pointsPerStrike, 0);
    assert.equal(s.maxPointsOff, 100);
    assert.equal(s.lockAfterStrikes, 0);
    assert.equal(FocusPolicy.legacyAction(FocusPolicy.fromPreset('strict')), 'submit');
    assert.equal(FocusPolicy.legacyAction(FocusPolicy.fromPreset('standard')), 'warn');
    assert.equal(FocusPolicy.legacyAction(FocusPolicy.fromPreset('monitor')), 'log');
});
