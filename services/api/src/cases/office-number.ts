import type pg from 'pg'
import { localDateSchema, type LocalDateDto } from '@hasarbotu/contracts'
import { formatOfficeCaseNumber, INSURER_NUMBERING_YEAR } from '@hasarbotu/domain'

export async function officeDate(client: pg.PoolClient): Promise<LocalDateDto> {
  const result = await client.query<{ today: string }>(
    "SELECT to_char(transaction_timestamp() AT TIME ZONE 'Europe/Istanbul','YYYY-MM-DD') AS today",
  )
  return localDateSchema.parse(result.rows[0]!.today)
}

// Always run on the transaction that saves the case. An issued number stays reserved after a correction or removal.
export async function reserveOfficeNumber(client: pg.PoolClient, organizationId: string, year: number, insurerId: string | null) {
  const result = year >= INSURER_NUMBERING_YEAR && insurerId !== null
    ? await client.query<{ last_sequence: number }>(
      `INSERT INTO insurer_office_counters (organization_id, office_year, insurer_id, last_sequence)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (organization_id, office_year, insurer_id)
       DO UPDATE SET last_sequence = insurer_office_counters.last_sequence + 1
       RETURNING last_sequence`, [organizationId, year, insurerId])
    : await client.query<{ last_sequence: number }>(
      `INSERT INTO office_counters (organization_id, office_year, last_sequence)
       VALUES ($1, $2, 1)
       ON CONFLICT (organization_id, office_year)
       DO UPDATE SET last_sequence = office_counters.last_sequence + 1
       RETURNING last_sequence`, [organizationId, year])
  const sequence = result.rows[0]!.last_sequence
  return { sequence, officeNumber: formatOfficeCaseNumber({ year, sequence }) }
}
