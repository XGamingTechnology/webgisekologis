-- Riwayat perubahan catatan lapangan (audit trail admin / QA).
CREATE TABLE IF NOT EXISTS field.observation_revision (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    observation_id uuid NOT NULL,
    edited_at timestamptz NOT NULL DEFAULT now(),
    editor text,
    reason text,
    source text NOT NULL DEFAULT 'admin',   -- admin | admin_entry | field_resync_ignored
    before jsonb,
    after jsonb
);

CREATE INDEX IF NOT EXISTS idx_observation_revision_obs
ON field.observation_revision(observation_id, edited_at DESC);
