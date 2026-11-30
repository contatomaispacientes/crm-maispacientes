import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { createScheduler } from './app/bootstrap';

loadEnvOrExit();

void createScheduler();
