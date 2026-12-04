'use strict';
/**
 * DEPAI Execution Sandbox
 * - Every project gets an isolated workspace directory.
 * - All paths are resolved & verified to stay inside the workspace (path traversal + symlink escape protection).
 * - Commands are tokenized WITHOUT a shell; only allowlisted binaries can run; shell metacharacters are rejected.
 * - Commands run inside bubblewrap (Linux namespaces): read-only system, workspace mounted at /workspace,
 *   private /tmp, no network unless explicitly allowed, plus prlimit CPU / memory / file-size / process limits
 *   and a hard wall-clock timeout.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');

const DEFAULT_ALLOWLIST = ['node', 'npm', 'npx', 'git', 'python3', 'python', 'pip', 'pip3', 'pytest', 'php', 'ls', 'cat', 'pwd', 'echo',
  'mkdir', 'touch', 'cp', 'mv', 'rm', 'grep', 'find', 'head', 'tail', 'wc', 'diff', 'tsc', 'sed', 'true', 'test', 'which', 'tree', 'sort', 'uniq'];
const DANGEROUS = new Set(['rm', 'mv']);           // need approval by default
const NETWORK_HUNGRY = new Set(['npm', 'npx', 'pip', 'pip3']); // typically need network (install)
const IGNORED_DIRS = new Set(['node_modules', '.git', '.home', '__pycache__', '.next', 'dist', '.venv', 'venv', '.cache']);
const EXPORT_EXCLUDE = [/^\.env(\..*)?$/i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /^\.npmrc$/i, /^\.netrc$/i, /^\.pypirc$/i, /\.p12$/i, /\.pfx$/i];
const BLOCKED_EXT = new Set(['.exe', '.dll', '.msi', '.scr', '.com', '.vbs', '.bat', '.cmd', '.ps1', '.app', '.dmg', '.iso', '.apk']);

class SandboxError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function detectSandbox(mode) {
  if (mode === 'none') return 'none';
  const r = spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { timeout: 5000 });
  const ok = r.status === 0;
  if (mode === 'bwrap' && !ok) throw new Error('EXECUTOR_SANDBOX=bwrap but bubblewrap is not usable on this host');
  return ok ? 'bwrap' : 'none';
}

class Sandbox {
  constructor({ root, sandbox = 'auto', allowlist } = {}) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
    this.mode = detectSandbox(sandbox);
    this.allowlist = new Set(allowlist || DEFAULT_ALLOWLIST);
    this.procs = new Map(); // background processes
    this.nextPort = 5100;
  }

  // ---------------- workspace & paths ----------------
  wsDir(id) {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(String(id))) throw new SandboxError(400, 'workspace id tidak valid');
    return path.join(this.root, id);
  }
  async init(id) { const d = this.wsDir(id); await fsp.mkdir(d, { recursive: true }); return d; }
  async exists(id) { try { await fsp.access(this.wsDir(id)); return true; } catch { return false; } }
  async destroy(id) { this.stopAll(id); await fsp.rm(this.wsDir(id), { recursive: true, force: true }); }

  /** Resolve a user/AI supplied relative path safely inside the workspace. */
  async safe(id, rel = '.', { mustExist = false } = {}) {
    const base = this.wsDir(id);
    if (typeof rel !== 'string' || rel.includes('\0')) throw new SandboxError(400, 'path tidak valid');
    const cleaned = rel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^workspace\//, '');
    const abs = path.resolve(base, cleaned || '.');
    if (abs !== base && !abs.startsWith(base + path.sep)) throw new SandboxError(403, `Path di luar workspace ditolak: ${rel}`);
    // symlink escape check on the deepest existing ancestor
    let probe = abs;
    while (probe.length >= base.length) {
      try {
        const real = await fsp.realpath(probe);
        const realBase = await fsp.realpath(base);
        if (real !== realBase && !real.startsWith(realBase + path.sep)) throw new SandboxError(403, 'Symlink keluar workspace ditolak');
        break;
      } catch (e) {
        if (e instanceof SandboxError) throw e;
        if (e.code !== 'ENOENT') throw e;
        probe = path.dirname(probe);
      }
    }
    if (mustExist) { try { await fsp.access(abs); } catch { throw new SandboxError(404, `Tidak ditemukan: ${rel}`); } }
    return abs;
  }
  rel(id, abs) { return path.relative(this.wsDir(id), abs).split(path.sep).join('/') || '.'; }

  // ---------------- file operations ----------------
  async tree(id, { maxEntries = 5000 } = {}) {
    const base = await this.init(id);
    const out = []; let count = 0;
    const walk = async (dir, depth) => {
      if (count > maxEntries || depth > 25) return;
      let entries = await fsp.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
      for (const e of entries) {
        if (++count > maxEntries) return;
        const abs = path.join(dir, e.name);
        const rel = path.relative(base, abs).split(path.sep).join('/');
        if (e.isSymbolicLink()) { out.push({ path: rel, type: 'symlink' }); continue; }
        if (e.isDirectory()) {
          const ignored = IGNORED_DIRS.has(e.name);
          out.push({ path: rel, type: 'dir', ignored });
          if (!ignored) await walk(abs, depth + 1);
        } else if (e.isFile()) {
          const st = await fsp.stat(abs);
          out.push({ path: rel, type: 'file', size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    await walk(base, 0);
    return { entries: out, truncated: count > maxEntries };
  }
  async list(id, rel = '.') {
    const abs = await this.safe(id, rel, { mustExist: true });
    const entries = await fsp.readdir(abs, { withFileTypes: true });
    return entries.map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other' }));
  }
  async read(id, rel, { maxBytes = 2 * 1024 * 1024 } = {}) {
    const abs = await this.safe(id, rel, { mustExist: true });
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw new SandboxError(400, 'Bukan file');
    if (st.size > maxBytes) throw new SandboxError(413, `File terlalu besar (${st.size} bytes)`);
    const buf = await fsp.readFile(abs);
    const binary = isBinary(buf);
    return { path: this.rel(id, abs), size: st.size, binary, content: binary ? buf.toString('base64') : buf.toString('utf8'), encoding: binary ? 'base64' : 'utf8' };
  }
  async readBuffer(id, rel) { const abs = await this.safe(id, rel, { mustExist: true }); return fsp.readFile(abs); }
  async write(id, rel, content, { encoding = 'utf8', maxBytes = 5 * 1024 * 1024 } = {}) {
    const abs = await this.safe(id, rel);
    if (abs === this.wsDir(id)) throw new SandboxError(400, 'path file wajib diisi');
    const buf = Buffer.from(String(content ?? ''), encoding === 'base64' ? 'base64' : 'utf8');
    if (buf.length > maxBytes) throw new SandboxError(413, 'Konten terlalu besar');
    let existed = true; try { await fsp.access(abs); } catch { existed = false; }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, buf);
    return { path: this.rel(id, abs), size: buf.length, created: !existed };
  }
  /** Exact search/replace edit. */
  async edit(id, rel, oldStr, newStr, { replaceAll = false } = {}) {
    const f = await this.read(id, rel);
    if (f.binary) throw new SandboxError(400, 'Tidak bisa mengedit file biner');
    if (!oldStr) throw new SandboxError(400, 'old_string wajib diisi');
    const n = f.content.split(oldStr).length - 1;
    if (n === 0) throw new SandboxError(409, 'old_string tidak ditemukan di file');
    if (n > 1 && !replaceAll) throw new SandboxError(409, `old_string muncul ${n} kali; buat lebih spesifik atau gunakan replace_all`);
    const next = replaceAll ? f.content.split(oldStr).join(newStr) : f.content.replace(oldStr, () => newStr);
    await this.write(id, rel, next);
    return { path: f.path, replacements: replaceAll ? n : 1 };
  }
  async mkdir(id, rel) { const abs = await this.safe(id, rel); await fsp.mkdir(abs, { recursive: true }); return { path: this.rel(id, abs) }; }
  async remove(id, rel) {
    const abs = await this.safe(id, rel, { mustExist: true });
    if (abs === this.wsDir(id)) throw new SandboxError(400, 'Tidak bisa menghapus root workspace');
    await fsp.rm(abs, { recursive: true, force: true });
    return { path: this.rel(id, abs), deleted: true };
  }
  async rename(id, from, to) {
    const a = await this.safe(id, from, { mustExist: true }); const b = await this.safe(id, to);
    await fsp.mkdir(path.dirname(b), { recursive: true }); await fsp.rename(a, b);
    return { from: this.rel(id, a), to: this.rel(id, b) };
  }
  async search(id, pattern, { maxResults = 200 } = {}) {
    const { entries } = await this.tree(id);
    const re = new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const hits = [];
    for (const e of entries) {
      if (e.type !== 'file' || e.size > 512 * 1024) continue;
      const buf = await fsp.readFile(path.join(this.wsDir(id), e.path));
      if (isBinary(buf)) continue;
      const lines = buf.toString('utf8').split('\n');
      lines.forEach((l, i) => { if (hits.length < maxResults && re.test(l)) hits.push({ path: e.path, line: i + 1, text: l.slice(0, 300) }); });
      if (hits.length >= maxResults) break;
    }
    return hits;
  }
  /** Snapshot all text files (for DB persistence/versioning). */
  async snapshot(id, { maxFileBytes = 1024 * 1024, maxTotal = 25 * 1024 * 1024 } = {}) {
    const { entries } = await this.tree(id);
    const files = []; let total = 0;
    for (const e of entries) {
      if (e.type !== 'file' || e.size > maxFileBytes) continue;
      if (EXPORT_EXCLUDE.some((r) => r.test(path.basename(e.path)))) continue;
      const buf = await fsp.readFile(path.join(this.wsDir(id), e.path));
      total += buf.length; if (total > maxTotal) break;
      const bin = isBinary(buf);
      files.push({ path: e.path, encoding: bin ? 'base64' : 'utf8', content: bin ? buf.toString('base64') : buf.toString('utf8'), size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
    }
    return files;
  }
  async restore(id, files, { clean = true } = {}) {
    const dir = await this.init(id);
    if (clean) {
      for (const e of await fsp.readdir(dir)) if (!['node_modules', '.git', '.home'].includes(e)) await fsp.rm(path.join(dir, e), { recursive: true, force: true });
    }
    for (const f of files) await this.write(id, f.path, f.content, { encoding: f.encoding, maxBytes: 20 * 1024 * 1024 });
    return { restored: files.length };
  }

  // ---------------- command execution ----------------
  /** Tokenize a command line without a shell. Supports quotes and `&&` chaining only. */
  parse(cmdline) {
    if (typeof cmdline !== 'string' || !cmdline.trim()) throw new SandboxError(400, 'command kosong');
    if (cmdline.length > 4000) throw new SandboxError(400, 'command terlalu panjang');
    const chains = [[]]; let cur = ''; let q = null; let hasTok = false;
    for (let i = 0; i < cmdline.length; i++) {
      const c = cmdline[i];
      if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < cmdline.length) cur += cmdline[++i]; else cur += c; continue; }
      if (c === '"' || c === "'") { q = c; hasTok = true; continue; }
      if (c === '&' && cmdline[i + 1] === '&') { if (hasTok) chains[chains.length - 1].push(cur); cur = ''; hasTok = false; chains.push([]); i++; continue; }
      if ('|;<>`$&\n'.includes(c)) throw new SandboxError(400, `Karakter shell "${c}" tidak diizinkan. Gunakan perintah tunggal atau rantai "&&".`);
      if (/\s/.test(c)) { if (hasTok) chains[chains.length - 1].push(cur); cur = ''; hasTok = false; continue; }
      cur += c; hasTok = true;
    }
    if (q) throw new SandboxError(400, 'Tanda kutip tidak ditutup');
    if (hasTok) chains[chains.length - 1].push(cur);
    const out = chains.filter((c) => c.length);
    for (const argv of out) {
      const bin = argv[0];
      if (bin.includes('/')) throw new SandboxError(403, `Gunakan nama perintah, bukan path: ${bin}`);
      if (!this.allowlist.has(bin)) throw new SandboxError(403, `Perintah "${bin}" tidak ada dalam allowlist`);
      // block absolute paths & parent traversal in args (defense in depth; bwrap also hides host FS)
      for (const a of argv.slice(1)) if (/^\/(?!workspace(\/|$)|tmp(\/|$)|dev\/null$)/.test(a) || /(^|\/)\.\.(\/|$)/.test(a)) throw new SandboxError(403, `Argumen path di luar workspace ditolak: ${a}`);
    }
    return out;
  }
  classify(argvs) {
    return {
      dangerous: argvs.some((a) => DANGEROUS.has(a[0]) || (a[0] === 'git' && ['push', 'reset', 'clean'].includes(a[1]))),
      needsNetwork: argvs.some((a) => NETWORK_HUNGRY.has(a[0]) || (a[0] === 'git' && ['clone', 'pull', 'push', 'fetch'].includes(a[1]))),
    };
  }
  wrap(id, argv, { network = false, memoryMb = 2048, cpuSeconds = 120, cwdRel = '.', env = {} }) {
    const ws = this.wsDir(id);
    // V8 + WebAssembly (undici/fetch) reserve tens of GB of *virtual* address space with guard pages,
    // so RLIMIT_AS cannot express a real memory budget. It is kept only as a 64 GB runaway backstop;
    // the effective budget is the Node heap cap (NODE_OPTIONS) plus the container memory limit
    // (docker run --memory) for the execution service in production.
    const asBytes = 64 * 1024 * 1024 * 1024;
    const limits = ['prlimit', `--as=${asBytes}`, `--cpu=${cpuSeconds}`, `--fsize=${512 * 1024 * 1024}`, '--nofile=1024', '--'];
    const baseEnv = {
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: this.mode === 'bwrap' ? '/workspace/.home' : path.join(ws, '.home'),
      LANG: 'C.UTF-8', TERM: 'xterm-256color', CI: '1', NODE_ENV: 'development', npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false',
      NODE_OPTIONS: `--max-old-space-size=${Math.max(128, Math.floor(memoryMb * 0.75))}`,
      ...pickCaEnv(),
      ...env,
    };
    fs.mkdirSync(path.join(ws, '.home'), { recursive: true });
    if (this.mode !== 'bwrap') return { cmd: limits[0], args: [...limits.slice(1), ...argv], cwd: path.join(ws, cwdRel), env: baseEnv };
    const args = [
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin',
      '--ro-bind-try', '/etc/alternatives', '/etc/alternatives', '--ro-bind-try', '/etc/ssl', '/etc/ssl', '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
      '--ro-bind-try', '/etc/passwd', '/etc/passwd', '--ro-bind-try', '/etc/group', '/etc/group', '--ro-bind-try', '/etc/gitconfig', '/etc/gitconfig',
      '--bind', ws, '/workspace', '--chdir', path.posix.join('/workspace', cwdRel.split(path.sep).join('/')),
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', '--die-with-parent', '--new-session', '--clearenv',
    ];
    if (network) args.push('--share-net', '--ro-bind-try', '/etc/resolv.conf', '/etc/resolv.conf', '--ro-bind-try', '/etc/hosts', '/etc/hosts');
    else args.push('--unshare-net');
    for (const [k, v] of Object.entries(baseEnv)) args.push('--setenv', k, String(v));
    return { cmd: 'bwrap', args: [...args, ...limits, ...argv], cwd: ws, env: {} };
  }
  /** Run a command (or && chain) to completion. Never uses a shell. */
  async exec(id, cmdline, { timeoutMs = 120000, network = false, memoryMb, cpuSeconds, cwd = '.', env, onData, signal } = {}) {
    await this.init(id);
    const argvs = typeof cmdline === 'string' ? this.parse(cmdline) : cmdline;
    const cwdAbs = await this.safe(id, cwd, { mustExist: true });
    const cwdRel = path.relative(this.wsDir(id), cwdAbs) || '.';
    const started = Date.now(); let stdout = ''; let stderr = ''; let exitCode = 0; let timedOut = false;
    const cap = (s, add) => (s.length > 200000 ? s : s + add);
    for (const argv of argvs) {
      const w = this.wrap(id, argv, { network, memoryMb, cpuSeconds, cwdRel, env });
      const remaining = timeoutMs - (Date.now() - started);
      if (remaining <= 0) { timedOut = true; exitCode = 124; break; }
      const r = await new Promise((resolve) => {
        const child = spawn(w.cmd, w.args, { cwd: w.cwd, env: w.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
        const t = setTimeout(() => { timedOut = true; kill(); }, remaining);
        signal?.addEventListener?.('abort', kill, { once: true });
        child.stdout.on('data', (d) => { const s = d.toString(); stdout = cap(stdout, s); onData?.('stdout', s); });
        child.stderr.on('data', (d) => { const s = d.toString(); stderr = cap(stderr, s); onData?.('stderr', s); });
        child.on('error', (e) => { clearTimeout(t); resolve({ code: 127, err: e.message }); });
        child.on('close', (code, sig) => { clearTimeout(t); resolve({ code: code ?? (sig ? 137 : 1) }); });
      });
      if (r.err) stderr += r.err;
      exitCode = timedOut ? 124 : r.code;
      if (exitCode !== 0) break;
    }
    if (timedOut) stderr += `\n[depai] Dihentikan: melebihi batas waktu ${timeoutMs}ms`;
    return { command: typeof cmdline === 'string' ? cmdline : argvs.map((a) => a.join(' ')).join(' && '), exitCode, stdout, stderr, durationMs: Date.now() - started, timedOut, sandbox: this.mode, network };
  }

  // ---------------- background processes (dev servers / preview) ----------------
  startProcess(id, cmdline, { memoryMb, cpuSeconds = 3600, env = {} } = {}) {
    const argvs = this.parse(cmdline);
    if (argvs.length !== 1) throw new SandboxError(400, 'Proses background harus satu perintah');
    const port = this.allocPort();
    argvs[0] = argvs[0].map((a) => a.replace(/\$\{?PORT\}?/g, String(port))); // allow `--port $PORT` without a shell
    // Preview servers must share the host network namespace so the executor can reach the port.
    const w = this.wrap(id, argvs[0], { network: true, memoryMb, cpuSeconds, env: { PORT: String(port), HOST: '127.0.0.1', ...env } });
    const child = spawn(w.cmd, w.args, { cwd: w.cwd, env: w.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const pid = crypto.randomBytes(6).toString('hex');
    const p = { pid, ws: id, command: cmdline, port, status: 'running', startedAt: Date.now(), logs: [], child, exitCode: null };
    const push = (stream, d) => { p.logs.push({ t: Date.now(), stream, text: d.toString() }); if (p.logs.length > 1000) p.logs.splice(0, p.logs.length - 1000); };
    child.stdout.on('data', (d) => push('stdout', d)); child.stderr.on('data', (d) => push('stderr', d));
    child.on('close', (code) => { p.status = 'exited'; p.exitCode = code; });
    child.on('error', (e) => { p.status = 'exited'; push('stderr', e.message); });
    this.procs.set(pid, p);
    return this.procInfo(p);
  }
  allocPort() { const used = new Set([...this.procs.values()].filter((p) => p.status === 'running').map((p) => p.port)); let port = this.nextPort; while (used.has(port)) port++; this.nextPort = port + 1 > 5199 ? 5100 : port + 1; return port; }
  procInfo(p) { return { pid: p.pid, command: p.command, port: p.port, status: p.status, exitCode: p.exitCode, startedAt: p.startedAt }; }
  listProcesses(id) { return [...this.procs.values()].filter((p) => p.ws === id).map((p) => this.procInfo(p)); }
  getProcess(id, pid) { const p = this.procs.get(pid); if (!p || p.ws !== id) throw new SandboxError(404, 'Proses tidak ditemukan'); return p; }
  stopProcess(id, pid) { const p = this.getProcess(id, pid); try { process.kill(-p.child.pid, 'SIGKILL'); } catch {} p.status = 'stopped'; return this.procInfo(p); }
  stopAll(id) { for (const p of this.procs.values()) if (p.ws === id && p.status === 'running') { try { process.kill(-p.child.pid, 'SIGKILL'); } catch {} p.status = 'stopped'; } }

  // ---------------- ZIP ----------------
  /** Secure ZIP extraction: ZIP-slip, absolute paths, symlinks, zip bombs, entry limits, dangerous types. */
  async importZip(id, buffer, { maxEntries = 5000, maxUncompressed = 300 * 1024 * 1024, maxFile = 50 * 1024 * 1024, clean = false } = {}) {
    const AdmZip = require('adm-zip');
    let zip;
    try { zip = new AdmZip(buffer); } catch { throw new SandboxError(400, 'File ZIP rusak atau tidak valid'); }
    const entries = zip.getEntries();
    if (entries.length > maxEntries) throw new SandboxError(413, `ZIP berisi ${entries.length} entri (maks ${maxEntries})`);
    const declared = entries.reduce((s, e) => s + (e.header.size || 0), 0);
    if (declared > maxUncompressed) throw new SandboxError(413, `Ukuran hasil ekstrak ${declared} bytes melebihi batas`);
    for (const e of entries) {
      const ratio = e.header.compressedSize > 0 ? e.header.size / e.header.compressedSize : 0;
      if (ratio > 200 && e.header.size > 10 * 1024 * 1024) throw new SandboxError(413, `Terindikasi zip bomb: ${e.entryName}`);
    }
    // strip single common top-level folder (e.g. project-main/)
    const names = entries.map((e) => e.entryName.replace(/\\/g, '/')).filter((n) => !n.startsWith('__MACOSX/'));
    const tops = new Set(names.map((n) => n.split('/')[0]));
    const strip = tops.size === 1 && names.every((n) => n.includes('/')) ? [...tops][0] + '/' : '';
    if (clean) await this.destroy(id);
    await this.init(id);
    const extracted = []; const skipped = []; let total = 0;
    for (const e of entries) {
      let name = e.entryName.replace(/\\/g, '/');
      const reason = (() => {
        if (name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(name)) return 'metadata OS';
        if (name.includes('\0')) return 'null byte';
        if (/^([a-zA-Z]:|\/)/.test(name)) return 'path absolut';
        if (name.split('/').includes('..')) return 'path traversal (ZIP slip)';
        const mode = (e.header.attr >>> 16) & 0o170000;
        if (mode === 0o120000) return 'symlink';
        if (/(^|\/)node_modules\//.test(name)) return 'node_modules';
        if (BLOCKED_EXT.has(path.extname(name).toLowerCase())) return 'tipe file berbahaya';
        return null;
      })();
      if (reason) { skipped.push({ path: name, reason }); continue; }
      if (strip && name.startsWith(strip)) name = name.slice(strip.length);
      if (!name) continue;
      const abs = await this.safe(id, name); // double check
      if (e.isDirectory) { await fsp.mkdir(abs, { recursive: true }); continue; }
      const data = e.getData();
      if (data.length > maxFile) { skipped.push({ path: name, reason: 'file terlalu besar' }); continue; }
      total += data.length;
      if (total > maxUncompressed) throw new SandboxError(413, 'Total ukuran ekstrak melebihi batas (zip bomb protection)');
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, data, { mode: 0o644 });
      extracted.push({ path: name, size: data.length });
    }
    return { extracted: extracted.length, skipped, totalBytes: total, files: extracted, strippedPrefix: strip || null };
  }
  /** Build a ZIP of the workspace, excluding secrets and heavy folders. */
  async exportZip(id, { name = 'project' } = {}) {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip();
    const { entries } = await this.tree(id, { maxEntries: 20000 });
    let count = 0; const excluded = [];
    for (const e of entries) {
      if (e.type !== 'file') continue;
      const base = path.basename(e.path);
      if (EXPORT_EXCLUDE.some((r) => r.test(base))) { excluded.push(e.path); continue; }
      zip.addFile(`${name}/${e.path}`, await fsp.readFile(path.join(this.wsDir(id), e.path)));
      count++;
    }
    return { buffer: zip.toBuffer(), files: count, excluded };
  }
}

/** Forward host CA-bundle settings (corporate proxies / custom roots) so TLS works inside the sandbox. */
function pickCaEnv() {
  const out = {};
  for (const k of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'PIP_CERT', 'GIT_SSL_CAINFO']) if (process.env[k]) out[k] = process.env[k];
  if (process.env.SSL_CERT_FILE && !out.GIT_SSL_CAINFO) out.GIT_SSL_CAINFO = process.env.SSL_CERT_FILE;
  return out;
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

module.exports = { Sandbox, SandboxError, DEFAULT_ALLOWLIST, DANGEROUS, isBinary };
