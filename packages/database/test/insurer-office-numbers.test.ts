import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { assertTestDatabaseUrl, closeDatabasePool, createDatabasePool, runMigrations, uuidv7 } from '../src/index.js'

const url = process.env.TEST_DATABASE_URL
describe.skipIf(!url)('0084 insurer office numbers (PostgreSQL)', () => {
  let pool: pg.Pool
  const org = uuidv7(), a = uuidv7(), b = uuidv7()
  const migrate = (direction: 'up' | 'down') => runMigrations({ databaseUrl: url!, direction, count: 1, quiet: true })
  const insert = (year: number, sequence: number, insurer: string | null, number = `${year}/${sequence}`) =>
    pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,insurer_id,case_type,workflow_stage,plate,plate_normalized)
      VALUES($1,$2,$3,$4,$5,$6,'traffic','new_notification','34 ABC 123','34ABC123')`, [uuidv7(), org, year, sequence, number, insurer])

  beforeAll(async () => {
    const config = assertTestDatabaseUrl(url!)
    pool = createDatabasePool({ config })
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await runMigrations({ databaseUrl: config.url, count: 83, quiet: true })
    await pool.query("INSERT INTO organizations(id,code,name) VALUES($1,'number-test','Synthetic')", [org])
    await pool.query("INSERT INTO insurers(id,organization_id,name) VALUES($1,$3,'A'),($2,$3,'B')", [a, b, org])
  }, 60_000)
  afterAll(async () => { if (pool) await closeDatabasePool(pool) })

  it('keeps old numbers unique, seeds existing sequences and blocks destructive downgrades', async () => {
    await insert(2026, 19, a)
    await expect(migrate('up')).resolves.toEqual([{ name: '0084_insurer_office_numbers' }])
    await expect(insert(2026, 19, b)).rejects.toMatchObject({ code: '23505' })
    await migrate('down')
    await insert(2027, 7, a)
    await insert(2027, 9, null)
    await expect(insert(2027, 7, b)).rejects.toMatchObject({ code: '23505' })
    await migrate('up')
    expect((await pool.query('SELECT office_year,insurer_id,last_sequence FROM insurer_office_counters')).rows)
      .toEqual([{ office_year: 2027, insurer_id: a, last_sequence: 7 }])
    expect((await pool.query('SELECT office_year,last_sequence FROM office_counters')).rows).toEqual([{ office_year: 2027, last_sequence: 9 }])
    await insert(2027, 7, b)
    await insert(2027, 7, null)
    await expect(insert(2027, 7, null)).rejects.toMatchObject({ code: '23505' })
    await expect(insert(2027, 7, a)).rejects.toMatchObject({ code: '23505' })
    await expect(insert(2027, 8, b, '2027/88')).rejects.toMatchObject({ code: '23514' })
    await expect(migrate('down')).rejects.toThrow('Insurer numbers have been issued')
    expect((await pool.query('SELECT office_number FROM cases ORDER BY office_year,office_sequence')).rows.map(row => row.office_number))
      .toEqual(['2026/19', '2027/7', '2027/7', '2027/7', '2027/9'])
  })
})
