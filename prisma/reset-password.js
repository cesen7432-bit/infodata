// Rescate de cuenta desde el servidor, para cuando nadie puede entrar a la
// app (p. ej. el único admin olvidó su clave o perdió el teléfono con el
// autenticador). JS plano por la misma razón que seed.js: corre igual en
// local y en Docker.
//
// Uso:
//   node prisma/reset-password.js correo@dominio.com                -> clave aleatoria
//   node prisma/reset-password.js correo@dominio.com NuevaClave     -> usa esa clave
//   node prisma/reset-password.js correo@dominio.com --reset-2fa    -> además desvincula el autenticador
//
// En Docker:
//   docker compose exec api node prisma/reset-password.js admin@expediente-unico.local --reset-2fa
//
// Siempre reactiva la cuenta y cierra todas sus sesiones abiertas.
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  const reset2fa = args.includes("--reset-2fa");
  const [email, explicitPassword] = args.filter((a) => a !== "--reset-2fa");

  if (!email) {
    console.error("Uso: node prisma/reset-password.js <correo> [nueva-contraseña] [--reset-2fa]");
    process.exitCode = 1;
    return;
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    const users = await prisma.user.findMany({ select: { email: true, role: true }, orderBy: { createdAt: "asc" } });
    console.error(`[reset-password] no existe un usuario con correo ${email}. Usuarios existentes:`);
    for (const u of users) console.error(`  - ${u.email} (${u.role})`);
    process.exitCode = 1;
    return;
  }

  const password = explicitPassword || crypto.randomBytes(12).toString("base64url");
  if (password.length < 8) {
    console.error("[reset-password] la contraseña debe tener al menos 8 caracteres.");
    process.exitCode = 1;
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const userData = { passwordHash, isActive: true };
  if (reset2fa) Object.assign(userData, { totpSecret: null, totpEnabledAt: null, totpLastStep: null });

  const ops = [
    prisma.user.update({ where: { id: user.id }, data: userData }),
    prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
  ];
  if (reset2fa) {
    ops.push(prisma.mfaBackupCode.deleteMany({ where: { userId: user.id } }));
    ops.push(prisma.mfaChallenge.deleteMany({ where: { userId: user.id } }));
  }
  await prisma.$transaction(ops);

  console.log("========================================================");
  console.log("[reset-password] contraseña restablecida:");
  console.log(`  email:    ${user.email}`);
  console.log(`  password: ${password}`);
  if (reset2fa) console.log("  Autenticador desvinculado: al entrar se pedirá escanear un QR nuevo.");
  console.log("  Cámbiala desde \"Mi cuenta\" después de iniciar sesión.");
  console.log("========================================================");
}

main()
  .catch((err) => {
    console.error("[reset-password] error:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
