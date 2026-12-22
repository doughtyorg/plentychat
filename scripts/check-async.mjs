// Finds database promises used as if they were results: a query or an async function called without `await`.
// It reads the app with the TypeScript compiler (types inferred from the JavaScript, plus the JSDoc on modules
// that take the async database, see db.mjs), so it only knows the promises it can trace.
//
//   npm run check:async                    new findings (not in scripts/check-async-baseline.txt); exits 1 if any
//   npm run check:async -- store.mjs       only report these files (every file is still read)
//   npm run check:async -- --all           every finding, the baseline's too
//   npm run check:async -- --save-baseline write today's findings as the baseline (only when they are understood)
//
// It reports, for a value whose type is a promise:
//   - a property read, iteration, arithmetic or comparison on it, or passing it where a value is expected;
//   - using it as a condition (if, !, &&, ||, ?:, ??);
//   - a call statement whose promise nobody waits for (add await, or `void` when that's intended);
//   - a promise put into an object or array literal, or handed to a function that doesn't take promises;
//   - an async callback given to forEach, filter, some, every, find, sort, reduce and the like.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const only = new Set(args.filter(arg => !arg.startsWith('--')).map(file => resolve(root, file)));
const baselineFile = join(root, 'scripts', 'check-async-baseline.txt');
const folders = ['', 'test', 'test-support', 'hosting/cloudflare', 'marketing', 'scripts'];
const files = folders.flatMap(folder => {
  try {
    return readdirSync(join(root, folder)).filter(name => name.endsWith('.mjs')).map(name => join(root, folder, name));
  } catch {
    return [];
  }
});

const program = ts.createProgram(files, {
  allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext, types: ['node'], skipLibCheck: true, strict: false,
  maxNodeModuleJsDepth: 0,
});
const checker = program.getTypeChecker();
// Each finding: where it is, and a key without line numbers, so the baseline survives unrelated edits.
const findings = [];

function add(file, start, message) {
  if (only.size && !only.has(file.fileName)) return;
  const { line, character } = file.getLineAndCharacterOfPosition(start);
  const name = relative(root, file.fileName);
  findings.push({ where: `${name}:${line + 1}:${character + 1}`, key: `${name} ${message}` });
}
const report = (node, message) =>
  add(node.getSourceFile(), node.getStart(), `${message}: ${node.getText().replace(/\s+/g, ' ').slice(0, 100)}`);

const isPromiseType = type => {
  if (!type) return false;
  if (type.isUnion()) return type.types.some(isPromiseType);
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  return symbol?.getName() === 'Promise' || symbol?.getName() === 'PromiseLike';
};
const isPromise = node => isPromiseType(checker.getTypeAtLocation(node));
const isPromiseArray = node => {
  const type = checker.getTypeAtLocation(node);
  return checker.isArrayType(type) && isPromiseType(checker.getTypeArguments(type)[0]);
};
const returnsPromise = node => {
  const type = checker.getTypeAtLocation(node);
  return type.getCallSignatures().some(signature => isPromiseType(signature.getReturnType()));
};

// Calls that take promises (or functions returning them) on purpose.
const promiseTaking = /^(Promise\.(all|allSettled|any|race|resolve|reject)|Reflect\.\w+|.*\.(then|catch|finally|bind|call|apply)|assert\.(rejects|doesNotReject)|t\.(after|before|afterEach|beforeEach)|after|before|test|it|describe|setImmediate|setTimeout|queueMicrotask|process\.nextTick)$/;
const syncCallbacks = new Set(['forEach', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'sort', 'toSorted', 'reduce', 'reduceRight', 'flatMap']);

// Promise-related compiler errors: a property of the result read from the promise, `await` outside async, and so on.
for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
  const full = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  const text = full.split('\n')[0];
  // The promise can be anywhere in the message: "Type 'Promise<…>' has no call signatures" comes second, and a
  // union such as 'string | Promise<any>' starts with another type.
  const promiseType = /type '(?:[^'|]*\| )*Promise(Like)?</i;
  if (!diagnostic.file || !(promiseType.test(text) || (diagnostic.code === 2349 && promiseType.test(full)) || [1308, 2801].includes(diagnostic.code))) continue;
  const snippet = diagnostic.file.text.slice(diagnostic.start, diagnostic.start + diagnostic.length).replace(/\s+/g, ' ').slice(0, 80);
  add(diagnostic.file, diagnostic.start, `TS${diagnostic.code} ${text.slice(0, 160)}: ${snippet}`);
}

function visit(node) {
  if (ts.isExpressionStatement(node)) {
    const expression = ts.isParenthesizedExpression(node.expression) ? node.expression.expression : node.expression;
    const callee = ts.isCallExpression(expression) ? expression.expression : null;
    // Test declarations, and promise chains that end in their own handler, are meant to run on their own.
    const handled = callee && (/^(test|it|describe|suite)$/.test(callee.getText()) ||
      (ts.isPropertyAccessExpression(callee) && ['then', 'catch', 'finally'].includes(callee.name.text)));
    if (callee && !handled && isPromise(expression)) report(node, 'promise not awaited');
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && isPromise(node.operand)) {
    report(node, 'promise used as a condition');
  }
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind) && isPromise(node.left)) {
    report(node.left, 'promise used as a condition');
  }
  if ((ts.isConditionalExpression(node) || ts.isIfStatement(node) || ts.isWhileStatement(node)) &&
    isPromise(ts.isConditionalExpression(node) ? node.condition : node.expression)) {
    report(node, 'promise used as a condition');
  }
  // `x ? promise : value` or `a || promise` used as a value (not returned or awaited as a whole): the branch's
  // promise ends up where a result is expected, even when the whole expression is typed loosely.
  if (ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))) {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    const passesThrough = ts.isReturnStatement(parent) || ts.isAwaitExpression(parent) || (ts.isArrowFunction(parent) && parent.body === outer) ||
      ts.isConditionalExpression(parent) || (ts.isBinaryExpression(parent) && [ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(parent.operatorToken.kind)) || ts.isExpressionStatement(parent);
    const branches = ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse] : [node.right];
    if (!passesThrough && !isPromise(node) && branches.some(branch => isPromise(branch))) report(node, 'promise in one branch of a value');
  }
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
    // A property that is itself a function returning a promise is fine; a promise value usually isn't.
    if (isPromise(value) && !ts.isFunctionLike(value)) report(node, 'promise stored in an object');
  }
  if (ts.isArrayLiteralExpression(node) && node.elements.some(element => isPromise(element))) {
    const parent = node.parent;
    const callee = ts.isCallExpression(parent) ? parent.expression.getText() : '';
    if (!promiseTaking.test(callee)) report(node, 'promise stored in an array');
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText();
    const method = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '';
    if (syncCallbacks.has(method) && node.arguments[0] && returnsPromise(node.arguments[0])) {
      report(node, `async callback given to ${method}`);
    }
    if (!promiseTaking.test(callee) && method !== 'push' && method !== 'set') {
      for (const argument of node.arguments) {
        if (!isPromise(argument) && !isPromiseArray(argument)) continue;
        const signature = checker.getResolvedSignature(node);
        const index = node.arguments.indexOf(argument);
        const parameter = signature?.getParameters()[Math.min(index, (signature?.getParameters().length ?? 1) - 1)];
        let parameterType = parameter && checker.getTypeOfSymbolAtLocation(parameter, node);
        // A rest parameter (`...params: any[]`) takes each argument as its element type.
        if (parameterType && parameter.valueDeclaration && ts.isParameter(parameter.valueDeclaration) && parameter.valueDeclaration.dotDotDotToken)
          parameterType = checker.getIndexTypeOfType(parameterType, ts.IndexKind.Number) ?? parameterType;
        const takesAny = !parameterType || (parameterType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
        if (takesAny) report(argument, 'promise passed to a function that may not wait for it');
      }
    }
  }
  if ((ts.isForOfStatement(node) && !node.awaitModifier && isPromiseArray(node.expression)) ||
    (ts.isSpreadElement(node) && isPromise(node.expression))) {
    report(node, 'promise used as a value');
  }
  if (ts.isTemplateSpan(node) && isPromise(node.expression)) report(node.expression, 'promise used in a string');
  if (ts.isElementAccessExpression(node) && isPromise(node.expression)) report(node, 'promise indexed');
  // A promise used as a truth value or compared with a value: it is always truthy and never equal to a result.
  const truthy = (e, what) => { if (e && isPromise(e)) report(e, what); };
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Boolean') truthy(node.arguments[0], 'promise used as a truth value');
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) truthy(node.operand, 'promise used as a truth value');
  if (ts.isConditionalExpression(node)) truthy(node.condition, 'promise used as a truth value');
  if ((ts.isIfStatement(node) || ts.isWhileStatement(node))) truthy(node.expression, 'promise used as a truth value');
  // A promise from a call stored on an object (x.y = call(), { y: call() }): readers of y expect the value.
  {
    const stored = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) ? node.right
      : ts.isPropertyAssignment(node) ? node.initializer : null;
    let value = stored;
    while (value && ts.isParenthesizedExpression(value)) value = value.expression;
    const name = ts.isBinaryExpression(node) ? node.left.getText() : ts.isPropertyAssignment(node) ? node.name.getText() : '';
    if (value && ts.isCallExpression(value) && isPromise(value) && !/(promise|pending|task|ready|done|running)$/i.test(name) &&
        !/\.(then|catch|finally)$|^Promise\./.test(value.expression.getText()) &&
        !(ts.isParenthesizedExpression(value.expression) && ts.isFunctionLike(value.expression.expression)))
      report(value, 'promise stored on an object');
  }
  // `return promise` inside try: the catch and finally run before it settles, so they never see its error.
  if (ts.isReturnStatement(node) && node.expression && isPromise(node.expression)) {
    for (let at = node, parent = node.parent; parent && !ts.isFunctionLike(parent); at = parent, parent = parent.parent) {
      if (ts.isTryStatement(parent) && parent.tryBlock === at && (parent.catchClause || parent.finallyBlock)) {
        report(node.expression, 'promise returned from try without await');
        break;
      }
    }
  }
  if (ts.isElementAccessExpression(node)) truthy(node.argumentExpression, 'promise used as a key');
  if (ts.isTemplateSpan(node)) truthy(node.expression, 'promise used as text');
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.LessThanToken,
      ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken].includes(op)) { truthy(node.left, 'promise used as text or a number'); truthy(node.right, 'promise used as text or a number'); }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) truthy(node.left, 'promise used as a truth value');
    // In a || b || c (or with && or ??), b is tested too; only the last operand may be a promise passed along.
    const chained = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];
    const parent = node.parent;
    if (chained.includes(op) && ts.isBinaryExpression(parent) && parent.left === node && chained.includes(parent.operatorToken.kind))
      truthy(node.right, 'promise used as a truth value');
    if ([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken].includes(op)) { truthy(node.left, 'promise compared with a value'); truthy(node.right, 'promise compared with a value'); }
  }
  // A call whose promise is dropped: nothing waits for it, and its error goes unhandled. Write `void call()` where
  // that is meant, or end it with .catch().
  if (ts.isExpressionStatement(node)) {
    let e = node.expression; while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isCallExpression(e) && isPromise(e) && !(ts.isPropertyAccessExpression(e.expression) && ['then', 'catch', 'finally'].includes(e.expression.name.text))
      && !(ts.isParenthesizedExpression(e.expression) && ts.isFunctionLike(e.expression.expression))
      && !/^(t\.)?(test|it|describe|before|after|beforeEach|afterEach|suite)$/.test(e.expression.getText())) report(e, 'promise not awaited');
  }
  // `const x = asyncCall()` where x is never awaited, returned or handed to Promise.all, and `x = asyncCall()`:
  // the variable holds a promise where the code means the result.
  {
    const consumed = reference => {
      let at = reference;
      while (ts.isParenthesizedExpression(at.parent) || (ts.isConditionalExpression(at.parent) && at.parent.condition !== at)
        || (ts.isBinaryExpression(at.parent) && at.parent.right === at && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(at.parent.operatorToken.kind))) at = at.parent;
      const p = at.parent;
      if (ts.isAwaitExpression(p) || ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === at)) return true;
      if (ts.isPropertyAccessExpression(p) && ['then', 'catch', 'finally'].includes(p.name.text)) return true;
      const call = ts.isArrayLiteralExpression(p) || ts.isSpreadElement(p) ? p.parent?.parent : p;
      const inner = ts.isSpreadElement(p) ? p.parent : p;
      if (call && ts.isCallExpression(call) && /^Promise\.(all|allSettled|race|any)$/.test(call.expression.getText())) return true;
      if (ts.isCallExpression(p) && p.arguments.includes(at) && /waitUntil$/.test(p.expression.getText())) return true;
      if (ts.isCallExpression(p) && p.arguments.includes(at)) {
        const signature = checker.getResolvedSignature(p);
        const parameter = signature?.getParameters()[Math.min(p.arguments.indexOf(at), (signature?.getParameters().length ?? 1) - 1)];
        const type = parameter && checker.getTypeOfSymbolAtLocation(parameter, p);
        if (type && isPromiseType(type)) return true;
      }
      if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isArrayLiteralExpression(inner)) return true; // kept elsewhere
      return false;
    };
    const plainCall = expression => {
      let e = expression; while (ts.isParenthesizedExpression(e)) e = e.expression;
      return ts.isCallExpression(e) && !/^(Promise\.|new Promise)/.test(e.getText()) && isPromise(e)
        && !(ts.isPropertyAccessExpression(e.expression) && ['then', 'catch', 'finally'].includes(e.expression.name.text))
        && !(ts.isParenthesizedExpression(e.expression) && ts.isFunctionLike(e.expression.expression)); // an async IIFE runs alongside on purpose
    };
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && plainCall(node.initializer)) {
      const symbol = checker.getSymbolAtLocation(node.name);
      let scope = node.parent; while (scope && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      const references = [];
      const symbolOf = n => ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
      const find = n => { if (ts.isIdentifier(n) && n !== node.name && symbolOf(n) === symbol) references.push(n); ts.forEachChild(n, find); };
      if (scope) find(scope);
      if (!references.some(consumed)) report(node.initializer, 'promise kept in a variable that is never awaited');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && plainCall(node.right)) {
      report(node.right, 'promise assigned to a variable');
    }
  }
  ts.forEachChild(node, visit);
}

for (const file of program.getSourceFiles()) {
  if (!files.includes(file.fileName)) continue;
  visit(file);
}
if (args.includes('--save-baseline')) {
  writeFileSync(baselineFile, findings.map(finding => finding.key).sort().join('\n') + '\n');
  console.error(`Saved ${findings.length} findings as the baseline.`);
} else {
  // A finding in the baseline is one that existed before; the same key appearing more often than it did is new.
  const allowed = new Map();
  if (!args.includes('--all')) {
    let lines = [];
    try {
      lines = readFileSync(baselineFile, 'utf8').split('\n').filter(Boolean);
    } catch {}
    for (const key of lines) allowed.set(key, (allowed.get(key) ?? 0) + 1);
  }
  const fresh = findings.sort((a, b) => a.where.localeCompare(b.where, 'en', { numeric: true })).filter(finding => {
    const left = allowed.get(finding.key) ?? 0;
    if (left > 0) {
      allowed.set(finding.key, left - 1);
      return false;
    }
    return true;
  });
  for (const finding of fresh) console.log(`${finding.where} ${finding.key.slice(finding.key.indexOf(' ') + 1)}`);
  console.error(`${fresh.length} findings${args.includes('--all') ? '' : ' not in the baseline'}.`);
  process.exitCode = fresh.length ? 1 : 0;
}
