/** Configuración leída una sola vez. Si falta algo, el proceso no arranca: mejor eso que un 500 raro. */
const required = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`falta la variable de entorno ${key}`);
  return value;
};

export const env = {
  port: Number(process.env.PORT ?? 8787),
  databaseUrl: required('DATABASE_URL'),
  /// Varias van separadas por coma: un mismo backend sirve al dominio y a los previews.
  webOrigins: (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()),
  sessionDays: Number(process.env.SESSION_DAYS ?? 7),
  /// En producción la cookie viaja solo por HTTPS. En local tiene que poder ir por http.
  secureCookie: process.env.NODE_ENV === 'production',
};
