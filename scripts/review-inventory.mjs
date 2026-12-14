// Local source inventory. Does not execute any source, read secrets or inspect user backups.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const excluded = new Set(['node_modules', 'target', 'gen', 'dist', 'releases', 'logs', '.temp', '.git', 'icons']);
const entries = [];
function inspect(dir) {
  for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = path.posix.join(dir, file.name);
    if (excluded.has(file.name) || file.name.startsWith('.') || file.isSymbolicLink()) continue;
    if (file.isDirectory()) { inspect(relative); continue; }
    if (!/\.(tsx?|jsx?|mjs|sql|css|rs|toml|html|json|py|gs|ps1|bat|nsh)$/.test(file.name) || file.name === 'package-lock.json') continue;
    const source = fs.readFileSync(relative, 'utf8');
    const row = { file: relative, lines: source.trimEnd().split('\n').length, imports: 0, effects: 0, commands: 0, unlabeled: 0 };
    if (/\.(tsx?|jsx?|mjs)$/.test(file.name)) {
      const tree = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (ts.isImportDeclaration(node)) row.imports++;
        if (ts.isCallExpression(node)) {
          const fn = node.expression.getText(tree);
          if (fn === 'useEffect' || fn === 'useLayoutEffect') row.effects++;
          if (fn === 'dispatch' || fn === 'tryCommit') row.commands++;
        }
        if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === 'button') {
          const attrs = node.openingElement.attributes.getText(tree);
          if (!/aria-label|title=|\.\.\./.test(attrs) && node.children.every(child => ts.isJsxSelfClosingElement(child) || (ts.isJsxText(child) && !child.text.trim()))) row.unlabeled++;
        }
        ts.forEachChild(node, visit);
      }
      visit(tree);
    }
    entries.push(row);
  }
}
inspect('.');
entries.sort((a,b) => b.lines - a.lines || a.file.localeCompare(b.file));
const table = [
  '# جرد ملفات مشروع فاتورة',
  '',
  'تحليل محلي يمكن تكراره بأمر `node scripts/review-inventory.mjs`. يغطي ملفات الكود والإعدادات والاختبارات وقالب الدليل النصي. يستبعد الاعتماديات وملفات القفل والأسرار والنسخ الاحتياطية والثنائيات ونواتج البناء.',
  '',
  'عدد الملفات ' + entries.length + ' بإجمالي ' + entries.reduce((sum, row) => sum + row.lines, 0) + ' سطرًا.',
  '',
  'الأعمدة البرمجية ناتجة عن تحليل بنية JavaScript وTypeScript فقط. عمود الأزرار يحصي الأزرار التي تحتوي على عنصر مفرد أو أكثر دون نص أو تسمية مباشرة. هذه مرشحات للفحص اليدوي ولا تمثل عيوبًا مؤكدة. عمود الأوامر يحصي مواضع استدعاء dispatch وtryCommit.',
  '',
  '| الملف | السطور | الاستيرادات | التأثيرات | الأوامر | أزرار لمراجعة التسمية |',
  '|---|---:|---:|---:|---:|---:|',
  ...entries.map(row => '| ' + Object.values(row).join(' | ') + ' |'),
];
fs.writeFileSync('docs/SOURCE_INVENTORY_AR.md', table.join('\n') + '\n');
console.log(entries.length + ' files, ' + entries.reduce((sum, e) => sum + e.unlabeled, 0) + ' icon button candidates.');
