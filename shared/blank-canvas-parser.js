/**
 * blank-canvas-parser.js
 * Pure parser/serializer for blank-assignment canvas markup.
 * No DOM dependencies. Exported as globals (no ES modules).
 *
 * API:
 *   parseCanvasToBlocks(markupText, existingBlocks = [])  → { blocks, warnings }
 *   serializeBlocksToCanvas(blocks)                        → string
 *   validateCanvas(markupText)                             → { warnings }
 */

(function () {
    // ------------------------------------------------------------------ helpers

    function genId(prefix) {
        const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
        let s = '';
        for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
        return prefix + '_' + s;
    }

    function fingerprint(block) {
        if (block.type !== 'question') return null;
        return (String(block.prompt || '').toLowerCase().trim()) + '|' + (block.questionType || 'text');
    }

    // ------------------------------------------------------------------ condition helpers

    /**
     * parseSingleCondition(condStr, points)
     * Parses one simple condition string into an inlineChecker-style object.
     * Returns null if unrecognized.
     */
    function parseSingleCondition(condStr, points) {
        const s = (condStr || '').trim();
        const isMatch = s.match(/^is\s+"([^"]+)"$/i);
        if (isMatch) return { op: 'equals_str', value: isMatch[1], value2: null, tolerance: 0, points };
        const containsMatch = s.match(/^contains\s+"([^"]+)"$/i);
        if (containsMatch) return { op: 'contains', value: containsMatch[1], value2: null, tolerance: 0, points };
        const notContainsMatch = s.match(/^not_contains\s+"([^"]+)"$/i);
        if (notContainsMatch) return { op: 'not_contains', value: notContainsMatch[1], value2: null, tolerance: 0, points };
        
        // Numeric conditions (supports optional 'answer ' prefix)
        const tolMatch = s.match(/^(?:answer\s*==\s*)?(-?[\d.]+)\s*±\s*(-?[\d.]+)$/i);
        if (tolMatch) return { op: '==', value: parseFloat(tolMatch[1]), value2: null, tolerance: parseFloat(tolMatch[2]), points };
        const eqMatch = s.match(/^(?:answer\s*==\s*)?(-?[\d.]+)$/i);
        if (eqMatch) return { op: '==', value: parseFloat(eqMatch[1]), value2: null, tolerance: 0, points };
        const neqMatch = s.match(/^(?:answer\s*!=\s*)?(-?[\d.]+)$/i);
        if (neqMatch) return { op: '!=', value: parseFloat(neqMatch[1]), value2: null, tolerance: 0, points };
        const gtMatch = s.match(/^(?:answer\s*>\s*)?(-?[\d.]+)$/i);
        if (gtMatch) return { op: '>', value: parseFloat(gtMatch[1]), value2: null, tolerance: 0, points };
        const ltMatch = s.match(/^(?:answer\s*<\s*)?(-?[\d.]+)$/i);
        if (ltMatch) return { op: '<', value: parseFloat(ltMatch[1]), value2: null, tolerance: 0, points };
        const btwMatch = s.match(/^(?:answer\s+)?between\s+(-?[\d.]+)\s+and\s+(-?[\d.]+)$/i);
        if (btwMatch) return { op: 'between', value: parseFloat(btwMatch[1]), value2: parseFloat(btwMatch[2]), tolerance: 0, points };

        return null;
    }

    /**
     * parseMultiCondition(condStr, points, warnings)
     * Parses a condition expression for text/number questions into an inlineChecker object.
     * Grammar (AND binds tighter than OR; parentheses group):
     *   expr   := term (OR term)*
     *   term   := factor (AND factor)*
     *   factor := "(" expr ")" | condition
     * Conditions: contains "a" | not_contains "a" | is "a" | answer==5 ±1 | answer>5 | answer between 1 and 5
     * A comma list is shorthand for AND: contains "a", "b"  /  not_contains "a", "b"
     * Examples:
     *   contains "a" AND not_contains "b", "c"
     *   contains "a" OR (contains "b" AND contains "c")
     * Returns { type:'multi', logic, conditions:[...] } (conditions may nest), a single condition, or null.
     */
    function tokenizeCondition(s) {
        const tokens = [];
        let buf = '';
        let inQuote = false;
        const flush = () => {
            const v = buf.trim();
            if (v) tokens.push({ t: 'cond', v });
            buf = '';
        };
        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            if (ch === '"') { inQuote = !inQuote; buf += ch; continue; }
            if (inQuote) { buf += ch; continue; }
            if (ch === '(' || ch === ')') { flush(); tokens.push({ t: ch }); continue; }
            const kw = s.slice(i).match(/^(AND|OR)(?=[\s(]|$)/i);
            if (kw && (i === 0 || /[\s)]/.test(s[i - 1]))) {
                // "between 1 and 5" owns its own "and"
                if (kw[1].toUpperCase() === 'AND' && /(?:^|\s)between\s+-?[\d.]+\s*$/i.test(buf)) {
                    buf += ch;
                    continue;
                }
                flush();
                tokens.push({ t: kw[1].toUpperCase() });
                i += kw[1].length - 1;
                continue;
            }
            buf += ch;
        }
        flush();
        return { tokens, unbalancedQuote: inQuote };
    }

    function makeGroup(logic, children, points) {
        const flat = [];
        children.forEach(c => {
            if (c.type === 'multi' && c.logic === logic) flat.push(...c.conditions);
            else flat.push(c);
        });
        return flat.length === 1 ? flat[0] : { type: 'multi', logic, conditions: flat, points };
    }

    function parseConditionExpression(str, points) {
        const { tokens, unbalancedQuote } = tokenizeCondition(str);
        if (unbalancedQuote) return { error: 'missing closing quote' };
        if (!tokens.length) return { error: 'empty condition' };
        let pos = 0;
        const peek = () => tokens[pos];

        function parseLeaf(text) {
            const list = text.match(/^(contains|not_contains)\s+("[^"]+"(?:\s*,\s*"[^"]+")+)$/i);
            if (list) {
                const op = list[1].toLowerCase();
                const values = [];
                const re = /"([^"]+)"/g;
                let m;
                while ((m = re.exec(list[2])) !== null) values.push(m[1]);
                return makeGroup('AND', values.map(v => ({ op, value: v, value2: null, tolerance: 0, points })), points);
            }
            return parseSingleCondition(text, points);
        }

        function parseFactor() {
            const tok = peek();
            if (!tok) throw new Error('expression ends unexpectedly');
            if (tok.t === '(') {
                pos++;
                const inner = parseOr();
                if (!peek() || peek().t !== ')') throw new Error('missing closing parenthesis');
                pos++;
                return inner;
            }
            if (tok.t === 'cond') {
                pos++;
                const leaf = parseLeaf(tok.v);
                if (!leaf) throw new Error(`unrecognized condition "${tok.v}"`);
                return leaf;
            }
            throw new Error(tok.t === ')' ? 'unexpected closing parenthesis' : `unexpected ${tok.t}`);
        }

        function parseAnd() {
            const items = [parseFactor()];
            while (peek() && peek().t === 'AND') { pos++; items.push(parseFactor()); }
            return makeGroup('AND', items, points);
        }

        function parseOr() {
            const items = [parseAnd()];
            while (peek() && peek().t === 'OR') { pos++; items.push(parseAnd()); }
            return makeGroup('OR', items, points);
        }

        try {
            const node = parseOr();
            if (pos < tokens.length) throw new Error(tokens[pos].t === ')' ? 'unexpected closing parenthesis' : 'missing AND/OR between conditions');
            return { node };
        } catch (e) {
            return { error: e.message };
        }
    }

    function parseMultiCondition(condStr, points, warnings) {
        const result = parseConditionExpression((condStr || '').trim(), points);
        if (result.node) return result.node;
        if (warnings) warnings.push(`Unrecognized condition for text question: "${condStr}" (${result.error}). Treating as open text.`);
        return null;
    }

    function formatInlineChecker(ic) {
        if (!ic) return '';
        if (ic.type === 'multi') {
            return ic.conditions
                .map(c => c.type === 'multi' ? `(${formatInlineChecker(c)})` : formatConditionForCanvas(c))
                .join(` ${ic.logic} `);
        }
        return formatConditionForCanvas(ic);
    }

    // ------------------------------------------------------------------ parser

    /**
     * parseCanvasToBlocks(markupText, existingBlocks = [])
     * Returns { blocks: [], warnings: [] }
     */
    function parseCanvasToBlocks(markupText, existingBlocks) {
        existingBlocks = existingBlocks || [];
        const warnings = [];
        const blocks = [];

        // Build fingerprint → ordered queue of existing question blocks. Duplicate prompts are
        // matched in document order (first canvas duplicate gets the first existing one, etc.).
        const fingerprintQueues = {};
        existingBlocks.forEach(b => {
            const fp = fingerprint(b);
            if (fp && b.id) (fingerprintQueues[fp] = fingerprintQueues[fp] || []).push(b);
        });
        const claimedExisting = new Set();
        const questionEntries = [];
        const existingCheckerIds = new Set(
            existingBlocks
                .filter(b => b.type === 'question')
                .map(b => b.id)
        );

        if (!markupText || !markupText.trim()) {
            return { blocks, warnings };
        }

        // Split into lines and group into logical chunks
        const lines = markupText.split('\n');
        let pendingTextLines = [];

        function flushText() {
            const text = pendingTextLines.join('\n').trim();
            pendingTextLines = [];
            if (text) {
                blocks.push({ id: genId('b'), type: 'text', content: text });
            }
        }

        function parseQuestionLine(promptRaw, qTagRaw) {
            // qTagRaw is the content inside [q: ...]
            const qTag = qTagRaw.trim();
            const parts = qTag.split('|').map(s => s.trim());
            const typePart = parts[0].toLowerCase();

            let questionType = 'text';
            let inlineChecker = null;
            let choices = null;
            let correctChoiceIndex = null;
            let correctChoiceIndexes = null;
            let pairs = null;
            let distractors = null;
            let scoringMode = 'all-or-nothing';
            let points = 100;
            let weight;

            // --- Modifier Parsing ---
            // Iterate through all parts to find modifiers like "100pts", "maxAttempts:3", etc.
            // Remaining parts are used for question type configuration.
            const attemptOverrides = { enabled: false, maxAttempts: 0, attemptPenalty: 0, lockOnMaxAttempts: false, retainHighestScore: true, helpThreshold: 3 };
            const configParts = [];
            const integrityOverride = {};

            for (let j = 1; j < parts.length; j++) {
                const p = parts[j].trim();
                
                // Points
                const ptsMatch = p.match(/^(\d+)\s*pts?$/i);
                if (ptsMatch) {
                    points = parseInt(ptsMatch[1], 10);
                    continue;
                }

                // Weight: how much this question counts toward the overall score (default 1)
                const mWeight = p.match(/^weight[:=]\s*(.*)$/i);
                if (mWeight) {
                    const w = /^\d+(\.\d+)?$/.test(mWeight[1].trim()) ? parseFloat(mWeight[1]) : NaN;
                    if (Number.isFinite(w) && w <= 100) weight = w;
                    else warnings.push(`Invalid weight value "${mWeight[1]}" (expected a number from 0 to 100): "${promptRaw}"`);
                    continue;
                }

                // Copy/paste detection overrides (free-form text questions only)
                const mIntegrity = p.match(/^(maxwords|copycheck|overlap)[:=]\s*(.*)$/i);
                if (mIntegrity) {
                    applyIntegrityToken(integrityOverride, mIntegrity[1].toLowerCase(), mIntegrity[2].trim(), promptRaw, warnings);
                    continue;
                }

                // Attempt Overrides
                const mMax = p.match(/^maxAttempts[:=]\s*(\d+)$/i);
                const mPen = p.match(/^penalty[:=]\s*(\d+)$/i);
                const mLock = p.match(/^lock[:=]\s*(true|false)$/i);
                const mRetain = p.match(/^retain[:=]\s*(true|false)$/i);
                const mScoring = p.match(/^scoring[:=]\s*(partial|all-or-nothing|all)$/i);
                const mHelp = p.match(/^helpThreshold[:=]\s*(\d+)$/i);
                // Explicit marker: lets an override with all-zero/default values (e.g. unlimited, no penalty) round-trip.
                const mOverride = p.match(/^override[:=]\s*(true|false)$/i);

                if (mOverride) { if (mOverride[1].toLowerCase() === 'true') attemptOverrides.enabled = true; }
                else if (mScoring) { scoringMode = mScoring[1].toLowerCase() === 'partial' ? 'partial' : 'all-or-nothing'; }
                else if (mMax) { attemptOverrides.enabled = true; attemptOverrides.maxAttempts = parseInt(mMax[1], 10); }
                else if (mPen) { attemptOverrides.enabled = true; attemptOverrides.attemptPenalty = parseInt(mPen[1], 10); }
                else if (mLock) { attemptOverrides.enabled = true; attemptOverrides.lockOnMaxAttempts = mLock[1].toLowerCase() === 'true'; }
                else if (mRetain) { attemptOverrides.enabled = true; attemptOverrides.retainHighestScore = mRetain[1].toLowerCase() === 'true'; }
                else if (mHelp) { attemptOverrides.enabled = true; attemptOverrides.helpThreshold = parseInt(mHelp[1], 10); }
                else {
                    // Not a known modifier, must be a config part (e.g. choices or inline checker)
                    configParts.push(p);
                }
            }

            if (typePart === 'text') {
                questionType = 'text';
                if (configParts.length > 0) {
                    inlineChecker = parseMultiCondition(configParts[0], points, warnings);
                }
            } else if (typePart === 'number') {
                questionType = 'number';
                if (configParts.length > 0) {
                    inlineChecker = parseMultiCondition(configParts[0], points, warnings);
                }
            } else if (typePart === 'choice') {
                questionType = 'choice';
                if (configParts.length > 0) {
                    const choicePart = configParts[0];
                    const rawChoices = choicePart.split(/,\s*(?=[A-Za-z0-9]+\.\s)/).map(c => c.trim());
                    choices = [];
                    correctChoiceIndex = null;
                    rawChoices.forEach((raw, ci) => {
                        const stripped = raw.replace(/^[A-Za-z0-9]+\.\s*/, '').trim();
                        if (stripped.endsWith('*')) {
                            correctChoiceIndex = ci;
                            choices.push(stripped.slice(0, -1).trim());
                        } else {
                            choices.push(stripped);
                        }
                    });
                    if (correctChoiceIndex === null) {
                        warnings.push(`Multiple choice question has no correct answer marked with *: "${promptRaw}"`);
                        correctChoiceIndex = 0;
                    }
                } else {
                    warnings.push(`Multiple choice question has no choices: "${promptRaw}". Treating as text.`);
                    questionType = 'text';
                }
            } else if (typePart === 'matching') {
                questionType = 'matching';
                pairs = [];
                distractors = [];
                if (configParts.length > 0) {
                    const cfg = configParts[0];
                    cfg.split(cfg.includes(';') ? ';' : ',').forEach(raw => {
                        if (!raw.trim()) return;
                        const eq = raw.indexOf('=');
                        if (eq < 0) { warnings.push(`Matching item "${raw.trim()}" needs "left = right": "${promptRaw}"`); return; }
                        const left = raw.slice(0, eq).trim();
                        const right = raw.slice(eq + 1).trim();
                        if (!right) return;
                        // "= text" with nothing on the left is an extra wrong answer (distractor)
                        if (left) pairs.push({ left, right }); else distractors.push(right);
                    });
                }
                if (pairs.length < 2) {
                    warnings.push(`Matching question needs at least two "left = right" pairs: "${promptRaw}". Treating as text.`);
                    questionType = 'text';
                    pairs = null;
                    distractors = null;
                }
            } else if (typePart === 'multiselect') {
                questionType = 'multiselect';
                if (configParts.length > 0) {
                    const rawChoices = configParts[0].split(/,\s*(?=[A-Za-z0-9]+\.\s)/).map(c => c.trim());
                    choices = [];
                    correctChoiceIndexes = [];
                    rawChoices.forEach((raw, ci) => {
                        const stripped = raw.replace(/^[A-Za-z0-9]+\.\s*/, '').trim();
                        if (stripped.endsWith('*')) {
                            correctChoiceIndexes.push(ci);
                            choices.push(stripped.slice(0, -1).trim());
                        } else {
                            choices.push(stripped);
                        }
                    });
                    if (correctChoiceIndexes.length === 0) {
                        warnings.push(`Multiple selection question has no correct answers marked with *: "${promptRaw}"`);
                        correctChoiceIndexes = [0];
                    }
                } else {
                    warnings.push(`Multiple selection question has no choices: "${promptRaw}". Treating as text.`);
                    questionType = 'text';
                }
            } else {
                warnings.push(`Unrecognized question type "[q: ${qTag}]". Treating as open text.`);
                questionType = 'text';
            }

            if (Object.keys(integrityOverride).length && questionType !== 'text') {
                warnings.push(`Copy/paste detection options (maxwords, copycheck, overlap) only apply to open text questions and were ignored: "${promptRaw}"`);
                Object.keys(integrityOverride).forEach(k => delete integrityOverride[k]);
            }

            return { questionType, inlineChecker, choices, correctChoiceIndex, correctChoiceIndexes, pairs, distractors, scoringMode, points, weight, attemptOverrides, integrityOverride };
        }

        function addQuestion(promptRaw, parsed) {
            const fp = promptRaw.toLowerCase().trim() + '|' + parsed.questionType;
            const queue = fingerprintQueues[fp] || [];
            const existing = queue.find(b => !claimedExisting.has(b.id)) || null;
            if (existing) claimedExisting.add(existing.id);
            const block = buildQuestionBlock(promptRaw, parsed, existing);
            questionEntries.push({ block, existing, parsed });
            return block;
        }

        // :::split ... :::end wraps blocks in a passage/questions split group.
        let splitStart = -1;
        function closeSplit() {
            flushText();
            if (splitStart < 0) return;
            const gid = genId('g');
            for (let k = splitStart; k < blocks.length; k++) blocks[k].splitGroup = gid;
            splitStart = -1;
        }

        // :::section Title | unlock:teacher | unlock:score:80  starts a new section (ids are
        // preserved by title so teacher open/closed state survives canvas edits).
        const sectionQueue = existingBlocks.filter(b => b.type === 'section');
        const claimedSections = new Set();

        function parseSectionLine(rest) {
            const parts = rest.split('|').map(p => p.trim());
            const block = { id: null, type: 'section', title: parts[0] || '', unlock: 'open' };
            parts.slice(1).forEach(p => {
                const m = p.match(/^unlock\s*:\s*(open|teacher|score)(?:\s*:\s*(\d+(?:\.\d+)?))?$/i);
                if (!m) { warnings.push(`Unrecognized section option "${p}".`); return; }
                block.unlock = m[1].toLowerCase();
                if (block.unlock === 'score') {
                    const n = m[2] !== undefined ? Number(m[2]) : 70;
                    block.minScore = Math.min(100, Math.max(0, n));
                    if (m[2] === undefined) warnings.push(`Section "${block.title}": unlock:score needs a percentage (e.g. unlock:score:80). Using 70.`);
                }
            });
            const match = sectionQueue.find(b => !claimedSections.has(b.id) && (b.title || '').trim().toLowerCase() === block.title.toLowerCase());
            if (match) claimedSections.add(match.id);
            block.id = match ? match.id : genId('s');
            return block;
        }

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            const secMatch = line.match(/^\s*:::section\b(.*)$/i);
            if (secMatch) {
                if (splitStart >= 0) closeSplit();
                flushText();
                blocks.push(parseSectionLine(secMatch[1]));
                continue;
            }
            if (/^\s*:::split\s*$/i.test(line)) {
                if (splitStart >= 0) closeSplit();
                flushText();
                splitStart = blocks.length;
                continue;
            }
            if (/^\s*:::end\s*$/i.test(line)) {
                if (splitStart >= 0) closeSplit();
                else warnings.push(`Line ${i + 1}: ":::end" without a matching ":::split".`);
                continue;
            }

            // --- Image block ---
            const imgMatch = line.match(/^!\[([^\]]*)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)\s*$/);
            if (imgMatch) {
                flushText();
                blocks.push({
                    id: genId('b'),
                    type: 'image',
                    alt: imgMatch[1] || '',
                    url: imgMatch[2] || '',
                    caption: imgMatch[3] || ''
                });
                continue;
            }

            // @[youtube](url "options")
            const ytMatch = line.match(/^\s*@\[youtube\]\(([^\s)]+)(?:\s+"([^"]*)")?\)\s*$/i);
            if (ytMatch) {
                flushText();
                blocks.push({ id: genId('b'), type: 'youtube', url: ytMatch[1], options: ytMatch[2] || '' });
                continue;
            }

            // @[iframe](url "options")
            const ifMatch = line.match(/^\s*@\[iframe\]\(([^\s)]+)(?:\s+"([^"]*)")?\)\s*$/i);
            if (ifMatch) {
                flushText();
                blocks.push({ id: genId('b'), type: 'iframe', url: ifMatch[1], options: ifMatch[2] || '' });
                continue;
            }

            // --- Divider ---
            if (/^\s*---\s*$/.test(line)) {
                flushText();
                blocks.push({ id: genId('b'), type: 'text', content: '---' });
                continue;
            }

            // --- Question line: ## prompt \n [q: ...] OR on same line ---
            // Pattern: optional "## Prompt text\n[q: ...]" or just "[q: ...]"
            const qTagInlineMatch = line.match(/^##\s*(.*?)\s*\[q:\s*(.*?)\]\s*$/);
            const qTagSeparateMatch = line.match(/^\[q:\s*(.*?)\]\s*$/);
            const promptOnlyMatch = line.match(/^##\s+(.+)$/);

            if (qTagInlineMatch) {
                // "## Prompt [q: ...]" on one line
                flushText();
                const promptRaw = qTagInlineMatch[1].trim();
                const qTagRaw = qTagInlineMatch[2];
                const parsed = parseQuestionLine(promptRaw, qTagRaw);
                blocks.push(addQuestion(promptRaw, parsed));
                continue;
            }

            if (qTagSeparateMatch) {
                // Bare [q: ...] — check if previous lines had a ## heading
                let promptRaw = '';
                // Walk backward through pending lines to find the nearest ## heading
                let headingIdx = -1;
                for (let j = pendingTextLines.length - 1; j >= 0; j--) {
                    if (/^##\s+/.test(pendingTextLines[j])) {
                        headingIdx = j;
                        break;
                    }
                }
                if (headingIdx >= 0) {
                    // Splice from heading onward (heading + any continuation lines)
                    const promptLines = pendingTextLines.splice(headingIdx);
                    promptLines[0] = promptLines[0].replace(/^##\s+/, '').trim();
                    promptRaw = promptLines.map(l => l.trim()).filter(l => l.length > 0).join(' ');
                }
                flushText();
                const qTagRaw = qTagSeparateMatch[1];
                const parsed = parseQuestionLine(promptRaw, qTagRaw);
                blocks.push(addQuestion(promptRaw, parsed));
                continue;
            }

            // --- Regular text line ---
            pendingTextLines.push(line);
        }

        if (splitStart >= 0) {
            warnings.push('":::split" was never closed with ":::end"; closed at end of document.');
            closeSplit();
        }
        flushText();

        // Positional fallback: if the prompt was edited, fingerprint matching fails. When exactly one
        // new question and exactly one existing question are left unmatched, they are the same question.
        const unmatchedNew = questionEntries.filter(e => !e.existing);
        const unmatchedOld = existingBlocks.filter(b => b && b.type === 'question' && b.id && !claimedExisting.has(b.id));
        if (unmatchedNew.length === 1 && unmatchedOld.length === 1) {
            unmatchedNew[0].existing = unmatchedOld[0];
            unmatchedNew[0].block.id = unmatchedOld[0].id;
            claimedExisting.add(unmatchedOld[0].id);
        }
        questionEntries.forEach(e => carryOverStructuredFields(e.block, e.existing, e.parsed));

        // Warn about dropped checker IDs
        const newQIds = new Set(blocks.filter(b => b.type === 'question').map(b => b.id));
        existingCheckerIds.forEach(oldId => {
            if (!newQIds.has(oldId)) {
                warnings.push(`Question with ID ${oldId} was removed. Its checker entry may be orphaned.`);
            }
        });

        return { blocks, warnings };
    }

    const COPYCHECK_ACTIONS = ['flag', 'cap', 'reject'];

    // Parses one copy-detection token into `target`; invalid values are reported and ignored.
    function applyIntegrityToken(target, key, value, promptRaw, warnings) {
        if (key === 'maxwords') {
            if (/^\d+$/.test(value)) target.maxWords = parseInt(value, 10);
            else warnings.push(`Invalid maxwords value "${value}" (expected a whole number): "${promptRaw}"`);
        } else if (key === 'overlap') {
            const n = /^\d+$/.test(value) ? parseInt(value, 10) : NaN;
            if (n >= 0 && n <= 100) target.overlapThreshold = n;
            else warnings.push(`Invalid overlap value "${value}" (expected a percent from 0 to 100): "${promptRaw}"`);
        } else if (key === 'copycheck') {
            const v = value.toLowerCase();
            if (v === 'off') target.allowCopy = true;
            else if (COPYCHECK_ACTIONS.includes(v)) target.action = v;
            else warnings.push(`Invalid copycheck value "${value}" (expected flag, cap, reject or off): "${promptRaw}"`);
        }
    }

    function buildQuestionBlock(promptRaw, parsed, existing) {
        const { questionType, inlineChecker, choices, correctChoiceIndex, correctChoiceIndexes, scoringMode, points } = parsed;
        const block = {
            id: existing ? existing.id : genId('q'),
            type: 'question',
            prompt: promptRaw,
            questionType,
            points,
            inlineChecker: inlineChecker || null,
            attemptOverrides: parsed.attemptOverrides || { enabled: false }
        };
        if (parsed.weight !== undefined && parsed.weight !== 1) block.weight = parsed.weight;
        if (parsed.integrityOverride && Object.keys(parsed.integrityOverride).length) {
            block.integrityOverride = Object.assign({ enabled: true }, parsed.integrityOverride);
        }
        if (questionType === 'choice' && choices) {
            block.choices = choices;
            block.correctChoiceIndex = correctChoiceIndex !== null ? correctChoiceIndex : 0;
        }
        if (questionType === 'multiselect' && choices) {
            block.choices = choices;
            block.correctChoiceIndexes = correctChoiceIndexes || [0];
            block.scoringMode = scoringMode === 'partial' ? 'partial' : 'all-or-nothing';
        }
        if (questionType === 'matching' && parsed.pairs) {
            block.pairs = parsed.pairs;
            block.distractors = parsed.distractors || [];
            block.scoringMode = scoringMode === 'partial' ? 'partial' : 'all-or-nothing';
        }
        return block;
    }

    // Fields the canvas syntax expresses itself. Anything else on a matched existing block
    // (deadlineMinutes, penaltyType, penaltyValue, questionDeadline, questionWordBank, ...) is
    // structured-only data and must survive a structured -> canvas -> structured round trip.
    const CANVAS_MANAGED_FIELDS = new Set([
        'id', 'type', 'prompt', 'questionType', 'points', 'inlineChecker', 'attemptOverrides',
        'choices', 'correctChoiceIndex', 'correctChoiceIndexes', 'pairs', 'distractors', 'scoringMode', 'integrityOverride', 'weight'
    ]);

    function carryOverStructuredFields(block, existing, parsed) {
        if (!existing) return;
        Object.keys(existing).forEach(key => {
            if (!CANVAS_MANAGED_FIELDS.has(key) && block[key] === undefined && existing[key] !== undefined) {
                block[key] = existing[key];
            }
        });
        // Canvas text with no override modifiers carries no override info, so keep the stored one.
        const canvasHasOverride = parsed.attemptOverrides && parsed.attemptOverrides.enabled;
        if (!canvasHasOverride && existing.attemptOverrides && existing.attemptOverrides.enabled) {
            block.attemptOverrides = Object.assign({}, existing.attemptOverrides);
        }
    }

    function formatConditionForCanvas(c) {
        if (!c) return '';
        if (c.op === 'equals_str') return `is "${c.value}"`;
        if (c.op === 'contains') return `contains "${c.value}"`;
        if (c.op === 'not_contains') return `not_contains "${c.value}"`;
        if (c.op === '==') return `answer==${c.value}${c.tolerance ? ` ±${c.tolerance}` : ''}`;
        if (c.op === '!=') return `answer!=${c.value}`;
        if (c.op === '>') return `answer>${c.value}`;
        if (c.op === '<') return `answer<${c.value}`;
        if (c.op === 'between') return `answer between ${c.value} and ${c.value2}`;
        return '';
    }

    // ---------------------------------------------------------------- serializer

    /**
     * serializeBlocksToCanvas(blocks)
     * Returns markup string.
     */
    function serializeBlocksToCanvas(blocks) {
        if (!blocks || !blocks.length) return '';
        const lines = [];

        blocks.forEach((block, bi) => {
            if (block.splitGroup && block.splitGroup !== (blocks[bi - 1] || {}).splitGroup) {
                lines.push(':::split');
            }
            if (block.type === 'section') {
                let tag = `:::section ${(block.title || '').replace(/[\r\n|]+/g, ' ').trim()}`;
                if (block.unlock === 'teacher') tag += ' | unlock:teacher';
                else if (block.unlock === 'score') tag += ` | unlock:score:${Number.isFinite(block.minScore) ? block.minScore : 70}`;
                lines.push(tag.trimEnd());
            } else if (block.type === 'text') {
                if (block.content === '<hr>') {
                    lines.push('---');
                } else {
                    lines.push(block.content || '');
                }
            } else if (block.type === 'image') {
                const caption = block.caption ? ` "${block.caption}"` : '';
                lines.push(`![${block.alt || ''}](${block.url || ''}${caption})`);
            } else if (block.type === 'youtube') {
                const opt = block.options ? ` "${block.options}"` : '';
                lines.push(`@[youtube](${block.url || ''}${opt})`);
            } else if (block.type === 'iframe') {
                const opt = block.options ? ` "${block.options}"` : '';
                lines.push(`@[iframe](${block.url || ''}${opt})`);
            } else if (block.type === 'question') {
                const prompt = (block.prompt || '').replace(/[\r\n]+/g, ' ').trim();
                lines.push(`## ${prompt}`);
                let qTag = serializeQuestionTag(block);
                lines.push(qTag);
            }
            lines.push('');
            if (block.splitGroup && block.splitGroup !== (blocks[bi + 1] || {}).splitGroup) {
                lines.push(':::end');
                lines.push('');
            }
        });

        return lines.join('\n').trimEnd();
    }

    function serializeQuestionTag(block) {
        const pts = block.points !== undefined ? block.points : 100;
        // Base tag
        let qTag = '';
        if (block.questionType === 'choice' && block.choices && block.choices.length > 0) {
            const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
            const choicesStr = block.choices.map((c, i) => {
                const letter = letters[i] || String(i + 1);
                const star = i === block.correctChoiceIndex ? '*' : '';
                return `${letter}. ${c}${star}`;
            }).join(', ');
            qTag = `[q: choice | ${choicesStr}`;
        } else if (block.questionType === 'matching' && Array.isArray(block.pairs) && block.pairs.length) {
            const clean = s => String(s || '').replace(/[|;\r\n]+/g, ' ').trim();
            const items = block.pairs.map(p => `${clean(p.left).replace(/=/g, '-')} = ${clean(p.right)}`)
                .concat((block.distractors || []).map(d => `= ${clean(d)}`));
            const sep = items.some(x => x.includes(',')) ? '; ' : ', ';
            qTag = `[q: matching | ${items.join(sep)}`;
            if (block.scoringMode === 'partial') qTag += ' | scoring:partial';
        } else if (block.questionType === 'multiselect' && block.choices && block.choices.length > 0) {
            const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
            const correct = Array.isArray(block.correctChoiceIndexes) ? block.correctChoiceIndexes : [];
            const choicesStr = block.choices.map((c, i) => {
                const letter = letters[i] || String(i + 1);
                return `${letter}. ${c}${correct.includes(i) ? '*' : ''}`;
            }).join(', ');
            qTag = `[q: multiselect | ${choicesStr}`;
            if (block.scoringMode === 'partial') qTag += ' | scoring:partial';
        } else if (block.inlineChecker) {
            const ic = block.inlineChecker;
            const configStr = formatInlineChecker(ic);
            qTag = `[q: ${block.questionType} | ${configStr}`;
        } else {
            qTag = `[q: ${block.questionType || 'text'}`;
        }

        // Add Modifiers
        if (pts !== 100) qTag += ` | ${pts}pts`;
        if (Number.isFinite(block.weight) && block.weight !== 1) qTag += ` | weight:${block.weight}`;
        
        if (block.attemptOverrides && block.attemptOverrides.enabled) {
            const ao = block.attemptOverrides;
            // Always emit the marker: an enabled override with zero/default values would otherwise serialize to nothing.
            qTag += ' | override:true';
            if (ao.maxAttempts) qTag += ` | maxAttempts:${ao.maxAttempts}`;
            if (ao.attemptPenalty) qTag += ` | penalty:${ao.attemptPenalty}`;
            if (ao.lockOnMaxAttempts) qTag += ` | lock:true`;
            if (ao.retainHighestScore === false) qTag += ` | retain:false`;
            if (ao.helpThreshold && ao.helpThreshold !== 3) qTag += ` | helpThreshold:${ao.helpThreshold}`;
        }

        const io = block.integrityOverride;
        if (io && io.enabled && (!block.questionType || block.questionType === 'text')) {
            if (io.allowCopy) qTag += ' | copycheck:off';
            else if (COPYCHECK_ACTIONS.includes(io.action)) qTag += ` | copycheck:${io.action}`;
            if (Number.isFinite(io.overlapThreshold)) qTag += ` | overlap:${io.overlapThreshold}`;
            if (Number.isFinite(io.maxWords)) qTag += ` | maxwords:${io.maxWords}`;
        }

        return qTag + ']';
    }

    // ---------------------------------------------------------------- validator

    /**
     * validateCanvas(markupText)
     * Returns { warnings: [] } — lightweight check for real-time debounced use.
     */
    function validateCanvas(markupText) {
        const warnings = [];
        if (!markupText || !markupText.trim()) return { warnings };

        const lines = markupText.split('\n');
        let lastHeadingLineIdx = -1;

        lines.forEach((line, i) => {
            const qTagMatch = line.match(/^\[q:\s*(.*?)\]\s*$/);
            if (qTagMatch) {
                if (lastHeadingLineIdx === -1) {
                    warnings.push(`Line ${i + 1}: [q:] tag has no preceding ## question prompt.`);
                }
                lastHeadingLineIdx = -1;
                const inner = qTagMatch[1].trim();
                const typePart = inner.split('|')[0].trim().toLowerCase();
                if (!['text', 'number', 'choice', 'multiselect', 'matching'].includes(typePart)) {
                    warnings.push(`Line ${i + 1}: Unrecognized question type "${typePart}".`);
                }
                const integrityWarnings = [];
                inner.split('|').slice(1).forEach(part => {
                    const m = part.trim().match(/^(maxwords|copycheck|overlap)[:=]\s*(.*)$/i);
                    if (m) applyIntegrityToken({}, m[1].toLowerCase(), m[2].trim(), '', integrityWarnings);
                });
                if (typePart !== 'text' && inner.split('|').slice(1).some(part => /^\s*(maxwords|copycheck|overlap)[:=]/i.test(part))) {
                    integrityWarnings.push('Copy/paste detection options only apply to open text questions and will be ignored: ""');
                }
                integrityWarnings.forEach(w => warnings.push(`Line ${i + 1}: ${w.replace(/: ""$/, '.')}`));
                if (typePart === 'text' || typePart === 'number') {
                    const config = inner.split('|').slice(1).map(x => x.trim())
                        .find(x => x && !/^(\d+\s*pts?|(weight|maxwords|copycheck|overlap|maxAttempts|penalty|lock|retain|scoring|helpThreshold|override)\s*[:=].*)$/i.test(x));
                    if (config) {
                        const r = parseConditionExpression(config, 100);
                        if (r.error) warnings.push(`Line ${i + 1}: Could not read checker condition "${config}" (${r.error}).`);
                    }
                }
                if (typePart === 'multiselect' && !inner.includes('*')) {
                    warnings.push(`Line ${i + 1}: Multiple selection question has no correct answers marked with *.`);
                }
                if (typePart === 'choice' && !inner.includes('*')) {
                    warnings.push(`Line ${i + 1}: Multiple choice question has no correct answer marked with *.`);
                }
            } else if (/^##\s+/.test(line)) {
                lastHeadingLineIdx = i;
            }

            // Check for malformed [q: tags
            if (/\[q:/i.test(line) && !qTagMatch && !/^\s*##/.test(line)) {
                const inlineQ = line.match(/\[q:\s*(.*?)\]/);
                if (!inlineQ) {
                    warnings.push(`Line ${i + 1}: Malformed [q:] tag.`);
                }
            }

            // Check for malformed embeds
            if (line.includes('@[')) {
                const isYT = line.includes('@[youtube]');
                const isIF = line.includes('@[iframe]');
                const ytMatch = line.match(/^\s*@\[youtube\]\(([^\s)]+)(?:\s+"([^"]*)")?\)\s*$/i);
                const ifMatch = line.match(/^\s*@\[iframe\]\(([^\s)]+)(?:\s+"([^"]*)")?\)\s*$/i);
                if ((isYT || isIF) && !ytMatch && !ifMatch) {
                    warnings.push(`Line ${i + 1}: Malformed ${isYT ? 'YouTube' : 'Iframe'} tag. Ensure it follows the format: @[type](url) or @[type](url "height")`);
                }
            }
        });

        return { warnings };
    }

    // ------------------------------------------------------------------ exports
    window.parseCanvasToBlocks = parseCanvasToBlocks;
    window.serializeBlocksToCanvas = serializeBlocksToCanvas;
    window.validateCanvas = validateCanvas;
    window.parseInlineCheckerCondition = function (str, points) { return parseMultiCondition(str, points, null); };
    window.parseInlineCheckerExpression = function (str, points) { return parseConditionExpression((str || '').trim(), points); };
    window.formatInlineChecker = formatInlineChecker;
})();
