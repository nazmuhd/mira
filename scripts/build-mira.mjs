import { copyFileSync } from 'node:fs';

copyFileSync('dist-offline/index.html', 'mira.html');
console.log('Copied dist-offline/index.html -> mira.html');
