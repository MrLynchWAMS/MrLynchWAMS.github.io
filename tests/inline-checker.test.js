const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');
const context = vm.createContext({ window: {}, console });
for (const file of ['shared/checker-runner.js', 'shared/blank-renderer.js', 'shared/blank-canvas-parser.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
}
const w = context.window;
const parse = (s) => w.parseInlineCheckerCondition(s, 100);
const check = (s, answer) => w.evaluateInlineChecker(parse(s), answer, {});

test('parentheses group conditions: a OR (b AND c)', () => {
    const expr = 'contains "a" OR (contains "b" AND contains "c")';
    assert.equal(check(expr, 'a'), true);
    assert.equal(check(expr, 'b and c'), true);
    assert.equal(check(expr, 'b only'), false);
});

test('AND binds tighter than OR, and parentheses override it', () => {
    assert.equal(check('contains "a" OR contains "b" AND contains "c"', 'a'), true);
    assert.equal(check('contains "a" OR contains "b" AND contains "c"', 'b'), false);
    assert.equal(check('(contains "a" OR contains "b") AND contains "c"', 'a'), false);
    assert.equal(check('(contains "a" OR contains "b") AND contains "c"', 'b c'), true);
});

test('comma lists inside an OR keep their AND grouping', () => {
    const expr = 'contains "mitosis" OR not_contains "meiosis", "osmosis"';
    assert.equal(check(expr, 'meiosis'), false);
    assert.equal(check(expr, 'meiosis osmosis'), false);
    assert.equal(check(expr, 'cells divide'), true);
    assert.equal(check(expr, 'mitosis meiosis'), true);
});

test('"between X and Y" is not split as AND, and negatives parse', () => {
    assert.equal(check('between 30 and 40', '35'), true);
    assert.equal(check('answer between 1 and 5 OR answer > 100', '200'), true);
    assert.equal(check('answer between 1 and 5 AND answer != 3', '3'), false);
    assert.equal(check('answer==-5', '-5'), true);
});

test('words AND/OR inside quotes are values, not operators', () => {
    assert.equal(check('contains "salt and pepper"', 'I like salt and pepper'), true);
});

test('format round-trips nested expressions', () => {
    const expr = 'contains "a" OR (contains "b" AND not_contains "c")';
    assert.equal(w.formatInlineChecker(parse(expr)), expr);
    const canvas = `## Q\n[q: text | ${expr}]`;
    const { blocks } = w.parseCanvasToBlocks(canvas, []);
    assert.ok(w.serializeBlocksToCanvas(blocks).includes(expr));
});

test('malformed expressions are rejected with a reason', () => {
    for (const bad of ['(contains "a"', 'contains "a")', 'contains "a" AND', 'contains "a" contains "b"', 'contains "a']) {
        const r = w.parseInlineCheckerExpression(bad, 100);
        assert.ok(r.error, bad);
        assert.equal(r.node, undefined, bad);
    }
    const { warnings } = w.validateCanvas('## Q\n[q: text | (contains "a"]');
    assert.ok(warnings.some(m => /missing closing parenthesis/.test(m)));
});

test('generated code agrees with the evaluator, including numeric conditions', () => {
    const exprs = [
        'contains "a" OR (contains "b" AND not_contains "c")',
        '(answer > 10 AND answer < 20) OR answer == 100',
        'is "exact" OR (contains "x", "y")'
    ];
    const answers = ['a', 'b', 'b c', 'abc', '15', '25', '100', 'exact', 'x y', 'x', ''];
    for (const expr of exprs) {
        const ic = parse(expr);
        const fn = vm.runInNewContext(`(${w.generateInlineCheckerCode(ic)})`);
        for (const a of answers) {
            assert.equal(fn(a) === 100, w.evaluateInlineChecker(ic, a, {}), `${expr} @ "${a}"`);
        }
    }
});

test('renderer scoring delegates to the shared evaluator', () => {
    const ic = parse('contains "a" OR (contains "b" AND contains "c")');
    assert.equal(w.BlankRenderer.evaluateInlineChecker('b c', ic), 100);
    assert.equal(w.BlankRenderer.evaluateInlineChecker('b', ic), 0);
});
