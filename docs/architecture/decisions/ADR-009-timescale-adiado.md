# ADR-009 — TimescaleDB adiado até a spec de métricas

**Status:** Aceito · 30/11/2026

## Contexto
A referência usa a imagem `timescale/timescaledb` para as séries de métricas. Na Fase 1 não há séries temporais.

## Decisão
Usar a imagem oficial `postgres:17`. Na spec 04 (coleta de métricas), escolher entre tabelas particionadas por mês e TimescaleDB, com medição de volume, em novo ADR.

## Consequências
- Trocar de imagem depois exige migrar o volume; decidir antes de haver dados de produção relevantes.
