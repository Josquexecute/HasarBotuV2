export function up(pgm) {
  pgm.sql(`
    CREATE TABLE diagnostic_clients (
      organization_id uuid NOT NULL REFERENCES organizations(id),
      id uuid NOT NULL,
      user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      snapshot jsonb NOT NULL,
      proof_hash text NOT NULL,
      update_history jsonb NOT NULL DEFAULT '[]',
      first_seen timestamptz NOT NULL DEFAULT now(),
      last_seen timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organization_id,id)
    );
    CREATE INDEX diagnostic_clients_recent ON diagnostic_clients (organization_id,last_seen DESC);
    CREATE TABLE diagnostic_reports (
      organization_id uuid NOT NULL REFERENCES organizations(id),
      id uuid NOT NULL,
      user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      client_id uuid NOT NULL,
      fingerprint text NOT NULL,
      category text NOT NULL,
      severity text NOT NULL,
      description text NOT NULL,
      technical jsonb NOT NULL,
      state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','reviewing','fixed','verified','closed')),
      fix_commit text,
      fix_version text,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organization_id,id)
    );
    CREATE INDEX diagnostic_reports_expiry ON diagnostic_reports (created_at);
    CREATE INDEX diagnostic_reports_recent ON diagnostic_reports (organization_id,created_at DESC);
    CREATE INDEX diagnostic_reports_owner ON diagnostic_reports (organization_id,user_id,created_at DESC);
    CREATE INDEX diagnostic_reports_fingerprint ON diagnostic_reports (organization_id,fingerprint,created_at DESC);
    CREATE INDEX diagnostic_reports_client ON diagnostic_reports (organization_id,client_id);
    CREATE TABLE diagnostic_images (
      organization_id uuid NOT NULL REFERENCES organizations(id),
      digest text NOT NULL,
      png bytea NOT NULL CHECK (octet_length(png) <= 180000),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
      PRIMARY KEY (organization_id,digest)
    );
    CREATE INDEX diagnostic_images_expiry ON diagnostic_images (expires_at);
    CREATE TABLE diagnostic_image_links (
      organization_id uuid NOT NULL,
      report_id uuid NOT NULL,
      digest text NOT NULL,
      PRIMARY KEY (organization_id,report_id),
      FOREIGN KEY (organization_id,report_id) REFERENCES diagnostic_reports(organization_id,id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id,digest) REFERENCES diagnostic_images(organization_id,digest) ON DELETE CASCADE
    );
  `)
}

export function down(pgm) {
  pgm.dropTable('diagnostic_image_links')
  pgm.dropTable('diagnostic_images')
  pgm.dropTable('diagnostic_reports')
  pgm.dropTable('diagnostic_clients')
}
