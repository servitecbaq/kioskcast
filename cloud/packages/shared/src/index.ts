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

export const createScreenSchema = z.object({
  name: z.string().trim().min(1, 'la pantalla necesita nombre').max(60),
  groupId: z.string().trim().min(1).nullish(),
});

export const createGroupSchema = z.object({ name: z.string().trim().min(1).max(40) });

export type Signup = z.infer<typeof signupSchema>;
export type Login = z.infer<typeof loginSchema>;
export type CreateScreen = z.infer<typeof createScreenSchema>;

/** Primer error legible de un `safeParse` fallido: la API devuelve esto y no el volcado de zod. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'datos no válidos';
}
