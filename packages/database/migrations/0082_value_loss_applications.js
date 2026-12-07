export function up(pgm) {
  pgm.sql(`
    CREATE TABLE value_loss_applications (
      organization_id uuid NOT NULL REFERENCES organizations(id),
      id uuid NOT NULL,
      created_by_user_id uuid NOT NULL REFERENCES users(id),
      request_key uuid NOT NULL,
      request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
      external_reference text,
      status text NOT NULL DEFAULT 'registered'
        CHECK (status IN ('registered','review','processing','resolved','archived')),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id,id),
      UNIQUE (organization_id,created_by_user_id,request_key)
    );
    CREATE INDEX value_loss_applications_list_idx
      ON value_loss_applications (organization_id,created_at DESC,id DESC);
    CREATE TABLE value_loss_archive_roots (
      organization_id uuid NOT NULL,
      root_key text NOT NULL,
      PRIMARY KEY (organization_id,root_key),
      FOREIGN KEY (organization_id,root_key) REFERENCES storage_roots(organization_id,root_key)
    );
    CREATE TABLE value_loss_archive_entries (
      organization_id uuid NOT NULL,
      id uuid NOT NULL,
      root_key text NOT NULL,
      relative_path text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('folder','document')),
      PRIMARY KEY (organization_id,id),
      UNIQUE (organization_id,root_key,relative_path,kind),
      FOREIGN KEY (organization_id,root_key) REFERENCES value_loss_archive_roots(organization_id,root_key)
    );
    CREATE TABLE value_loss_application_sources (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      confirmed_by_user_id uuid NOT NULL REFERENCES users(id),
      confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      source_modified_at timestamptz,
      source_size bigint CHECK (source_size >= 0),
      PRIMARY KEY (organization_id,application_id,entry_id),
      FOREIGN KEY (organization_id,application_id) REFERENCES value_loss_applications(organization_id,id),
      FOREIGN KEY (organization_id,entry_id) REFERENCES value_loss_archive_entries(organization_id,id)
    );
    CREATE TABLE value_loss_application_source_observations (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      id uuid NOT NULL,
      source_modified_at timestamptz,
      source_size bigint CHECK (source_size >= 0),
      observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      confirmed_by_user_id uuid NOT NULL REFERENCES users(id),
      PRIMARY KEY (organization_id,application_id,entry_id,id),
      FOREIGN KEY (organization_id,application_id,entry_id)
        REFERENCES value_loss_application_sources(organization_id,application_id,entry_id)
    );
    CREATE TABLE value_loss_application_cases (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      case_id uuid NOT NULL,
      PRIMARY KEY (organization_id,application_id,case_id),
      FOREIGN KEY (organization_id,application_id) REFERENCES value_loss_applications(organization_id,id),
      FOREIGN KEY (organization_id,case_id) REFERENCES cases(organization_id,id)
    );
    CREATE TABLE value_loss_application_vehicle_verifications (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      report_sha256 text NOT NULL CHECK (report_sha256 ~ '^[0-9a-f]{64}$'),
      vehicle_index integer NOT NULL CHECK (vehicle_index >= 0),
      evidence jsonb NOT NULL,
      confirmed_by_user_id uuid NOT NULL REFERENCES users(id),
      confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id,application_id,entry_id,report_sha256,vehicle_index),
      FOREIGN KEY (organization_id,application_id,entry_id)
        REFERENCES value_loss_application_sources(organization_id,application_id,entry_id)
    );
    CREATE TABLE value_loss_application_outputs (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      workspace_id uuid NOT NULL UNIQUE,
      relative_path text NOT NULL,
      verified_at timestamptz,
      PRIMARY KEY (organization_id,application_id),
      UNIQUE (organization_id,relative_path),
      FOREIGN KEY (organization_id,application_id) REFERENCES value_loss_applications(organization_id,id)
    );
    CREATE TABLE value_loss_application_powertrain_resolutions (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      report_sha256 text NOT NULL,
      vehicle_index integer NOT NULL,
      record_name text NOT NULL,
      source_entry_id uuid NOT NULL,
      evidence jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id,application_id,record_name),
      FOREIGN KEY (organization_id,application_id,entry_id,report_sha256,vehicle_index)
        REFERENCES value_loss_application_vehicle_verifications(organization_id,application_id,entry_id,report_sha256,vehicle_index),
      FOREIGN KEY (organization_id,application_id,source_entry_id)
        REFERENCES value_loss_application_sources(organization_id,application_id,entry_id)
    );
    CREATE TABLE value_loss_application_packages (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      details jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id,application_id,sha256),
      FOREIGN KEY (organization_id,application_id) REFERENCES value_loss_application_outputs(organization_id,application_id)
    );
    CREATE TABLE value_loss_application_damage_reviews (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      report_sha256 text NOT NULL,
      vehicle_index integer NOT NULL,
      record_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id,application_id,record_name),
      FOREIGN KEY (organization_id,application_id,entry_id,report_sha256,vehicle_index)
        REFERENCES value_loss_application_vehicle_verifications(organization_id,application_id,entry_id,report_sha256,vehicle_index)
    );
    CREATE TABLE value_loss_application_calculations (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      id uuid NOT NULL,
      input jsonb NOT NULL,
      result jsonb NOT NULL,
      digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      created_by_user_id uuid NOT NULL REFERENCES users(id),
      PRIMARY KEY (organization_id,application_id,id),
      FOREIGN KEY (organization_id,application_id) REFERENCES value_loss_applications(organization_id,id)
    );
    CREATE INDEX value_loss_application_calculations_latest_idx
      ON value_loss_application_calculations (organization_id,application_id,created_at DESC,id DESC);
  `)
}

export function down() {
  throw new Error('Retain independent applications when rolling back API binaries.')
}
