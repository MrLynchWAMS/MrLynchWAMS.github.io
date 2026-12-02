// Shared checker execution logic.

function levenshteinDistance(a, b) {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const matrix = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          Math.min(matrix[i][j - 1] + 1, matrix[i - 1][j] + 1)
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

function checkTextCondition(studentVal, targetVal, op, context = {}) {
  const userText = String(studentVal || '').toLowerCase().trim();
  const targetText = String(targetVal || '').toLowerCase().trim();

  const assignmentData = context.assignmentData || {};
  const userProfile = context.userProfile || {};
  const isFuzzyEnabled = !!(assignmentData.modifications && assignmentData.modifications.enabled && assignmentData.modifications.fuzzy);
  const useFuzzy = isFuzzyEnabled && !!userProfile.hasModifications;

  if (op === 'contains') return userText.includes(targetText);
  if (op === 'not_contains') return !userText.includes(targetText);
  if (op === 'equals_str') {
    if (useFuzzy) {
      const dist = levenshteinDistance(userText, targetText);
      const maxErrors = Math.max(1, Math.floor(targetText.length / 4));
      return dist <= maxErrors;
    }
    return userText === targetText;
  }
  return false;
}

/**
 * evaluateInlineChecker(ic, studentAnswer, context)
 * Evaluates an inlineChecker object (from canvas mode) against a student answer.
 * Returns true/false (not a score — multiply by points to get score).
 * Handles both single-condition and multi-condition (type: 'multi') objects.
 */
function evaluateSingleCondition(ic, studentAnswer, context) {
  const text = String(studentAnswer || '').toLowerCase().trim();
  if (ic.op === 'contains') return text.includes(String(ic.value || '').toLowerCase());
  if (ic.op === 'not_contains') return !text.includes(String(ic.value || '').toLowerCase());
  if (ic.op === 'equals_str') return checkTextCondition(studentAnswer, ic.value, 'equals_str', context);

  // Numeric ops
  const num = parseFloat(studentAnswer);
  if (ic.op === '==') return Math.abs(num - ic.value) <= (ic.tolerance || 0);
  if (ic.op === '!=') return Math.abs(num - ic.value) > (ic.tolerance || 0);
  if (ic.op === '>') return num > ic.value;
  if (ic.op === '<') return num < ic.value;
  if (ic.op === 'between') return num >= Math.min(ic.value, ic.value2) && num <= Math.max(ic.value, ic.value2);

  return false;
}

function evaluateInlineChecker(ic, studentAnswer, context) {
  if (!ic) return false;
  context = context || {};

  if (ic.type === 'multi') {
    // Conditions may themselves be groups (parenthesised sub-expressions)
    const results = ic.conditions.map(c => evaluateInlineChecker(c, studentAnswer, context));
    return ic.logic === 'AND' ? results.every(Boolean) : results.some(Boolean);
  }

  return evaluateSingleCondition(ic, studentAnswer, context);
}
window.evaluateInlineChecker = evaluateInlineChecker;

// Flattens an inlineChecker tree into its individual conditions (for per-condition test breakdowns).
function inlineCheckerLeaves(ic) {
  if (!ic) return [];
  if (ic.type === 'multi') return ic.conditions.reduce((all, c) => all.concat(inlineCheckerLeaves(c)), []);
  return [ic];
}
window.inlineCheckerLeaves = inlineCheckerLeaves;

function buildInlineConditionExpr(c) {
  if (c.type === 'multi' && Array.isArray(c.conditions) && c.conditions.length > 0) {
    return `(${c.conditions.map(buildInlineConditionExpr).join(c.logic === 'AND' ? ' && ' : ' || ')})`;
  }
  const val = c.value;
  const tol = c.tolerance || 0;
  const safeStr = JSON.stringify(String(val == null ? '' : val).toLowerCase().trim());

  if (c.op === 'contains') return `answerStr.includes(${safeStr})`;
  if (c.op === 'not_contains') return `!answerStr.includes(${safeStr})`;
  if (c.op === 'equals_str') return `answerStr === ${safeStr}`;

  const numVal = parseFloat(val);
  const numVal2 = parseFloat(c.value2);
  if (c.op === '==') {
    return tol > 0
      ? `(!isNaN(answerNum) && Math.abs(answerNum - ${numVal}) <= ${tol})`
      : `(!isNaN(answerNum) && answerNum === ${numVal})`;
  }
  if (c.op === '!=') {
    return tol > 0
      ? `(!isNaN(answerNum) && Math.abs(answerNum - ${numVal}) > ${tol})`
      : `(!isNaN(answerNum) && answerNum !== ${numVal})`;
  }
  if (c.op === '>') return `(!isNaN(answerNum) && answerNum > ${numVal})`;
  if (c.op === '<') return `(!isNaN(answerNum) && answerNum < ${numVal})`;
  if (c.op === 'between') {
    const lo = Math.min(numVal, isNaN(numVal2) ? numVal : numVal2);
    const hi = Math.max(numVal, isNaN(numVal2) ? numVal : numVal2);
    return `(!isNaN(answerNum) && answerNum >= ${lo} && answerNum <= ${hi})`;
  }
  return 'false';
}
window.buildInlineConditionExpr = buildInlineConditionExpr;

function generateInlineCheckerCode(ic) {
  if (!ic) return null;
  const pts = (typeof ic.points === 'number' && ic.points > 0) ? ic.points : 100;

  const conditionExpr = buildInlineConditionExpr(ic);

  return (
    `function checkAnswer(studentAnswer) {\n` +
    `    var answerStr = String(studentAnswer == null ? '' : studentAnswer).toLowerCase().trim();\n` +
    `    var answerNum = parseFloat(answerStr.replace(/,/g, ''));\n` +
    `    return (${conditionExpr}) ? ${pts} : 0;\n` +
    `}`
  );
}
window.generateInlineCheckerCode = generateInlineCheckerCode;

function executeCheckerFunction(funcString, studentAnswer, options = {}) {
  if (!funcString || !String(funcString).trim()) return 0;

  const showToast = typeof options.showToast === 'function' ? options.showToast : () => {};
  const userProfile = options.userProfile || {};
  const hasAttemptInfo = Object.prototype.hasOwnProperty.call(options, 'attemptInfo');
  const hasLateContext = Object.prototype.hasOwnProperty.call(options, 'isLate') || typeof options.showVideo === 'function';
  const attemptInfo = options.attemptInfo;
  const isLate = !!options.isLate;
  const showVideo = typeof options.showVideo === 'function' ? options.showVideo : () => {};
  const textConditionFn = typeof options.checkTextCondition === 'function'
    ? options.checkTextCondition
    : ((studentVal, targetVal, op) => checkTextCondition(studentVal, targetVal, op, {
      assignmentData: options.assignmentData,
      userProfile
    }));

  const funcNameMatch = String(funcString).match(/function\s+([a-zA-Z0-9_]+)\s*\(/);
  if (!funcNameMatch || !funcNameMatch[1]) {
    throw new Error('Could not find a valid function definition in the checker code.');
  }
  const funcNameToRun = funcNameMatch[1];

  const runner = new Function(
    'studentAnswer',
    'showToast',
    'userProfile',
    'attemptInfo',
    'checkTextCondition',
    'isLate',
    'showVideo',
    'hasAttemptInfo',
    'hasLateContext',
    `
      const window = { open: () => {} };
      const alert = () => {};
      const confirm = () => false;
      ${funcString}
      if (typeof ${funcNameToRun} === 'function') {
        return function() {
          const fn = ${funcNameToRun};
          const callVariants = [];
          if (hasAttemptInfo) {
            callVariants.push([studentAnswer, showToast, userProfile, attemptInfo]);
          }
          if (hasLateContext) {
            callVariants.push([studentAnswer, showToast, userProfile, isLate, showVideo]);
          }
          callVariants.push([studentAnswer, showToast, userProfile]);
          callVariants.push([studentAnswer]);

          let lastError = null;
          for (let i = 0; i < callVariants.length; i++) {
            try {
              return fn.apply(null, callVariants[i]);
            } catch (err) {
              lastError = err;
            }
          }
          throw lastError || new Error('Checker function could not be executed.');
        }();
      }
      if (typeof checkAnswer === 'function') {
        return checkAnswer(studentAnswer, showToast, userProfile, attemptInfo, isLate, showVideo, checkTextCondition);
      }
      throw new Error("Checker function not found.");
    `
  );

  return runner(studentAnswer, showToast, userProfile, attemptInfo, textConditionFn, isLate, showVideo, hasAttemptInfo, hasLateContext);
}
