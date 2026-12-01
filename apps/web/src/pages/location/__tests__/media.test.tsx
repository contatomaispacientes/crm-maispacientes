import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssetDto, Paginated } from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const photo: AssetDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  kind: 'IMAGE',
  fileName: 'consultorio.png',
  mime: 'image/png',
  sizeBytes: 204800,
  width: 800,
  height: 600,
  durationMs: null,
  status: 'READY',
  publicUrl: 'http://media.test/locations/a/assets/1',
  createdBy: 'u',
  createdAt: '2026-11-30T12:00:00.000Z',
};
const video: AssetDto = {
  ...photo,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  kind: 'VIDEO',
  fileName: 'tour.mp4',
  mime: 'video/mp4',
};
const doc: AssetDto = {
  ...photo,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  kind: 'DOCUMENT',
  fileName: 'termo.pdf',
  mime: 'application/pdf',
};

const page = (items: AssetDto[]): Paginated<AssetDto> => ({
  items,
  page: 1,
  pageSize: 24,
  total: items.length,
});
const URL_MEDIA = `/l/${LOCATION_A}/midia`;
const base = `/locations/${LOCATION_A}`;

/** XHR falso: guarda as chamadas e deixa o teste dirigir progresso e término. */
class FakeXhr {
  static last: FakeXhr | null = null;
  status = 200;
  upload: { onprogress: ((e: unknown) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  headers: Record<string, string> = {};
  method = '';
  url = '';
  body: unknown;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
    FakeXhr.last = this;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
  finish(status = 200) {
    this.status = status;
    this.onload?.();
  }
}

function handlers(items: AssetDto[], extra: Record<string, (req: MockRequest) => Response> = {}) {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
    [`GET ${base}/assets`]: () => json(page(items)),
    ...extra,
  };
}

beforeEach(() => {
  FakeXhr.last = null;
  signIn('OWNER');
});

describe('biblioteca de mídia', () => {
  it('[FND-09.4] mostra miniatura da imagem e ícone para vídeo e PDF', async () => {
    mockApi(handlers([photo, video, doc]));
    renderApp(URL_MEDIA);

    const img = await screen.findByRole('img', { name: 'consultorio.png' });
    expect(img).toHaveAttribute('src', photo.publicUrl);
    expect(screen.getByText('tour.mp4')).toBeInTheDocument();
    expect(screen.getByText('termo.pdf')).toBeInTheDocument();
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('[FND-09.4] tipo, busca e ordem vêm da URL e vão para a API', async () => {
    const { calls } = mockApi(handlers([photo]));
    renderApp(`${URL_MEDIA}?tipo=video&busca=tour&ordem=nome&pagina=2`);

    await screen.findByText('consultorio.png');
    const list = calls.find((call) => call.path.endsWith('/assets'));
    expect(list?.query.get('kind')).toBe('VIDEO');
    expect(list?.query.get('search')).toBe('tour');
    expect(list?.query.get('sort')).toBe('name_asc');
    expect(list?.query.get('page')).toBe('2');
  });

  it('[FND-09.4] mudar o tipo grava na URL', async () => {
    mockApi(handlers([photo]));
    const actor = userEvent.setup();
    const { router } = renderApp(`${URL_MEDIA}?pagina=3`);

    await actor.selectOptions(await screen.findByLabelText('Tipo'), 'pdf');
    await waitFor(() => expect(router.state.location.search).toBe('?tipo=pdf'));
  });

  it('[FND-09.1] upload mostra o progresso e termina em "Enviado"', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    let listed = [photo];
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
      [`GET ${base}/assets`]: () => json(page(listed)),
      [`POST ${base}/assets/uploads`]: () =>
        json(
          {
            assetId: video.id,
            uploadUrl: 'http://storage.test/put',
            requiredHeaders: { 'Content-Type': 'video/mp4' },
            expiresAt: '2026-12-01T00:00:00.000Z',
          },
          201,
        ),
      [`POST ${base}/assets/${video.id}/complete`]: () => {
        listed = [video, photo];
        return json(video);
      },
    });
    const actor = userEvent.setup();
    renderApp(URL_MEDIA);

    await screen.findByText('consultorio.png');
    const file = new File(['x'.repeat(2048)], 'tour.mp4', { type: 'video/mp4' });
    await actor.upload(screen.getByLabelText('Escolher arquivos'), file);

    await waitFor(() => expect(FakeXhr.last).not.toBeNull());
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe('PUT');
    expect(xhr.url).toBe('http://storage.test/put');
    expect(xhr.headers['Content-Type']).toBe('video/mp4');
    const request = calls.find((c) => c.path.endsWith('/uploads'));
    expect(request?.body).toEqual({ fileName: 'tour.mp4', mime: 'video/mp4', sizeBytes: 2048 });

    xhr.progress(512, 2048);
    const bar = await screen.findByRole('progressbar', { name: 'Enviando tour.mp4' });
    await waitFor(() => expect(bar).toHaveAttribute('aria-valuenow', '25'));

    xhr.finish(200);
    expect(await screen.findByText('Enviado')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('tour.mp4').length).toBeGreaterThan(1));
  });

  it('[FND-09.2] arquivo de tipo não aceito é barrado no cliente, sem pedir a URL', async () => {
    const { calls } = mockApi(handlers([photo]));
    const actor = userEvent.setup({ applyAccept: false });
    renderApp(URL_MEDIA);

    await screen.findByText('consultorio.png');
    await actor.upload(
      screen.getByLabelText('Escolher arquivos'),
      new File(['x'], 'virus.exe', { type: 'application/x-msdownload' }),
    );

    expect(await screen.findByText(/Tipo não aceito/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/uploads'))).toBe(false);
  });

  it('[FND-09.2] arquivo acima do limite do tipo é barrado no cliente', async () => {
    const { calls } = mockApi(handlers([photo]));
    const actor = userEvent.setup();
    renderApp(URL_MEDIA);

    await screen.findByText('consultorio.png');
    const big = new File(['x'], 'grande.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 31 * 1024 * 1024 });
    await actor.upload(screen.getByLabelText('Escolher arquivos'), big);

    expect(await screen.findByText(/Arquivo grande demais/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/uploads'))).toBe(false);
  });

  it('[FND-09.4] excluir pede confirmação e remove o arquivo', async () => {
    let items = [photo];
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
      [`GET ${base}/assets`]: () => json(page(items)),
      [`DELETE ${base}/assets/${photo.id}`]: () => {
        items = [];
        return new Response(null, { status: 204 });
      },
    });
    const actor = userEvent.setup();
    renderApp(URL_MEDIA);

    await actor.click(await screen.findByRole('button', { name: 'Excluir consultorio.png' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const dialog = await screen.findByRole('alertdialog');
    await actor.click(within(dialog).getByRole('button', { name: 'Excluir' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Nenhuma mídia ainda')).toBeInTheDocument();
  });

  it('[FND-05.5] VIEWER não vê upload nem excluir', async () => {
    signIn('MEMBER');
    mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'VIEWER')),
      [`GET ${base}/assets`]: () => json(page([photo])),
    });
    renderApp(URL_MEDIA);

    await screen.findByText('consultorio.png');
    expect(screen.queryByRole('button', { name: /Enviar arquivos/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Escolher arquivos')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
  });

  it('[FND-04.4] sub-conta arquivada mostra aviso e bloqueia upload e exclusão', async () => {
    mockApi({
      [`GET ${base}`]: () => json({ ...location(LOCATION_A, 'Clínica Alfa', 'MANAGER'), status: 'ARCHIVED' }),
      [`GET ${base}/assets`]: () => json(page([photo])),
    });
    renderApp(URL_MEDIA);

    expect(await screen.findByText(/está arquivada/)).toBeInTheDocument();
    await screen.findByText('consultorio.png');
    expect(screen.queryByRole('button', { name: /Enviar arquivos/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
  });
});
