const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

async function main() {
  const hashedPassword = await bcrypt.hash('Admin@123', 12);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@essl.com' },
    update: {},
    create: {
      email: 'admin@essl.com',
      password: hashedPassword,
      name: 'Admin User',
      role: 'ADMIN',
    },
  });

  const deviceUser = await prisma.user.upsert({
    where: { email: 'device@essl.com' },
    update: {},
    create: {
      email: 'device@essl.com',
      password: await bcrypt.hash('Device@123', 12),
      name: 'Device Service Account',
      role: 'DEVICE',
    },
  });

  await prisma.device.upsert({
    where: { deviceId: 'DEVICE-001' },
    update: {},
    create: {
      deviceId: 'DEVICE-001',
      name: 'Electron Device 001',
      userId: deviceUser.id,
    },
  });

  console.log('Seed complete:', { admin: admin.email, deviceUser: deviceUser.email });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
