// Development seed command.
// Creates database tables (if missing) and two local development accounts.
// It never creates fake matches, fake earnings or fake leaderboard entries.
// Usage: npx tsx scripts/seed.ts
//        DATABASE_URL=postgresql://... npx tsx scripts/seed.ts   (PostgreSQL / Supabase)
export {};

const path = process.env.DATABASE_PATH || './data/trust-nobody.db';
const databaseUrl = process.env.DATABASE_URL || '';
const target = databaseUrl ? 'PostgreSQL (DATABASE_URL)' : path;

let store: import('../src/server/store').DataStore;
if (databaseUrl) {
  const { PgStore } = await import('../src/server/pgStore');
  const pg = new PgStore(databaseUrl, process.env.DATABASE_SSL || 'auto', process.env.DATABASE_SSL_CA || '');
  await pg.init();
  store = pg;
} else {
  const { Store } = await import('../src/server/db');
  store = new Store(path);
}

const accounts: { username: string; password: string; name: string }[] = [
  { username: 'dev_alice', password: 'devpassword', name: 'Dev Alice' },
  { username: 'dev_bob', password: 'devpassword', name: 'Dev Bob' },
];

for (const a of accounts) {
  const existing = await store.loginAccount(a.username, a.password);
  if (existing) {
    console.log(`- account "${a.username}" already exists (guest ${existing.id})`);
    continue;
  }
  const guest = await store.createGuest(a.name);
  await store.setGuestName(guest.id, a.name);
  const res = await store.registerAccount(guest.id, a.username, a.password);
  if (res.ok) console.log(`+ created account "${a.username}" (password "${a.password}")`);
  else console.log(`! could not create "${a.username}": ${res.error}`);
}

console.log(`Seed complete for ${target}. No matches, stats or leaderboard rows were fabricated.`);
await store.close();
