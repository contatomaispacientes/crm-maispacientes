import 'reflect-metadata';
import { loadEnvOrExit } from './config/env';
import { createWorker } from './app/bootstrap';

loadEnvOrExit();

void createWorker();
