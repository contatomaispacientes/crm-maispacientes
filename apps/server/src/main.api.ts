import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { initSentry } from './common/observability/sentry';
import { createApi } from './app/bootstrap';

// FND-01.4: valida o ambiente antes de qualquer coisa; com problema, lista os nomes e sai com 1.
const env = loadEnvOrExit();
initSentry(env);

void createApi(env).then((app) => app.listen(env.PORT));
