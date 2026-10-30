import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * scrypt del propio Node: cero dependencias y el formato guarda los parámetros, así que subirlos
 * mañana no invalida las contraseñas ya guardadas. 128·N·r = 16 MB por verificación, que es lo que
 * tarda un login y lo que le cuesta a quien intente probar un diccionario contra la API.
 */
const N = 16_384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !saltHex || !hashHex) return false;

  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Hash contra el que se compara cuando el correo no existe. Sin esto, un login fallido por correo
 * desconocido responde en microsegundos y el otro en milisegundos: la diferencia basta para
 * averiguar qué correos tienen cuenta.
 */
export const DECOY_HASH = hashPassword('ninguna-cuenta-usa-esta-contraseña');
