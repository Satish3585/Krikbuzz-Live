import prisma from './src/lib/prisma.js';

async function main() {
  const userCount = await prisma.user.count();
  const matchCount = await prisma.match.count();
  console.log('SUCCESS: Prisma 7 + Neon connected!', { userCount, matchCount });
}

main()
  .catch((err) => {
    console.error('PRISMA TEST FAILED:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
