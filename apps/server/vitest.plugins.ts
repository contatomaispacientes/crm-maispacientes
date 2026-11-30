import ts from 'typescript';
import type { Plugin } from 'vitest/config';

/**
 * O transformador padrão do Vitest (oxc) não emite os metadados de decorators que a
 * injeção de dependência do NestJS usa. Transpila os .ts do projeto com o próprio TypeScript.
 * (Mesmo arranjo do SisteminhaFinanceiro, ADR-012 de lá.)
 */
export function typescriptDecorators(): Plugin {
  return {
    name: 'typescript-decorators',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('.ts') || id.includes('node_modules')) return null;
      const out = ts.transpileModule(code, {
        fileName: id,
        compilerOptions: {
          target: ts.ScriptTarget.ES2023,
          module: ts.ModuleKind.ESNext,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          sourceMap: true,
          inlineSources: true,
        },
      });
      return { code: out.outputText, map: out.sourceMapText ?? null };
    },
  };
}
