# DEPAI V3.0 — Ultimate AI Agent Platform

DEPAI adalah platform AI Coding Agent berbasis Groq: agent menulis file, menjalankan perintah di terminal sandbox, membaca error, memperbaikinya, menguji, lalu menyerahkan hasil berupa project yang bisa di-download (ZIP) atau di-push ke GitHub.

## Arsitektur

```
Browser (HTML/CSS/JS ES modules, Lucide, Chart.js)
   │  fetch + SSE, cookie HTTP-only + CSRF
   ▼
Express backend (server/)  ── Neon/PostgreSQL (pg, schema.sql)
   │   ├─ Groq API (chat, tool calling, model router)
   │   ├─ GitHub REST API (OAuth, repo, commit, push)
   │   └─ OpenCode server resmi (`opencode serve`, HTTP API + SSE)
   ▼  Bearer EXECUTOR_TOKEN
Execution Service (executor/) — terminal, file system, proses preview, ZIP
   └─ setiap perintah berjalan di sandbox bubblewrap per workspace
```

Computer Mode hanya menjalankan perintah di sandbox server (workspace project), bukan di komputer pengguna. Tidak ada shell bebas: perintah di-parse tanpa shell, dicek terhadap allowlist, pipe/redirect/substitusi ditolak, dan setiap tool tunduk pada Settings → Agent → Tools Access.

## Mode di kolom chat

Semua mode dipilih dari menu di kolom chat (tombol mode di samping ikon lampiran), seperti Perplexity — tidak lagi ada di sidebar:

| Mode | Fungsi |
|---|---|
| Chat | Tanya jawab & tulis kode (Groq, model router) |
| Web Research | Riset web dengan sumber |
| Agent | Menulis kode, menjalankan test di sandbox, memperbaiki error |
| Computer | Mengoperasikan workspace sandbox: file, terminal, preview |
| Multi-Agent | Planner → Coding → Testing → Review → Docs |
| OpenCode | Lewat server OpenCode resmi, fallback ke Groq bila tidak tersedia |

Pada mode Agent/Computer/Multi-Agent/OpenCode, langkah kerja (file yang ditulis, diff edit, output terminal, persetujuan) tampil langsung sebagai pesan chat biasa selebar kolom chat. Tombol **File & Editor** membuka panel workspace besar (explorer folder, editor, terminal, preview) di samping chat — layar penuh di HP. URL lama `#/agent`, `#/computer`, `#/multi-agent`, `#/research` otomatis dialihkan ke chat dengan mode yang sesuai.

## Struktur folder

```
api/index.js                 entry Vercel (serverless)
executor/                    Execution Service terpisah (server.js, sandbox.js, Dockerfile)
public/                      landing (index.html), auth.html, app.html, css/, js/, assets/
  js/app/views/              chat, workspace (agent/computer/multi-agent/editor/terminal/files),
                             projects, zip, github, opencode, models, playground, usage,
                             apimgmt, settings, help
server/
  app.js, index.js, config.js
  db/pool.js, db/migrate.js  koneksi pg + migrasi dari schema.sql
  lib/                       crypto (AES-256-GCM, token), http, audit, sse
  middleware/                auth (session cookie, CSRF, RBAC), rateLimit, errors
  routes/                    auth, chat, agent, projects, preview, github, settings,
                             apiManagement, opencode, system
  services/                  groq, models (router), agent (loop 11 langkah), multiAgent,
                             toolRegistry, permissions, projects, templates, opencode,
                             github, mailer, executorClient
schema.sql                   satu file schema lengkap
scripts/check-syntax.js      cek sintaks semua file JS
tests/                       api, agent, templates, opencode (node:test)
```

## Menjalankan lokal

Kebutuhan: Node.js 20+, PostgreSQL (atau Neon), `bubblewrap` (`apt install bubblewrap`) untuk sandbox, git.

```bash
npm install
cp .env.example .env          # isi ENCRYPTION_KEY (64 hex), EXECUTOR_TOKEN (>=16 char), DATABASE_URL
npm run db:migrate            # menjalankan schema.sql
npm run dev                   # http://localhost:3000 (executor tertanam di :4100 bila EXECUTOR_URL kosong)
npm test                      # test integrasi (butuh database)
npm run check                 # cek sintaks
```

Daftar akun di `/register`. Pengguna pertama otomatis `admin`. Tanpa `RESEND_API_KEY`, email reset password dicetak ke log server.

## Konfigurasi eksternal

| Fitur | Yang dibutuhkan |
|---|---|
| Groq | API key dari console.groq.com — simpan di menu API Management (dienkripsi, tidak pernah dikirim ke browser) atau `GROQ_API_KEY` |
| Neon | `DATABASE_URL` Neon (`sslmode=require`), lalu `npm run db:migrate` |
| GitHub | Buat OAuth App di github.com/settings/developers. **Authorization callback URL** = `https://<domain-kamu>/api/github/callback` (URL persisnya tampil di halaman GitHub aplikasi, ada tombol Salin). Isi `GITHUB_CLIENT_ID` dan `GITHUB_CLIENT_SECRET`; `GITHUB_CALLBACK_URL` boleh dikosongkan (otomatis dari `APP_URL`/domain yang dipakai). Jangan biarkan berisi `localhost` di production |
| OpenCode | Jalankan `opencode serve --port 4096` di mesin yang sama dengan executor, set `OPENCODE_URL`, `OPENCODE_WORKSPACES` (path workspace yang dilihat OpenCode) dan `OPENCODE_PASSWORD` bila server memakai basic auth. Jika tidak tersedia, agent otomatis memakai Groq. |
| Email (Resend) | `RESEND_API_KEY` dari resend.com/api-keys dan `MAIL_FROM` dengan domain yang sudah diverifikasi di Resend (`onboarding@resend.dev` hanya untuk uji coba ke email akun Resend sendiri) |

## Admin, maintenance & profil

- **Login admin**: isi `ADMIN_USERNAME` dan `ADMIN_PASSWORD` di environment server (Vercel → Settings → Environment Variables, atau `.env`). Di halaman login, ketik username itu di kolom "Email atau username". Akun admin dibuat/disinkronkan otomatis saat login pertama (email `ADMIN_EMAIL`, default `admin@depai.local`). Password di env selalu menjadi sumber kebenaran untuk akun ini. Kredensial **tidak** disimpan di repo karena repo publik.
- **Admin Panel** (`#/admin`, hanya role admin): statistik, saklar **Mode Maintenance** real-time + pesan, dan manajemen user (ubah role, suspend/aktifkan; suspend langsung mencabut semua sesi).
- **Maintenance real-time**: status disimpan di `system_settings` dan disiarkan lewat SSE `GET /api/system/maintenance/stream` (fallback polling). Saat aktif, semua API non-admin dibalas `503`, pengguna melihat layar maintenance tanpa reload, dan otomatis kembali normal saat dimatikan. Admin tetap bisa memakai aplikasi (banner kuning).
- **Profil** (`#/profile`, klik avatar di sidebar): ganti nama, unggah/hapus foto profil (dipotong persegi 256 px di browser), ganti password.
- **Riwayat chat**: tombol Sematkan, Ganti nama, dan Hapus di setiap item (desktop saat hover, selalu tampil di layar sentuh); chat tersemat tampil di bagian "Disematkan". Drawer mobile juga punya tombol sematkan/hapus.
- **Komunitas** di sidebar: [GitHub DEPAI](https://github.com/pam873853-source) dan [Saluran WhatsApp](https://whatsapp.com/channel/0029VbEbK4dHgZWWJmXFP52o).

## Deploy

Mode Agent/Computer/Multi-Agent butuh **Execution Service** (sandbox untuk menulis file & menjalankan perintah). Ada dua cara:

**A. All-in-one (paling mudah)** — Railway/Render/Fly.io/VPS, satu service:
```bash
docker build -t depai .
docker run -d -p 3000:3000 --cap-add SYS_ADMIN -v depai-ws:/data/workspaces \
  -e DATABASE_URL=... -e DATABASE_SSL=true -e ENCRYPTION_KEY=<64 hex> -e EXECUTOR_TOKEN=<token-panjang> -e APP_URL=https://domainmu depai
```
Jangan isi `EXECUTOR_URL`; executor otomatis berjalan di dalam proses yang sama (127.0.0.1:4100) dan schema.sql diterapkan saat start.

**B. Vercel + executor terpisah** — Vercel tidak bisa menjalankan terminal persisten, jadi Execution Service dideploy terpisah. Tanpa `EXECUTOR_URL` yang aktif, kolom chat menampilkan peringatan "Execution Service offline" dan permintaan Agent/Computer gagal dengan pesan yang menjelaskan penyebabnya (bukan lagi "Terjadi kesalahan server").

1. Execution Service (Fly.io/Railway/Render/VPS):
   ```bash
   docker build -f executor/Dockerfile -t depai-executor .
   docker run -d -p 4100:4100 --memory 2g --cpus 2 --cap-add SYS_ADMIN \
     -e EXECUTOR_TOKEN=<token-panjang> -v depai-ws:/data/workspaces depai-executor
   ```
   Pakai `--memory` di container sebagai batas memori utama; executor juga membatasi heap Node lewat `NODE_OPTIONS` dan CPU time per proses.
2. Neon: buat database, jalankan `DATABASE_URL=... npm run db:migrate`.
3. Vercel: import repo GitHub, set env `DATABASE_URL`, `DATABASE_SSL=true`, `ENCRYPTION_KEY`, `APP_URL`, `EXECUTOR_URL=https://<executor>`, `EXECUTOR_TOKEN`, GitHub OAuth, `OPENCODE_URL` (opsional), `RESEND_API_KEY` + `MAIL_FROM` (opsional). `vercel.json` sudah mengarahkan semua route ke `api/index.js`.

## Tampilan

- Tiga mode tema: Sistem (mengikuti perangkat, berubah otomatis), Gelap, dan Terang. Untuk pengguna login, tema disimpan di `user_settings.theme`; tombol tema ada di topbar dan Settings → General. Di landing/login, preferensi disimpan di browser.
- Halaman tidak bisa di-zoom (pinch, double-tap, Ctrl+scroll, Ctrl +/-) dan tidak bisa digeser ke samping; blok kode, tabel, dan terminal tetap bisa di-scroll horizontal di dalam panelnya.

## Keamanan

- Password bcrypt, session token acak (hash SHA-256 di DB), cookie HTTP-only + SameSite, CSRF token, RBAC (user/admin), rate limit login/chat/agent.
- API key Groq dan token GitHub dienkripsi AES-256-GCM di database; frontend hanya melihat versi tersamar.
- ZIP: proteksi ZIP Slip/path traversal, symlink, batas jumlah entry dan ukuran terkompresi/tidak terkompresi (ZIP bomb). Export mengecualikan `.env`, key/token, `node_modules`, `.git`.
- Auto Push GitHub hanya aktif setelah konfirmasi eksplisit, tidak pernah ke default branch, dan push manual selalu menampilkan ringkasan perubahan + branch tujuan.

## Batasan yang jujur

- ORM: memakai `pg` dengan query parameterized + migrasi `schema.sql`, bukan Drizzle/Prisma.
- Groq, GitHub OAuth, Neon dan Resend belum diuji dengan kredensial asli di lingkungan pengembangan ini. Agent loop diuji end-to-end memakai test double berformat API Groq (`GROQ_BASE_URL`, hanya di test).
- OpenCode diuji terhadap `opencode serve` asli (health, providers, session, event stream); menjalankan prompt OpenCode butuh provider/model yang dikonfigurasi di OpenCode.
- Terminal sengaja menolak pipe, redirect, dan substitusi shell.
- Template Python (FastAPI) dan PHP tidak diuji otomatis (fastapi/php tidak terpasang di sandbox pengembangan); template Node diuji.
