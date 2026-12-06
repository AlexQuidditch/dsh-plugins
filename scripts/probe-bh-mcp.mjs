// Probe the browser-harness MCP server over stdio: initialize + tools/list.
import { spawn } from 'node:child_process';

const bin = process.env.BH_MCP_BIN || `${process.env.HOME}/.local/bin/browser-harness-mcp`;
const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
const done = (code) => {
  child.kill('SIGKILL');
  process.exit(code);
};

child.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log('RAW', line.slice(0, 200)); continue; }
    if (msg.id === 1) {
      console.log('initialize:', JSON.stringify(msg.result?.serverInfo ?? msg.error));
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    } else if (msg.id === 2) {
      const tools = msg.result?.tools ?? [];
      console.log('tool count:', tools.length);
      console.log('tools:', tools.map((t) => t.name).join(', '));
      console.log('first schema:', JSON.stringify(tools[0] ?? null).slice(0, 400));
      done(0);
    } else if (msg.error) {
      console.log('error:', JSON.stringify(msg.error).slice(0, 300));
      done(1);
    }
  }
});
child.stderr.on('data', (d) => console.log('stderr:', d.toString().trim().slice(0, 300)));
child.on('exit', (code, sig) => console.log(`child exited code=${code} sig=${sig}`));

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '1.0.0' } } });
setTimeout(() => { console.log('TIMEOUT'); done(1); }, 30000);
