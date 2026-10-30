import { z } from 'zod';

/** Todo lo que entra por HTTP se valida aquí antes de tocar la base. */

const email = z.string().trim().toLowerCase().email('ese correo no parece un correo').max(200);
const password = z
  .string()
  .min(8, 'la contraseña necesita ocho caracteres como mínimo')
  .max(200, 'la contraseña es demasiado larga');

export const signupSchema = z.object({
  orgName: z.string().trim().min(2, 'ponle nombre a la organización').max(80),
  name: z.string().trim().min(2, '¿cómo te llamas?').max(80),
  email,
  password,
});

export const loginSchema = z.object({ email, password });

export const createHubSchema = z.object({
  name: z.string().trim().min(2, 'ponle nombre al hub').max(60),
});

/** Lo que el hub dice de cada TV. Es la única fuente de verdad del estado de las pantallas. */
export const edgeScreenSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(60),
  online: z.boolean().default(true),
  mode: z.enum(['loop', 'idle']).nullish(),
  model: z.string().max(80).nullish(),
  ip: z.string().max(60).nullish(),
  watch: z.boolean().nullish(),
  loop: z.object({ count: z.number().int().nonnegative(), dwell: z.number().int() }).nullish(),
  apps: z.array(z.string()).max(200).nullish(),
});

export const edgeStateSchema = z.object({
  screens: z.array(edgeScreenSchema).max(500),
});

/** Los verbos que entiende la app del TV (KioskService), no una lista inventada por la nube. */
export const COMMANDS = ['pause', 'play', 'stop', 'watch', 'scan'] as const;
export const commandSchema = z.object({
  action: z.enum(COMMANDS, { errorMap: () => ({ message: 'ese comando no existe' }) }),
});

export const edgeAckSchema = z.object({
  id: z.string().min(1).max(80),
  ok: z.boolean(),
  error: z.string().max(200).optional(),
});

export type Signup = z.infer<typeof signupSchema>;
export type Login = z.infer<typeof loginSchema>;
export type EdgeState = z.infer<typeof edgeStateSchema>;
export type CommandAction = (typeof COMMANDS)[number];

/** Primer error legible de un `safeParse` fallido: la API devuelve esto y no el volcado de zod. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'datos no válidos';
}
