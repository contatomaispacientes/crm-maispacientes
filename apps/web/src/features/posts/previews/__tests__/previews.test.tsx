import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { PostPreviews, PreviewLayout, type PreviewMedia, type PreviewTarget } from '../index';
import { InstagramPreview } from '../instagram';
import { FacebookPreview } from '../facebook';
import { TikTokPreview } from '../tiktok';
import { YouTubePreview } from '../youtube';
import { CAPTION_FOLD, foldText, previewRatio } from '../truncation';

const account = { name: 'Dra. Alfa', username: 'dra.alfa', avatarUrl: 'http://media.test/avatar.jpg' };
const img = (id: string, width: number | null, height: number | null): PreviewMedia => ({
  id,
  url: `http://media.test/${id}.jpg`,
  kind: 'IMAGE',
  width,
  height,
});
const video = (id: string, width: number, height: number): PreviewMedia => ({
  id,
  url: `http://media.test/${id}.mp4`,
  kind: 'VIDEO',
  width,
  height,
});

const ig = (over: Partial<PreviewTarget> = {}): PreviewTarget =>
  ({
    key: 'ig',
    platform: 'INSTAGRAM',
    format: 'PHOTO',
    caption: 'Legenda base',
    account,
    ...over,
  }) as PreviewTarget;
const fb = (over: Partial<PreviewTarget> = {}): PreviewTarget =>
  ({
    key: 'fb',
    platform: 'FACEBOOK',
    format: 'PHOTO',
    caption: 'Legenda base',
    account: { name: 'Clínica Alfa', avatarUrl: null },
    ...over,
  }) as PreviewTarget;
const tt = (over: Partial<PreviewTarget> = {}): PreviewTarget =>
  ({
    key: 'tt',
    platform: 'TIKTOK',
    format: 'VIDEO',
    caption: 'Legenda base',
    account,
    ...over,
  }) as PreviewTarget;
const yt = (over: Partial<PreviewTarget> = {}): PreviewTarget =>
  ({
    key: 'yt',
    platform: 'YOUTUBE',
    format: 'VIDEO',
    caption: 'Legenda base',
    account: { name: 'Canal Alfa', avatarUrl: null },
    ...over,
  }) as PreviewTarget;

const frame = (root: HTMLElement = document.body) =>
  within(root).getAllByTestId('preview-frame')[0]!.getAttribute('data-ratio');
const ratio = (n: number) => n.toFixed(4);
// O jsdom não calcula cores (sem canvas); o contraste é conferido em src/a11y/contrast.test.ts.
const AXE_RULES = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => vi.unstubAllGlobals());

describe('PostPreviews', () => {
  it('[CMP-05.1] mostra uma aba por rede escolhida, na ordem, sem repetir rede', () => {
    render(
      <PostPreviews
        targets={[
          yt(),
          ig(),
          fb(),
          ig({ key: 'ig2', account: { ...account, name: 'Dr. Beta', username: 'dr.beta' } }),
        ]}
        media={[img('a', 1080, 1080)]}
      />,
    );
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toEqual(['Instagram', 'Facebook', 'YouTube']);
    // As duas contas do Instagram aparecem na aba da rede, com nome e avatar.
    expect(screen.getByRole('article', { name: 'Prévia no Instagram: Dra. Alfa' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Prévia no Instagram: Dr. Beta' })).toBeInTheDocument();
    expect(screen.getAllByText('dra.alfa').length).toBeGreaterThan(0);
  });

  it('[CMP-05.1] sem destino mostra o convite para escolher uma conta', () => {
    render(<PostPreviews targets={[]} media={[]} />);
    expect(screen.getByText('Escolha uma conta para ver a prévia.')).toBeInTheDocument();
  });

  it('[CMP-05.1] troca de aba mostra a rede escolhida e o avatar da conta', async () => {
    const user = userEvent.setup();
    render(<PostPreviews targets={[ig(), tt()]} media={[video('v', 1080, 1920)]} />);
    await user.click(screen.getByRole('tab', { name: 'TikTok' }));
    const article = screen.getByRole('article', { name: 'Prévia no TikTok: Dra. Alfa' });
    expect(within(article).getByText('@dra.alfa')).toBeInTheDocument();
    expect(article.querySelector('img[src="http://media.test/avatar.jpg"]')).not.toBeNull();
  });

  it('[CMP-05.1] ajuste por rede aparece só na aba dela', async () => {
    const user = userEvent.setup();
    render(
      <PostPreviews
        targets={[ig({ caption: 'Texto só do Instagram' }), fb({ caption: 'Legenda base' })]}
        media={[img('a', 1080, 1080)]}
      />,
    );
    expect(screen.getByText('Texto só do Instagram')).toBeInTheDocument();
    expect(screen.queryByText('Legenda base')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Facebook' }));
    expect(screen.getByText('Legenda base')).toBeInTheDocument();
    expect(screen.queryByText('Texto só do Instagram')).not.toBeInTheDocument();
  });

  it('[CMP-05.3] mudar legenda, mídia, formato ou opção atualiza a prévia sem recarregar', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PostPreviews targets={[ig()]} media={[img('a', 1080, 1080)]} />);
    expect(frame()).toBe(ratio(1));

    rerender(<PostPreviews targets={[ig({ caption: 'Nova legenda' })]} media={[img('a', 1080, 1080)]} />);
    expect(screen.getByText('Nova legenda')).toBeInTheDocument();

    rerender(<PostPreviews targets={[ig({ caption: 'Nova legenda' })]} media={[img('b', 1080, 1350)]} />);
    expect(frame()).toBe(ratio(4 / 5));
    expect(screen.getByRole('img', { name: 'Foto do post' })).toHaveAttribute(
      'src',
      'http://media.test/b.jpg',
    );

    rerender(
      <PostPreviews
        targets={[ig({ caption: 'Nova legenda', format: 'CAROUSEL' })]}
        media={[img('b', 1080, 1350), img('c', 1080, 1080)]}
      />,
    );
    expect(screen.getByRole('region', { name: 'Mídias do carrossel' })).toBeInTheDocument();

    rerender(
      <PostPreviews
        targets={[ig(), yt({ options: { title: 'Título antigo' } })]}
        media={[video('v', 1920, 1080)]}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'YouTube' }));
    expect(screen.getByText('Título antigo')).toBeInTheDocument();
    rerender(
      <PostPreviews
        targets={[ig(), yt({ options: { title: 'Título novo', privacy: 'UNLISTED' } })]}
        media={[video('v', 1920, 1080)]}
      />,
    );
    // A aba escolhida continua; a opção nova já aparece.
    expect(screen.getByRole('tab', { name: 'YouTube' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Título novo')).toBeInTheDocument();
    expect(screen.getByText(/Não listado/)).toBeInTheDocument();
  });

  it('[CMP-05.1] remover a rede da aba aberta volta para a primeira', async () => {
    const user = userEvent.setup();
    const media = [video('v', 1080, 1920)];
    const { rerender } = render(<PostPreviews targets={[ig({ format: 'REEL' }), tt()]} media={media} />);
    await user.click(screen.getByRole('tab', { name: 'TikTok' }));
    rerender(<PostPreviews targets={[ig({ format: 'REEL' })]} media={media} />);
    expect(screen.getByRole('tab', { name: 'Instagram' })).toHaveAttribute('aria-selected', 'true');
  });

  it('[CMP-05.1] axe sem violações nas abas e na prévia', async () => {
    const { container } = render(
      <PostPreviews
        targets={[ig({ format: 'CAROUSEL', caption: 'a'.repeat(300) }), fb(), tt(), yt()]}
        media={[img('a', 1080, 1080), img('b', 1080, 1350)]}
      />,
    );
    expect((await axe(container, AXE_RULES)).violations.map((v) => v.id)).toEqual([]);
  });
});

describe('proporção por formato (CMP-05.2)', () => {
  it('[CMP-05.2] feed do Instagram segue a primeira mídia entre 4:5 e 1,91:1', () => {
    const { rerender } = render(
      <InstagramPreview format="PHOTO" caption="" account={account} media={[img('a', 1080, 1350)]} />,
    );
    expect(frame()).toBe(ratio(4 / 5));
    rerender(<InstagramPreview format="PHOTO" caption="" account={account} media={[img('a', 1080, 1920)]} />);
    expect(frame()).toBe(ratio(4 / 5)); // mais alta que 4:5 é limitada
    rerender(<InstagramPreview format="PHOTO" caption="" account={account} media={[img('a', 3000, 1000)]} />);
    expect(frame()).toBe(ratio(1.91)); // mais larga que 1,91:1 é limitada
    rerender(<InstagramPreview format="PHOTO" caption="" account={account} media={[img('a', null, null)]} />);
    expect(frame()).toBe(ratio(1)); // sem medida: quadrado
  });

  it('[CMP-05.2] carrossel usa a proporção da primeira mídia', () => {
    render(
      <InstagramPreview
        format="CAROUSEL"
        caption=""
        account={account}
        media={[img('a', 1080, 1350), img('b', 1920, 1080)]}
      />,
    );
    expect(frame()).toBe(ratio(4 / 5));
  });

  it('[CMP-05.2] Reel e TikTok em 9:16, com vídeo preload="metadata" e sem som', () => {
    const media = [video('v', 1080, 1920)];
    const { container, unmount } = render(
      <InstagramPreview format="REEL" caption="" account={account} media={media} />,
    );
    expect(frame()).toBe(ratio(9 / 16));
    const reel = container.querySelector('video')!;
    expect(reel).toHaveAttribute('preload', 'metadata');
    expect(reel.muted).toBe(true);
    unmount();

    const tiktok = render(
      <TikTokPreview format="VIDEO" caption="" account={account} media={[video('w', 1920, 1080)]} />,
    );
    expect(frame()).toBe(ratio(9 / 16));
    expect(tiktok.container.querySelector('video')).toHaveAttribute('preload', 'metadata');
  });

  it('[CMP-05.2] YouTube em 16:9, ou 9:16 com vídeo vertical (Shorts)', () => {
    const { rerender } = render(
      <YouTubePreview format="VIDEO" caption="" account={account} media={[video('v', 1920, 1080)]} />,
    );
    expect(frame()).toBe(ratio(16 / 9));
    expect(screen.queryByText('Shorts')).not.toBeInTheDocument();
    rerender(<YouTubePreview format="VIDEO" caption="" account={account} media={[video('v', 1080, 1920)]} />);
    expect(frame()).toBe(ratio(9 / 16));
    expect(screen.getByText('Shorts')).toBeInTheDocument();
  });

  it('[CMP-05.2] Facebook: texto sem quadro, link 1,91:1 com o domínio, foto e vídeo', () => {
    const fbAccount = { name: 'Clínica Alfa', avatarUrl: null };
    const { rerender } = render(
      <FacebookPreview format="TEXT" caption="Só texto" account={fbAccount} media={[]} />,
    );
    expect(screen.queryByTestId('preview-frame')).not.toBeInTheDocument();
    expect(screen.getByText('Só texto')).toBeInTheDocument();

    rerender(
      <FacebookPreview
        format="LINK"
        caption=""
        account={fbAccount}
        media={[]}
        options={{ link: 'https://www.clinicaalfa.com.br/agenda' }}
      />,
    );
    expect(frame()).toBe(ratio(1.91));
    expect(screen.getByText('clinicaalfa.com.br')).toBeInTheDocument();

    rerender(
      <FacebookPreview format="PHOTO" caption="" account={fbAccount} media={[img('a', 1080, 1350)]} />,
    );
    expect(frame()).toBe(ratio(4 / 5));

    rerender(
      <FacebookPreview format="VIDEO" caption="" account={fbAccount} media={[video('v', 1920, 1080)]} />,
    );
    expect(frame()).toBe(ratio(16 / 9));

    rerender(
      <FacebookPreview
        format="PHOTO"
        caption=""
        account={fbAccount}
        media={['a', 'b', 'c', 'd', 'e', 'f'].map((id) => img(id, 1080, 1080))}
      />,
    );
    expect(screen.getAllByTestId('preview-frame')).toHaveLength(4);
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('[CMP-05.2] previewRatio cobre todas as redes', () => {
    expect(previewRatio('TIKTOK', 'VIDEO', [])).toBeCloseTo(9 / 16);
    expect(previewRatio('YOUTUBE', 'VIDEO', [])).toBeCloseTo(16 / 9);
    expect(previewRatio('FACEBOOK', 'TEXT', [])).toBeNull();
    expect(previewRatio('INSTAGRAM', 'PHOTO', [])).toBe(1);
  });
});

describe('carrossel (CMP-05.2)', () => {
  const media = [img('a', 1080, 1080), video('b', 1080, 1080), img('c', 1080, 1080)];

  it('[CMP-05.2] navega pelo teclado com setas, Home e End', async () => {
    const user = userEvent.setup();
    render(<InstagramPreview format="CAROUSEL" caption="" account={account} media={media} />);
    const carousel = screen.getByRole('region', { name: 'Mídias do carrossel' });
    expect(carousel).toHaveAttribute('aria-roledescription', 'carrossel');
    expect(screen.getByRole('img', { name: 'Mídia 1 de 3' })).toBeInTheDocument();

    await user.tab();
    expect(carousel).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(carousel.querySelector('video')).toHaveAttribute('aria-label', 'Mídia 2 de 3');
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('img', { name: 'Mídia 3 de 3' })).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(carousel.querySelector('video')).toHaveAttribute('aria-label', 'Mídia 2 de 3');
    await user.keyboard('{Home}');
    expect(screen.getByRole('img', { name: 'Mídia 1 de 3' })).toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('img', { name: 'Mídia 3 de 3' })).toBeInTheDocument();
    expect(screen.getByText('Mídia 3 de 3', { selector: '[aria-live]' })).toBeInTheDocument();
  });

  it('[CMP-05.2] botões anterior e próxima, desabilitados nas pontas', async () => {
    const user = userEvent.setup();
    render(<InstagramPreview format="CAROUSEL" caption="" account={account} media={media} />);
    expect(screen.getByRole('button', { name: 'Mídia anterior', hidden: true })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Próxima mídia' }));
    expect(screen.getByText('2/3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mídia anterior' }));
    expect(screen.getByText('1/3')).toBeInTheDocument();
  });

  it('[CMP-05.3] tirar mídias do carrossel não deixa a posição fora da lista', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <InstagramPreview format="CAROUSEL" caption="" account={account} media={media} />,
    );
    await user.click(screen.getByRole('button', { name: 'Próxima mídia' }));
    await user.click(screen.getByRole('button', { name: 'Próxima mídia' }));
    rerender(<InstagramPreview format="CAROUSEL" caption="" account={account} media={media.slice(0, 2)} />);
    expect(screen.getByText('2/2')).toBeInTheDocument();
  });
});

describe('corte da legenda com "mais" (CMP-05.2)', () => {
  const long = (n: number) =>
    Array.from({ length: n }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');

  it.each([
    ['INSTAGRAM', 125],
    ['FACEBOOK', 480],
    ['TIKTOK', 100],
    ['YOUTUBE', 100],
  ] as const)('[CMP-05.2] %s corta em %i caracteres e mostra "mais"', async (platform, limit) => {
    expect(CAPTION_FOLD[platform]).toBe(limit);
    const user = userEvent.setup();
    const text = long(limit + 40);
    const target = { INSTAGRAM: ig, FACEBOOK: fb, TIKTOK: tt, YOUTUBE: yt }[platform]({ caption: text });
    render(<PostPreviews targets={[target]} media={[img('a', 1080, 1080)]} />);

    const caption = screen.getByTestId('preview-caption');
    expect(caption.textContent).toContain(`${text.slice(0, limit)}… mais`);
    expect(caption.textContent).not.toContain(text.slice(0, limit + 1));

    await user.click(within(caption).getByRole('button', { name: 'mais' }));
    expect(caption.textContent).toContain(text);
    expect(within(caption).queryByRole('button', { name: 'mais' })).not.toBeInTheDocument();
  });

  it('[CMP-05.2] legenda no limite não mostra "mais"', () => {
    render(<PostPreviews targets={[ig({ caption: long(125) })]} media={[]} />);
    expect(screen.queryByRole('button', { name: 'mais' })).not.toBeInTheDocument();
  });

  it('[CMP-05.2] conta emoji como um caractere e tira o espaço do fim', () => {
    expect(foldText('😀'.repeat(5), 5)).toEqual({ visible: '😀'.repeat(5), truncated: false });
    expect(foldText('abc   def', 4)).toEqual({ visible: 'abc', truncated: true });
  });

  it('[CMP-05.3] mudar a legenda depois de abrir "mais" volta a cortar', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PostPreviews targets={[ig({ caption: long(200) })]} media={[]} />);
    await user.click(screen.getByRole('button', { name: 'mais' }));
    rerender(<PostPreviews targets={[ig({ caption: long(201) })]} media={[]} />);
    expect(screen.getByRole('button', { name: 'mais' })).toBeInTheDocument();
  });
});

describe('PreviewLayout', () => {
  const stubWidth = (wide: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: wide,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

  it('[CMP-05.1] abaixo de 1280 px a prévia vai para uma aba e o formulário continua montado', async () => {
    stubWidth(false);
    const user = userEvent.setup();
    render(<PreviewLayout form={<input aria-label="Legenda" />} preview={<p>Prévia aqui</p>} />);
    await user.type(screen.getByRole('textbox', { name: 'Legenda' }), 'Olá');
    await user.click(screen.getByRole('tab', { name: 'Prévia' }));
    expect(screen.getByRole('tab', { name: 'Prévia' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Prévia aqui')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Editar' }));
    expect(screen.getByRole('textbox', { name: 'Legenda' })).toHaveValue('Olá');
  });

  it('[CMP-05.1] a partir de 1280 px mostra formulário e prévia lado a lado', async () => {
    stubWidth(true);
    const { container } = render(
      <PreviewLayout form={<input aria-label="Legenda" />} preview={<p>Prévia aqui</p>} />,
    );
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Pré-visualização' })).toHaveTextContent('Prévia aqui');
    expect((await axe(container, AXE_RULES)).violations.map((v) => v.id)).toEqual([]);
  });
});
