export function peugeot208ActiveEtg5Profile(type: string | undefined) {
  if (!type || !/^208\s+active\s+1[.,]2\s+puretech\s+82\s+etg5\s+s&s\s+fl$/iu.test(type.trim())) return
  return { model: '208', trim: 'Active', engine: '1.2 PureTech', fuel: 'Benzin', transmission: 'ETG5', body: 'Hatchback' } as const
}
