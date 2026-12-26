import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

// Check the JSX branches that require optional features, different node types
// or a failed lazy import. A slider-only label does not name a checkbox.
test('AS4-P1-04 / AS4-P2-05 every form field has a name and active buttons expose state', () => {
  const dir = 'src/components/';
  const paths = readdirSync(dir).filter(file => file.endsWith('.tsx')).map(file => dir + file);
  const issues = [];
  for (const path of ['src/App.tsx', ...paths]) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function inspect(node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(source);
        const props = new Map(node.attributes.properties.filter(ts.isJsxAttribute)
          .map(attr => [attr.name.getText(source), attr.initializer?.getText(source)]));
        const report = what => issues.push(path + ':' + (1 + source.getLineAndCharacterOfPosition(node.getStart()).line) + ' ' + what);
        if (['input', 'select', 'textarea'].includes(tag)) {
          const name = props.get('aria-label') || props.get('aria-labelledby');
          const label = ts.findAncestor(node, n => ts.isJsxElement(n) && n.openingElement.tagName.getText(source) === 'label');
          const wrapped = label && label.children.some(child => ts.isJsxText(child) && child.text.trim() ||
            ts.isJsxExpression(child) || ts.isJsxElement(child) && child.children.length);
          if (name ? /^["'][?\s]*["']$/.test(name) : !wrapped) report(tag);
        }
        if (tag === 'button' && props.get('className')?.includes("'active'") &&
            !props.has('aria-pressed') && !props.has('aria-current')) report('selection');
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
  assert.deepEqual(issues, []);
});
