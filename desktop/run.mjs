// Opens the desktop app from the project (npm run desktop / desktop:dev).
// Removes ELECTRON_RUN_AS_NODE first: VS Code and other Electron apps pass it to
// the shells they start, and with it Electron runs as plain Node (no window).
import { spawn } from 'node:child_process';
import electron from 'electron';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['desktop/dist/main.cjs', ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
