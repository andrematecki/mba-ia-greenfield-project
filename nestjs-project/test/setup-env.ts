import { config } from 'dotenv';
import { resolve } from 'path';

// Carrega o .env de dev e, por cima, os overrides de teste do .env.test.
// Sem override o .env.test não venceria variáveis já definidas pelo .env.
const root = resolve(__dirname, '..');
config({ path: resolve(root, '.env'), quiet: true });
config({ path: resolve(root, '.env.test'), override: true, quiet: true });
