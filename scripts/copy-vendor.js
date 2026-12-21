// Copies third-party files from node_modules into www/ so the app runs
// with no internet connection. Run with: npm run vendor
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const copies = [
  ['node_modules/chart.js/dist/chart.umd.js', 'www/vendor/chart.umd.js'],
  // Capacitor's browser runtime (sets window.Capacitor, provides registerPlugin).
  // In the Android app it talks to native plugins; in a browser it reports "web".
  ['node_modules/@capacitor/core/dist/capacitor.js', 'www/vendor/capacitor.js'],
  ['node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2', 'www/fonts/nunito-latin-wght-normal.woff2'],
  ['node_modules/@fontsource-variable/nunito/files/nunito-latin-ext-wght-normal.woff2', 'www/fonts/nunito-latin-ext-wght-normal.woff2']
];

for (const [from, to] of copies) {
  const dest = path.join(root, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(root, from), dest);
  console.log(`copied ${to}`);
}
