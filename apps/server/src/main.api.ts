import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { createApi } from './app/bootstrap';

// FND-01.4: valida o ambiente antes de qualquer coisa; com problema, lista os nomes e sai com 1.
const env = loadEnvOrExit();

void createApi(env).then((app) => app.listen(env.PORT));
