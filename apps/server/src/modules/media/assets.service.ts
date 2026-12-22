import { randomUUID } from 'node:crypto';
import {
  type AssetDto,
  type AssetListQuery,
  type AssetUploadDto,
  type AssetUploadInput,
  checkUpload,
  type Paginated,
} from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { escapeLike } from '../../common/db/escape-like';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { Asset, PostTargetStatus, Prisma } from '../../generated/prisma/client';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { assetStorageKey } from './asset-key';
import { ASSET_ORDER_BY } from './asset-sort';
import { sanitizeFileName } from './file-name';
import { MediaQueue } from './media-queue';
import {
  assetInUse,
  assetNotFound,
  mediaTooLarge,
  mediaTypeNotAllowed,
  mediaUploadMismatch,
} from './media.errors';

/** FND-09.1 */
const UPLOAD_URL_TTL_SECONDS = 15 * 60;

/** Destinos que ainda podem publicar (ou ser repetidos): a mídia deles fica (spec 02, design "Dados"). */
const OPEN_TARGET_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'RETRYING',
  'ON_HOLD',
  'FAILED',
] as const satisfies readonly PostTargetStatus[];

const UPLOAD_REFUSALS = {
  MEDIA_TYPE_NOT_ALLOWED: mediaTypeNotAllowed,
  MEDIA_TOO_LARGE: mediaTooLarge,
  // O schema já garante o tamanho positivo e inteiro; fica para o tipo ser exaustivo.
  VALIDATION_ERROR: () => new DomainException(DEFAULT_ERRORS[400]!.code, DEFAULT_ERRORS[400]!.message, 400),
};

/**
 * Biblioteca de mídia da sub-conta da URL (FND-09). O RLS já limita tudo a ela; o `locationId`
 * nos filtros é a segunda barreira.
 */
@Injectable()
export class AssetsService {
  private readonly logger = new Logger(AssetsService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageAdapter,
    private readonly queue: MediaQueue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** FND-09.1, FND-09.2: a linha nasce `PENDING` e o arquivo vai direto ao storage. */
  async createUpload(locationId: string, userId: string, input: AssetUploadInput): Promise<AssetUploadDto> {
    const check = checkUpload(input);
    if (!check.ok) throw UPLOAD_REFUSALS[check.code]();

    const id = randomUUID();
    const key = assetStorageKey(locationId, id);
    const expiresAt = new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000);
    // Assina antes de gravar: se a assinatura falhar, não sobra linha pendente.
    const uploadUrl = await this.storage.presignPut({
      key,
      mime: input.mime,
      sizeBytes: input.sizeBytes,
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
    });
    await this.prisma.db.asset.create({
      data: {
        id,
        locationId,
        createdBy: userId,
        kind: check.kind,
        fileName: sanitizeFileName(input.fileName),
        storageKey: key,
        mime: input.mime,
        sizeBytes: BigInt(input.sizeBytes),
      },
    });
    return {
      assetId: id,
      uploadUrl,
      requiredHeaders: { 'Content-Type': input.mime },
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Arquivo que chega pelo servidor (`enviar_midia` do conector MCP, MCP-03.0): mesmas regras de
   * tipo e tamanho (`checkUpload`), chave gerada aqui, gravação pelo adapter e a mesma confirmação
   * (HEAD, `READY`, auditoria e medição pelo worker, ADR-021) do upload da tela.
   */
  async createFromBytes(
    locationId: string,
    userId: string,
    input: { fileName: string; mime: string; bytes: Uint8Array },
  ): Promise<AssetDto> {
    const check = checkUpload({ mime: input.mime, sizeBytes: input.bytes.byteLength });
    if (!check.ok) throw UPLOAD_REFUSALS[check.code]();
    const id = randomUUID();
    const key = assetStorageKey(locationId, id);
    await this.prisma.db.asset.create({
      data: {
        id,
        locationId,
        createdBy: userId,
        kind: check.kind,
        fileName: sanitizeFileName(input.fileName),
        storageKey: key,
        mime: input.mime,
        sizeBytes: BigInt(input.bytes.byteLength),
      },
    });
    try {
      await this.storage.put(key, input.bytes, input.mime);
    } catch (error) {
      // Sem o arquivo, a linha pendente não fica para a limpeza diária: sai agora.
      await this.prisma.db.asset.deleteMany({ where: { id, locationId, status: 'PENDING' } });
      await this.discardObject(locationId, id);
      throw error;
    }
    return this.complete(locationId, id);
  }

  /** FND-09.3: só vira `READY` o que o storage confirma. Repetir devolve o mesmo asset. */
  async complete(locationId: string, id: string): Promise<AssetDto> {
    const asset = await this.find(locationId, id);
    if (asset.status === 'READY') return this.toDto(asset);

    const stored = await this.storage.head(asset.storageKey);
    if (!stored || BigInt(stored.sizeBytes) !== asset.sizeBytes || stored.mime !== asset.mime) {
      const removed = await this.prisma.db.asset.deleteMany({ where: { id, locationId, status: 'PENDING' } });
      // Nada removido: outra requisição confirmou ou excluiu no meio do caminho.
      if (removed.count === 0) return this.confirmed(locationId, id);
      await this.discardObject(locationId, id);
      throw mediaUploadMismatch();
    }

    const confirmedNow = await this.prisma.tenantTransaction(async (tx) => {
      const { count } = await tx.asset.updateMany({
        where: { id, locationId, status: 'PENDING' },
        data: { status: 'READY' },
      });
      // Duas confirmações simultâneas: só a que mudou a situação audita.
      if (count === 0) return false;
      await this.audit.record(
        {
          action: 'asset.uploaded',
          entity: 'asset',
          entityId: id,
          data: { fileName: asset.fileName, mime: asset.mime, sizeBytes: Number(asset.sizeBytes) },
        },
        tx,
      );
      return true;
    });
    if (confirmedNow) await this.enqueueProbe(locationId, id);
    return this.confirmed(locationId, id);
  }

  /**
   * AGE-02.1: as medidas vêm depois, pelo worker. Fila fora não recusa o envio já confirmado:
   * sem medida, a regra da rede é pulada (ADR-021).
   */
  private async enqueueProbe(locationId: string, assetId: string): Promise<void> {
    const agencyId = tenantContext.get().agencyId!;
    try {
      await this.queue.enqueueProbe({ agencyId, locationId, assetId });
    } catch (error) {
      this.logger.warn({
        msg: 'asset_probe_not_enqueued',
        locationId,
        assetId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** FND-09.4. Envio não confirmado não faz parte da biblioteca. */
  async list(
    locationId: string,
    { page, pageSize, kind, search, sort }: AssetListQuery,
  ): Promise<Paginated<AssetDto>> {
    const where: Prisma.AssetWhereInput = {
      locationId,
      status: 'READY',
      // HIS-02.5: a capa importada da rede fica fora da Mídia (e do `listar_midia` do conector).
      imported: false,
      kind,
      ...(search && { fileName: { contains: escapeLike(search), mode: 'insensitive' } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.asset.findMany({
        where,
        orderBy: ASSET_ORDER_BY[sort],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.asset.count({ where }),
    ]);
    return { items: rows.map((row) => this.toDto(row)), page, pageSize, total };
  }

  async get(locationId: string, id: string): Promise<AssetDto> {
    return this.toDto(await this.find(locationId, id));
  }

  async remove(locationId: string, id: string): Promise<void> {
    await this.prisma.tenantTransaction(async (tx) => {
      // A trava segura quem anexa a mídia a um post (a FK pede trava compartilhada na linha): sem
      // ela, um anexo entre a contagem e o DELETE seria apagado em cascata sem aviso.
      await tx.$queryRaw`SELECT id FROM assets WHERE id = ${id}::uuid AND location_id = ${locationId}::uuid FOR UPDATE`;
      const asset = await tx.asset.findFirst({ where: { id, locationId } });
      if (!asset) throw assetNotFound();
      // Post apagado ou com todos os destinos encerrados (publicados ou cancelados) libera a mídia.
      // O post-modelo de uma série (destinos sempre `DRAFT`) só conta enquanto ela não for
      // encerrada (spec 06, seção 3.4): depois disso ele não gera mais ocorrências. O modelo de um
      // item de fila (spec 11) conta enquanto o item existir (o item removido apaga o modelo).
      const inUse = await tx.postMedia.count({
        where: {
          assetId: id,
          locationId,
          post: {
            deletedAt: null,
            OR: [
              // HIS-02.5: a capa de um post importado da rede (já publicado) segue em uso enquanto
              // ele estiver no CRM.
              { native: true },
              {
                targets: { some: { status: { in: [...OPEN_TARGET_STATUSES] } } },
                OR: [
                  { isSeriesTemplate: false },
                  { templateOf: { is: { endedAt: null } } },
                  { queueItemOf: { isNot: null } },
                ],
              },
            ],
          },
        },
      });
      if (inUse > 0) throw assetInUse();
      const { count } = await tx.asset.deleteMany({ where: { id, locationId } });
      if (count === 0) throw assetNotFound();
      await this.audit.record(
        { action: 'asset.deleted', entity: 'asset', entityId: id, data: { fileName: asset.fileName } },
        tx,
      );
    });
    await this.discardObject(locationId, id);
  }

  /**
   * Depois de a linha sair. O objeto é público: se a fila não aceitar, apaga na hora; se nem isso
   * der, fica no log com os ids, para apagar à mão.
   */
  private async discardObject(locationId: string, assetId: string): Promise<void> {
    const agencyId = tenantContext.get().agencyId!;
    try {
      await this.queue.enqueueDelete({ agencyId, locationId, assetId });
    } catch {
      try {
        await this.storage.delete(assetStorageKey(locationId, assetId));
      } catch (error) {
        this.logger.error({
          msg: 'media_orphan_object',
          locationId,
          assetId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async find(locationId: string, id: string): Promise<Asset> {
    const asset = await this.prisma.db.asset.findFirst({ where: { id, locationId } });
    if (!asset) throw assetNotFound();
    return asset;
  }

  private async confirmed(locationId: string, id: string): Promise<AssetDto> {
    const asset = await this.find(locationId, id);
    if (asset.status !== 'READY') throw assetNotFound();
    return this.toDto(asset);
  }

  private toDto(asset: Asset): AssetDto {
    const { id, kind, fileName, mime, width, height, durationMs, status, createdBy } = asset;
    return {
      id,
      kind,
      fileName,
      mime,
      sizeBytes: Number(asset.sizeBytes),
      width,
      height,
      durationMs,
      status,
      publicUrl: `${this.env.MEDIA_PUBLIC_URL.replace(/\/+$/, '')}/${asset.storageKey}`,
      createdBy,
      createdAt: asset.createdAt.toISOString(),
    };
  }
}
