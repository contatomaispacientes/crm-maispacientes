import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { initSentry } from './common/observability/sentry';
import { createWorker } from './app/bootstrap';

initSentry(loadEnvOrExit());

void createWorker();
