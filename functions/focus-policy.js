/**
 * FocusPolicy — Focus Mode settings, presets and violation scoring.
 *
 * The student page only *records facts* (what happened, how long the student was away).
 * Whether a record is a "strike" is decided here from the assignment's settings, so the
 * student page, the teacher dashboard and the Cloud Functions always agree, and a teacher
 * can excuse a violation (or loosen the settings) and have every score update.
 *
 * Storage: `assignment.focusSettings` (see DEFAULTS). Assignments saved before this
 * existed only have `focusModeAction` ('log' | 'warn' | 'submit'); fromAssignment() maps
 * those onto equivalent settings so old assignments behave exactly as they did.
 *
 * functions/focus-policy.js must stay a byte-for-byte copy of this file because Cloud
 * Functions cannot import from this folder; functions/focus-policy.test.js enforces it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FocusPolicy = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const EVENT_MODES = ['allow', 'block', 'block_count'];
  const WARN_MODES = ['none', 'toast', 'overlay'];
  const AURA_MODES = ['none', 'per_strike', 'forfeit'];
  const LEAVE_TYPES = ['window_leave', 'window_blur', 'tab_hidden'];
  const EVENT_SETTING_BY_TYPE = {
    right_click: 'rightClick',
    drag_drop: 'dragDrop',
    blocked_key: 'shortcuts',
    blocked_shortcut: 'shortcuts'
  };

  const DEFAULTS = {
    version: 2,
    preset: 'gentle',
    // Right-click / drag / dev-tool shortcuts: allow, block quietly, or block and count as a strike.
    rightClick: 'allow',
    dragDrop: 'block',
    shortcuts: 'block',
    // Leaving the window or tab. Chromebook notifications and accidental clicks cause short
    // blur events, so short absences are ignored or forgiven and only real absences count.
    ignoreUnderSeconds: 2,
    briefLeaveSeconds: 10,
    briefLeavesAllowed: 3,
    // What the student sees when a strike is recorded.
    warn: 'toast',
    // Consequences, applied to strikes beyond `freeStrikes`.
    freeStrikes: 2,
    pointsPerStrike: 2,
    maxPointsOff: 10,
    auraMode: 'none',
    auraPerStrike: 0,
    maxAuraLoss: 0,
    lockAfterStrikes: 0
  };

  const PRESETS = {
    monitor: {
      label: 'Monitor only',
      icon: '👀',
      description: 'Record everything for you to review. Students are never penalized or locked out.',
      settings: { rightClick: 'allow', dragDrop: 'block', shortcuts: 'block', ignoreUnderSeconds: 2, briefLeaveSeconds: 15, briefLeavesAllowed: 5, warn: 'none', freeStrikes: 0, pointsPerStrike: 0, maxPointsOff: 100, auraMode: 'none', auraPerStrike: 0, maxAuraLoss: 0, lockAfterStrikes: 0 }
    },
    gentle: {
      label: 'Low-stakes',
      icon: '🌱',
      description: 'Brief slips are forgiven. After 2 real strikes, each one costs 2 points (max 10). Nobody gets locked out.',
      settings: { rightClick: 'allow', dragDrop: 'block', shortcuts: 'block', ignoreUnderSeconds: 2, briefLeaveSeconds: 10, briefLeavesAllowed: 3, warn: 'toast', freeStrikes: 2, pointsPerStrike: 2, maxPointsOff: 10, auraMode: 'none', auraPerStrike: 0, maxAuraLoss: 0, lockAfterStrikes: 0 }
    },
    standard: {
      label: 'Quiz',
      icon: '📝',
      description: 'Fewer free passes and a full-screen warning. After 1 free strike, each costs 5 points (max 30).',
      settings: { rightClick: 'block', dragDrop: 'block', shortcuts: 'block_count', ignoreUnderSeconds: 2, briefLeaveSeconds: 5, briefLeavesAllowed: 2, warn: 'overlay', freeStrikes: 1, pointsPerStrike: 5, maxPointsOff: 30, auraMode: 'none', auraPerStrike: 0, maxAuraLoss: 0, lockAfterStrikes: 0 }
    },
    strict: {
      label: 'Test',
      icon: '🔒',
      description: 'Any real absence counts, right-clicks count, and 3 strikes auto-submits and locks the assignment.',
      settings: { rightClick: 'block_count', dragDrop: 'block_count', shortcuts: 'block_count', ignoreUnderSeconds: 1, briefLeaveSeconds: 3, briefLeavesAllowed: 0, warn: 'overlay', freeStrikes: 0, pointsPerStrike: 0, maxPointsOff: 100, auraMode: 'none', auraPerStrike: 0, maxAuraLoss: 0, lockAfterStrikes: 3 }
    }
  };

  function num(value, fallback, min, max) {
    const n = Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function oneOf(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }

  /** Clamp/validate any stored object into a complete settings object. */
  function sanitize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const preset = r.preset === 'custom' || r.preset === 'legacy' || PRESETS[r.preset] ? r.preset : DEFAULTS.preset;
    return {
      version: 2,
      preset,
      rightClick: oneOf(r.rightClick, EVENT_MODES, DEFAULTS.rightClick),
      dragDrop: oneOf(r.dragDrop, EVENT_MODES, DEFAULTS.dragDrop),
      shortcuts: oneOf(r.shortcuts, EVENT_MODES, DEFAULTS.shortcuts),
      ignoreUnderSeconds: num(r.ignoreUnderSeconds, DEFAULTS.ignoreUnderSeconds, 0, 60),
      briefLeaveSeconds: num(r.briefLeaveSeconds, DEFAULTS.briefLeaveSeconds, 0, 600),
      briefLeavesAllowed: Math.round(num(r.briefLeavesAllowed, DEFAULTS.briefLeavesAllowed, 0, 100)),
      warn: oneOf(r.warn, WARN_MODES, DEFAULTS.warn),
      freeStrikes: Math.round(num(r.freeStrikes, DEFAULTS.freeStrikes, 0, 100)),
      pointsPerStrike: num(r.pointsPerStrike, DEFAULTS.pointsPerStrike, 0, 100),
      maxPointsOff: num(r.maxPointsOff, DEFAULTS.maxPointsOff, 0, 100),
      auraMode: oneOf(r.auraMode, AURA_MODES, DEFAULTS.auraMode),
      auraPerStrike: Math.round(num(r.auraPerStrike, DEFAULTS.auraPerStrike, 0, 10000)),
      maxAuraLoss: Math.round(num(r.maxAuraLoss, DEFAULTS.maxAuraLoss, 0, 100000)),
      lockAfterStrikes: Math.round(num(r.lockAfterStrikes, DEFAULTS.lockAfterStrikes, 0, 100))
    };
  }

  function fromPreset(name) {
    const preset = PRESETS[name];
    return sanitize(Object.assign({}, DEFAULTS, preset ? preset.settings : {}, { preset: preset ? name : DEFAULTS.preset }));
  }

  /** Old assignments (focusModeAction only): every event counted, no grace, as before. */
  function fromLegacyAction(action) {
    return sanitize({
      preset: 'legacy',
      rightClick: 'block_count',
      dragDrop: 'block_count',
      shortcuts: 'block_count',
      ignoreUnderSeconds: 0,
      briefLeaveSeconds: 0,
      briefLeavesAllowed: 0,
      warn: action === 'warn' ? 'overlay' : 'none',
      freeStrikes: 0,
      pointsPerStrike: 0,
      maxPointsOff: 100,
      auraMode: 'none',
      lockAfterStrikes: action === 'submit' ? 1 : 0
    });
  }

  /** Normalized settings for an assignment, or null when Focus Mode is off. */
  function fromAssignment(assignment) {
    if (!assignment || !assignment.focusModeEnabled) return null;
    if (assignment.focusSettings && typeof assignment.focusSettings === 'object') return sanitize(assignment.focusSettings);
    return fromLegacyAction(assignment.focusModeAction || 'log');
  }

  /** Value for the old focusModeAction field, kept so older pages keep working. */
  function legacyAction(settings) {
    if (settings.lockAfterStrikes > 0) return 'submit';
    return settings.warn === 'overlay' ? 'warn' : 'log';
  }

  function isLeaveType(type) {
    return LEAVE_TYPES.includes(type);
  }

  function timeMs(v) {
    const t = v && v.timestamp;
    if (t && typeof t.seconds === 'number') return t.seconds * 1000;
    if (t && typeof t.toMillis === 'function') return t.toMillis();
    if (v && Number.isFinite(Number(v.clientTime))) return Number(v.clientTime);
    return Number.MAX_SAFE_INTEGER;
  }

  /**
   * Classify every recorded violation and total the consequences.
   * status: 'counted' (a strike) | 'forgiven' (brief leave within allowance) | 'info' (logged only) | 'excused' (teacher).
   */
  function evaluate(settingsIn, violations) {
    const s = sanitize(settingsIn);
    const sorted = (Array.isArray(violations) ? violations : []).slice().sort((a, b) => timeMs(a) - timeMs(b));
    let briefUsed = 0;
    let awaySeconds = 0;
    const entries = sorted.map(v => {
      const entry = { violation: v, status: 'info', reason: '' };
      const type = v.violationType;
      if (isLeaveType(type)) {
        const d = Number(v.durationSec);
        const known = v.durationSec !== null && v.durationSec !== undefined && Number.isFinite(d) && d >= 0;
        if (known && !v.excused) awaySeconds += d;
        if (v.excused) {
          entry.status = 'excused';
        } else if (known && d < s.ignoreUnderSeconds) {
          entry.reason = 'Too brief to matter';
        } else if (known && d <= s.briefLeaveSeconds && briefUsed < s.briefLeavesAllowed) {
          briefUsed++;
          entry.status = 'forgiven';
          entry.reason = `Brief absence (forgiven ${briefUsed} of ${s.briefLeavesAllowed})`;
        } else {
          entry.status = 'counted';
          entry.reason = known && d <= s.briefLeaveSeconds ? 'Brief, but free passes were used up' : 'Away longer than the brief limit';
        }
      } else {
        const mode = s[EVENT_SETTING_BY_TYPE[type]];
        if (v.excused) {
          entry.status = 'excused';
        } else if (mode === 'block_count') {
          entry.status = 'counted';
          entry.reason = 'Counts as a violation';
        } else {
          entry.reason = 'Logged only (not counted)';
        }
      }
      return entry;
    });

    const strikes = entries.filter(e => e.status === 'counted').length;
    const penaltyStrikes = Math.max(0, strikes - s.freeStrikes);
    const pointsOff = Math.min(100, s.maxPointsOff, penaltyStrikes * s.pointsPerStrike);
    let auraLoss = 0;
    let auraForfeit = false;
    if (penaltyStrikes > 0 && s.auraMode === 'forfeit') {
      auraForfeit = true;
    } else if (penaltyStrikes > 0 && s.auraMode === 'per_strike') {
      const raw = penaltyStrikes * s.auraPerStrike;
      auraLoss = s.maxAuraLoss > 0 ? Math.min(raw, s.maxAuraLoss) : raw;
    }
    return {
      entries,
      strikes,
      forgiven: entries.filter(e => e.status === 'forgiven').length,
      excused: entries.filter(e => e.status === 'excused').length,
      logged: entries.length,
      awaySeconds,
      penaltyStrikes,
      pointsOff: Math.round(pointsOff * 100) / 100,
      auraLoss,
      auraForfeit,
      shouldLock: s.lockAfterStrikes > 0 && strikes >= s.lockAfterStrikes
    };
  }

  /** Overall percentage after the point deduction (never below 0). */
  function applyPoints(average, result) {
    const base = Number(average) || 0;
    return result && result.pointsOff > 0 ? Math.max(0, base - result.pointsOff) : base;
  }

  /** Aura award after the Aura penalty (never below 0). */
  function applyAura(amount, result) {
    const base = Number(amount) || 0;
    if (!result) return base;
    if (result.auraForfeit) return 0;
    return Math.max(0, base - (result.auraLoss || 0));
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }

  /** Plain-language description of the rules, for the teacher preview and the student notice. */
  function describe(settingsIn) {
    const s = sanitize(settingsIn);
    const lines = [];
    if (s.briefLeavesAllowed > 0) {
      lines.push(`Leaving the window for ${s.briefLeaveSeconds}s or less is forgiven the first ${plural(s.briefLeavesAllowed, 'time')}. Anything shorter than ${s.ignoreUnderSeconds}s is ignored.`);
    } else {
      lines.push(`Leaving the window for ${s.ignoreUnderSeconds}s or more counts as a violation.`);
    }
    if (s.briefLeavesAllowed > 0) lines.push(`Longer absences (over ${s.briefLeaveSeconds}s) and extra brief ones count as violations.`);
    const eventLabels = { rightClick: 'Right-click', dragDrop: 'Drag-and-drop', shortcuts: 'Dev-tools/print/save shortcuts' };
    const counting = Object.keys(eventLabels).filter(k => s[k] === 'block_count').map(k => eventLabels[k]);
    const blocking = Object.keys(eventLabels).filter(k => s[k] === 'block').map(k => eventLabels[k]);
    if (counting.length) lines.push(`${counting.join(', ')}: blocked and counted.`);
    if (blocking.length) lines.push(`${blocking.join(', ')}: blocked, not counted.`);
    const allowed = Object.keys(eventLabels).filter(k => s[k] === 'allow').map(k => eventLabels[k]);
    if (allowed.length) lines.push(`${allowed.join(', ')}: allowed.`);
    const consequences = [];
    if (s.pointsPerStrike > 0) consequences.push(`−${s.pointsPerStrike} point${s.pointsPerStrike === 1 ? '' : 's'} per violation${s.maxPointsOff < 100 ? ` (max −${s.maxPointsOff})` : ''}`);
    if (s.auraMode === 'per_strike' && s.auraPerStrike > 0) consequences.push(`−${s.auraPerStrike} Aura per violation${s.maxAuraLoss > 0 ? ` (max −${s.maxAuraLoss})` : ''}`);
    if (s.auraMode === 'forfeit') consequences.push('forfeit this assignment\'s Aura');
    if (consequences.length) {
      lines.push(`${s.freeStrikes > 0 ? `After ${plural(s.freeStrikes, 'free violation')}: ` : 'Each violation: '}${consequences.join(', ')}.`);
    } else {
      lines.push('No score or Aura penalty.');
    }
    lines.push(s.lockAfterStrikes > 0 ? `${plural(s.lockAfterStrikes, 'violation')} auto-submits and locks the assignment.` : 'The assignment is never locked automatically.');
    return lines;
  }

  return {
    DEFAULTS, PRESETS, EVENT_MODES, WARN_MODES, AURA_MODES, LEAVE_TYPES,
    sanitize, fromPreset, fromLegacyAction, fromAssignment, legacyAction,
    isLeaveType, evaluate, applyPoints, applyAura, describe
  };
});
