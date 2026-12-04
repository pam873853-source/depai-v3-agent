-- =====================================================================
-- DEPAI V3.0 — Complete Database Schema (Neon Serverless PostgreSQL)
-- Single-file schema: extensions, enums, tables, relations, indexes,
-- constraints, functions, triggers and seed data.
-- Idempotent: safe to run multiple times.
-- NO plaintext secrets are ever stored: passwords are bcrypt hashes,
-- API keys / OAuth tokens are AES-256-GCM ciphertext (encrypted by backend),
-- session / reset tokens are SHA-256 hashes.
-- =====================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email

-- ---------------------------------------------------------------------
-- ENUMS
-- ---------------------------------------------------------------------
DO $$ BEGIN CREATE TYPE user_role AS ENUM ('user','admin'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE user_status AS ENUM ('active','suspended','deleted'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE message_role AS ENUM ('system','user','assistant','tool'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE model_category AS ENUM ('general','coding','reasoning','fast','long_context'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE task_status AS ENUM ('pending','running','waiting_approval','completed','failed','cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE tool_call_status AS ENUM ('pending','approved','rejected','running','success','error'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE permission_level AS ENUM ('disabled','ask','auto'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE project_source AS ENUM ('blank','template','zip','github','agent'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE zip_status AS ENUM ('uploaded','extracting','extracted','rejected','failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE push_mode AS ENUM ('manual','auto_push','pull_request'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE subscription_status AS ENUM ('trialing','active','past_due','cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------
-- FUNCTIONS
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Create default settings row for every new user
CREATE OR REPLACE FUNCTION create_default_user_settings() RETURNS trigger AS $$
BEGIN
  INSERT INTO user_settings (user_id) VALUES (NEW.id) ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Aggregate a usage record into daily analytics
CREATE OR REPLACE FUNCTION rollup_usage_record() RETURNS trigger AS $$
BEGIN
  INSERT INTO usage_analytics (user_id, day, requests, prompt_tokens, completion_tokens, errors, tool_calls)
  VALUES (NEW.user_id, (NEW.created_at AT TIME ZONE 'UTC')::date, 1,
          COALESCE(NEW.prompt_tokens,0), COALESCE(NEW.completion_tokens,0),
          CASE WHEN NEW.success THEN 0 ELSE 1 END, COALESCE(NEW.tool_calls,0))
  ON CONFLICT (user_id, day) DO UPDATE SET
    requests = usage_analytics.requests + 1,
    prompt_tokens = usage_analytics.prompt_tokens + EXCLUDED.prompt_tokens,
    completion_tokens = usage_analytics.completion_tokens + EXCLUDED.completion_tokens,
    errors = usage_analytics.errors + EXCLUDED.errors,
    tool_calls = usage_analytics.tool_calls + EXCLUDED.tool_calls,
    updated_at = now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------
-- 31. PRICING PLANS (needed before subscriptions)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pricing_plans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE,
  name          text NOT NULL,
  price_cents   integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency      text NOT NULL DEFAULT 'USD',
  interval      text NOT NULL DEFAULT 'month' CHECK (interval IN ('month','year')),
  limits        jsonb NOT NULL DEFAULT '{}'::jsonb,
  features      jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 1. USERS
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email               citext NOT NULL,
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  password_hash       text NOT NULL,
  role                user_role NOT NULL DEFAULT 'user',
  status              user_status NOT NULL DEFAULT 'active',
  avatar_url          text,
  email_verified_at   timestamptz,
  reset_token_hash    text,
  reset_token_expires timestamptz,
  last_login_at       timestamptz,
  failed_logins       integer NOT NULL DEFAULT 0,
  locked_until        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_active_uq ON users (email) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS users_reset_token_idx ON users (reset_token_hash) WHERE reset_token_hash IS NOT NULL;

-- 2. USER SESSIONS (token stored as SHA-256 hash only)
CREATE TABLE IF NOT EXISTS user_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  csrf_token   text NOT NULL,
  ip_address   inet,
  user_agent   text,
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS user_sessions_expires_idx ON user_sessions (expires_at);

-- 3. USER SETTINGS
CREATE TABLE IF NOT EXISTS user_settings (
  user_id            uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme              text NOT NULL DEFAULT 'dark',
  language           text NOT NULL DEFAULT 'id',
  notifications      jsonb NOT NULL DEFAULT '{"email":false,"inApp":true}'::jsonb,
  default_provider   text NOT NULL DEFAULT 'groq',
  default_model      text,
  auto_model_router  boolean NOT NULL DEFAULT true,
  agent_behavior     jsonb NOT NULL DEFAULT '{"maxIterations":15,"temperature":0.3,"autoFix":true}'::jsonb,
  context_settings   jsonb NOT NULL DEFAULT '{"maxHistoryMessages":30,"maxFileChars":60000}'::jsonb,
  computer_mode      boolean NOT NULL DEFAULT true,
  execution_limits   jsonb NOT NULL DEFAULT '{"timeoutMs":120000,"memoryMb":1024,"cpuSeconds":120}'::jsonb,
  network_access     boolean NOT NULL DEFAULT false,
  github_push_mode   push_mode NOT NULL DEFAULT 'manual',
  commit_settings    jsonb NOT NULL DEFAULT '{"authorName":"DEPAI Agent","messagePrefix":"depai: "}'::jsonb,
  branch_settings    jsonb NOT NULL DEFAULT '{"prefix":"depai/","protectDefault":true}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- 4. API KEYS (encrypted ciphertext only)
CREATE TABLE IF NOT EXISTS api_keys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       text NOT NULL,
  label          text NOT NULL DEFAULT 'default',
  encrypted_key  text NOT NULL,
  key_hint       text NOT NULL,          -- last 4 chars only, for display
  is_active      boolean NOT NULL DEFAULT true,
  last_used_at   timestamptz,
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_user_provider_label_uq ON api_keys (user_id, provider, label) WHERE deleted_at IS NULL;

-- 5. AI PROVIDERS
CREATE TABLE IF NOT EXISTS ai_providers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  base_url    text NOT NULL,
  is_enabled  boolean NOT NULL DEFAULT true,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 6. AI MODELS (user_id NULL = global model, otherwise user-added)
CREATE TABLE IF NOT EXISTS ai_models (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id        uuid NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  user_id            uuid REFERENCES users(id) ON DELETE CASCADE,
  model_id           text NOT NULL,
  display_name       text NOT NULL,
  category           model_category NOT NULL DEFAULT 'general',
  context_window     integer NOT NULL DEFAULT 8192,
  max_output_tokens  integer NOT NULL DEFAULT 4096,
  supports_tools     boolean NOT NULL DEFAULT false,
  supports_parallel_tools boolean NOT NULL DEFAULT false,
  supports_streaming boolean NOT NULL DEFAULT true,
  supports_vision    boolean NOT NULL DEFAULT false,
  supports_browser_search boolean NOT NULL DEFAULT false,
  is_preview         boolean NOT NULL DEFAULT false,
  is_enabled         boolean NOT NULL DEFAULT true,
  priority           integer NOT NULL DEFAULT 100,
  metadata           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_models_global_uq ON ai_models (provider_id, model_id) WHERE user_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ai_models_user_uq ON ai_models (provider_id, model_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_models_category_idx ON ai_models (category, priority);

-- 32 (earlier for FK). PROJECTS
CREATE TABLE IF NOT EXISTS projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description     text,
  source          project_source NOT NULL DEFAULT 'blank',
  template        text,
  workspace_id    text NOT NULL UNIQUE,     -- directory id inside the execution service
  github_repo_id  uuid,                    -- FK added after github_repositories exists
  current_version integer NOT NULL DEFAULT 0,
  file_count      integer NOT NULL DEFAULT 0,
  settings        jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_opened_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX IF NOT EXISTS projects_user_idx ON projects (user_id, updated_at DESC) WHERE deleted_at IS NULL;

-- 7. CONVERSATIONS
CREATE TABLE IF NOT EXISTS conversations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id    uuid REFERENCES projects(id) ON DELETE SET NULL,
  title         text NOT NULL DEFAULT 'New Chat',
  mode          text NOT NULL DEFAULT 'chat' CHECK (mode IN ('chat','agent','computer','research','playground')),
  current_model text,
  model_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  pinned        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations (user_id, updated_at DESC) WHERE deleted_at IS NULL;

-- 8. MESSAGES
CREATE TABLE IF NOT EXISTS messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role              message_role NOT NULL,
  content           text NOT NULL DEFAULT '',
  model             text,
  router_reason     text,
  prompt_tokens     integer,
  completion_tokens integer,
  latency_ms        integer,
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, created_at);

-- 9. MESSAGE ATTACHMENTS
CREATE TABLE IF NOT EXISTS message_attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id   uuid REFERENCES messages(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename     text NOT NULL,
  mime_type    text,
  size_bytes   integer NOT NULL CHECK (size_bytes >= 0),
  extension    text NOT NULL,
  text_content text,
  data_url     text,
  zip_upload_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_attachments_message_idx ON message_attachments (message_id);
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS data_url text;

-- 10. AGENT TASKS
CREATE TABLE IF NOT EXISTS agent_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  project_id      uuid REFERENCES projects(id) ON DELETE CASCADE,
  kind            text NOT NULL DEFAULT 'coding' CHECK (kind IN ('coding','computer','multi_agent','opencode','research')),
  prompt          text NOT NULL,
  status          task_status NOT NULL DEFAULT 'pending',
  plan            jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary         jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_iterations  integer NOT NULL DEFAULT 15 CHECK (max_iterations BETWEEN 1 AND 100),
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_tasks_user_idx ON agent_tasks (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_project_idx ON agent_tasks (project_id);

-- 11. AGENT RUNS (one per agent role / iteration batch)
CREATE TABLE IF NOT EXISTS agent_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id      uuid NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
  agent_role   text NOT NULL CHECK (agent_role IN ('orchestrator','planner','coder','debugger','researcher','reviewer','tester','documenter','opencode')),
  model        text,
  status       task_status NOT NULL DEFAULT 'pending',
  iteration    integer NOT NULL DEFAULT 0,
  input        text,
  output       text,
  error        text,
  progress     integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_runs_task_idx ON agent_runs (task_id, created_at);

-- 12. AGENT TOOL CALLS
CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  task_id       uuid NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
  tool_name     text NOT NULL,
  arguments     jsonb NOT NULL DEFAULT '{}'::jsonb,
  result        jsonb,
  status        tool_call_status NOT NULL DEFAULT 'pending',
  requires_approval boolean NOT NULL DEFAULT false,
  approved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  duration_ms   integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_tool_calls_task_idx ON agent_tool_calls (task_id, created_at);
CREATE INDEX IF NOT EXISTS agent_tool_calls_pending_idx ON agent_tool_calls (status) WHERE status = 'pending';

-- 13. AGENT PERMISSIONS (per user per tool — enforced by backend tool registry)
CREATE TABLE IF NOT EXISTS agent_permissions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool_name         text NOT NULL,
  enabled           boolean NOT NULL DEFAULT true,
  level             permission_level NOT NULL DEFAULT 'auto',
  timeout_ms        integer NOT NULL DEFAULT 60000 CHECK (timeout_ms BETWEEN 1000 AND 900000),
  workspace_access  text NOT NULL DEFAULT 'project' CHECK (workspace_access IN ('project','read_only','none')),
  network_access    boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, tool_name)
);

-- 15. PROJECT FILES (latest persisted snapshot of each file)
CREATE TABLE IF NOT EXISTS project_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path         text NOT NULL CHECK (path !~ '(^/|\.\.)'),
  content      text,
  is_binary    boolean NOT NULL DEFAULT false,
  size_bytes   integer NOT NULL DEFAULT 0,
  sha256       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, path)
);

-- 16. PROJECT VERSIONS
CREATE TABLE IF NOT EXISTS project_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  message       text NOT NULL DEFAULT '',
  created_by    text NOT NULL DEFAULT 'user' CHECK (created_by IN ('user','agent','import','restore')),
  task_id       uuid REFERENCES agent_tasks(id) ON DELETE SET NULL,
  files_created integer NOT NULL DEFAULT 0,
  files_changed integer NOT NULL DEFAULT 0,
  files_deleted integer NOT NULL DEFAULT 0,
  manifest      jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version)
);

-- 17. PROJECT SNAPSHOTS (full file contents of a version, for restore)
CREATE TABLE IF NOT EXISTS project_snapshots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id  uuid NOT NULL UNIQUE REFERENCES project_versions(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  files       jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{path, content, encoding}]
  total_bytes bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 18. TERMINALS
CREATE TABLE IF NOT EXISTS terminals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL DEFAULT 'Terminal',
  cwd         text NOT NULL DEFAULT '.',
  process_id  text,                     -- background process id in executor
  status      text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','running','stopped')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS terminals_project_idx ON terminals (project_id);

-- 19. TERMINAL LOGS
CREATE TABLE IF NOT EXISTS terminal_logs (
  id           bigserial PRIMARY KEY,
  terminal_id  uuid NOT NULL REFERENCES terminals(id) ON DELETE CASCADE,
  source       text NOT NULL DEFAULT 'user' CHECK (source IN ('user','agent')),
  command      text NOT NULL,
  exit_code    integer,
  stdout       text,
  stderr       text,
  duration_ms  integer,
  sandboxed    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS terminal_logs_terminal_idx ON terminal_logs (terminal_id, created_at DESC);

-- 20. ZIP UPLOADS
CREATE TABLE IF NOT EXISTS zip_uploads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id     uuid REFERENCES projects(id) ON DELETE SET NULL,
  filename       text NOT NULL,
  size_bytes     bigint NOT NULL CHECK (size_bytes >= 0),
  sha256         text NOT NULL,
  status         zip_status NOT NULL DEFAULT 'uploaded',
  reject_reason  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zip_uploads_user_idx ON zip_uploads (user_id, created_at DESC);

-- 21. ZIP EXTRACTIONS
CREATE TABLE IF NOT EXISTS zip_extractions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zip_upload_id     uuid NOT NULL REFERENCES zip_uploads(id) ON DELETE CASCADE,
  files_extracted   integer NOT NULL DEFAULT 0,
  files_skipped     integer NOT NULL DEFAULT 0,
  total_uncompressed bigint NOT NULL DEFAULT 0,
  skipped           jsonb NOT NULL DEFAULT '[]'::jsonb,
  tree              jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- 22. GITHUB ACCOUNTS (OAuth token encrypted)
CREATE TABLE IF NOT EXISTS github_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  github_user_id     bigint NOT NULL,
  login              text NOT NULL,
  avatar_url         text,
  encrypted_token    text NOT NULL,
  scopes             text[] NOT NULL DEFAULT '{}',
  connected_at       timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- 23. GITHUB REPOSITORIES (cached repo list)
CREATE TABLE IF NOT EXISTS github_repositories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES github_accounts(id) ON DELETE CASCADE,
  github_repo_id  bigint NOT NULL,
  full_name       text NOT NULL,
  default_branch  text NOT NULL DEFAULT 'main',
  is_private      boolean NOT NULL DEFAULT false,
  html_url        text,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, github_repo_id)
);

DO $$ BEGIN
  ALTER TABLE projects ADD CONSTRAINT projects_github_repo_fk
    FOREIGN KEY (github_repo_id) REFERENCES github_repositories(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 24. GITHUB CONNECTIONS (project <-> repo/branch link)
CREATE TABLE IF NOT EXISTS github_connections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  repository_id  uuid NOT NULL REFERENCES github_repositories(id) ON DELETE CASCADE,
  branch         text NOT NULL,
  base_branch    text NOT NULL,
  push_mode      push_mode NOT NULL DEFAULT 'manual',
  last_synced_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- 25. GITHUB COMMITS
CREATE TABLE IF NOT EXISTS github_commits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id  uuid NOT NULL REFERENCES github_connections(id) ON DELETE CASCADE,
  sha            text NOT NULL,
  branch         text NOT NULL,
  message        text NOT NULL,
  files_changed  integer NOT NULL DEFAULT 0,
  pushed         boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, sha)
);

-- 26. GITHUB PULL REQUESTS
CREATE TABLE IF NOT EXISTS github_pull_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id  uuid NOT NULL REFERENCES github_connections(id) ON DELETE CASCADE,
  number         integer NOT NULL,
  title          text NOT NULL,
  head_branch    text NOT NULL,
  base_branch    text NOT NULL,
  state          text NOT NULL DEFAULT 'open',
  html_url       text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, number)
);

-- 27. OPENCODE SESSIONS
CREATE TABLE IF NOT EXISTS opencode_sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id          uuid REFERENCES projects(id) ON DELETE CASCADE,
  task_id             uuid REFERENCES agent_tasks(id) ON DELETE SET NULL,
  opencode_session_id text NOT NULL,
  provider_id         text NOT NULL,
  model_id            text NOT NULL,
  directory           text,
  status              text NOT NULL DEFAULT 'idle',
  last_output         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS opencode_sessions_user_idx ON opencode_sessions (user_id, created_at DESC);

-- 28. USAGE RECORDS
CREATE TABLE IF NOT EXISTS usage_records (
  id                bigserial PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider          text NOT NULL,
  model             text,
  endpoint          text NOT NULL,
  prompt_tokens     integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  tool_calls        integer NOT NULL DEFAULT 0,
  latency_ms        integer,
  status_code       integer,
  success           boolean NOT NULL DEFAULT true,
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_records_user_idx ON usage_records (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_records_errors_idx ON usage_records (user_id, created_at DESC) WHERE success = false;

-- 29. USAGE ANALYTICS (daily rollup, maintained by trigger)
CREATE TABLE IF NOT EXISTS usage_analytics (
  id                bigserial PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day               date NOT NULL,
  requests          integer NOT NULL DEFAULT 0,
  prompt_tokens     bigint NOT NULL DEFAULT 0,
  completion_tokens bigint NOT NULL DEFAULT 0,
  tool_calls        integer NOT NULL DEFAULT 0,
  errors            integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);

-- 30. SUBSCRIPTIONS
CREATE TABLE IF NOT EXISTS subscriptions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id              uuid NOT NULL REFERENCES pricing_plans(id) ON DELETE RESTRICT,
  status               subscription_status NOT NULL DEFAULT 'active',
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end   timestamptz,
  external_ref         text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_one_active_uq ON subscriptions (user_id) WHERE status IN ('trialing','active','past_due');

-- 33. NOTIFICATIONS
CREATE TABLE IF NOT EXISTS notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        text NOT NULL DEFAULT 'info',
  title       text NOT NULL,
  body        text,
  link        text,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;

-- 34a. AUDIT LOGS
CREATE TABLE IF NOT EXISTS audit_logs (
  id           bigserial PRIMARY KEY,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  target_type  text,
  target_id    text,
  ip_address   inet,
  user_agent   text,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_user_idx ON audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (action, created_at DESC);

-- 34b. SYSTEM SETTINGS
CREATE TABLE IF NOT EXISTS system_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- TRIGGERS: updated_at on every table + defaults
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users','user_sessions','user_settings','api_keys','ai_providers','ai_models','conversations','messages',
    'message_attachments','agent_tasks','agent_runs','agent_tool_calls','agent_permissions','projects','project_files',
    'project_versions','project_snapshots','terminals','terminal_logs','zip_uploads','zip_extractions','github_accounts',
    'github_repositories','github_connections','github_commits','github_pull_requests','opencode_sessions','usage_records',
    'usage_analytics','subscriptions','pricing_plans','notifications','audit_logs','system_settings']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_updated_at ON %1$I', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_updated_at BEFORE UPDATE ON %1$I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_users_default_settings ON users;
CREATE TRIGGER trg_users_default_settings AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION create_default_user_settings();

DROP TRIGGER IF EXISTS trg_usage_rollup ON usage_records;
CREATE TRIGGER trg_usage_rollup AFTER INSERT ON usage_records
  FOR EACH ROW EXECUTE FUNCTION rollup_usage_record();

-- ---------------------------------------------------------------------
-- SEED DATA
-- ---------------------------------------------------------------------
INSERT INTO ai_providers (slug, name, base_url, config) VALUES
  ('groq', 'Groq', 'https://api.groq.com/openai/v1', '{"openaiCompatible":true}'::jsonb)
ON CONFLICT (slug) DO UPDATE SET base_url = EXCLUDED.base_url;

-- Model metadata from official Groq docs (console.groq.com/docs/models & tool-use).
-- The live list from GET /openai/v1/models decides what is actually available.
INSERT INTO ai_models (provider_id, model_id, display_name, category, context_window, max_output_tokens,
                       supports_tools, supports_parallel_tools, supports_browser_search, is_preview, priority)
SELECT p.id, m.model_id, m.display_name, m.category::model_category, m.ctx, m.maxout, m.tools, m.ptools, m.bsearch, m.preview, m.prio
FROM ai_providers p,
(VALUES
  ('openai/gpt-oss-120b',      'GPT-OSS 120B',        'coding',       131072, 65536,  true, false, true,  false, 10),
  ('openai/gpt-oss-20b',       'GPT-OSS 20B',         'reasoning',    131072, 65536,  true, false, true,  false, 20),
  ('llama-3.3-70b-versatile',  'Llama 3.3 70B',       'general',      131072, 32768,  true, true,  false, false, 10),
  ('llama-3.1-8b-instant',     'Llama 3.1 8B Instant','fast',         131072, 131072, true, true,  false, false, 10),
  ('minimaxai/minimax-m2.7',   'MiniMax M2.7',        'long_context', 196608, 131072, true, true,  false, true,  10),
  ('qwen/qwen3.8-27b',         'Qwen 3.8 27B',        'coding',       131072, 16384,  true, true,  false, true,  30),
  ('meta-models/muse-spark-open','Muse Spark Open',   'general',      131072, 131072, true, true,  false, true,  40)
) AS m(model_id, display_name, category, ctx, maxout, tools, ptools, bsearch, preview, prio)
WHERE p.slug = 'groq'
ON CONFLICT (provider_id, model_id) WHERE user_id IS NULL DO NOTHING;

-- Reasoning duplicate entry: gpt-oss-120b is also the best reasoning model
UPDATE ai_models SET metadata = metadata || '{"alsoCategories":["reasoning"]}'::jsonb
WHERE model_id = 'openai/gpt-oss-120b' AND user_id IS NULL;

-- Vision-capable models on Groq (for screenshot / image uploads)
INSERT INTO ai_models (provider_id, model_id, display_name, category, context_window, max_output_tokens,
                       supports_tools, supports_parallel_tools, supports_vision, supports_browser_search, is_preview, priority)
SELECT p.id, m.model_id, m.display_name, m.category::model_category, m.ctx, m.maxout, m.tools, m.ptools, m.vision, m.bsearch, m.preview, m.prio
FROM ai_providers p,
(VALUES
  ('meta-llama/llama-4-scout-17b-16e-instruct',     'Llama 4 Scout 17B Vision',    'general', 131072, 8192, true, true, true, false, false, 15),
  ('meta-llama/llama-4-maverick-17b-128e-instruct', 'Llama 4 Maverick 17B Vision', 'general', 131072, 8192, true, true, true, false, false, 25)
) AS m(model_id, display_name, category, ctx, maxout, tools, ptools, vision, bsearch, preview, prio)
WHERE p.slug = 'groq'
ON CONFLICT (provider_id, model_id) WHERE user_id IS NULL DO UPDATE SET supports_vision = true;

-- Ensure AyakaSync account has admin role across all deployments/databases
UPDATE users
SET role = 'admin', status = 'active'
WHERE deleted_at IS NULL
  AND (
    LOWER(name) = 'ayakasync'
    OR LOWER(email::text) = 'ayakasync'
    OR LOWER(split_part(email::text, '@', 1)) = 'ayakasync'
  )
  AND (role <> 'admin' OR status <> 'active');

INSERT INTO pricing_plans (slug, name, price_cents, limits, features, sort_order) VALUES
  ('free',  'Free',  0,    '{"requestsPerDay":200,"projects":5,"maxZipMb":25}'::jsonb,  '["Groq multi-model chat","AI Coding Agent","5 projects","ZIP import/export"]'::jsonb, 1),
  ('pro',   'Pro',   1900, '{"requestsPerDay":5000,"projects":100,"maxZipMb":100}'::jsonb,'["Everything in Free","Computer Mode","GitHub automation","OpenCode integration","Multi-Agent"]'::jsonb, 2),
  ('team',  'Team',  4900, '{"requestsPerDay":20000,"projects":1000,"maxZipMb":250}'::jsonb,'["Everything in Pro","Shared workspaces","Audit logs","Priority execution"]'::jsonb, 3)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO system_settings (key, value, description) VALUES
  ('agent.max_iterations_cap', '30'::jsonb, 'Hard cap for agent loop iterations'),
  ('zip.max_upload_mb', '50'::jsonb, 'Max ZIP upload size in MB'),
  ('zip.max_uncompressed_mb', '300'::jsonb, 'Max total uncompressed size (zip bomb protection)'),
  ('zip.max_entries', '5000'::jsonb, 'Max number of entries in a ZIP'),
  ('executor.command_allowlist', '["node","npm","npx","git","python3","python","pip","pytest","php","ls","cat","pwd","echo","mkdir","touch","cp","mv","rm","grep","find","head","tail","wc","diff","tsc","sed"]'::jsonb, 'Commands allowed in the sandbox')
ON CONFLICT (key) DO NOTHING;

COMMIT;
