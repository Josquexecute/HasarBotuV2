export function up(pgm) {
  pgm.sql(`
    CREATE TABLE value_loss_application_document_types (
      organization_id uuid NOT NULL,
      application_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      observation_id uuid NOT NULL,
      document_type text NOT NULL CHECK (document_type IN (
        'expert-report','application-letter','registration','power-of-attorney','accident-report',
        'damage-photo','repair-invoice','tsb','market-comparable','value-loss-report','other'
      )),
      PRIMARY KEY (organization_id,application_id,entry_id,observation_id),
      FOREIGN KEY (organization_id,application_id,entry_id,observation_id)
        REFERENCES value_loss_application_source_observations(organization_id,application_id,entry_id,id)
    );
  `)
}

export function down(pgm) {
  pgm.sql('DROP TABLE value_loss_application_document_types')
}
