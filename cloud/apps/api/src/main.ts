import { env } from './env.ts';
import { buildApp } from './server.ts';

const app = await buildApp();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: env.port, host: '0.0.0.0' });
