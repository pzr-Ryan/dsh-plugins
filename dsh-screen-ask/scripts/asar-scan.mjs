import { openSync, readSync, readFileSync, closeSync, statSync } from 'node:fs';
const asar = 'D:/DSH/resources/app.asar';
const fd = openSync(asar, 'r');
const head = Buffer.alloc(16); readSync(fd, head, 0, 16, 0);
const base = 8 + head.readUInt32LE(4);
const size = head.readUInt32LE(12);
const treeBuf = Buffer.alloc(size); readSync(fd, treeBuf, 0, size, 16);
const tree = JSON.parse(treeBuf.toString('utf8'));
const files = [];
(function walk(node, prefix){ for (const [k,v] of Object.entries(node.files||{})) { const p = prefix + '/' + k; if (v.files) walk(v,p); else files.push({p, off:Number(v.offset), size:v.size}); } })(tree, '');
const args = process.argv.slice(2);
if (args[0] === 'find') {
  const re = new RegExp(args[1], 'i');
  for (const f of files) if (re.test(f.p)) console.log(f.size, f.p);
}
if (args[0] === 'read') {
  const f = files.find(x => x.p === args[1]);
  if (!f) { console.error('missing'); process.exit(1); }
  const b = Buffer.alloc(f.size); readSync(fd, b, 0, f.size, base + f.off);
  console.log(b.toString('utf8'));
}
if (args[0] === 'grep') {
  const re = new RegExp(args[1], 'i');
  const filter = args[2] ? new RegExp(args[2], 'i') : /.js$/;
  for (const f of files) { if (!filter.test(f.p) || f.size > 3e6) continue; const b = Buffer.alloc(f.size); readSync(fd, b, 0, f.size, base + f.off); const s = b.toString('utf8'); if (re.test(s)) { const i = s.search(re); console.log('### ' + f.p + ' @ ' + i); console.log(s.slice(Math.max(0, i-300), i+700)); } }
}
