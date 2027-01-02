import type { DatabaseSync } from 'node:sqlite';
import { integer, transaction } from './sqlite.ts';

const migrations = [
  `CREATE TABLE conversations (
    conversation_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    muse_account_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('telegram', 'agent')),
    owner_id TEXT NOT NULL,
    bot_id TEXT,
    chat_id TEXT,
    location TEXT NOT NULL CHECK (location IN ('main', 'topic', 'agent-side')),
    topic_id TEXT,
    thread_id TEXT,
    title TEXT NOT NULL,
    CHECK (
      (owner_kind = 'telegram' AND bot_id IS NOT NULL AND chat_id IS NOT NULL AND chat_id = owner_id
        AND ((location = 'main' AND topic_id IS NULL AND thread_id IS NULL)
          OR (location = 'topic' AND topic_id IS NOT NULL)))
      OR (owner_kind = 'agent' AND location = 'agent-side' AND bot_id IS NULL AND chat_id IS NULL AND topic_id IS NULL)
    ),
    UNIQUE (muse_account_id, thread_id),
    UNIQUE (bot_id, chat_id, topic_id)
  ) STRICT;
  CREATE UNIQUE INDEX telegram_main_route ON conversations (bot_id, chat_id) WHERE location = 'main';
  CREATE UNIQUE INDEX muse_main_route ON conversations (muse_account_id) WHERE location = 'main';`,
  `CREATE TABLE tasks (
    queue_position INTEGER PRIMARY KEY,
    task_id TEXT NOT NULL UNIQUE,
    conversation_id TEXT NOT NULL REFERENCES conversations,
    requester_kind TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    instruction TEXT NOT NULL,
    input_count INTEGER NOT NULL CHECK (input_count >= 0),
    mode TEXT NOT NULL CHECK (mode IN ('auto', 'manual', 'continue')),
    session_id TEXT,
    notification_target TEXT,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting-input', 'completed', 'failed', 'cancelled')),
    checkpoint TEXT,
    problem_code TEXT,
    CHECK ((requester_kind = 'agent' AND session_id IS NOT NULL AND notification_target IS NOT NULL)
      OR (requester_kind = 'telegram' AND session_id IS NULL AND notification_target IS NULL)),
    UNIQUE (requester_kind, requester_id, request_id),
    UNIQUE (task_id, conversation_id)
  ) STRICT;
  CREATE INDEX task_queue ON tasks (conversation_id, queue_position);`,
  `CREATE TABLE action_claims (
    action_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('create', 'prompt', 'choice', 'delivery')),
    logical_key TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks (task_id),
    holder_id TEXT NOT NULL,
    claim_token TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt > 0),
    status TEXT NOT NULL CHECK (status IN ('claimed', 'uncertain', 'confirmed', 'failed')),
    evidence TEXT,
    muse_message_id TEXT,
    question_version INTEGER,
    option_id TEXT,
    answer_text TEXT,
    delivery_id TEXT UNIQUE,
    FOREIGN KEY (task_id, delivery_id) REFERENCES deliveries (task_id, delivery_id),
    FOREIGN KEY (task_id, muse_message_id, question_version) REFERENCES message_versions,
    CHECK ((kind = 'choice' AND muse_message_id IS NOT NULL AND question_version IS NOT NULL
        AND ((option_id IS NOT NULL) <> (answer_text IS NOT NULL)))
      OR (kind <> 'choice' AND muse_message_id IS NULL AND question_version IS NULL AND option_id IS NULL AND answer_text IS NULL)),
    CHECK ((kind = 'delivery') = (delivery_id IS NOT NULL)),
    UNIQUE (kind, logical_key)
  ) STRICT;`,
  `CREATE TABLE messages (
    task_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    muse_message_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('requester', 'muse')),
    position INTEGER NOT NULL CHECK (position >= 0),
    FOREIGN KEY (task_id, conversation_id) REFERENCES tasks (task_id, conversation_id),
    PRIMARY KEY (task_id, muse_message_id),
    UNIQUE (conversation_id, muse_message_id),
    UNIQUE (task_id, position)
  ) STRICT;
  CREATE TABLE message_versions (
    task_id TEXT NOT NULL,
    muse_message_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    content TEXT NOT NULL,
    FOREIGN KEY (task_id, muse_message_id) REFERENCES messages,
    PRIMARY KEY (task_id, muse_message_id, version)
  ) STRICT;
  CREATE TABLE questions (
    task_id TEXT NOT NULL,
    muse_message_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    options TEXT NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
    consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
    FOREIGN KEY (task_id, muse_message_id, version) REFERENCES message_versions,
    PRIMARY KEY (task_id, muse_message_id)
  ) STRICT;
  CREATE UNIQUE INDEX active_question ON questions (task_id) WHERE consumed = 0;`,
  `CREATE TABLE files (
    file_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks (task_id),
    muse_message_id TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('input', 'output')),
    position INTEGER NOT NULL CHECK (position >= 0),
    display_name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'partial', 'failed', 'stored')),
    storage_key TEXT UNIQUE,
    media_type TEXT,
    size_bytes INTEGER CHECK (size_bytes >= 0),
    FOREIGN KEY (task_id, muse_message_id) REFERENCES messages,
    UNIQUE (task_id, file_id),
    UNIQUE (task_id, direction, position),
    CHECK ((state = 'stored' AND storage_key IS NOT NULL AND media_type IS NOT NULL AND size_bytes IS NOT NULL)
      OR (state <> 'stored' AND storage_key IS NULL AND media_type IS NULL AND size_bytes IS NULL))
  ) STRICT;
  CREATE TABLE deliveries (
    delivery_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks (task_id),
    file_id TEXT,
    muse_message_id TEXT,
    notification_event TEXT,
    version INTEGER NOT NULL CHECK (version > 0),
    part INTEGER NOT NULL CHECK (part >= 0),
    FOREIGN KEY (task_id, muse_message_id, version) REFERENCES message_versions,
    FOREIGN KEY (task_id, file_id) REFERENCES files (task_id, file_id),
    UNIQUE (task_id, delivery_id),
    CHECK ((notification_event IS NULL AND ((file_id IS NOT NULL) <> (muse_message_id IS NOT NULL)))
      OR (notification_event IS NOT NULL AND file_id IS NULL AND part = 0
        AND ((notification_event IN ('ready', 'failed') AND muse_message_id IS NULL AND version = 1)
          OR (notification_event = 'question' AND muse_message_id IS NOT NULL)))),
    CHECK (file_id IS NULL OR version = 1)
  ) STRICT;
  CREATE UNIQUE INDEX file_delivery ON deliveries (file_id, version, part) WHERE file_id IS NOT NULL;
  CREATE UNIQUE INDEX message_delivery ON deliveries (task_id, muse_message_id, version, part)
    WHERE muse_message_id IS NOT NULL AND notification_event IS NULL;
  CREATE UNIQUE INDEX task_notification ON deliveries (task_id, notification_event)
    WHERE notification_event IS NOT NULL AND muse_message_id IS NULL;
  CREATE UNIQUE INDEX question_notification ON deliveries (task_id, muse_message_id, version)
    WHERE notification_event = 'question';`,
  `ALTER TABLE tasks ADD COLUMN checkpoint_revision INTEGER NOT NULL DEFAULT 0 CHECK (checkpoint_revision >= 0);`,
  `CREATE TABLE telegram_updates (
    bot_id TEXT NOT NULL,
    update_id INTEGER NOT NULL CHECK (update_id > 0),
    conversation_id TEXT NOT NULL REFERENCES conversations,
    message_id INTEGER NOT NULL CHECK (message_id > 0),
    task_id TEXT UNIQUE,
    FOREIGN KEY (task_id, conversation_id) REFERENCES tasks (task_id, conversation_id),
    PRIMARY KEY (bot_id, update_id),
    UNIQUE (conversation_id, message_id)
  ) STRICT;`,
  `ALTER TABLE deliveries ADD COLUMN telegram_text_part TEXT CHECK (telegram_text_part IS NULL OR json_valid(telegram_text_part));`,
  `ALTER TABLE messages ADD COLUMN conversation_only INTEGER NOT NULL DEFAULT 0
    CHECK (conversation_only IN (0, 1) AND (conversation_only = 0 OR role = 'muse'));`,
  `CREATE TABLE general_slot_releases (
    task_id TEXT PRIMARY KEY REFERENCES tasks (task_id),
    checkpoint_revision INTEGER NOT NULL,
    message_versions INTEGER NOT NULL,
    deliveries INTEGER NOT NULL
  ) STRICT;`,
  `CREATE TABLE general_operator_probes (
    task_id TEXT PRIMARY KEY REFERENCES tasks (task_id)
  ) STRICT;`,
  `CREATE TABLE general_hold_notices (
    task_id TEXT PRIMARY KEY REFERENCES tasks (task_id),
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'delivery')),
    claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1))
  ) STRICT;`,
  `CREATE TABLE general_external_successors (
    task_id TEXT PRIMARY KEY REFERENCES tasks (task_id),
    target_id TEXT NOT NULL,
    source_conversation_id TEXT NOT NULL,
    source_task_id TEXT NOT NULL UNIQUE,
    source_prompt_action TEXT NOT NULL,
    source_delivery_action TEXT NOT NULL,
    source_update_id INTEGER,
    source_message_id INTEGER,
    proof TEXT NOT NULL CHECK (json_valid(proof)),
    CHECK ((source_update_id IS NULL AND source_message_id IS NULL) OR
      (source_update_id IS NOT NULL AND source_message_id IS NOT NULL AND source_update_id > 0 AND source_message_id > 0))
  ) STRICT;`,
  `CREATE TABLE general_late_replies (
    successor_id TEXT NOT NULL REFERENCES tasks (task_id),
    owner_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    turn_id TEXT NOT NULL,
    reply_to_message_id INTEGER,
    pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
    PRIMARY KEY (successor_id, message_id),
    FOREIGN KEY (owner_id, message_id, version) REFERENCES message_versions (task_id, muse_message_id, version)
  ) STRICT;
  CREATE UNIQUE INDEX general_late_pending ON general_late_replies (successor_id) WHERE pending = 1;`,
  `ALTER TABLE general_late_replies ADD COLUMN request_origin_id TEXT;`,
  `CREATE TABLE telegram_edits (
    bot_id TEXT NOT NULL,
    update_id INTEGER NOT NULL CHECK (update_id > 0),
    PRIMARY KEY (bot_id, update_id)
  ) STRICT;`,
  `ALTER TABLE telegram_updates ADD COLUMN notice_state TEXT
    CHECK (notice_state IN ('pending', 'in-flight', 'confirmed', 'rejected'));
  ALTER TABLE telegram_updates ADD COLUMN notice_attempt INTEGER NOT NULL DEFAULT 0 CHECK (notice_attempt >= 0);
  ALTER TABLE telegram_updates ADD COLUMN notice_retry_at_ms INTEGER CHECK (notice_retry_at_ms > 0);`,
];

export function migrate(database: DatabaseSync): void {
  transaction(database, () => {
    const row = database.prepare('PRAGMA user_version').get();
    if (!row) throw new Error('Missing database schema version');
    const version = integer(row, 'user_version');
    if (version < 0 || version > migrations.length) throw new Error('Unsupported database schema version');
    for (const [index, sql] of migrations.entries()) {
      if (index < version) continue;
      database.exec(sql);
      database.exec(`PRAGMA user_version = ${index + 1}`);
    }
  });
}
