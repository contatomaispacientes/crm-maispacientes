import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { initSentry } from './common/observability/sentry';
import { createScheduler } from './app/bootstrap';

initSentry(loadEnvOrExit());

void createScheduler();
