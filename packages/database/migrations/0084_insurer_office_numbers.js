export function up(pgm) {
  pgm.sql(`
    ALTER TABLE cases
      DROP CONSTRAINT cases_office_seq_unique,
      DROP CONSTRAINT cases_office_number_unique,
      ADD CONSTRAINT cases_scoped_number_format CHECK (
        office_year < 2027 OR office_number = office_year::text || '/' || office_sequence::text
      );

    -- Before 2027 every insurer shares one series. Unassigned cases retain their own series thereafter.
    CREATE UNIQUE INDEX cases_office_seq_unique ON cases
      (organization_id, office_year, office_sequence, (CASE WHEN office_year >= 2027 THEN insurer_id END))
      NULLS NOT DISTINCT;
    CREATE UNIQUE INDEX cases_office_number_unique ON cases
      (organization_id, office_number, (CASE WHEN office_year >= 2027 THEN insurer_id END))
      NULLS NOT DISTINCT;
    CREATE INDEX cases_insurer_year ON cases (organization_id, insurer_id, office_year) WHERE NOT is_archived;

    CREATE TABLE insurer_office_counters (
      organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
      insurer_id uuid NOT NULL REFERENCES insurers(id) ON DELETE RESTRICT,
      office_year integer NOT NULL CHECK (office_year BETWEEN 2027 AND 9999),
      last_sequence integer NOT NULL CHECK (last_sequence > 0),
      PRIMARY KEY (organization_id, insurer_id, office_year)
    );
    INSERT INTO insurer_office_counters (organization_id, insurer_id, office_year, last_sequence)
      SELECT organization_id, insurer_id, office_year, max(office_sequence)
      FROM cases WHERE office_year >= 2027 AND insurer_id IS NOT NULL
      GROUP BY organization_id, insurer_id, office_year;
    INSERT INTO office_counters (organization_id, office_year, last_sequence)
      SELECT organization_id, office_year, max(office_sequence)
      FROM cases WHERE office_year >= 2027 AND insurer_id IS NULL
      GROUP BY organization_id, office_year
      ON CONFLICT (organization_id, office_year) DO UPDATE
        SET last_sequence = greatest(office_counters.last_sequence, EXCLUDED.last_sequence);
  `)
}

export function down(pgm) {
  pgm.sql(`
    LOCK TABLE cases, insurer_office_counters IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM insurer_office_counters) THEN
        RAISE EXCEPTION 'Insurer numbers have been issued. Reconcile their history before downgrading.';
      END IF;
    END $$;
    DROP TABLE insurer_office_counters;
    DROP INDEX cases_insurer_year, cases_office_seq_unique, cases_office_number_unique;
    ALTER TABLE cases DROP CONSTRAINT cases_scoped_number_format,
      ADD CONSTRAINT cases_office_seq_unique UNIQUE (organization_id, office_year, office_sequence),
      ADD CONSTRAINT cases_office_number_unique UNIQUE (organization_id, office_number);
  `)
}
