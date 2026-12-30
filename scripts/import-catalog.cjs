const { readFileSync } = require('node:fs');
const { PrismaClient } = require('@prisma/client');

function readJobs(file) {
  const source = readFileSync(file, 'utf8');
  const stamp = source.match(/saludjobsFetchedAt\s*=\s*"([^"]+)"/)?.[1];
  const sourceFetchedAt = new Date(stamp);
  if (!Number.isFinite(sourceFetchedAt.getTime())) throw new Error('Falta la fecha de consulta a SaludJobs');
  const rows = JSON.parse(source.match(/saludjobsVacancies[^=]*=\s*(\[[\s\S]*\]);?\s*$/)?.[1]);
  return rows.map((row) => {
    const { id, title, sourceUrl, salary, specialty } = row;
    if (!/^[a-z0-9_-]+$/.test(id) || !title?.trim() || sourceUrl !== 'https://saludjobs.com/trabajo/' + id + '/') {
      throw new Error('Referencia de SaludJobs no válida: ' + id);
    }
    const organization = row.organization !== 'Institución de salud' ? row.organization : null;
    const city = row.city !== 'Colombia' ? row.city : null;
    const description = row.about.replace(/\.color-company[^{}]*\{[^}]*\}/g, '').trim();
    const searchKey = [title, organization, city, specialty, description].join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return { id, title, sourceUrl, sourceFetchedAt, organization, city, specialty, salary, description, searchKey };
  });
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Uso: npm run catalog:import -- ruta/a/saludjobs.ts');
  const rows = readJobs(file);
  const db = new PrismaClient();
  try {
    const { count } = await db.meuredJobPost.createMany({ data: rows, skipDuplicates: true });
    console.log('SaludJobs. Registros leídos: %d. Nuevos: %d. Sin cambios: %d.', rows.length, count, rows.length - count);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
